import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { withRequestContext, type OutcomeLine } from "@cmoniq/cmoniq-logging"
import { resolveCacheKnobs } from "./cache-config.js"
import { isModelsRouteCandidate, resolveModelsRoute, resolveProtocolRoute, type SquirrelevantConfig } from "./config.js"
import { controlCall } from "./controlled-call.js"
import { CacheEpochs } from "./epoch.js"
import { getLogger } from "./logging/logger.js"
import { reportDebug, reportRefusal, reportWarning } from "./logging/output.js"
import { abortableNextHop } from "./abort-upstream.js"
import { NextHopPool, writeAnswer } from "./next-hop.js"
import { RecallStore } from "./recall-store.js"
import { isSquirrelevantRuntimeEnabled } from "./runtime-toggle.js"
import { handleSessionsRequest, SESSIONS_PATH } from "./session-api.js"
import { callerSessionScopeOf, fallbackSessionKey, headerSessionOf } from "./session-key.js"
import { UPSTREAM_BAD_REQUEST_STATUS } from "./upstream-error.js"
import { EMPTY_TOKEN_USAGE } from "./usage-tap.js"
import {
  bodyRefusal,
  healthMethodRefusal,
  methodRefusal,
  missingRecallRouteRefusal,
  nextHopRefusal,
  recallMethodRefusal,
  routeRefusal,
  unknownRecallRouteRefusal,
} from "./refusals.js"

/** The size of a model call that the gateway accepts. */
export const MAX_BODY_BYTES = 16 * 1024 * 1024

/** The fields of the outcome line of every model call; the library adds `duration_ms`. */
export const CALL_FIELDS = [
  "path",
  "next_hop",
  "switched",
  "session",
  "bytes_in",
  "bytes_out",
  "cuts",
  "cuts_deferred",
  "epoch_flushed",
  "tokens_in",
  "tokens_out",
  "cache_read_tokens",
  "cache_write_tokens",
  "status",
] as const

/** The path of the route that gives back what the control cut. */
export const RECALL_PATH = "/recall"

/** The path of the route that tells whether the gateway is alive. */
export const HEALTH_PATH = "/health"

export interface ServerDependencies {
  /** The configuration as it is now; the switch of the developer is read from here. */
  config: () => SquirrelevantConfig
  /** The call the gateway uses; the tests give one of their own. */
  fetchImpl?: typeof fetch
  /** Environment checked for Cmoniq runtime toggles (`CMONIQ_DISABLED`, `CMONIQ_TOOLS_FILE`). */
  env?: NodeJS.ProcessEnv
}

/**
 * The gateway in front of the model providers and in front of quotapus.
 *
 * The gateway takes a model call of a caller, carries it to the next hop of its protocol and
 * carries the answer back. It holds no key: the key of the caller travels with the call and
 * belongs to the next hop.
 */
export class SquirrelevantServer {
  private server?: Server
  private readonly startedAt = Date.now()
  /** The epochs of the sessions: what every session holds while its cache is warm (SRQ-SRT-011). */
  private readonly epochs = new CacheEpochs()
  /** Pooled upstream HTTP/TLS dispatchers keyed by configured timeout seconds. */
  private readonly nextHopPool = new NextHopPool()
  /** Aborted by `close()` so in-flight upstream calls terminate immediately on stop. */
  private readonly shutdownController = new AbortController()

  constructor(private readonly dependencies: ServerDependencies) {}

  /** Binds the gateway to the loopback interface and answers the port it listens on. */
  async listen(port: number): Promise<number> {
    const server = createServer((request, response) => {
      // The trace of the caller travels with the request: every line of the gateway carries it.
      void withRequestContext(request.headers, () => this.handle(request, response))
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(port, "127.0.0.1", () => resolve())
    })
    this.server = server
    return (server.address() as AddressInfo).port
  }

  /** The address the gateway listens on. */
  get address(): string {
    const address = this.server?.address()
    if (!address || typeof address === "string") return ""
    return `127.0.0.1:${address.port}`
  }

  /** The time the gateway has been serving. */
  get uptimeSeconds(): number {
    return Math.round((Date.now() - this.startedAt) / 1000)
  }

  /** Stops the gateway and aborts open caller and upstream calls immediately. */
  async close(): Promise<void> {
    this.shutdownController.abort(new Error("gateway shutting down"))
    const server = this.server
    this.server = undefined
    server?.closeAllConnections()
    server?.close()
    await this.nextHopPool.destroy()
  }

