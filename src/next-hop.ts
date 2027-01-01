import type { ServerResponse } from "node:http"
import { Readable, Transform } from "node:stream"
import type { ReadableStream as NodeReadableStream } from "node:stream/web"
import { Agent, fetch as undiciFetch } from "undici"
import { connectTo, outgoingHeaders } from "@cmoniq/cmoniq-logging"
import { getLogger } from "./logging/logger.js"
import { reportNote, reportWarning } from "./logging/output.js"

/** Abort reason when the caller hangs up before the response finishes. */
export const CALLER_DISCONNECTED_REASON = "caller disconnected"

/** Abort reason when the gateway closes while upstream calls are still active. */
export const GATEWAY_SHUTTING_DOWN_REASON = "gateway shutting down"

/** Whether an error represents an expected local abort rather than an upstream failure. */
export function isExpectedAbortError(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    (cause.message === CALLER_DISCONNECTED_REASON || cause.message === GATEWAY_SHUTTING_DOWN_REASON)
  )
}
import { createUpstreamErrorTap } from "./upstream-error.js"
import { createUsageTap, EMPTY_TOKEN_USAGE, type TokenUsage } from "./usage-tap.js"

/**
 * The call to the next hop of a protocol.
 *
 * The gateway is a gateway and not a client: it does not ask the next hop anything of its
 * own, it carries the call of the caller there and carries the answer back.
 */

/**
 * The headers that belong to the connection and not to the call.
 *
 * They describe the connection between the caller and the gateway; the next hop has a
 * connection of its own and must not be told about this one.
 */
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
])

/**
 * A call that carries a dispatcher of its own.
 *
 * The dispatcher is part of the call, so the type of the call that the gateway makes names it;
 * the global fetch of node does not know it.
 */
type CallWithDispatcher = (
  url: string,
  init: RequestInit & { dispatcher?: Agent },
) => Promise<Response>

/**
 * The grace of the clock of the whole call.
 *
 * The dispatcher of the call gives up first: the clock of the gateway is the backstop of the
 * dispatcher, so that a call that fails names the hop that did not answer and not the clock.
 */
const ABORT_GRACE_MS = 1000

/**
 * How often the gateway shows that a silent connection to the next hop is still in use.
 *
 * Routers with VPNs often drop silent connections after 60 seconds, so the gateway sends both
 * HTTP/2 pings and TCP keep-alive probes every 20 seconds and prefers HTTP/2 over ALPN.
 */
export const SIGN_OF_LIFE_MS = 20_000

/** The number of distinct timeout buckets kept in one upstream connection pool. */
const MAX_POOLED_TIMEOUTS = 16

export interface NextHopCall {
  /** HTTP method sent to the next hop (`POST` for model calls, `GET` for read-only model lists). */
  method?: "POST" | "GET"
  /** The address of the next hop, without the path of the protocol. */
  baseUrl: string
  /** The path of the protocol; the next hop speaks the same protocol as the caller. */
  path: string
  /** The headers of the caller. */
  headers: Record<string, string | string[] | undefined>
  /** The body of the call, as the caller sent it (omitted on GET requests). */
  body?: Buffer
  /** The time the call may take. */
  timeoutSeconds: number
  /** The call the gateway uses; the tests give one of their own. */
  fetchImpl?: typeof fetch
  /** Optional shared upstream dispatcher owned by the caller; never closed per call. */
  dispatcher?: Agent
  /** Optional signal aborting the upstream call on gateway shutdown or caller hangup. */
  signal?: AbortSignal
}

export type NextHopResult =
  | { ok: true; response: Response; release: () => void }
  | { ok: false; reason: string; cause: Error }

/**
 * Sends the call of the caller to the next hop of its protocol.
 *
 * The headers of the caller travel with the call, the key of the caller among them: the key
 * belongs to the next hop, and the gateway neither reads it nor keeps it. The timer of the
 * call stays alive until the answer is fully written, so that a long answer is not cut in
 * the middle of a stream.
 */
