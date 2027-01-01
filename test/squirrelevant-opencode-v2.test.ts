import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { runCli } from "./helpers.js"

/**
 * The providers of OpenCode V2 — the tests of the rows SRQ-SRT-013, SRQ-SRT-014 and SRQ-SRT-015.
 *
 * OpenCode V2 names its providers in the plural, and the gateway has to read that shape and
 * leave every other key of the file of the machine as it was.
 */

const OPENCODE_V2_BEFORE = [
  "{",
  '  "model": "openrouter/minimax/minimax-m3.1-flash",',
  '  "snapshots": true,',
  '  "providers": {',
  '    "openrouter": {',
  '      "settings": {',
  '        "baseURL": "https://openrouter.ai/api/v1",',
  '        "timeout": 600000',
  "      }",
  "    }",
  "  }",
  "}",
  "",
].join("\n")

function buildV2Machine() {
  const root = mkdtempSync(join(tmpdir(), "squirrelevant-opencode-v2-"))
  const opencode = join(root, ".config", "opencode", "opencode.json")
  const registry = join(root, ".config", "cmoniq", "cmoniq-tools.json")
  const config = join(root, ".config", "squirrelevant", "config.json")
  mkdirSync(join(root, ".config", "opencode"), { recursive: true })
  mkdirSync(join(root, ".config", "cmoniq"), { recursive: true })
  writeFileSync(opencode, OPENCODE_V2_BEFORE, "utf8")
  writeFileSync(registry, '{"version": 1, "tools": {}}\n', "utf8")
  const env: Record<string, string> = {
    SQUIRRELEVANT_HOME: root,
    CMONIQ_TOOLS_FILE: registry,
    ANTHROPIC_BASE_URL: "",
    OPENAI_BASE_URL: "",
  }
  return { root, opencode, registry, config, env, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test("TST-SRT-013/014/015: init, doctor, and uninstall handle OpenCode V2 providers (plural)", async () => {
  const machine = buildV2Machine()
  try {
    const init = await runCli(["init", "--yes", "--ide", "opencode", "--json"], machine.env)
    assert.equal(init.code, 0, init.stderr)

    const config = JSON.parse(readFileSync(machine.config, "utf8")) as { upstreams: Record<string, string> }
    assert.equal(config.upstreams["openrouter"], "https://openrouter.ai/api")

    const patched = JSON.parse(readFileSync(machine.opencode, "utf8")) as {
      model: string
      snapshots: boolean
      providers: { openrouter: { settings: { baseURL: string; timeout: number } } }
    }
    assert.equal(patched.providers.openrouter.settings.baseURL, "http://127.0.0.1:8792/openrouter/v1")
    assert.equal(patched.providers.openrouter.settings.timeout, 600000)
    assert.equal(patched.model, "openrouter/minimax/minimax-m3.1-flash")
    assert.equal(patched.snapshots, true)

    const doctor = await runCli(["doctor", "--json"], machine.env)
    const doctorDoc = JSON.parse(doctor.stdout) as { checks: { name: string; ok: boolean; detail: string }[] }
    const routing = doctorDoc.checks.find((check) => check.name === "ide routing")
    assert.ok(routing, "doctor should check ide routing")
    assert.equal(routing.ok, true, routing.detail)
    assert.match(routing.detail, /opencode/)

    const uninstall = await runCli(["uninstall", "--json"], machine.env)
    assert.equal(uninstall.code, 0, uninstall.stderr)
    assert.equal(readFileSync(machine.opencode, "utf8"), OPENCODE_V2_BEFORE)
  } finally {
    machine.cleanup()
  }
})

/** The check of the routing that the doctor reports for an OpenCode provider with this address. */
async function routingCheckOf(baseURL: string, endpoint: Record<string, string>) {
  const machine = buildV2Machine()
  try {
    const init = await runCli(["init", "--yes", "--ide", "opencode", "--json"], machine.env)
    assert.equal(init.code, 0, init.stderr)
    const settings = JSON.parse(readFileSync(machine.opencode, "utf8")) as {
      providers: { openrouter: { settings: { baseURL: string } } }
    }
    settings.providers.openrouter.settings.baseURL = baseURL
    writeFileSync(machine.opencode, JSON.stringify(settings, undefined, 2), "utf8")
    const doctor = await runCli(["doctor", "--json"], { ...machine.env, ...endpoint })
    const document = JSON.parse(doctor.stdout) as {
      checks: { name: string; ok: boolean; detail: string; remediation?: string }[]
    }
    const routing = document.checks.find((check) => check.name === "ide routing")
    assert.ok(routing, "doctor should check ide routing")
    return routing
  } finally {
    machine.cleanup()
  }
}

test("TST-SRT-015, WF-SRT-02: doctor accepts an address that names the gateway through an environment variable", async () => {
  const routing = await routingCheckOf("{env:GATEWAY_OF_THE_TEST}/openrouter/v1", {
    GATEWAY_OF_THE_TEST: "http://127.0.0.1:8792",
  })
  assert.equal(routing.ok, true, routing.detail)
})

test("TST-SRT-015, WF-SRT-02: doctor fails an address that leads elsewhere, with a way out that keeps the configuration", async () => {
  for (const [endpoint, shown] of [
    [{ GATEWAY_OF_THE_TEST: "http://127.0.0.1:9999" }, /http:\/\/127\.0\.0\.1:9999\/openrouter\/v1/],
    [{ GATEWAY_OF_THE_TEST: "" }, /\{env:GATEWAY_OF_THE_TEST\}/],
  ] as const) {
    const routing = await routingCheckOf("{env:GATEWAY_OF_THE_TEST}/openrouter/v1", endpoint)
    assert.equal(routing.ok, false, routing.detail)
    assert.match(routing.detail, shown)
    assert.equal(routing.remediation, "squirrelevant update")
  }
})
