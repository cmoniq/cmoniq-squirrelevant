import { areaRuleOf, sectionRuleOf } from "./rules.js"

/**
 * The marks of the context, read back from the text of a call.
 *
 * A mark that cannot be trusted is read as plain text (SRQ-SRT-006).
 */

/** The prefix every mark of the ecosystem carries (SRQ-HRN-101). */
export const MARK_PREFIX = "Informative note to all agents:"

/** Compact SRQ-HRN-101 wire forms. */
const COMPACT_SECTION_START = /^Informative note to all agents: section (\S+) (\S+) (\S+)(?: in (\S+))?$/
const COMPACT_SECTION_END = /^Informative note to all agents: end (\S+)$/
const COMPACT_LANDMARK = /^Informative note to all agents: landmark (\S+) (\S+) (\S+)(?: refs (.+))?$/

/** The phrase that opens the legacy verbose anchor of a context section. */
const SECTION_START_PHRASE = "This is the start of a context section"

/** The phrase that closes the legacy verbose anchor of a context section. */
const SECTION_END_PHRASE = "This is the end of the context section"

/** The namespace of the mark kinds that the gateway omits from the forwarded tool results. */
const RATTORNEY_NAMESPACE = "rattorney."

/** The suffix of the mark kind of a terraform (SRQ-SRT-016). */
const TERRAFORM_SUFFIX = ".terraform"

/** A landmark: a mark at a point of a process, enclosing nothing. */
export interface LandmarkMark {
  readonly kind: "landmark"
  readonly id: string
  readonly markKind: string
  readonly origin: string
  readonly refs: readonly string[]
  readonly line: number
}

/** The start anchor of a context section. */
export interface SectionStartMark {
  readonly kind: "section-start"
  readonly id: string
  readonly markKind: string
  readonly origin: string
  readonly parent?: string
  readonly line: number
}

/** The end anchor of a context section. */
export interface SectionEndMark {
  readonly kind: "section-end"
  readonly id: string
  readonly line: number
}

/** A mark of the context. */
export type ContextMark = LandmarkMark | SectionStartMark | SectionEndMark

/** A context section: the marks that open and close it and what they name. */
export interface ContextSection {
  readonly id: string
  readonly markKind: string
  readonly origin: string
  readonly parent?: string
  readonly startLine: number
  readonly endLine: number
}

/** The marks of a context that the control may use. */
export interface ContextMarks {
  readonly landmarks: readonly LandmarkMark[]
  readonly sections: readonly ContextSection[]
}

/**
 * Reads one line of a call as a mark.
 *
 * A line that does not carry the prefix of the marks is not a mark at all, and a line that
 * carries the prefix but no known wording is text as well: the reader never guesses.
 */
export function parseContextMark(line: string, lineNumber: number): ContextMark | undefined {
  if (!line.startsWith(MARK_PREFIX)) return undefined

  // Compact SRQ-HRN-101 forms.
  const compactStart = COMPACT_SECTION_START.exec(line)
  if (compactStart) {
    return {
      kind: "section-start",
      id: compactStart[3],
      markKind: compactStart[1],
      origin: compactStart[2],
      ...(compactStart[4] ? { parent: compactStart[4] } : {}),
      line: lineNumber,
    }
  }
  const compactEnd = COMPACT_SECTION_END.exec(line)
  if (compactEnd) {
    return { kind: "section-end", id: compactEnd[1], line: lineNumber }
  }
  const compactLandmark = COMPACT_LANDMARK.exec(line)
  if (compactLandmark) {
    return {
      kind: "landmark",
      id: compactLandmark[3],
      markKind: compactLandmark[1],
      origin: compactLandmark[2],
      refs: compactLandmark[4] ? compactLandmark[4].split(", ").map((ref) => ref.trim()) : [],
      line: lineNumber,
    }
  }

  // Legacy verbose SRQ-HRN-101 forms (kept for backwards-compatible parsing).
  if (line.includes(SECTION_START_PHRASE)) {
    const head = /holds the (\S+) of (\S+) within your context: (\S+)\./.exec(line)
    if (!head) return undefined
    const parent = /It lies inside (\S+)\./.exec(line)
    return {
      kind: "section-start",
      id: head[3],
      markKind: head[1],
      origin: head[2],
      ...(parent ? { parent: parent[1] } : {}),
      line: lineNumber,
    }
  }
  if (line.includes(SECTION_END_PHRASE)) {
    const id = /end of the context section (\S+)\./.exec(line)
    if (!id) return undefined
    return { kind: "section-end", id: id[1], line: lineNumber }
  }
  const head = /situates the (\S+) of (\S+) within your context: (\S+)\./.exec(line)
  if (!head) return undefined
  const refs = /It refers to ([^.]+)\./.exec(line)
  return {
    kind: "landmark",
    id: head[3],
    markKind: head[1],
    origin: head[2],
    refs: refs ? refs[1].split(", ").map((ref) => ref.trim()) : [],
    line: lineNumber,
  }
}

