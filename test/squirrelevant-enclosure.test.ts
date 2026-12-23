import assert from "node:assert/strict"
import { test } from "node:test"
import { cutContext } from "../src/cut.js"

const REQUEST_ID = "cmon-rattorney-222222222222"
const DECISION_ID = "cmon-rattorney-444444444444"
const KEEP_SECTION_ID = "cmon-rattorney-555555555555"

test("TST-SRT-001: keep-set enclosure uses actual line ranges and ignores dangling parent links", () => {
  const start = { kind: "landmark" as const, id: REQUEST_ID, markKind: "rattorney.request", origin: "req-R2", line: 0, refs: [] }
  const end = { kind: "landmark" as const, id: DECISION_ID, markKind: "rattorney.decision", origin: "req-R2", line: 10, refs: [] }

  // Case 1: keep-set section with a dangling parent id and nothing enclosing its lines must stay.
  const danglingKeep = {
    id: KEEP_SECTION_ID,
    markKind: "rattorney.task",
    origin: "task-T1",
    parent: "cmon-nonexistent-999999999999",
    startLine: 2,
    endLine: 4,
  }
  const resDangling = cutContext({
    landmarks: [start, end],
    sections: [danglingKeep],
    keepKinds: ["rattorney.task"],
  })
  assert.equal(resDangling.cutLines.has(2), false, "dangling parent must not drop an unenclosed keep-set section")
  assert.equal(resDangling.cutLines.has(3), false)
  assert.equal(resDangling.cutLines.has(4), false)

  // Case 2: keep-set section geometrically enclosed by a non-keep outer section (even with no parent id) must be cut.
  const outer = {
    id: "cmon-outer-111111111111",
    markKind: "other.wrapper",
    origin: "wrap-1",
    startLine: 1,
    endLine: 6,
  }
  const inner = {
    id: KEEP_SECTION_ID,
    markKind: "rattorney.task",
    origin: "task-T1",
    startLine: 2,
    endLine: 4,
  }
  const resEnclosed = cutContext({
    landmarks: [start, end],
    sections: [outer, inner],
    keepKinds: ["rattorney.task"],
  })
  assert.equal(resEnclosed.cutLines.has(2), true, "keep-set section enclosed by an outer non-keep section must be cut")
  assert.equal(resEnclosed.cutLines.has(3), true)
  assert.equal(resEnclosed.cutLines.has(4), true)
})
