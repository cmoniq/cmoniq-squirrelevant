import assert from "node:assert/strict"
import { test } from "node:test"
import { parseConfig } from "../src/config.js"
import { applyContextControl } from "../src/context.js"
import { parseContextMark, resolveContextMarks, type ContextMark } from "../src/marks.js"
import { SquirrelevantServer } from "../src/server.js"
import {
  bodyWith,
  buildConfig,
  callGateway,
  firstMessageText,
  landmark,
  sectionEnd,
  sectionStart,
  startFakeNextHop,
} from "./helpers.js"

/**
 * The control of the context of a call — the tests of the rows SRQ-SRT-001, SRQ-SRT-002,
 * SRQ-SRT-003, SRQ-SRT-004 and SRQ-SRT-006.
 *
 * The tests carry recorded contexts: no model call is made and no key of a machine is used.
 */

/** The id of the landmark of the reading of the message M3. */
const MESSAGE_ID = "cmon-rattorney-111111111111"
/** The id of the landmark of the request R2. */
const REQUEST_ID = "cmon-rattorney-222222222222"
/** The id of the landmark of the validation of the request R2. */
const VALIDATION_ID = "cmon-rattorney-333333333333"
/** The id of the landmark of the decision of the request R2. */
const DECISION_ID = "cmon-rattorney-444444444444"
/** The id of the landmark of the request R3, which continues R2. */
const CONTINUATION_ID = "cmon-rattorney-555555555555"
/** The id of the section of the task T1 that comes first. */
const FIRST_SECTION_ID = "cmon-rattorney-777777777777"
/** The id of the section of the task T1 that comes later. */
const SECOND_SECTION_ID = "cmon-rattorney-888888888888"

/** The text of the tool result of the second message of a body. */
function toolResultText(body: Record<string, unknown>): string {
  const messages = body["messages"] as Array<{
    content: Array<{ content: Array<{ text: string }> }>
  }>
  return messages[1].content[0].content[0].text
}

/** The marks of the given lines, as the control reads them. */
function marksOf(lines: string[]) {
  return resolveContextMarks(
    lines
      .map((line, index) => parseContextMark(line, index + 1))
      .filter((mark): mark is ContextMark => mark !== undefined),
  )
}

test("TST-SRT-001: the areas that are no longer relevant are cut, and a note stands in their place", () => {
  const body = bodyWith(
    [
      landmark("rattorney.message", "msg-M3", MESSAGE_ID),
      "the reading of M3",
      landmark("rattorney.request", "req-R2", REQUEST_ID),
      "the request",
      landmark("rattorney.validation", "req-R2", VALIDATION_ID),
      "the validation",
      landmark("rattorney.decision", "req-R2", DECISION_ID),
      "the decision",
    ].join("\n"),
  )
  applyContextControl(body, { keepKinds: [] })

  const expected = [
    landmark("rattorney.message", "msg-M3", MESSAGE_ID),
    "Informative note to all agents: squirrelevant has cut the context area between " +
      "cmon-rattorney-111111111111 (the rattorney.message of msg-M3) and " +
      "cmon-rattorney-222222222222 (the rattorney.request of req-R2) from your context, because " +
      "it is no longer relevant for future work. It is kept under these ids and can be recalled " +
      "with `squirrelevant recall cmon-rattorney-111111111111`.",
    landmark("rattorney.request", "req-R2", REQUEST_ID),
    "Informative note to all agents: squirrelevant has cut the context area between " +
      "cmon-rattorney-222222222222 (the rattorney.request of req-R2) and " +
      "cmon-rattorney-333333333333 (the rattorney.validation of req-R2) from your context, " +
      "because it is no longer relevant for future work. It is kept under these ids and can be " +
      "recalled with `squirrelevant recall cmon-rattorney-222222222222`.",
    landmark("rattorney.validation", "req-R2", VALIDATION_ID),
    "Informative note to all agents: squirrelevant has cut the context area between " +
      "cmon-rattorney-333333333333 (the rattorney.validation of req-R2) and " +
      "cmon-rattorney-444444444444 (the rattorney.decision of req-R2) from your context, " +
      "because it is no longer relevant for future work. It is kept under these ids and can be " +
      "recalled with `squirrelevant recall cmon-rattorney-333333333333`.",
    landmark("rattorney.decision", "req-R2", DECISION_ID),
    "the decision",
  ].join("\n")
  const seen = firstMessageText(body)
  if (seen !== expected) throw new Error(`the context of the call is:\n${seen}\nIt should be:\n${expected}`)
})

