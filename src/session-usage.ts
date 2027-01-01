/**
 * Per-session lifetime token usage tracking and optional fail-open quotapus reporting (SRQ-SRT-023).
 *
 * Accumulates observed upstream token totals per `(nextHop, model)` across a session's lifetime
 * (surviving compaction resets) and best-effort pushes strictly anonymized token summaries to
 * `quotapus` (`POST /v1/usage/sessions`) when a target is configured or registered. Makes zero
 * network calls when `quotapus` is not configured/registered and fails open silently on error.
 */

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { cmoniqToolsPath, readCmoniqToolEntry, xdgConfigHome } from "@cmoniq/cmoniq-config"
import { connectTo } from "@cmoniq/cmoniq-logging"
import { reportDebug } from "./logging/output.js"
import type { TokenUsage } from "./usage-tap.js"

/** Default HTTP timeout for best-effort session usage pushes to quotapus. */
export const DEFAULT_USAGE_REPORT_TIMEOUT_MS = 1_500

/** Lifetime observed token usage for one `(nextHop, model)` bucket inside a session. */
export interface SessionModelUsage {
  readonly nextHop: string
  readonly model: string
  readonly calls: number
  readonly tokensIn: number
  readonly tokensOut: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly firstCallAt: string
  readonly lastCallAt: string
}

/** Aggregated lifetime token usage exposed on `GET /sessions/<id>` (SRQ-SRT-023). */
export interface SessionUsageSummary {
  readonly calls: number
  readonly tokensIn: number
  readonly tokensOut: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly byModel: readonly SessionModelUsage[]
}

/** Mutable internal accumulator for one `(nextHop, model)` bucket. */
export interface MutableSessionModelUsage {
  readonly nextHop: string
  readonly model: string
  calls: number
  tokensIn: number
  tokensOut: number
  cacheReadTokens: number
  cacheWriteTokens: number
  firstCallAt: string
  lastCallAt: string
}

/** Strictly anonymized session usage payload sent to `POST /v1/usage/sessions`. */
export interface SessionUsageReportPayload {
  readonly sessionId: string
  readonly provider: string
  readonly model: string
  readonly calls: number
  readonly tokensIn: number
  readonly tokensOut: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly firstCallAt: string
  readonly lastCallAt: string
  readonly updatedAt: string
}

/** Resolved `quotapus` HTTP reporting target, if configured or registered. */
export interface QuotapusUsageTarget {
  readonly baseUrl: string
  readonly apiToken?: string
}

/** Empty lifetime usage summary returned before any model call reports token counts. */
export const EMPTY_SESSION_USAGE: SessionUsageSummary = Object.freeze({
  calls: 0,
  tokensIn: 0,
  tokensOut: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  byModel: Object.freeze([]),
})

/** Tells whether an upstream `TokenUsage` snapshot carries at least one observed token count. */
export function hasObservedTokens(usage: TokenUsage): boolean {
  return (
    usage.tokens_in !== null ||
    usage.tokens_out !== null ||
    usage.cache_read_tokens !== null ||
    usage.cache_write_tokens !== null
  )
}

/** Extracts the requested `model` string from a parsed JSON request body, or `"unknown"`. */
export function extractRequestModel(parsedBody: unknown): string {
  if (typeof parsedBody !== "object" || parsedBody === null || Array.isArray(parsedBody)) {
    return "unknown"
  }
  const raw = (parsedBody as Record<string, unknown>)["model"]
  if (typeof raw !== "string") return "unknown"
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : "unknown"
}

