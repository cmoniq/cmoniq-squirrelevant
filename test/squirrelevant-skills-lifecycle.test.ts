/**
 * The skills of the package on a machine — the tests of the rows SRQ-HRN-104 and SRQ-SRT-014.
 *
 * The tests install the skills of the package on a machine of their own, let them drift, and
 * check that the doctor of the gateway sees the drift and that the refresh repairs it.
 */
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { runCli } from "./helpers.js"

interface SkillMachine {
  readonly root: string
  readonly claudeSettings: string
  readonly opencodeConfig: string
  readonly claudeSkill: string
  readonly opencodeSkill: string
  readonly registry: string
  readonly config: string
}

function buildSkillMachine(): SkillMachine {
  const root = mkdtempSync(join(tmpdir(), "squirrelevant-skills-"))
  const claudeSettings = join(root, ".claude", "settings.json")
  const opencodeConfig = join(root, ".config", "opencode", "opencode.json")
  const claudeSkill = join(root, ".claude", "skills", "use-squirrelevant", "SKILL.md")
  const opencodeSkill = join(root, ".config", "opencode", "skills", "use-squirrelevant", "SKILL.md")
  const registry = join(root, ".config", "cmoniq", "cmoniq-tools.json")
  const config = join(root, ".config", "squirrelevant", "config.json")
  mkdirSync(join(root, ".claude", "plugins"), { recursive: true })
  mkdirSync(join(root, ".config", "opencode", "plugins"), { recursive: true })
  mkdirSync(join(root, ".config", "cmoniq"), { recursive: true })
  writeFileSync(
    claudeSettings,
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://proxy.example.com" } }, null, 2) + "\n",
    "utf8",
  )
  writeFileSync(
    opencodeConfig,
    JSON.stringify({ providers: { openrouter: { settings: { baseURL: "https://openrouter.ai/api/v1" } } } }, null, 2) +
      "\n",
    "utf8",
  )
  writeFileSync(registry, JSON.stringify({ version: 1, tools: {} }, null, 2) + "\n", "utf8")
  return { root, claudeSettings, opencodeConfig, claudeSkill, opencodeSkill, registry, config }
}

function skillTestEnv(machine: SkillMachine): Record<string, string> {
  return {
    HOME: machine.root,
    XDG_CONFIG_HOME: join(machine.root, ".config"),
    XDG_DATA_HOME: join(machine.root, ".local", "share"),
    XDG_STATE_HOME: join(machine.root, ".local", "state"),
    XDG_CACHE_HOME: join(machine.root, ".cache"),
    OPENCODE_CONFIG_DIR: join(machine.root, ".config", "opencode"),
    CODEX_HOME: join(machine.root, ".codex"),
    ANTIGRAVITY_WINDOWS_CONFIG_DIR: "",
    SQUIRRELEVANT_HOME: machine.root,
    CMONIQ_TOOLS_FILE: machine.registry,
    ANTHROPIC_BASE_URL: "",
    OPENAI_BASE_URL: "",
  }
}

