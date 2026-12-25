/**
 * The removal of the gateway from a machine.
 *
 * The removal puts the address that was there before the installation back into the settings
 * of every consumer, takes the gateway out of the registry of the tools of the machine and
 * forgets the backup of the upstream: the backup is the memory of the state before the
 * installation, and after the removal there is no state before the installation to remember.
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { dirname } from "node:path"
import { loadConfig } from "../config.js"
import { writeFileAtomic } from "./atomic-write.js"
import { removeJsonMember, replaceJsonValue } from "./json-surgery.js"
import { backupPathFor, readBackup, type BackupRoute } from "./upstream-backup.js"
import { TOOL_NAME, removeToolEntry, registryPath } from "./tools-registry.js"
import { removeUnusedSquirrelevantIdeSlots } from "./ide-hooks.js"
import { removeSquirrelevantSkills } from "./skills.js"
import { clearSquirrelevantInstallIdIfLastPurged } from "./telemetry.js"

/** What the removal was asked to do. */
export interface UninstallOptions {
  /** The file of the configuration of the gateway. */
  readonly configPath: string
  /** Whether the configuration and local recall store of the gateway are removed as well. */
  readonly purge?: boolean
}

/** A way out of a consumer that the removal put back as it was. */
export interface RestoredRoute {
  /** The consumer that the way out belongs to. */
  readonly consumer: string
  /** The file of the consumer. */
  readonly path: string
  /** The path of the key that carried the address. */
  readonly keyPath: readonly string[]
  /** The address that the key carries now. */
  readonly to: string
}

/** What the removal did to the machine. */
export interface UninstallResult {
  /** The file of the configuration of the gateway. */
  readonly configPath: string
  /** Whether the configuration of the gateway was removed. */
  readonly configRemoved: boolean
  /** Whether the local recall store of the gateway was removed. */
  readonly storeRemoved: boolean
  /** The file of the backup of the upstream. */
  readonly backupPath: string
  /** The ways out that were put back as they were. */
  readonly restored: readonly RestoredRoute[]
  /** The file of the registry of the tools of the machine. */
  readonly registryPath: string
  /** Whether the entry of the gateway was taken out of the registry. */
  readonly registryEntryRemoved: boolean
  /** Skill and rizzplay files removed during uninstall. */
  readonly skillsRemoved: readonly string[]
  /** Agentic IDEs whose shared ide-adapter plugin slot was removed. */
  readonly slotsRemoved: readonly string[]
  /** Other registered tools for which shared IDE plugin slots were preserved. */
  readonly slotsPreservedFor: readonly string[]
}

/** The outcome of the removal: what it did, or why it did nothing. */
export type UninstallOutcome = { ok: true; result: UninstallResult } | { ok: false; reason: string }

/**
 * Takes the gateway off a machine.
 *
 * A removal without the backup of the upstream cannot put back what was there before the
 * installation, and it says so instead of pretending.
 */
export function runUninstall(options: UninstallOptions): UninstallOutcome {
  const backupPath = backupPathFor(options.configPath)
  const backup = readBackup(backupPath)
  if (backup === undefined) {
    return { ok: false, reason: uninstallWithoutBackup(backupPath) }
  }
  const restored = restoreConsumers(backup.routes)
  const skillsRemoved = removeSquirrelevantSkills().removed
  const registryEntryRemoved = removeToolEntry(TOOL_NAME)
  const ideSlots = removeUnusedSquirrelevantIdeSlots()
  rmSync(backupPath, { force: true })
  const { configRemoved, storeRemoved } = purgeGatewayData(options)
  if (options.purge === true) {
    clearSquirrelevantInstallIdIfLastPurged()
  }
  return {
    ok: true,
    result: {
      configPath: options.configPath,
      configRemoved,
      storeRemoved,
      backupPath,
      restored,
      registryPath: registryPath(),
      registryEntryRemoved,
      skillsRemoved,
      slotsRemoved: ideSlots.slotsRemoved,
      slotsPreservedFor: ideSlots.slotsPreservedFor,
    },
  }
}

/** The reason why the removal changed nothing, and the command that does it. */
function uninstallWithoutBackup(backupPath: string): string {
  return [
    "REFUSED: the removal of the gateway cannot put back what was not remembered.",
    `There is no backup of the upstream at ${backupPath}, so the settings of the consumers cannot be restored.`,
    "Run: squirrelevant init --yes   (to install the gateway and to write the backup of the upstream)",
    "Run: squirrelevant doctor        (to see the state of the gateway on this machine)",
  ].join("\n")
}

/**
 * Puts the settings of the consumers back as they were before the installation.
 *
 * The settings of one consumer are written in one step: a reader of the file sees the file as
 * it was or the file as it is.
 */
function restoreConsumers(routes: readonly BackupRoute[]): RestoredRoute[] {
  const files = new Map<string, BackupRoute[]>()
  for (const route of routes) {
    const entries = files.get(route.path)
    if (entries === undefined) files.set(route.path, [route])
    else entries.push(route)
  }
  const restored: RestoredRoute[] = []
  for (const [path, entries] of files) {
    if (!existsSync(path)) continue
    let text = readFileSync(path, "utf8")
    for (const entry of entries) {
      text = restoreRoute(text, entry)
      restored.push({
        consumer: entry.consumer,
        path: entry.path,
        keyPath: entry.keyPath,
        to: entry.baseUrl ?? "(the key was absent)",
      })
    }
    writeFileAtomic(path, text)
  }
  return restored
}

/** Puts one way out of a consumer back as it was before the installation. */
function restoreRoute(text: string, route: BackupRoute): string {
  if (route.parentText === undefined) {
    return removeJsonMember(text, route.parentPath)
  }
  return replaceJsonValue(text, route.parentPath, route.parentText)
}

/** Remove the gateway configuration and local recall store when `--purge` is passed. */
function purgeGatewayData(options: UninstallOptions): { readonly configRemoved: boolean; readonly storeRemoved: boolean } {
  if (options.purge !== true) return { configRemoved: false, storeRemoved: false }
  let storeRemoved = false
  if (existsSync(options.configPath)) {
    const loaded = loadConfig(options.configPath)
    if (loaded.ok && existsSync(loaded.config.storePath)) {
      rmSync(loaded.config.storePath, { recursive: true, force: true })
      storeRemoved = true
    }
    rmSync(options.configPath, { force: true })
    return { configRemoved: true, storeRemoved }
  }
  return { configRemoved: false, storeRemoved }
}

/** The folder that holds the configuration of the gateway, made when it is not there. */
export function configFolder(configPath: string): string {
  const slash = configPath.lastIndexOf("/")
  const folder = slash > 0 ? configPath.slice(0, slash) : "."
  mkdirSync(folder, { recursive: true })
  return folder
}
