/**
 * Protocol-neutral text-slot and span extraction for OpenAI and Anthropic payloads.
 *
 * Maps message bodies, tool-result blocks, and assistant prose blocks onto readable/writable
 * slots with flattened transcript line spans without protocol-specific branches in `context.ts`.
 */

import type { AssistantTextSpan } from "./assistant-cuts.js"
import { isRecord } from "./config-values.js"
import type { ToolResultSpan } from "./standalone.js"

/** Byte size of the newline delimiter separating flattened transcript lines. */
const NEWLINE_BYTES = 1

/** Minimal non-empty placeholder preserving role alternation and tool-result validity when pruned. */
export const PRUNED_SLOT_PLACEHOLDER = "[pruned]"

/** Roles whose messages may be dropped cleanly when cuts empty all of their content blocks. */
const DROPPABLE_SYSTEM_ROLES = new Set(["system", "developer"])

/** Assistant reasoning block types that cannot stand alone without a non-thinking output block. */
const THINKING_BLOCK_TYPES = new Set(["thinking", "redacted_thinking"])

/** A readable and writable text location inside a parsed model call payload. */
export interface TextSlot {
  readonly read: () => string
  readonly write: (text: string) => void
  readonly holder: Record<string, unknown>
  readonly toolUseId?: string
  readonly toolResult: boolean
  readonly assistantText: boolean
  readonly messageIndex: number
}

/** Collects text slots from OpenAI and Anthropic message shapes. */
export function collectSlots(body: Record<string, unknown>): TextSlot[] {
  const messages = body["messages"]
  if (!Array.isArray(messages)) return []
  const slots: TextSlot[] = []
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]
    if (!isRecord(message)) continue
    const content = message["content"]
    const isAssistant = message["role"] === "assistant"
    if (typeof content === "string") {
      const toolId = toolUseIdOf(message)
      slots.push(textSlotOf(message, "content", toolId, index, message["role"] === "tool", isAssistant && !toolId))
      continue
    }
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (!isRecord(part)) continue
      if (part["type"] === "text" && typeof part["text"] === "string") {
        slots.push(textSlotOf(part, "text", undefined, index, message["role"] === "tool", isAssistant))
        continue
      }
      if (part["type"] === "tool_result") slots.push(...toolResultSlots(part, index))
    }
  }
  return slots
}

/** Aggregates tool-result slots by tool call id into contiguous transcript line spans. */
export function toolResultSpans(
  slots: readonly TextSlot[],
  slotLines: readonly number[][],
  lines: readonly string[],
): ToolResultSpan[] {
  const spans = new Map<string, { startLine: number; endLine: number; bytes: number; messageIndex: number }>()
  slots.forEach((slot, index) => {
    const id = slot.toolUseId
    if (!id) return
    const own = slotLines[index] ?? []
    if (own.length === 0) return
    const bytes = own.reduce(
      (sum, line) => sum + Buffer.byteLength(lines[line - 1] ?? "", "utf8") + NEWLINE_BYTES,
      0,
    )
    const span = spans.get(id)
    if (!span) {
      spans.set(id, {
        startLine: own[0]!,
        endLine: own[own.length - 1]!,
        bytes,
        messageIndex: slot.messageIndex,
      })
      return
    }
    span.endLine = Math.max(span.endLine, own[own.length - 1]!)
    span.bytes += bytes
  })
  return [...spans.entries()].map(([toolUseId, span]) => ({ toolUseId, ...span }))
}

/** Extracts unprotected assistant prose blocks for aged-message deep-clean evaluation. */
export function assistantTextSpans(
  slots: readonly TextSlot[],
  slotLines: readonly number[][],
  protectedLines: ReadonlySet<number>,
): AssistantTextSpan[] {
  const spans: AssistantTextSpan[] = []
  slots.forEach((slot, index) => {
    if (!slot.assistantText) return
    const own = slotLines[index] ?? []
    if (own.length === 0) return
    const startLine = own[0]!
    const endLine = own[own.length - 1]!
    if (overlapsLines({ startLine, endLine }, protectedLines)) return
    const text = slot.read()
    spans.push({
      messageIndex: slot.messageIndex,
      startLine,
      endLine,
      bytes: Buffer.byteLength(text, "utf8"),
      text,
    })
  })
  return spans
}

/** Tells whether any line in `span` lies in a protected set. */
export function overlapsLines(
  span: { readonly startLine: number; readonly endLine: number },
  lines: ReadonlySet<number>,
): boolean {
  for (let line = span.startLine; line <= span.endLine; line++) {
    if (lines.has(line)) return true
  }
  return false
}

/** Extracts text slots from an Anthropic `tool_result` block. */
function toolResultSlots(part: Record<string, unknown>, messageIndex: number): TextSlot[] {
  const content = part["content"]
  const toolUseId = toolUseIdOf(part)
  if (typeof content === "string") return [textSlotOf(part, "content", toolUseId, messageIndex, true, false)]
  if (!Array.isArray(content)) return []
  const slots: TextSlot[] = []
  for (const inner of content) {
    if (!isRecord(inner)) continue
    if (typeof inner["text"] === "string") {
      slots.push(textSlotOf(inner, "text", toolUseId, messageIndex, true, false))
    }
  }
  return slots
}

