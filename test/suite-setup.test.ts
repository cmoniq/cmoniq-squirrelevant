/**
 * Suite-level environment isolation (`test/suite-setup.ts`).
 *
 * Proves that a squirrelevant test run clears ambient gateway and upstream variables
 * (`SQUIRRELEVANT_URL`, `SQUIRRELEVANT_CONFIG`, `SQUIRRELEVANT_HOME`, `SQUIRRELEVANT_PORT`,
 * `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`) before any test runs, while explicit overrides still
 * take effect.
 */
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { promisify } from "node:util"
import { resolveGatewayUrl } from "../src/ide-hook.js"
import { MACHINE_SERVICE_ENV } from "./suite-setup.js"

const execFileAsync = promisify(execFile)

test("the running test process starts without ambient gateway or upstream variables", () => {
  for (const name of MACHINE_SERVICE_ENV) {
    assert.equal(process.env[name], undefined, `${name} must be cleared before tests run`)
  }
})

test("suite-setup strips poisoned gateway and upstream variables before a test runs", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "squirrelevant-suite-setup-test-"))
  try {
    const poisonedEnv: NodeJS.ProcessEnv = { ...process.env }
    for (const name of MACHINE_SERVICE_ENV) {
      poisonedEnv[name] = `http://service.example.invalid/${name.toLowerCase()}`
    }
    poisonedEnv.SQUIRRELEVANT_URL = "http://127.0.0.1:49999"
    poisonedEnv.SQUIRRELEVANT_CONFIG = join(scratch, "poisoned-config.json")
    poisonedEnv.ANTHROPIC_BASE_URL = "http://127.0.0.1:49998/anthropic"
    poisonedEnv.OPENAI_BASE_URL = "http://127.0.0.1:49997/v1"

    const suiteSetupUrl = new URL("./suite-setup.js", import.meta.url).href
    const ideHookUrl = new URL("../src/ide-hook.js", import.meta.url).href
    const probeOutputPath = join(scratch, "probe-result.json")

    const probeScript = `
      import { writeFileSync } from "node:fs"
      const [probeOutputPath, suiteSetupUrl, ideHookUrl] = process.argv.slice(1)
      const { MACHINE_SERVICE_ENV } = await import(suiteSetupUrl)
      const { resolveGatewayUrl } = await import(ideHookUrl)

      const remainingEnv = MACHINE_SERVICE_ENV.filter((name) => process.env[name] !== undefined)
      const resolvedUrl = resolveGatewayUrl({})
      writeFileSync(probeOutputPath, JSON.stringify({ remainingEnv, resolvedUrl }))
    `

    await execFileAsync(
      process.execPath,
      [
        "--import",
        suiteSetupUrl,
        "--input-type=module",
        "-e",
        probeScript,
        probeOutputPath,
        suiteSetupUrl,
        ideHookUrl,
      ],
      { env: poisonedEnv, encoding: "utf8" },
    )

    const result = JSON.parse(readFileSync(probeOutputPath, "utf8")) as {
      remainingEnv: string[]
      resolvedUrl: string
    }
    assert.deepEqual(result.remainingEnv, [], "every ambient gateway/upstream variable must be removed")
    assert.notEqual(result.resolvedUrl, "http://127.0.0.1:49999", "resolveGatewayUrl must ignore outer shell SQUIRRELEVANT_URL")

    // Product code still honors an explicitly passed SQUIRRELEVANT_URL.
    assert.equal(resolveGatewayUrl({ env: { SQUIRRELEVANT_URL: "http://127.0.0.1:18792" } }), "http://127.0.0.1:18792")
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
