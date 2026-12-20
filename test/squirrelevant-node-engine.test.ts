/**
 * The floor of the tool is the floor of its dependencies (SRQ-HRN-044).
 *
 * npm only warns when a package is installed on a runtime that is older than the floor of
 * one of its dependencies: the program starts and fails later, far from the cause. The
 * floor of the tool is therefore at least the highest floor of the runtime dependencies
 * it resolves — and the test reads the installed tree, so the floor of the tree that runs
 * is the floor that is checked, and not a manifest that lies somewhere else.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/** The root of the package: the folder that holds the manifest of the package. */
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

/** A version of node, as the three numbers that name it. */
interface Version {
  major: number
  minor: number
  patch: number
}

/** A manifest of a package, as far as the test reads it. */
interface Manifest {
  name?: string
  version?: string
  engines?: { node?: string }
  dependencies?: Record<string, string>
}

/** A dependency of the runtime tree, with the floor it asks for. */
interface ResolvedDependency {
  name: string
  version: string
  floor: Version | null
}

/** Reads the manifest at a path. */
function readManifest(path: string): Manifest {
  return JSON.parse(readFileSync(path, "utf8")) as Manifest
}

/**
 * The floor a range names.
 *
 * Only a floor is read: the ranges of the resolved dependencies are floors (`>=22.19.0`),
 * and a range that says more than a floor is an error the test names, because a range it
 * cannot read is a range it cannot check.
 */
function floorOf(range: string, of: string): Version {
  const trimmed = range.trim()
  const text = trimmed.startsWith(">=") ? trimmed.slice(2).trim() : ""
  const numbers = text.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : Number.NaN))
  if (numbers.some((part) => Number.isNaN(part))) {
    throw new Error(`${of} asks for node "${range}" - the test reads a floor (">=<version>") only`)
  }
  const [major = 0, minor = 0, patch = 0] = numbers
  return { major, minor, patch }
}

/** A version as it is written. */
function textOf(version: Version): string {
  return `${version.major}.${version.minor}.${version.patch}`
}

/** The order of two versions: a negative number when the first one is the older one. */
function compareVersions(left: Version, right: Version): number {
  if (left.major !== right.major) return left.major - right.major
  if (left.minor !== right.minor) return left.minor - right.minor
  return left.patch - right.patch
}

/** Whether a version satisfies a floor. */
function allows(version: Version, floor: Version): boolean {
  return compareVersions(version, floor) >= 0
}

/**
 * The version just below a version.
 *
 * A version that carries a patch has the patch below it as its predecessor; a version
 * without one has the minor below it, with the first patch of that minor.
 */
function versionBelow(version: Version): Version {
  if (version.patch > 0) return { major: version.major, minor: version.minor, patch: version.patch - 1 }
  if (version.minor > 0) return { major: version.major, minor: version.minor - 1, patch: 0 }
  return { major: version.major - 1, minor: 0, patch: 0 }
}

/**
 * The manifest of an installed package, found the way node finds the package.
 *
 * The search starts in the folder of the package that wants the dependency and walks up,
 * so the dependencies of a workspace that hoists them into the folder of the repository
 * are found as well as the ones that lie beside the package itself.
 */
function findInstalled(name: string, from: string): string | null {
  let folder = from
  for (;;) {
    const candidate = join(folder, "node_modules", name, "package.json")
    if (existsSync(candidate)) return candidate
    const parent = dirname(folder)
    if (parent === folder) return null
    folder = parent
  }
}

/**
 * The runtime dependencies of the package, as they are installed.
 *
 * The walk follows the dependencies of the dependencies and stops at a package it has
 * already read, so a cycle of dependencies cannot run forever.
 */
function resolvedRuntimeDependencies(): ResolvedDependency[] {
  const manifest = readManifest(join(PACKAGE_ROOT, "package.json"))
  const found: ResolvedDependency[] = []
  const read = new Set<string>()
  const queue = Object.keys(manifest.dependencies ?? {}).map((name) => ({ name, from: PACKAGE_ROOT }))
  while (queue.length > 0) {
    const wanted = queue.shift()
    if (!wanted) break
    const installed = findInstalled(wanted.name, wanted.from)
    if (!installed) {
      throw new Error(
        `the dependency "${wanted.name}" is not installed - the test cannot read the floor it asks for`,
      )
    }
    if (read.has(installed)) continue
    read.add(installed)
    const dependency = readManifest(installed)
    const range = dependency.engines?.node
    found.push({
      name: wanted.name,
      version: dependency.version ?? "unknown",
      floor: range ? floorOf(range, `the dependency "${wanted.name}"`) : null,
    })
    for (const name of Object.keys(dependency.dependencies ?? {})) {
      queue.push({ name, from: dirname(installed) })
    }
  }
  return found
}

/** The range the manifest of the package declares for node. */
function declaredRange(): string {
  const range = readManifest(join(PACKAGE_ROOT, "package.json")).engines?.node
  assert.equal(typeof range, "string", "the manifest of the package names no node floor")
  return range as string
}

/** The floor the manifest of the package declares. */
function declaredFloor(): Version {
  return floorOf(declaredRange(), "the package")
}

test("TST-HRN-044: the floor of the tool covers the floor of every resolved runtime dependency", () => {
  const declared = declaredFloor()
  const dependencies = resolvedRuntimeDependencies()
  assert.ok(
    dependencies.length > 0,
    "the package has no installed runtime dependency to check the floor of the tool against",
  )
  for (const dependency of dependencies) {
    if (!dependency.floor) continue
    assert.ok(
      allows(declared, dependency.floor),
      `the package asks for node "${declaredRange()}" and the dependency "${dependency.name}@${dependency.version}" asks for "${textOf(dependency.floor)}" - the floor of the tool has to cover it`,
    )
  }
})

test("TST-HRN-044: the floor of the tool takes the version it names and refuses the one below it", () => {
  const floor = declaredFloor()
  const below = versionBelow(floor)
  assert.ok(allows(floor, floor), `the floor of the tool refuses the version "${textOf(floor)}" it names`)
  assert.ok(!allows(below, floor), `the floor of the tool takes the version "${textOf(below)}" below it`)
})
