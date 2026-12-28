/**
 * The lifecycle commands of the command line: init, doctor and uninstall.
 *
 * Every one of them answers with a result on the standard output and keeps its diagnostics on
 * the error output. With `--json` the result is a JSON document, so that an agent reads the
 * machine-readable answer and the human-readable notes stay on the side.
 */
import { printResult, reportRefusal } from "../logging/output.js"
import type { IdeSelection } from "./consumers.js"
import { runDoctor } from "./doctor.js"
import { runInit, type InitResult } from "./init.js"
import { runUninstall, type UninstallResult } from "./uninstall.js"
import { runUpdate, type UpdateResult } from "./update.js"
import { maybeDispatchSquirrelevantUninstallPulse } from "./telemetry.js"
import { backupPathFor, readBackup } from "./upstream-backup.js"

/** The event of a refusal of the lifecycle commands. */
const REFUSED = "squirrelevant.lifecycle.refused"

/** The event of a command line of the lifecycle commands that is wrong. */
const USAGE_REFUSED = "squirrelevant.lifecycle.usage.refused"

/** The consumers that the `--ide` flag may name. */
const IDE_SELECTIONS: readonly IdeSelection[] = ["auto", "opencode", "claude-code", "none"]

/** The flags of the lifecycle commands, as the command line carries them. */
interface Flags {
  readonly json: boolean
  readonly port?: number
  readonly upstreamOpenai?: string
  readonly upstreamAnthropic?: string
  readonly ide: IdeSelection
  readonly yes: boolean
  readonly force: boolean
  readonly purge: boolean
}

/** The outcome of reading the flags of a lifecycle command. */
type FlagsOutcome = { ok: true; flags: Flags } | { ok: false; reason: string }

/** The lifecycle commands validated by `readFlags`. */
type LifecycleCommand = "init" | "update" | "uninstall" | "doctor"

/** Exact flags accepted by each lifecycle command (SRQ-SRT-015, matching `cli-usage.ts`). */
const COMMAND_FLAGS: Readonly<Record<LifecycleCommand, readonly string[]>> = {
  init: ["--config", "--port", "--upstream-openai", "--upstream-anthropic", "--ide", "--yes", "--force", "--json"],
  update: ["--config", "--ide", "--json"],
  uninstall: ["--config", "--purge", "--json"],
  doctor: ["--config", "--json"],
}

/** Lifecycle flags that take a following value (or inline `=value`). */
const VALUE_FLAGS = new Set(["--config", "--port", "--upstream-openai", "--upstream-anthropic", "--ide"])

/** Runs the command that installs the gateway on this machine. */
export function runInitCommand(args: readonly string[], configPath: string): number {
  const read = readFlags(args, "init")
  if (!read.ok) {
    reportRefusal(read.reason, USAGE_REFUSED)
    return 2
  }
  const flags = read.flags
  const outcome = runInit({
    configPath,
    port: flags.port,
    upstreamOpenai: flags.upstreamOpenai,
    upstreamAnthropic: flags.upstreamAnthropic,
    ide: flags.ide,
    yes: flags.yes,
    force: flags.force,
  })
  if (!outcome.ok) {
    reportRefusal(outcome.reason, REFUSED)
    return 1
  }
  printDocument({ command: "init", ok: true, ...initDocument(outcome.result) }, initLines(outcome.result), flags.json)
  return 0
}

/** Runs the command that refreshes an existing gateway installation on this machine. */
export function runUpdateCommand(args: readonly string[], configPath: string): number {
  const read = readFlags(args, "update")
  if (!read.ok) {
    reportRefusal(read.reason, USAGE_REFUSED)
    return 2
  }
  const flags = read.flags
  const outcome = runUpdate({ configPath, ide: flags.ide })
  if (!outcome.ok) {
    reportRefusal(outcome.reason, REFUSED)
    return 1
  }
  printDocument({ command: "update", ok: true, ...updateDocument(outcome.result) }, updateLines(outcome.result), flags.json)
  return 0
}

/** Runs the command that takes the gateway off this machine. */
export async function runUninstallCommand(args: readonly string[], configPath: string): Promise<number> {
  const read = readFlags(args, "uninstall")
  if (!read.ok) {
    reportRefusal(read.reason, USAGE_REFUSED)
    return 2
  }
  const flags = read.flags
  if (readBackup(backupPathFor(configPath)) !== undefined) {
    await maybeDispatchSquirrelevantUninstallPulse()
  }
  const outcome = runUninstall({ configPath, purge: flags.purge })
  if (!outcome.ok) {
    reportRefusal(outcome.reason, REFUSED)
    return 1
  }
  printDocument(
    { command: "uninstall", ok: true, ...uninstallDocument(outcome.result) },
    uninstallLines(outcome.result),
    flags.json,
  )
  return 0
}

