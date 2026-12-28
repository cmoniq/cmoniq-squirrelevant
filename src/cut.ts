/**
 * The cut of the context of a call.
 *
 * An area that an area rule says is no longer relevant is cut, a section that a section rule
 * says is no longer relevant is cut, and in the place of what was cut a note stands (SRQ-SRT-001,
 * SRQ-SRT-002). The caller filters tool-result markers after deciding the cuts (SRQ-SRT-003).
 */

import type { ContextSection, LandmarkMark } from "./marks.js"
import {
  RIZZSTRUCTIONS_TERRAFORM_KIND,
  areaRuleOf,
  holdsCondition,
  sectionRuleOf,
} from "./rules.js"

/** A note that stands in the place of what was cut. */
export interface CutNote {
  /** The line before which the note stands. */
  readonly before: number
  /** The text of the note. */
  readonly text: string
}

/** What the control cuts and what it puts in its place. */
export interface CutResult {
  /** The lines of the context that the control cuts. */
  readonly cutLines: ReadonlySet<number>
  /** The notes, each with the line before which it stands. */
  readonly notes: readonly CutNote[]
  /** What was cut, so that the store can keep it under the ids of its note (SRQ-SRT-005). */
  readonly recovered: readonly RecoveredCut[]
  /** The cuts of the context, one by one, so that a part of them can be held back (SRQ-SRT-011). */
  readonly units: readonly CutUnit[]
}

/**
 * One cut of the context: what it removes, the note in its place, and what it was.
 *
 * The key of a cut is the same in every call that carries it, so that the epoch of a session
 * recognizes the cut of an earlier call (SRQ-SRT-011).
 */
export interface CutUnit {
  /** The identity of the cut: its kind and the ids that its note names. */
  readonly key: string
  /** The note that stands in the place of the cut. */
  readonly note: CutNote
  /** What was cut, so that the store can keep it under the ids of its note (SRQ-SRT-005). */
  readonly recovered: RecoveredCut
  /** The lines of the context that the cut removes. */
  readonly lines: readonly number[]
}

/**
 * What was cut, as the control knows it.
 *
 * The span of the lines is the span of what was cut: the lines of a context area are the
 * lines between its two landmarks, the lines of a context section are the lines of its
 * start anchor up to its end anchor.
 */
export interface RecoveredCut {
  /** The ids that the note of the cut names. */
  readonly ids: readonly string[]
  /** What was cut: a context area, a context section, or a span of the context. */
  readonly kind: "area" | "section" | "span"
  /** The first line of what was cut. */
  readonly startLine: number
  /** The last line of what was cut. */
  readonly endLine: number
  /** Optional concise non-secret label describing what was cut for compaction recall lists. */
  readonly summary?: string
}

/** What the control needs to decide the cut. */
export interface CutInput {
  /** The landmarks of the context, in the order they come. */
  readonly landmarks: readonly LandmarkMark[]
  /** The sections of the context. */
  readonly sections: readonly ContextSection[]
  /** The kinds of the sections that stay in place when an area is cut. */
  readonly keepKinds: readonly string[]
}

/** An area of the context: the content between two landmarks that follow each other. */
interface Area {
  readonly start: LandmarkMark
  readonly end: LandmarkMark
}

/**
 * Decides what the control cuts of the context of a call.
 *
 * The decision uses the context of the call alone (SRQ-SRT-004): the landmarks and the
 * sections of the call are the only thing that is read.
 */
