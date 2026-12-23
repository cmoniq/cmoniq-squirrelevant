/**
 * The area rules and the section rules of squirrelevant, as they are written in the context
 * specification (`.specify/context.md`): one entry per row, so that a reader sees the same
 * rules as the page does.
 *
 * A kind that has no rule keeps its areas and its sections.
 */

/** The kind of the landmark that finishes the request it belongs to. */
const DECISION_MARK_KIND = "rattorney.decision"

/** The kind of a terraform emitted by rizzstructions (SRQ-SRT-016). */
export const RIZZSTRUCTIONS_TERRAFORM_KIND = "rizzstructions.terraform"

/** The condition that makes a non-rizzstructions section no longer relevant for future work. */
const NO_LONGER_RELEVANT_WHEN = "a later section of the same kind has the same origin"

/** The condition that makes a rizzstructions section no longer relevant for future work (SRQ-SRT-002, SRQ-SRT-016). */
const RIZZSTRUCTIONS_NO_LONGER_RELEVANT_WHEN =
  "a later section of the same kind has the same origin, or a later rizzstructions.terraform has the same origin"

/** A condition of a rule on a landmark. */
export type LandmarkCondition =
  /** The condition holds for every landmark. */
  | { readonly kind: "always" }
  /** The condition holds for no landmark. */
  | { readonly kind: "never" }
  /** The request the landmark belongs to is finished (SRQ-SRT-004 reads the context alone). */
  | { readonly kind: "finished" }

/** One row of the table of the area rules. */
export interface AreaRule {
  /** The kinds of the landmarks the row speaks of. */
  readonly landmarkKinds: readonly string[]
  /** The condition on the landmark at the start of the area. */
  readonly atStart: LandmarkCondition
  /** The condition on the landmark at the end of the area. */
  readonly atEnd: LandmarkCondition
}

/** The area rules of squirrelevant, one entry per row of the context specification. */
export const AREA_RULES: readonly AreaRule[] = [
  { landmarkKinds: ["rattorney.message"], atStart: { kind: "always" }, atEnd: { kind: "never" } },
  { landmarkKinds: [DECISION_MARK_KIND], atStart: { kind: "always" }, atEnd: { kind: "always" } },
  {
    landmarkKinds: [
      "rattorney.request",
      "rattorney.question",
      "rattorney.validation",
      "rattorney.commit",
    ],
    atStart: { kind: "finished" },
    atEnd: { kind: "finished" },
  },
]

/** One row of the table of the section rules. */
export interface SectionRule {
  /** The kinds of the sections the row speaks of. */
  readonly sectionKinds: readonly string[]
  /** The condition of the row. */
  readonly noLongerRelevantWhen:
    | typeof NO_LONGER_RELEVANT_WHEN
    | typeof RIZZSTRUCTIONS_NO_LONGER_RELEVANT_WHEN
  /** Whether a later `rizzstructions.terraform` naming the same origin makes this section no longer relevant (SRQ-SRT-016). */
  readonly withdrawnByTerraform?: boolean
}

/**
 * The section rules of squirrelevant, one entry per row of the context specification.
 *
 * Every rizzstructions kind has its own row: a reminder, a handbook, a manual, a domain,
 * a skill or an instruction that a later one of the same kind and the same origin replaces —
 * or that a later `rizzstructions.terraform` of the same origin withdraws — is no longer
 * relevant for future work (SRQ-SRT-002, SRQ-SRT-016).
 */
export const SECTION_RULES: readonly SectionRule[] = [
  {
    sectionKinds: ["rattorney.task"],
    noLongerRelevantWhen: NO_LONGER_RELEVANT_WHEN,
  },
  {
    sectionKinds: ["rizzstructions.skill"],
    noLongerRelevantWhen: RIZZSTRUCTIONS_NO_LONGER_RELEVANT_WHEN,
    withdrawnByTerraform: true,
  },
  {
    sectionKinds: ["rizzstructions.reminder"],
    noLongerRelevantWhen: RIZZSTRUCTIONS_NO_LONGER_RELEVANT_WHEN,
    withdrawnByTerraform: true,
  },
  {
    sectionKinds: ["rizzstructions.handbook"],
    noLongerRelevantWhen: RIZZSTRUCTIONS_NO_LONGER_RELEVANT_WHEN,
    withdrawnByTerraform: true,
  },
  {
    sectionKinds: ["rizzstructions.manual"],
    noLongerRelevantWhen: RIZZSTRUCTIONS_NO_LONGER_RELEVANT_WHEN,
    withdrawnByTerraform: true,
  },
  {
    sectionKinds: ["rizzstructions.domain"],
    noLongerRelevantWhen: RIZZSTRUCTIONS_NO_LONGER_RELEVANT_WHEN,
    withdrawnByTerraform: true,
  },
  {
    sectionKinds: ["rizzstructions.instruction"],
    noLongerRelevantWhen: RIZZSTRUCTIONS_NO_LONGER_RELEVANT_WHEN,
    withdrawnByTerraform: true,
  },
]

/** The landmark kinds the rules speak of. */
export interface RuleLandmark {
  readonly id: string
  readonly markKind: string
  readonly origin: string
  readonly line: number
}

/** The rule of the areas that a kind of landmark belongs to. */
export function areaRuleOf(markKind: string): AreaRule | undefined {
  return AREA_RULES.find((rule) => rule.landmarkKinds.includes(markKind))
}

/** The rule of the sections that a kind of section belongs to. */
export function sectionRuleOf(markKind: string): SectionRule | undefined {
  return SECTION_RULES.find((rule) => rule.sectionKinds.includes(markKind))
}

/**
 * Tells whether a condition holds for a landmark.
 *
 * The decision uses the context of the call alone (SRQ-SRT-004): the landmarks of the call
 * are the only thing that is read, and nothing is kept between two calls.
 */
export function holdsCondition(
  condition: LandmarkCondition,
  landmark: RuleLandmark,
  landmarks: readonly RuleLandmark[],
): boolean {
  switch (condition.kind) {
    case "always":
      return true
    case "never":
      return false
    case "finished":
      // A later decision landmark with the same origin finishes the request of the landmark, and
      // what a later request that continues it needs of it, it carries itself.
      return landmarks.some(
        (other) =>
          other.line > landmark.line &&
          other.markKind === DECISION_MARK_KIND &&
          other.origin === landmark.origin,
      )
  }
}