export async function callNextHop(call: NextHopCall): Promise<NextHopResult> {
  const controller = new AbortController()
  const onExternalAbort = () => controller.abort(call.signal?.reason)
  if (call.signal) {
    if (call.signal.aborted) {
      controller.abort(call.signal.reason)
    } else {
      call.signal.addEventListener("abort", onExternalAbort, { once: true })
    }
  }
  const timer = setTimeout(() => controller.abort(), call.timeoutSeconds * 1000 + ABORT_GRACE_MS)
  // Reuse a pooled dispatcher when the caller supplies one; otherwise close our one-shot pool on release.
  const ownedDispatcher = call.fetchImpl || call.dispatcher ? undefined : dispatcherFor(call.timeoutSeconds)
  const dispatcher = call.fetchImpl ? undefined : (call.dispatcher ?? ownedDispatcher)
  const release = () => {
    clearTimeout(timer)
    call.signal?.removeEventListener("abort", onExternalAbort)
    void ownedDispatcher?.close()
  }
  try {
    const send: CallWithDispatcher = call.fetchImpl ?? (undiciFetch as unknown as CallWithDispatcher)
    const method = call.method ?? "POST"
    const init: RequestInit & { dispatcher?: Agent } = {
      method,
      headers: { ...headersForNextHop(call.headers), ...traceHeaders() },
      ...(method === "POST" && call.body !== undefined ? { body: new Uint8Array(call.body) } : {}),
      signal: controller.signal,
    }
    if (dispatcher) init.dispatcher = dispatcher
    connectTo(call.baseUrl, "http", ["providers", "quotapus"])
    const response = await send(`${call.baseUrl}${call.path}`, init)
    return { ok: true, response, release }
  } catch (reason) {
    release()
    return { ok: false, reason: messageOf(reason), cause: asError(reason) }
  }
}

/**
 * Returns the undici connector options for upstream calls: 20 s TCP keep-alive and HTTP/2 ALPN preference.
 */
export function nextHopConnectOptions(
  override?: Agent.Options["connect"],
): Agent.Options["connect"] {
  if (typeof override === "function") return override
  return {
    keepAlive: true,
    keepAliveInitialDelay: SIGN_OF_LIFE_MS,
    preferH2: true,
    ...(override ?? {}),
  }
}

/**
 * Builds an undici dispatcher whose timeouts follow the configuration and keep silent links alive.
 *
 * Both HTTP/2 pings and TCP keep-alive fire every 20 seconds, and HTTPS ALPN prefers HTTP/2.
 */
export function dispatcherFor(timeoutSeconds: number, options: Agent.Options = {}): Agent {
  const timeoutMs = timeoutSeconds * 1000
  return new Agent({
    connectTimeout: timeoutMs,
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
    h2Options: { pingInterval: SIGN_OF_LIFE_MS },
    ...options,
    connect: nextHopConnectOptions(options.connect),
  })
}

/**
 * Reuses upstream TCP, TLS, and HTTP/2 connections per configured timeout bucket.
 *
 * Keeping one agent per timeout avoids a fresh TCP and TLS handshake on every model call.
 */
export class NextHopPool {
  private readonly agents = new Map<number, Agent>()

  /** Returns the pooled dispatcher for `timeoutSeconds`, creating one when absent. */
  get(timeoutSeconds: number): Agent {
    const existing = this.agents.get(timeoutSeconds)
    if (existing) {
      this.agents.delete(timeoutSeconds)
      this.agents.set(timeoutSeconds, existing)
      return existing
    }
    const agent = dispatcherFor(timeoutSeconds)
    this.agents.set(timeoutSeconds, agent)
    while (this.agents.size > MAX_POOLED_TIMEOUTS) {
      const oldest = this.agents.keys().next().value
      if (oldest === undefined) break
      const evicted = this.agents.get(oldest)
      this.agents.delete(oldest)
      void evicted?.close()
    }
    return agent
  }

  /** Closes every pooled upstream dispatcher cleanly once idle. */
  async close(): Promise<void> {
    const pending = [...this.agents.values()]
    this.agents.clear()
    await Promise.all(pending.map((agent) => agent.close()))
  }

  /** Destroys every pooled upstream dispatcher immediately on shutdown so waiting calls cannot hang. */
  async destroy(): Promise<void> {
    const pending = [...this.agents.values()]
    this.agents.clear()
    await Promise.all(pending.map((agent) => agent.destroy()))
  }
}

/**
 * The trace of the run, as the next hop shall receive it.
 *
 * The trace travels with the call, so that the archive of the next hop names the trace of
 * the caller that the gateway carries. The trace of the caller wins over the trace of the
 * run: the gateway is a hop of the call of the caller, not the beginning of a new trace.
 */