/**
 * Removes text blocks and mid-conversation system messages emptied by cuts or marker omissions.
 *
 * Preserves user/assistant alternation with a non-empty placeholder when a turn loses every block,
 * while keeping tool_result blocks paired with their tool_use calls.
 */
export function sanitizeEmptiedMessages(
  body: Record<string, unknown>,
  slots: readonly TextSlot[],
  emptiedSlots: ReadonlySet<number>,
): void {
  const messages = body["messages"]
  if (!Array.isArray(messages) || emptiedSlots.size === 0) return

  const emptiedHolders = new Set<Record<string, unknown>>()
  const touchedMessageIndices = new Set<number>()
  for (const slotIndex of emptiedSlots) {
    const slot = slots[slotIndex]
    if (!slot) continue
    emptiedHolders.add(slot.holder)
    touchedMessageIndices.add(slot.messageIndex)
  }

  const removedMessages = new Set<number>()
  for (const messageIndex of touchedMessageIndices) {
    const message = messages[messageIndex]
    if (!isRecord(message)) continue
    const role = typeof message["role"] === "string" ? message["role"] : ""
    const isSystem = DROPPABLE_SYSTEM_ROLES.has(role)
    const content = message["content"]

    if (typeof content === "string") {
      if (!emptiedHolders.has(message) || content.trim().length > 0) continue
      if (isSystem) {
        removedMessages.add(messageIndex)
      } else {
        message["content"] = PRUNED_SLOT_PLACEHOLDER
      }
      continue
    }

    if (!Array.isArray(content)) continue
    let removedTopBlock = false
    const kept: unknown[] = []
    for (const part of content) {
      if (!isRecord(part)) {
        kept.push(part)
        continue
      }
      if (part["type"] === "text" && emptiedHolders.has(part)) {
        removedTopBlock = true
        continue
      }
      if (part["type"] === "tool_result") {
        sanitizeEmptiedToolResult(part, emptiedHolders)
      }
      kept.push(part)
    }
    if (!removedTopBlock) continue
    if (kept.length === 0 || (isSystem && !hasUsableBlock(kept))) {
      if (isSystem) {
        removedMessages.add(messageIndex)
      } else {
        message["content"] = [{ type: "text", text: PRUNED_SLOT_PLACEHOLDER }]
      }
      continue
    }
    if (role === "assistant" && kept.every(isThinkingBlock)) {
      kept.push({ type: "text", text: PRUNED_SLOT_PLACEHOLDER })
    }
    message["content"] = kept
  }

  if (removedMessages.size > 0) {
    body["messages"] = messages.filter((_, index) => !removedMessages.has(index))
  }
}

/** Keeps a pruned `tool_result` block non-empty so `is_error: true` results stay schema-valid. */
function sanitizeEmptiedToolResult(
  part: Record<string, unknown>,
  emptiedHolders: ReadonlySet<Record<string, unknown>>,
): void {
  const inner = part["content"]
  if (typeof inner === "string") {
    if (emptiedHolders.has(part) && inner.trim().length === 0) {
      part["content"] = PRUNED_SLOT_PLACEHOLDER
    }
    return
  }
  if (!Array.isArray(inner)) return
  let removedInner = false
  const kept: unknown[] = []
  for (const child of inner) {
    if (isRecord(child) && emptiedHolders.has(child)) {
      removedInner = true
      continue
    }
    kept.push(child)
  }
  if (!removedInner) return
  part["content"] =
    kept.length === 0 || !hasUsableBlock(kept)
      ? [{ type: "text", text: PRUNED_SLOT_PLACEHOLDER }]
      : kept
}

/** Tells whether a content block list holds at least one non-empty text or non-text block. */
function hasUsableBlock(blocks: readonly unknown[]): boolean {
  return blocks.some(
    (part) =>
      !isRecord(part) ||
      part["type"] !== "text" ||
      (typeof part["text"] === "string" && part["text"].trim().length > 0),
  )
}

/** Tells whether a block is an Anthropic extended-thinking block. */
function isThinkingBlock(part: unknown): boolean {
  return isRecord(part) && typeof part["type"] === "string" && THINKING_BLOCK_TYPES.has(part["type"])
}

/** Creates one read/write slot bound to a property on `holder`. */
function textSlotOf(
  holder: Record<string, unknown>,
  field: string,
  toolUseId: string | undefined,
  messageIndex: number,
  toolResult: boolean,
  assistantText: boolean,
): TextSlot {
  return {
    read: () => holder[field] as string,
    write: (text) => {
      holder[field] = text
    },
    holder,
    toolUseId,
    toolResult,
    assistantText,
    messageIndex,
  }
}

/** Reads the tool call id from a tool result object across OpenAI and Anthropic shapes. */
function toolUseIdOf(holder: Record<string, unknown>): string | undefined {
  for (const field of ["tool_use_id", "tool_call_id", "toolCallId"]) {
    const value = holder[field]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}
