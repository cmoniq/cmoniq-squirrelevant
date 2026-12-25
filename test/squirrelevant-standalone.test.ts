import { test } from "node:test"
import { applyContextControl } from "../src/context.js"
import { RecallStore } from "../src/recall-store.js"
import { readStandaloneConfig, type StandaloneConfig } from "../src/standalone-config.js"
import { scratchStorePath } from "./helpers.js"

/**
 * The standalone rules: the cuts that need no mark of the context — the tests of the row
 * SRQ-SRT-012 and of the row SRQ-SRT-003 for the spans that a rule cuts.
 *
 * The tests carry recorded calls: no model call is made and no key of a machine is used.
 */

/** The rules of a gateway that cuts the duplicate file reads and nothing else. */
const DUPLICATE_READS: StandaloneConfig = {
  duplicateFileReads: { enabled: true },
  bulkyToolOutputs: { enabled: false, minBytes: 2048, minAgeTurns: 3 },
}

/** The rules of a gateway that cuts the bulky tool outputs and nothing else. */
const BULKY_OUTPUTS: StandaloneConfig = {
  duplicateFileReads: { enabled: false },
  bulkyToolOutputs: { enabled: true, minBytes: 10, minAgeTurns: 1 },
}

/** The file the calls of the tests read. */
const FILE = "/tmp/a-file.ts"

/**
 * A call that reads a file twice.
 *
 * The second read starts at the line the second offset names and reads the lines the second
 * limit names.
 */
function callWithReads(secondOffset: number, secondLimit: number): Record<string, unknown> {
  return {
    model: "m",
    messages: [
      { role: "user", content: "read the file" },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "toolu_first", name: "Read", input: { file_path: FILE, offset: 1, limit: 10 } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_first", content: [{ type: "text", text: "the first read" }] },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "toolu_second",
            name: "Read",
            input: { file_path: FILE, offset: secondOffset, limit: secondLimit },
          },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_second", content: [{ type: "text", text: "the second read" }] },
        ],
      },
    ],
  }
}

/** A call that reads a file, writes it, and reads it again. */
function callWithWriteBetween(): Record<string, unknown> {
  const body = callWithReads(1, 10)
  const messages = body["messages"] as Array<{ role: string; content: unknown }>
  messages.splice(3, 0, {
    role: "assistant",
    content: [
      { type: "tool_use", id: "toolu_write", name: "Edit", input: { file_path: FILE } },
    ],
  })
  return body
}

/** The text of the tool result that stands in the message with the given index. */
function resultText(body: Record<string, unknown>, message: number): string {
  const messages = body["messages"] as Array<{ content: Array<{ content: Array<{ text: string }> }> }>
  return messages[message].content[0].content[0].text
}

test("the standalone rules are off until the configuration turns them on", () => {
  const body = callWithReads(1, 10)
  applyContextControl(body, { keepKinds: [] })
  if (resultText(body, 2) !== "the first read") {
    throw new Error("a read was cut while the rules were off")
  }
})

test("the configuration reads the standalone rules", () => {
  const read = readStandaloneConfig({
    duplicateFileReads: { enabled: true },
    bulkyToolOutputs: { enabled: true, minBytes: 100, minAgeTurns: 2 },
  })
  if (!read.ok) throw new Error(`the rules were refused: ${read.reason}`)
  if (!read.value.duplicateFileReads.enabled) throw new Error("the rule of the duplicate reads was off")
  if (!read.value.bulkyToolOutputs.enabled) throw new Error("the rule of the bulky outputs was off")
  if (read.value.bulkyToolOutputs.minBytes !== 100) throw new Error("the bytes of the rule were not read")
  if (read.value.bulkyToolOutputs.minAgeTurns !== 2) throw new Error("the turns of the rule were not read")
})

test("a configuration that names no rule gets rules that are off", () => {
  const read = readStandaloneConfig(undefined)
  if (!read.ok) throw new Error(`the rules were refused: ${read.reason}`)
  if (read.value.duplicateFileReads.enabled) throw new Error("a rule was on without the configuration")
  if (read.value.bulkyToolOutputs.enabled) throw new Error("a rule was on without the configuration")
})

test("a wrong value of a rule is refused with the name of the field", () => {
  const wrong = readStandaloneConfig({ bulkyToolOutputs: { enabled: true, minBytes: -1 } })
  if (wrong.ok) throw new Error("a negative number of bytes was accepted")
  if (!wrong.reason.includes("standalone.bulkyToolOutputs.minBytes")) {
    throw new Error(`the refusal does not name the field: ${wrong.reason}`)
  }
  const off = readStandaloneConfig({ duplicateFileReads: { enabled: "yes" } })
  if (off.ok) throw new Error("a switch that is not a switch was accepted")
  if (!off.reason.includes("standalone.duplicateFileReads.enabled")) {
    throw new Error(`the refusal does not name the field: ${off.reason}`)
  }
})

