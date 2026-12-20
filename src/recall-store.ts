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

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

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
 * The store keeps what is cut for the time that the configuration sets; what is older
 * than that time is gone the next time that it is asked for.
 */
export class RecallStore {
  constructor(
    /** The directory of the store. */
    private readonly directory: string,
    /** The time what is cut is kept, in seconds. */
    private readonly retentionSeconds: number,
    /** The clock of the store; the tests give their own. */
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * Keeps what was cut under every id that its note names.
   *
   * The note of a context area names the ids of its two landmarks and the note of a
   * context section names its own id, so one area is kept under two ids.
   */
  put(cut: { ids: readonly string[]; kind: StoredCut["kind"]; text: string }): void {
    mkdirSync(this.directory, { recursive: true })
    const storedAt = this.now()
    for (const id of cut.ids) {
      const entry: StoredCut = { ids: cut.ids, kind: cut.kind, text: cut.text, storedAt }
      writeFileSync(this.pathOf(id), JSON.stringify(entry), "utf8")
    }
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
