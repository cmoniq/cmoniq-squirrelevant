/**
 * The atomic write of a file of the machine.
 *
 * A file of the machine that is read by another program while it is written is a file that
 * another program reads half of. The write goes to a file beside it and the old file is
 * replaced by the new one in one step, so a reader sees the old file or the new one.
 */
import { renameSync, writeFileSync } from "node:fs"

/** Writes a text in place of a file, without a reader ever seeing half of it. */
export function writeFileAtomic(path: string, text: string): void {
  const temporary = `${path}.tmp`
  writeFileSync(temporary, text, "utf8")
  renameSync(temporary, path)
}
