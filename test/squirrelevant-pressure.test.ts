/**
 * High-pressure deep lossless clean, aged assistant message pruning, and compaction advisory tests (SRQ-SRT-021).
 */

import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {
  createClaudeCodeAdapter,
  createOpenCodeAdapter,
  dispatchEvent,
} from "@cmoniq/cmoniq-ide-adapter"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { assistantRecallId } from "../src/assistant-cuts.js"
import { DEFAULT_CACHE_KNOBS, readCacheConfig, type CacheKnobs } from "../src/cache-config.js"
import { applyContextControl } from "../src/context.js"
import { CacheEpochs } from "../src/epoch.js"
import { createSquirrelevantTool } from "../src/ide-hook.js"
import {
  DEFAULT_DEEP_STANDALONE_CONFIG,
  readPressureConfig,
  resolvePressureThresholds,
  type PressureConfig,
} from "../src/pressure-config.js"
import { RecallStore } from "../src/recall-store.js"
import { SquirrelevantServer } from "../src/server.js"
import type { SessionStatusPayload } from "../src/session-api.js"
import { SESSION_HEADER } from "../src/session-key.js"
import { buildConfig, callGateway, landmark, startFakeNextHop } from "./helpers.js"

const QUIET_LOGGER = createLogger({ name: "pressure-test", console: false, file: false, env: {} })

function pressureConfig(overrides: Partial<PressureConfig> = {}): PressureConfig {
  return {
    deepCleanAboveTokens: 100_000,
    compactionAdviseAboveTokens: 120_000,
    estimatedBytesPerToken: 4,
    autoCompact: true,
    deepStandalone: {
      duplicateFileReads: { enabled: true },
      bulkyToolOutputs: { enabled: true, minBytes: 512, minAgeTurns: 1 },
      agedAssistantMessages: { enabled: true, minBytes: 1024, minAgeTurns: 2, previewChars: 80 },
    },
    models: {},
    ...overrides,
  }
}

test("TST-SRT-021: readPressureConfig validates thresholds, per-model overrides, and rejects invalid knobs loudly", () => {
  const valid = readPressureConfig(
    {
      deepCleanAboveTokens: 700_000,
      compactionAdviseAboveTokens: 780_000,
      autoCompact: true,
      models: {
        "claude-haiku": { deepCleanAboveTokens: 140_000, compactionAdviseAboveTokens: 160_000 },
        "claude-haiku-4-5": { deepCleanAboveTokens: 130_000, compactionAdviseAboveTokens: 150_000 },
      },
    },
    "cache.pressure",
  )
  assert.equal(valid.ok, true)
  if (valid.ok && valid.value) {
    assert.equal(valid.value.deepStandalone.bulkyToolOutputs.minBytes, DEFAULT_DEEP_STANDALONE_CONFIG.bulkyToolOutputs.minBytes)
    assert.equal(resolvePressureThresholds(valid.value, "claude-opus-4-6")?.deepCleanAboveTokens, 700_000)
    assert.equal(resolvePressureThresholds(valid.value, "claude-haiku-4-5")?.deepCleanAboveTokens, 130_000, "exact match wins")
    assert.equal(resolvePressureThresholds(valid.value, "claude-haiku-3")?.deepCleanAboveTokens, 140_000, "prefix match wins")
  }

  const badCeiling = readPressureConfig(
    { deepCleanAboveTokens: 160_000, compactionAdviseAboveTokens: 140_000 },
    "cache.pressure",
  )
  assert.equal(badCeiling.ok, false)
  assert.match(badCeiling.reason, /compactionAdviseAboveTokens/)

  const badAgeZero = readPressureConfig(
    {
      deepCleanAboveTokens: 100_000,
      compactionAdviseAboveTokens: 120_000,
      deepStandalone: { bulkyToolOutputs: { enabled: true, minAgeTurns: 0 } },
    },
    "cache.pressure",
  )
  assert.equal(badAgeZero.ok, false)
  assert.match(badAgeZero.reason, /minAgeTurns/)

  const routeParsed = readCacheConfig({
    cachePolicy: "cache-aware",
    routes: {
      "/v1/chat/completions": {
        pressure: { deepCleanAboveTokens: 140_000, compactionAdviseAboveTokens: 160_000, autoCompact: true },
      },
    },
  })
  assert.equal(routeParsed.ok, true)
})