/** Records one completed call's token usage into a session's per-`(nextHop, model)` map. */
export function recordModelTokenUsage(
  buckets: Map<string, MutableSessionModelUsage>,
  input: {
    readonly nextHop: string
    readonly model: string
    readonly usage: TokenUsage
    readonly nowIso: string
  },
): SessionModelUsage {
  const key = `${input.nextHop}\0${input.model}`
  let entry = buckets.get(key)
  if (!entry) {
    entry = {
      nextHop: input.nextHop,
      model: input.model,
      calls: 0,
      tokensIn: 0,
      tokensOut: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      firstCallAt: input.nowIso,
      lastCallAt: input.nowIso,
    }
    buckets.set(key, entry)
  }
  entry.calls += 1
  entry.tokensIn += nonNegativeToken(input.usage.tokens_in)
  entry.tokensOut += nonNegativeToken(input.usage.tokens_out)
  entry.cacheReadTokens += nonNegativeToken(input.usage.cache_read_tokens)
  entry.cacheWriteTokens += nonNegativeToken(input.usage.cache_write_tokens)
  entry.lastCallAt = input.nowIso
  return { ...entry }
}

/** Builds a read-only lifetime token usage summary from a session's accumulator map. */
export function snapshotSessionUsage(
  buckets: ReadonlyMap<string, MutableSessionModelUsage>,
): SessionUsageSummary {
  if (buckets.size === 0) return EMPTY_SESSION_USAGE
  let calls = 0
  let tokensIn = 0
  let tokensOut = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  const byModel: SessionModelUsage[] = []
  for (const entry of buckets.values()) {
    calls += entry.calls
    tokensIn += entry.tokensIn
    tokensOut += entry.tokensOut
    cacheReadTokens += entry.cacheReadTokens
    cacheWriteTokens += entry.cacheWriteTokens
    byModel.push({ ...entry })
  }
  byModel.sort((a, b) => a.model.localeCompare(b.model) || a.nextHop.localeCompare(b.nextHop))
  return { calls, tokensIn, tokensOut, cacheReadTokens, cacheWriteTokens, byModel }
}

/** Infers a coarse, IDE-agnostic provider slug from next-hop URL and model identifier. */
export function inferProviderLabel(nextHop: string, model: string): string {
  const lowerModel = model.toLowerCase()
  const lowerHop = nextHop.toLowerCase()
  if (lowerHop.includes("anthropic") || lowerModel.startsWith("claude")) return "claude"
  if (
    lowerHop.includes("openai") ||
    lowerModel.startsWith("gpt-") ||
    lowerModel.startsWith("o1") ||
    lowerModel.startsWith("o3") ||
    lowerModel.startsWith("o4") ||
    lowerModel.includes("codex")
  ) {
    return "openai"
  }
  if (lowerHop.includes("googleapis") || lowerModel.startsWith("gemini")) return "google"
  if (lowerHop.includes("minimax") || lowerModel.startsWith("minimax")) return "minimax"
  try {
    const host = new URL(nextHop).hostname.toLowerCase()
    if (host === "127.0.0.1" || host === "localhost" || host === "::1") return "local"
    return host.replace(/[^a-z0-9.-]/g, "") || "unknown"
  } catch {
    return "unknown"
  }
}

/**
 * Resolves the optional `quotapus` HTTP reporting target.
 *
 * Precedence:
 * 1. Explicit `configQuotapusUrl` (`""` disables reporting completely).
 * 2. `QUOTAPUS_REMOTE_URL` env var (`""` opts out of auto-discovery).
 * 3. Registered and enabled `tools.quotapus` in `cmoniq-tools.json` + local `quotapus/config.json` port.
 *
 * Returns `undefined` when none is configured or registered so standalone users make zero network calls.
 */
