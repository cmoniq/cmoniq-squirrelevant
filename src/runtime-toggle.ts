/**
 * The switch of Cmoniq that the gateway reads while it serves (SRQ-SRT-009).
 *
 * The registry of the tools of the machine is read through `@cmoniq/cmoniq-config`, and a
 * registry that is not there or that cannot be read leaves the gateway on: a switch that
 * cannot be read may not turn the pruning off, or a broken file would silence the tool of
 * the developer without saying so.
 */
import { statSync } from "node:fs"
import {
  cmoniqToolsPath,
  isCmoniqToolEnabledForIde,
  readCmoniqToolsRegistry,
  type CmoniqToolsRegistry,
} from "@cmoniq/cmoniq-config"
import { TOOL_NAME } from "./lifecycle/tools-registry.js"
import { reportWarning } from "./logging/output.js"

/** The registry of a machine that has no registry: nothing is turned off in it. */
const EMPTY_REGISTRY: CmoniqToolsRegistry = { version: 1, tools: {} }

/** The stamp of a registry that is not there. */
const MISSING_STAMP = "missing"

/** The number of registries whose stamp the gateway keeps in its memory. */
const MAX_CACHED_PATHS = 16

/** The registry of a machine and the stamp it had when it was read. */
interface CachedRegistryEntry {
  readonly stamp: string
  readonly registry: CmoniqToolsRegistry
}

/** The registries the gateway has read, with the stamp they had then. */
const registryCache = new Map<string, CachedRegistryEntry>()

/**
 * Forgets the registries the gateway has read.
 *
 * A test that changes the registry of the machine calls this, so that the gateway reads it
 * again instead of answering with the copy of the file that it holds.
 */
export function clearRuntimeToggleCache(): void {
  registryCache.clear()
}

/**
 * The stamp of a registry: what tells one state of the file from another.
 *
 * The stamp holds the inode, the times and the size of the file, because a registry that is
 * written anew keeps its place on the disk and changes only its times and its size.
 */
function registryStamp(path: string): string {
  try {
    const info = statSync(path)
    return `${info.ino}:${info.mtimeMs}:${info.ctimeMs}:${info.size}`
  } catch {
    return MISSING_STAMP
  }
}

/**
 * Tells whether the switch of Cmoniq lets the gateway cut the context of a call.
 *
 * The switch of the configuration of the gateway is the first word on this: the registry of
 * the machine may turn the pruning off, but it may never turn it on.
 */
export function isSquirrelevantRuntimeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isCmoniqToolEnabledForIde(EMPTY_REGISTRY, { env })) return false
  const path = cmoniqToolsPath(env)
  const stamp = registryStamp(path)
  const cached = registryCache.get(path)
  let registry: CmoniqToolsRegistry
  if (cached && cached.stamp === stamp) {
    registry = cached.registry
  } else if (stamp === MISSING_STAMP) {
    registry = EMPTY_REGISTRY
    cacheRegistry(path, stamp, registry)
  } else {
    try {
      registry = readCmoniqToolsRegistry(path)
    } catch (reason) {
      const cause = reason instanceof Error ? reason : new Error(String(reason))
      reportWarning(
        `the tools registry ${path} could not be read; keeping squirrelevant config.switch`,
        "squirrelevant.tools_registry.ignored",
        cause,
        { path },
      )
      registry = EMPTY_REGISTRY
    }
    cacheRegistry(path, stamp, registry)
  }
  return isCmoniqToolEnabledForIde(registry, { tool: TOOL_NAME, env })
}

/**
 * Keeps the registry of a machine in the memory of the gateway.
 *
 * The registry is read again as soon as its stamp changes, so the memory holds the state of
 * the file and not the file itself. The memory is bounded: a machine that names many
 * registries does not fill the memory of the process with all of them.
 */
function cacheRegistry(path: string, stamp: string, registry: CmoniqToolsRegistry): void {
  if (registryCache.size >= MAX_CACHED_PATHS && !registryCache.has(path)) {
    const oldest = registryCache.keys().next().value
    if (oldest !== undefined) registryCache.delete(oldest)
  }
  registryCache.set(path, { stamp, registry })
}
