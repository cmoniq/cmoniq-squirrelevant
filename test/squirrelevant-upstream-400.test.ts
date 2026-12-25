/**
 * Regression and contract tests for upstream HTTP 400 handling:
 * 1. Logs a bounded sanitized diagnostic excerpt without buffering normal 200 streams.
 * 2. Rolls back a freshly flushed cache epoch on HTTP 400 so retries are not bricked by rejected cuts.
 */

import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { DEFAULT_CACHE_KNOBS, type CacheKnobs } from "../src/cache-config.js"
import { CacheEpochs } from "../src/epoch.js"
import { closeLogger, createSquirrelevantLogger, getLogger, setLogger } from "../src/logging/logger.js"
import { SquirrelevantServer } from "../src/server.js"
import {
  createUpstreamErrorTap,
  formatUpstreamErrorExcerpt,
  MAX_ERROR_CAPTURE_BYTES,
  MAX_ERROR_EXCERPT_CHARS,
} from "../src/upstream-error.js"
import { archiveLines, buildConfig, callGateway, landmark, startFakeNextHop } from "./helpers.js"

const SESSION_HEADER = "x-opencode-session-id"

function closedAreaMessage(prefix: string, bodyText: string): string {
  return [
    landmark("rattorney.message", `msg-${prefix}`, `cmon-rattorney-${prefix}11111111`),
    bodyText,
    landmark("rattorney.request", `req-${prefix}`, `cmon-rattorney-${prefix}22222222`),
    "request details",
    landmark("rattorney.decision", `req-${prefix}`, `cmon-rattorney-${prefix}33333333`),
    "next active turn",
  ].join("\n")
}

