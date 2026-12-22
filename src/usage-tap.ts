import { StringDecoder } from "node:string_decoder"

/**
 * The tokens of an answer of the next hop (SRQ-SRT-010).
 *
 * The gateway reads the bytes of the answer as they pass by and counts the tokens in them;
 * it does not hold the answer and does not wait for it, so the answer of the next hop
 * reaches the caller as it came and as fast as it came. The counts of the two protocols
 * are read in the shapes they have: the block `usage` of OpenAI and of Anthropic, and the
 * block `usage` of the message of Anthropic in a stream.
 */

/** The tokens of an answer of the next hop, as the gateway counted them. */
export interface TokenUsage {
  readonly tokens_in: number | null
  readonly tokens_out: number | null
  readonly cache_read_tokens: number | null
  readonly cache_write_tokens: number | null
}

/** The tokens of an answer that the gateway did not count. */
export const EMPTY_TOKEN_USAGE: TokenUsage = {
  tokens_in: null,
  tokens_out: null,
  cache_read_tokens: null,
  cache_write_tokens: null,
}

/**
 * The number of bytes that the tap of an answer may hold.
 *
 * An answer of the next hop that is broken or that is huge must not fill the memory of the
 * gateway: the tap gives up and the answer of the call carries no counts.
 */
const MAX_JSON_TAP_BYTES = 2 * 1024 * 1024
const MAX_SSE_LINE_BYTES = 256 * 1024

/** The counts of a stream, as the events of the stream add up to them. */
interface MutableUsage {
  tokens_in: number | null
  tokens_out: number | null
  cache_read_tokens: number | null
  cache_write_tokens: number | null
}

/** The tap that reads the tokens out of the answer of the next hop. */
export interface UsageTap {
  /** Reads the bytes of the answer as they pass by. */
  push(chunk: Buffer): void
  /** Reads the rest of the answer and gives the counts of all of it. */
  finish(): TokenUsage
}

/** The tap that reads the answer of the next hop, as the kind of the answer demands it. */
export function createUsageTap(contentType: string | null): UsageTap {
  const lower = (contentType ?? "").toLowerCase()
  if (lower.includes("text/event-stream")) return createSseUsageTap()
  if (lower.includes("json")) return createJsonUsageTap()
  return { push: () => undefined, finish: () => EMPTY_TOKEN_USAGE }
}

/** The tokens of an answer that has been read, as the answer names them. */
export function extractUsageFromPayload(payload: unknown): TokenUsage {
  const acc = emptyMutable()
  mergePayloadUsage(acc, payload)
  return freezeUsage(acc)
}

/** The tap of an answer that comes as one piece of JSON. */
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

/** The tap of an answer that comes as a stream of events. */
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
      // A line that is not JSON is not a count: the answer of the next hop travels on.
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

/** The counts of an answer, read out of the blocks of usage that it carries. */
function mergePayloadUsage(acc: MutableUsage, payload: unknown): void {
  if (!isRecord(payload)) return
  if (isRecord(payload.message) && isRecord(payload.message.usage)) {
    mergeUsageObject(acc, payload.message.usage)
  }
  if (isRecord(payload.usage)) {
    mergeUsageObject(acc, payload.usage)
  }
}

/**
 * The counts of an answer, read out of the names that the providers give them.
 *
 * The providers name the same counts differently, so every name that a provider uses is
 * read, and the count of the provider that answers is the one that is taken.
 */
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

/** The first of the values that is a number, when one of them is. */
function firstFinite(...values: readonly unknown[]): number | null {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value
  }
  return null
}

/** The counts of a stream that nothing has been counted for yet. */
function emptyMutable(): MutableUsage {
  return { tokens_in: null, tokens_out: null, cache_read_tokens: null, cache_write_tokens: null }
}

/** The counts of a stream, as the caller of the tap receives them. */
function freezeUsage(acc: MutableUsage): TokenUsage {
  return {
    tokens_in: acc.tokens_in,
    tokens_out: acc.tokens_out,
    cache_read_tokens: acc.cache_read_tokens,
    cache_write_tokens: acc.cache_write_tokens,
  }
}

/** Tells whether a value is an object that carries named fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
