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

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { reportNote, reportWarning } from "./logging/output.js"
import { recallSweepWarning } from "./refusals.js"

/** The shortest time between two sweeps of a store, when nothing else names one. */
export const DEFAULT_PRUNE_INTERVAL_MS = 10 * 60 * 1000

/** The number of files a store keeps, when nothing else names one (0 lets the store grow). */
export const DEFAULT_MAX_RECALL_FILES = 10_000

/** The number of store directories whose last sweep the store remembers. */
const MAX_TRACKED_DIRECTORIES = 64

/**
 * The time of the last sweep of every store directory.
 *
 * The store of a call is a new one every time, so the sweeps would run on every cut without
 * this memory; the memory is bounded, so a machine that changes its store now and then does
 * not fill the memory of the process with the names of its folders.
 */
const LAST_SWEEP_BY_DIRECTORY = new Map<string, number>()

/** The knobs of the hygiene of a store. */
export interface RecallStoreOptions {
  /** The shortest time between two sweeps of the store, in milliseconds. */
  readonly pruneIntervalMs?: number
  /** The number of files the store keeps; the oldest files go when there are more (0 lets the store grow). */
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
 * The store keeps what is cut for the time that the configuration sets; what is older than
 * that time is gone the next time that it is asked for, and the store sweeps itself when a
 * cut is written, so that the files of the cuts that are gone do not wait for the next read.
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
   * Tells whether every id of a cut is already stored on disk.
   *
   * Re-applying committed cuts skips redundant writes and preserves each cut's original timestamp.
   */
  hasAll(ids: readonly string[]): boolean {
    return ids.length > 0 && ids.every((id) => existsSync(this.pathOf(id)))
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
    const stamp = new Date(storedAt)
    for (const id of cut.ids) {
      const filePath = this.pathOf(id)
      const entry: StoredCut = { ids: cut.ids, kind: cut.kind, text: cut.text, storedAt }
      writeFileSync(filePath, JSON.stringify(entry), "utf8")
      // The time of the cut stands in the file twice: in the text of the entry and in the
      // time of the file. The sweep reads the time of the file and the read of an entry
      // reads the time in the text, so the two have to be the same number.
      utimesSync(filePath, stamp, stamp)
    }
    if (this.sweepDue(storedAt)) {
      try {
        this.pruneExpired()
      } catch (reason) {
        // A sweep that fails keeps the store as it is: the cut is already kept, and the
        // next write sweeps again.
        reportSweepFailure(this.directory, reason)
      }
    }
  }

  /**
   * Takes out of the store what the store may not keep.
   *
   * What is older than the time that the configuration sets is gone, and what is over the
   * cap of files is gone as well, the oldest of it first: the store of a long session stays
   * of a size that the machine can hold. The time of a file is the time the store took the
   * text in it, so the sweep and the read of an entry agree on what is old.
   *
   * A store that is not there yet has nothing to sweep; a store that cannot be read is an
   * error, and the caller has to hear about it.
   */
  pruneExpired(): number {
    const nowMs = this.now()
    rememberSweep(this.directory, nowMs)
    let names: string[]
    try {
      names = readdirSync(this.directory)
    } catch (reason) {
      if (isMissingStore(reason)) return 0
      throw reason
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
        removed += removeFile(target)
      } else {
        surviving.push({ name, mtimeMs })
      }
    }
    if (this.maxFiles > 0 && surviving.length > this.maxFiles) {
      surviving.sort((a, b) => a.mtimeMs - b.mtimeMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      const excess = surviving.length - this.maxFiles
      for (let i = 0; i < excess; i += 1) {
        removed += removeFile(join(this.directory, surviving[i]!.name))
      }
    }
    return removed
  }

  /** Whether enough time has passed since the last sweep of this store directory. */
  private sweepDue(nowMs: number): boolean {
    if (this.pruneIntervalMs <= 0) return true
    const last = LAST_SWEEP_BY_DIRECTORY.get(this.directory)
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

/**
 * Sweeps the store of the recall and says what it did.
 *
 * The gateway sweeps the store when it starts, so that the files of the cuts that are older
 * than the time the configuration sets do not wait for the next write. A sweep that fails is
 * a warning of the run: the store of a machine that cannot be read stays as it is.
 */
export function sweepRecallStore(storePath: string, retentionSeconds: number): number {
  try {
    const removed = new RecallStore(storePath, retentionSeconds).pruneExpired()
    if (removed > 0) {
      reportNote("the store of the recall was swept", "squirrelevant.recall.swept", {
        path: storePath,
        removed,
      })
    }
    return removed
  } catch (reason) {
    reportSweepFailure(storePath, reason)
    return 0
  }
}

/** Reports a sweep of the store of the recall that did not go through. */
function reportSweepFailure(path: string, reason: unknown): void {
  const cause = reason instanceof Error ? reason : new Error(String(reason))
  reportWarning(recallSweepWarning(path, cause.message), "squirrelevant.recall.sweep_failed", cause, {
    path,
  })
}

/**
 * Tells whether a failure of the store means that the store is not there.
 *
 * A store that no cut has ever reached does not exist yet, and that is no failure: the
 * sweep of it has nothing to do. Every other failure is a failure of the machine.
 */
function isMissingStore(reason: unknown): boolean {
  const code = (reason as NodeJS.ErrnoException | undefined)?.code
  return code === "ENOENT"
}

/**
 * Takes a file of the store away and tells whether it is gone.
 *
 * A file that another process took away first is a file that is gone: the store is as it
 * should be, and the sweep counts what it took itself.
 */
function removeFile(path: string): number {
  try {
    unlinkSync(path)
    return 1
  } catch {
    return 0
  }
}

/** Remembers the time of the last sweep of a directory and forgets the oldest ones. */
function rememberSweep(directory: string, atMs: number): void {
  LAST_SWEEP_BY_DIRECTORY.set(directory, atMs)
  while (LAST_SWEEP_BY_DIRECTORY.size > MAX_TRACKED_DIRECTORIES) {
    const oldest = LAST_SWEEP_BY_DIRECTORY.keys().next().value
    if (oldest === undefined) break
    LAST_SWEEP_BY_DIRECTORY.delete(oldest)
  }
}
