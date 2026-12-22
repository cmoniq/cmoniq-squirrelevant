import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { after, test } from "node:test"
import { ConfigHolder } from "../src/config.js"
import { closeLogger, createSquirrelevantLogger, setLogger } from "../src/logging/logger.js"
import { SquirrelevantServer } from "../src/server.js"
import {
  CALLER_KEY,
  archiveLines,
  buildConfig,
  countCalls,
  callGateway,
  startFakeNextHop,
  useQuietLogger,
  waitFor,
  writeConfigFile,
  type FakeNextHop,
} from "./helpers.js"

/**
 * The gateway of squirrelevant — the tests of the rows SRQ-SRT-008 and SRQ-SRT-009.
 *
 * The tests speak to a fake next hop, never to a provider: no key of a machine is used and
 * no model call is made.
 */

const here = dirname(fileURLToPath(import.meta.url))
const cliEntry = join(here, "..", "src", "cli.js")
const unitScript = join(here, "..", "..", "scripts", "install_systemd_unit.sh")

after(async () => {
  for (const child of children) child.kill("SIGTERM")
  for (const gateway of gateways) await gateway.close()
})

/** The processes of the tests, so that they are stopped when the tests are done. */
const children: ChildProcessWithoutNullStreams[] = []

/** The gateways of the tests, so that they are closed when the tests are done. */
const gateways: SquirrelevantServer[] = []

test("TST-SRT-008: every protocol reaches the next hop of its configuration, answered unchanged", async () => {
  const chatHop = await startFakeNextHop(() => ({
    body: JSON.stringify({ answer: "of the chat hop" }),
    headers: { "content-type": "application/json" },
  }))
  const messagesHop = await startFakeNextHop(() => ({
    body: JSON.stringify({ answer: "of the messages hop" }),
    headers: { "content-type": "application/json" },
  }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${chatHop.port}`,
          "/v1/messages": `http://127.0.0.1:${messagesHop.port}`,
        },
      }),
  })
  const port = await gateway.listen(0)

  const chat = await callGateway(port, "/v1/chat/completions", JSON.stringify({ model: "m" }))
  if (chat.status !== 200) throw new Error(`the chat call was answered with ${chat.status}`)
  if (chat.text !== JSON.stringify({ answer: "of the chat hop" })) {
    throw new Error(`the chat answer changed: ${chat.text}`)
  }
  if (countCalls(chatHop.calls) !== 1) throw new Error("the chat call did not reach the chat hop")
  if (countCalls(messagesHop.calls) !== 0) throw new Error("the chat call reached the messages hop")
  if (chatHop.calls[0]?.url !== "/v1/chat/completions") {
    throw new Error(`the chat hop saw the path ${chatHop.calls[0]?.url}`)
  }

  const messages = await callGateway(port, "/v1/messages", JSON.stringify({ model: "m" }))
  if (messages.status !== 200) throw new Error(`the messages call was answered with ${messages.status}`)
  if (messages.text !== JSON.stringify({ answer: "of the messages hop" })) {
    throw new Error(`the messages answer changed: ${messages.text}`)
  }
  if (countCalls(messagesHop.calls) !== 1) throw new Error("the messages call did not reach the messages hop")
  if (countCalls(chatHop.calls) !== 1) throw new Error("the messages call reached the chat hop")
  if (messagesHop.calls[0]?.url !== "/v1/messages") {
    throw new Error(`the messages hop saw the path ${messagesHop.calls[0]?.url}`)
  }

  await gateway.close()
  await chatHop.close()
  await messagesHop.close()
})

test("TST-SRT-008: a streamed answer of the next hop reaches the caller as a stream", async () => {
  const hop = await startFakeNextHop(() => ({
    headers: { "content-type": "text/event-stream" },
    chunks: ["data: one\n\n", "data: two\n\n", "data: [DONE]\n\n"],
  }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
  })
  const port = await gateway.listen(0)

  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "m", stream: true }),
  })
  if (!response.body) throw new Error("the answer of the gateway is not a stream")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let seen = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    seen += decoder.decode(value, { stream: true })
  }
  if (seen !== "data: one\n\ndata: two\n\ndata: [DONE]\n\n") {
    throw new Error(`the stream of the caller changed: ${JSON.stringify(seen)}`)
  }
  if (response.headers.get("content-type") !== "text/event-stream") {
    throw new Error(`the type of the answer changed: ${response.headers.get("content-type")}`)
  }

  await gateway.close()
  await hop.close()
})

