/**
 * The control of the context of a model call.
 *
 * The control reads the marks of the call, decides with the area rules and the section rules
 * what is no longer relevant, cuts it and leaves a note in the place of what it cut
 * (SRQ-SRT-001, SRQ-SRT-002); the model sees tool payloads without rattorney marks
 * (SRQ-SRT-003).
 */

import type { CacheKnobs } from "./cache-config.js"
import { isRecord } from "./config-values.js"
import { cutContext, subsumptionMapOf, type CutUnit, type RecoveredCut } from "./cut.js"
import type { EpochCandidate, EpochDecider, EpochDecision } from "./epoch.js"
import {
  hiddenToolMarks,
  isTerraformKind,
  parseContextMark,
  resolveContextMarks,
  terraformLines,
  type ContextMark,
} from "./marks.js"
import type { RecallStore } from "./recall-store.js"
import { standaloneCuts, type ToolResultSpan } from "./standalone.js"
import type { StandaloneConfig } from "./standalone-config.js"

/** The bytes of the newline that ends a line of the context. */
const NEWLINE_BYTES = 1

/** What the control needs to decide the cut. */
export interface ContextControlOptions {
  /** The kinds of the sections that stay in place when an area is cut. */
  readonly keepKinds: readonly string[]
  /** The store that keeps what is cut, so that it can be given back by its ids (SRQ-SRT-005). */
  readonly store?: RecallStore
  /** Called with the cuts made on this call, so the gateway can log what it cut. */
  readonly onCut?: (cuts: readonly RecoveredCut[]) => void
  /** The epoch that decides what this call applies and what it holds (SRQ-SRT-011). */
  readonly epoch?: EpochDecider
  /** The knobs of the route of this call (SRQ-SRT-011). */
  readonly knobs?: CacheKnobs
  /** The session of this call; a call without one applies every eligible cut. */
  readonly sessionKey?: string | null
  /** The bytes of the call as it arrived (SRQ-SRT-011). */
  readonly bytesIn?: number
  /** Called with the decision of the epoch, so the gateway can log what it deferred. */
  readonly onDecision?: (decision: EpochDecision) => void
  /** The standalone rules of the gateway: the cuts that need no mark of the context (SRQ-SRT-012). */
  readonly standalone?: StandaloneConfig
}

/** A piece of the context that carries text: a message content or a part of one. */
interface TextSlot {
  /** The text of the slot, as it is now. */
  readonly read: () => string
  /** Writes the text of the slot back into the call. */
  readonly write: (text: string) => void
  /** The id of the tool call whose result the slot carries, when it carries one. */
  readonly toolUseId?: string
  readonly toolResult: boolean
  /** The index of the message the slot stands in. */
  readonly messageIndex: number
}

/**
 * The context of a model call as the control leaves it.
 *
 * The context is the parsed body of the call: the control reads the marks of its text, cuts
 * what is no longer relevant and gives the body back.
 */
export function applyContextControl(context: unknown, options: ContextControlOptions): unknown {
  if (!isRecord(context)) return context
  const slots = collectSlots(context)
  if (slots.length === 0) return context

  const lines: string[] = []
  const owner: number[] = []
  const slotLines: number[][] = slots.map(() => [])
  slots.forEach((slot, index) => {
    for (const line of slot.read().split("\n")) {
      lines.push(line)
      owner.push(index)
      slotLines[index].push(lines.length)
    }
  })

  const marks = lines
    .map((line, index) => parseContextMark(line, index + 1))
    .filter((mark): mark is ContextMark => mark !== undefined)
  const resolved = resolveContextMarks(marks)
  const cut = cutContext({
    landmarks: resolved.landmarks,
    sections: resolved.sections,
    keepKinds: options.keepKinds,
  })
  const protectedLines = protectedStandaloneLines(marks, resolved.sections, options.keepKinds)
  const units = [...cut.units, ...standaloneUnits(context, slots, slotLines, lines, protectedLines, options)]
  // Resolve marks against the original transcript. Omit recognized rattorney tool-result marks
  // and every genuine terraform from the forwarded model call (SRQ-SRT-003, SRQ-SRT-016).
  const omittedLines = hiddenToolMarks(resolved, line => slots[owner[line - 1]].toolResult)
  for (const line of terraformLines(resolved)) omittedLines.add(line)

  const decision = units.length > 0 ? decide(units, lineSizes(lines), options) : undefined
  if (decision) options.onDecision?.(decision)
  const applied = units.filter((unit) => decision?.apply.includes(unit.key))
  if (applied.length === 0 && omittedLines.size === 0) return context

  if (applied.length > 0) {
    const recovered = applied.map((unit) => unit.recovered)
    keepWhatWasCut(recovered, lines, options.store)
    options.onCut?.(recovered)
  }

  const notesBefore = new Map<number, string[]>()
  for (const unit of applied) {
    const noteText = decision?.committedNotes?.get(unit.key) ?? unit.note.text
    const list = notesBefore.get(unit.note.before)
    if (list) {
      list.push(noteText)
      continue
    }
    notesBefore.set(unit.note.before, [noteText])
  }

  for (const unit of applied) {
    for (const line of unit.lines) omittedLines.add(line)
  }

  const written: string[][] = slots.map(() => [])
  lines.forEach((line, index) => {
    const number = index + 1
    const slot = owner[index]
    const notes = notesBefore.get(number)
    if (notes) written[slot].push(...notes)
    if (!omittedLines.has(number)) written[slot].push(line)
  })
  written.forEach((slotLines, index) => slots[index].write(slotLines.join("\n")))

  return context
}

