/**
 * The backup of the upstream: the values of the consumers as they were before the installation.
 *
 * The backup is written once and never written again: it is the memory of the state before the
 * installation, and a state that is remembered wrongly is worse than a state that is not
 * remembered at all. A second run of the installation reads it and keeps it.
 */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, win32 } from "node:path"
import { writeFileAtomic } from "./atomic-write.js"

/** What the backup remembers of one way out of a consumer. */
export interface BackupRoute {
  /** The consumer that the way out belongs to. */
  readonly consumer: string
  /** The file of the consumer. */
  readonly path: string
  /** The path of the key that carried the address. */
  readonly keyPath: readonly string[]
  /** The path of the object that held the key. */
  readonly parentPath: readonly string[]
  /** The text of the object that held the key, as it was before the installation. */
  readonly parentText?: string
  /** The address that the key carried, as it was before the installation. */
  readonly baseUrl?: string
}

/** The backup of the upstream. */
export interface UpstreamBackup {
  /** The shape of the file. */
  readonly version: number
  /** The moment the backup was written. */
  readonly createdAt: string
  /** The port of the gateway. */
  readonly port: number
  /** The ways out of the consumers, as they were before the installation. */
  readonly routes: readonly BackupRoute[]
  /** The upstream of every name of the chain. */
  readonly upstreams: Record<string, string>
}

/** The shape of the file of the backup. */
export const BACKUP_VERSION = 1

/** Filename of the upstream backup stored beside the configuration file. */
export const BACKUP_FILENAME = "upstream-backup.json"

/** Whether a path uses Windows backslash or drive-letter syntax (also detectable on POSIX). */
function isWindowsPath(filePath: string): boolean {
  return filePath.includes("\\") || /^[a-zA-Z]:/.test(filePath)
}

/** The file of the backup, beside the file of the configuration. */
export function backupPathFor(configPath: string): string {
  if (isWindowsPath(configPath)) {
    return win32.join(win32.dirname(configPath), BACKUP_FILENAME)
  }
  return join(dirname(configPath), BACKUP_FILENAME)
}

/** Reads the backup of the upstream, when the machine holds one. */
export function readBackup(path: string): UpstreamBackup | undefined {
  if (!existsSync(path)) return undefined
  const text = readFileSync(path, "utf8")
  const parsed = JSON.parse(text) as Partial<UpstreamBackup>
  if (!Array.isArray(parsed.routes)) {
    throw new Error(`the backup ${path} carries no ways out of the consumers`)
  }
  return {
    version: parsed.version ?? BACKUP_VERSION,
    createdAt: parsed.createdAt ?? "",
    port: parsed.port ?? 0,
    routes: parsed.routes,
    upstreams: parsed.upstreams ?? {},
  }
}

/** Writes the backup of the upstream. */
export function writeBackup(path: string, backup: UpstreamBackup): void {
  writeFileAtomic(path, `${JSON.stringify(backup, undefined, 2)}\n`)
}