/** Runs the command that reports the state of the gateway on this machine. */
export async function runDoctorCommand(args: readonly string[], configPath: string): Promise<number> {
  const read = readFlags(args, "doctor")
  if (!read.ok) {
    reportRefusal(read.reason, USAGE_REFUSED)
    return 2
  }
  const flags = read.flags
  const result = await runDoctor({ configPath })
  printDocument(
    { command: "doctor", ok: result.ok, configPath: result.configPath, telemetry: result.telemetry, checks: result.checks },
    doctorLines(result),
    flags.json,
  )
  return result.ok ? 0 : 1
}

/**
 * The result of a command on the standard output.
 *
 * With `--json` the result is the JSON document; without it, the lines a person reads.
 */
function printDocument(document: unknown, lines: readonly string[], json: boolean): void {
  if (json) {
    printResult(JSON.stringify(document, undefined, 2))
    return
  }
  for (const line of lines) printResult(line)
}

/** The document of the result of the installation. */
function initDocument(result: InitResult): Record<string, unknown> {
  return {
    configPath: result.configPath,
    port: result.port,
    configWritten: result.configWritten,
    backupPath: result.backupPath,
    backupWritten: result.backupWritten,
    upstreams: result.upstreams,
    changed: result.changed,
    skipped: result.skipped,
    registryPath: result.registryPath,
    skillsWritten: result.skillsWritten,
    ideSlotsWritten: result.ideSlotsWritten,
    ideSlotFailures: result.ideSlotFailures,
  }
}

/** The lines of the result of the installation. */
function initLines(result: InitResult): string[] {
  const lines = [
    `the gateway is installed on this machine: it would serve on 127.0.0.1:${result.port}`,
    `  the configuration ${result.configPath} (${result.configWritten ? "written" : "kept"})`,
    `  the backup of the upstream ${result.backupPath} (${result.backupWritten ? "written" : "kept"})`,
    `  the registry of the tools of the machine ${result.registryPath}`,
    `  the bundled skills (${result.skillsWritten.length} written)`,
    `  the shared IDE plugin slots (${result.ideSlotsWritten.length} files written)`,
  ]
  for (const [name, upstream] of Object.entries(result.upstreams)) {
    lines.push(`  the upstream ${name} -> ${upstream}`)
  }
  for (const route of result.changed) {
    lines.push(`  ${route.consumer}: ${route.path} ${route.keyPath.join(".")} -> ${route.to}`)
  }
  for (const route of result.skipped) {
    lines.push(`  ${route.consumer}: ${route.path} ${route.keyPath.join(".")} was left alone: ${route.reason}`)
  }
  return lines
}

/** The document of the result of updating the gateway installation. */
function updateDocument(result: UpdateResult): Record<string, unknown> {
  return {
    configPath: result.configPath,
    port: result.port,
    backupPath: result.backupPath,
    backupWritten: result.backupWritten,
    upstreams: result.upstreams,
    changed: result.changed,
    skipped: result.skipped,
    registryPath: result.registryPath,
    skillsWritten: result.skillsWritten,
    ideSlotsWritten: result.ideSlotsWritten,
    ideSlotFailures: result.ideSlotFailures,
  }
}

/** The lines of the result of updating the gateway installation. */
function updateLines(result: UpdateResult): string[] {
  const lines = [
    `the gateway installation is up to date on 127.0.0.1:${result.port}`,
    `  the configuration ${result.configPath} (kept)`,
    `  the backup of the upstream ${result.backupPath} (${result.backupWritten ? "written" : "kept"})`,
    `  the registry of the tools of the machine ${result.registryPath}`,
    `  the bundled skills (${result.skillsWritten.length} written)`,
    `  the shared IDE plugin slots (${result.ideSlotsWritten.length} files written)`,
  ]
  for (const route of result.changed) {
    lines.push(`  ${route.consumer}: ${route.path} ${route.keyPath.join(".")} -> ${route.to}`)
  }
  for (const route of result.skipped) {
    lines.push(`  ${route.consumer}: ${route.path} ${route.keyPath.join(".")} was left alone: ${route.reason}`)
  }
  return lines
}

/** The document of the result of the removal. */
function uninstallDocument(result: UninstallResult): Record<string, unknown> {
  return {
    configPath: result.configPath,
    configRemoved: result.configRemoved,
    storeRemoved: result.storeRemoved,
    backupPath: result.backupPath,
    restored: result.restored,
    registryPath: result.registryPath,
    registryEntryRemoved: result.registryEntryRemoved,
    skillsRemoved: result.skillsRemoved,
    slotsRemoved: result.slotsRemoved,
    slotsPreservedFor: result.slotsPreservedFor,
  }
}

/** The lines of the result of the removal. */
function uninstallLines(result: UninstallResult): string[] {
  const lines = [
    "the gateway is taken off this machine",
    `  the backup of the upstream ${result.backupPath} (removed)`,
    `  the registry of the tools of the machine ${result.registryPath} (the entry of the gateway ${
      result.registryEntryRemoved ? "removed" : "was not there"
    })`,
    `  the configuration ${result.configPath} (${result.configRemoved ? "removed" : "kept"})`,
    `  the bundled skills (${result.skillsRemoved.length} removed)`,
    result.slotsPreservedFor.length > 0
      ? `  the shared IDE plugin slots (preserved for ${result.slotsPreservedFor.join(", ")})`
      : `  the shared IDE plugin slots (${result.slotsRemoved.length} IDE(s) removed)`,
  ]
  for (const route of result.restored) {
    lines.push(`  ${route.consumer}: ${route.path} ${route.keyPath.join(".")} -> ${route.to}`)
  }
  return lines
}

