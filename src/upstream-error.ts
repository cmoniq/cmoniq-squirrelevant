/**
 * Passive, bounded diagnostic excerpt extraction for upstream HTTP 400 responses.
 *
 * Captures at most `MAX_ERROR_CAPTURE_BYTES` only when upstream responds with HTTP 400, so
 * normal streaming responses stay zero-overhead and full upstream bodies never fill logs.
 */

import { isRecord } from "./config-values.js"

/** Upstream HTTP status code treated as a bad-request schema/validation rejection. */
export const UPSTREAM_BAD_REQUEST_STATUS = 400

/** Maximum raw response bytes buffered while tapping an upstream HTTP 400 body. */
export const MAX_ERROR_CAPTURE_BYTES = 4096

/** Maximum characters emitted in the structured `excerpt` log field. */
export const MAX_ERROR_EXCERPT_CHARS = 300

/** Passive tap that captures a bounded excerpt of an upstream HTTP 400 error body. */
export interface UpstreamErrorTap {
  push(chunk: Buffer): void
  finish(): string | null
}

/** Creates a passive error-body tap; non-400 statuses return a zero-allocation no-op tap. */
export function createUpstreamErrorTap(status: number): UpstreamErrorTap {
  if (status !== UPSTREAM_BAD_REQUEST_STATUS) {
    return { push: () => undefined, finish: () => null }
  }
  const chunks: Buffer[] = []
  let captured = 0
  return {
    push(chunk: Buffer): void {
      const remaining = MAX_ERROR_CAPTURE_BYTES - captured
      if (remaining <= 0 || chunk.length === 0) return
      const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining)
      chunks.push(slice)
      captured += slice.length
    },
    finish(): string | null {
      if (chunks.length === 0) return null
      return formatUpstreamErrorExcerpt(Buffer.concat(chunks).toString("utf8"))
    },
  }
}

/** Extracts a concise single-line diagnostic excerpt from an upstream JSON or text 400 body. */
export function formatUpstreamErrorExcerpt(raw: string): string | null {
  const candidate = extractStructuredMessage(raw) ?? raw
  const normalized = candidate.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()
  if (normalized.length === 0) return null
  if (normalized.length <= MAX_ERROR_EXCERPT_CHARS) return normalized
  return `${normalized.slice(0, MAX_ERROR_EXCERPT_CHARS - 3).trimEnd()}...`
}

/** Reads Anthropic/OpenAI structured error fields (`error.type`, `error.message`, `message`). */
function extractStructuredMessage(raw: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  const inner = isRecord(parsed["error"]) ? parsed["error"] : parsed
  const message = typeof inner["message"] === "string" ? inner["message"].trim() : ""
  if (message.length === 0) return null
  const kind = typeof inner["type"] === "string" ? inner["type"].trim() : ""
  return kind.length > 0 ? `${kind}: ${message}` : message
}
