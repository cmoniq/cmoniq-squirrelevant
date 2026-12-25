/**
 * The control of the context of a model call (SRQ-SRT-001, SRQ-SRT-002, SRQ-SRT-003, SRQ-SRT-021).
 *
 * Resolves context marks, area/section rules, standalone tool-result rules, and optional
 * high-pressure aged assistant cuts, applying epoch decisions and archiving every cut span.
 */

import { agedAssistantCuts } from "./assistant-cuts.js"
import type { CacheKnobs } from "./cache-config.js"
import { isRecord } from "./config-values.js"
import {
  assistantTextSpans,
  collectSlots,
  overlapsLines,
  sanitizeEmptiedMessages,
  toolResultSpans,
  type TextSlot,
} from "./context-slots.js"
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
import type { AgedAssistantMessagesConfig, PressureThresholds } from "./pressure-config.js"
import type { RecallStore } from "./recall-store.js"
import { standaloneCuts } from "./standalone.js"
import type { StandaloneConfig } from "./standalone-config.js"

/** The bytes of the newline that ends a line of the context. */
const NEWLINE_BYTES = 1

/** What the control needs to decide the cut. */
export interface ContextControlOptions {
  readonly keepKinds: readonly string[]
  readonly store?: RecallStore
  readonly onCut?: (cuts: readonly RecoveredCut[]) => void
  readonly epoch?: EpochDecider
  readonly knobs?: CacheKnobs
  readonly sessionKey?: string | null
  readonly bytesIn?: number
  readonly onDecision?: (decision: EpochDecision) => void
  readonly standalone?: StandaloneConfig
  readonly agedAssistant?: AgedAssistantMessagesConfig
  readonly pressure?: PressureThresholds
  readonly onNoUnits?: () => void
}

/**
 * Applies context control to a parsed model call body and returns the controlled body.
 *
 * Cuts are persisted to `options.store` before being replaced with recall notes in place.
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
  const units = [
    ...cut.units,
    ...standaloneUnits(context, slots, slotLines, lines, protectedLines, options),
    ...assistantUnits(context, slots, slotLines, protectedLines, options),
  ]
  const omittedLines = hiddenToolMarks(resolved, (line) => slots[owner[line - 1]!].toolResult)
  for (const line of terraformLines(resolved)) omittedLines.add(line)

  if (units.length === 0) options.onNoUnits?.()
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
    if (list) list.push(noteText)
    else notesBefore.set(unit.note.before, [noteText])
  }
  for (const unit of applied) {
    for (const line of unit.lines) omittedLines.add(line)
  }

  const written: string[][] = slots.map(() => [])
  lines.forEach((line, index) => {
    const number = index + 1
    const slot = owner[index]!
    const notes = notesBefore.get(number)
    if (notes) written[slot].push(...notes)
    if (!omittedLines.has(number)) written[slot].push(line)
  })
  const emptiedSlots = new Set<number>()
  written.forEach((renderedLines, index) => {
    const prevText = slots[index]!.read()
    const nextText = renderedLines.join("\n")
    slots[index]!.write(nextText)
    if (prevText.trim().length > 0 && nextText.trim().length === 0) {
      emptiedSlots.add(index)
    }
  })
  if (emptiedSlots.size > 0) {
    sanitizeEmptiedMessages(context, slots, emptiedSlots)
  }

  return context
}

/** Asks the cache epoch which eligible cuts to apply now and which to defer. */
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
    ...(options.pressure ? { pressure: options.pressure } : {}),
  })
}

/** Computes standalone tool-result cut units outside protected lines (SRQ-SRT-012). */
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

/** Computes aged bulky assistant message cut units during high-pressure deep clean (SRQ-SRT-021). */
function assistantUnits(
  context: unknown,
  slots: readonly TextSlot[],
  slotLines: readonly number[][],
  protectedLines: ReadonlySet<number>,
  options: ContextControlOptions,
): CutUnit[] {
  if (!options.agedAssistant?.enabled) return []
  const spans = assistantTextSpans(slots, slotLines, protectedLines)
  return agedAssistantCuts({ config: options.agedAssistant, body: context, spans })
}

/** Lines carrying context marks, terraforms, or kept sections that standalone/deep rules never cut. */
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

/** Computes saved bytes and trailing suffix bytes for one candidate cut. */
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

/** Computes UTF-8 byte lengths (including trailing newline) for every flattened line. */
function lineSizes(lines: readonly string[]): number[] {
  return lines.map((line) => Buffer.byteLength(line, "utf8") + NEWLINE_BYTES)
}

/** Persists newly cut spans into `RecallStore`, skipping already-stored cuts to preserve timestamps. */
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
