import assert from "node:assert/strict"
import test from "node:test"
import { hiddenToolMarks, MARK_PREFIX, parseContextMark, resolveContextMarks } from "../src/marks.js"

/**
 * Proves SRQ-HRN-101 / SRQ-SRT-006: squirrelevant parses compact context sections, ends, and
 * landmarks alongside legacy verbose marks, resolves paired anchors, and hides rattorney marks.
 */

test("parseContextMark and resolveContextMarks parse compact SRQ-HRN-101 markers and legacy markers together", () => {
  const lines = [
    `${MARK_PREFIX} landmark rattorney.request req-1 cmon-rattorney-aaaaaaaaaaaa refs cmon-rattorney-000000000000`,
    `${MARK_PREFIX} section rizzstructions.skill skill:demo cmon-rizzstructions-111111111111 in cmon-rizzstructions-999999999999`,
    "skill body",
    `${MARK_PREFIX} end cmon-rizzstructions-111111111111`,
    `${MARK_PREFIX} section rattorney.task t-42 cmon-rattorney-bbbbbbbbbbbb`,
    "task body",
    `${MARK_PREFIX} end cmon-rattorney-bbbbbbbbbbbb`,
    `${MARK_PREFIX} This is the start of a context section that holds the rizzstructions.skill of skill:legacy within your context: cmon-rizzstructions-222222222222. It can serve as a point of reference.`,
    "legacy body",
    `${MARK_PREFIX} This is the end of the context section cmon-rizzstructions-222222222222. It can serve as a point of reference.`,
    `${MARK_PREFIX} plain note with no valid marker grammar`,
  ]

  const parsed = lines
    .map((line, index) => parseContextMark(line, index))
    .filter((mark): mark is NonNullable<typeof mark> => mark !== undefined)

  assert.equal(parsed.length, 7)
  const resolved = resolveContextMarks(parsed)
  assert.deepEqual(resolved.landmarks, [
    {
      kind: "landmark",
      id: "cmon-rattorney-aaaaaaaaaaaa",
      markKind: "rattorney.request",
      origin: "req-1",
      refs: ["cmon-rattorney-000000000000"],
      line: 0,
    },
  ])
  assert.deepEqual(resolved.sections, [
    {
      id: "cmon-rizzstructions-111111111111",
      markKind: "rizzstructions.skill",
      origin: "skill:demo",
      parent: "cmon-rizzstructions-999999999999",
      startLine: 1,
      endLine: 3,
    },
    {
      id: "cmon-rattorney-bbbbbbbbbbbb",
      markKind: "rattorney.task",
      origin: "t-42",
      startLine: 4,
      endLine: 6,
    },
    {
      id: "cmon-rizzstructions-222222222222",
      markKind: "rizzstructions.skill",
      origin: "skill:legacy",
      startLine: 7,
      endLine: 9,
    },
  ])

  const hidden = hiddenToolMarks(resolved, () => true)
  assert.deepEqual([...hidden].sort((a, b) => a - b), [0, 4, 6])
})
