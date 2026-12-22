/**
 * Bundled rizzdeck skill delivery, drift checking, and cleanup for squirrelevant.
 *
 * Delegates skill compilation and IDE/rizzplay placement to `@cmoniq/cmoniq-rizzler`,
 * while honoring `SQUIRRELEVANT_HOME` isolation whenever tests or callers override it.
 */
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  checkToolSkills,
  installToolSkills,
  loadRizzdeck,
  removeToolSkills,
  validateRizzdeck,
  type ToolCheckReport,
  type ToolInstallInput,
  type ToolRemoveReport,
} from "@cmoniq/cmoniq-rizzler"
import type { IdeSelection } from "./consumers.js"
import { TOOL_NAME } from "./tools-registry.js"

/** Folder holding the bundled rizzdeck inside the squirrelevant package. */
const DECK_FOLDER_NAME = "rizzdeck"

/** Manifest filename inside the rizzdeck folder. */
const DECK_FILE_NAME = "rizzdeck.json"

/** Maximum parent directory hops when resolving the package root from `src/` or `dist/src/`. */
const MAX_PACKAGE_SEARCH_DEPTH = 6

type RizzlerIde = NonNullable<ToolInstallInput["ides"]>[number]

/** Locate the bundled `rizzdeck/` directory shipped inside the squirrelevant package. */
export function squirrelevantDeckFolder(
  start: string = dirname(fileURLToPath(import.meta.url)),
): string | undefined {
  let folder = start
  for (let depth = 0; depth < MAX_PACKAGE_SEARCH_DEPTH; depth += 1) {
    const candidate = join(folder, DECK_FOLDER_NAME)
    if (existsSync(join(candidate, DECK_FILE_NAME))) return candidate
    const parent = dirname(folder)
    if (parent === folder) return undefined
    folder = parent
  }
  return undefined
}

/**
 * Build the environment passed to `@cmoniq/cmoniq-rizzler`.
 *
 * When `SQUIRRELEVANT_HOME` is explicitly set, redirect `HOME` and XDG roots beneath it so
 * skill delivery, drift checks, and removal stay isolated from the developer's real home.
 */
export function skillEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const isolated = env["SQUIRRELEVANT_HOME"]?.trim()
  if (isolated === undefined || isolated.length === 0) return env
  const configHome = join(isolated, ".config")
  return {
    ...env,
    HOME: isolated,
    XDG_CONFIG_HOME: configHome,
    XDG_DATA_HOME: join(isolated, ".local", "share"),
    XDG_STATE_HOME: join(isolated, ".local", "state"),
    XDG_CACHE_HOME: join(isolated, ".cache"),
    OPENCODE_CONFIG_DIR: join(configHome, "opencode"),
    CODEX_HOME: join(isolated, ".codex"),
    ANTIGRAVITY_WINDOWS_CONFIG_DIR: "",
  }
}

/** Map squirrelevant's `--ide` selection to rizzler's IDE list (`undefined` = auto-detect). */
function skillIdesFor(selection: IdeSelection): readonly RizzlerIde[] | undefined {
  if (selection === "auto") return undefined
  if (selection === "none") return []
  return [selection]
}

/** Load and validate squirrelevant's bundled rizzdeck or fail loudly if absent. */
function loadBundledDeck(): { readonly deckFolder: string; readonly deck: ReturnType<typeof loadRizzdeck> } {
  const deckFolder = squirrelevantDeckFolder()
  if (deckFolder === undefined) {
    throw new Error(
      `ERROR: the bundled rizzdeck of ${TOOL_NAME} is missing (expected ${DECK_FOLDER_NAME}/${DECK_FILE_NAME}).`,
    )
  }
  const deck = loadRizzdeck(deckFolder)
  validateRizzdeck(deck)
  return { deckFolder, deck }
}

/** Deliver squirrelevant's bundled skills (or rizzplay when governed by rizzstructions). */
export function deliverSquirrelevantSkills(options: {
  readonly configPath: string
  readonly ide: IdeSelection
  readonly env?: NodeJS.ProcessEnv
}): readonly string[] {
  const { deckFolder, deck } = loadBundledDeck()
  const ides = skillIdesFor(options.ide)
  const report = installToolSkills({
    tool: TOOL_NAME,
    deck,
    deckFolder,
    configFiles: [options.configPath],
    ...(ides === undefined ? {} : { ides }),
    env: skillEnv(options.env),
  })
  return [...report.written, ...report.rizzplays]
}

/** Check installed squirrelevant skills against the bundled rizzdeck without writing disk. */
export function checkSquirrelevantSkills(options: {
  readonly configPath: string
  readonly env?: NodeJS.ProcessEnv
}): ToolCheckReport {
  const { deckFolder, deck } = loadBundledDeck()
  return checkToolSkills({
    tool: TOOL_NAME,
    deck,
    deckFolder,
    configFiles: [options.configPath],
    env: skillEnv(options.env),
  })
}

/** Remove rizzler-managed squirrelevant skills and rizzplays recorded in the tools registry. */
export function removeSquirrelevantSkills(
  options: { readonly env?: NodeJS.ProcessEnv } = {},
): ToolRemoveReport {
  return removeToolSkills({
    tool: TOOL_NAME,
    env: skillEnv(options.env),
  })
}
