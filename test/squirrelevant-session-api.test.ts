/**
 * Loopback session inspection, recall TTL filtering, and reset endpoints — tests for SRQ-SRT-019.
 */

import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { DEFAULT_CACHE_KNOBS } from "../src/cache-config.js"
import { DEFAULT_COMPACTION_CONFIG, readCompactionConfig } from "../src/compaction-config.js"
import { parseConfig } from "../src/config.js"
import { RecallStore } from "../src/recall-store.js"
import { SquirrelevantServer } from "../src/server.js"
import { CLAUDE_SESSION_HEADER, SESSION_HEADER } from "../src/session-key.js"
import { selectActiveRecalls, type SessionStatusPayload } from "../src/session-api.js"
import { buildConfig, callGateway, landmark, startFakeNextHop } from "./helpers.js"

function completedAreaContext(tag: string): string {
  return [
    landmark("rattorney.message", `msg-${tag}`, `cmon-msg-${tag}`),
    `body of ${tag} ${"x".repeat(600)}`,
    landmark("rattorney.request", `req-${tag}`, `cmon-req-${tag}`),
    `request ${tag}`,
    landmark("rattorney.validation", `req-${tag}`, `cmon-val-${tag}`),
    `validation ${tag}`,
    landmark("rattorney.decision", `req-${tag}`, `cmon-dec-${tag}`),
    `decision ${tag}`,
  ].join("\n")
}

test("TST-SRT-019: readCompactionConfig applies defaults and refuses invalid values loudly", () => {
  assert.deepEqual(readCompactionConfig(undefined), { ok: true, value: DEFAULT_COMPACTION_CONFIG })
  assert.deepEqual(readCompactionConfig({ maxPreservedRecallIds: 0 }), {
    ok: true,
    value: { maxPreservedRecallIds: 0 },
  })
  assert.deepEqual(readCompactionConfig({ maxPreservedRecallIds: 7 }), {
    ok: true,
    value: { maxPreservedRecallIds: 7 },
  })

  const badObj = readCompactionConfig("nope")
  assert.equal(badObj.ok, false)
  assert.match(badObj.reason, /compaction/)

  const badNeg = readCompactionConfig({ maxPreservedRecallIds: -1 })
  assert.equal(badNeg.ok, false)
  assert.match(badNeg.reason, /compaction\.maxPreservedRecallIds/)

  const badFloat = readCompactionConfig({ maxPreservedRecallIds: 2.5 })
  assert.equal(badFloat.ok, false)
  assert.match(badFloat.reason, /compaction\.maxPreservedRecallIds/)

  const parsed = parseConfig(
    JSON.stringify({
      port: 0,
      switch: true,
      nextHops: {
        "/v1/chat/completions": "http://127.0.0.1:8791",
        "/v1/messages": "https://api.anthropic.com",
      },
      timeoutSeconds: 30,
      compaction: { maxPreservedRecallIds: 4 },
    }),
  )
  assert.equal(parsed.ok, true)
  if (parsed.ok) assert.equal(parsed.config.compaction.maxPreservedRecallIds, 4)
})

