import { createHash } from "node:crypto"

/**
 * Deterministic session key derivation for model calls (SRQ-SRT-010).
 *
 * OpenCode identifies sessions via `x-opencode-session-id`. Callers without that header
 * (Claude Code and generic OpenAI/Anthropic clients) get a stable hash of their system
 * prompt plus first user message so multi-turn calls map to one session without logging
 * prompt text.
 */

/** Header in which OpenCode names the session of a model call. */
export const SESSION_HEADER = "x-opencode-session-id"

/** Derive the session identifier from request headers or, as fallback, the request body. */
export function resolveSessionKey(
  headers: Record<string, string | string[] | undefined>,
  body?: unknown,
): string | null {
  const header = headerSessionOf(headers)
  if (header) return header
  return fallbackSessionKey(body)
}

/** Read an explicit session id from headers, or null when absent/empty. */
export function headerSessionOf(
  headers: Record<string, string | string[] | undefined>,
): string | null {
  const raw = headers[SESSION_HEADER]
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Derive a deterministic `ses_<16hex>` key from system prompt + first user message.
 *
 * Returns null when the body is not a JSON object carrying either a system prompt or a
 * user message, so malformed or control calls log `session=null`.
 */
export function fallbackSessionKey(body: unknown): string | null {
  const parsed = parseBodyIfNeeded(body)
  if (!isRecord(parsed)) return null

  const systemText = extractSystemText(parsed)
  const firstUserText = extractFirstUserText(parsed)
  if (systemText.length === 0 && firstUserText.length === 0) return null

  const digest = createHash("sha256")
    .update(systemText)
    .update("\0")
    .update(firstUserText)
    .digest("hex")
    .slice(0, 16)
  return `ses_${digest}`
}

/** Parse a raw Buffer body only when the caller has not parsed it already. */
function parseBodyIfNeeded(body: unknown): unknown {
  if (!Buffer.isBuffer(body)) return body
  try {
    return JSON.parse(body.toString("utf8")) as unknown
  } catch {
    return null
  }
}

/** Extract system prompt text from Anthropic `system` or OpenAI system/developer messages. */
function extractSystemText(body: Record<string, unknown>): string {
  const parts: string[] = []
  if (body.system !== undefined) {
    const top = contentToText(body.system)
    if (top.length > 0) parts.push(top)
  }
  if (Array.isArray(body.messages)) {
    for (const entry of body.messages) {
      if (!isRecord(entry)) continue
      if (entry.role !== "system" && entry.role !== "developer") continue
      const text = contentToText(entry.content)
      if (text.length > 0) parts.push(text)
    }
  }
  return parts.join("\n")
}

/** Extract the first user message's text from `messages[]`. */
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

/** Flatten string or structured content-part arrays into plain text, ignoring binary/media blocks. */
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
