/**
 * The refresh of the gateway and its removal — the tests of the rows SRQ-SRT-013, SRQ-SRT-014
 * and SRQ-SRT-015.
 *
 * The tests speak to the built command line as a developer does, on a machine of their own.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url))

interface Machine {
  readonly root: string
  readonly home: string
  readonly configPath: string
  readonly toolsPath: string
  readonly opencodePath: string
}

function makeMachine(): Machine {
  const root = mkdtempSync(join(tmpdir(), "squirrelevant-update-"))
  const home = join(root, "home")
  return {
    root,
    home,
    configPath: join(home, ".config", "squirrelevant", "config.json"),
    toolsPath: join(home, ".config", "cmoniq", "cmoniq-tools.json"),
    opencodePath: join(home, ".config", "opencode", "opencode.json"),
  }
}

function runCli(args: readonly string[], machine: Machine): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: {
        PATH: process.env["PATH"] ?? "",
        HOME: machine.home,
        XDG_CONFIG_HOME: join(machine.home, ".config"),
        XDG_STATE_HOME: join(machine.home, ".local", "state"),
        CMONIQ_TOOLS_FILE: machine.toolsPath,
        SQUIRRELEVANT_CONFIG: machine.configPath,
        CMON_LOG_DIR: join(machine.root, "logs"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8") })
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8") })
    child.on("error", reject)
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }))
  })
}

test("WF-SRT-02: squirrelevant update refuses before init and refreshes routing while keeping user config after init", async () => {
  const machine = makeMachine()
  try {
    const beforeInit = await runCli(["update", "--json"], machine)
    assert.equal(beforeInit.code, 1)
    assert.match(beforeInit.stderr, /squirrelevant init --yes/)

    mkdirSync(dirname(machine.opencodePath), { recursive: true })
    writeFileSync(
      machine.opencodePath,
      JSON.stringify({ providers: { openrouter: { options: { baseURL: "https://openrouter.ai/api/v1" } } } }, null, 2),
      "utf8",
    )

    const init = await runCli(["init", "--yes", "--json"], machine)
    assert.equal(init.code, 0, init.stderr)

    const tuned = JSON.parse(readFileSync(machine.configPath, "utf8")) as Record<string, unknown>
    tuned["switch"] = false
    writeFileSync(machine.configPath, `${JSON.stringify(tuned, null, 2)}\n`, "utf8")

    const update = await runCli(["update", "--json"], machine)
    assert.equal(update.code, 0, update.stderr)
    const payload = JSON.parse(update.stdout) as { command: string; ok: boolean; configPath: string }
    assert.equal(payload.command, "update")
    assert.equal(payload.ok, true)
    assert.equal(payload.configPath, machine.configPath)

    const afterUpdate = JSON.parse(readFileSync(machine.configPath, "utf8")) as { switch: boolean; storePath: string }
    assert.equal(afterUpdate.switch, false, "update must preserve user-tuned config")

    mkdirSync(afterUpdate.storePath, { recursive: true })
    writeFileSync(join(afterUpdate.storePath, "sample.json"), "{}\n", "utf8")

    const retiredFlag = await runCli(["uninstall", "--remove-config"], machine)
    assert.equal(retiredFlag.code, 2, "--remove-config must be retired and refused")

    const purged = await runCli(["uninstall", "--purge", "--json"], machine)
    assert.equal(purged.code, 0, purged.stderr)
    const purgePayload = JSON.parse(purged.stdout) as { configRemoved: boolean; storeRemoved: boolean }
    assert.equal(purgePayload.configRemoved, true)
    assert.equal(purgePayload.storeRemoved, true)
    assert.equal(existsSync(machine.configPath), false)
    assert.equal(existsSync(afterUpdate.storePath), false)
  } finally {
    rmSync(machine.root, { recursive: true, force: true })
  }
})
