import assert from "node:assert/strict"
import { test } from "node:test"
import { applyContextControl } from "../src/context.js"
import { cutContext, subsumptionMapOf } from "../src/cut.js"
import { RecallStore } from "../src/recall-store.js"
import { bodyWith, firstMessageText, landmark, scratchStorePath, sectionEnd, sectionStart } from "./helpers.js"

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

test("TST-SRT-001: sections straddling either boundary of a cut area are kept whole unless cut by a section rule", () => {
  const start = { kind: "landmark" as const, id: REQUEST_ID, markKind: "rattorney.request", origin: "req-R2", line: 3, refs: [] }
  const end = { kind: "landmark" as const, id: DECISION_ID, markKind: "rattorney.decision", origin: "req-R2", line: 9, refs: [] }

  // Non-keep section crossing the start landmark: kept whole while remaining area lines are cut.
  const crossStart = {
    id: "cmon-other-111111111111",
    markKind: "other.wrapper",
    origin: "wrap-start",
    startLine: 1,
    endLine: 5,
  }
  const resStart = cutContext({ landmarks: [start, end], sections: [crossStart], keepKinds: [] })
  assert.equal(resStart.cutLines.has(4), false, "straddling non-keep section line inside area must stay")
  assert.equal(resStart.cutLines.has(5), false, "straddling non-keep end anchor inside area must stay")
  assert.equal(resStart.cutLines.has(6), true, "non-straddling area line must be cut")
  assert.equal(resStart.cutLines.has(8), true)
  assert.equal(resStart.notes.length, 1, "area note must stand for the remaining cut lines")
  assert.match(resStart.notes[0].text, new RegExp(REQUEST_ID))

  // Non-keep section crossing the end landmark: kept whole while preceding area lines are cut.
  const crossEnd = {
    id: "cmon-other-222222222222",
    markKind: "other.wrapper",
    origin: "wrap-end",
    startLine: 7,
    endLine: 11,
  }
  const resEnd = cutContext({ landmarks: [start, end], sections: [crossEnd], keepKinds: [] })
  assert.equal(resEnd.cutLines.has(4), true, "preceding area line must be cut")
  assert.equal(resEnd.cutLines.has(6), true)
  assert.equal(resEnd.cutLines.has(7), false, "straddling non-keep start anchor inside area must stay")
  assert.equal(resEnd.cutLines.has(8), false, "straddling non-keep body line inside area must stay")
  assert.equal(resEnd.notes.length, 1)

  // Non-keep section enclosing the entire area: nothing in the area is cut and no area note is emitted.
  const enclosesArea = {
    id: "cmon-other-333333333333",
    markKind: "other.wrapper",
    origin: "wrap-all",
    startLine: 1,
    endLine: 12,
  }
  const resAll = cutContext({ landmarks: [start, end], sections: [enclosesArea], keepKinds: [] })
  assert.equal(resAll.cutLines.size, 0, "section enclosing the entire area must prevent partial area cut")
  assert.equal(resAll.notes.length, 0, "empty area cut must emit no note")

  // Keep-set section crossing an area boundary is also kept whole.
  const crossKeep = {
    id: KEEP_SECTION_ID,
    markKind: "rattorney.task",
    origin: "task-T1",
    startLine: 1,
    endLine: 5,
  }
  const resKeep = cutContext({ landmarks: [start, end], sections: [crossKeep], keepKinds: ["rattorney.task"] })
  assert.equal(resKeep.cutLines.has(4), false, "straddling keep-set section must stay whole")
  assert.equal(resKeep.cutLines.has(5), false)
  assert.equal(resKeep.cutLines.has(6), true)

  // Rule-cut section crossing an area boundary is cut whole by its section rule without being double-counted by the area.
  const OLD_TASK = "cmon-rattorney-666666666666"
  const NEW_TASK = "cmon-rattorney-777777777777"
  const straddlingBody = bodyWith(
    [
      sectionStart("rattorney.task", "task-T1", OLD_TASK),
      "old task before area",
      landmark("rattorney.request", "req-R2", REQUEST_ID),
      "old task inside area",
      sectionEnd(OLD_TASK),
      "ordinary area line",
      landmark("rattorney.decision", "req-R2", DECISION_ID),
      sectionStart("rattorney.task", "task-T1", NEW_TASK),
      "fresh task body",
      sectionEnd(NEW_TASK),
    ].join("\n"),
  )
  const straddlingCut = cutContext({
    landmarks: [
      { kind: "landmark", id: REQUEST_ID, markKind: "rattorney.request", origin: "req-R2", line: 3, refs: [] },
      { kind: "landmark", id: DECISION_ID, markKind: "rattorney.decision", origin: "req-R2", line: 7, refs: [] },
    ],
    sections: [
      { id: OLD_TASK, markKind: "rattorney.task", origin: "task-T1", startLine: 1, endLine: 5 },
      { id: NEW_TASK, markKind: "rattorney.task", origin: "task-T1", startLine: 8, endLine: 10 },
    ],
    keepKinds: [],
  })
  const areaUnit = straddlingCut.units.find((unit) => unit.recovered.kind === "area")
  const sectionUnit = straddlingCut.units.find((unit) => unit.recovered.kind === "section")
  assert.ok(areaUnit, "area unit should cover the remaining ordinary area line")
  assert.ok(sectionUnit, "straddling superseded section must emit its own section unit")
  assert.deepEqual(areaUnit.lines, [6], "area unit must not double-cut lines owned by the straddling section")
  assert.deepEqual(sectionUnit.lines, [1, 2, 3, 4, 5], "straddling section unit must cut its entire span")
  assert.equal(subsumptionMapOf(straddlingCut.units).has(sectionUnit.key), false, "straddling section must not be subsumed by area")

  applyContextControl(straddlingBody, { keepKinds: [] })
  const rendered = firstMessageText(straddlingBody)
  assert.match(rendered, new RegExp(`squirrelevant recall ${OLD_TASK}`), "straddling rule-cut section must keep its section recall note")
  assert.match(rendered, new RegExp(`squirrelevant recall ${REQUEST_ID}`), "remaining area line must keep its area recall note")
  assert.equal(rendered.includes("old task before area"), false)
  assert.equal(rendered.includes("old task inside area"), false)
  assert.equal(rendered.includes("ordinary area line"), false)
  assert.equal(rendered.includes("fresh task body"), true)
})