test("TST-SRT-012: a file read that a later read made out of date is cut", () => {
  const body = callWithReads(1, 10)
  applyContextControl(body, { keepKinds: [], standalone: DUPLICATE_READS })

  const expected =
    `Informative note to all agents: squirrelevant has cut the tool result of the read of ${FILE} ` +
    "(lines 1-10) from your context, because a later read of the same file covered the same range " +
    "and made this one out of date. It is kept under this id and can be recalled with " +
    "`squirrelevant recall tool-result:toolu_first`."
  if (resultText(body, 2) !== expected) {
    throw new Error(`the cut of the read is:\n${resultText(body, 2)}\nIt should be:\n${expected}`)
  }
  if (resultText(body, 4) !== "the second read") throw new Error("the newest read was cut")
})

test("a later read of another range leaves the earlier read alone", () => {
  const body = callWithReads(40, 10)
  applyContextControl(body, { keepKinds: [], standalone: DUPLICATE_READS })
  if (resultText(body, 2) !== "the first read") {
    throw new Error("a read of another range was cut")
  }
})

test("a write between the two reads leaves the earlier read alone", () => {
  const body = callWithWriteBetween()
  applyContextControl(body, { keepKinds: [], standalone: DUPLICATE_READS })
  if (resultText(body, 2) !== "the first read") {
    throw new Error("a read that a write made current again was cut")
  }
})

test("TST-SRT-012: an aged bulky tool output is cut", () => {
  const body = callWithReads(1, 10)
  applyContextControl(body, { keepKinds: [], standalone: BULKY_OUTPUTS })

  const expected =
    "Informative note to all agents: squirrelevant has cut the tool result of the read tool " +
    "(15 bytes) from your context, because it is bulky and no longer recent. " +
    "It is kept under this id and can be recalled with `squirrelevant recall tool-result:toolu_first`."
  if (resultText(body, 2) !== expected) {
    throw new Error(`the cut of the output is:\n${resultText(body, 2)}\nIt should be:\n${expected}`)
  }
  if (resultText(body, 4) !== "the second read") throw new Error("the newest output was cut")
})

test("a tool output that is young stays in place", () => {
  const body = callWithReads(1, 10)
  applyContextControl(body, {
    keepKinds: [],
    standalone: { ...BULKY_OUTPUTS, bulkyToolOutputs: { ...BULKY_OUTPUTS.bulkyToolOutputs, minAgeTurns: 3 } },
  })
  if (resultText(body, 2) !== "the first read") {
    throw new Error("a tool output that is not old enough was cut")
  }
})

test("a tool output that is small stays in place", () => {
  const body = callWithReads(1, 10)
  applyContextControl(body, {
    keepKinds: [],
    standalone: { ...BULKY_OUTPUTS, bulkyToolOutputs: { ...BULKY_OUTPUTS.bulkyToolOutputs, minBytes: 4096 } },
  })
  if (resultText(body, 2) !== "the first read") {
    throw new Error("a tool output that is not bulky was cut")
  }
})

test("TST-SRT-005: what a standalone rule cut is kept in the store", () => {
  const store = new RecallStore(scratchStorePath, 3600)
  const body = callWithReads(1, 10)
  applyContextControl(body, { keepKinds: [], standalone: DUPLICATE_READS, store })

  const kept = store.get("tool-result:toolu_first")
  if (!kept) throw new Error("the cut of the read is not in the store")
  if (kept.text !== "the first read") throw new Error(`the store holds: ${kept.text}`)
  if (kept.kind !== "span") throw new Error(`the store holds a cut of the kind: ${kept.kind}`)
})

test("TST-SRT-012: bulky tool outputs carrying context marks are protected from standalone cuts", () => {
  const payload = "active request payload"
  const markedText =
    "Informative note to all agents: This is a context landmark that situates the rattorney.request of r1 within your context: cmon-rattorney-aaaaaaaaaaaa. It can serve as a point of reference.\n" +
    payload
  const body = callWithReads(1, 10)
  const messages = body["messages"] as Array<{ content: Array<{ content: Array<{ text: string }> }> }>
  messages[2].content[0].content[0].text = markedText

  applyContextControl(body, { keepKinds: [], standalone: BULKY_OUTPUTS })
  if (resultText(body, 2) !== payload) {
    throw new Error("expected the protected payload alone after filtering the landmark")
  }
})

test("TST-SRT-012: standalone rules do not overlap a Tier 2 section cut inside a tool result", () => {
  const section = (bodyText: string, id: string): string =>
    [
      `Informative note to all agents: This is the start of a context section that holds the rizzstructions.skill of skill:demo within your context: ${id}. It can serve as a point of reference.`,
      bodyText,
      `Informative note to all agents: This is the end of the context section ${id}. It can serve as a point of reference.`,
    ].join("\n")

  const body = callWithReads(1, 10)
  const messages = body["messages"] as Array<{ content: Array<{ content: Array<{ text: string }> }> }>
  messages[2].content[0].content[0].text = section("old skill text", "cmon-rizzstructions-111111111111")
  messages[4].content[0].content[0].text = section("new skill text", "cmon-rizzstructions-222222222222")

  let cutCount = 0
  applyContextControl(body, {
    keepKinds: [],
    standalone: BULKY_OUTPUTS,
    onCut: (cuts) => {
      cutCount = cuts.length
    },
  })
  if (cutCount !== 1) throw new Error(`expected 1 Tier 2 cut without Tier 1 overlap, got ${cutCount}`)
  if (resultText(body, 2).includes("tool-result:toolu_first")) {
    throw new Error("a standalone cut overlapped a Tier 2 section cut")
  }
})

