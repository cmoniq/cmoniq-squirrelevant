/**
 * The places of the machine that the gateway reads and writes (SRQ-HRN-121).
 *
 * The roots of the machine are the roots of `@cmoniq/cmoniq-config`, and a home that is
 * named by `SQUIRRELEVANT_HOME` holds the files of the gateway alone.
 */
import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { backupPath, claudeSettingsPath, configDir, configPath, opencodeConfigPath, storePath } from "../src/paths.js"

test("paths honor XDG_CONFIG_HOME and XDG_STATE_HOME when SQUIRRELEVANT_HOME is unset", () => {
  const env: NodeJS.ProcessEnv = {
    HOME: "/tmp/sq-home",
    XDG_CONFIG_HOME: "/tmp/sq-xdg-cfg",
    XDG_STATE_HOME: "/tmp/sq-xdg-state",
  }
  assert.equal(configDir(env), join("/tmp/sq-xdg-cfg", "squirrelevant"))
  assert.equal(configPath(env), join("/tmp/sq-xdg-cfg", "squirrelevant", "config.json"))
  assert.equal(backupPath(env), join("/tmp/sq-xdg-cfg", "squirrelevant", "upstream-backup.json"))
  assert.equal(opencodeConfigPath(env), join("/tmp/sq-xdg-cfg", "opencode", "opencode.json"))
  assert.equal(storePath(env), join("/tmp/sq-xdg-state", "squirrelevant", "recall"))
  assert.equal(claudeSettingsPath(env), join("/tmp/sq-home", ".claude", "settings.json"))
})

test("SQUIRRELEVANT_HOME isolates all gateway and consumer paths over XDG vars", () => {
  const env: NodeJS.ProcessEnv = {
    HOME: "/tmp/sq-home",
    XDG_CONFIG_HOME: "/tmp/sq-xdg-cfg",
    XDG_STATE_HOME: "/tmp/sq-xdg-state",
    SQUIRRELEVANT_HOME: "/tmp/sq-isolated",
  }
  assert.equal(configDir(env), join("/tmp/sq-isolated", ".config", "squirrelevant"))
  assert.equal(opencodeConfigPath(env), join("/tmp/sq-isolated", ".config", "opencode", "opencode.json"))
  assert.equal(storePath(env), join("/tmp/sq-isolated", ".local", "state", "squirrelevant", "recall"))
  assert.equal(claudeSettingsPath(env), join("/tmp/sq-isolated", ".claude", "settings.json"))
})