/**
 * Asks the epoch what this call applies and what it holds.
 *
 * A control without an epoch applies every eligible cut on the same call: that is the
 * behaviour of the immediate policy, and the behaviour of the gateway before the
 * cache-aware policy existed.
 */
function decide(
  units: readonly CutUnit[],
  sizes: readonly number[],
  options: ContextControlOptions,
): EpochDecision {
  const subsumedByMap = subsumptionMapOf(units)
  const candidates = units.map((unit) => candidateOf(unit, sizes, subsumedByMap.get(unit.key)))
  if (!options.epoch || !options.knobs) {
    const present = new Set(candidates.map((candidate) => candidate.key))
    return {
      apply: candidates
        .filter((candidate) => !candidate.subsumedBy?.some((key) => present.has(key)))
        .map((candidate) => candidate.key),
      held: [],
      flushed: false,
      flushReason: null,
      compacted: false,
      heldBytes: 0,
    }
  }
  return options.epoch.decide({
    sessionKey: options.sessionKey ?? null,
    knobs: options.knobs,
    candidates,
    bytesIn: options.bytesIn ?? 0,
    now: Date.now(),
  })
}

/**
 * The cuts of the standalone rules: the tool results that a rule of the configuration cuts.
 *
 * The rules need the lines of every tool result and the tool call it belongs to, so that a
 * read that a later read made out of date can be told from a read that is still the newest
 * one (SRQ-SRT-012).
 */
function standaloneUnits(
  context: unknown,
  slots: readonly TextSlot[],
  slotLines: readonly number[][],
  lines: readonly string[],
  protectedLines: ReadonlySet<number>,
  options: ContextControlOptions,
): CutUnit[] {
  if (!options.standalone) return []
  const results = toolResultSpans(slots, slotLines, lines).filter(
    (span) => !overlapsLines(span, protectedLines),
  )
  if (results.length === 0) return []
  return standaloneCuts({ config: options.standalone, body: context, results })
}

/**
 * Lines that standalone rules must not cut: lines carrying a context mark, or lines inside a
 * section whose kind is kept. Overlap with Tier 2 cut units is resolved at apply time via
 * `subsumptionMapOf` so a held Tier 2 cut never un-cuts an already-committed standalone span.
 */
function protectedStandaloneLines(
  marks: readonly ContextMark[],
  sections: readonly { readonly markKind: string; readonly startLine: number; readonly endLine: number }[],
  keepKinds: readonly string[],
): Set<number> {
  const lines = new Set<number>()
  for (const mark of marks) lines.add(mark.line)
  for (const section of sections) {
    if (!keepKinds.includes(section.markKind) && !isTerraformKind(section.markKind)) continue
    for (let line = section.startLine; line <= section.endLine; line++) lines.add(line)
  }
  return lines
}

/** Tells whether any line of a tool result span lies in a protected set. */
function overlapsLines(span: ToolResultSpan, lines: ReadonlySet<number>): boolean {
  for (let line = span.startLine; line <= span.endLine; line++) {
    if (lines.has(line)) return true
  }
  return false
}

/**
 * The spans of the tool results of the call.
 *
 * A tool result that carries its text in several parts is one span: the lines of all of them
 * belong to the result, and the bytes of the result are the bytes of all of them.
 */
function toolResultSpans(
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
        startLine: own[0],
        endLine: own[own.length - 1],
        bytes,
        messageIndex: slot.messageIndex,
      })
      return
    }
    span.endLine = Math.max(span.endLine, own[own.length - 1])
    span.bytes += bytes
  })
  return [...spans.entries()].map(([toolUseId, span]) => ({ toolUseId, ...span }))
}

