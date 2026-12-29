import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { backupPathFor } from "../src/lifecycle/upstream-backup.js"
import { expandHomePath } from "../src/paths.js"
import { runCli } from "./helpers.js"

/**
 * Verifies cross-platform path resolution for `backupPathFor` and `expandHomePath`, plus
 * `init --yes` and `uninstall` across different working directories (`SRQ-SRT-013`,
 * `SRQ-SRT-014`).
 */

const CLAUDE_BEFORE = [
  "{",
  '  "theme": "dark",',
  '  "env": {',
  '    "ANTHROPIC_BASE_URL": "https://proxy.example.com"',
  "  }",
  "}",
  "",
].join("\n")

const OPENCODE_BEFORE = [
  "{",
  '  "model": "some/model",',
  '  "provider": {',
  '    "openrouter": {',
  '      "settings": {',
  '        "baseURL": "https://openrouter.ai/api/v1"',
  "      }",
  "    }",
  "  }",
  "}",
  "",
].join("\n")

test("backupPathFor places upstream-backup.json beside config.json for Windows and POSIX paths", () => {
  assert.equal(
    backupPathFor("C:\\Users\\alice\\.config\\squirrelevant\\config.json"),
    "C:\\Users\\alice\\.config\\squirrelevant\\upstream-backup.json",
  )
  assert.equal(backupPathFor("C:\\config.json"), "C:\\upstream-backup.json")
  assert.equal(
    backupPathFor("\\\\server\\share\\squirrelevant\\config.json"),
    "\\\\server\\share\\squirrelevant\\upstream-backup.json",
  )
  assert.equal(
    backupPathFor("C:/Users/alice/.config/squirrelevant/config.json"),
    "C:\\Users\\alice\\.config\\squirrelevant\\upstream-backup.json",
  )
  assert.equal(
    backupPathFor("/home/alice/.config/squirrelevant/config.json"),
    "/home/alice/.config/squirrelevant/upstream-backup.json",
  )
  assert.equal(backupPathFor("/config.json"), "/upstream-backup.json")
  assert.equal(backupPathFor("config.json"), "upstream-backup.json")
})

test("expandHomePath expands both POSIX ~/ and Windows ~\\ prefixes", () => {
  const env = { SQUIRRELEVANT_HOME: "/tmp/sq-home" }
  assert.equal(expandHomePath("~", env), "/tmp/sq-home")
  assert.equal(expandHomePath("~/.config/squirrelevant", env), join("/tmp/sq-home", ".config/squirrelevant"))
  assert.equal(expandHomePath("~\\.config\\squirrelevant", env), join("/tmp/sq-home", ".config\\squirrelevant"))
})

test("init --yes and uninstall from different working directories keep upstream-backup.json beside config.json and restore consumers", async () => {
  const root = mkdtempSync(join(tmpdir(), "squirrelevant-backup-cwd-"))
  const cwdInit = join(root, "cwd-init")
  const cwdUninstall = join(root, "cwd-uninstall")
  const machineHome = join(root, "machine-home")
  const claude = join(machineHome, ".claude", "settings.json")
  const opencode = join(machineHome, ".config", "opencode", "opencode.json")
  const registry = join(machineHome, ".config", "cmoniq", "cmoniq-tools.json")
  const config = join(machineHome, ".config", "squirrelevant", "config.json")
  const backup = join(machineHome, ".config", "squirrelevant", "upstream-backup.json")

  try {
    mkdirSync(cwdInit, { recursive: true })
    mkdirSync(cwdUninstall, { recursive: true })
    mkdirSync(join(machineHome, ".claude"), { recursive: true })
    mkdirSync(join(machineHome, ".config", "opencode"), { recursive: true })
    mkdirSync(join(machineHome, ".config", "cmoniq"), { recursive: true })
    writeFileSync(claude, CLAUDE_BEFORE, "utf8")
    writeFileSync(opencode, OPENCODE_BEFORE, "utf8")
    writeFileSync(registry, JSON.stringify({ version: 1, tools: {} }, null, 2) + "\n", "utf8")

    const env = {
      SQUIRRELEVANT_HOME: machineHome,
      CMONIQ_TOOLS_FILE: registry,
      ANTHROPIC_BASE_URL: "",
      OPENAI_BASE_URL: "",
    }

    const initRes = await runCli(["init", "--yes", "--json"], env, cwdInit)
    assert.equal(initRes.code, 0, `init failed: ${initRes.stdout}${initRes.stderr}`)
    assert.equal(existsSync(config), true, "config.json created")
    assert.equal(existsSync(backup), true, "upstream-backup.json created beside config.json")
    assert.equal(existsSync(join(cwdInit, "upstream-backup.json")), false, "no backup written into init CWD")

    // Uninstall from a completely different working directory must locate the backup beside
    // config.json and restore both consumer files cleanly.
    const uninstallRes = await runCli(["uninstall", "--json"], env, cwdUninstall)
    assert.equal(uninstallRes.code, 0, `uninstall failed: ${uninstallRes.stdout}${uninstallRes.stderr}`)
    assert.equal(existsSync(backup), false, "backup removed after restore")
    assert.equal(existsSync(join(cwdUninstall, "upstream-backup.json")), false)
    assert.equal(readFileSync(claude, "utf8"), CLAUDE_BEFORE, "Claude Code settings restored")
    assert.equal(readFileSync(opencode, "utf8"), OPENCODE_BEFORE, "OpenCode settings restored")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
