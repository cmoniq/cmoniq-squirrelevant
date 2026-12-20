import { test } from "node:test"
import { SquirrelevantServer } from "../src/server.js"
import { buildConfig, callGateway, startFakeNextHop } from "./helpers.js"

/**
 * The standalone rules in the gateway — the end-to-end proof of the row SRQ-SRT-012.
 *
 * The test carries a recorded call: the next hop is a local server that answers with an empty
 * body, and no key of a machine is used.
 */

/** The file the call of the test reads. */
const FILE = "/tmp/a-file.ts"

/** A call that reads a file twice. */
function callWithReads(): string {
  return JSON.stringify({
    model: "m",
    messages: [
      { role: "user", content: "read the file" },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "toolu_first", name: "Read", input: { file_path: FILE, offset: 1, limit: 10 } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_first", content: [{ type: "text", text: "the first read" }] },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "toolu_second", name: "Read", input: { file_path: FILE, offset: 1, limit: 10 } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_second", content: [{ type: "text", text: "the second read" }] },
        ],
      },
    ],
  })
}

test("TST-SRT-012: the gateway cuts the read that a later read made out of date", async () => {
  const hop = await startFakeNextHop(() => ({ body: "{}" }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        switch: true,
        standalone: {
          duplicateFileReads: { enabled: true },
          bulkyToolOutputs: { enabled: false, minBytes: 2048, minAgeTurns: 3 },
        },
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
  })
  const port = await gateway.listen(0)

  await callGateway(port, "/v1/messages", callWithReads())

  const seen = hop.calls[0]?.body.toString("utf8") ?? ""
  if (seen.includes("the first read")) {
    throw new Error("the gateway forwarded the read that a later read made out of date")
  }
  if (!seen.includes("squirrelevant has cut the tool result")) {
    throw new Error("the gateway forwarded no note")
  }
  if (!seen.includes("the second read")) {
    throw new Error("the gateway forwarded no newest read")
  }

  await gateway.close()
  await hop.close()
})

test("the gateway leaves the context alone while the rules are off", async () => {
  const hop = await startFakeNextHop(() => ({ body: "{}" }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        switch: true,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
  })
  const port = await gateway.listen(0)

  await callGateway(port, "/v1/messages", callWithReads())

  const seen = hop.calls[0]?.body.toString("utf8") ?? ""
  if (!seen.includes("the first read")) {
    throw new Error("the gateway cut a read while the rules were off")
  }

  await gateway.close()
  await hop.close()
})
