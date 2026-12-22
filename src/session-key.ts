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

/**
 * The session of a call, as the caller names it or as the call itself tells it.
 *
 * The header of the caller comes first: a caller that names its session knows it better
 * than a hash of its prompt does.
 */
export function resolveSessionKey(
  headers: Record<string, string | string[] | undefined>,
  body?: unknown,
): string | null {
  const header = headerSessionOf(headers)
  if (header) return header
  return fallbackSessionKey(body)
}

/** The session that the header of the caller names, when it names one. */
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
 * The session of a call that names none: a hash of the prompt of the system and of the
 * first message of the user.
 *
 * The calls of a session share the prompt of the system, so they share the hash, and the
 * epoch of the session holds the cuts of all of them. A body that carries neither of the
 * two texts has no session, and the line of the run says so.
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

/** The body of a call, as it is read when the caller has not read it already. */
function parseBodyIfNeeded(body: unknown): unknown {
  if (!Buffer.isBuffer(body)) return body
  try {
    return JSON.parse(body.toString("utf8")) as unknown
  } catch {
    return null
  }
}

/** The prompt of the system of a call, as the two protocols carry it. */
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

/** Tells whether a value is an object that carries named fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