test("TST-SRT-009: with the switch off the call passes byte for byte", async () => {
  const hop = await startFakeNextHop(() => ({ body: "{}" }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
  })
  const port = await gateway.listen(0)

  const body = '{ "model" : "m", "messages" : [ 1 , 2 ] }'
  await callGateway(port, "/v1/chat/completions", body)
  const seen = hop.calls[0]?.body.toString("utf8")
  if (seen !== body) throw new Error(`the body of the call changed: ${seen}`)

  await gateway.close()
  await hop.close()
})

test("TST-SRT-009: the switch is read from the configuration file only", async () => {
  const hop = await startFakeNextHop(() => ({ body: "{}" }))
  const hops = {
    "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
    "/v1/messages": `http://127.0.0.1:${hop.port}`,
  }
  const configPath = writeConfigFile("switch-off.json", buildConfig({ nextHops: hops }))
  const holder = new ConfigHolder(configPath, buildConfig({ nextHops: hops }))
  const gateway = new SquirrelevantServer({ config: () => holder.config })
  try {
    const port = await gateway.listen(0)
    holder.start(() => undefined)

    const body = '{ "model" : "m" }'
    await callGateway(port, "/v1/chat/completions", body)
    if (hop.calls[0]?.body.toString("utf8") !== body) {
      throw new Error("the call did not pass byte for byte with the switch off")
    }

    writeConfigFile("switch-off.json", buildConfig({ switch: true, nextHops: hops }))
    await waitFor(() => holder.config.switch === true)

    await callGateway(port, "/v1/chat/completions", body)
    const afterSwitch = hop.calls[1]?.body.toString("utf8")
    if (afterSwitch === body) throw new Error("the switch of the file did not reach the gateway")
    if (afterSwitch !== JSON.stringify(JSON.parse(body))) {
      throw new Error(`the body was not controlled: ${afterSwitch}`)
    }
  } finally {
    holder.stop()
    await gateway.close()
    await hop.close()
  }
})

test("the key of the caller reaches the next hop and nowhere else", async () => {
  const hop = await startFakeNextHop(() => ({ body: "{}" }))
  const configPath = writeConfigFile(
    "caller-key.json",
    buildConfig({
      nextHops: {
        "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
        "/v1/messages": `http://127.0.0.1:${hop.port}`,
      },
    }),
  )
  const child = spawn(process.execPath, [cliEntry, "serve", "--config", configPath], {
    env: { ...process.env, SQUIRRELEVANT_SWITCH: "true" },
  })
  children.push(child)
  let output = ""
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8")
  })
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8")
  })
  await waitFor(() => /squirrelevant listens on 127\.0\.0\.1:\d+/.test(output))
  const port = Number(/squirrelevant listens on 127\.0\.0\.1:(\d+)/.exec(output)?.[1])

  const body = '{ "model" : "m" }'
  await callGateway(port, "/v1/chat/completions", body, {
    "x-api-key": CALLER_KEY,
    authorization: `Bearer ${CALLER_KEY}`,
  })

  const headers = hop.calls[0]?.headers
  if (headers?.["x-api-key"] !== CALLER_KEY) {
    throw new Error(`the key of the caller did not reach the next hop: ${String(headers?.["x-api-key"])}`)
  }
  if (output.includes(CALLER_KEY)) {
    throw new Error("the key of the caller was printed by the gateway")
  }
  if (hop.calls[0]?.body.toString("utf8") !== body) {
    throw new Error("the switch was read from the environment and not from the configuration")
  }

  child.kill("SIGTERM")
  await hop.close()
})

test("a gateway stopped by SIGTERM ends its run with the exit code 0", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "squirrelevant-stop-"))
  try {
    const configPath = writeConfigFile("stop.json", buildConfig({}))
    const child = spawn(process.execPath, [cliEntry, "serve", "--config", configPath], {
      env: { ...process.env, CMON_LOG_DIR: logDir },
    })
    children.push(child)
    let output = ""
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8")
    })
    await waitFor(() => /squirrelevant listens on 127\.0\.0\.1:\d+/.test(output))
    const exited = new Promise((resolve) => child.once("exit", resolve))
    child.kill("SIGTERM")
    await exited

    const archives = readdirSync(logDir).filter((name) => name.endsWith(".log") && !name.endsWith("_csummary.log"))
    const lines = archives.flatMap((name) => readFileSync(join(logDir, name), "utf8").split("\n"))
    const end = lines.find((line) => line.includes("event=squirrelevant.run.finished"))
    if (!end?.includes("exit_code=0")) throw new Error(`the end line does not carry exit_code=0: ${String(end)}`)
  } finally {
    rmSync(logDir, { recursive: true, force: true })
  }
})

