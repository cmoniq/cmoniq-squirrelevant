import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * The version of the tool, read from the package at run time.
 *
 * The manifest of the package is the one place where the version lives: the release writes
 * it there, and the installed package carries the same file. A constant in the source would
 * be a second place, and a second place is a version that lies. The path climbs two levels
 * out of the compiled folder, so it points at the package of the source tree and at the
 * package that the tarball installs, wherever that one stands.
 */
export const VERSION: string = packageVersion()

/**
 * Reads the version of the package that the tool belongs to.
 *
 * The manifest is read when the module is loaded, so the command line and the server of the
 * tool tell one version, and they tell the version of the package that carries them.
 */
function packageVersion(): string {
  const manifestPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../package.json")
  let manifest: { version?: unknown }
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { version?: unknown }
  } catch (error) {
    throw new Error(
      `The package of squirrelevant could not be read (${manifestPath}): ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (typeof manifest.version !== "string" || manifest.version.trim() === "") {
    throw new Error(`The package of squirrelevant names no version: ${manifestPath}`)
  }
  return manifest.version.trim()
}
