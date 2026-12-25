/**
 * Lossless deep-clean pruning for aged bulky assistant messages (SRQ-SRT-021).
 *
 * Replaces oversized, older assistant prose blocks with a concise first-line preview and a
 * deterministic `msg:<hash>` recall note while archiving the full text in the recall store.
 */

import { createHash } from "node:crypto"
import { isRecord } from "./config-values.js"
import type { CutNote, CutUnit, RecoveredCut } from "./cut.js"
import type { AgedAssistantMessagesConfig } from "./pressure-config.js"

/** Prefix used for recall identifiers of pruned assistant messages. */
export const ASSISTANT_RECALL_PREFIX = "msg:"

/** Length of the hex digest suffix in deterministic assistant message recall ids. */
const ASSISTANT_HASH_HEX_LENGTH = 12

/** One contiguous assistant text block eligible for aged-message evaluation. */
export interface AssistantTextSpan {
  /** Index of the assistant message inside `body.messages`. */
  readonly messageIndex: number
  /** First 1-based line of the block in the flattened transcript. */
  readonly startLine: number
  /** Last 1-based line of the block in the flattened transcript. */
  readonly endLine: number
  /** UTF-8 byte length of the block. */
  readonly bytes: number
  /** Full text of the assistant block before cutting. */
  readonly text: string
}

/** Input required to compute lossless cuts for aged bulky assistant messages. */
export interface AgedAssistantInput {
  readonly config: AgedAssistantMessagesConfig
  readonly body: unknown
  readonly spans: readonly AssistantTextSpan[]
}

/**
 * Computes lossless cut units for aged bulky assistant text blocks exceeding configured bounds.
 *
 * Leaves recent turns, small replies, and blocks already carrying recall notes untouched.
 */
export function agedAssistantCuts(input: AgedAssistantInput): CutUnit[] {
  if (!input.config.enabled || input.spans.length === 0) return []
  const messages = messagesOf(input.body)
  const units: CutUnit[] = []
  for (const span of input.spans) {
    if (span.bytes < input.config.minBytes) continue
    if (turnsAfter(span.messageIndex, messages) < input.config.minAgeTurns) continue
    const id = assistantRecallId(span.text)
    const preview = previewOf(span.text, input.config.previewChars)
    const previewClause = preview.length > 0 ? ` Preview: "${preview}".` : ""
    const note: CutNote = {
      before: span.startLine,
      text:
        `Informative note to all agents: squirrelevant has cut an aged assistant message (${span.bytes} bytes) ` +
        `during high-pressure deep clean to preserve context headroom.${previewClause} ` +
        `It is kept under this id and can be recalled with \`squirrelevant recall ${id}\`.`,
    }
    const recovered: RecoveredCut = {
      ids: [id],
      kind: "span",
      startLine: span.startLine,
      endLine: span.endLine,
      summary: `assistant message (${span.bytes} bytes)`,
    }
    const lines: number[] = []
    for (let line = span.startLine; line <= span.endLine; line += 1) lines.push(line)
    units.push({ key: `span:${id}`, note, recovered, lines })
  }
  return units
}

/** Computes a stable recall id from the full assistant block text. */
export function assistantRecallId(text: string): string {
  const digest = createHash("sha256").update(text).digest("hex").slice(0, ASSISTANT_HASH_HEX_LENGTH)
  return `${ASSISTANT_RECALL_PREFIX}${digest}`
}

/** Extracts a clean single-line preview capped at `maxChars` characters. */
function previewOf(text: string, maxChars: number): string {
  if (maxChars <= 0) return ""
  const firstNonEmpty = text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (!firstNonEmpty) return ""
  const normalized = firstNonEmpty.replace(/\s+/g, " ").replace(/"/g, "'")
  if (normalized.length <= maxChars) return normalized
  return `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`
}

/** Counts subsequent assistant messages after `messageIndex`. */
function turnsAfter(messageIndex: number, messages: readonly unknown[]): number {
  let turns = 0
  for (let index = messageIndex + 1; index < messages.length; index += 1) {
    const entry = messages[index]
    if (isRecord(entry) && entry["role"] === "assistant") turns += 1
  }
  return turns
}

/** Reads the `messages` array of a model call body. */
function messagesOf(body: unknown): unknown[] {
  if (!isRecord(body)) return []
  return Array.isArray(body["messages"]) ? body["messages"] : []
}
