import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, request as httpRequest, type Server } from "node:http"
import { createServer as createHttp2Server, type ServerHttp2Stream } from "node:http2"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { fetch as undiciFetch } from "undici"
import {
  dispatcherFor,
  nextHopConnectOptions,
  NextHopPool,
  SIGN_OF_LIFE_MS,
} from "../src/next-hop.js"
import { SquirrelevantServer } from "../src/server.js"
import { buildConfig, callGateway } from "./helpers.js"

/**
 * A next hop that answers late.
 *
 * The hop waits before it sends the headers of its answer, so that the test can see how long
 * the gateway carries a call whose answer comes late.
 */
async function startSlowNextHop(delayMs: number): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = createServer((_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ answer: "of the slow hop" }))
    }, delayMs)
  })
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const port = (server.address() as AddressInfo).port
  return {
    port,
    close: async () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

/** The gateway in front of a next hop that answers late. */
async function gatewayInFrontOf(
  hop: { port: number },
  timeoutSeconds: number,
): Promise<{ port: number; close: () => Promise<void> }> {
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        timeoutSeconds,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
  })
  const port = await gateway.listen(0)
  return { port, close: () => gateway.close() }
}

test("the call to the next hop waits as long as the configuration says", async () => {
  const hop = await startSlowNextHop(1200)
  const gateway = await gatewayInFrontOf(hop, 5)
  try {
    const answer = await callGateway(gateway.port, "/v1/chat/completions", JSON.stringify({ model: "m" }))
    if (answer.status !== 200) {
      throw new Error(`the call was answered with ${answer.status}: ${answer.text}`)
    }
    if (answer.text !== JSON.stringify({ answer: "of the slow hop" })) {
      throw new Error(`the answer of the hop changed: ${answer.text}`)
    }
  } finally {
    await gateway.close()
    await hop.close()
  }
})

test("the call to the next hop gives up when the configuration says so", async () => {
  const hop = await startSlowNextHop(4000)
  const gateway = await gatewayInFrontOf(hop, 1)
  try {
    const answer = await callGateway(gateway.port, "/v1/chat/completions", JSON.stringify({ model: "m" }))
    if (answer.status !== 502) {
      throw new Error(`the call was answered with ${answer.status}: ${answer.text}`)
    }
    // The name of the timeout of the hop proves that the timeouts of the call follow the
    // configuration: the fetch of node would have waited 300 seconds and the clock of the
    // gateway would have named itself.
    if (!answer.text.includes("Headers Timeout Error")) {
      throw new Error(`the failure does not name the timeout of the hop: ${answer.text}`)
    }
  } finally {
    await gateway.close()
    await hop.close()
  }
})

test("a silent connection to the next hop shows every 20 seconds that it is still in use", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  let pings = 0
  let stream: ServerHttp2Stream | undefined
  const hop = createHttp2Server()
  hop.on("session", (session) => session.on("ping", () => (pings += 1)))
  hop.on("stream", (opened) => (stream = opened))
  await new Promise<void>((resolve) => hop.listen(0, "127.0.0.1", () => resolve()))
  // HTTP/2 without TLS: a test has no certificate that undici trusts, and its types lack this option.
  const plainHttp2: object = { useH2c: true }
  const dispatcher = dispatcherFor(60, plainHttp2)
  try {
    const address = `http://127.0.0.1:${(hop.address() as AddressInfo).port}/v1/messages`
    const answer = undiciFetch(address, { method: "POST", body: "{}", dispatcher })
    await waitUntil(() => stream !== undefined, "the call to the next hop")

    t.mock.timers.tick(19_999)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(pings, 0)
    t.mock.timers.tick(1)
    await waitUntil(() => pings === 1, "the sign of life")
    stream?.respond({ ":status": 200 })
    stream?.end("a late answer")
    assert.equal(await (await answer).text(), "a late answer")
  } finally {
    await dispatcher.destroy()
    hop.close()
  }
})

/** Waits until `isReached` holds, and fails after three seconds, so that the test cannot hang. */
async function waitUntil(isReached: () => boolean, what: string): Promise<void> {
  for (let left = 600; left > 0; left -= 1) {
    if (isReached()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`${what} did not happen within three seconds`)
}

test("nextHopConnectOptions enables 20-second TCP keep-alive and prefers HTTP/2 over ALPN", () => {
  const options = nextHopConnectOptions()
  assert.ok(options && typeof options === "object")
  assert.equal(options.keepAlive, true)
  assert.equal(options.keepAliveInitialDelay, SIGN_OF_LIFE_MS)
  assert.equal(options.preferH2, true)
})

test("NextHopPool reuses dispatchers per timeout and closes them cleanly on shutdown", async () => {
  const pool = new NextHopPool()
  const first = pool.get(30)
  const second = pool.get(30)
  const other = pool.get(60)
  assert.equal(first, second)
  assert.notEqual(first, other)
  await pool.close()
  assert.equal(first.closed, true)
  assert.equal(other.closed, true)
})

test("the gateway reuses one upstream TCP connection across sequential calls", async () => {
  let connections = 0
  const hop: Server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ ok: true }))
  })
  hop.on("connection", () => {
    connections += 1
  })
  await new Promise<void>((resolve) => hop.listen(0, "127.0.0.1", () => resolve()))
  const hopPort = (hop.address() as AddressInfo).port
  const gateway = await gatewayInFrontOf({ port: hopPort }, 30)
  try {
    for (let i = 0; i < 3; i += 1) {
      const answer = await callGateway(gateway.port, "/v1/chat/completions", JSON.stringify({ model: "m" }))
      assert.equal(answer.status, 200)
    }
    assert.equal(connections, 1)
  } finally {
    await gateway.close()
    hop.closeAllConnections()
    hop.close()
  }
})

