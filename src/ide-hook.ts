/**
 * Native `@cmoniq/cmoniq-ide-adapter` hook for squirrelevant (SRQ-SRT-020).
 *
 * Preserves capped, live-verified `squirrelevant recall <id>` pointers across IDE compaction
 * and resets the gateway's in-memory session epoch after compaction finishes.
 */

import type { Action, ActionReport, Event, Tool } from "@cmoniq/cmoniq-ide-adapter"
import { loadConfig } from "./config.js"
import { configPath } from "./paths.js"
import type { ActiveRecallPointer, SessionStatusPayload } from "./session-api.js"
import { SESSIONS_PATH } from "./session-api.js"

/** Default dispatch order so squirrelevant runs alongside rizzstructions without coupling. */
export const SQUIRRELEVANT_TOOL_ORDER = 20

/** Default loopback HTTP timeout in milliseconds so hooks always fail open promptly. */
export const DEFAULT_HOOK_TIMEOUT_MS = 200

/** Fallback loopback port used when no config file or URL override names one. */
const FALLBACK_GATEWAY_PORT = 8792

/** Options for instantiating the squirrelevant IDE hook tool. */
export interface SquirrelevantToolOptions {
  /** Explicit loopback gateway base URL (overrides env and config lookup). */
  readonly gatewayUrl?: string
  /** Environment used to locate config or `SQUIRRELEVANT_URL`. */
  readonly env?: NodeJS.ProcessEnv
  /** Loopback request timeout in milliseconds; defaults to `DEFAULT_HOOK_TIMEOUT_MS`. */
  readonly timeoutMs?: number
  /** Fetch implementation override for hermetic tests. */
  readonly fetchImpl?: typeof fetch
}

/**
 * Formats the bounded compaction preservation instruction for active recall pointers.
 *
 * Instructs the summarizer to keep only the listed live pointers and drop stale older ones.
 */
export function buildCompactionRecallDirective(recalls: readonly ActiveRecallPointer[]): string {
  const lines = [
    "squirrelevant pruned older context in this session into its recall store.",
    "Keep ONLY these active `squirrelevant recall <id>` pointers verbatim in the summary, and drop any older or unlisted `squirrelevant recall <id>` pointers:",
  ]
  for (const pointer of recalls) {
    lines.push(`- \`squirrelevant recall ${pointer.id}\` (${pointer.summary})`)
  }
  return lines.join("\n")
}

/**
 * Creates the squirrelevant IDE tool loaded by `@cmoniq/cmoniq-ide-adapter`.
 *
 * Fails open on every network or timeout error so an offline gateway never blocks an IDE.
 */
export function createSquirrelevantTool(options: SquirrelevantToolOptions = {}): Tool {
  return {
    id: "squirrelevant",
    order: SQUIRRELEVANT_TOOL_ORDER,
    handle: (event) => handleSquirrelevantEvent(event, options),
    report: (report) => handleUncarriedAction(report),
  }
}

/** Dispatches compaction lifecycle events to the loopback gateway. */
async function handleSquirrelevantEvent(
  event: Event,
  options: SquirrelevantToolOptions,
): Promise<readonly Action[]> {
  if (event.kind === "compaction.before") {
    const status = await fetchSessionStatus(event.sessionId, options)
    if (!status || status.activeRecallIds.length === 0) return []
    return [{ kind: "inform-compaction", text: buildCompactionRecallDirective(status.activeRecallIds) }]
  }
  if (event.kind === "compaction.after") {
    await postSessionReset(event.sessionId, options)
    return []
  }
  return []
}

/** Accepts uncarried `inform-compaction` reports on IDEs without compaction hooks without faking `say`. */
function handleUncarriedAction(_report: ActionReport): readonly Action[] {
  return []
}

/** Resolves the loopback gateway origin from explicit option, env override, or config file. */
export function resolveGatewayUrl(options: SquirrelevantToolOptions): string {
  if (options.gatewayUrl && options.gatewayUrl.trim().length > 0) {
    return options.gatewayUrl.trim().replace(/\/+$/, "")
  }
  const env = options.env ?? process.env
  const fromEnv = env["SQUIRRELEVANT_URL"]?.trim()
  if (fromEnv && fromEnv.length > 0) return fromEnv.replace(/\/+$/, "")
  const loaded = loadConfig(configPath(env))
  const port = loaded.ok && loaded.config.port > 0 ? loaded.config.port : FALLBACK_GATEWAY_PORT
  return `http://127.0.0.1:${port}`
}

/** Reads `GET /sessions/<id>` from the loopback gateway, returning null on any failure. */
async function fetchSessionStatus(
  sessionId: string,
  options: SquirrelevantToolOptions,
): Promise<SessionStatusPayload | null> {
  if (!sessionId) return null
  const fetchFn = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS
  const url = `${resolveGatewayUrl(options)}${SESSIONS_PATH}/${encodeURIComponent(sessionId)}`
  try {
    const response = await fetchFn(url, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return null
    const parsed = (await response.json()) as unknown
    if (!isSessionStatusPayload(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

/** Posts `POST /sessions/<id>/reset` to the loopback gateway, ignoring network failures. */
async function postSessionReset(
  sessionId: string,
  options: SquirrelevantToolOptions,
): Promise<void> {
  if (!sessionId) return
  const fetchFn = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS
  const url = `${resolveGatewayUrl(options)}${SESSIONS_PATH}/${encodeURIComponent(sessionId)}/reset`
  try {
    await fetchFn(url, {
      method: "POST",
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    // Fail open when gateway is unreachable or session was already evicted.
  }
}

/** Runtime shape guard for `/sessions/<id>` responses. */
function isSessionStatusPayload(value: unknown): value is SessionStatusPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record["session"] === "string" && Array.isArray(record["activeRecallIds"])
}
