/**
 * Shared `@cmoniq/cmoniq-ide-adapter` plugin-slot lifecycle for squirrelevant (SRQ-SRT-020).
 *
 * Registers `createSquirrelevantTool` in `cmoniq-tools.json`, installs shared IDE plugin slots
 * for standalone use, checks them in `doctor`, and removes them on `uninstall` only when no
 * other registered tool still declares `ideHooks`.
 */

import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { cmoniqToolsPath, readCmoniqToolsRegistry, type CmoniqIdeHook, type CmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import {
  detectEnabledIdes,
  detectInstalledIdes,
  inspectIdePlugins,
  installIdePlugin,
  isIdeEnabledInRegistry,
  readRegisteredIdeHooks,
  uninstallIdePlugin,
  type AgenticIde,
} from "@cmoniq/cmoniq-ide-adapter"
import { detectRoutes, type IdeSelection } from "./consumers.js"
import type { DoctorCheck } from "./doctor.js"
import { skillEnv } from "./skills.js"
import { TOOL_NAME, readToolEntry, registryPath } from "./tools-registry.js"

/** Exported factory name loaded by `@cmoniq/cmoniq-ide-adapter`. */
export const IDE_HOOK_CREATE_EXPORT = "createSquirrelevantTool"

/** Maximum parent directories traversed while locating the package root. */
const MAX_ROOT_SEARCH_DEPTH = 6

/** Result of installing shared IDE plugin slots during `init` or `update`. */
export interface IdeSlotInstallSummary {
  readonly ides: readonly AgenticIde[]
  readonly written: readonly string[]
  readonly failures: readonly string[]
}

/** Result of refcounted IDE plugin-slot teardown during `uninstall`. */
export interface IdeSlotRemoveSummary {
  readonly slotsRemoved: readonly AgenticIde[]
  readonly slotFilesRemoved: readonly string[]
  readonly slotsPreservedFor: readonly string[]
}

/** Resolves the `ideHooks` registration record pointing at squirrelevant's compiled public entry. */
export function squirrelevantIdeHookEntry(
  start: string = dirname(fileURLToPath(import.meta.url)),
): CmoniqIdeHook {
  const pkgRoot = findPackageRoot(start) ?? resolve(start, "../..")
  return {
    id: TOOL_NAME,
    entry: join(pkgRoot, "dist", "src", "index.js"),
    create: IDE_HOOK_CREATE_EXPORT,
  }
}

/** Installs shared `cmoniq-ide-adapter` plugin slots for the requested or detected IDEs. */
export function installSquirrelevantIdeSlots(options: {
  readonly ide: IdeSelection
  readonly env?: NodeJS.ProcessEnv
  readonly registerWithIde?: boolean
}): IdeSlotInstallSummary {
  const rawEnv = options.env ?? process.env
  const slotEnv = skillEnv(rawEnv)
  const ides = slotIdesForSelection(options.ide, slotEnv)
  if (ides.length === 0) return { ides: [], written: [], failures: [] }
  // Isolated test homes (`SQUIRRELEVANT_HOME`) skip spawning host IDE CLIs unless explicitly requested.
  const registerWithIde =
    options.registerWithIde ?? (rawEnv["SQUIRRELEVANT_HOME"]?.trim() ? false : true)
  const result = installIdePlugin({ env: slotEnv, ides: [...ides], registerWithIde })
  return {
    ides: result.slots.map((slot) => slot.ide),
    written: result.written,
    failures: result.failures,
  }
}

/** Removes shared IDE plugin slots only when no remaining registered tool declares `ideHooks`. */
export function removeUnusedSquirrelevantIdeSlots(
  env: NodeJS.ProcessEnv = process.env,
): IdeSlotRemoveSummary {
  const slotEnv = skillEnv(env)
  const remainingTools = [...new Set(readRegisteredIdeHooks({ env: slotEnv }).map((hook) => hook.tool))]
  if (remainingTools.length > 0) {
    return { slotsRemoved: [], slotFilesRemoved: [], slotsPreservedFor: remainingTools }
  }
  const ides = slotIdesForSelection("auto", slotEnv, { includeDisabled: true })
  if (ides.length === 0) {
    return { slotsRemoved: [], slotFilesRemoved: [], slotsPreservedFor: [] }
  }
  const result = uninstallIdePlugin({ env: slotEnv, ides: [...ides] })
  return {
    slotsRemoved: result.removedIdes,
    slotFilesRemoved: result.removed,
    slotsPreservedFor: [],
  }
}

/** Checks `tools.squirrelevant.ideHooks` registration and shared IDE plugin-slot health for `doctor`. */
export function checkSquirrelevantIdeHooks(env: NodeJS.ProcessEnv = process.env): DoctorCheck {
  const entry = readToolEntry(TOOL_NAME, env)
  const hooks = Array.isArray(entry?.ideHooks) ? entry.ideHooks : []
  const ownHook = hooks.find((hook) => hook.create === IDE_HOOK_CREATE_EXPORT)
  if (!ownHook || typeof ownHook.entry !== "string" || ownHook.entry.length === 0) {
    return {
      name: "ide hooks",
      ok: false,
      detail: `tools.squirrelevant has no registered ideHooks entry in ${registryPath(env)}`,
      remediation: "squirrelevant update",
    }
  }
  if (!existsSync(ownHook.entry)) {
    return {
      name: "ide hooks",
      ok: false,
      detail: `registered ideHook entry is missing on disk: ${ownHook.entry}`,
      remediation: "squirrelevant update",
    }
  }
  const slotEnv = skillEnv(env)
  const detected = slotIdesForSelection("auto", slotEnv)
  if (detected.length === 0) {
    return {
      name: "ide hooks",
      ok: true,
      detail: "ideHooks registered; no agentic IDE detected on this machine",
    }
  }
  const inspection = inspectIdePlugins({ env: slotEnv, ides: [...detected] })
  const missing = inspection.slots.filter((slot) => !slot.installed)
  if (missing.length > 0) {
    return {
      name: "ide hooks",
      ok: false,
      detail: `shared ide-adapter plugin slot missing for: ${missing.map((slot) => slot.ide).join(", ")}`,
      remediation: "squirrelevant update",
    }
  }
  return {
    name: "ide hooks",
    ok: true,
    detail: `ideHooks registered and plugin slot installed for: ${inspection.slots.map((slot) => slot.ide).join(", ")}`,
  }
}

/** Maps squirrelevant's `--ide` selection onto `ide-adapter` slot targets, honoring disabled IDEs. */
function slotIdesForSelection(
  selection: IdeSelection,
  env: NodeJS.ProcessEnv,
  options: { readonly includeDisabled?: boolean } = {},
): readonly AgenticIde[] {
  if (selection === "none") return []
  if (selection === "claude-code" || selection === "opencode") return [selection]
  if (options.includeDisabled === true) {
    const ides = new Set<AgenticIde>(detectInstalledIdes(env))
    for (const route of detectRoutes("auto")) ides.add(route.consumer)
    return [...ides]
  }
  const ides = new Set<AgenticIde>(detectEnabledIdes(env, TOOL_NAME))
  let registry: CmoniqToolsRegistry | undefined
  try {
    registry = readCmoniqToolsRegistry(cmoniqToolsPath(env))
  } catch {
    registry = undefined
  }
  for (const route of detectRoutes("auto")) {
    if (registry === undefined || isIdeEnabledInRegistry(registry, route.consumer, TOOL_NAME)) {
      ides.add(route.consumer)
    }
  }
  return [...ides]
}

/** Walks upward from `start` to locate the package directory containing `package.json`. */
function findPackageRoot(start: string): string | undefined {
  let cursor = start
  for (let depth = 0; depth < MAX_ROOT_SEARCH_DEPTH; depth += 1) {
    if (existsSync(join(cursor, "package.json"))) return cursor
    const parent = dirname(cursor)
    if (parent === cursor) return undefined
    cursor = parent
  }
  return undefined
}