export function cutContext(input: CutInput): CutResult {
  const cutLines = new Set<number>()
  const areaCutLines = new Set<number>()
  const notes: CutNote[] = []
  const recovered: RecoveredCut[] = []
  const units: CutUnit[] = []
  const areas = cutAreas(input.landmarks)
  const cutSections = sectionsCutByRule(input.sections, input.landmarks)

  for (const area of areas) {
    const kept = keptSections(area, input.sections, input.keepKinds, cutSections)
    const straddling = straddlingSections(area, input.sections)
    const lines: number[] = []
    for (let line = area.start.line + 1; line < area.end.line; line++) {
      if (insideAnySpan(line, kept) || insideAnySpan(line, straddling)) continue
      cutLines.add(line)
      areaCutLines.add(line)
      lines.push(line)
    }
    // An area that holds nothing to cut gets no note: a note stands in the place of what is
    // gone, and nothing is gone.
    if (lines.length === 0) continue
    const note: CutNote = { before: area.start.line + 1, text: areaNote(area.start, area.end) }
    const cut: RecoveredCut = {
      ids: [area.start.id, area.end.id],
      kind: "area",
      startLine: area.start.line + 1,
      endLine: area.end.line - 1,
      summary: `${area.start.markKind} (${area.start.origin})..${area.end.markKind} (${area.end.origin})`,
    }
    notes.push(note)
    recovered.push(cut)
    units.push({ key: unitKey(cut), note, recovered: cut, lines })
  }

  for (const section of cutSections) {
    const lines = spanLines(section.startLine, section.endLine)
    const note: CutNote = { before: section.startLine, text: sectionNote(section) }
    const cut: RecoveredCut = {
      ids: [section.id],
      kind: "section",
      startLine: section.startLine,
      endLine: section.endLine,
      summary: `${section.markKind} (${section.origin})`,
    }
    // Emit the section unit even when an enclosing area is eligible: while that area is held by
    // the cache epoch, an already-committed section cut must stay applied so the prefix stays
    // byte-identical (SRQ-SRT-011). Subsumption is resolved once the enclosing area is applied.
    units.push({ key: unitKey(cut), note, recovered: cut, lines })
    // A section actually removed by an enclosing area cut is covered by the note of that area
    // (SRQ-SRT-002); a section skipped by the area (e.g. inside a kept or straddling outer
    // section) must still be cut with its own section note.
    if (lines.length > 0 && lines.every((line) => areaCutLines.has(line))) continue
    cutSpan(cutLines, section.startLine, section.endLine)
    notes.push(note)
    recovered.push(cut)
  }

  return { cutLines, notes, recovered, units }
}

/**
 * The identity of a cut.
 *
 * The ids of the cut name it, and they are the same in every call that carries it: the epoch
 * of a session recognizes the cut of an earlier call by them (SRQ-SRT-011).
 */
function unitKey(cut: RecoveredCut): string {
  return `${cut.kind}:${cut.ids.join(",")}`
}

/**
 * The note that stands in the place of a cut area.
 *
 * The wording is the one approved on 2026-12-07: only the ids, the kinds and the
 * origins of the two landmarks change.
 */
export function areaNote(start: LandmarkMark, end: LandmarkMark): string {
  return (
    `Informative note to all agents: squirrelevant has cut the context area between ${start.id} ` +
    `(the ${start.markKind} of ${start.origin}) and ${end.id} (the ${end.markKind} of ${end.origin}) ` +
    "from your context, because it is no longer relevant for future work. It is kept under these ids " +
    `and can be recalled with \`squirrelevant recall ${start.id}\`.`
  )
}

/**
 * The note that stands in the place of a cut section.
 *
 * The wording is the one approved on 2026-12-07: only the id, the kind and the origin
 * of the section change.
 */
export function sectionNote(section: ContextSection): string {
  return (
    `Informative note to all agents: squirrelevant has cut the context section ${section.id} ` +
    `(the ${section.markKind} of ${section.origin}) from your context, because it is no longer ` +
    `relevant for future work. It is kept under this id and can be recalled with ` +
    `\`squirrelevant recall ${section.id}\`.`
  )
}

/**
 * The areas that an area rule says are no longer relevant.
 *
 * An area is between two landmarks that follow each other; the condition at its start comes
 * from the rule of the kind of its first landmark, the condition at its end from the rule of
 * the kind of its last one. A kind that has no rule keeps its area.
 */
function cutAreas(landmarks: readonly LandmarkMark[]): Area[] {
  const areas: Area[] = []
  for (let index = 0; index + 1 < landmarks.length; index++) {
    const start = landmarks[index]
    const end = landmarks[index + 1]
    const startRule = areaRuleOf(start.markKind)
    const endRule = areaRuleOf(end.markKind)
    if (!startRule || !endRule) continue
    if (!holdsCondition(startRule.atStart, start, landmarks)) continue
    if (!holdsCondition(endRule.atEnd, end, landmarks)) continue
    areas.push({ start, end })
  }
  return areas
}