/** A stand-in next hop that accepts a call, drains its body, and stalls before sending any headers. */
async function startStallingNextHop(): Promise<{
  port: number
  isReceived: () => boolean
  isClosed: () => boolean
  close: () => Promise<void>
}> {
  let received = false
  let closed = false
  const server: Server = createServer((req, res) => {
    req.resume()
    req.once("end", () => {
      received = true
    })
    res.once("close", () => {
      closed = true
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    port,
    isReceived: () => received,
    isClosed: () => closed,
    close: async () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

/** Races `promise` against `limitMs`, failing loudly when shutdown stalls. */
async function mustFinishWithin(promise: Promise<void>, limitMs: number, what: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} hung past ${limitMs}ms`)), limitMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

test("server.close() aborts an upstream POST waiting for its first byte instead of hanging", async () => {
  const hop = await startStallingNextHop()
  const gateway = await gatewayInFrontOf(hop, 30)
  const caller = httpRequest({
    host: "127.0.0.1",
    port: gateway.port,
    path: "/v1/messages",
    method: "POST",
    headers: { "content-type": "application/json" },
  })
  caller.on("error", () => {})
  caller.end(JSON.stringify({ model: "m", messages: [] }))
  try {
    await waitUntil(() => hop.isReceived(), "the stalling upstream call")
    await mustFinishWithin(gateway.close(), 2000, "gateway.close()")
    await waitUntil(() => hop.isClosed(), "upstream abort on gateway close")
  } finally {
    caller.destroy()
    await hop.close()
  }
})

test("caller hangup before the first byte aborts the in-flight upstream call", async () => {
  const hop = await startStallingNextHop()
  const gateway = await gatewayInFrontOf(hop, 30)
  const caller = httpRequest({
    host: "127.0.0.1",
    port: gateway.port,
    path: "/v1/messages",
    method: "POST",
    headers: { "content-type": "application/json" },
  })
  caller.on("error", () => {})
  caller.end(JSON.stringify({ model: "m", messages: [] }))
  try {
    await waitUntil(() => hop.isReceived(), "the stalling upstream call")
    caller.destroy()
    await waitUntil(() => hop.isClosed(), "upstream abort on caller disconnect")
    const health = await fetch(`http://127.0.0.1:${gateway.port}/health`)
    assert.equal(health.status, 200)
  } finally {
    caller.destroy()
    await gateway.close()
    await hop.close()
  }
})

test("server.close() aborts a stalling GET /v1/models upstream call instead of hanging", async () => {
  const hop = await startStallingNextHop()
  const gateway = await gatewayInFrontOf(hop, 30)
  const caller = httpRequest({
    host: "127.0.0.1",
    port: gateway.port,
    path: "/v1/models",
    method: "GET",
  })
  caller.on("error", () => {})
  caller.end()
  try {
    await waitUntil(() => hop.isReceived(), "the stalling GET /v1/models call")
    await mustFinishWithin(gateway.close(), 2000, "gateway.close() on GET /v1/models")
    await waitUntil(() => hop.isClosed(), "upstream abort on GET /v1/models close")
  } finally {
    caller.destroy()
    await hop.close()
  }
})

test("squirrelevant serve exits 0 promptly on SIGTERM while an upstream call stalls before first byte", async () => {
  const hop = await startStallingNextHop()
  const workDir = mkdtempSync(join(tmpdir(), "squirrelevant-sigterm-stall-"))
  const configPath = join(workDir, "config.json")
  const cliEntry = resolve(dirname(fileURLToPath(import.meta.url)), "../src/cli.js")
  writeFileSync(
    configPath,
    JSON.stringify(
      buildConfig({
        port: 0,
        timeoutSeconds: 30,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
    ),
    "utf8",
  )
  const child = spawn(process.execPath, [cliEntry, "serve", "--config", configPath], {
    env: { ...process.env, CMON_LOG_DIR: workDir },
  })
  let output = ""
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8")
  })
  let caller: ReturnType<typeof httpRequest> | undefined
  try {
    await waitUntil(() => /squirrelevant listens on 127\.0\.0\.1:(\d+)/.test(output), "serve listen line")
    const port = Number(/squirrelevant listens on 127\.0\.0\.1:(\d+)/.exec(output)?.[1])
    caller = httpRequest({
      host: "127.0.0.1",
      port,
      path: "/v1/messages",
      method: "POST",
      headers: { "content-type": "application/json" },
    })
    caller.on("error", () => {})
    caller.end(JSON.stringify({ model: "m", messages: [] }))
    await waitUntil(() => hop.isReceived(), "the stalling upstream call through serve")

    let exitCode: number | null = null
    const exited = new Promise<void>((resolveExit) => {
      child.once("exit", (code) => {
        exitCode = code
        resolveExit()
      })
    })
    child.kill("SIGTERM")
    await mustFinishWithin(exited, 2000, "squirrelevant serve SIGTERM exit")
    assert.equal(exitCode, 0)
    await waitUntil(() => hop.isClosed(), "upstream abort on SIGTERM")
  } finally {
    caller?.destroy()
    if (child.exitCode === null) child.kill("SIGKILL")
    await hop.close()
    rmSync(workDir, { recursive: true, force: true })
  }
})
