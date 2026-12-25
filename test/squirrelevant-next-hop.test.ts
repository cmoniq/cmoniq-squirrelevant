import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import { createServer as createHttp2Server, type ServerHttp2Stream } from "node:http2"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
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
