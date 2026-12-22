/**
 * Live mtime-cached Cmoniq runtime toggle check for squirrelevant passthrough mode.
 *
 * Reads `~/.config/cmoniq/cmoniq-tools.json` via `@cmoniq/cmoniq-config` and falls back to
 * enabled on missing or malformed registries so live HTTP model calls are never refused.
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

/** Empty registry representing default-enabled state when absent or unreadable. */
const EMPTY_REGISTRY: CmoniqToolsRegistry = { version: 1, tools: {} }

/** Stamp token representing a missing registry file. */
const MISSING_STAMP = "missing"

/** Maximum distinct registry paths retained in the in-memory stat cache. */
const MAX_CACHED_PATHS = 16

interface CachedRegistryEntry {
  readonly stamp: string
  readonly registry: CmoniqToolsRegistry
}

const registryCache = new Map<string, CachedRegistryEntry>()

/** Clear the in-memory registry stat cache (primarily for tests). */
export function clearRuntimeToggleCache(): void {
  registryCache.clear()
}

/** Compute an inode + mtime + ctime + size stamp so atomic writes invalidate immediately. */
function registryStamp(path: string): string {
  try {
    const info = statSync(path)
    return `${info.ino}:${info.mtimeMs}:${info.ctimeMs}:${info.size}`
  } catch {
    return MISSING_STAMP
  }
}

/** Evaluate whether Cmoniq runtime toggles allow squirrelevant to prune model calls. */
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

function cacheRegistry(path: string, stamp: string, registry: CmoniqToolsRegistry): void {
  if (registryCache.size >= MAX_CACHED_PATHS && !registryCache.has(path)) {
    const oldest = registryCache.keys().next().value
    if (oldest !== undefined) registryCache.delete(oldest)
  }
  registryCache.set(path, { stamp, registry })
}
