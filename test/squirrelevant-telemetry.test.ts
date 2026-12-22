/**
 * The tokens of an answer and the session of a call — the tests of the row SRQ-SRT-010.
 *
 * The tests cover the session that a caller names nowhere, the counts of the answers of the
 * two protocols in the shapes they have (a piece of JSON and a stream of events, with the
 * pieces of a character split over two of them), and a run of the gateway that answers a
 * caller byte for byte and writes the line of the run into the archive.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { fallbackSessionKey, resolveSessionKey } from "../src/session-key.js"
import { createUsageTap, EMPTY_TOKEN_USAGE, extractUsageFromPayload } from "../src/usage-tap.js"
import { buildConfig, startFakeNextHop, waitFor, writeConfigFile } from "./helpers.js"

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const CLI_ENTRY = join(PACKAGE_ROOT, "dist", "src", "cli.js")

/** Collect all archive log lines written under `dir`, excluding run summaries. */
function archiveLines(dir: string): string[] {
  const files: string[] = []
  const walk = (path: string): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".log") && !entry.name.endsWith("_csummary.log")) files.push(full)
    }
  }
  walk(dir)
  return files.flatMap((file) => readFileSync(file, "utf8").split("\n"))
}

test("TST-SRT-010: resolveSessionKey prefers x-opencode-session-id and falls back deterministically", () => {
  const turn1 = {
    model: "claude-opus",
    system: [{ type: "text", text: "You are an engineer." }],
    messages: [{ role: "user", content: [{ type: "text", text: "Inspect server.ts" }, { type: "image", source: {} }] }],
  }
  const turn2 = {
    ...turn1,
    messages: [
      ...turn1.messages,
      { role: "assistant", content: "Reading server.ts..." },
      { role: "user", content: "Now add telemetry." },
    ],
  }
  const otherSession = {
    ...turn1,
    messages: [{ role: "user", content: "Different task entirely" }],
  }

  assert.equal(resolveSessionKey({ "x-opencode-session-id": "ses_explicit" }, turn1), "ses_explicit")

  const k1 = resolveSessionKey({}, turn1)
  const k2 = resolveSessionKey({}, turn2)
  const k3 = resolveSessionKey({}, otherSession)
  assert.ok(k1 && /^ses_[0-9a-f]{16}$/.test(k1), `expected ses_<16hex>, got ${String(k1)}`)
  assert.equal(k1, k2, "multi-turn calls in the same session share one fallback key")
  assert.notEqual(k1, k3, "different sessions produce different fallback keys")

  assert.equal(fallbackSessionKey({ model: "m" }), null)
  assert.equal(fallbackSessionKey(Buffer.from("not-json", "utf8")), null)
})

test("TST-SRT-010: extractUsageFromPayload reads OpenAI, MiniMax/OpenRouter, and Anthropic shapes", () => {
  assert.deepEqual(
    extractUsageFromPayload({
      usage: {
        prompt_tokens: 1500,
        completion_tokens: 220,
        prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 400 },
      },
    }),
    { tokens_in: 1500, tokens_out: 220, cache_read_tokens: 0, cache_write_tokens: 400 },
  )

  assert.deepEqual(
    extractUsageFromPayload({
      usage: {
        input_tokens: 2400,
        output_tokens: 310,
        cache_read_input_tokens: 1800,
        cache_creation_input_tokens: 600,
      },
    }),
    { tokens_in: 2400, tokens_out: 310, cache_read_tokens: 1800, cache_write_tokens: 600 },
  )

  assert.deepEqual(extractUsageFromPayload({ choices: [] }), EMPTY_TOKEN_USAGE)
})

test("TST-SRT-010: SSE usage tap merges Anthropic events across split UTF-8 chunks", () => {
  const tap = createUsageTap("text/event-stream; charset=utf-8")
  const raw = Buffer.from(
    [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","usage":{"input_tokens":2400,"cache_creation_input_tokens":600,"cache_read_input_tokens":1800,"output_tokens":1}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Grüße — erledigt"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":310}}\n\n',
      "event: message_stop\ndata: [DONE]\n\n",
    ].join(""),
    "utf8",
  )

  // Slice into 7-byte chunks to force splits mid-JSON-line and mid-UTF-8 character.
  for (let offset = 0; offset < raw.length; offset += 7) {
    tap.push(raw.subarray(offset, offset + 7))
  }

  assert.deepEqual(tap.finish(), {
    tokens_in: 2400,
    tokens_out: 310,
    cache_read_tokens: 1800,
    cache_write_tokens: 600,
  })
})

