/**
 * The version of the tool is the version of its package (SRQ-HRN-044).
 *
 * The manifest of the package is the one place where the version lives: the release writes
 * it there, and the installed package carries the same file. A constant in the source would
 * be a second place, and a second place is a version that lies. These tests read the
 * manifest and ask the tool — the library, and the built command line called from another
 * working directory, the way an installed tool is called — what version it is.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { VERSION } from "../src/index.js"
import { runCli } from "./helpers.js"

/** The root of the package: the folder that holds the manifest of the package. */
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

/** The version of the package, as the manifest of the package names it. */
function manifestVersion(): string {
  const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as {
    version?: unknown
  }
  assert.equal(typeof manifest.version, "string", "the manifest of the package names no version")
  return (manifest.version as string).trim()
}

test("TST-HRN-044: the library tells the version of the package", () => {
  assert.equal(VERSION, manifestVersion())
})

test("TST-HRN-044: the command line prints the version of the package from another working directory", async () => {
  const answer = await runCli(["version"], {}, tmpdir())
  assert.equal(answer.code, 0)
  assert.equal(answer.stdout.trim(), manifestVersion())
})