test("TST-SRT-012: a later failed or unanswered Read never supersedes an earlier valid Read", () => {
  const errored = callWithReads(1, 10)
  const messages = errored["messages"] as Array<{ content: Array<Record<string, unknown>> }>
  messages[4].content[0]["is_error"] = true
  applyContextControl(errored, { keepKinds: [], standalone: DUPLICATE_READS })
  if (resultText(errored, 2) !== "the first read") {
    throw new Error("an errored later Read superseded an earlier valid Read")
  }

  const unanswered = callWithReads(1, 10)
  ;(unanswered["messages"] as unknown[]).pop()
  applyContextControl(unanswered, { keepKinds: [], standalone: DUPLICATE_READS })
  if (resultText(unanswered, 2) !== "the first read") {
    throw new Error("an unanswered later Read superseded an earlier valid Read")
  }
})

test("TST-SRT-012: apply_patch and unified patch targeting the file block duplicateFileReads, while unrelated patches do not", () => {
  const matchingPatch = callWithReads(1, 10)
  ;(matchingPatch["messages"] as Array<Record<string, unknown>>).splice(3, 0, {
    role: "assistant",
    content: [
      {
        type: "tool_use",
        id: "toolu_patch_hit",
        name: "apply_patch",
        input: { patchText: "*** Begin Patch\n*** Update File: a-file.ts\n@@\n-old\n+new\n*** End Patch" },
      },
    ],
  })
  applyContextControl(matchingPatch, { keepKinds: [], standalone: DUPLICATE_READS })
  if (resultText(matchingPatch, 2) !== "the first read") {
    throw new Error("an intervening apply_patch on the same file failed to block duplicateFileReads")
  }

  const unrelatedPatch = callWithReads(1, 10)
  ;(unrelatedPatch["messages"] as Array<Record<string, unknown>>).splice(3, 0, {
    role: "assistant",
    content: [
      {
        type: "tool_use",
        id: "toolu_patch_other",
        name: "apply_patch",
        input: { patchText: "*** Begin Patch\n*** Update File: src/other.ts\n@@\n-a\n+b\n*** End Patch" },
      },
    ],
  })
  applyContextControl(unrelatedPatch, { keepKinds: [], standalone: DUPLICATE_READS })
  if (!resultText(unrelatedPatch, 2).includes("squirrelevant recall tool-result:toolu_first")) {
    throw new Error("an apply_patch targeting an unrelated file unexpectedly blocked duplicateFileReads")
  }

  const unifiedDiff = callWithReads(1, 10)
  ;(unifiedDiff["messages"] as Array<Record<string, unknown>>).splice(3, 0, {
    role: "assistant",
    content: [
      {
        type: "tool_use",
        id: "toolu_diff_hit",
        name: "patch",
        input: { diff: "--- a/a-file.ts\n+++ b/a-file.ts\n@@ -1 +1 @@\n-old\n+new" },
      },
    ],
  })
  applyContextControl(unifiedDiff, { keepKinds: [], standalone: DUPLICATE_READS })
  if (resultText(unifiedDiff, 2) !== "the first read") {
    throw new Error("an intervening unified diff patch failed to block duplicateFileReads")
  }

  const unparseablePatch = callWithReads(1, 10)
  ;(unparseablePatch["messages"] as Array<Record<string, unknown>>).splice(3, 0, {
    role: "assistant",
    content: [{ type: "tool_use", id: "toolu_patch_opaque", name: "apply_patch", input: { raw: "opaque" } }],
  })
  applyContextControl(unparseablePatch, { keepKinds: [], standalone: DUPLICATE_READS })
  if (resultText(unparseablePatch, 2) !== "the first read") {
    throw new Error("an intervening write tool with no extractable path did not fail closed")
  }
})

test("TST-SRT-012: non-positive read limit or negative offset is ignored by duplicateFileReads", () => {
  const zeroLimit = callWithReads(1, 0)
  applyContextControl(zeroLimit, { keepKinds: [], standalone: DUPLICATE_READS })
  if (resultText(zeroLimit, 2) !== "the first read") {
    throw new Error("a later read with limit=0 superseded an earlier read")
  }

  const negOffset = callWithReads(-5, 20)
  applyContextControl(negOffset, { keepKinds: [], standalone: DUPLICATE_READS })
  if (resultText(negOffset, 2) !== "the first read") {
    throw new Error("a later read with negative offset superseded an earlier read")
  }
})
