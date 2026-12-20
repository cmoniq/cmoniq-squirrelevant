/**
 * The places of the machine that the gateway reads and writes.
 *
 * Every path hangs under one root: the home of the user by default, and the root that the
 * environment names (`SQUIRRELEVANT_HOME`) when it is set. One root for every path is what
 * keeps the tests of the lifecycle away from the machine of the developer: a test names a
 * root of its own and no file of the real home is ever read or written.
 *
 * The registry of the tools of the machine is not one of these places: it belongs to the
 * machine and not to the gateway, and cmoniq-config resolves it (`$CMONIQ_TOOLS_FILE`, else the
 * config root of the user) the same way for every tool - see `lifecycle/tools-registry.ts`.
 */
import { homedir } from "node:os"
import { join } from "node:path"

/** The root of the files of the machine that the gateway reads and writes. */
export function machineRoot(): string {
  const named = process.env["SQUIRRELEVANT_HOME"]?.trim()
  return named !== undefined && named.length > 0 ? named : homedir()
}

/** The folder that holds the configuration of the gateway and the backup of the upstream. */
export function configDir(): string {
  return join(machineRoot(), ".config", "squirrelevant")
}

/** The file that holds the configuration of the gateway. */
export function configPath(): string {
  return join(configDir(), "config.json")
}

/** The file that holds the values of the consumers as they were before the installation. */
export function backupPath(): string {
  return join(configDir(), "upstream-backup.json")
}

/** The file of the settings of Claude Code. */
export function claudeSettingsPath(): string {
  return join(machineRoot(), ".claude", "settings.json")
}

/** The file of the configuration of OpenCode. */
export function opencodeConfigPath(): string {
  return join(machineRoot(), ".config", "opencode", "opencode.json")
}

/** The place of the store of what the control cut. */
export function storePath(): string {
  return join(machineRoot(), ".local", "state", "squirrelevant", "recall")
}