test("TST-SRT-021: agedAssistantCuts replaces old bulky assistant prose with preview + recall note while protecting recent and marked messages", () => {
  const storeDir = mkdtempSync(join(tmpdir(), "squirrelevant-assistant-cuts-"))
  try {
    const store = new RecallStore(storeDir, 3600)
    const oldProse = `Architecture rationale for cache boundaries.\n\n${"detail ".repeat(300)}`
    const markedProse = `${landmark("rattorney.message", "m1", "cmon-m1")}\n${"kept ".repeat(300)}`
    const recentProse = `Latest reply.\n${"fresh ".repeat(300)}`
    const body = {
      model: "minimax",
      messages: [
        { role: "user", content: "design it" },
        { role: "assistant", content: oldProse },
        { role: "user", content: "next" },
        { role: "assistant", content: markedProse },
        { role: "user", content: "more" },
        { role: "assistant", content: "short ack" },
        { role: "user", content: "final" },
        { role: "assistant", content: recentProse },
      ],
    }

    applyContextControl(body, {
      keepKinds: [],
      store,
      agedAssistant: { enabled: true, minBytes: 1024, minAgeTurns: 2, previewChars: 60 },
    })

    const expectedId = assistantRecallId(oldProse)
    assert.match(body.messages[1]!.content, /cut an aged assistant message/)
    assert.match(body.messages[1]!.content, /Preview: "Architecture rationale for cache boundaries\."/)
    assert.ok(body.messages[1]!.content.includes(`squirrelevant recall ${expectedId}`))
    assert.equal(store.get(expectedId)?.text, oldProse, "full original assistant prose archived losslessly")
    assert.equal(body.messages[3]!.content, markedProse, "marked assistant message stays protected")
    assert.equal(body.messages[5]!.content, "short ack", "small assistant message stays untouched")
    assert.equal(body.messages[7]!.content, recentProse, "recent assistant message stays untouched")
  } finally {
    rmSync(storeDir, { recursive: true, force: true })
  }
})

