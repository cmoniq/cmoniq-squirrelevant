/**
 * The skills that the package of the gateway carries with it (SRQ-HRN-104, SRQ-RZL-005).
 *
 * The deck of the skills stands in the package, and `@cmoniq/cmoniq-rizzler` compiles it and
 * writes it into the IDEs of the machine. A home that is named by `SQUIRRELEVANT_HOME`
 * holds the skills of that home alone, so that a test and a run of its own never touch the
 * skills of the developer.
 */
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { CmoniqPushFunction } from "@cmoniq/cmoniq-config"
import {
  checkToolSkills,
  installToolSkills,
  loadRizzdeck,
  pushRizzplay,
  removeToolSkills,
  validateRizzdeck,
  type PushRizzplayOptions,
  type PushRizzplayReport,
  type ToolCheckReport,
  type ToolInstallInput,
  type ToolRemoveReport,
} from "@cmoniq/cmoniq-rizzler"
import { configPath as defaultConfigPath } from "../paths.js"
import type { IdeSelection } from "./consumers.js"
import { TOOL_NAME } from "./tools-registry.js"

/** The folder of the deck of the skills that the package carries with it. */
const DECK_FOLDER_NAME = "rizzdeck"

/** The file of the deck of the skills, in the folder of the deck. */
const DECK_FILE_NAME = "rizzdeck.json"

/** The number of folders that the search for the deck of the skills walks up. */
const MAX_PACKAGE_SEARCH_DEPTH = 6

type RizzlerIde = NonNullable<ToolInstallInput["ides"]>[number]

/**
 * The folder of the deck of the skills that the package carries with it.
 *
 * The folder is looked for from the place of the module upwards, because the package is
 * built into `dist/src` and the source stands in `src`, and the deck of the skills is
 * beside both of them.
 */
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
 * The environment that the writing of the skills works in.
 *
 * A home that is named by `SQUIRRELEVANT_HOME` holds the skills of that home alone: the
 * home of the developer and the roots of the machine are not touched by a test and not by a
 * run of its own.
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

/** The IDEs that the choice of the command line names, when it names any. */
function skillIdesFor(selection: IdeSelection): readonly RizzlerIde[] | undefined {
  if (selection === "auto") return undefined
  if (selection === "none") return []
  return [selection]
}

/**
 * Require the bundled rizzdeck folder of the package, failing loudly when missing (SRQ-SRT-017).
 */
export function requireSquirrelevantDeckFolder(start?: string): string {
  const deckFolder = squirrelevantDeckFolder(start)
  if (deckFolder === undefined) {
    throw new Error(
      `ERROR: the bundled rizzdeck of ${TOOL_NAME} is missing (expected ${DECK_FOLDER_NAME}/${DECK_FILE_NAME}).`,
    )
  }
  return deckFolder
}

/**
 * The deck of the skills that the package carries with it.
 *
 * A package without a deck carries no skills, and the gateway says so instead of writing
 * nothing and reporting that it did.
 */
function loadBundledDeck(): { readonly deckFolder: string; readonly deck: ReturnType<typeof loadRizzdeck> } {
  const deckFolder = requireSquirrelevantDeckFolder()
  const deck = loadRizzdeck(deckFolder)
  validateRizzdeck(deck)
  return { deckFolder, deck }
}

/** Resolve the pushFunction record for `tools.squirrelevant` in `cmoniq-tools.json` (SRQ-SRT-017). */
export function squirrelevantPushFunction(deckFolder: string): CmoniqPushFunction {
  return { entry: resolve(deckFolder, "../dist/src/lifecycle/skills.js"), push: "pushSquirrelevantRizzplay" }
}

/** Rizzplay push function invoked by rizzstructions to refresh squirrelevant's compiled rizzplay (SRQ-SRT-017). */
export function pushSquirrelevantRizzplay(options: PushRizzplayOptions = {}): PushRizzplayReport {
  const deckFolder = squirrelevantDeckFolder()
  const env = skillEnv(options.env ?? process.env)
  const activeConfig = env["SQUIRRELEVANT_CONFIG"] ?? defaultConfigPath(env)
  return pushRizzplay({
    tool: TOOL_NAME,
    ...(deckFolder === undefined ? {} : { deckFolder }),
    configFiles: [activeConfig],
    env,
    dryRun: options.dryRun,
    base: options.base,
  })
}

/** Writes the skills of the package into the IDEs that the command line names. */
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
    pushFunction: squirrelevantPushFunction(deckFolder),
    ...(ides === undefined ? {} : { ides }),
    env: skillEnv(options.env),
  })
  return [...report.written, ...report.rizzplays]
}

/** The skills of the machine that differ from the deck of the package. */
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

/** Takes the skills of the package out of the IDEs of the machine. */
export function removeSquirrelevantSkills(
  options: { readonly env?: NodeJS.ProcessEnv } = {},
): ToolRemoveReport {
  return removeToolSkills({
    tool: TOOL_NAME,
    env: skillEnv(options.env),
  })
}