test("TST-SRT-001: a decided request is finished, also when a later request continues it", () => {
  const body = bodyWith(
    [
      landmark("rattorney.request", "req-R2", REQUEST_ID),
      "the work on R2",
      landmark("rattorney.validation", "req-R2", VALIDATION_ID),
      "the validation of R2",
      landmark("rattorney.decision", "req-R2", DECISION_ID),
      landmark("rattorney.request", "req-R3", CONTINUATION_ID, [REQUEST_ID]),
      "the request R3",
    ].join("\n"),
  )
  applyContextControl(body, { keepKinds: [] })
  const seen = firstMessageText(body)
  if (seen.includes("the work on R2") || seen.includes("the validation of R2")) {
    throw new Error(`the context of a decided request was not cut: ${seen}`)
  }
  if (!seen.includes("the request R3")) throw new Error("the context of the open request R3 was cut")
})

test("TST-SRT-002: a section that a later section of the same kind and origin replaces is cut", () => {
  const body = bodyWith(
    [
      sectionStart("rattorney.task", "task-T1", FIRST_SECTION_ID),
      "the body of the task",
      sectionEnd(FIRST_SECTION_ID),
      sectionStart("rattorney.task", "task-T1", SECOND_SECTION_ID),
      "the body of the task, again",
      sectionEnd(SECOND_SECTION_ID),
    ].join("\n"),
  )
  applyContextControl(body, { keepKinds: [] })

  const expected = [
    "Informative note to all agents: squirrelevant has cut the context section " +
      "cmon-rattorney-777777777777 (the rattorney.task of task-T1) from your context, because it " +
      "is no longer relevant for future work. It is kept under this id and can be recalled with " +
      "`squirrelevant recall cmon-rattorney-777777777777`.",
    sectionStart("rattorney.task", "task-T1", SECOND_SECTION_ID),
    "the body of the task, again",
    sectionEnd(SECOND_SECTION_ID),
  ].join("\n")
  const seen = firstMessageText(body)
  if (seen !== expected) throw new Error(`the context of the call is:\n${seen}\nIt should be:\n${expected}`)
})

test("TST-SRT-002: an older copy of a skill in the same form is cut, the other forms stay", () => {
  // rizzstructions refreshes a skill by sending it again: the origin names the form, so a new
  // full copy replaces the old full copy and leaves the brief copy in place.
  const OLD_FULL = "cmon-rizzstructions-aaaaaaaaaaaa"
  const BRIEF = "cmon-rizzstructions-bbbbbbbbbbbb"
  const NEW_FULL = "cmon-rizzstructions-cccccccccccc"
  const body = bodyWith(
    [
      sectionStart("rizzstructions.skill", "skill:use-rattorney:full", OLD_FULL),
      "the full skill",
      sectionEnd(OLD_FULL),
      sectionStart("rizzstructions.skill", "skill:use-rattorney:brief", BRIEF),
      "the brief skill",
      sectionEnd(BRIEF),
      sectionStart("rizzstructions.skill", "skill:use-rattorney:full", NEW_FULL),
      "the full skill, refreshed",
      sectionEnd(NEW_FULL),
    ].join("\n"),
  )
  applyContextControl(body, { keepKinds: [] })

  const expected = [
    "Informative note to all agents: squirrelevant has cut the context section " +
      `${OLD_FULL} (the rizzstructions.skill of skill:use-rattorney:full) from your context, because it ` +
      "is no longer relevant for future work. It is kept under this id and can be recalled with " +
      `\`squirrelevant recall ${OLD_FULL}\`.`,
    sectionStart("rizzstructions.skill", "skill:use-rattorney:brief", BRIEF),
    "the brief skill",
    sectionEnd(BRIEF),
    sectionStart("rizzstructions.skill", "skill:use-rattorney:full", NEW_FULL),
    "the full skill, refreshed",
    sectionEnd(NEW_FULL),
  ].join("\n")
  const seen = firstMessageText(body)
  if (seen !== expected) throw new Error(`the context of the call is:\n${seen}\nIt should be:\n${expected}`)
})

