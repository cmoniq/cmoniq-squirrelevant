import { statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { applyContextControl } from "../src/context.js"
import { RecallStore } from "../src/recall-store.js"
import { SquirrelevantServer } from "../src/server.js"
import {
  bodyWith,
  buildConfig,
  callGateway,
  firstMessageText,
  landmark,
  runCli,
  scratch,
  scratchStorePath,
  sectionEnd,
  sectionStart,
  startFakeNextHop,
  writeConfigFile,
} from "./helpers.js"

/**
 * The recall of what the control cut — the tests of the row SRQ-SRT-005.
 *
 * The tests carry recorded contexts: no model call is made and no key of a machine is used.
 * The store of the tests is a directory of the scratch place, and it holds nothing of the
 * store of the rattorney.
 */

/** The id of the landmark of the request of the area that is cut. */
const AREA_REQUEST_ID = "cmon-rattorney-111111111111"
/** The id of the landmark of the decision of the area that is cut. */
const AREA_DECISION_ID = "cmon-rattorney-222222222222"
/** The id of the section of the task that stays in place when the area is cut. */
const KEPT_SECTION_ID = "cmon-rattorney-333333333333"
/** The id of the section of the task that is cut. */
const CUT_SECTION_ID = "cmon-rattorney-444444444444"
/** The id of the section of the task that comes later and replaces the cut one. */
const LATER_SECTION_ID = "cmon-rattorney-555555555555"

test("TST-SRT-005: a cut area is given back by both of its ids, with the sections that stayed", () => {
  const lines = [
    landmark("rattorney.request", "req-R2", AREA_REQUEST_ID),
    "the request",
    sectionStart("rattorney.task", "task-T1", KEPT_SECTION_ID),
    "the body of the task",
    sectionEnd(KEPT_SECTION_ID),
    landmark("rattorney.decision", "req-R2", AREA_DECISION_ID),
    "the decision",
  ]
  const body = bodyWith(lines.join("\n"))
  const store = new RecallStore(scratchStorePath, 3600)
  applyContextControl(body, { keepKinds: ["rattorney.task"], store })

  const seen = firstMessageText(body)
  if (!seen.includes("the body of the task")) {
    throw new Error(`the section that stays in place is gone: ${seen}`)
  }
  if (seen.includes("the request")) throw new Error(`the cut area is still there: ${seen}`)

  const expected = lines.slice(1, 5).join("\n")
  for (const id of [AREA_REQUEST_ID, AREA_DECISION_ID]) {
    const found = store.get(id)
    if (!found) throw new Error(`nothing is kept under the id ${id}`)
    if (found.kind !== "area") throw new Error(`what is kept under ${id} is not an area: ${found.kind}`)
    if (found.text !== expected) {
      throw new Error(`what is kept under ${id} is:\n${found.text}\nIt should be:\n${expected}`)
    }
  }
})

test("TST-SRT-005: a cut section is given back by its id, whole", () => {
  const lines = [
    sectionStart("rattorney.task", "task-T1", CUT_SECTION_ID),
    "the body of the task",
    sectionEnd(CUT_SECTION_ID),
    sectionStart("rattorney.task", "task-T1", LATER_SECTION_ID),
    "the body of the task, again",
    sectionEnd(LATER_SECTION_ID),
  ]
  const body = bodyWith(lines.join("\n"))
  const store = new RecallStore(scratchStorePath, 3600)
  applyContextControl(body, { keepKinds: [], store })

  const expected = lines.slice(0, 3).join("\n")
  const found = store.get(CUT_SECTION_ID)
  if (!found) throw new Error(`nothing is kept under the id ${CUT_SECTION_ID}`)
  if (found.kind !== "section") throw new Error(`what is kept is not a section: ${found.kind}`)
  if (found.text !== expected) {
    throw new Error(`what is kept is:\n${found.text}\nIt should be:\n${expected}`)
  }
  if (store.get(LATER_SECTION_ID)) throw new Error("the section that stays in place was kept as well")
})

test("TST-SRT-005, WF-SRT-01: what was cut is gone when the configured time has passed", () => {
  let clock = 1_700_000_000_000
  const store = new RecallStore(join(scratch, "retention"), 60, () => clock)
  store.put({ ids: ["cmon-old"], kind: "area", text: "the text of the cut" })
  if (!store.get("cmon-old")) throw new Error("what was cut is not there")
  clock += 61_000
  if (store.get("cmon-old")) throw new Error("what was cut is still there after the configured time")
})

test("TST-SRT-005: writing new cuts prunes expired entries and caps total recall files on disk", () => {
  let clock = 1_700_000_000_000
  const dir = join(scratch, "retention-prune")
  const store = new RecallStore(dir, 60, () => clock, { pruneIntervalMs: 1000, maxFiles: 3 })

  store.put({ ids: ["cmon-expired-1"], kind: "section", text: "old 1" })
  store.put({ ids: ["cmon-expired-2"], kind: "section", text: "old 2" })

  // Advance past retention window and prune interval: next put() must evict expired files without get().
  clock += 65_000
  store.put({ ids: ["cmon-fresh-1"], kind: "section", text: "fresh 1" })
  const afterExpiry = store.ids().sort()
  if (afterExpiry.join(",") !== "cmon-fresh-1") {
    throw new Error(`expired files were not pruned on put(): ${afterExpiry.join(",")}`)
  }

  // The time of the file is the time of the cut: the sweep and the read agree on what is old.
  const written = statSync(join(dir, "cmon-fresh-1.json")).mtimeMs
  if (Math.abs(written - clock) > 1000) {
    throw new Error(`the file of the cut carries another time: ${written} instead of ${clock}`)
  }

  // Exceed maxFiles within retention window: oldest entries are evicted so the directory stays bounded.
  clock += 2_000
  store.put({ ids: ["cmon-fresh-2"], kind: "section", text: "fresh 2" })
  clock += 2_000
  store.put({ ids: ["cmon-fresh-3"], kind: "section", text: "fresh 3" })
  clock += 2_000
  store.put({ ids: ["cmon-fresh-4"], kind: "section", text: "fresh 4" })
  const afterCap = store.ids().sort()
  if (afterCap.join(",") !== "cmon-fresh-2,cmon-fresh-3,cmon-fresh-4") {
    throw new Error(`recall store did not keep the three newest entries: ${afterCap.join(",")}`)
  }
})

test("TST-SRT-005: the store sweeps on its own interval, not on every write", () => {
  let clock = 1_700_000_000_000
  const dir = join(scratch, "retention-interval")
  const store = new RecallStore(dir, 60, () => clock, { pruneIntervalMs: 120_000, maxFiles: 0 })

  store.put({ ids: ["cmon-waiting-1"], kind: "section", text: "old 1" })
  clock += 61_000
  store.put({ ids: ["cmon-waiting-2"], kind: "section", text: "new 1" })
  // The write that followed the first one did not sweep: the interval had not passed yet.
  if (!store.ids().includes("cmon-waiting-1")) {
    throw new Error("the store swept before its interval had passed")
  }

  clock += 61_000
  store.put({ ids: ["cmon-waiting-3"], kind: "section", text: "new 2" })
  // The interval has passed: the sweep takes out what is old.
  if (store.ids().includes("cmon-waiting-1")) {
    throw new Error("the store did not sweep after its interval had passed")
  }
})

test("TST-SRT-005: a store that is not there yet is quiet, a store that cannot be read is an error", () => {
  const missing = new RecallStore(join(scratch, "store-that-is-not-there"), 60)
  if (missing.pruneExpired() !== 0) {
    throw new Error("the sweep of a store that is not there took something")
  }

  const file = join(scratch, "store-that-is-a-file")
  writeFileSync(file, "not a folder")
  const store = new RecallStore(file, 60)
  let failed = false
  try {
    store.pruneExpired()
  } catch {
    failed = true
  }
  if (!failed) throw new Error("the sweep of a store that cannot be read was quiet")
})

test("TST-SRT-005, WF-SRT-01: the command line gives back what was cut under the id of the note", async () => {
  const store = new RecallStore(scratchStorePath, 3600)
  store.put({ ids: ["cmon-cli-id"], kind: "area", text: "the text of the cut" })
  const configPath = writeConfigFile("recall-cli.json", buildConfig({ storePath: scratchStorePath }))

  const found = await runCli(["recall", "cmon-cli-id", "--config", configPath])
  if (found.code !== 0) {
    throw new Error(`the recall answered with the code ${found.code}: ${found.stderr}`)
  }
  if (!found.stdout.includes("the text of the cut")) {
    throw new Error(`the recall printed no text: ${found.stdout}`)
  }

  const unknown = await runCli(["recall", "cmon-nothing", "--config", configPath])
  if (unknown.code !== 1) {
    throw new Error(`the recall of an unknown id answered with the code ${unknown.code}: ${unknown.stderr}`)
  }
  if (!unknown.stderr.includes("cmon-nothing")) {
    throw new Error(`the refusal did not name the id: ${unknown.stderr}`)
  }
})

test("TST-SRT-005: the recall of the command line has its own usage and refuses unknown words", async () => {
  for (const option of ["--help", "-h"]) {
    const answer = await runCli(["recall", option])
    if (answer.code !== 0) {
      throw new Error(`the recall ${option} answered with the code ${answer.code}: ${answer.stderr}`)
    }
    if (!answer.stdout.includes("squirrelevant recall")) {
      throw new Error(`the recall ${option} printed no usage of its level: ${answer.stdout}`)
    }
  }

  const withoutId = await runCli(["recall"])
  if (withoutId.code !== 2) {
    throw new Error(`the recall without an id answered with the code ${withoutId.code}: ${withoutId.stderr}`)
  }

  const extra = await runCli(["recall", "cmon-one", "cmon-two"])
  if (extra.code !== 2) {
    throw new Error(`the recall with two ids answered with the code ${extra.code}: ${extra.stderr}`)
  }
  if (!extra.stderr.includes("unknown word: cmon-two")) {
    throw new Error(`the refusal did not name the word: ${extra.stderr}`)
  }

  const flag = await runCli(["recall", "--bogus"])
  if (flag.code !== 2) {
    throw new Error(`the recall with an unknown flag answered with the code ${flag.code}: ${flag.stderr}`)
  }
  if (!flag.stderr.includes("unknown flag: --bogus")) {
    throw new Error(`the refusal did not name the flag: ${flag.stderr}`)
  }
})

test("TST-SRT-005: the gateway gives back what it cut under the id of the note", async () => {
  const hop = await startFakeNextHop(() => ({ body: "{}" }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        switch: true,
        storePath: scratchStorePath,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
  })
  const port = await gateway.listen(0)

  const text = [
    landmark("rattorney.request", "req-R2", AREA_REQUEST_ID),
    "the request",
    landmark("rattorney.decision", "req-R2", AREA_DECISION_ID),
    "the decision",
  ].join("\n")
  await callGateway(
    port,
    "/v1/chat/completions",
    JSON.stringify({ model: "m", messages: [{ role: "user", content: text }] }),
  )

  const found = await fetch(`http://127.0.0.1:${port}/recall/${AREA_REQUEST_ID}`)
  if (found.status !== 200) {
    throw new Error(`the recall of the gateway answered with the status ${found.status}`)
  }
  const answer = (await found.json()) as { id: string; kind: string; text: string }
  if (answer.id !== AREA_REQUEST_ID) throw new Error(`the answer names another id: ${answer.id}`)
  if (answer.kind !== "area") throw new Error(`the answer names another kind: ${answer.kind}`)
  if (!answer.text.includes("the request")) {
    throw new Error(`the answer carries no text of the cut: ${answer.text}`)
  }

  const unknown = await fetch(`http://127.0.0.1:${port}/recall/cmon-nothing`)
  if (unknown.status !== 404) {
    throw new Error(`the recall of an unknown id answered with the status ${unknown.status}`)
  }

  const posted = await fetch(`http://127.0.0.1:${port}/recall/${AREA_REQUEST_ID}`, { method: "POST" })
  if (posted.status !== 405) {
    throw new Error(`the recall with another method answered with the status ${posted.status}`)
  }

  await gateway.close()
  await hop.close()
})

test("TST-SRT-005: re-applying an already-stored cut skips redundant disk writes and keeps its original storedAt", () => {
  let clock = 1_700_000_000_000
  const dir = join(scratch, "recall-no-rewrite")
  const store = new RecallStore(dir, 3600, () => clock)
  const text = [
    sectionStart("rattorney.task", "task-T1", CUT_SECTION_ID),
    "original task body",
    sectionEnd(CUT_SECTION_ID),
    sectionStart("rattorney.task", "task-T1", LATER_SECTION_ID),
    "updated task body",
    sectionEnd(LATER_SECTION_ID),
  ].join("\n")

  applyContextControl(bodyWith(text), { keepKinds: [], store })
  const firstEntry = store.get(CUT_SECTION_ID)
  if (!firstEntry) throw new Error("first cut was not stored")
  const firstMtime = statSync(join(dir, `${CUT_SECTION_ID}.json`)).mtimeMs

  clock += 120_000
  applyContextControl(bodyWith(text), { keepKinds: [], store })
  const secondEntry = store.get(CUT_SECTION_ID)
  if (!secondEntry) throw new Error("stored cut disappeared on second call")
  const secondMtime = statSync(join(dir, `${CUT_SECTION_ID}.json`)).mtimeMs

  if (secondEntry.storedAt !== firstEntry.storedAt) {
    throw new Error(`storedAt changed on re-applied cut: ${firstEntry.storedAt} -> ${secondEntry.storedAt}`)
  }
  if (secondMtime !== firstMtime) {
    throw new Error(`mtime changed on re-applied cut: ${firstMtime} -> ${secondMtime}`)
  }
})
