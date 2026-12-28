/**
 * The registry of the tools of the machine: `~/.config/cmoniq/cmoniq-tools.json`.
 *
 * The registry belongs to the machine and not to one tool: a tool that registers itself
 * touches only its own entry and leaves every other tool of the registry as it is. A
 * registry that is not readable JSON is an error and not an empty registry: a tool that
 * registers itself must not replace a file it does not understand. The format of the
 * registry and its reader and writer live in `@cmoniq/cmoniq-config`.
 */
import {
  cmoniqToolsPath,
  readCmoniqServiceOwner,
  readCmoniqToolEntry as sharedReadCmoniqToolEntry,
  readCmoniqToolsRegistry as sharedReadCmoniqToolsRegistry,
  removeCmoniqToolEntry as sharedRemoveCmoniqToolEntry,
  setCmoniqServiceOwner,
  upsertCmoniqToolEntry as sharedUpsertCmoniqToolEntry,
  writeCmoniqToolsRegistry as sharedWriteCmoniqToolsRegistry,
  type CmoniqServiceOwner,
  type CmoniqToolEntry,
  type CmoniqToolsRegistry,
} from "@cmoniq/cmoniq-config"

/** The name of the gateway in the registry of the tools of the machine. */
export const TOOL_NAME = "squirrelevant"

/** The registry of the tools of the machine: the version and the entry of every tool. */
export type ToolsRegistry = CmoniqToolsRegistry

/**
 * The file of the registry of the tools of the machine, as cmoniq-config resolves it for every
 * tool: `$CMONIQ_TOOLS_FILE`, else `cmoniq/cmoniq-tools.json` under the config root of the user.
 * `SQUIRRELEVANT_HOME` does not move it - the registry belongs to the machine, not to the gateway.
 */
export function registryPath(env: NodeJS.ProcessEnv = process.env): string {
  return cmoniqToolsPath(env)
}

/** Reads the registry of the tools of the machine. */
export function readRegistry(env: NodeJS.ProcessEnv = process.env): ToolsRegistry {
  return sharedReadCmoniqToolsRegistry(registryPath(env))
}

/**
 * Writes the registry of the tools of the machine.
 *
 * The new file is written beside the old one and moved onto it in one step, so a reader of the
 * registry never reads a half-written file.
 */
export function writeRegistry(registry: ToolsRegistry, env: NodeJS.ProcessEnv = process.env): string {
  return sharedWriteCmoniqToolsRegistry(registryPath(env), registry)
}

/** Writes the entry of one tool into the registry, keeping every other tool as it is. */
export function upsertToolEntry(
  toolName: string,
  entry: CmoniqToolEntry,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return sharedUpsertCmoniqToolEntry(registryPath(env), toolName, entry)
}

/** Who starts, restarts and stops the gateway on this machine. */
export function readServiceOwner(env: NodeJS.ProcessEnv = process.env): CmoniqServiceOwner {
  return readCmoniqServiceOwner(registryPath(env), TOOL_NAME)
}

/** Records who starts, restarts and stops the gateway; `scripts/install_systemd_unit.sh` calls it. */
export function recordServiceOwner(owner: CmoniqServiceOwner, env: NodeJS.ProcessEnv = process.env): string {
  return setCmoniqServiceOwner(registryPath(env), TOOL_NAME, owner)
}

/** Removes the entry of one tool from the registry, keeping every other tool as it is. */
export function removeToolEntry(toolName: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return sharedRemoveCmoniqToolEntry(registryPath(env), toolName)
}

/** The entry of one tool in the registry, when the registry holds one. */
export function readToolEntry(
  toolName: string,
  env: NodeJS.ProcessEnv = process.env,
): CmoniqToolEntry | undefined {
  return sharedReadCmoniqToolEntry(registryPath(env), toolName)
}