test("TST-SRT-001: the sections of the keep set stay in place when an area is cut", () => {
  const lines = [
    landmark("rattorney.request", "req-R2", REQUEST_ID),
    sectionStart("rattorney.task", "task-T1", FIRST_SECTION_ID),
    "the body of the task",
    sectionEnd(FIRST_SECTION_ID),
    landmark("rattorney.decision", "req-R2", DECISION_ID),
    "the decision",
  ]

  const kept = bodyWith(lines.join("\n"))
  applyContextControl(kept, { keepKinds: ["rattorney.task"] })
  if (firstMessageText(kept) !== lines.join("\n")) {
    throw new Error(`the section of the keep set did not stay in place: ${firstMessageText(kept)}`)
  }

  const cut = bodyWith(lines.join("\n"))
  applyContextControl(cut, { keepKinds: [] })
  const expected = [
    landmark("rattorney.request", "req-R2", REQUEST_ID),
    "Informative note to all agents: squirrelevant has cut the context area between " +
      "cmon-rattorney-222222222222 (the rattorney.request of req-R2) and " +
      "cmon-rattorney-444444444444 (the rattorney.decision of req-R2) from your context, " +
      "because it is no longer relevant for future work. It is kept under these ids and can be " +
      "recalled with `squirrelevant recall cmon-rattorney-222222222222`.",
    landmark("rattorney.decision", "req-R2", DECISION_ID),
    "the decision",
  ].join("\n")
  const seen = firstMessageText(cut)
  if (seen !== expected) throw new Error(`the context of the call is:\n${seen}\nIt should be:\n${expected}`)
})

test("TST-SRT-006: a mark that carries an id an earlier mark carries is text", () => {
  const mark = landmark("rattorney.decision", "req-R2", DECISION_ID)
  const lines = [mark, "the decision", mark, "the same decision again"]
  const resolved = marksOf(lines)
  if (resolved.landmarks.length !== 1) {
    throw new Error(`the reader kept ${resolved.landmarks.length} landmarks of the same id`)
  }
  const body = bodyWith(lines.join("\n"))
  const before = firstMessageText(body)
  applyContextControl(body, { keepKinds: [] })
  if (firstMessageText(body) !== before) throw new Error("the text of a mark that is not a mark was cut")
})

test("TST-SRT-006: an anchor without its counterpart is text", () => {
  const lines = [
    sectionStart("rattorney.task", "task-T1", FIRST_SECTION_ID),
    "the body of the task",
    "the end of the task is not there",
  ]
  const resolved = marksOf(lines)
  if (resolved.sections.length !== 0) {
    throw new Error("the reader kept a section whose end anchor is not there")
  }
  const body = bodyWith(lines.join("\n"))
  const before = firstMessageText(body)
  applyContextControl(body, { keepKinds: [] })
  if (firstMessageText(body) !== before) throw new Error("the text of an anchor that is not a mark was cut")
})

test("TST-SRT-003: a call without marks travels unchanged", () => {
  const body = { model: "m", temperature: 0.5, messages: [{ role: "user", content: "hello" }] }
  const before = JSON.stringify(body)
  applyContextControl(body, { keepKinds: [] })
  if (JSON.stringify(body) !== before) throw new Error(`the call changed: ${JSON.stringify(body)}`)
  const notABody = "a body that is not an object"
  if (applyContextControl(notABody, { keepKinds: [] }) !== notABody) {
    throw new Error("a body that is not an object did not travel unchanged")
  }
})

test("TST-SRT-004: the decision uses the context of the call alone", () => {
  const lines = [
    landmark("rattorney.request", "req-R2", REQUEST_ID),
    "the request",
    landmark("rattorney.decision", "req-R2", DECISION_ID),
    "the decision",
  ]
  const first = bodyWith(lines.join("\n"))
  applyContextControl(first, { keepKinds: [] })
  const second = bodyWith(lines.join("\n"))
  applyContextControl(second, { keepKinds: [] })
  if (firstMessageText(first) !== firstMessageText(second)) {
    throw new Error("the second call of the same context was decided differently")
  }
})

