import { test } from "node:test"
import { applyContextControl } from "../src/context.js"
import { SECTION_RULES } from "../src/rules.js"
import { bodyWith, firstMessageText, sectionEnd, sectionStart } from "./helpers.js"

/**
 * The section rules of every rizzstructions kind — the tests of the row SRQ-SRT-002 for the
 * kinds that a later section of the same kind and the same origin replaces.
 *
 * The tests carry recorded contexts: no model call is made and no key of a machine is used.
 */

/** The kinds of the sections that a later section of the same kind replaces. */
const KINDS = [
  "rizzstructions.skill",
  "rizzstructions.reminder",
  "rizzstructions.handbook",
  "rizzstructions.manual",
  "rizzstructions.domain",
  "rizzstructions.instruction",
]

/** The id of the section that comes first. */
const OLD_ID = "cmon-rizzstructions-111111111111"

/** The id of the section that comes later. */
const NEW_ID = "cmon-rizzstructions-222222222222"

test("every rizzstructions kind has a section rule", () => {
  for (const kind of KINDS) {
    const rule = SECTION_RULES.find((entry) => entry.sectionKinds.includes(kind))
    if (!rule) throw new Error(`the kind ${kind} has no section rule`)
  }
})

for (const kind of KINDS) {
  test(`TST-SRT-002: a ${kind} that a later section of the same kind and origin replaces is cut`, () => {
    const origin = `origin:${kind}`
    const body = bodyWith(
      [
        sectionStart(kind, origin, OLD_ID),
        "the old text",
        sectionEnd(OLD_ID),
        sectionStart(kind, origin, NEW_ID),
        "the fresh text",
        sectionEnd(NEW_ID),
      ].join("\n"),
    )
    applyContextControl(body, { keepKinds: [] })

    const expected = [
      "Informative note to all agents: squirrelevant has cut the context section " +
        `${OLD_ID} (the ${kind} of ${origin}) from your context, because it ` +
        "is no longer relevant for future work. It is kept under this id and can be recalled with " +
        `\`squirrelevant recall ${OLD_ID}\`.`,
      sectionStart(kind, origin, NEW_ID),
      "the fresh text",
      sectionEnd(NEW_ID),
    ].join("\n")
    const seen = firstMessageText(body)
    if (seen !== expected) {
      throw new Error(`the context of the call is:\n${seen}\nIt should be:\n${expected}`)
    }
  })
}

test("TST-SRT-002: a section of another origin stays, the rule needs the same origin", () => {
  const body = bodyWith(
    [
      sectionStart("rizzstructions.reminder", "reminder:first", OLD_ID),
      "the first reminder",
      sectionEnd(OLD_ID),
      sectionStart("rizzstructions.reminder", "reminder:second", NEW_ID),
      "the second reminder",
      sectionEnd(NEW_ID),
    ].join("\n"),
  )
  applyContextControl(body, { keepKinds: [] })

  const seen = firstMessageText(body)
  if (!seen.includes("the first reminder")) {
    throw new Error(`a reminder of another origin was cut:\n${seen}`)
  }
  if (!seen.includes("the second reminder")) {
    throw new Error(`the newest reminder was cut:\n${seen}`)
  }
})

test("TST-SRT-002: a kind without a section rule stays in place", () => {
  const body = bodyWith(
    [
      sectionStart("rizzstructions.other", "other:one", OLD_ID),
      "the text of the other kind",
      sectionEnd(OLD_ID),
      sectionStart("rizzstructions.other", "other:one", NEW_ID),
      "the text of the other kind, again",
      sectionEnd(NEW_ID),
    ].join("\n"),
  )
  applyContextControl(body, { keepKinds: [] })

  const seen = firstMessageText(body)
  if (!seen.includes("the text of the other kind")) {
    throw new Error(`a kind without a rule was cut:\n${seen}`)
  }
})
