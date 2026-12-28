/**
 * The machine of a test run: loaded before every test file (`node --test --import`).
 *
 * Isolates XDG roots and the tools registry, and removes ambient gateway/upstream variables
 * (`SQUIRRELEVANT_URL`, `SQUIRRELEVANT_CONFIG`, `SQUIRRELEVANT_HOME`, `SQUIRRELEVANT_PORT`,
 * `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`) so tests never read or write the developer's host
 * config or point at a live gateway unless the test passes those variables explicitly.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Ambient host service variables cleared before every squirrelevant test process runs. */
export const MACHINE_SERVICE_ENV = [
  "SQUIRRELEVANT_URL",
  "SQUIRRELEVANT_CONFIG",
  "SQUIRRELEVANT_HOME",
  "SQUIRRELEVANT_PORT",
  "ANTHROPIC_BASE_URL",
  "OPENAI_BASE_URL",
] as const

const machine = mkdtempSync(join(tmpdir(), "squirrelevant-suite-machine-"))

process.env.XDG_CONFIG_HOME = join(machine, "config")
process.env.XDG_STATE_HOME = join(machine, "state")
process.env.XDG_CACHE_HOME = join(machine, "cache")
process.env.CMONIQ_TOOLS_FILE = join(machine, "config", "cmoniq", "cmoniq-tools.json")

for (const name of MACHINE_SERVICE_ENV) {
  delete process.env[name]
}

process.on("exit", () => {
  rmSync(machine, { recursive: true, force: true })
})
