import { StringDecoder } from "node:string_decoder"

/**
 * Passive, zero-latency upstream token and cache-usage extractor (SRQ-SRT-010).
 *
 * Inspects upstream JSON and SSE response bytes as they stream past the gateway without
 * delaying or modifying the forwarded response. Supports OpenAI `/v1/chat/completions`
 * (including OpenRouter and MiniMax variants) and Anthropic `/v1/messages`.
 */

/** Token and prompt-cache counts observed from an upstream provider answer. */
export interface TokenUsage {
  readonly tokens_in: number | null
  readonly tokens_out: number | null
  readonly cache_read_tokens: number | null
  readonly cache_write_tokens: number | null
}

/** Empty usage when no upstream usage block was observed (e.g. refused or failed calls). */
export const EMPTY_TOKEN_USAGE: TokenUsage = {
  tokens_in: null,
  tokens_out: null,
  cache_read_tokens: null,
  cache_write_tokens: null,
}

/** Bound buffered JSON/line bytes so malformed or huge upstream answers cannot exhaust memory. */
const MAX_JSON_TAP_BYTES = 2 * 1024 * 1024
const MAX_SSE_LINE_BYTES = 256 * 1024

/** Mutable accumulator merged across SSE events (e.g. Anthropic message_start + message_delta). */
interface MutableUsage {
  tokens_in: number | null
  tokens_out: number | null
  cache_read_tokens: number | null
  cache_write_tokens: number | null
}

/** Passive stream tap bound to one upstream HTTP response. */
export interface UsageTap {
  /** Feed one raw byte chunk as it passes to the caller. */
  push(chunk: Buffer): void
  /** Finalize any trailing buffer and return the merged usage counts. */
  finish(): TokenUsage
}

/** Create a usage tap matching the upstream response's content-type. */
export function createUsageTap(contentType: string | null): UsageTap {
  const lower = (contentType ?? "").toLowerCase()
  if (lower.includes("text/event-stream")) return createSseUsageTap()
  if (lower.includes("json")) return createJsonUsageTap()
  return { push: () => undefined, finish: () => EMPTY_TOKEN_USAGE }
}

/** Extract usage fields from a parsed OpenAI or Anthropic response/event object. */
export function extractUsageFromPayload(payload: unknown): TokenUsage {
  const acc = emptyMutable()
  mergePayloadUsage(acc, payload)
  return freezeUsage(acc)
}

/** Tap a non-streaming JSON response without altering forwarded bytes. */
function createJsonUsageTap(): UsageTap {
  const chunks: Buffer[] = []
  let size = 0
  let overflowed = false

  return {
    push(chunk: Buffer): void {
      if (overflowed) return
      size += chunk.length
      if (size > MAX_JSON_TAP_BYTES) {
        overflowed = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    },
    finish(): TokenUsage {
      if (overflowed || chunks.length === 0) return EMPTY_TOKEN_USAGE
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown
        return extractUsageFromPayload(parsed)
      } catch {
        return EMPTY_TOKEN_USAGE
      }
    },
  }
}

/** Tap an SSE stream line-by-line across arbitrary TCP chunk and UTF-8 boundaries. */
function createSseUsageTap(): UsageTap {
  const acc = emptyMutable()
  const decoder = new StringDecoder("utf8")
  let remainder = ""
  let skipLine = false

  const consumeLine = (rawLine: string): void => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    if (!line.startsWith("data:")) return
    const data = line.slice(5).trim()
    if (data.length === 0 || data === "[DONE]") return
    try {
      mergePayloadUsage(acc, JSON.parse(data) as unknown)
    } catch {
      // Ignore non-JSON data lines without interfering with the forwarded stream.
    }
  }

  const consumeText = (text: string): void => {
    let start = 0
    for (;;) {
      const nl = text.indexOf("\n", start)
      if (nl === -1) {
        if (!skipLine) {
          const tail = text.slice(start)
          if (remainder.length + tail.length > MAX_SSE_LINE_BYTES) {
            remainder = ""
            skipLine = true
          } else {
            remainder += tail
          }
        }
        return
      }
      const piece = text.slice(start, nl)
      if (!skipLine) consumeLine(remainder + piece)
      remainder = ""
      skipLine = false
      start = nl + 1
    }
  }

  return {
    push(chunk: Buffer): void {
      consumeText(decoder.write(chunk))
    },
    finish(): TokenUsage {
      const flushed = decoder.end()
      if (flushed.length > 0) consumeText(flushed)
      if (!skipLine && remainder.length > 0) consumeLine(remainder)
      remainder = ""
      return freezeUsage(acc)
    },
  }
}

/** Merge usage from top-level `usage` and Anthropic SSE `message.usage` blocks. */
function mergePayloadUsage(acc: MutableUsage, payload: unknown): void {
  if (!isRecord(payload)) return
  if (isRecord(payload.message) && isRecord(payload.message.usage)) {
    mergeUsageObject(acc, payload.message.usage)
  }
  if (isRecord(payload.usage)) {
    mergeUsageObject(acc, payload.usage)
  }
}

/** Merge OpenAI, OpenRouter, MiniMax, and Anthropic usage keys into the running total. */
function mergeUsageObject(acc: MutableUsage, usage: Record<string, unknown>): void {
  const details = isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : undefined

  const tokensIn = firstFinite(usage.input_tokens, usage.prompt_tokens)
  if (tokensIn !== null) acc.tokens_in = tokensIn

  const tokensOut = firstFinite(usage.output_tokens, usage.completion_tokens)
  if (tokensOut !== null) acc.tokens_out = tokensOut

  const cacheRead = firstFinite(
    usage.cache_read_input_tokens,
    details?.cached_tokens,
    usage.cached_tokens,
    usage.prompt_cache_hit_tokens,
  )
  if (cacheRead !== null) acc.cache_read_tokens = cacheRead

  const cacheWrite = firstFinite(
    usage.cache_creation_input_tokens,
    usage.cache_write_tokens,
    details?.cache_write_tokens,
  )
  if (cacheWrite !== null) acc.cache_write_tokens = cacheWrite
}

function firstFinite(...values: readonly unknown[]): number | null {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value
  }
  return null
}

function emptyMutable(): MutableUsage {
  return { tokens_in: null, tokens_out: null, cache_read_tokens: null, cache_write_tokens: null }
}

function freezeUsage(acc: MutableUsage): TokenUsage {
  return {
    tokens_in: acc.tokens_in,
    tokens_out: acc.tokens_out,
    cache_read_tokens: acc.cache_read_tokens,
    cache_write_tokens: acc.cache_write_tokens,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