  /**
   * Forwards one call of a caller to the next hop of its protocol and answers the caller.
   *
   * Every model call ends in one outcome line with the fields of `CALL_FIELDS`; a refusal is
   * that line too, so a way out cannot lose a field (the library marks a forgotten one).
   */
  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const rawUrl = request.url ?? "/"
    const queryIndex = rawUrl.indexOf("?")
    const path = queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl
    const query = queryIndex >= 0 ? rawUrl.slice(queryIndex) : ""
    if (path === HEALTH_PATH) {
      this.answerHealth(request, response)
      return
    }
    if (path === RECALL_PATH || path.startsWith(`${RECALL_PATH}/`)) {
      this.answerRecall(path, request, response)
      return
    }
    if (path === SESSIONS_PATH || path.startsWith(`${SESSIONS_PATH}/`)) {
      handleSessionsRequest(path, request, response, {
        epochs: this.epochs,
        config: this.dependencies.config(),
      })
      return
    }
    if (request.method === "GET" && isModelsRouteCandidate(path)) {
      await this.answerModels(path, query, request, response)
      return
    }
    const config = this.dependencies.config()
    const switched = this.effectiveSwitch(config)
    using call = getLogger().outcomeLine("call", CALL_FIELDS)
    call.set({ path, switched, session: headerSessionOf(request.headers) })
    if (request.method !== "POST") {
      refuseBeforeForwarding(call, response, 405, "method_not_allowed", methodRefusal(request.method ?? "", path))
      return
    }
    const route = resolveProtocolRoute(path, config)
    if (!route) {
      refuseBeforeForwarding(call, response, 404, "not_found", routeRefusal(path))
      return
    }
    const body = await readBody(request)
    if (!body.ok) {
      refuseBeforeForwarding(call, response, 413, "body_too_large", bodyRefusal(body.reason, MAX_BODY_BYTES))
      return
    }

    const headerSession = headerSessionOf(request.headers)
    const parsedBody = headerSession === null ? parseJsonBuffer(body.value) : undefined
    const session = headerSession ?? (parsedBody !== undefined ? fallbackSessionKey(parsedBody, request.headers) : null)
    const callerScope = headerSession ?? (parsedBody !== undefined ? callerSessionScopeOf(request.headers, parsedBody) : null)
    if (session && callerScope) this.epochs.recordCallerScope(session, callerScope, body.value.length)
    const knobs = resolveCacheKnobs(config.cache, path, route.protocolPath)
    const controlled = switched
      ? controlCall({
          body: body.value,
          parsedBody,
          config,
          path,
          session,
          knobs,
          epochs: this.epochs,
        })
      : { body: body.value, cuts: 0, cutsDeferred: 0, epochFlushed: false, pressure: undefined, flushRollback: undefined }
    const hop = route.nextHop
    call.set({
      next_hop: hop,
      session,
      bytes_in: body.value.length,
      bytes_out: controlled.body.length,
      cuts: controlled.cuts,
      cuts_deferred: controlled.cutsDeferred,
      epoch_flushed: controlled.epochFlushed,
    })
    const outcome = await abortableNextHop({
      response,
      shutdown: this.shutdownController.signal,
      pool: this.nextHopPool,
      fetchImpl: this.dependencies.fetchImpl,
      timeoutSeconds: config.timeoutSeconds,
      call: {
        method: "POST",
        baseUrl: hop,
        path: route.protocolPath,
        headers: request.headers,
        body: controlled.body,
      },
    })
    if (!outcome.ok) {
      const message = nextHopRefusal(outcome.reason, hop)
      call.set({ ...EMPTY_TOKEN_USAGE, status: 502 })
      call.end("failed", { level: "ERROR", message, err: outcome.cause })
      answerJson(response, 502, { error: { kind: "next_hop_unreachable", message } })
      return
    }
    const { usage, errorExcerpt } = await writeAnswer(response, outcome.response, outcome.release, path)
    if (outcome.response.status === UPSTREAM_BAD_REQUEST_STATUS) {
      const epochRolledBack =
        session !== null && controlled.flushRollback !== undefined
          ? this.epochs.rollbackFlush(session, controlled.flushRollback)
          : false
      reportWarning("the next hop rejected the call with HTTP 400", "squirrelevant.call.upstream_bad_request", undefined, {
        path,
        session,
        cuts: controlled.cuts,
        epoch_flushed: controlled.epochFlushed,
        epoch_rolled_back: epochRolledBack,
        excerpt: errorExcerpt,
      })
    }
    const promptTokens = (usage.tokens_in ?? 0) + (usage.cache_read_tokens ?? 0) + (usage.cache_write_tokens ?? 0)
    if (session && promptTokens > 0) this.epochs.recordUsage(session, promptTokens, controlled.pressure)
    call.set({ ...usage, status: outcome.response.status })
    call.end("answered", { message: "the next hop answered the call" })
  }

  /** Answers the liveness probe without writing an outcome line to the run archive. */
  private answerHealth(request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== "GET") {
      const message = healthMethodRefusal(request.method ?? "", HEALTH_PATH)
      reportRefusal(message, "squirrelevant.health.refused")
      answerJson(response, 405, { error: { kind: "method_not_allowed", message } })
      return
    }
    const config = this.dependencies.config()
    answerJson(response, 200, {
      ok: true,
      status: "ok",
      service: "squirrelevant",
      switched: this.effectiveSwitch(config),
      uptimeSeconds: this.uptimeSeconds,
    })
  }

  /** Forwards read-only `GET` model-list probes transparently without emitting model-call telemetry. */
  private async answerModels(
    path: string,
    query: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const config = this.dependencies.config()
    const route = resolveModelsRoute(path, config)
    if (!route) {
      const message = routeRefusal(path)
      reportDebug(message, "squirrelevant.models.not_found", { path })
      answerJson(response, 404, { error: { kind: "not_found", message } })
      return
    }
    const outcome = await abortableNextHop({
      response,
      shutdown: this.shutdownController.signal,
      pool: this.nextHopPool,
      fetchImpl: this.dependencies.fetchImpl,
      timeoutSeconds: config.timeoutSeconds,
      call: {
        method: "GET",
        baseUrl: route.nextHop,
        path: `${route.upstreamPath}${query}`,
        headers: request.headers,
      },
    })
    if (!outcome.ok) {
      const message = nextHopRefusal(outcome.reason, route.nextHop)
      reportWarning(message, "squirrelevant.models.failed", outcome.cause, { path, next_hop: route.nextHop })
      answerJson(response, 502, { error: { kind: "next_hop_unreachable", message } })
      return
    }
    await writeAnswer(response, outcome.response, outcome.release, path)
    reportDebug("the next hop answered the model-list call", "squirrelevant.models.answered", {
      path,
      next_hop: route.nextHop,
      status: outcome.response.status,
    })
  }

  /** Effective pruning state: requires both local `config.switch` and Cmoniq runtime toggle. */
  private effectiveSwitch(config: SquirrelevantConfig): boolean {
    if (!config.switch) return false
    return isSquirrelevantRuntimeEnabled(this.dependencies.env)
  }

  /** Answers the request for what the control cut under an id (SRQ-SRT-005). */
  private answerRecall(path: string, request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== "GET") {
      const message = recallMethodRefusal(request.method ?? "", path)
      reportRefusal(message, "squirrelevant.recall.refused")
      answerJson(response, 405, { error: { kind: "method_not_allowed", message } })
      return
    }
    const id = decodeURIComponent(path.slice(RECALL_PATH.length).replace(/^\//, ""))
    if (id.length === 0) {
      const message = missingRecallRouteRefusal(path)
      reportRefusal(message, "squirrelevant.recall.refused")
      answerJson(response, 404, { error: { kind: "not_found", message } })
      return
    }
    const config = this.dependencies.config()
    const store = new RecallStore(config.storePath, config.retentionSeconds)
    const found = store.get(id)
    if (!found) {
      const message = unknownRecallRouteRefusal(id, config.storePath, store.ids())
      reportRefusal(message, "squirrelevant.recall.refused")
      answerJson(response, 404, { error: { kind: "not_found", message } })
      return
    }
    answerJson(response, 200, { id, kind: found.kind, text: found.text })
  }
}