test("TST-SRT-002: rule-cut section removed by an enclosing area cut is subsumed by the area note and recalled with the area", () => {
  const OLD_SKILL = "cmon-rizzstructions-111111111111"
  const NEW_SKILL = "cmon-rizzstructions-222222222222"
  const lines = [
    landmark("rattorney.request", "req-R2", REQUEST_ID),
    "area preamble",
    sectionStart("rizzstructions.skill", "skill:demo", OLD_SKILL),
    "stale skill inside area",
    sectionEnd(OLD_SKILL),
    landmark("rattorney.decision", "req-R2", DECISION_ID),
    sectionStart("rizzstructions.skill", "skill:demo", NEW_SKILL),
    "fresh skill outside area",
    sectionEnd(NEW_SKILL),
  ]

  const cut = cutContext({
    landmarks: [
      { kind: "landmark", id: REQUEST_ID, markKind: "rattorney.request", origin: "req-R2", line: 1, refs: [] },
      { kind: "landmark", id: DECISION_ID, markKind: "rattorney.decision", origin: "req-R2", line: 6, refs: [] },
    ],
    sections: [
      { id: OLD_SKILL, markKind: "rizzstructions.skill", origin: "skill:demo", startLine: 3, endLine: 5 },
      { id: NEW_SKILL, markKind: "rizzstructions.skill", origin: "skill:demo", startLine: 7, endLine: 9 },
    ],
    keepKinds: [],
  })
  assert.equal(cut.notes.length, 1, "only the enclosing area note should stand in cutContext().notes")
  assert.match(cut.notes[0].text, new RegExp(REQUEST_ID))
  assert.equal(cut.notes[0].text.includes(OLD_SKILL), false)
  assert.deepEqual(
    subsumptionMapOf(cut.units).get(`section:${OLD_SKILL}`),
    [`area:${REQUEST_ID},${DECISION_ID}`],
    "inner section removed by enclosing area must be subsumed by that area",
  )

  const body = bodyWith(lines.join("\n"))
  const store = new RecallStore(scratchStorePath, 3600)
  applyContextControl(body, { keepKinds: [], store })
  const rendered = firstMessageText(body)
  assert.match(rendered, new RegExp(`squirrelevant recall ${REQUEST_ID}`), "enclosing area note must appear")
  assert.equal(rendered.includes(`squirrelevant recall ${OLD_SKILL}`), false, "subsumed section note must not duplicate area note")
  assert.equal(rendered.includes("stale skill inside area"), false)
  assert.equal(rendered.includes("fresh skill outside area"), true)

  const recalledByStart = store.get(REQUEST_ID)
  const recalledByEnd = store.get(DECISION_ID)
  assert.ok(recalledByStart && recalledByEnd, "enclosing area must be recalled by both landmark ids")
  assert.equal(recalledByStart.text.includes("stale skill inside area"), true, "area recall must include the subsumed section")
  assert.equal(recalledByEnd.text, recalledByStart.text)
})

