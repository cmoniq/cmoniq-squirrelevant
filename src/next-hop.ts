import { Agent, fetch as undiciFetch } from "undici"
import { outgoingHeaders } from "@cmoniq/cmoniq-logging"
import { getLogger } from "./logging/logger.js"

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

export interface NextHopCall {
  /** The address of the next hop, without the path of the protocol. */
  baseUrl: string
  /** The path of the protocol; the next hop speaks the same protocol as the caller. */
  path: string
  /** The headers of the caller. */
  headers: Record<string, string | string[] | undefined>
  /** The body of the call, as the caller sent it. */
  body: Buffer
  /** The time the call may take. */
  timeoutSeconds: number
  /** The call the gateway uses; the tests give one of their own. */
  fetchImpl?: typeof fetch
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
  const timer = setTimeout(() => controller.abort(), call.timeoutSeconds * 1000 + ABORT_GRACE_MS)
  // The tests give a call of their own; only a real call needs a dispatcher of its own.
  const dispatcher = call.fetchImpl ? undefined : dispatcherFor(call.timeoutSeconds)
  const release = () => {
    clearTimeout(timer)
    // The dispatcher is closed with the answer: closing it earlier would cut the stream.
    void dispatcher?.close()
  }
  try {
    const send: CallWithDispatcher = call.fetchImpl ?? (undiciFetch as unknown as CallWithDispatcher)
    const init: RequestInit & { dispatcher?: Agent } = {
      method: "POST",
      headers: { ...headersForNextHop(call.headers), ...traceHeaders() },
      body: new Uint8Array(call.body),
      signal: controller.signal,
    }
    if (dispatcher) init.dispatcher = dispatcher
    const response = await send(`${call.baseUrl}${call.path}`, init)
    return { ok: true, response, release }
  } catch (reason) {
    release()
    return { ok: false, reason: messageOf(reason), cause: asError(reason) }
  }
}

/**
 * The dispatcher of a call that the gateway carries to the next hop.
 *
 * The global fetch of node gives up on the answer of a hop after 300 seconds, whatever the
 * configuration of the gateway says; a call that may take longer needs a dispatcher whose
 * timeouts follow the configuration.
 */
function dispatcherFor(timeoutSeconds: number): Agent {
  const timeoutMs = timeoutSeconds * 1000
  return new Agent({
    connectTimeout: timeoutMs,
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
  })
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