/**
 * Reads the body of a call as the caller sent it.
 *
 * The body is read as bytes and not as text, so that it can travel unchanged.
 */
async function readBody(
  request: IncomingMessage,
): Promise<{ ok: true; value: Buffer } | { ok: false; reason: string }> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) {
      return { ok: false, reason: `the call is larger than ${MAX_BODY_BYTES} bytes` }
    }
    chunks.push(buffer)
  }
  return { ok: true, value: Buffer.concat(chunks) }
}

/**
 * Refuses a call before it reaches the next hop: nothing was read or sent on, so the fields
 * of the bytes, cuts, and upstream usage do not apply.
 */
function refuseBeforeForwarding(
  call: OutcomeLine<(typeof CALL_FIELDS)[number]>,
  response: ServerResponse,
  status: number,
  kind: string,
  message: string,
): void {
  call.set({
    next_hop: null,
    bytes_in: null,
    bytes_out: null,
    cuts: null,
    cuts_deferred: null,
    epoch_flushed: null,
    ...EMPTY_TOKEN_USAGE,
    status,
  })
  // The caller sent a wrong call and the gateway refused it as it should: a person may look (WARN),
  // but nothing failed here, so no ERROR that keeps the archive for 150 days.
  call.end("refused", { level: "WARN", message })
  answerJson(response, status, { error: { kind, message } })
}

/** Parses a JSON request buffer once, returning `undefined` when the payload is not JSON. */
function parseJsonBuffer(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString("utf8")) as unknown
  } catch {
    return undefined
  }
}

/** Answers a caller with a JSON body. */
function answerJson(response: ServerResponse, status: number, body: unknown): void {
  if (response.destroyed || response.writableEnded) return
  const text = JSON.stringify(body)
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  })
  response.end(text)
}