test("TST-SRT-002: rule-cut section skipped by an enclosing area (kept or straddling outer section) keeps its section cut and note", () => {
  const OUTER_KEEP = "cmon-rattorney-888888888888"
  const OUTER_STRADDLE = "cmon-other-999999999999"
  const INNER_OLD = "cmon-rizzstructions-333333333333"
  const INNER_NEW = "cmon-rizzstructions-444444444444"

  // Case A: rule-cut section inside a kept outer section, while the area cuts other surrounding lines.
  const caseALines = [
    landmark("rattorney.request", "req-R2", REQUEST_ID),
    "removable area noise",
    sectionStart("rattorney.verdict", "req-R2", OUTER_KEEP),
    sectionStart("rizzstructions.skill", "skill:kept-inner", INNER_OLD),
    "stale skill inside kept verdict",
    sectionEnd(INNER_OLD),
    "verdict body stays",
    sectionEnd(OUTER_KEEP),
    landmark("rattorney.decision", "req-R2", DECISION_ID),
    sectionStart("rizzstructions.skill", "skill:kept-inner", INNER_NEW),
    "fresh skill",
    sectionEnd(INNER_NEW),
  ]
  const cutA = cutContext({
    landmarks: [
      { kind: "landmark", id: REQUEST_ID, markKind: "rattorney.request", origin: "req-R2", line: 1, refs: [] },
      { kind: "landmark", id: DECISION_ID, markKind: "rattorney.decision", origin: "req-R2", line: 9, refs: [] },
    ],
    sections: [
      { id: OUTER_KEEP, markKind: "rattorney.verdict", origin: "req-R2", startLine: 3, endLine: 8 },
      { id: INNER_OLD, markKind: "rizzstructions.skill", origin: "skill:kept-inner", startLine: 4, endLine: 6 },
      { id: INNER_NEW, markKind: "rizzstructions.skill", origin: "skill:kept-inner", startLine: 10, endLine: 12 },
    ],
    keepKinds: ["rattorney.verdict"],
  })
  assert.equal(cutA.cutLines.has(2), true, "area noise outside kept outer section must be cut")
  assert.equal(cutA.cutLines.has(3), false, "kept outer start anchor must stay")
  assert.equal(cutA.cutLines.has(4), true, "superseded inner section inside kept outer must be cut")
  assert.equal(cutA.cutLines.has(5), true)
  assert.equal(cutA.cutLines.has(6), true)
  assert.equal(cutA.cutLines.has(7), false, "kept outer body outside inner section must stay")
  assert.equal(cutA.notes.some((note) => note.text.includes(INNER_OLD)), true, "uncut-by-area superseded section must emit its section note")
  assert.equal(cutA.notes.some((note) => note.text.includes(REQUEST_ID)), true, "area cut must emit its area note")
  assert.equal(subsumptionMapOf(cutA.units).has(`section:${INNER_OLD}`), false, "area that skipped inner section must not subsume it")

  const bodyA = bodyWith(caseALines.join("\n"))
  const storeA = new RecallStore(scratchStorePath, 3600)
  applyContextControl(bodyA, { keepKinds: ["rattorney.verdict"], store: storeA })
  const renderedA = firstMessageText(bodyA)
  assert.match(renderedA, new RegExp(`squirrelevant recall ${REQUEST_ID}`))
  assert.match(renderedA, new RegExp(`squirrelevant recall ${INNER_OLD}`), "applyContextControl must emit section note when kept outer prevented area cut")
  assert.equal(renderedA.includes("removable area noise"), false)
  assert.equal(renderedA.includes("stale skill inside kept verdict"), false)
  assert.equal(renderedA.includes("verdict body stays"), true)
  assert.ok(storeA.get(INNER_OLD), "skipped-by-area rule-cut section must be stored under its anchor id")

  // Case B: rule-cut section inside a kept outer section that fills the entire area (so area cuts 0 lines).
  const cutB = cutContext({
    landmarks: [
      { kind: "landmark", id: REQUEST_ID, markKind: "rattorney.request", origin: "req-R2", line: 1, refs: [] },
      { kind: "landmark", id: DECISION_ID, markKind: "rattorney.decision", origin: "req-R2", line: 7, refs: [] },
    ],
    sections: [
      { id: OUTER_KEEP, markKind: "rattorney.verdict", origin: "req-R2", startLine: 2, endLine: 6 },
      { id: INNER_OLD, markKind: "rizzstructions.skill", origin: "skill:kept-full", startLine: 3, endLine: 5 },
      { id: INNER_NEW, markKind: "rizzstructions.skill", origin: "skill:kept-full", startLine: 8, endLine: 10 },
    ],
    keepKinds: ["rattorney.verdict"],
  })
  assert.equal(cutB.cutLines.has(3), true, "superseded inner section must be cut even when area has 0 cut lines")
  assert.equal(cutB.cutLines.has(4), true)
  assert.equal(cutB.cutLines.has(5), true)
  assert.equal(cutB.notes.length, 1, "only the section note should be emitted when area cuts nothing")
  assert.match(cutB.notes[0].text, new RegExp(INNER_OLD))

  // Case C: rule-cut section inside a straddling non-keep outer section while the area cuts other lines.
  const cutC = cutContext({
    landmarks: [
      { kind: "landmark", id: REQUEST_ID, markKind: "rattorney.request", origin: "req-R2", line: 2, refs: [] },
      { kind: "landmark", id: DECISION_ID, markKind: "rattorney.decision", origin: "req-R2", line: 9, refs: [] },
    ],
    sections: [
      { id: OUTER_STRADDLE, markKind: "other.wrapper", origin: "wrap-outer", startLine: 1, endLine: 7 },
      { id: INNER_OLD, markKind: "rizzstructions.skill", origin: "skill:straddle-inner", startLine: 3, endLine: 5 },
      { id: INNER_NEW, markKind: "rizzstructions.skill", origin: "skill:straddle-inner", startLine: 10, endLine: 12 },
    ],
    keepKinds: [],
  })
  assert.equal(cutC.cutLines.has(8), true, "area line outside straddling outer section must be cut")
  assert.equal(cutC.cutLines.has(3), true, "superseded inner section inside straddling outer must still be cut")
  assert.equal(cutC.cutLines.has(5), true)
  assert.equal(cutC.cutLines.has(6), false, "surrounding straddling outer lines must stay")
  assert.equal(cutC.notes.some((note) => note.text.includes(INNER_OLD)), true, "superseded section inside straddling outer must keep its section note")
  assert.equal(subsumptionMapOf(cutC.units).has(`section:${INNER_OLD}`), false, "area that skipped inner section via straddling must not subsume it")
})