test("TST-SRT-019: selectActiveRecalls filters expired store entries and caps newest first", () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-select-recalls-"))
  try {
    let clock = 1_000_000
    const store = new RecallStore(dir, 60, () => clock)
    store.put({ ids: ["old-expired"], kind: "span", text: "old" })
    clock += 120_000
    store.put({ ids: ["fresh-1"], kind: "span", text: "one" })
    store.put({ ids: ["fresh-2"], kind: "span", text: "two" })
    store.put({ ids: ["fresh-3"], kind: "span", text: "three" })

    const active = selectActiveRecalls(
      [
        { id: "old-expired", kind: "span", summary: "expired" },
        { id: "missing-id", kind: "span", summary: "gone" },
        { id: "fresh-1", kind: "span", summary: "one" },
        { id: "fresh-2", kind: "span", summary: "two" },
        { id: "fresh-3", kind: "span", summary: "three" },
      ],
      store,
      2,
    )
    assert.deepEqual(
      active.map((entry) => entry.id),
      ["fresh-3", "fresh-2"],
    )
    assert.deepEqual(selectActiveRecalls([{ id: "fresh-1", kind: "span", summary: "one" }], store, 0), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("TST-SRT-019: GET /sessions/<id> and POST /sessions/<id>/reset work across OpenCode, Claude Code caller scope, and refusal paths", async () => {
  const storeDir = mkdtempSync(join(tmpdir(), "squirrelevant-session-api-"))
  const hop = await startFakeNextHop(() => ({
    body: JSON.stringify({
      id: "msg_1",
      content: [{ type: "text", text: "ok" }],
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 4000, cache_creation_input_tokens: 500 },
    }),
  }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        switch: true,
        storePath: storeDir,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
        cache: {
          ...DEFAULT_CACHE_KNOBS,
          routes: { "/v1/messages": { cachePolicy: "cache-aware", maxHoldCalls: 1 } },
        },
        compaction: { maxPreservedRecallIds: 2 },
      }),
  })
  try {
    const port = await gateway.listen(0)

    // Unknown session and invalid methods return clean 404 / 405 refusals.
    const missing = await fetch(`http://127.0.0.1:${port}/sessions/no-such-session`)
    assert.equal(missing.status, 404)
    const missingId = await fetch(`http://127.0.0.1:${port}/sessions`)
    assert.equal(missingId.status, 404)
    const wrongMethod = await fetch(`http://127.0.0.1:${port}/sessions/s1`, { method: "DELETE" })
    assert.equal(wrongMethod.status, 405)
    const wrongResetMethod = await fetch(`http://127.0.0.1:${port}/sessions/s1/reset`, { method: "GET" })
    assert.equal(wrongResetMethod.status, 405)

    // OpenCode session: immediate cut on /v1/chat/completions records recalls capped at 2 and upstream prompt tokens.
    const openCodeBody = JSON.stringify({
      model: "minimax",
      messages: [{ role: "user", content: completedAreaContext("OC1") }],
    })
    await callGateway(port, "/v1/chat/completions", openCodeBody, { [SESSION_HEADER]: "oc-ses-1" })
    const ocRes = await fetch(`http://127.0.0.1:${port}/sessions/oc-ses-1`)
    assert.equal(ocRes.status, 200)
    const ocStatus = (await ocRes.json()) as SessionStatusPayload
    assert.equal(ocStatus.session, "oc-ses-1")
    assert.equal(ocStatus.lastPromptTokens, 4510)
    assert.equal(ocStatus.heldCuts, 0)
    assert.equal(ocStatus.activeRecallIds.length, 2, "capped by compaction.maxPreservedRecallIds")

    // Claude Code session: main call + tiny side call sharing x-claude-code-session-id resolves to main epoch.
    const claudeUuid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
    const claudeMain = JSON.stringify({
      model: "claude-opus-4-6",
      system: [{ type: "text", text: "You are Claude Code." }],
      messages: [{ role: "user", content: completedAreaContext("CC1") }],
    })
    const claudeSide = JSON.stringify({
      model: "claude-haiku-4-5",
      system: [{ type: "text", text: "Generate a short title." }],
      messages: [{ role: "user", content: "hi" }],
    })
    // Turn 1 holds 3 cuts; side call stays isolated; Turn 2 flushes the 3 held cuts.
    await callGateway(port, "/v1/messages", claudeMain, { [CLAUDE_SESSION_HEADER]: claudeUuid })
    await callGateway(port, "/v1/messages", claudeSide, { [CLAUDE_SESSION_HEADER]: claudeUuid })
    const ccHeldRes = await fetch(`http://127.0.0.1:${port}/sessions/${claudeUuid}`)
    assert.equal(ccHeldRes.status, 200)
    const ccHeld = (await ccHeldRes.json()) as SessionStatusPayload
    assert.equal(ccHeld.heldCuts, 3, "caller-scope lookup resolves to largest main epoch, not side call")
    assert.equal(ccHeld.activeRecallIds.length, 0, "held cuts not yet applied are not in activeRecallIds")

    await callGateway(port, "/v1/messages", claudeMain, { [CLAUDE_SESSION_HEADER]: claudeUuid })
    const ccFlushed = (await (await fetch(`http://127.0.0.1:${port}/sessions/${claudeUuid}`)).json()) as SessionStatusPayload
    assert.equal(ccFlushed.heldCuts, 0)
    assert.equal(ccFlushed.activeRecallIds.length, 2, "applied cuts capped to maxPreservedRecallIds=2")

    // Explicit POST /sessions/<id>/reset clears recalls and prompt tokens for the resolved session.
    const resetRes = await fetch(`http://127.0.0.1:${port}/sessions/${claudeUuid}/reset`, { method: "POST" })
    assert.equal(resetRes.status, 200)
    const afterReset = (await (await fetch(`http://127.0.0.1:${port}/sessions/${claudeUuid}`)).json()) as SessionStatusPayload
    assert.equal(afterReset.activeRecallIds.length, 0)
    assert.equal(afterReset.lastPromptTokens, null)
    assert.equal(afterReset.heldCuts, 0)
  } finally {
    await gateway.close()
    await hop.close()
    rmSync(storeDir, { recursive: true, force: true })
  }
})