test("TST-SRT-021: deep_clean amortizes cache reset, keeps prefix stable after token drop, and advises compaction on same boundary when still above ceiling", async () => {
  const storeDir = mkdtempSync(join(tmpdir(), "squirrelevant-pressure-e2e-"))
  let nextPromptTokens = 110_000
  const hop = await startFakeNextHop(() => ({
    body: JSON.stringify({
      id: "msg_1",
      content: [{ type: "text", text: "ok" }],
      usage: { input_tokens: 2, output_tokens: 10, cache_read_input_tokens: nextPromptTokens - 2, cache_write_tokens: 0 },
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
          cachePolicy: "cache-aware",
          minFlushBytes: 512,
          maxHoldCalls: 48,
          maxDeferredBytes: 10_000_000,
          routes: {
            "/v1/chat/completions": {
              pressure: pressureConfig({
                deepCleanAboveTokens: 100_000,
                compactionAdviseAboveTokens: 118_000,
                estimatedBytesPerToken: 4,
              }),
            },
          },
        },
        standalone: {
          duplicateFileReads: { enabled: true },
          bulkyToolOutputs: { enabled: true, minBytes: 50_000, minAgeTurns: 10 },
        },
      }),
  })
  try {
    const port = await gateway.listen(0)
    const oldAssistant = `Initial long analysis.\n${"analysis ".repeat(500)}`
    const conversation = () =>
      JSON.stringify({
        model: "minimax-m2",
        messages: [
          { role: "user", content: "start" },
          { role: "assistant", content: oldAssistant },
          { role: "user", content: "turn 2" },
          { role: "assistant", content: "step 2" },
          { role: "user", content: "turn 3" },
          { role: "assistant", content: "step 3" },
          { role: "user", content: "turn 4" },
        ],
      })

    // Turn 1: below pressure (no prior usage yet) -> aged assistant NOT cut; upstream returns 110k tokens.
    nextPromptTokens = 110_000
    await callGateway(port, "/v1/chat/completions", conversation(), { [SESSION_HEADER]: "ses-headroom" })
    assert.ok(hop.calls[0]!.body.toString("utf8").includes("Initial long analysis."), "not deep-cleaned before pressure")

    // Turn 2: lastPromptTokens=110k >= 100k -> deep_clean cuts aged assistant (~4.5 KB -> ~1.1k tokens -> est 108.9k < 118k).
    // Upstream now reports smaller real token count (90k < 100k). Compaction advisory stays false!
    nextPromptTokens = 90_000
    await callGateway(port, "/v1/chat/completions", conversation(), { [SESSION_HEADER]: "ses-headroom" })
    const turn2Forwarded = hop.calls[1]!.body.toString("utf8")
    assert.match(turn2Forwarded, /cut an aged assistant message/)
    const statusAfterDrop = (await (await fetch(`http://127.0.0.1:${port}/sessions/ses-headroom`)).json()) as SessionStatusPayload
    assert.equal(statusAfterDrop.deepCleanApplied, true)
    assert.equal(statusAfterDrop.compaction.recommended, false, "headroom recovered, so compaction not advised")

    // Turn 3: lastPromptTokens=90k (< 100k), yet committed deep-clean cut MUST remain applied (prefix byte-identical!).
    await callGateway(port, "/v1/chat/completions", conversation(), { [SESSION_HEADER]: "ses-headroom" })
    assert.equal(hop.calls[2]!.body.toString("utf8"), turn2Forwarded, "deep-cleaned prefix stays byte-identical after token drop")

    // Session 2: still above compactionAdviseAboveTokens (130k - ~1.1k = 128.9k >= 118k) -> deep_clean AND advisory in one boundary!
    nextPromptTokens = 130_000
    await callGateway(port, "/v1/chat/completions", conversation(), { [SESSION_HEADER]: "ses-advise" })
    await callGateway(port, "/v1/chat/completions", conversation(), { [SESSION_HEADER]: "ses-advise" })
    const advisedStatus = (await (await fetch(`http://127.0.0.1:${port}/sessions/ses-advise`)).json()) as SessionStatusPayload
    assert.equal(advisedStatus.deepCleanApplied, true)
    assert.equal(advisedStatus.compaction.recommended, true)
    assert.equal(advisedStatus.compaction.advised, false)
    assert.equal(advisedStatus.compaction.autoCompact, true)
    assert.equal(advisedStatus.compaction.ceilingTokens, 118_000)

    // Test Decision 3A via ide-adapter: OpenCode idle triggers ctx.session.compact ONCE (ack-advisory stops repeat).
    const toolsFile = join(storeDir, "cmoniq-tools.json")
    writeFileSync(toolsFile, JSON.stringify({ version: 1, tools: {} }), "utf8")
    const compactedSessions: string[] = []
    const ocAdapter = createOpenCodeAdapter({
      session: {
        compact: async ({ sessionID }) => {
          compactedSessions.push(sessionID)
        },
      },
    })
    const hookTool = createSquirrelevantTool({ gatewayUrl: `http://127.0.0.1:${port}` })
    const idleEvent = { kind: "session.end" as const, ide: "opencode" as const, sessionId: "ses-advise", reason: "idle" }
    await dispatchEvent(idleEvent, [hookTool], ocAdapter, { event: idleEvent, payload: {} }, QUIET_LOGGER, { CMONIQ_TOOLS_FILE: toolsFile })
    await dispatchEvent(idleEvent, [hookTool], ocAdapter, { event: idleEvent, payload: {} }, QUIET_LOGGER, { CMONIQ_TOOLS_FILE: toolsFile })
    assert.deepEqual(compactedSessions, ["ses-advise"], "OpenCode programmatic compaction fires exactly once per epoch")

    // Session 3 on Claude Code: trigger-compaction is uncarried -> report() falls back to one `say` nudge on prompt.
    await callGateway(port, "/v1/chat/completions", conversation(), { [SESSION_HEADER]: "ses-cc" })
    await callGateway(port, "/v1/chat/completions", conversation(), { [SESSION_HEADER]: "ses-cc" })
    const ccPrompt = {
      kind: "prompt" as const,
      ide: "claude-code" as const,
      sessionId: "ses-cc",
      prompt: "keep going",
      origin: "user" as const,
      marks: [],
      ideDetails: {},
      sources: {},
    }
    const ccFirst = await dispatchEvent(
      ccPrompt,
      [hookTool],
      createClaudeCodeAdapter(),
      { event: ccPrompt, payload: { hook_event_name: "UserPromptSubmit", session_id: "ses-cc" } },
      QUIET_LOGGER,
      { CMONIQ_TOOLS_FILE: toolsFile },
    )
    const ccAnswer = ccFirst.answer as { hookSpecificOutput?: { additionalContext?: string } }
    assert.match(ccAnswer?.hookSpecificOutput?.additionalContext ?? "", /squirrelevant finished deep lossless pruning/)
    const ccSecond = await dispatchEvent(
      ccPrompt,
      [hookTool],
      createClaudeCodeAdapter(),
      { event: ccPrompt, payload: { hook_event_name: "UserPromptSubmit", session_id: "ses-cc" } },
      QUIET_LOGGER,
      { CMONIQ_TOOLS_FILE: toolsFile },
    )
    assert.equal(ccSecond.carried, 0, "Claude Code nudge fires at most once per epoch until reset")
  } finally {
    await gateway.close()
    await hop.close()
    rmSync(storeDir, { recursive: true, force: true })
  }
})