/**
 * Reads the marks of a context and keeps the ones that may be used.
 *
 * A mark that has no pair, or a mark that carries an id an earlier mark carries, is text.
 */
export function resolveContextMarks(marks: readonly ContextMark[]): ContextMarks {
  const pairs = pairAnchors(marks)
  const landmarks: LandmarkMark[] = []
  const sections: ContextSection[] = []
  for (const mark of marks) {
    if (!isGenuine(mark, marks, pairs)) continue
    if (mark.kind === "landmark") {
      landmarks.push(mark)
      continue
    }
    if (mark.kind !== "section-start") continue
    const end = pairs.get(mark)
    if (!end) continue
    sections.push({
      id: mark.id,
      markKind: mark.markKind,
      origin: mark.origin,
      ...(mark.parent ? { parent: mark.parent } : {}),
      startLine: mark.line,
      endLine: end.line,
    })
  }
  return { landmarks, sections }
}

/**
 * Pairs the anchors of every section.
 *
 * The anchors of one id are paired in the order they come, so an anchor that is left over is text.
 */
function pairAnchors(marks: readonly ContextMark[]): Map<ContextMark, ContextMark> {
  const starts = new Map<string, SectionStartMark[]>()
  const ends = new Map<string, SectionEndMark[]>()
  for (const mark of marks) {
    if (mark.kind === "section-start") starts.set(mark.id, [...(starts.get(mark.id) ?? []), mark])
    if (mark.kind === "section-end") ends.set(mark.id, [...(ends.get(mark.id) ?? []), mark])
  }
  const pairs = new Map<ContextMark, ContextMark>()
  for (const [id, list] of starts) {
    const other = ends.get(id)
    if (!other) continue
    const count = Math.min(list.length, other.length)
    for (let index = 0; index < count; index++) pairs.set(list[index], other[index])
  }
  return pairs
}

/**
 * Tells whether a mark may be used.
 *
 * The counterpart of an anchor is the mark of the other kind with the same id; the rule of
 * the duplicated ids does not touch it, because every section carries one id twice.
 */
function isGenuine(
  mark: ContextMark,
  marks: readonly ContextMark[],
  pairs: Map<ContextMark, ContextMark>,
): boolean {
  const earlier = marks.filter((other) => other.line < mark.line && other.id === mark.id)
  if (mark.kind === "landmark") return earlier.length === 0
  const counterpart = pairs.get(mark)
  if (!counterpart) return false
  return earlier.every((other) => other === counterpart)
}

/** Hides only recognized rattorney markers in the model's copy of tool results. */
export function hiddenToolMarks(resolved: ContextMarks, inTool: (line: number) => boolean): Set<number> {
  const omittedLines = new Set<number>()
  for (const mark of resolved.landmarks) {
    if (inTool(mark.line) && mark.markKind.startsWith(RATTORNEY_NAMESPACE) && areaRuleOf(mark.markKind)) {
      omittedLines.add(mark.line)
    }
  }
  for (const section of resolved.sections) {
    if (!section.markKind.startsWith(RATTORNEY_NAMESPACE) || !sectionRuleOf(section.markKind)) continue
    if (inTool(section.startLine) && inTool(section.endLine)) {
      omittedLines.add(section.startLine)
      omittedLines.add(section.endLine)
    }
  }
  return omittedLines
}

/** Tells whether a mark kind is a terraform mark of a Cmoniq tool (`<tool>.terraform`, SRQ-SRT-016). */
export function isTerraformKind(markKind: string): boolean {
  const dot = markKind.indexOf(".")
  return (
    dot > 0 &&
    markKind.endsWith(TERRAFORM_SUFFIX) &&
    dot === markKind.length - TERRAFORM_SUFFIX.length
  )
}

/**
 * Lines of every genuine terraform (section or landmark) that squirrelevant leaves out of the
 * forwarded context of a model call (SRQ-SRT-003, SRQ-SRT-016).
 */
export function terraformLines(resolved: ContextMarks): Set<number> {
  const omitted = new Set<number>()
  for (const mark of resolved.landmarks) {
    if (isTerraformKind(mark.markKind)) omitted.add(mark.line)
  }
  for (const section of resolved.sections) {
    if (!isTerraformKind(section.markKind)) continue
    for (let line = section.startLine; line <= section.endLine; line++) omitted.add(line)
  }
  return omitted
}