test("TST-SRT-001: the marks of a tool result are read and cut too", () => {
  const text = [
    landmark("rattorney.message", "msg-M3", MESSAGE_ID),
    "the reading of M3",
    landmark("rattorney.request", "req-R2", REQUEST_ID),
    "the request",
    landmark("rattorney.validation", "req-R2", VALIDATION_ID),
    "the validation",
    landmark("rattorney.decision", "req-R2", DECISION_ID),
    "the decision",
  ].join("\n")
  const body = {
    model: "m",
    messages: [
      { role: "assistant", content: [{ type: "text", text: "the answer of the assistant" }] },
      {
        role: "user",
        content: [{ type: "tool_result", content: [{ type: "text", text }] }],
      },
    ],
  }
  applyContextControl(body, { keepKinds: [] })
  const result = toolResultText(body)
  assert.doesNotMatch(result, /This is a context landmark/)
  if (result.includes("the reading of M3")) throw new Error("the tool result was not cut")
  if (!result.includes("squirrelevant has cut the context area")) {
    throw new Error("the tool result carries no note")
  }
  const answer = (body["messages"] as Array<{ content: Array<{ text: string }> }>)[0].content[0].text
  if (answer !== "the answer of the assistant") throw new Error("the answer of the assistant changed")
})

test("the keep set of the configuration is empty when the file names none", () => {
  const raw = { ...buildConfig() } as Record<string, unknown>
  delete raw["keepKinds"]
  const result = parseConfig(JSON.stringify(raw))
  if (!result.ok) throw new Error(`the configuration was refused: ${result.reason}`)
  if (result.config.keepKinds.length !== 0) throw new Error("the keep set of the file was not empty")

  const bad = parseConfig(JSON.stringify({ ...raw, keepKinds: "rattorney.task" }))
  if (bad.ok) throw new Error("a keep set that is not a list of kinds was accepted")
  if (!bad.reason.includes("keepKinds")) throw new Error(`the refusal does not name the field: ${bad.reason}`)
})

test("TST-SRT-001: the gateway cuts the context of the call that it forwards", async () => {
  const hop = await startFakeNextHop(() => ({ body: "{}" }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        switch: true,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
  })
  const port = await gateway.listen(0)

  const text = [
    landmark("rattorney.message", "msg-M3", MESSAGE_ID),
    "the reading of M3",
    landmark("rattorney.request", "req-R2", REQUEST_ID),
    "the request",
    landmark("rattorney.validation", "req-R2", VALIDATION_ID),
    "the validation",
    landmark("rattorney.decision", "req-R2", DECISION_ID),
    "the decision",
  ].join("\n")
  await callGateway(
    port,
    "/v1/chat/completions",
    JSON.stringify({ model: "m", messages: [{ role: "tool", content: text }] }),
  )

  const seen = hop.calls[0]?.body.toString("utf8") ?? ""
  assert.doesNotMatch(seen, /This is a context landmark/)
  if (seen.includes("the reading of M3")) throw new Error("the gateway forwarded the context that is gone")
  if (!seen.includes("squirrelevant has cut the context area")) {
    throw new Error("the gateway forwarded no note")
  }

  await gateway.close()
  await hop.close()
})

test("TST-SRT-003: only resolved rattorney markers in tool results are hidden from the model", () => {
  const opening = sectionStart("rattorney.task", "task-T1", FIRST_SECTION_ID)
  const reading = landmark("rattorney.message", "msg-M3", MESSAGE_ID)
  const payload = '{"title":"keep this"}\n'
  const unrelated = [
    sectionStart("rizzstructions.skill", "skill-A", "skill-id"),
    "skill text",
    sectionEnd("skill-id"),
    sectionStart("rattorney.task", "task-T2", SECOND_SECTION_ID),
    "Informative note to all agents: plain text",
  ].join("\n")
  const body = { messages: [
    { role: "user", content: landmark("rattorney.message", "example", "example-id") },
    { role: "tool", content: [opening, payload, sectionEnd(FIRST_SECTION_ID)].join("\n") },
    { role: "user", content: [{ type: "tool_result", content: reading + "\n" + unrelated }] },
  ] }
  const expected = structuredClone(body)
  expected.messages[1].content = payload
  expected.messages[2].content = [{ type: "tool_result", content: unrelated }]
  applyContextControl(body, { keepKinds: [], onCut: () => assert.fail("filtering is not a cut") })
  assert.deepEqual(body, expected)
})
