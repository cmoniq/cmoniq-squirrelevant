/**
 * Per-session lifetime token accumulation and fail-open quotapus reporting — tests for SRQ-SRT-023.
 */

import assert from "node:assert/strict"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { cmoniqToolsPath, upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { parseConfig } from "../src/config.js"
import { SquirrelevantServer } from "../src/server.js"
import type { SessionStatusPayload } from "../src/session-api.js"
import { SESSION_HEADER } from "../src/session-key.js"
import {
  resolveQuotapusUsageTarget,
  type SessionUsageReportPayload,
} from "../src/session-usage.js"
import { buildConfig, callGateway, startFakeNextHop } from "./helpers.js"

function startUsageSink(): Promise<{
  url: string
  received: Array<{ headers: IncomingMessage["headers"]; body: SessionUsageReportPayload }>
  close: () => Promise<void>
}> {
  const received: Array<{ headers: IncomingMessage["headers"]; body: SessionUsageReportPayload }> = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      if (req.method === "POST" && req.url === "/v1/usage/sessions") {
        received.push({
          headers: req.headers,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as SessionUsageReportPayload,
        })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      res.writeHead(404)
      res.end()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        received,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections()
            server.close(() => done())
          }),
      })
    })
  })
}

async function waitForCount<T>(items: readonly T[], count: number, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (items.length < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
}

test("TST-SRT-023: parseConfig validates quotapusUrl and resolveQuotapusUsageTarget respects opt-out and registry", () => {
  const base = {
    port: 0,
    switch: true,
    nextHops: {
      "/v1/chat/completions": "http://127.0.0.1:8791",
      "/v1/messages": "https://api.anthropic.com",
    },
    timeoutSeconds: 30,
  }

  const valid = parseConfig(JSON.stringify({ ...base, quotapusUrl: "http://127.0.0.1:8791/" }))
  assert.equal(valid.ok, true)
  if (valid.ok) assert.equal(valid.config.quotapusUrl, "http://127.0.0.1:8791")

  const disabled = parseConfig(JSON.stringify({ ...base, quotapusUrl: "" }))
  assert.equal(disabled.ok, true)
  if (disabled.ok) assert.equal(disabled.config.quotapusUrl, "")

  const badUrl = parseConfig(JSON.stringify({ ...base, quotapusUrl: "ftp://bad" }))
  assert.equal(badUrl.ok, false)
  assert.match(badUrl.reason, /quotapusUrl/)

  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-quotapus-target-"))
  try {
    const emptyEnv: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: dir }
    // Standalone without quotapus registered -> zero target (zero network calls)
    assert.equal(resolveQuotapusUsageTarget(undefined, emptyEnv), undefined)
    // Explicit disable overrides env/registry
    assert.equal(
      resolveQuotapusUsageTarget("", { ...emptyEnv, QUOTAPUS_REMOTE_URL: "http://10.0.0.1:8791" }),
      undefined,
    )
    // QUOTAPUS_REMOTE_URL opt-out
    assert.equal(
      resolveQuotapusUsageTarget(undefined, { ...emptyEnv, QUOTAPUS_REMOTE_URL: "" }),
      undefined,
    )
    // Registered tools.quotapus + local config.json port discovery
    mkdirSync(join(dir, "quotapus"), { recursive: true })
    upsertCmoniqToolEntry(cmoniqToolsPath(emptyEnv), "quotapus", {
      package: "@cmoniq/cmoniq-quotapus",
      enabled: true,
    })
    writeFileSync(join(dir, "quotapus", "config.json"), JSON.stringify({ port: 8899 }))
    assert.deepEqual(resolveQuotapusUsageTarget(undefined, emptyEnv), {
      baseUrl: "http://127.0.0.1:8899",
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("TST-SRT-023: accumulates lifetime per-(next_hop, model) token totals across calls and compaction resets and reports anonymized usage to quotapus", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-session-usage-"))
  const hop = await startFakeNextHop(() => ({
    status: 200,
    body: JSON.stringify({
      id: "msg_1",
      content: [{ type: "text", text: "ok" }],
      usage: {
        input_tokens: 1200,
        output_tokens: 300,
        cache_read_input_tokens: 5000,
        cache_creation_input_tokens: 400,
      },
    }),
  }))
  const hopUrl = `http://127.0.0.1:${hop.port}`
  const sink = await startUsageSink()
  const config = buildConfig({
    switch: true,
    nextHops: {
      "/v1/chat/completions": hopUrl,
      "/v1/messages": hopUrl,
    },
    storePath: dir,
    quotapusUrl: sink.url,
  })
  const testApiToken = "test-quotapus-usage-fixture"
  const env: NodeJS.ProcessEnv = {
    XDG_CONFIG_HOME: dir,
    QUOTAPUS_API_TOKEN: testApiToken,
  }
  const gateway = new SquirrelevantServer({ config: () => config, env })
  const port = await gateway.listen(0)

  try {
    const secretPrompt = "SUPER_SECRET_USER_PROMPT_NEVER_REPORT"
    const call1 = await callGateway(
      port,
      "/v1/messages",
      JSON.stringify({
        model: "claude-sonnet-4-5",
        messages: [{ role: "user", content: secretPrompt }],
      }),
      { [SESSION_HEADER]: "sess-usage-1" },
    )
    assert.equal(call1.status, 200)

    const call2 = await callGateway(
      port,
      "/v1/chat/completions",
      JSON.stringify({
        model: "minimax-m3.1-flash",
        messages: [{ role: "user", content: secretPrompt }],
      }),
      { [SESSION_HEADER]: "sess-usage-1" },
    )
    assert.equal(call2.status, 200)

    await waitForCount(sink.received, 2)
    assert.equal(sink.received.length, 2)
    assert.equal(sink.received[0]!.headers.authorization, ["Bearer", testApiToken].join(" "))

    // Verify zero prompt text leakage in reported payloads
    const serialized = JSON.stringify(sink.received)
    assert.equal(serialized.includes(secretPrompt), false)
    assert.equal(sink.received[0]!.body.sessionId, "sess-usage-1")
    assert.equal(sink.received[0]!.body.provider, "claude")
    assert.equal(sink.received[0]!.body.model, "claude-sonnet-4-5")
    assert.equal(sink.received[0]!.body.tokensIn, 1200)
    assert.equal(sink.received[0]!.body.tokensOut, 300)
    assert.equal(sink.received[0]!.body.cacheReadTokens, 5000)
    assert.equal(sink.received[0]!.body.cacheWriteTokens, 400)

    // Compaction reset must preserve lifetime usage totals
    const resetRes = await fetch(`http://127.0.0.1:${port}/sessions/sess-usage-1/reset`, {
      method: "POST",
    })
    assert.equal(resetRes.status, 200)

    const statusRes = await fetch(`http://127.0.0.1:${port}/sessions/sess-usage-1`)
    assert.equal(statusRes.status, 200)
    const status = (await statusRes.json()) as SessionStatusPayload
    assert.equal(status.usage.calls, 2)
    assert.equal(status.usage.tokensIn, 2400)
    assert.equal(status.usage.tokensOut, 600)
    assert.equal(status.usage.cacheReadTokens, 10000)
    assert.equal(status.usage.cacheWriteTokens, 800)
    assert.equal(status.usage.byModel.length, 2)
  } finally {
    await gateway.close()
    await sink.close()
    await hop.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("TST-SRT-023: makes zero network calls when unconfigured and fails open silently when quotapus is unreachable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-usage-failopen-"))
  const hop = await startFakeNextHop(() => ({
    status: 200,
    body: JSON.stringify({
      choices: [{ message: { role: "assistant", content: "hi" } }],
      usage: { prompt_tokens: 200, completion_tokens: 50 },
    }),
  }))
  const hopUrl = `http://127.0.0.1:${hop.port}`

  const outboundUrls: string[] = []
  const trackedFetch: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    outboundUrls.push(url)
    if (url.includes("/v1/usage/sessions")) {
      return Promise.reject(new Error("ECONNREFUSED"))
    }
    return fetch(input, init)
  }

  // Case 1: Standalone (no quotapusUrl, empty XDG) -> zero /v1/usage/sessions requests
  const standaloneConfig = buildConfig({
    switch: true,
    nextHops: {
      "/v1/chat/completions": hopUrl,
      "/v1/messages": hopUrl,
    },
    storePath: dir,
  })
  const standaloneGateway = new SquirrelevantServer({
    config: () => standaloneConfig,
    env: { XDG_CONFIG_HOME: dir },
    fetchImpl: trackedFetch,
  })
  const standalonePort = await standaloneGateway.listen(0)
  try {
    const res = await callGateway(
      standalonePort,
      "/v1/chat/completions",
      JSON.stringify({ model: "minimax-m3.1-flash", messages: [{ role: "user", content: "hi" }] }),
      { [SESSION_HEADER]: "sess-standalone" },
    )
    assert.equal(res.status, 200)
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(
      outboundUrls.some((url) => url.includes("/v1/usage/sessions")),
      false,
    )
  } finally {
    await standaloneGateway.close()
  }

  // Case 2: Configured quotapus unreachable -> fails open silently, response still 200
  const unreachableConfig = buildConfig({
    switch: true,
    nextHops: {
      "/v1/chat/completions": hopUrl,
      "/v1/messages": hopUrl,
    },
    storePath: dir,
    quotapusUrl: "http://127.0.0.1:1",
  })
  const failOpenGateway = new SquirrelevantServer({
    config: () => unreachableConfig,
    env: { XDG_CONFIG_HOME: dir },
    fetchImpl: trackedFetch,
  })
  const failOpenPort = await failOpenGateway.listen(0)
  try {
    const res = await callGateway(
      failOpenPort,
      "/v1/chat/completions",
      JSON.stringify({ model: "minimax-m3.1-flash", messages: [{ role: "user", content: "hi" }] }),
      { [SESSION_HEADER]: "sess-failopen" },
    )
    assert.equal(res.status, 200)
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(
      outboundUrls.some((url) => url.includes("/v1/usage/sessions")),
      true,
    )
  } finally {
    await failOpenGateway.close()
    await hop.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
