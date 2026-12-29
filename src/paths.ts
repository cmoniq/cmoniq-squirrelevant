/**
 * The places of the machine that the gateway reads and writes (SRQ-HRN-121).
 *
 * The roots of the machine are the roots of `@cmoniq/cmoniq-config`, so that every tool of
 * the ecosystem finds the same folders. A home that is named by `SQUIRRELEVANT_HOME` holds
 * the files of the gateway alone, so that a test and a run of its own never touch the
 * folders of the developer.
 */
import { join } from "node:path"
import { homeDir, xdgConfigHome, xdgStateHome } from "@cmoniq/cmoniq-config"

/** The home that the environment names, when it names one. */
function explicitHome(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const named = env["SQUIRRELEVANT_HOME"]?.trim()
  return named !== undefined && named.length > 0 ? named : undefined
}

/** The root of the files of the machine that the gateway reads and writes. */
export function machineRoot(env: NodeJS.ProcessEnv = process.env): string {
  return explicitHome(env) ?? homeDir(env)
}

/** The folder that holds the configuration of the gateway and the backup of the upstream. */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  const named = explicitHome(env)
  if (named !== undefined) return join(named, ".config", "squirrelevant")
  return join(xdgConfigHome(env), "squirrelevant")
}

/** The file that holds the configuration of the gateway. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(configDir(env), "config.json")
}

/** The file that holds the values of the consumers as they were before the installation. */
export function backupPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(configDir(env), "upstream-backup.json")
}

/** The file of the settings of Claude Code. */
export function claudeSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(machineRoot(env), ".claude", "settings.json")
}

/** The file of the configuration of OpenCode. */
export function opencodeConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const named = explicitHome(env)
  if (named !== undefined) return join(named, ".config", "opencode", "opencode.json")
  return join(xdgConfigHome(env), "opencode", "opencode.json")
}

/** The place of the store of what the control cut. */
export function storePath(env: NodeJS.ProcessEnv = process.env): string {
  const named = explicitHome(env)
  if (named !== undefined) return join(named, ".local", "state", "squirrelevant", "recall")
  return join(xdgStateHome(env), "squirrelevant", "recall")
}

/** Expands a leading `~`, `~/`, or `~\` path against the active home root (`SQUIRRELEVANT_HOME` or `$HOME`). */
export function expandHomePath(value: string, env: NodeJS.ProcessEnv = process.env): string {
  if (value === "~") return machineRoot(env)
  if (value.startsWith("~/") || value.startsWith("~\\")) return join(machineRoot(env), value.slice(2))
  return value
}