test("TST-SRT-010: live squirrelevant serve E2E logs JSON and SSE cache telemetry without altering responses", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "squirrelevant-e2e-telemetry-"))
  const openaiSse = [
    'data: {"id":"c1","choices":[{"delta":{"content":"hi"}}]}\n\n',
    'data: {"id":"c1","choices":[],"usage":{"prompt_tokens":1500,"completion_tokens":220,"prompt_tokens_details":{"cached_tokens":1100,"cache_write_tokens":400}}}\n\n',
    "data: [DONE]\n\n",
  ]
  const anthropicSse = [
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":2400,"cache_read_input_tokens":1800,"cache_creation_input_tokens":600,"output_tokens":1}}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":310}}\n\n',
  ]

  const anthropicJson = JSON.stringify({
    id: "msg_json",
    content: [{ type: "text", text: "ok" }],
    usage: {
      input_tokens: 900,
      output_tokens: 120,
      cache_read_input_tokens: 700,
      cache_creation_input_tokens: 200,
    },
  })

  const hop = await startFakeNextHop((call) => {
    if (call.url === "/v1/chat/completions") {
      return { headers: { "content-type": "text/event-stream" }, chunks: openaiSse }
    }
    const parsed = JSON.parse(call.body.toString("utf8")) as { stream?: boolean }
    if (parsed.stream === false) {
      return { headers: { "content-type": "application/json" }, body: anthropicJson }
    }
    return { headers: { "content-type": "text/event-stream" }, chunks: anthropicSse }
  })

  const configPath = writeConfigFile(
    "telemetry-e2e.json",
    buildConfig({
      switch: false,
      nextHops: {
        "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
        "/v1/messages": `http://127.0.0.1:${hop.port}`,
      },
    }),
  )

  const child = spawn(process.execPath, [CLI_ENTRY, "serve", "--config", configPath], {
    env: { ...process.env, CMON_LOG_DIR: logDir },
  })
  let output = ""
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8")
  })
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8")
  })

  try {
    await waitFor(() => /squirrelevant listens on 127\.0\.0\.1:\d+/.test(output))
    const port = Number(/squirrelevant listens on 127\.0\.0\.1:(\d+)/.exec(output)?.[1])

    const chatRes = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "minimax",
        stream: true,
        messages: [
          { role: "system", content: "SYSTEM_SECRET_NEVER_LOG" },
          { role: "user", content: "USER_SECRET_NEVER_LOG" },
        ],
      }),
    })
    assert.equal(chatRes.status, 200)
    assert.equal(await chatRes.text(), openaiSse.join(""), "OpenAI SSE stream forwarded byte-for-byte")

    const anthTurn1 = {
      model: "claude",
      stream: true,
      system: "CLAUDE_SYSTEM_PROMPT",
      messages: [{ role: "user", content: "First turn prompt" }],
    }
    const anthTurn2 = {
      ...anthTurn1,
      messages: [
        ...anthTurn1.messages,
        { role: "assistant", content: "Reply" },
        { role: "user", content: "Second turn prompt" },
      ],
    }

    const r1 = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(anthTurn1),
    })
    assert.equal(r1.status, 200)
    assert.equal(await r1.text(), anthropicSse.join(""), "Anthropic SSE stream forwarded byte-for-byte")

    const r2 = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(anthTurn2),
    })
    assert.equal(r2.status, 200)
    assert.equal(await r2.text(), anthropicSse.join(""))

    const r3 = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...anthTurn1, stream: false }),
    })
    assert.equal(r3.status, 200)
    assert.equal(await r3.text(), anthropicJson, "Anthropic JSON answer forwarded byte-for-byte")

    const exited = new Promise((resolveExit) => child.once("exit", resolveExit))
    child.kill("SIGTERM")
    await exited

    const allText = archiveLines(logDir).join("\n")
    const calls = archiveLines(logDir).filter((line) => line.includes("event=squirrelevant.call.answered"))
    assert.equal(calls.length, 4, `expected 4 answered call lines, got:\n${calls.join("\n")}`)

    const [chatLine, anthLine1, anthLine2, anthJsonLine] = calls
    assert.match(chatLine, /path=\/v1\/chat\/completions/)
    assert.match(chatLine, /session=ses_[0-9a-f]{16} /)
    assert.match(chatLine, /cuts=0 cuts_deferred=0 epoch_flushed=false /)
    assert.match(chatLine, /tokens_in=1500 tokens_out=220 cache_read_tokens=1100 cache_write_tokens=400 status=200/)
    assert.doesNotMatch(chatLine, /=missing\b/)

    assert.match(anthLine1, /path=\/v1\/messages/)
    assert.match(anthLine1, /tokens_in=2400 tokens_out=310 cache_read_tokens=1800 cache_write_tokens=600 status=200/)
    assert.doesNotMatch(anthLine1, /=missing\b/)

    assert.match(anthJsonLine, /tokens_in=900 tokens_out=120 cache_read_tokens=700 cache_write_tokens=200 status=200/)
    assert.doesNotMatch(anthJsonLine, /=missing\b/)

    const ses1 = /session=(ses_[0-9a-f]{16})/.exec(anthLine1)?.[1]
    const ses2 = /session=(ses_[0-9a-f]{16})/.exec(anthLine2)?.[1]
    assert.ok(ses1, "Anthropic call logged fallback session key")
    assert.equal(ses1, ses2, "Anthropic multi-turn calls logged the same fallback session key")

    assert.doesNotMatch(allText, /SYSTEM_SECRET_NEVER_LOG|USER_SECRET_NEVER_LOG|CLAUDE_SYSTEM_PROMPT/)
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM")
    await hop.close()
    rmSync(logDir, { recursive: true, force: true })
  }
})
