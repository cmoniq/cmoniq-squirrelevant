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

  // Case 3: an outer keep-set section keeps an inner non-keep section that it encloses.
  const outerKeep = {
    id: "cmon-outer-keep-111111111111",
    markKind: "rattorney.task",
    origin: "task-T1",
    startLine: 1,
    endLine: 6,
  }
  const innerNonKeep = {
    id: "cmon-inner-note-111111111111",
    markKind: "other.wrapper",
    origin: "wrap-2",
    startLine: 2,
    endLine: 4,
  }
  const resOuterKeep = cutContext({
    landmarks: [start, end],
    sections: [outerKeep, innerNonKeep],
    keepKinds: ["rattorney.task"],
  })
  assert.equal(resOuterKeep.cutLines.has(1), false, "outer keep-set section must stay")
  assert.equal(resOuterKeep.cutLines.has(2), false, "section enclosed by a kept outer section must stay with it")
  assert.equal(resOuterKeep.cutLines.has(4), false)
  assert.equal(resOuterKeep.cutLines.has(6), false)

  // Case 4: an outer keep-set section cut by a section rule cuts an enclosed non-superseded keep-set section too.
  const outerSuperseded = {
    id: "cmon-outer-old-111111111111",
    markKind: "rattorney.task",
    origin: "task-T1",
    startLine: 1,
    endLine: 6,
  }
  const innerFreshKeep = {
    id: "cmon-inner-keep-111111111111",
    markKind: "rattorney.task",
    origin: "task-T2",
    startLine: 2,
    endLine: 4,
  }
  const outerReplacement = {
    id: "cmon-outer-new-111111111111",
    markKind: "rattorney.task",
    origin: "task-T1",
    startLine: 12,
    endLine: 14,
  }
  const resSupersededOuter = cutContext({
    landmarks: [start, end],
    sections: [outerSuperseded, innerFreshKeep, outerReplacement],
    keepKinds: ["rattorney.task"],
  })
  assert.equal(resSupersededOuter.cutLines.has(1), true, "superseded outer keep-set section must be cut")
  assert.equal(resSupersededOuter.cutLines.has(2), true, "section enclosed by a superseded outer section must be cut too")
  assert.equal(resSupersededOuter.cutLines.has(4), true)
  assert.equal(resSupersededOuter.cutLines.has(12), false, "later replacement outside the cut area must stay")
})
