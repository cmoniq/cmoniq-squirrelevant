import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer, request as httpRequest, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { closeLogger, createSquirrelevantLogger, getLogger, setLogger } from "../src/logging/logger.js"
import { SquirrelevantServer } from "../src/server.js"
import { archiveLines, buildConfig } from "./helpers.js"

/** Waits until `isReached` holds, and fails after three seconds, so that the test cannot hang. */
async function waitUntil(isReached: () => boolean, what: string): Promise<void> {
  for (let left = 600; left > 0; left -= 1) {
    if (isReached()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`${what} did not happen within three seconds`)
}

/** A next hop that flushes streaming 200 headers + one SSE chunk, then stays open until closed. */
async function startStreamingNextHop(): Promise<{
  port: number
  isStreaming: () => boolean
  isClosed: () => boolean
  close: () => Promise<void>
}> {
  let streaming = false
  let closed = false
  const server: Server = createServer((req, res) => {
    req.resume()
    req.once("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream" })
      res.write('event: ping\ndata: {"ok":true}\n\n')
      streaming = true
      res.once("close", () => {
        closed = true
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    port,
    isStreaming: () => streaming,
    isClosed: () => closed,
    close: async () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

async function runMidStreamAbortScenario(kind: "caller-disconnect" | "gateway-shutdown"): Promise<string[]> {
  const logDir = mkdtempSync(join(tmpdir(), `squirrelevant-${kind}-log-`))
  const previousLogger = getLogger()
  const hop = await startStreamingNextHop()
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        timeoutSeconds: 30,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
  })
  const port = await gateway.listen(0)
  const caller = httpRequest({
    host: "127.0.0.1",
    port,
    path: "/v1/messages",
    method: "POST",
    headers: { "content-type": "application/json" },
  })
  caller.on("error", () => {})
  let gotChunk = false
  caller.on("response", (res) => {
    res.on("data", () => {
      gotChunk = true
    })
  })
  try {
    setLogger(createSquirrelevantLogger({ console: false, file: true, logDir, env: {} }))
    caller.end(JSON.stringify({ model: "m", messages: [] }))
    await waitUntil(() => hop.isStreaming() && gotChunk, "first streamed SSE chunk")
    if (kind === "caller-disconnect") {
      caller.destroy()
    } else {
      await gateway.close()
    }
    await waitUntil(() => hop.isClosed(), `upstream abort on ${kind}`)
    await new Promise((r) => setTimeout(r, 50))
    closeLogger(0)
    return archiveLines(logDir)
  } finally {
    setLogger(previousLogger)
    caller.destroy()
    if (kind === "caller-disconnect") await gateway.close()
    await hop.close()
    rmSync(logDir, { recursive: true, force: true })
  }
}

test("mid-stream caller disconnect logs INFO stream_aborted instead of WARN stream_failed", async () => {
  const lines = await runMidStreamAbortScenario("caller-disconnect")
  assert.equal(
    lines.some((line) => line.includes("squirrelevant.next_hop.stream_failed")),
    false,
    `caller disconnect must not log stream_failed:\n${lines.join("\n")}`,
  )
  assert.equal(
    lines.some((line) => line.includes("| WARN") && line.includes("caller disconnected")),
    false,
    `caller disconnect must not log WARN:\n${lines.join("\n")}`,
  )
  assert.equal(
    lines.some((line) => line.includes("event=squirrelevant.next_hop.stream_aborted")),
    true,
    `expected INFO stream_aborted line:\n${lines.join("\n")}`,
  )
})

test("mid-stream gateway shutdown logs INFO stream_aborted instead of WARN stream_failed", async () => {
  const lines = await runMidStreamAbortScenario("gateway-shutdown")
  assert.equal(
    lines.some((line) => line.includes("squirrelevant.next_hop.stream_failed")),
    false,
    `gateway shutdown must not log stream_failed:\n${lines.join("\n")}`,
  )
  assert.equal(
    lines.some((line) => line.includes("event=squirrelevant.next_hop.stream_aborted")),
    true,
    `expected INFO stream_aborted line:\n${lines.join("\n")}`,
  )
})
