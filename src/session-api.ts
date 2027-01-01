/**
 * Loopback session inspection and reset endpoints for IDE hooks (SRQ-SRT-019).
 *
 * Exposes live in-memory epoch metrics and TTL-verified recall pointers over loopback HTTP
 * while keeping upstream model responses byte-for-byte unchanged (SRQ-SRT-008).
 */

import type { IncomingMessage, ServerResponse } from "node:http"
import type { SquirrelevantConfig } from "./config.js"
import type { CacheEpochs, CompactionAdvisory, SessionRecallRecord } from "./epoch.js"
import { reportDebug, reportNote, reportWarning } from "./logging/output.js"
import { RecallStore } from "./recall-store.js"
import type { SessionUsageSummary } from "./session-usage.js"

/** Base route prefix for loopback session status and reset endpoints. */
export const SESSIONS_PATH = "/sessions"

/** One live recall pointer verified against the recall store. */
export interface ActiveRecallPointer {
  /** Recall identifier usable with `squirrelevant recall <id>`. */
  readonly id: string
  /** Cut category stored under this identifier. */
  readonly kind: "area" | "section" | "span"
  /** Concise non-secret description of what was cut. */
  readonly summary: string
}

/** JSON document returned by `GET /sessions/<id>`. */
export interface SessionStatusPayload {
  /** Resolved internal session key tracked by the gateway. */
  readonly session: string
  /** Total prompt tokens observed on the previous upstream response, or null before the first response. */
  readonly lastPromptTokens: number | null
  /** Number of eligible cuts currently held while the provider cache is warm. */
  readonly heldCuts: number
  /** Estimated bytes saved by currently held cuts. */
  readonly heldBytes: number
  /** Whether a high-pressure deep clean has run in the current epoch (SRQ-SRT-021). */
  readonly deepCleanApplied: boolean
  /** Compaction advisory state for this session (SRQ-SRT-021). */
  readonly compaction: CompactionAdvisory
  /** Newest non-expired recall pointers for this session, capped by `compaction.maxPreservedRecallIds`. */
  readonly activeRecallIds: readonly ActiveRecallPointer[]
  /** Lifetime observed token usage accumulated per `(nextHop, model)` across this session (SRQ-SRT-023). */
  readonly usage: SessionUsageSummary
}

/** Dependencies required to serve `/sessions/...` requests. */
export interface SessionApiDependencies {
  readonly epochs: CacheEpochs
  readonly config: SquirrelevantConfig
}

/** The refusal of a session id that names no active session. */
function refusalOfUnknownSession(id: string): string {
  return `REFUSED: no active session matched "${id}". Use the session id of the IDE; a session is active from its first model call through squirrelevant until it was idle for too long.`
}

/**
 * Handles `GET /sessions/<id>` and `POST /sessions/<id>/reset` on the loopback gateway.
 *
 * Unknown sessions answer 404 and unsupported methods answer 405 without touching model call logs.
 */