test("TST-SRT-010/011: upstream HTTP 400 after a fresh flush logs a bounded excerpt and rolls back so the retry succeeds", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-upstream-400-"))
  const storeDir = join(dir, "store")
  const logDir = join(dir, "logs")
  const previousLogger = getLogger()

  let hopCallCount = 0
  const anthropicError = JSON.stringify({
    type: "error",
    error: {
      type: "invalid_request_error",
      message: "messages.80.content.0.tool_result: content cannot be empty if `is_error` is true",
    },
  })
  const hop = await startFakeNextHop((call) => {
    hopCallCount += 1
    const payload = call.body.toString("utf8")
    // Simulate an upstream HTTP 400 whenever the flushed cut note appears in the forwarded payload.
    if (payload.includes("squirrelevant has cut")) {
      return {
        status: 400,
        headers: { "content-type": "application/json" },
        body: anthropicError,
      }
    }
    return {
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: `msg_${hopCallCount}`,
        content: [{ type: "text", text: "ok" }],
        usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 500, cache_write_input_tokens: 0 },
      }),
    }
  })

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
          routes: {
            "/v1/messages": {
              cachePolicy: "cache-aware",
              minFlushBytes: 10,
              maxDeferredBytes: 1024 * 1024,
              maxHoldCalls: 1,
              expectedHorizonCalls: 1,
              cacheWriteMultiplier: 10,
              cacheReadMultiplier: 0.1,
            },
          },
        },
      }),
  })

  try {
    setLogger(createSquirrelevantLogger({ console: false, file: true, logDir, env: {} }))
    const port = await gateway.listen(0)
    const sessionId = "ses-rollback-400"
    const payload = JSON.stringify({
      model: "claude-opus-5-6",
      messages: [
        { role: "user", content: [{ type: "text", text: closedAreaMessage("aaaa", "bulky closed work ".repeat(40)) }] },
        { role: "assistant", content: [{ type: "text", text: "done" }] },
        { role: "user", content: [{ type: "text", text: "continue" }] },
      ],
    })

    // Call 1: holds the eligible cut while cache is warm -> HTTP 200.
    const call1 = await callGateway(port, "/v1/messages", payload, { [SESSION_HEADER]: sessionId })
    assert.equal(call1.status, 200)
    assert.equal(hop.calls[0]!.body.toString("utf8").includes("squirrelevant has cut"), false)

    // Call 2: maxHoldCalls=1 triggers a fresh flush -> upstream rejects with HTTP 400.
    const call2 = await callGateway(port, "/v1/messages", payload, { [SESSION_HEADER]: sessionId })
    assert.equal(call2.status, 400)
    assert.equal(call2.text, anthropicError, "caller must still receive the exact upstream 400 body")
    assert.equal(hop.calls[1]!.body.toString("utf8").includes("squirrelevant has cut"), true)

    // Rejected cut must not stay in GET /sessions/<id> activeRecallIds after rollback.
    const statusAfter400 = (await (await fetch(`http://127.0.0.1:${port}/sessions/${sessionId}`)).json()) as {
      activeRecallIds: readonly unknown[]
    }
    assert.equal(statusAfter400.activeRecallIds.length, 0, "rolled-back flush must not leave rejected recalls active")

    // Call 3: caller retry must NOT re-apply or re-flush the rejected cut -> succeeds with HTTP 200.
    const call3 = await callGateway(port, "/v1/messages", payload, { [SESSION_HEADER]: sessionId })
    assert.equal(call3.status, 200, "retry after rolled-back 400 flush must not stay locked into rejected cuts")
    assert.equal(hop.calls[2]!.body.toString("utf8").includes("squirrelevant has cut"), false)

    closeLogger(0)
    const lines = archiveLines(logDir)
    const badRequestLines = lines.filter((line) => line.includes("event=squirrelevant.call.upstream_bad_request"))
    assert.equal(badRequestLines.length, 1, "expected exactly one upstream_bad_request WARN line")
    assert.match(badRequestLines[0]!, /\| WARN\s+\|/)
    assert.match(badRequestLines[0]!, /epoch_flushed=true/)
    assert.match(badRequestLines[0]!, /epoch_rolled_back=true/)
    assert.match(badRequestLines[0]!, /messages\.80\.content\.0\.tool_result: content cannot be empty/)

    const logFiles = readdirSync(logDir).filter((file) => file.endsWith(".log") && !file.includes("_csummary"))
    assert.equal(
      logFiles.filter((file) => file.includes("_ERROR")).length,
      0,
      "upstream 400 diagnostics must stay WARN, never creating _ERROR.log",
    )
  } finally {
    setLogger(previousLogger)
    await gateway.close()
    await hop.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("TST-SRT-010/011: unflushed HTTP 400 logs a truncated excerpt without rolling back and normal 200 logs nothing extra", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-upstream-400-plain-"))
  const storeDir = join(dir, "store")
  const logDir = join(dir, "logs")
  const previousLogger = getLogger()

  let calls = 0
  const hugeMessage = `invalid payload detail ${"x".repeat(600)}`
  const hop = await startFakeNextHop(() => {
    calls += 1
    if (calls === 1) {
      return {
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { message: hugeMessage } }),
      }
    }
    return {
      status: 200,
      headers: { "content-type": "text/event-stream" },
      chunks: [
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":5}}\n\n',
      ],
    }
  })

  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        switch: true,
        storePath: storeDir,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
        cache: { ...DEFAULT_CACHE_KNOBS, routes: { "/v1/messages": { cachePolicy: "cache-aware" } } },
      }),
  })

  try {
    setLogger(createSquirrelevantLogger({ console: false, file: true, logDir, env: {} }))
    const port = await gateway.listen(0)
    const body = JSON.stringify({ model: "claude-opus-5-6", messages: [{ role: "user", content: "hello" }] })

    const res400 = await callGateway(port, "/v1/messages", body, { [SESSION_HEADER]: "ses-plain-400" })
    assert.equal(res400.status, 400)
    const res200 = await callGateway(port, "/v1/messages", body, { [SESSION_HEADER]: "ses-plain-400" })
    assert.equal(res200.status, 200)

    closeLogger(0)
    const lines = archiveLines(logDir)
    const badRequestLines = lines.filter((line) => line.includes("event=squirrelevant.call.upstream_bad_request"))
    assert.equal(badRequestLines.length, 1, "only HTTP 400 should emit upstream_bad_request, not HTTP 200")
    assert.match(badRequestLines[0]!, /epoch_flushed=false/)
    assert.match(badRequestLines[0]!, /epoch_rolled_back=false/)
    assert.match(badRequestLines[0]!, /invalid payload detail/)
    assert.match(badRequestLines[0]!, /\.\.\./, "oversized upstream error excerpts must be truncated")
    assert.ok(
      !badRequestLines[0]!.includes("x".repeat(400)),
      "excerpt must stay bounded well below full raw error length",
    )
  } finally {
    setLogger(previousLogger)
    await gateway.close()
    await hop.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("TST-SRT-010: upstream error tap is a no-op outside HTTP 400 and formats bounded JSON/plain excerpts on HTTP 400", () => {
  const okTap = createUpstreamErrorTap(200)
  okTap.push(Buffer.from('{"error":{"message":"ignored"}}'))
  assert.equal(okTap.finish(), null)

  const emptyTap = createUpstreamErrorTap(400)
  assert.equal(emptyTap.finish(), null)

  const jsonTap = createUpstreamErrorTap(400)
  jsonTap.push(Buffer.from('{"type":"error","error":{"type":"invalid_request_error","message":"bad\\n\\tblock"}}'))
  assert.equal(jsonTap.finish(), "invalid_request_error: bad block")

  const cappedTap = createUpstreamErrorTap(400)
  cappedTap.push(Buffer.from("prefix ".repeat(MAX_ERROR_CAPTURE_BYTES)))
  const capped = cappedTap.finish()
  assert.ok(capped !== null)
  assert.equal(capped.length, MAX_ERROR_EXCERPT_CHARS)
  assert.ok(capped.endsWith("..."))

  assert.equal(formatUpstreamErrorExcerpt("   \n\t  "), null)
  assert.equal(formatUpstreamErrorExcerpt('{"error":{"message":"plain openai msg"}}'), "plain openai msg")
})

test("TST-SRT-011/021: CacheEpochs.rollbackFlush restores subsumed prior commits, quarantines rejected cuts, allows new cuts, and clears on reset", () => {
  const epochs = new CacheEpochs()
  const knobs: CacheKnobs = {
    ...DEFAULT_CACHE_KNOBS,
    cachePolicy: "cache-aware",
    minFlushBytes: 100,
    maxDeferredBytes: 10_000,
    maxHoldCalls: 1,
    expectedHorizonCalls: 1,
    cacheWriteMultiplier: 10,
    cacheReadMultiplier: 0.1,
  }
  const sessionKey = "ses-unit-rollback"
  const goodCut = { key: "cut-good", savedBytes: 500, suffixBytesAfter: 100, noteText: "[note-good]" }
  const badSubsumingCut = { key: "cut-bad-area", savedBytes: 1200, suffixBytesAfter: 100, noteText: "[note-bad]" }
  const goodWithSubsumption = { ...goodCut, subsumedBy: ["cut-bad-area"] }
  const laterCut = { key: "cut-later", savedBytes: 600, suffixBytesAfter: 100, noteText: "[note-later]" }

  // Call 1 holds cut-good; Call 2 flushes cut-good into committed.
  epochs.decide({ sessionKey, knobs, candidates: [goodCut], bytesIn: 10_000, now: 1_000 })
  const committedGood = epochs.decide({ sessionKey, knobs, candidates: [goodCut], bytesIn: 10_500, now: 2_000 })
  assert.equal(committedGood.flushed, true)
  assert.deepEqual(committedGood.apply, ["cut-good"])

  // Call 3 holds cut-bad-area (which would subsume cut-good); Call 4 flushes it.
  epochs.decide({ sessionKey, knobs, candidates: [goodWithSubsumption, badSubsumingCut], bytesIn: 11_000, now: 3_000 })
  const badFlush = epochs.decide({
    sessionKey,
    knobs,
    candidates: [goodWithSubsumption, badSubsumingCut],
    bytesIn: 11_500,
    now: 4_000,
  })
  assert.equal(badFlush.flushed, true)
  assert.deepEqual(badFlush.apply, ["cut-bad-area"])
  assert.ok(badFlush.flushRollback !== undefined)

  // Roll back the failed flush -> cut-good is restored, cut-bad-area is quarantined.
  assert.equal(epochs.rollbackFlush(sessionKey, badFlush.flushRollback), true)
  assert.equal(epochs.rollbackFlush("unknown-session", badFlush.flushRollback), false)

  // Immediate retry applies ONLY cut-good (not subsumed by quarantined cut-bad-area) and does not re-flush.
  const retry = epochs.decide({
    sessionKey,
    knobs,
    candidates: [goodWithSubsumption, badSubsumingCut],
    bytesIn: 11_500,
    now: 4_100,
  })
  assert.equal(retry.flushed, false)
  assert.deepEqual(retry.apply, ["cut-good"])
  assert.deepEqual(retry.held, [])

  // New independent cuts still hold and flush normally.
  const withLater1 = epochs.decide({
    sessionKey,
    knobs,
    candidates: [goodWithSubsumption, badSubsumingCut, laterCut],
    bytesIn: 12_000,
    now: 5_000,
  })
  assert.deepEqual(withLater1.held, ["cut-later"])
  const withLater2 = epochs.decide({
    sessionKey,
    knobs,
    candidates: [goodWithSubsumption, badSubsumingCut, laterCut],
    bytesIn: 12_500,
    now: 6_000,
  })
  assert.equal(withLater2.flushed, true)
  assert.deepEqual(withLater2.apply, ["cut-good", "cut-later"])

  // Compaction/reset clears quarantined keys cleanly.
  epochs.resetSession(sessionKey)
  const afterReset = epochs.decide({ sessionKey, knobs, candidates: [badSubsumingCut], bytesIn: 5_000, now: 7_000 })
  assert.deepEqual(afterReset.held, ["cut-bad-area"])
})
