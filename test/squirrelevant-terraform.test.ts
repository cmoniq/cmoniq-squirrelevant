import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { CacheKnobs } from "../src/cache-config.js"
import { applyContextControl } from "../src/context.js"
import { CacheEpochs } from "../src/epoch.js"
import { RecallStore } from "../src/recall-store.js"
import { RIZZSTRUCTIONS_TERRAFORM_KIND } from "../src/rules.js"
import { SquirrelevantServer } from "../src/server.js"
import {
  CALLER_KEY,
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
 * Proves TST-SRT-016 and TST-SRT-003 (terraform handling):
 * - A terraform is left out of the forwarded context of every model call (without a recall note
 *   or recall-store entry) while remaining in the session transcript for subsequent calls.
 * - A `rizzstructions.terraform` naming an origin marks every earlier `rizzstructions.*` section
 *   of that origin as no longer relevant (cut under `immediate`; held and then flushed under
 *   `cache-aware`), while leaving later sections of the same origin and sections of other origins
 *   untouched.
 */

const RIZZ_KINDS = [
  "rizzstructions.skill",
  "rizzstructions.reminder",
  "rizzstructions.handbook",
  "rizzstructions.manual",
  "rizzstructions.domain",
  "rizzstructions.instruction",
] as const

const IMMEDIATE_KNOBS: CacheKnobs = {
  cachePolicy: "immediate",
  cacheTtlSeconds: 300,
  cacheWriteMultiplier: 1.25,
  cacheReadMultiplier: 0.1,
  expectedHorizonCalls: 10,
  minFlushBytes: 4096,
  maxDeferredBytes: 262144,
  maxHoldCalls: 8,
  compactionDropRatio: 0.3,
}

const AWARE_KNOBS: CacheKnobs = {
  ...IMMEDIATE_KNOBS,
  cachePolicy: "cache-aware",
  maxHoldCalls: 2,
}

function terraformBlock(origin: string, id: string, kind = RIZZSTRUCTIONS_TERRAFORM_KIND): string {
  return [
    sectionStart(kind, origin, id),
    `[terraform] "${origin}" does not belong to this session any more.`,
    sectionEnd(id),
  ].join("\n")
}

test("TST-SRT-016: immediate policy leaves terraform out, cuts earlier matching rizzstructions section, and keeps later and other-origin sections", (t) => {
  const storeDir = mkdtempSync(join(tmpdir(), "squirrelevant-tf-imm-"))
  t.after(() => rmSync(storeDir, { recursive: true, force: true }))
  const store = new RecallStore(storeDir, 3600)

  const beforeId = "cmon-rizzstructions-111111111111"
  const otherId = "cmon-rizzstructions-222222222222"
  const taskId = "cmon-rattorney-333333333333"
  const tfId = "cmon-rizzstructions-444444444444"
  const afterId = "cmon-rizzstructions-555555555555"

  const transcript = [
    sectionStart("rizzstructions.skill", "skill:web", beforeId),
    "old web craft instructions",
    sectionEnd(beforeId),
    sectionStart("rizzstructions.skill", "skill:other", otherId),
    "other skill stays",
    sectionEnd(otherId),
    sectionStart("rattorney.task", "skill:web", taskId),
    "non-rizzstructions task stays even with same origin",
    sectionEnd(taskId),
    terraformBlock("skill:web", tfId),
    sectionStart("rizzstructions.skill", "skill:web", afterId),
    "re-activated web craft after terraform stays",
    sectionEnd(afterId),
  ].join("\n")

  // First call: terraform stripped, earlier matching section cut, later & other-origin kept.
  const firstBody = bodyWith(transcript)
  applyContextControl(firstBody, {
    keepKinds: ["rizzstructions.skill"],
    store,
    epoch: new CacheEpochs(),
    knobs: IMMEDIATE_KNOBS,
    sessionKey: "ses_tf_imm",
    bytesIn: Buffer.byteLength(transcript, "utf8"),
  })
  const seen1 = firstMessageText(firstBody)
  assert.doesNotMatch(seen1, /old web craft instructions/)
  assert.doesNotMatch(seen1, /\[terraform\]/)
  assert.doesNotMatch(seen1, new RegExp(tfId))
  assert.match(seen1, new RegExp(`squirrelevant has cut the context section ${beforeId}`))
  assert.match(seen1, /other skill stays/)
  assert.match(seen1, /non-rizzstructions task stays even with same origin/)
  assert.match(seen1, /re-activated web craft after terraform stays/)

  // Cut section is recallable; terraform itself is never archived as a cut.
  assert.ok(store.get(beforeId)?.text.includes("old web craft instructions"))
  assert.equal(store.get(tfId), undefined)

  // Original transcript still holds the terraform, so a second call produces the identical result.
  assert.match(transcript, /\[terraform\]/)
  const secondBody = bodyWith(transcript)
  applyContextControl(secondBody, {
    keepKinds: ["rizzstructions.skill"],
    store,
    epoch: new CacheEpochs(),
    knobs: IMMEDIATE_KNOBS,
    sessionKey: "ses_tf_imm",
    bytesIn: Buffer.byteLength(transcript, "utf8"),
  })
  assert.equal(firstMessageText(secondBody), seen1)
})

for (const kind of RIZZ_KINDS) {
  test(`TST-SRT-016: rizzstructions.terraform cuts earlier ${kind} of matching origin`, () => {
    const secId = "cmon-rizzstructions-aaaaaaaaaaaa"
    const tfId = "cmon-rizzstructions-bbbbbbbbbbbb"
    const origin = `origin:${kind}`
    const body = bodyWith(
      [
        sectionStart(kind, origin, secId),
        `body for ${kind}`,
        sectionEnd(secId),
        terraformBlock(origin, tfId),
      ].join("\n"),
    )
    applyContextControl(body, { keepKinds: [] })
    const seen = firstMessageText(body)
    assert.doesNotMatch(seen, new RegExp(`body for ${kind}`))
    assert.doesNotMatch(seen, /\[terraform\]/)
    assert.match(seen, new RegExp(`squirrelevant has cut the context section ${secId}`))
  })
}

test("TST-SRT-016: cache-aware policy omits terraform immediately, holds earlier section while warm, then flushes when threshold is met", (t) => {
  const storeDir = mkdtempSync(join(tmpdir(), "squirrelevant-tf-aware-"))
  t.after(() => rmSync(storeDir, { recursive: true, force: true }))
  const store = new RecallStore(storeDir, 3600)
  const epochs = new CacheEpochs()

  const beforeId = "cmon-rizzstructions-121212121212"
  const otherId = "cmon-rizzstructions-343434343434"
  const tfId = "cmon-rizzstructions-565656565656"
  const afterId = "cmon-rizzstructions-787878787878"

  const transcript = [
    sectionStart("rizzstructions.domain", "rule:domain:web", beforeId),
    "earlier domain instructions",
    sectionEnd(beforeId),
    sectionStart("rizzstructions.domain", "rule:domain:other", otherId),
    "other domain stays",
    sectionEnd(otherId),
    terraformBlock("rule:domain:web", tfId),
    sectionStart("rizzstructions.domain", "rule:domain:web", afterId),
    "later domain stays",
    sectionEnd(afterId),
    "padding ".repeat(600),
  ].join("\n")

  const runCall = () => {
    const body = bodyWith(transcript)
    let heldCount = -1
    let flushed = false
    applyContextControl(body, {
      keepKinds: [],
      store,
      epoch: epochs,
      knobs: AWARE_KNOBS,
      sessionKey: "ses_tf_aware",
      bytesIn: Buffer.byteLength(transcript, "utf8"),
      onDecision: (decision) => {
        heldCount = decision.held.length
        flushed = decision.flushed
      },
    })
    return { text: firstMessageText(body), heldCount, flushed }
  }

  // Call 1 (maxHoldCalls=2, holdCalls starts at 0): terraform stripped right away; cut held.
  const call1 = runCall()
  assert.equal(call1.flushed, false)
  assert.equal(call1.heldCount, 1)
  assert.doesNotMatch(call1.text, /\[terraform\]/)
  assert.match(call1.text, /earlier domain instructions/)
  assert.match(call1.text, /other domain stays/)
  assert.match(call1.text, /later domain stays/)

  // Call 2 (holdCalls=1 < 2): still held while warm; terraform still stripped.
  const call2 = runCall()
  assert.equal(call2.flushed, false)
  assert.equal(call2.heldCount, 1)
  assert.doesNotMatch(call2.text, /\[terraform\]/)
  assert.match(call2.text, /earlier domain instructions/)

  // Call 3 (holdCalls=2 >= maxHoldCalls): flushes held cut; terraform stays stripped; later & other stay.
  const call3 = runCall()
  assert.equal(call3.flushed, true)
  assert.equal(call3.heldCount, 0)
  assert.doesNotMatch(call3.text, /\[terraform\]/)
  assert.doesNotMatch(call3.text, /earlier domain instructions/)
  assert.match(call3.text, new RegExp(`squirrelevant has cut the context section ${beforeId}`))
  assert.match(call3.text, /other domain stays/)
  assert.match(call3.text, /later domain stays/)
  assert.ok(store.get(beforeId)?.text.includes("earlier domain instructions"))

  // Call 4: committed cut stays applied and terraform stays stripped.
  const call4 = runCall()
  assert.equal(call4.flushed, false)
  assert.equal(call4.text, call3.text)
})

test("TST-SRT-016 & TST-SRT-003: non-rizzstructions terraform is omitted without cutting rizzstructions sections, and unpaired terraform anchors stay plain text", () => {
  const secId = "cmon-rizzstructions-909090909090"
  const otherTfId = "cmon-other-101010101010"
  const landmarkTfId = "cmon-other-202020202020"
  const unpairedId = "cmon-rizzstructions-303030303030"

  const body = bodyWith(
    [
      sectionStart("rizzstructions.skill", "skill:keep", secId),
      "skill stays when non-rizzstructions terraform arrives",
      sectionEnd(secId),
      terraformBlock("skill:keep", otherTfId, "other.terraform"),
      landmark("other.terraform", "skill:keep", landmarkTfId),
      sectionStart(RIZZSTRUCTIONS_TERRAFORM_KIND, "skill:keep", unpairedId),
      "unpaired terraform line stays plain text per SRQ-SRT-006",
    ].join("\n"),
  )

  applyContextControl(body, { keepKinds: [] })
  const seen = firstMessageText(body)
  assert.match(seen, /skill stays when non-rizzstructions terraform arrives/)
  assert.doesNotMatch(seen, new RegExp(otherTfId))
  assert.doesNotMatch(seen, new RegExp(landmarkTfId))
  assert.match(seen, new RegExp(unpairedId))
  assert.match(seen, /unpaired terraform line stays plain text per SRQ-SRT-006/)
})

test("TST-SRT-016: HTTP gateway forwards calls with terraform stripped across immediate and cache-aware routes", async (t) => {
  const nextHop = await startFakeNextHop(() => ({ body: JSON.stringify({ ok: true }) }))
  const cfg = buildConfig({
    switch: true,
    nextHops: {
      "/v1/chat/completions": `http://127.0.0.1:${nextHop.port}`,
      "/v1/messages": `http://127.0.0.1:${nextHop.port}`,
    },
    cache: {
      ...IMMEDIATE_KNOBS,
      routes: {
        "/v1/messages": { ...AWARE_KNOBS, maxHoldCalls: 1 },
      },
    },
  })
  const server = new SquirrelevantServer({ config: () => cfg })
  const port = await server.listen(0)
  t.after(async () => {
    await server.close()
  })

  const secId = "cmon-rizzstructions-abababababab"
  const tfId = "cmon-rizzstructions-cdcdcdcdcdcd"
  const transcript = [
    sectionStart("rizzstructions.reminder", "reminder:test", secId),
    "stale reminder text",
    sectionEnd(secId),
    terraformBlock("reminder:test", tfId),
    "trailing context ".repeat(400),
  ].join("\n")

  // Immediate route (/v1/chat/completions): strips terraform and cuts earlier section on first call.
  const payload = JSON.stringify({ model: "m", messages: [{ role: "user", content: transcript }] })
  const immRes = await callGateway(port, "/v1/chat/completions", payload, {
    authorization: `Bearer ${CALLER_KEY}`,
    "x-opencode-session-id": "ses_gw_imm",
  })
  assert.equal(immRes.status, 200)
  const immSeen = firstMessageText(JSON.parse(nextHop.calls[0]!.body.toString("utf8")) as Record<string, unknown>)
  assert.doesNotMatch(immSeen, /\[terraform\]/)
  assert.doesNotMatch(immSeen, /stale reminder text/)
  assert.match(immSeen, new RegExp(secId))

  // Cache-aware route (/v1/messages, maxHoldCalls=1): call 1 omits terraform & holds cut; call 2 flushes cut.
  const headers = { "x-api-key": CALLER_KEY, "x-opencode-session-id": "ses_gw_aware" }
  await callGateway(port, "/v1/messages", payload, headers)
  const aware1 = firstMessageText(JSON.parse(nextHop.calls[1]!.body.toString("utf8")) as Record<string, unknown>)
  assert.doesNotMatch(aware1, /\[terraform\]/)
  assert.match(aware1, /stale reminder text/)

  await callGateway(port, "/v1/messages", payload, headers)
  const aware2 = firstMessageText(JSON.parse(nextHop.calls[2]!.body.toString("utf8")) as Record<string, unknown>)
  assert.doesNotMatch(aware2, /\[terraform\]/)
  assert.doesNotMatch(aware2, /stale reminder text/)
  assert.match(aware2, new RegExp(secId))
})
