import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { runCli } from "./helpers.js"

/**
 * SRQ-SRT-013: the address of the gateway lands where Claude Code reads it, whatever settings
 * the machine starts with, and the uninstall leaves the settings byte for byte as they were.
 *
 * The lifecycle tests start with settings that hold an address already. These start without one,
 * as the machine of a new user does.
 */
const SETTINGS_WITHOUT_ADDRESS = [
  "{}\n",
  '{\n  "theme": "dark"\n}\n',
  '{\n  "env": {}\n}\n',
  '{\n  "env": {\n    "OTHER": "1"\n  },\n  "theme": "dark"\n}\n',
]

/** The address of the gateway on its default port. */
const GATEWAY_ADDRESS = "http://127.0.0.1:8792"

for (const before of SETTINGS_WITHOUT_ADDRESS) {
  test(`TST-SRT-013: the address lands where Claude Code reads it, starting from ${JSON.stringify(JSON.parse(before))}`, async () => {
    const root = mkdtempSync(join(tmpdir(), "squirrelevant-claude-address-"))
    const settings = join(root, ".claude", "settings.json")
    mkdirSync(join(root, ".claude"))
    writeFileSync(settings, before, "utf8")
    const environment = {
      SQUIRRELEVANT_HOME: root,
      CMONIQ_TOOLS_FILE: join(root, ".config", "cmoniq", "cmoniq-tools.json"),
      ANTHROPIC_BASE_URL: "",
      OPENAI_BASE_URL: "",
    }

    const installed = await runCli(["init", "--yes"], environment)
    assert.equal(installed.code, 0, installed.stderr)
    const start = JSON.parse(before) as { env?: Record<string, string> }
    assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), {
      ...start,
      env: { ...start.env, ANTHROPIC_BASE_URL: GATEWAY_ADDRESS },
    })

    const removed = await runCli(["uninstall"], environment)
    assert.equal(removed.code, 0, removed.stderr)
    assert.equal(readFileSync(settings, "utf8"), before)
  })
}