test("the unit of the service runs the gateway and carries no key", () => {
  const unit = readFileSync(unitScript, "utf8")
  if (!unit.includes("systemctl --user")) {
    throw new Error("the unit of the service is not a unit of the user session")
  }
  if (unit.includes("SIMON_SECRETS_DIR")) {
    throw new Error("the unit of the service carries a secrets store")
  }
  const script = unit
  if (!script.includes("ExecStart=%s %s serve --config %s")) {
    throw new Error("the unit does not start the gateway with its configuration")
  }
})

test("TST-SRT-008: named upstream prefixes route to their upstream while stripping the prefix", async () => {
  const anthropicHop = await startFakeNextHop(() => ({
    body: JSON.stringify({ answer: "anthropic" }),
    headers: { "content-type": "application/json" },
  }))
  const minimaxHop = await startFakeNextHop(() => ({
    body: JSON.stringify({ answer: "minimax" }),
    headers: { "content-type": "application/json" },
  }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${minimaxHop.port}`,
          "/v1/messages": `http://127.0.0.1:${minimaxHop.port}`,
        },
        upstreams: {
          anthropic: `http://127.0.0.1:${anthropicHop.port}`,
        },
      }),
  })
  const port = await gateway.listen(0)

  const anth = await callGateway(port, "/anthropic/v1/messages", JSON.stringify({ model: "claude" }))
  if (anth.status !== 200) throw new Error(`anthropic call answered with ${anth.status}`)
  if (anth.text !== JSON.stringify({ answer: "anthropic" })) {
    throw new Error(`anthropic answer changed: ${anth.text}`)
  }
  if (anthropicHop.calls[0]?.url !== "/v1/messages") {
    throw new Error(`anthropic hop saw ${anthropicHop.calls[0]?.url}`)
  }

  const unknown = await callGateway(port, "/unknown/v1/messages", JSON.stringify({ model: "x" }))
  if (unknown.status !== 404) throw new Error(`unknown upstream answered with ${unknown.status}`)

  await gateway.close()
  await anthropicHop.close()
  await minimaxHop.close()
})

test("GET /health answers 200 ok JSON without writing a WARN refusal, and non-GET is 405", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-health-"))
  const gateway = new SquirrelevantServer({
    config: () => buildConfig({ switch: true }),
    // The registry of the machine is never read by a test: the tools file of the test is the
    // one the toggle looks at, and it names no tool that is turned off.
    env: { CMONIQ_TOOLS_FILE: join(dir, "cmoniq-tools.json") },
  })
  const port = await gateway.listen(0)
  try {
    setLogger(createSquirrelevantLogger({ dir, env: {} }))
    const ok = await fetch(`http://127.0.0.1:${port}/health`)
    if (ok.status !== 200) throw new Error(`GET /health answered with ${ok.status}`)
    const body = (await ok.json()) as {
      ok?: boolean
      status?: string
      service?: string
      switched?: boolean
      uptimeSeconds?: number
    }
    if (body.ok !== true || body.status !== "ok" || body.service !== "squirrelevant") {
      throw new Error(`unexpected /health payload: ${JSON.stringify(body)}`)
    }
    if (body.switched !== true || typeof body.uptimeSeconds !== "number") {
      throw new Error(`missing switch or uptime in /health payload: ${JSON.stringify(body)}`)
    }

    // The probe is not a model call: the archive of the run holds no line for it.
    const afterProbe = archiveLines(dir).join("\n")
    if (afterProbe.includes("| WARN")) {
      throw new Error(`the probe of the gateway wrote a warning: ${afterProbe}`)
    }
    if (afterProbe.includes("event=squirrelevant.call.")) {
      throw new Error(`the probe of the gateway wrote the outcome of a model call: ${afterProbe}`)
    }

    const post = await fetch(`http://127.0.0.1:${port}/health`, { method: "POST" })
    if (post.status !== 405) throw new Error(`POST /health answered with ${post.status}`)

    // The refusal of another method is a line of the archive of the run: the archive is
    // written, so the silence of the probe above is the silence of the probe and not the
    // silence of a logger that writes nothing.
    const afterRefusal = archiveLines(dir).join("\n")
    if (!afterRefusal.includes("event=squirrelevant.health.refused")) {
      throw new Error(`the refusal of the probe is not in the archive: ${afterRefusal}`)
    }
    if (afterRefusal.includes("| WARN")) {
      throw new Error(`the probe of the gateway wrote a warning: ${afterRefusal}`)
    }
    if (afterRefusal.includes("event=squirrelevant.call.")) {
      throw new Error(`the probe of the gateway wrote the outcome of a model call: ${afterRefusal}`)
    }
  } finally {
    closeLogger()
    useQuietLogger()
    await gateway.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
