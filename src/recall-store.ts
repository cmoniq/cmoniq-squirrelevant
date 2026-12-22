/**
 * The store of what the control cut.
 *
 * The store belongs to the machine of the developer and holds nothing of the rattorney
 * store: what the control cut is kept under the ids that the note in its place names, so
 * that the developer gets it back by those ids (SRQ-SRT-005).
 *
 * The store is a directory of small files, one for every id that a note names. A file is
 * enough: what is cut is read once and written once, and a directory of files survives a
 * restart of the gateway without a database.
 */

import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** Default minimum interval between proactive expiry and cap sweeps on put(). */
export const DEFAULT_PRUNE_INTERVAL_MS = 10 * 60 * 1000

/** Default maximum number of recall entries retained on disk (0 disables the cap). */
export const DEFAULT_MAX_RECALL_FILES = 10_000

/** Last prune timestamp per store directory so per-request RecallStore instances stay throttled. */
const LAST_PRUNE_BY_DIR = new Map<string, number>()

/** Optional tuning knobs for recall store retention hygiene. */
export interface RecallStoreOptions {
  /** Minimum interval between proactive sweeps triggered from put(). */
  readonly pruneIntervalMs?: number
  /** Upper bound on recall files kept in the store directory (0 disables the cap). */
  readonly maxFiles?: number
}

/** What was cut, as the store keeps it. */
export interface StoredCut {
  /** The ids that the note of the cut names. */
  readonly ids: readonly string[]
  /** What was cut: a context area, a context section, or a span of the context. */
  readonly kind: "area" | "section" | "span"
  /** The text of what was cut, as it was before the cut. */
  readonly text: string
  /** The time when the store took the text. */
  readonly storedAt: number
}

/**
 * The store of what the control cut.
 *
 * The store keeps what is cut for the time that the configuration sets; expired entries
 * are evicted on read and proactively swept on write so disk usage stays bounded.
 */
export class RecallStore {
  private readonly pruneIntervalMs: number
  private readonly maxFiles: number

  constructor(
    /** The directory of the store. */
    private readonly directory: string,
    /** The time what is cut is kept, in seconds. */
    private readonly retentionSeconds: number,
    /** The clock of the store; the tests give their own. */
    private readonly now: () => number = () => Date.now(),
    options: RecallStoreOptions = {},
  ) {
    this.pruneIntervalMs = options.pruneIntervalMs ?? DEFAULT_PRUNE_INTERVAL_MS
    this.maxFiles = options.maxFiles ?? DEFAULT_MAX_RECALL_FILES
  }

  /**
   * Keeps what was cut under every id that its note names.
   *
   * The note of a context area names the ids of its two landmarks and the note of a
   * context section names its own id, so one area is kept under two ids.
   */
  put(cut: { ids: readonly string[]; kind: StoredCut["kind"]; text: string }): void {
    mkdirSync(this.directory, { recursive: true })
    const storedAt = this.now()
    const syntheticClock = Math.abs(storedAt - Date.now()) > 1000
    for (const id of cut.ids) {
      const filePath = this.pathOf(id)
      const entry: StoredCut = { ids: cut.ids, kind: cut.kind, text: cut.text, storedAt }
      writeFileSync(filePath, JSON.stringify(entry), "utf8")
      if (syntheticClock) {
        const stamp = new Date(storedAt)
        utimesSync(filePath, stamp, stamp)
      }
    }
    if (this.pruneDue(storedAt)) {
      this.pruneExpired()
    }
  }

  /**
   * Delete expired recall files and evict oldest entries above `maxFiles`.
   *
   * Uses file mtime so large directories prune in linear stat time without parsing every JSON file.
   */
  pruneExpired(): number {
    const nowMs = this.now()
    LAST_PRUNE_BY_DIR.set(this.directory, nowMs)
    let names: string[]
    try {
      names = readdirSync(this.directory)
    } catch {
      return 0
    }
    const cutoff = nowMs - this.retentionSeconds * 1000
    const surviving: { name: string; mtimeMs: number }[] = []
    let removed = 0
    for (const name of names) {
      if (!name.endsWith(".json")) continue
      const target = join(this.directory, name)
      let mtimeMs: number
      try {
        mtimeMs = statSync(target).mtimeMs
      } catch {
        continue
      }
      if (mtimeMs < cutoff) {
        try {
          unlinkSync(target)
          removed += 1
        } catch {
          // Concurrent deletion is benign.
        }
      } else {
        surviving.push({ name, mtimeMs })
      }
    }
    if (this.maxFiles > 0 && surviving.length > this.maxFiles) {
      surviving.sort((a, b) => a.mtimeMs - b.mtimeMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      const excess = surviving.length - this.maxFiles
      for (let i = 0; i < excess; i += 1) {
        try {
          unlinkSync(join(this.directory, surviving[i]!.name))
          removed += 1
        } catch {
          // Concurrent deletion is benign.
        }
      }
    }
    return removed
  }

  /** Whether enough time has passed since the last sweep of this store directory. */
  private pruneDue(nowMs: number): boolean {
    if (this.pruneIntervalMs <= 0) return true
    const last = LAST_PRUNE_BY_DIR.get(this.directory)
    if (last === undefined) return true
    return nowMs - last >= this.pruneIntervalMs
  }

  /**
   * What the store keeps under the given id.
   *
   * Nothing is given when the id is unknown or when what was kept under it is older than
   * the time that the configuration sets: what is not kept any more is not there.
   */
  get(id: string): StoredCut | undefined {
    const path = this.pathOf(id)
    let text: string
    try {
      text = readFileSync(path, "utf8")
    } catch {
      return undefined
    }
    let entry: StoredCut
    try {
      entry = JSON.parse(text) as StoredCut
    } catch {
      return undefined
    }
    if (this.now() - entry.storedAt > this.retentionSeconds * 1000) {
      rmSync(path, { force: true })
      return undefined
    }
    return entry
  }

  /**
   * The ids that the store holds.
   *
   * The ids are the names of the files of the store, so that a refusal can name what the
   * store holds instead of only the id that was asked for.
   */
  ids(): string[] {
    let names: string[]
    try {
      names = readdirSync(this.directory)
    } catch {
      return []
    }
    return names
      .filter((name) => name.endsWith(".json"))
      .map((name) => decodeURIComponent(name.slice(0, -".json".length)))
  }

  /** The file of the store that holds what was cut under the given id. */
  private pathOf(id: string): string {
    return join(this.directory, `${encodeURIComponent(id)}.json`)
  }
}
