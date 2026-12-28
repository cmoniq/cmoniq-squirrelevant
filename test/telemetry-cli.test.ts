import { readServiceOwner, recordServiceOwner } from "../src/lifecycle/tools-registry.js"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
  cmoniqToolsPath,
  readCmoniqToolsRegistry,
  readUsageState,
  resolveTelemetryConfig,
  telemetryUsageStatePath,
  type TelemetryFetch,
} from "@cmoniq/cmoniq-config"
import { runDoctor } from "../src/lifecycle/doctor.js"
import { runInit } from "../src/lifecycle/init.js"
import { pushSquirrelevantRizzplay, requireSquirrelevantDeckFolder } from "../src/lifecycle/skills.js"
import {
  maybeDispatchSquirrelevantDailyPulse,
  maybeDispatchSquirrelevantUninstallPulse,
  recordSquirrelevantUsage,
  runSquirrelevantFeedbackCommand,
  runSquirrelevantTelemetryCommand,
} from "../src/lifecycle/telemetry.js"
import { runUninstall } from "../src/lifecycle/uninstall.js"
import { runUpdate } from "../src/lifecycle/update.js"

function captureStdout(fn: () => number | Promise<number>): Promise<{ code: number; stdout: string }> {
  let stdout = ""
  const orig = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    return true
  }) as typeof process.stdout.write
  return Promise.resolve()
    .then(fn)
    .then((code) => ({ code, stdout }))
    .finally(() => {
      process.stdout.write = orig
    })
}

test("squirrelevant pushFunction (SRQ-SRT-017) and telemetry/feedback CLI (SRQ-SRT-018)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-telemetry-"))
  const saved: Record<string, string | undefined> = {
    HOME: process.env.HOME,
    SQUIRRELEVANT_HOME: process.env.SQUIRRELEVANT_HOME,
    CMONIQ_TOOLS_FILE: process.env.CMONIQ_TOOLS_FILE,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
  }
  const env: NodeJS.ProcessEnv = {
    HOME: dir,
    SQUIRRELEVANT_HOME: dir,
    CMONIQ_TOOLS_FILE: join(dir, ".config", "cmoniq", "cmoniq-tools.json"),
    XDG_CONFIG_HOME: join(dir, ".config"),
    XDG_STATE_HOME: join(dir, ".local", "state"),
    XDG_CACHE_HOME: join(dir, ".cache"),
  }
  Object.assign(process.env, env)
  const cfgPath = join(dir, ".config", "squirrelevant", "config.json")
  try {
    const init = runInit({ configPath: cfgPath, ide: "none", yes: true, force: false })
    assert.equal(init.ok, true)
    const entry = readCmoniqToolsRegistry(cmoniqToolsPath(env)).tools.squirrelevant
    assert.ok(entry?.rizzdeck?.endsWith("/rizzdeck"))
    assert.equal(entry?.pushFunction?.push, "pushSquirrelevantRizzplay")
    assert.deepEqual(entry?.serviceOwner, { kind: "tool" }, "init names the owner of the service")
    const unitOwner = { kind: "systemd-user", unit: "squirrelevant.service" } as const
    recordServiceOwner(unitOwner, env)
    assert.equal(runInit({ configPath: cfgPath, ide: "none", yes: true, force: false }).ok, true)
    assert.deepEqual(readServiceOwner(env), unitOwner, "a repeated init keeps the recorded unit")
    assert.ok(entry?.pushFunction?.entry.endsWith("/dist/src/lifecycle/skills.js"))
    assert.throws(
      () => requireSquirrelevantDeckFolder(dir),
      /bundled rizzdeck of squirrelevant is missing/,
      "missing bundled rizzdeck must fail loudly instead of silently omitting pushFunction",
    )

    const pushed = pushSquirrelevantRizzplay({ env })
    assert.ok(pushed.files.length >= 1)

    const upd = runUpdate({ configPath: cfgPath, ide: "none" })
    assert.equal(upd.ok, true)
    assert.equal(readCmoniqToolsRegistry(cmoniqToolsPath(env)).tools.squirrelevant?.pushFunction?.push, "pushSquirrelevantRizzplay")

    const docBefore = await runDoctor({ configPath: cfgPath })
    assert.deepEqual(docBefore.telemetry, { dailyPulse: false, checkIns: true })

    let hits = 0
    const fetchImpl: TelemetryFetch = async () => {
      hits += 1
      return new Response(JSON.stringify({ ok: true, recorded: true }), { status: 201 })
    }
    assert.equal((await maybeDispatchSquirrelevantDailyPulse({ env, fetchImpl })).sent, false)
    assert.equal((await maybeDispatchSquirrelevantUninstallPulse({ env, fetchImpl })).sent, false)
    assert.equal(hits, 0)

    const preview = await captureStdout(() => runSquirrelevantTelemetryCommand(["preview", "--json"], { env }))
    assert.equal(preview.code, 0)
    assert.ok(JSON.parse(preview.stdout).tools.squirrelevant)

    assert.equal((await captureStdout(() => runSquirrelevantTelemetryCommand(["enable", "--json"], { env }))).code, 0)
    assert.equal((await runDoctor({ configPath: cfgPath })).telemetry.dailyPulse, true)

    assert.equal((await maybeDispatchSquirrelevantDailyPulse({ env, now: "2026-12-23T12:00:00Z", fetchImpl })).sent, true)
    assert.equal(hits, 1)

    recordSquirrelevantUsage({ env, now: "2026-12-23T12:00:00Z", runs: 2, errors: 0 })
    assert.equal(readUsageState(telemetryUsageStatePath(env)).days["2026-12-23"]?.runs, 2)

    const email = ["proxy", "example.com"].join("@")
    const dry = await captureStdout(() =>
      runSquirrelevantFeedbackCommand(
        ["--origin", "agent_assisted", "--category", "cli_error", "--summary", `Check ${email}`, "--json"],
        { env, fetchImpl },
      ),
    )
    assert.equal(dry.code, 0)
    assert.equal(hits, 1)
    assert.equal(JSON.parse(dry.stdout).payload.summary.includes(email), false)

    const sent = await captureStdout(() =>
      runSquirrelevantFeedbackCommand(["--rating", "5", "--category", "praise", "--summary", "Fast", "--send", "--json"], { env, fetchImpl }),
    )
    assert.equal(sent.code, 0)
    assert.equal(hits, 2)

    assert.equal((await maybeDispatchSquirrelevantUninstallPulse({ env, now: "2026-12-23T14:00:00Z", fetchImpl })).sent, true)
    assert.equal(hits, 3)

    const un = runUninstall({ configPath: cfgPath, purge: true })
    assert.equal(un.ok, true)
    assert.equal(resolveTelemetryConfig(readCmoniqToolsRegistry(cmoniqToolsPath(env))).installId, null)
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
