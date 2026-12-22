/**
 * Idempotent update of squirrelevant on a machine.
 *
 * Refreshes consumer routing and the Cmoniq tools registry while preserving the user's
 * existing gateway config and original upstream backup.
 */
import { existsSync } from "node:fs"
import { loadConfig } from "../config.js"
import type { IdeSelection } from "./consumers.js"
import { runInit, type ChangedRoute, type SkippedRoute } from "./init.js"

/** Inputs for updating an existing squirrelevant installation. */
export interface UpdateOptions {
  /** Path to the gateway configuration file. */
  readonly configPath: string
  /** Consumer filter to refresh routing for. */
  readonly ide: IdeSelection
}

/** Result of refreshing an existing squirrelevant installation. */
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
}

/** Outcome of running `squirrelevant update`. */
export type UpdateOutcome = { readonly ok: true; readonly result: UpdateResult } | { readonly ok: false; readonly reason: string }

/**
 * Refresh an existing squirrelevant installation without overwriting user-tuned configuration.
 *
 * Refuses when the machine is not yet initialized so callers run `squirrelevant init --yes` first.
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
    },
  }
}
