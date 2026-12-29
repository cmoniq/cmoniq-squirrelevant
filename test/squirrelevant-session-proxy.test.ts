/**
 * The session-start hook brings an unreachable proxy back through its service owner — SRQ-SRT-022, SRQ-RZL-015.
 */

import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test, type TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import type { SessionStartEvent } from "@cmoniq/cmoniq-ide-adapter"
import { createSquirrelevantTool } from "../src/ide-hook.js"
import { recordServiceOwner } from "../src/lifecycle/tools-registry.js"
import { configPath } from "../src/paths.js"
import { buildConfig } from "./helpers.js"

const SESSION_START: SessionStartEvent = {
  kind: "session.start",
  ide: "claude-code",
  sessionId: "ses-start",
  cwd: "/tmp",
  source: "startup",
}

/** The built command line that the unit of systemd runs. */
const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url))

/** A loopback port that nothing listens on. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

/** A machine of its own with a proxy configuration; the proxies a test starts end with the test. */
async function prepareMachine(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "squirrelevant-session-proxy-"))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SQUIRRELEVANT_HOME: home,
    CMON_LOG_DIR: join(home, "logs"),
    CMONIQ_TOOLS_FILE: join(home, "cmoniq-tools.json"),
  }
  const port = await freePort()
  const file = configPath(env)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(buildConfig({ port, storePath: join(home, "recall") })), "utf8")
  const children: ChildProcess[] = []
  const spawnImpl = ((command: string, args: readonly string[], options: object) => {
    const child = spawn(command, args, options)
    children.push(child)
    return child
  }) as typeof spawn
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue
      // startUnreachableProxy() unrefs the detached child; re-ref before awaiting exit
      // so Node 22's node:test does not drain the event loop mid-teardown.
      child.ref()
      const closed = new Promise((resolve) => child.once("exit", resolve))
      child.kill("SIGTERM")
      await closed
    }
    rmSync(home, { recursive: true, force: true })
  })
  return { env, file, port, children, spawnImpl }
}

async function answers(port: number): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${port}/health`)).ok
  } catch {
    return false
  }
}

test("TST-SRT-022: a Claude Code session start brings the unreachable proxy back before the hook ends", async (t) => {
  const { env, port, children, spawnImpl } = await prepareMachine(t)
  assert.equal(await answers(port), false)
  const tool = createSquirrelevantTool({ env, spawnImpl })

  assert.deepEqual(await tool.handle(SESSION_START), [])
  assert.equal(await answers(port), true, "the proxy answers when the hook ends")

  assert.deepEqual(await tool.handle(SESSION_START), [])
  assert.equal(children.length, 1, "a proxy that answers is not started again")
})

test("TST-SRT-022: two sessions that start together share one proxy", async (t) => {
  const { env, port, spawnImpl } = await prepareMachine(t)
  const tool = createSquirrelevantTool({ env, spawnImpl })
  assert.deepEqual(await Promise.all([tool.handle(SESSION_START), tool.handle(SESSION_START)]), [[], []])
  assert.equal(await answers(port), true)
})

test("TST-SRT-022: the hook starts no proxy for another IDE, a named address or a refused configuration", async (t) => {
  const { env, file, port, children, spawnImpl } = await prepareMachine(t)
  const named = { ...env, SQUIRRELEVANT_URL: `http://127.0.0.1:${port}` }
  await createSquirrelevantTool({ env, spawnImpl }).handle({ ...SESSION_START, ide: "opencode" })
  await createSquirrelevantTool({ env: named, spawnImpl }).handle(SESSION_START)
  writeFileSync(file, "{ broken", "utf8")
  await createSquirrelevantTool({ env, spawnImpl }).handle(SESSION_START)
  assert.equal(children.length, 0)
})

test("TST-SRT-022: a proxy that does not come up is named to the developer with the way out", async (t) => {
  const { env, port } = await prepareMachine(t)
  const spawnImpl = (() => spawn(process.execPath, ["-e", ""])) as unknown as typeof spawn
  const actions = await createSquirrelevantTool({ env, spawnImpl }).handle(SESSION_START)
  assert.equal(actions.length, 1)
  assert.equal(actions[0]?.kind, "say")
  const text = actions[0]?.kind === "say" ? actions[0].text : ""
  assert.match(text, new RegExp(`127\\.0\\.0\\.1:${port}`))
  assert.match(text, /squirrelevant serve/)
})

test("TST-RZL-015: the hook asks the recorded systemd unit for the proxy and starts none of its own", async (t) => {
  const { env, port, spawnImpl } = await prepareMachine(t)
  recordServiceOwner({ kind: "systemd-user", unit: "squirrelevant.service" }, env)
  const asked: string[][] = []
  // Stands in for systemd: the unit runs the same service command.
  const systemd = ((command: string, args: readonly string[], options: object) => {
    asked.push([command, ...args])
    return spawnImpl(process.execPath, [CLI, "serve", "--config", configPath(env)], options)
  }) as unknown as typeof spawn

  assert.deepEqual(await createSquirrelevantTool({ env, spawnImpl: systemd }).handle(SESSION_START), [])
  assert.deepEqual(asked, [["systemctl", "--user", "start", "squirrelevant.service"]])
  assert.equal(await answers(port), true)
})

test("TST-RZL-015: a unit that does not come up is named with the command of its supervisor", async (t) => {
  const { env } = await prepareMachine(t)
  recordServiceOwner({ kind: "systemd-user", unit: "squirrelevant.service" }, env)
  const spawnImpl = (() => spawn(process.execPath, ["-e", ""])) as unknown as typeof spawn
  const actions = await createSquirrelevantTool({ env, spawnImpl }).handle(SESSION_START)
  const text = actions[0]?.kind === "say" ? actions[0].text : ""
  assert.match(text, /systemctl --user start squirrelevant\.service/)
  assert.doesNotMatch(text, /squirrelevant serve/)
})