/**
 * What a cut of the context is worth.
 *
 * The saved bytes are the bytes that the cut removes, less the bytes of the note that stands
 * in their place; the suffix is the part of the call that follows the cut, and the provider
 * writes it again when the cut is applied.
 */
function candidateOf(
  unit: CutUnit,
  sizes: readonly number[],
  subsumedBy?: readonly string[],
): EpochCandidate {
  let removed = 0
  for (const line of unit.lines) removed += sizes[line - 1] ?? 0
  const note = Buffer.byteLength(unit.note.text, "utf8") + NEWLINE_BYTES
  let suffix = 0
  for (let line = unit.note.before; line < sizes.length; line++) suffix += sizes[line]
  return {
    key: unit.key,
    savedBytes: Math.max(0, removed - note),
    suffixBytesAfter: suffix,
    noteText: unit.note.text,
    ...(subsumedBy && subsumedBy.length > 0 ? { subsumedBy } : {}),
  }
}

/**
 * The bytes of every line of the context.
 *
 * The newline that ends a line is counted with it; the last line of the context has no
 * newline, so the count is one byte too high there.
 */
function lineSizes(lines: readonly string[]): number[] {
  return lines.map((line) => Buffer.byteLength(line, "utf8") + NEWLINE_BYTES)
}

/**
 * Keeps what was cut, so that the developer can get it back by the ids of its note.
 *
 * The text that is kept is the text as it was before the cut: the whole span of the cut,
 * with the context sections that stayed in place among it (SRQ-SRT-005).
 */
function keepWhatWasCut(
  recovered: readonly RecoveredCut[],
  lines: readonly string[],
  store: RecallStore | undefined,
): void {
  if (!store) return
  for (const cut of recovered) {
    if (store.hasAll(cut.ids)) continue
    const text = lines.slice(cut.startLine - 1, cut.endLine).join("\n")
    store.put({ ids: cut.ids, kind: cut.kind, text })
  }
}

/**
 * The pieces of the call that carry the text of the context.
 *
 * The two protocols carry the messages and the tool results differently: a message content
 * is a text in one and a list of parts in the other, and a tool result is a message in one
 * and a part in the other; the reader walks both shapes, so that no protocol needs a branch
 * of its own.
 */
function collectSlots(body: Record<string, unknown>): TextSlot[] {
  const messages = body["messages"]
  if (!Array.isArray(messages)) return []
  const slots: TextSlot[] = []
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]
    if (!isRecord(message)) continue
    const content = message["content"]
    if (typeof content === "string") {
      slots.push(textSlotOf(message, "content", toolUseIdOf(message), index, message["role"] === "tool"))
      continue
    }
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (!isRecord(part)) continue
      if (part["type"] === "text" && typeof part["text"] === "string") {
        slots.push(textSlotOf(part, "text", undefined, index, message["role"] === "tool"))
        continue
      }
      if (part["type"] === "tool_result") slots.push(...toolResultSlots(part, index))
    }
  }
  return slots
}

/** The slots of the text of a tool result. */
function toolResultSlots(part: Record<string, unknown>, messageIndex: number): TextSlot[] {
  const content = part["content"]
  const toolUseId = toolUseIdOf(part)
  if (typeof content === "string") return [textSlotOf(part, "content", toolUseId, messageIndex, true)]
  if (!Array.isArray(content)) return []
  const slots: TextSlot[] = []
  for (const inner of content) {
    if (!isRecord(inner)) continue
    if (typeof inner["text"] === "string") {
      slots.push(textSlotOf(inner, "text", toolUseId, messageIndex, true))
    }
  }
  return slots
}

/** A slot that reads and writes one named field of an object. */
function textSlotOf(
  holder: Record<string, unknown>,
  field: string,
  toolUseId: string | undefined,
  messageIndex: number,
  toolResult: boolean,
): TextSlot {
  return {
    read: () => holder[field] as string,
    write: (text) => {
      holder[field] = text
    },
    toolUseId,
    toolResult,
    messageIndex,
  }
}

/**
 * The id of the tool call whose result a piece of the context carries.
 *
 * The two protocols name it differently, and both are read, so that the standalone rules
 * speak of the tools of a call whichever protocol carried it (SRQ-SRT-012).
 */
function toolUseIdOf(holder: Record<string, unknown>): string | undefined {
  for (const field of ["tool_use_id", "tool_call_id", "toolCallId"]) {
    const value = holder[field]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}