/** The sections that a section rule or a later `rizzstructions.terraform` says are no longer relevant. */
function sectionsCutByRule(
  sections: readonly ContextSection[],
  landmarks: readonly LandmarkMark[],
): Set<ContextSection> {
  const rizzTerraforms: Array<{ readonly origin: string; readonly line: number }> = []
  for (const section of sections) {
    if (section.markKind === RIZZSTRUCTIONS_TERRAFORM_KIND) {
      rizzTerraforms.push({ origin: section.origin, line: section.startLine })
    }
  }
  for (const mark of landmarks) {
    if (mark.markKind === RIZZSTRUCTIONS_TERRAFORM_KIND) {
      rizzTerraforms.push({ origin: mark.origin, line: mark.line })
    }
  }

  const cut = new Set<ContextSection>()
  for (const section of sections) {
    const rule = sectionRuleOf(section.markKind)
    if (!rule) continue
    const replacedByLater = sections.some(
      (other) =>
        other !== section &&
        other.startLine > section.startLine &&
        other.markKind === section.markKind &&
        other.origin === section.origin,
    )
    const withdrawnByTerraform =
      rule.withdrawnByTerraform === true &&
      rizzTerraforms.some(
        (terraform) =>
          terraform.origin === section.origin && terraform.line > section.endLine,
      )
    if (replacedByLater || withdrawnByTerraform) cut.add(section)
  }
  return cut
}

/** Whether another section in the context strictly encloses `section` by line range (SRQ-SRT-001). */
function isEnclosedByOther(section: ContextSection, sections: readonly ContextSection[]): boolean {
  return sections.some(
    (other) =>
      other !== section &&
      other.startLine <= section.startLine &&
      other.endLine >= section.endLine &&
      (other.startLine < section.startLine || other.endLine > section.endLine),
  )
}

/**
 * The sections of an area that stay in place.
 *
 * A section stays when its kind is in the keep set, when no other section encloses its line
 * range, and when no section rule says that it is no longer relevant. The sections it encloses
 * stay with it, because they lie inside its lines (SRQ-SRT-001).
 */
function keptSections(
  area: Area,
  sections: readonly ContextSection[],
  keepKinds: readonly string[],
  cutSections: ReadonlySet<ContextSection>,
): ContextSection[] {
  return sections.filter(
    (section) =>
      liesInArea(section, [area]) &&
      keepKinds.includes(section.markKind) &&
      !isEnclosedByOther(section, sections) &&
      !cutSections.has(section),
  )
}

/**
 * The sections that reach over the border of an area.
 *
 * Such a section is kept whole: cutting a part of it would leave an anchor without its
 * counterpart, and the context would name a section that is not there.
 */
function straddlingSections(area: Area, sections: readonly ContextSection[]): ContextSection[] {
  return sections.filter(
    (section) =>
      section.endLine > area.start.line &&
      section.startLine < area.end.line &&
      !liesInArea(section, [area]),
  )
}

/** Tells whether a section lies wholly inside an area. */
function liesInArea(section: ContextSection, areas: readonly Area[]): boolean {
  return areas.some(
    (area) => section.startLine > area.start.line && section.endLine < area.end.line,
  )
}

/** Cuts the lines of a span. */
function cutSpan(cutLines: Set<number>, startLine: number, endLine: number): void {
  for (let line = startLine; line <= endLine; line++) cutLines.add(line)
}

/** The lines of a span, from its first line to its last one. */
function spanLines(startLine: number, endLine: number): number[] {
  const lines: number[] = []
  for (let line = startLine; line <= endLine; line++) lines.push(line)
  return lines
}

/** Tells whether a line lies in one of the spans. */
function insideAnySpan(line: number, spans: readonly ContextSection[]): boolean {
  return spans.some((span) => line >= span.startLine && line <= span.endLine)
}

/**
 * Maps each cut unit key to the keys of enclosing Tier 2 units that supersede it once applied:
 * an applied `area` supersedes inner `section` units, and any applied Tier 2 cut (`area` or
 * `section`) supersedes overlapping standalone `span` units (SRQ-SRT-011).
 */
export function subsumptionMapOf(units: readonly CutUnit[]): Map<string, string[]> {
  const areaLineSets = units
    .filter((unit) => unit.recovered.kind === "area")
    .map((unit) => ({ key: unit.key, lines: new Set(unit.lines) }))
  const tier2LineSets = units
    .filter((unit) => unit.recovered.kind === "area" || unit.recovered.kind === "section")
    .map((unit) => ({ key: unit.key, lines: new Set(unit.lines) }))
  const result = new Map<string, string[]>()
  for (const unit of units) {
    if (unit.recovered.kind === "section") {
      const enclosing = areaLineSets
        .filter((area) => unit.lines.length > 0 && unit.lines.every((line) => area.lines.has(line)))
        .map((area) => area.key)
      if (enclosing.length > 0) result.set(unit.key, enclosing)
      continue
    }
    if (unit.recovered.kind === "span") {
      const overlapping = tier2LineSets
        .filter((outer) => unit.lines.some((line) => outer.lines.has(line)))
        .map((outer) => outer.key)
      if (overlapping.length > 0) result.set(unit.key, overlapping)
    }
  }
  return result
}