export function resolveQuotapusUsageTarget(
  configQuotapusUrl: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): QuotapusUsageTarget | undefined {
  const apiToken = env.QUOTAPUS_API_TOKEN?.trim() || undefined
  if (configQuotapusUrl !== undefined) {
    const trimmed = configQuotapusUrl.trim()
    if (trimmed.length === 0) return undefined
    return { baseUrl: trimmed.replace(/\/+$/, ""), ...(apiToken ? { apiToken } : {}) }
  }
  if (Object.prototype.hasOwnProperty.call(env, "QUOTAPUS_REMOTE_URL")) {
    const remote = (env.QUOTAPUS_REMOTE_URL ?? "").trim()
    if (remote.length === 0) return undefined
    return { baseUrl: remote.replace(/\/+$/, ""), ...(apiToken ? { apiToken } : {}) }
  }
  const entry = readRegisteredQuotapus(env)
  if (!entry || entry.enabled === false) return undefined
  const localPort = readLocalQuotapusPort(env)
  if (localPort === undefined) return undefined
  return { baseUrl: `http://127.0.0.1:${localPort}`, ...(apiToken ? { apiToken } : {}) }
}

/**
 * Best-effort reports anonymized session token totals to `quotapus` (`POST /v1/usage/sessions`).
 *
 * Never throws and never writes to stdout/stderr; failures are recorded strictly at debug level.
 */
export function maybeReportSessionUsage(input: {
  readonly sessionId: string
  readonly nextHop: string
  readonly bucket: SessionModelUsage
  readonly configQuotapusUrl: string | undefined
  readonly env?: NodeJS.ProcessEnv
  readonly fetchImpl?: typeof fetch
}): void {
  const target = resolveQuotapusUsageTarget(input.configQuotapusUrl, input.env)
  if (!target) return
  void reportSessionUsageToQuotapus(
    {
      sessionId: input.sessionId,
      provider: inferProviderLabel(input.nextHop, input.bucket.model),
      model: input.bucket.model,
      calls: input.bucket.calls,
      tokensIn: input.bucket.tokensIn,
      tokensOut: input.bucket.tokensOut,
      cacheReadTokens: input.bucket.cacheReadTokens,
      cacheWriteTokens: input.bucket.cacheWriteTokens,
      firstCallAt: input.bucket.firstCallAt,
      lastCallAt: input.bucket.lastCallAt,
      updatedAt: input.bucket.lastCallAt,
    },
    target,
    { fetchImpl: input.fetchImpl },
  )
}

export async function reportSessionUsageToQuotapus(
  payload: SessionUsageReportPayload,
  target: QuotapusUsageTarget,
  options: {
    readonly fetchImpl?: typeof fetch
    readonly timeoutMs?: number
  } = {},
): Promise<boolean> {
  const fetchFn = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_USAGE_REPORT_TIMEOUT_MS
  const url = `${target.baseUrl}/v1/usage/sessions`
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (target.apiToken) headers["authorization"] = `Bearer ${target.apiToken}`
  try {
    connectTo("quotapus", "http")
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      reportDebug(
        `quotapus usage report returned HTTP ${response.status}`,
        "squirrelevant.usage.report_skipped",
        { status: response.status },
      )
      return false
    }
    return true
  } catch (err) {
    reportDebug(
      `quotapus usage report skipped: ${err instanceof Error ? err.message : String(err)}`,
      "squirrelevant.usage.report_skipped",
    )
    return false
  }
}

function nonNegativeToken(value: number | null): number {
  if (value === null || !Number.isFinite(value) || value < 0) return 0
  return value
}

function readRegisteredQuotapus(env: NodeJS.ProcessEnv): { readonly enabled?: boolean } | undefined {
  try {
    return readCmoniqToolEntry(cmoniqToolsPath(env), "quotapus")
  } catch {
    return undefined
  }
}

function readLocalQuotapusPort(env: NodeJS.ProcessEnv): number | undefined {
  const configFile = env.QUOTAPUS_CONFIG?.trim() || join(xdgConfigHome(env), "quotapus", "config.json")
  if (!existsSync(configFile)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(configFile, "utf8")) as Record<string, unknown>
    const port = parsed["port"]
    if (typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535) {
      return port
    }
  } catch {
    // Ignore unreadable local quotapus config; standalone users stay silent.
  }
  return undefined
}