export function handleSessionsRequest(
  path: string,
  request: IncomingMessage,
  response: ServerResponse,
  deps: SessionApiDependencies,
): void {
  const rest = path.slice(SESSIONS_PATH.length).replace(/^\//, "")
  if (rest.length === 0) {
    refuseSessionRequest(response, 404, "not_found", `REFUSED: session path ${path} names no session id; use ${SESSIONS_PATH}/<session-id>.`)
    return
  }
  const segments = rest.split("/")
  if (segments.length === 1) {
    handleSessionStatus(decodeSegment(segments[0]!), request, response, deps)
    return
  }
  if (segments.length === 2 && segments[1] === "reset") {
    handleSessionReset(decodeSegment(segments[0]!), request, response, deps)
    return
  }
  if (segments.length === 2 && segments[1] === "ack-advisory") {
    handleAckAdvisory(decodeSegment(segments[0]!), request, response, deps)
    return
  }
  refuseSessionRequest(response, 404, "not_found", `REFUSED: unknown session route ${path}. The routes are ${SESSIONS_PATH}/<session-id>, and /reset and /ack-advisory below it.`)
}

/** Answers `GET /sessions/<id>` with live epoch metrics and verified active recall pointers. */
function handleSessionStatus(
  id: string,
  request: IncomingMessage,
  response: ServerResponse,
  deps: SessionApiDependencies,
): void {
  if (request.method !== "GET") {
    refuseSessionRequest(
      response,
      405,
      "method_not_allowed",
      `REFUSED: ${request.method ?? ""} is not allowed on ${SESSIONS_PATH}/${id}; use GET.`,
    )
    return
  }
  const snapshot = deps.epochs.snapshot(id)
  if (!snapshot) {
    refuseSessionRequest(response, 404, "not_found", refusalOfUnknownSession(id))
    return
  }
  const store = new RecallStore(deps.config.storePath, deps.config.retentionSeconds)
  const activeRecallIds = selectActiveRecalls(
    snapshot.recalls,
    store,
    deps.config.compaction.maxPreservedRecallIds,
  )
  const payload: SessionStatusPayload = {
    session: snapshot.session,
    lastPromptTokens: snapshot.lastPromptTokens,
    heldCuts: snapshot.heldCuts,
    heldBytes: snapshot.heldBytes,
    deepCleanApplied: snapshot.deepCleanApplied,
    compaction: snapshot.compaction,
    activeRecallIds,
    usage: snapshot.usage,
  }
  writeJson(response, 200, payload)
}

/** Answers `POST /sessions/<id>/ack-advisory` so hooks trigger or nudge compaction once per epoch. */
function handleAckAdvisory(
  id: string,
  request: IncomingMessage,
  response: ServerResponse,
  deps: SessionApiDependencies,
): void {
  if (request.method !== "POST") {
    refuseSessionRequest(
      response,
      405,
      "method_not_allowed",
      `REFUSED: ${request.method ?? ""} is not allowed on ${SESSIONS_PATH}/${id}/ack-advisory; use POST.`,
    )
    return
  }
  const resolved = deps.epochs.ackAdvisory(id)
  if (!resolved) {
    refuseSessionRequest(response, 404, "not_found", refusalOfUnknownSession(id))
    return
  }
  writeJson(response, 200, { ok: true, session: resolved })
}

/** Answers `POST /sessions/<id>/reset` by clearing the resolved session's in-memory state. */
function handleSessionReset(
  id: string,
  request: IncomingMessage,
  response: ServerResponse,
  deps: SessionApiDependencies,
): void {
  if (request.method !== "POST") {
    refuseSessionRequest(
      response,
      405,
      "method_not_allowed",
      `REFUSED: ${request.method ?? ""} is not allowed on ${SESSIONS_PATH}/${id}/reset; use POST.`,
    )
    return
  }
  const resolved = deps.epochs.resetSession(id)
  if (!resolved) {
    refuseSessionRequest(response, 404, "not_found", refusalOfUnknownSession(id))
    return
  }
  reportNote("the epoch of the session was reset by hook request", "squirrelevant.session.reset", {
    session: resolved,
  })
  writeJson(response, 200, { ok: true, session: resolved })
}

/**
 * Selects up to `limit` newest recall records that still exist and have not expired in `store`.
 *
 * Returns newest entries first so compaction summarizers preserve the freshest recoverable cuts.
 */
export function selectActiveRecalls(
  recalls: readonly SessionRecallRecord[],
  store: RecallStore,
  limit: number,
): ActiveRecallPointer[] {
  if (limit <= 0 || recalls.length === 0) return []
  const selected: ActiveRecallPointer[] = []
  const seen = new Set<string>()
  for (let index = recalls.length - 1; index >= 0 && selected.length < limit; index -= 1) {
    const record = recalls[index]!
    if (seen.has(record.id)) continue
    seen.add(record.id)
    if (store.get(record.id) === undefined) continue
    selected.push({ id: record.id, kind: record.kind, summary: record.summary })
  }
  return selected
}

/** Decodes a URL path segment safely without throwing on malformed percent-encoding. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/** Logs a session endpoint refusal (404 at DEBUG, 405 at WARN) and writes a structured JSON answer. */
function refuseSessionRequest(
  response: ServerResponse,
  status: number,
  kind: string,
  message: string,
): void {
  if (status === 404) {
    reportDebug(message, "squirrelevant.session.not_found")
  } else {
    reportWarning(message, "squirrelevant.session.refused")
  }
  writeJson(response, status, { error: { kind, message } })
}

/** Writes a JSON response with explicit content-type and byte length. */
function writeJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  })
  response.end(text)
}
