/**
 * The session of a model call (SRQ-SRT-010).
 *
 * OpenCode names the session of a call in its header; a caller that names none (Claude Code
 * and every other client of the two protocols) gets the session of the call out of the
 * prompt of the system and the first message of the user. The session is a hash and never
 * the text itself: the archive of the run holds the session of a call and not its prompt.
 */

import { createHash } from "node:crypto"

/** The header in which OpenCode names the session of a model call. */
export const SESSION_HEADER = "x-opencode-session-id"

/** Optional header carrying a Claude Code session id; scoped with prompt content to isolate side-calls. */
export const CLAUDE_SESSION_HEADER = "x-claude-code-session-id"

/** Per-request attribution prefix Claude Code injects into `system`, stripped before hashing. */
const BILLING_HEADER_PREFIX = "x-anthropic-billing-header:"

/** Underscore marker preceding the session id inside legacy Claude Code `metadata.user_id` strings. */
const USER_ID_SESSION_MARKER = "_session_"

/**
 * The session of a call, as the caller names it or as the call itself tells it.
 *
 * OpenCode's explicit session header wins; other callers derive a stable hashed session key.
 */
export function resolveSessionKey(
  headers: Record<string, string | string[] | undefined>,
  body?: unknown,
): string | null {
  const header = headerSessionOf(headers)
  if (header) return header
  return fallbackSessionKey(body, headers)
}

/** The session that the header of the caller names, when it names one. */
export function headerSessionOf(
  headers: Record<string, string | string[] | undefined>,
): string | null {
  return readHeaderValue(headers, SESSION_HEADER)
}

/** Reads a non-secret caller session identifier (OpenCode header or Claude Code session id) for loopback session lookup. */
export function callerSessionScopeOf(
  headers: Record<string, string | string[] | undefined>,
  body?: unknown,
): string | null {
  const openCode = headerSessionOf(headers)
  if (openCode) return openCode
  const parsed = parseBodyIfNeeded(body)
  const scope = extractCallerSessionScope(isRecord(parsed) ? parsed : {}, headers)
  return scope.length > 0 ? scope : null
}

/**
 * Derives a deterministic hashed session key from leading system text, first user message, and optional caller scope.
 *
 * Volatile `x-anthropic-billing-header:` lines and mid-conversation system/developer messages are excluded so turns stay in one epoch.
 */
export function fallbackSessionKey(
  body: unknown,
  headers?: Record<string, string | string[] | undefined>,
): string | null {
  const parsed = parseBodyIfNeeded(body)
  if (!isRecord(parsed)) return null

  const systemText = stripVolatileSystemLines(extractSystemText(parsed))
  const firstUserText = extractFirstUserText(parsed)
  const callerScope = extractCallerSessionScope(parsed, headers)
  if (systemText.length === 0 && firstUserText.length === 0 && callerScope.length === 0) return null

  const hash = createHash("sha256")
  if (callerScope.length > 0) hash.update(callerScope).update("\0")
  const digest = hash.update(systemText).update("\0").update(firstUserText).digest("hex").slice(0, 16)
  return `ses_${digest}`
}

/** The body of a call, as it is read when the caller has not read it already. */
function parseBodyIfNeeded(body: unknown): unknown {
  if (!Buffer.isBuffer(body)) return body
  try {
    return JSON.parse(body.toString("utf8")) as unknown
  } catch {
    return null
  }
}

/**
 * Extracts the top-level system prompt and any leading system or developer messages.
 *
 * Stops at the first non-system message so mid-conversation control or reminder messages never split a session key.
 */
function extractSystemText(body: Record<string, unknown>): string {
  const parts: string[] = []
  if (body.system !== undefined) {
    const top = contentToText(body.system)
    if (top.length > 0) parts.push(top)
  }
  if (Array.isArray(body.messages)) {
    for (const entry of body.messages) {
      if (!isRecord(entry)) break
      if (entry.role !== "system" && entry.role !== "developer") break
      const text = contentToText(entry.content)
      if (text.length > 0) parts.push(text)
    }
  }
  return parts.join("\n")
}

/** The text of the first message of the user of a call. */
function extractFirstUserText(body: Record<string, unknown>): string {
  if (!Array.isArray(body.messages)) return ""
  for (const entry of body.messages) {
    if (!isRecord(entry)) continue
    if (entry.role !== "user") continue
    const text = contentToText(entry.content)
    if (text.length > 0) return text
  }
  return ""
}

/** The text of a content of a call, whether it is a text or a list of parts. */
function contentToText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const texts: string[] = []
  for (const block of content) {
    if (typeof block === "string") {
      texts.push(block)
      continue
    }
    if (!isRecord(block)) continue
    if (typeof block.text === "string") texts.push(block.text)
  }
  return texts.join("\n")
}

/** Removes volatile per-request attribution lines from system text before hashing. */
function stripVolatileSystemLines(text: string): string {
  if (text.length === 0) return text
  return text
    .split("\n")
    .filter((line) => !line.trimStart().toLowerCase().startsWith(BILLING_HEADER_PREFIX))
    .join("\n")
    .trim()
}

/** Reads an optional caller session scope from headers or Anthropic metadata without exposing user accounts. */
function extractCallerSessionScope(
  body: Record<string, unknown>,
  headers?: Record<string, string | string[] | undefined>,
): string {
  const fromHeader = headers ? readHeaderValue(headers, CLAUDE_SESSION_HEADER) : null
  if (fromHeader) return fromHeader
  const metadata = isRecord(body.metadata) ? body.metadata : undefined
  if (!metadata) return ""
  if (typeof metadata.session_id === "string" && metadata.session_id.trim().length > 0) {
    return metadata.session_id.trim()
  }
  if (typeof metadata.user_id === "string") {
    return extractSessionFromUserId(metadata.user_id)
  }
  return ""
}

/** Extracts only the session id segment from Claude Code `metadata.user_id` strings. */
function extractSessionFromUserId(userId: string): string {
  const trimmed = userId.trim()
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (isRecord(parsed) && typeof parsed.session_id === "string" && parsed.session_id.trim().length > 0) {
        return parsed.session_id.trim()
      }
    } catch {
      return ""
    }
  }
  const markerIndex = trimmed.lastIndexOf(USER_ID_SESSION_MARKER)
  if (markerIndex !== -1) {
    const id = trimmed.slice(markerIndex + USER_ID_SESSION_MARKER.length).trim()
    if (id.length > 0) return id
  }
  return ""
}

/** Reads a trimmed header value case-insensitively. */
function readHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  targetName: string,
): string | null {
  const lower = targetName.toLowerCase()
  for (const [name, raw] of Object.entries(headers)) {
    if (name.toLowerCase() !== lower) continue
    const value = Array.isArray(raw) ? raw[0] : raw
    if (typeof value !== "string") return null
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  return null
}

/** Tells whether a value is an object that carries named fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
