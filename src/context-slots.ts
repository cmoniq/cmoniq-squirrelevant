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

/** A readable and writable text location inside a parsed model call payload. */
export interface TextSlot {
  readonly read: () => string
  readonly write: (text: string) => void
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
