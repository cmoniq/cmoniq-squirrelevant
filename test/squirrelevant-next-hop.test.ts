import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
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
