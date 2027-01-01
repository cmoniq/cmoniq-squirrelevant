import assert from "node:assert/strict"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { writeCmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import { clearRuntimeToggleCache } from "../src/runtime-toggle.js"
import { SquirrelevantServer } from "../src/server.js"
import { buildConfig, callGateway, startFakeNextHop, waitFor, writeConfigFile } from "./helpers.js"

const here = dirname(fileURLToPath(import.meta.url))
const cliEntry = join(here, "..", "src", "cli.js")
const children: ChildProcessWithoutNullStreams[] = []

after(() => {
  for (const child of children) child.kill("SIGTERM")
})

function makeScratch() {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-toggle-"))
  const toolsFile = join(dir, "cmoniq-tools.json")
  const env: NodeJS.ProcessEnv = { CMONIQ_TOOLS_FILE: toolsFile }
  return {
    dir,
    toolsFile,
    env,
    cleanup: () => {
      clearRuntimeToggleCache()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test("squirrelevant switches live into transparent passthrough on global enabled:false, tools.squirrelevant.enabled:false, and CMONIQ_DISABLED=1", async () => {
  const scratch = makeScratch()
  const hop = await startFakeNextHop(() => ({
    body: JSON.stringify({ ok: true }),
    headers: { "content-type": "application/json" },
  }))
  const hops = {
    "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
    "/v1/messages": `http://127.0.0.1:${hop.port}`,
  }
  const gateway = new SquirrelevantServer({
    config: () => buildConfig({ switch: true, nextHops: hops }),
    env: scratch.env,
  })
  try {
    writeCmoniqToolsRegistry(scratch.toolsFile, {
      version: 1,
      enabled: true,
      tools: { squirrelevant: { enabled: true } },
    })
    const port = await gateway.listen(0)

    // Extra whitespace proves byte-for-byte passthrough vs parsed/controlled JSON forwarding.
    const rawBody = '{ "model" : "m", "messages" : [ { "role" : "user", "content" : "hello" } ] }'

    // 1. Enabled: gateway controls the call (re-serialized JSON) and /health reports switched=true.
    const healthOn = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { switched?: boolean }
    assert.equal(healthOn.switched, true)
    const callOn = await callGateway(port, "/v1/chat/completions", rawBody)
    assert.equal(callOn.status, 200)
    assert.notEqual(hop.calls[0]?.body.toString("utf8"), rawBody)

    // 2. Global enabled: false -> immediate byte-for-byte passthrough without restarting gateway.
    writeCmoniqToolsRegistry(scratch.toolsFile, {
      version: 1,
      enabled: false,
      tools: { squirrelevant: { enabled: true } },
    })
    const healthGlobalOff = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { switched?: boolean }
    assert.equal(healthGlobalOff.switched, false)
    const callGlobalOff = await callGateway(port, "/v1/chat/completions", rawBody)
    assert.equal(callGlobalOff.status, 200)
    assert.equal(hop.calls[1]?.body.toString("utf8"), rawBody)

    // 3. Tool-level tools.squirrelevant.enabled: false -> byte-for-byte passthrough.
    writeCmoniqToolsRegistry(scratch.toolsFile, {
      version: 1,
      enabled: true,
      tools: { squirrelevant: { enabled: false } },
    })
    const healthToolOff = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { switched?: boolean }
    assert.equal(healthToolOff.switched, false)
    const callToolOff = await callGateway(port, "/v1/chat/completions", rawBody)
    assert.equal(callToolOff.status, 200)
    assert.equal(hop.calls[2]?.body.toString("utf8"), rawBody)

    // 4. Re-enabled -> immediately resumes controlling calls without restart.
    writeCmoniqToolsRegistry(scratch.toolsFile, {
      version: 1,
      enabled: true,
      tools: { squirrelevant: { enabled: true } },
    })
    const healthResumed = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { switched?: boolean }
    assert.equal(healthResumed.switched, true)
    const callResumed = await callGateway(port, "/v1/chat/completions", rawBody)
    assert.equal(callResumed.status, 200)
    assert.notEqual(hop.calls[3]?.body.toString("utf8"), rawBody)
  } finally {
    await gateway.close()
    await hop.close()
    scratch.cleanup()
  }
})

test("CMONIQ_DISABLED=1 forces transparent passthrough in squirrelevant serve CLI", async () => {
  const scratch = makeScratch()
  const hop = await startFakeNextHop(() => ({
    body: JSON.stringify({ ok: true }),
    headers: { "content-type": "application/json" },
  }))
  try {
    writeCmoniqToolsRegistry(scratch.toolsFile, {
      version: 1,
      enabled: true,
      tools: { squirrelevant: { enabled: true } },
    })
    const configPath = writeConfigFile(
      "cmoniq-disabled-cli.json",
      buildConfig({
        switch: true,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
    )
    const child = spawn(process.execPath, [cliEntry, "serve", "--config", configPath], {
      env: { ...process.env, CMONIQ_TOOLS_FILE: scratch.toolsFile, CMONIQ_DISABLED: "1" },
    })
    children.push(child)
    let output = ""
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8")
    })
    await waitFor(() => /squirrelevant listens on 127\.0\.0\.1:\d+/.test(output))
    const port = Number(/squirrelevant listens on 127\.0\.0\.1:(\d+)/.exec(output)?.[1])

    const rawBody = '{ "model" : "m", "messages" : [] }'
    const res = await callGateway(port, "/v1/chat/completions", rawBody)
    assert.equal(res.status, 200)
    assert.equal(hop.calls[0]?.body.toString("utf8"), rawBody)

    const health = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { switched?: boolean }
    assert.equal(health.switched, false)
    child.kill("SIGTERM")
  } finally {
    await hop.close()
    scratch.cleanup()
  }
})

test("WF-SRT-02: local config.switch=false stays off even when cmoniq-tools.json is enabled, and malformed registry fails open to config.switch", async () => {
  const scratch = makeScratch()
  const hop = await startFakeNextHop(() => ({
    body: JSON.stringify({ ok: true }),
    headers: { "content-type": "application/json" },
  }))
  const hops = {
    "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
    "/v1/messages": `http://127.0.0.1:${hop.port}`,
  }
  const offGateway = new SquirrelevantServer({
    config: () => buildConfig({ switch: false, nextHops: hops }),
    env: scratch.env,
  })
  const onGateway = new SquirrelevantServer({
    config: () => buildConfig({ switch: true, nextHops: hops }),
    env: scratch.env,
  })
  try {
    writeCmoniqToolsRegistry(scratch.toolsFile, {
      version: 1,
      enabled: true,
      tools: { squirrelevant: { enabled: true } },
    })
    const rawBody = '{ "model" : "m" }'

    const offPort = await offGateway.listen(0)
    const offRes = await callGateway(offPort, "/v1/chat/completions", rawBody)
    assert.equal(offRes.status, 200)
    assert.equal(hop.calls[0]?.body.toString("utf8"), rawBody)

    // Malformed cmoniq-tools.json must never refuse HTTP calls; falls back to config.switch.
    writeFileSync(scratch.toolsFile, "{ malformed json", "utf8")
    const onPort = await onGateway.listen(0)
    const onRes = await callGateway(onPort, "/v1/chat/completions", rawBody)
    assert.equal(onRes.status, 200)
    assert.notEqual(hop.calls[1]?.body.toString("utf8"), rawBody)
  } finally {
    await offGateway.close()
    await onGateway.close()
    await hop.close()
    scratch.cleanup()
  }
})