test("TST-SRT-021: deep_clean flushes once above threshold, holds subsequent small cuts without cache thrash, and re-arms after headroom recovers", () => {
  const epochs = new CacheEpochs()
  const sessionKey = "ses-no-thrash"
  const knobs: CacheKnobs = {
    ...DEFAULT_CACHE_KNOBS,
    cachePolicy: "cache-aware",
    minFlushBytes: 4096,
    maxDeferredBytes: 1_048_576,
    maxHoldCalls: 48,
    expectedHorizonCalls: 10,
    cacheWriteMultiplier: 1.25,
    cacheReadMultiplier: 0.1,
  }
  const pressure = pressureConfig({
    deepCleanAboveTokens: 280_000,
    compactionAdviseAboveTokens: 340_000,
    estimatedBytesPerToken: 4,
  })

  // Prime usage above deepCleanAboveTokens (295k >= 280k).
  epochs.recordUsage(sessionKey, 295_000, pressure, 1_000)

  // First crossing: flushes held cuts once as reason=deep_clean.
  const first = epochs.decide({
    sessionKey,
    knobs,
    pressure,
    candidates: [{ key: "cut-initial", savedBytes: 80_000, suffixBytesAfter: 1_000_000 }],
    bytesIn: 1_200_000,
    now: 2_000,
  })
  assert.equal(first.flushed, true)
  assert.equal(first.flushReason, "deep_clean")
  assert.deepEqual(first.apply, ["cut-initial"])

  // Post-clean tokens remain above 280k (290k): small 6 KB cuts MUST be held, NOT re-flushed!
  epochs.recordUsage(sessionKey, 290_000, pressure, 3_000)
  const second = epochs.decide({
    sessionKey,
    knobs,
    pressure,
    candidates: [
      { key: "cut-initial", savedBytes: 80_000, suffixBytesAfter: 1_000_000 },
      { key: "cut-small-1", savedBytes: 6_000, suffixBytesAfter: 900_000 },
    ],
    bytesIn: 1_220_000,
    now: 4_000,
  })
  assert.equal(second.flushed, false, "must not re-flush every 4 KB while deep_clean is disarmed")
  assert.deepEqual(second.held, ["cut-small-1"])

  // Another small 6 KB cut at 300k: still held cleanly to protect the 300k prompt cache.
  epochs.recordUsage(sessionKey, 300_000, pressure, 5_000)
  const third = epochs.decide({
    sessionKey,
    knobs,
    pressure,
    candidates: [
      { key: "cut-initial", savedBytes: 80_000, suffixBytesAfter: 1_000_000 },
      { key: "cut-small-1", savedBytes: 6_000, suffixBytesAfter: 900_000 },
      { key: "cut-small-2", savedBytes: 6_000, suffixBytesAfter: 850_000 },
    ],
    bytesIn: 1_240_000,
    now: 6_000,
  })
  assert.equal(third.flushed, false)
  assert.deepEqual(third.held, ["cut-small-1", "cut-small-2"])

  // Boundary wobble (275k > 252k hysteresis floor, then back to 285k) stays disarmed.
  epochs.recordUsage(sessionKey, 275_000, pressure, 7_000)
  epochs.recordUsage(sessionKey, 285_000, pressure, 8_000)
  const wobble = epochs.decide({
    sessionKey,
    knobs,
    pressure,
    candidates: [
      { key: "cut-initial", savedBytes: 80_000, suffixBytesAfter: 1_000_000 },
      { key: "cut-small-1", savedBytes: 6_000, suffixBytesAfter: 900_000 },
      { key: "cut-small-2", savedBytes: 6_000, suffixBytesAfter: 850_000 },
    ],
    bytesIn: 1_245_000,
    now: 9_000,
  })
  assert.equal(wobble.flushed, false, "small dip above 90% hysteresis floor must not re-arm thrashing")

  // Climbing past compaction ceiling (345k) while holding tiny cuts (~3k tokens) still advises compaction.
  epochs.recordUsage(sessionKey, 345_000, pressure, 10_000)
  assert.equal(
    epochs.snapshot(sessionKey)?.compaction.recommended,
    true,
    "compaction advisory must still trigger above ceiling when held cuts cannot recover headroom",
  )

  // Real headroom recovery (160k <= 280k * 0.9 = 252k) re-arms deep_clean for a future crossing.
  epochs.recordUsage(sessionKey, 160_000, pressure, 11_000)
  assert.equal(epochs.snapshot(sessionKey)?.compaction.recommended, false)
  epochs.recordUsage(sessionKey, 290_000, pressure, 12_000)
  const rearmed = epochs.decide({
    sessionKey,
    knobs,
    pressure,
    candidates: [
      { key: "cut-initial", savedBytes: 80_000, suffixBytesAfter: 1_000_000 },
      { key: "cut-small-1", savedBytes: 6_000, suffixBytesAfter: 900_000 },
      { key: "cut-small-2", savedBytes: 6_000, suffixBytesAfter: 850_000 },
    ],
    bytesIn: 1_260_000,
    now: 13_000,
  })
  assert.equal(rearmed.flushed, true, "re-armed deep_clean must flush once when threshold is crossed again")
  assert.equal(rearmed.flushReason, "deep_clean")
})