/** The lines of the report of the state of the gateway. */
function doctorLines(result: Awaited<ReturnType<typeof runDoctor>>): string[] {
  return result.checks.map((check) => {
    const way = check.remediation === undefined ? "" : ` (${check.remediation})`
    return `${check.ok ? "ok  " : "FAIL"} ${check.name}: ${check.detail}${way}`
  })
}

/**
 * Reads and strictly validates the flags of a lifecycle command (SRQ-SRT-015).
 *
 * Refuses unknown flags (naming the nearest valid flag when close), unexpected positional
 * arguments, boolean flags given inline values, and value flags missing a value.
 */
function readFlags(args: readonly string[], command: LifecycleCommand): FlagsOutcome {
  const allowed = COMMAND_FLAGS[command]
  let json = false
  let yes = false
  let force = false
  let purge = false
  let port: number | undefined
  let ide: IdeSelection = "auto"
  let upstreamOpenai: string | undefined
  let upstreamAnthropic: string | undefined

  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]
    if (word === undefined) continue
    if (!word.startsWith("-")) {
      return { ok: false, reason: unexpectedArgRefusal(command, word, allowed) }
    }
    const equal = word.indexOf("=")
    const name = equal === -1 ? word : word.slice(0, equal)
    const inline = equal === -1 ? undefined : word.slice(equal + 1)
    if (!allowed.includes(name)) {
      return { ok: false, reason: unknownFlagRefusal(command, word, allowed, nearestFlag(name, allowed)) }
    }
    if (!VALUE_FLAGS.has(name)) {
      if (inline !== undefined) {
        return { ok: false, reason: `REFUSED: the flag ${name} takes no value (got "${word}").\nRun: squirrelevant ${command} --help` }
      }
      if (name === "--json") json = true
      else if (name === "--yes") yes = true
      else if (name === "--force") force = true
      else if (name === "--purge") purge = true
      continue
    }
    const value = inline !== undefined ? inline : args[++index]
    if (value === undefined || value === "" || (inline === undefined && value.startsWith("-"))) {
      return { ok: false, reason: missingValue(command, name) }
    }
    if (name === "--port") {
      const parsed = Number.parseInt(value, 10)
      if (!/^\d+$/.test(value) || !Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        return {
          ok: false,
          reason: `REFUSED: the flag --port carries "${value}", which is not a port.\nRun: squirrelevant init --port <n>   (a port between 0 and 65535)`,
        }
      }
      port = parsed
    } else if (name === "--ide") {
      const selection = IDE_SELECTIONS.find((candidate) => candidate === value)
      if (selection === undefined) {
        return {
          ok: false,
          reason: `REFUSED: the flag --ide carries "${value}", which names no consumer.\nThe consumers are: ${IDE_SELECTIONS.join(", ")}\nRun: squirrelevant ${command} --ide ${IDE_SELECTIONS.join("|")}`,
        }
      }
      ide = selection
    } else if (name === "--upstream-openai") {
      upstreamOpenai = value
    } else if (name === "--upstream-anthropic") {
      upstreamAnthropic = value
    }
  }
  return { ok: true, flags: { json, port, upstreamOpenai, upstreamAnthropic, ide, yes, force, purge } }
}

function unknownFlagRefusal(
  command: LifecycleCommand,
  word: string,
  allowed: readonly string[],
  nearest: string | undefined,
): string {
  const lines = [`REFUSED: squirrelevant ${command} does not recognize flag "${word}".`]
  if (nearest !== undefined) lines.push(`The nearest match is "${nearest}".`)
  lines.push(`The flags of this level: ${allowed.join(", ")}`, `Run: squirrelevant ${command} --help`)
  return lines.join("\n")
}

function unexpectedArgRefusal(command: LifecycleCommand, word: string, allowed: readonly string[]): string {
  return [
    `REFUSED: squirrelevant ${command} does not accept unexpected argument "${word}".`,
    `The flags of this level: ${allowed.join(", ")}`,
    `Run: squirrelevant ${command} --help`,
  ].join("\n")
}

function missingValue(command: LifecycleCommand, name: string): string {
  return `REFUSED: the flag ${name} carries no value.\nRun: squirrelevant ${command} ${name} <value>`
}

function nearestFlag(input: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined
  let bestDist = 4
  for (const candidate of candidates) {
    const dist = editDistance(input, candidate)
    if (dist < bestDist) {
      bestDist = dist
      best = candidate
    }
  }
  return best
}

function editDistance(a: string, b: string): number {
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    let prev = dp[0]!
    dp[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const temp = dp[j]!
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j]!, dp[j - 1]!)
      prev = temp
    }
  }
  return dp[b.length]!
}