function traceHeaders(): Record<string, string> {
  const headers: Record<string, string> = {}
  const trace = outgoingHeaders({ trace: getLogger().traceId })
  if (trace.traceparent) headers["traceparent"] = trace.traceparent
  if (trace.baggage) headers["baggage"] = trace.baggage
  return headers
}

/**
 * The headers of the caller as the next hop shall receive them.
 *
 * Every header of the caller travels as it is, except the ones that describe the
 * connection between the caller and the gateway.
 */
export function headersForNextHop(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const forwarded: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    const lower = name.toLowerCase()
    if (HOP_BY_HOP_HEADERS.has(lower)) continue
    forwarded[lower] = Array.isArray(value) ? value.join(", ") : value
  }
  return forwarded
}

/**
 * The headers of the answer as the caller shall receive them.
 *
 * The length and the encoding of the answer are left out: the gateway hands the bytes of
 * the answer to the caller as they came, and the caller learns their length from the
 * connection itself.
 */
export function answerHeaders(headers: Headers): Record<string, string> {
  const answer: Record<string, string> = {}
  headers.forEach((value, name) => {
    const lower = name.toLowerCase()
    if (lower === "content-length" || lower === "content-encoding") return
    if (HOP_BY_HOP_HEADERS.has(lower)) return
    answer[lower] = value
  })
  return answer
}

/**
 * Hands the answer of the next hop to the caller as it came while passively tapping usage
 * and bounded HTTP 400 error excerpts without buffering or delaying streaming bytes.
 */
export function writeAnswer(
  response: ServerResponse,
  upstream: Response,
  release: () => void,
  path: string,
): Promise<{ usage: TokenUsage; errorExcerpt: string | null }> {
  if (response.destroyed || response.writableEnded) {
    void upstream.body?.cancel().catch(() => {})
    release()
    return Promise.resolve({ usage: EMPTY_TOKEN_USAGE, errorExcerpt: null })
  }
  response.writeHead(upstream.status, answerHeaders(upstream.headers))
  const body = upstream.body
  if (!body) {
    release()
    response.end()
    return Promise.resolve({ usage: EMPTY_TOKEN_USAGE, errorExcerpt: null })
  }

  const tap = createUsageTap(upstream.headers.get("content-type"))
  const errorTap = createUpstreamErrorTap(upstream.status)
  const stream = Readable.fromWeb(body as unknown as NodeReadableStream)
  // PassThrough transform preserves native backpressure and ensures every chunk reaches both taps and caller.
  const tapStream = new Transform({
    transform(chunk, _encoding, callback) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
      tap.push(buffer)
      errorTap.push(buffer)
      callback(null, chunk)
    },
  })

  return new Promise<{ usage: TokenUsage; errorExcerpt: string | null }>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      release()
      resolve({ usage: tap.finish(), errorExcerpt: errorTap.finish() })
    }

    const onError = (reason: unknown): void => {
      if (settled) return
      const cause = asError(reason)
      if (isExpectedAbortError(cause)) {
        reportNote(
          "the stream from the next hop ended after an expected abort",
          "squirrelevant.next_hop.stream_aborted",
          { path, reason: cause.message },
        )
      } else {
        reportWarning(
          "the stream from the next hop broke before the answer ended",
          "squirrelevant.next_hop.stream_failed",
          cause,
          { path },
        )
      }
      response.destroy()
      finish()
    }

    stream.on("error", onError)
    tapStream.on("error", onError)
    tapStream.on("end", finish)
    response.on("close", () => {
      if (!settled && !response.writableEnded) {
        reportNote(
          "the stream from the next hop ended after an expected abort",
          "squirrelevant.next_hop.stream_aborted",
          { path, reason: "caller disconnected" },
        )
        stream.destroy()
        tapStream.destroy()
      }
      finish()
    })
    stream.pipe(tapStream).pipe(response)
  })
}

/**
 * The cause of a failure, as an error.
 *
 * A thrown value that is not an error still becomes one, so that the archive reads the cause
 * of every failure as an error.
 */
function asError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason))
}

/**
 * The message of a failure, as a short line.
 *
 * The cause of the failure is named as well: a call fails often because the hop behind it
 * failed, and the hop tells more about the failure than the caller of the failure does.
 */
function messageOf(reason: unknown): string {
  if (reason instanceof Error) {
    const cause = (reason as { cause?: unknown }).cause
    if (cause instanceof Error && cause.message.length > 0) {
      return `${reason.message} (${cause.message})`
    }
    return reason.message
  }
  return String(reason)
}
