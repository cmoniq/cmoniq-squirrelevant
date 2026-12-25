/**
 * The refresh of the gateway on a machine (SRQ-SRT-013, SRQ-SRT-014).
 *
 * The refresh puts the address of the gateway in front of the consumers again, writes the
 * skills of the package and the entry of the gateway in the registry of the tools of the
 * machine. The configuration that the developer tuned and the backup of the upstream stay
 * as they are: a refresh is not a new installation.
 */
import { existsSync } from "node:fs"
import { loadConfig } from "../config.js"
import type { IdeSelection } from "./consumers.js"
import { runInit, type ChangedRoute, type SkippedRoute } from "./init.js"

/** What the refresh of the gateway needs to know. */
export interface UpdateOptions {
  /** The file of the configuration of the gateway. */
  readonly configPath: string
  /** The consumers whose address is refreshed. */
  readonly ide: IdeSelection
}

/** What the refresh of the gateway has done. */
export interface UpdateResult {
  readonly configPath: string
  readonly port: number
  readonly backupPath: string
  readonly backupWritten: boolean
  readonly upstreams: Readonly<Record<string, string>>
  readonly changed: readonly ChangedRoute[]
  readonly skipped: readonly SkippedRoute[]
  readonly registryPath: string
  readonly skillsWritten: readonly string[]
  readonly ideSlotsWritten: readonly string[]
  readonly ideSlotFailures: readonly string[]
}

/** The answer of the refresh of the gateway. */
export type UpdateOutcome = { readonly ok: true; readonly result: UpdateResult } | { readonly ok: false; readonly reason: string }

/**
 * Refreshes the gateway of a machine that is installed already.
 *
 * A machine that is not installed has no configuration to refresh: the command says so and
 * names the installation that is missing.
 */
export function runUpdate(options: UpdateOptions): UpdateOutcome {
  if (!existsSync(options.configPath)) {
    return {
      ok: false,
      reason: [
        `REFUSED: squirrelevant is not initialized at ${options.configPath}.`,
        "Run: squirrelevant init --yes",
      ].join("\n"),
    }
  }
  const loaded = loadConfig(options.configPath)
  if (!loaded.ok) {
    return {
      ok: false,
      reason: [
        `REFUSED: the configuration ${options.configPath} is not valid: ${loaded.reason}`,
        `Run: squirrelevant check --config ${options.configPath}`,
      ].join("\n"),
    }
  }
  const outcome = runInit({
    configPath: options.configPath,
    ide: options.ide,
    yes: true,
    force: false,
  })
  if (!outcome.ok) return outcome
  return {
    ok: true,
    result: {
      configPath: outcome.result.configPath,
      port: outcome.result.port,
      backupPath: outcome.result.backupPath,
      backupWritten: outcome.result.backupWritten,
      upstreams: outcome.result.upstreams,
      changed: outcome.result.changed,
      skipped: outcome.result.skipped,
      registryPath: outcome.result.registryPath,
      skillsWritten: outcome.result.skillsWritten,
      ideSlotsWritten: outcome.result.ideSlotsWritten,
      ideSlotFailures: outcome.result.ideSlotFailures,
    },
  }
}