test("squirrelevant init installs bundled skills, doctor detects drift, update repairs, and uninstall cleans up", async () => {
  const machine = buildSkillMachine()
  const env = skillTestEnv(machine)
  try {
    const init = await runCli(["init", "--yes", "--json"], env)
    assert.equal(init.code, 0, init.stderr)
    const initPayload = JSON.parse(init.stdout) as { command: string; ok: boolean; skillsWritten: string[] }
    assert.equal(initPayload.command, "init")
    assert.equal(initPayload.ok, true)
    assert.ok(initPayload.skillsWritten.includes(machine.claudeSkill), `expected claude skill written: ${init.stdout}`)
    assert.ok(initPayload.skillsWritten.includes(machine.opencodeSkill), `expected opencode skill written: ${init.stdout}`)
    assert.equal(existsSync(machine.claudeSkill), true)
    assert.equal(existsSync(machine.opencodeSkill), true)
    assert.match(readFileSync(machine.claudeSkill, "utf8"), /name:\s*"use-squirrelevant"/)

    const registry = JSON.parse(readFileSync(machine.registry, "utf8")) as {
      tools: { squirrelevant?: { rizzdeck?: string; nativeSkills?: string[] } }
    }
    assert.ok(registry.tools.squirrelevant?.rizzdeck?.endsWith("rizzdeck"))
    assert.ok(registry.tools.squirrelevant?.nativeSkills?.includes(machine.claudeSkill))

    const doctorClean = await runCli(["doctor", "--json"], env)
    const cleanDoc = JSON.parse(doctorClean.stdout) as {
      checks: Array<{ name: string; ok: boolean; detail: string; remediation?: string }>
    }
    const cleanSkillsCheck = cleanDoc.checks.find((check) => check.name === "skills")
    assert.ok(cleanSkillsCheck, `expected skills check in doctor output: ${doctorClean.stdout}`)
    assert.equal(cleanSkillsCheck.ok, true, cleanSkillsCheck.detail)

    // Mutate installed skill file to simulate drift
    writeFileSync(machine.claudeSkill, "# drifted content\n", "utf8")
    const doctorDrifted = await runCli(["doctor", "--json"], env)
    const driftedDoc = JSON.parse(doctorDrifted.stdout) as {
      checks: Array<{ name: string; ok: boolean; detail: string; remediation?: string }>
    }
    const driftedSkillsCheck = driftedDoc.checks.find((check) => check.name === "skills")
    assert.ok(driftedSkillsCheck)
    assert.equal(driftedSkillsCheck.ok, false)
    assert.match(driftedSkillsCheck.detail, /outdated/)
    assert.equal(driftedSkillsCheck.remediation, "squirrelevant update")

    // Repair drift via update
    const updated = await runCli(["update", "--json"], env)
    assert.equal(updated.code, 0, updated.stderr)
    const updatePayload = JSON.parse(updated.stdout) as { skillsWritten: string[] }
    assert.ok(updatePayload.skillsWritten.includes(machine.claudeSkill))

    const doctorRepaired = await runCli(["doctor", "--json"], env)
    const repairedDoc = JSON.parse(doctorRepaired.stdout) as {
      checks: Array<{ name: string; ok: boolean; detail: string }>
    }
    assert.equal(repairedDoc.checks.find((check) => check.name === "skills")?.ok, true)

    // Uninstall removes managed skills and unregisters the tool
    const uninstalled = await runCli(["uninstall", "--json"], env)
    assert.equal(uninstalled.code, 0, uninstalled.stderr)
    const uninstallPayload = JSON.parse(uninstalled.stdout) as { skillsRemoved: string[]; registryEntryRemoved: boolean }
    assert.ok(uninstallPayload.skillsRemoved.includes(machine.claudeSkill))
    assert.ok(uninstallPayload.skillsRemoved.includes(machine.opencodeSkill))
    assert.equal(uninstallPayload.registryEntryRemoved, true)
    assert.equal(existsSync(machine.claudeSkill), false)
    assert.equal(existsSync(machine.opencodeSkill), false)
  } finally {
    rmSync(machine.root, { recursive: true, force: true })
  }
})

test("squirrelevant init and uninstall never overwrite or delete a developer-authored skill", async () => {
  const machine = buildSkillMachine()
  const env = skillTestEnv(machine)
  const customContent = "# developer custom skill\n"
  try {
    mkdirSync(join(machine.root, ".claude", "skills", "use-squirrelevant"), { recursive: true })
    writeFileSync(machine.claudeSkill, customContent, "utf8")

    const init = await runCli(["init", "--yes", "--json"], env)
    assert.equal(init.code, 0, init.stderr)
    assert.equal(readFileSync(machine.claudeSkill, "utf8"), customContent)

    const uninstalled = await runCli(["uninstall", "--json"], env)
    assert.equal(uninstalled.code, 0, uninstalled.stderr)
    assert.equal(readFileSync(machine.claudeSkill, "utf8"), customContent)
    assert.equal(existsSync(machine.opencodeSkill), false)
  } finally {
    rmSync(machine.root, { recursive: true, force: true })
  }
})
