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

/** Runs the command that installs the gateway on this machine. */
export function runInitCommand(args: readonly string[], configPath: string): number {
  const read = readFlags(args)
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
  const read = readFlags(args)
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
  const read = readFlags(args)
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
  const read = readFlags(args)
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
 * Reads the flags of a lifecycle command.
 *
 * A flag that carries no value is a command line that is wrong, and it is refused with the
 * command that is right.
 */
function readFlags(args: readonly string[]): FlagsOutcome {
  const port = readPort(args)
  if (!port.ok) return port
  const ide = readIde(args)
  if (!ide.ok) return ide
  const upstreamOpenai = readValue(args, "--upstream-openai")
  if (!upstreamOpenai.ok) return upstreamOpenai
  const upstreamAnthropic = readValue(args, "--upstream-anthropic")
  if (!upstreamAnthropic.ok) return upstreamAnthropic
  return {
    ok: true,
    flags: {
      json: args.includes("--json"),
      port: port.port,
      upstreamOpenai: upstreamOpenai.value,
      upstreamAnthropic: upstreamAnthropic.value,
      ide: ide.ide,
      yes: args.includes("--yes"),
      force: args.includes("--force"),
      purge: args.includes("--purge"),
    },
  }
}

/** Reads the port of the `--port` flag. */
function readPort(args: readonly string[]): { ok: true; port?: number } | { ok: false; reason: string } {
  const read = readValue(args, "--port")
  if (!read.ok) return read
  if (read.value === undefined) return { ok: true }
  const port = Number.parseInt(read.value, 10)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return {
      ok: false,
      reason: `REFUSED: the flag --port carries "${read.value}", which is not a port.\nRun: squirrelevant init --port <n>   (a port between 0 and 65535)`,
    }
  }
  return { ok: true, port }
}

/** Reads the consumers of the `--ide` flag. */
function readIde(args: readonly string[]): { ok: true; ide: IdeSelection } | { ok: false; reason: string } {
  const read = readValue(args, "--ide")
  if (!read.ok) return read
  if (read.value === undefined) return { ok: true, ide: "auto" }
  const selection = IDE_SELECTIONS.find((candidate) => candidate === read.value)
  if (selection === undefined) {
    return {
      ok: false,
      reason: `REFUSED: the flag --ide carries "${read.value}", which names no consumer.\nThe consumers are: ${IDE_SELECTIONS.join(", ")}\nRun: squirrelevant init --ide ${IDE_SELECTIONS.join("|")}`,
    }
  }
  return { ok: true, ide: selection }
}

/**
 * Reads the value of a flag of the command line.
 *
 * The value is the word that follows the flag, or the part behind the `=` of the flag itself.
 * A flag without a value is a command line that is wrong.
 */
function readValue(
  args: readonly string[],
  name: string,
): { ok: true; value?: string } | { ok: false; reason: string } {
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]
    if (word === undefined) continue
    const equal = word.indexOf("=")
    if (equal !== -1) {
      if (word.slice(0, equal) === name) {
        const value = word.slice(equal + 1)
        return value === "" ? { ok: false, reason: missingValue(name) } : { ok: true, value }
      }
      continue
    }
    if (word !== name) continue
    const next = args[index + 1]
    if (next === undefined || next.startsWith("-")) return { ok: false, reason: missingValue(name) }
    return { ok: true, value: next }
  }
  return { ok: true }
}

/** The refusal of a flag that carries no value. */
function missingValue(name: string): string {
  return `REFUSED: the flag ${name} carries no value.\nRun: squirrelevant init ${name} <value>`
}
