/**
 * The levels of the command line.
 *
 * A level is a word of the path of the command line: the tool itself, a command, a
 * subcommand. Every level knows its own words and its own flags, so that the usage of a
 * level can be printed and an unknown word can be refused with the words of that level.
 */

/** One level of the command line. */
export interface LevelNode {
  /** The word that names the level. */
  readonly name: string
  /** What the level does, in one line. */
  readonly summary: string
  /** The synopsis of the level, without the path that leads to it. */
  readonly usage: string
  /** The flags of the level. */
  readonly flags: readonly string[]
  /** The levels below this one. */
  readonly children: readonly LevelNode[]
}

/** The level the words of a command line address. */
export interface ResolvedLevel {
  /** The words that led to the level. */
  readonly path: readonly string[]
  /** The level itself. */
  readonly level: LevelNode
  /** The word of the command line that the level does not know. */
  readonly unknownCommand?: string
}

/**
 * The level of a path of words.
 *
 * The path is the list of the words that led to the level: the level itself is undefined
 * when the path names no level.
 */
export function findLevel(root: LevelNode, path: readonly string[]): LevelNode | undefined {
  let current: LevelNode = root
  for (const word of path) {
    const child: LevelNode | undefined = current.children.find((entry) => entry.name === word)
    if (!child) return undefined
    current = child
  }
  return current
}

/**
 * The level the words of a command line address.
 *
 * The words of the command line are the words before the first flag; a word that the
 * level does not know is the unknown command of that level. A level without words below
 * it takes values, so the first word that names no level ends the path there.
 */
export function resolveLevel(root: LevelNode, argv: readonly string[]): ResolvedLevel {
  const path: string[] = []
  let current: LevelNode = root
  for (const word of argv) {
    if (word.startsWith("-")) break
    const child: LevelNode | undefined = current.children.find((entry) => entry.name === word)
    if (!child) {
      if (current.children.length === 0) break
      return { path, level: current, unknownCommand: word }
    }
    path.push(word)
    current = child
  }
  return { path, level: current }
}

/**
 * The usage of a level.
 *
 * The usage of the tool is the text it ships; the usage of a level below it names the
 * path, the words below it and the flags it takes.
 */
export function levelUsage(tool: string, path: readonly string[], level: LevelNode): string {
  if (path.length === 0) return level.usage
  const lines = ["Usage:", `  ${tool} ${path.join(" ")} ${level.usage}`.trimEnd()]
  if (level.children.length > 0) {
    lines.push("", "Commands:")
    for (const child of level.children) {
      lines.push(`  ${child.name} — ${child.summary}`)
    }
  }
  if (level.flags.length > 0) {
    lines.push("", "Flags:")
    for (const flag of level.flags) {
      lines.push(`  ${flag}`)
    }
  }
  return lines.join("\n")
}

/**
 * The refusal of an unknown word.
 *
 * The refusal names the word that is not known and lists every word and every flag of
 * the level, so that the developer sees what the level takes.
 */
export function unknownWordRefusal(
  tool: string,
  path: readonly string[],
  level: LevelNode,
  word: string,
  kind: "command" | "flag" | "word",
): string {
  const subject = kind === "command" ? "command" : kind === "flag" ? "flag" : "word"
  const lines = [
    `REFUSED: the command line names an unknown ${subject}: ${word}`,
    `The level that was asked: ${tool}${path.length > 0 ? ` ${path.join(" ")}` : ""}`,
  ]
  const commands = level.children.map((child) => child.name)
  if (commands.length > 0) lines.push(`The commands of this level: ${commands.join(", ")}`)
  if (level.flags.length > 0) lines.push(`The flags of this level: ${level.flags.join(", ")}`)
  lines.push("The way out:", `  1. Use one of them: ${tool} ${path.length > 0 ? `${path.join(" ")} ` : ""}--help`)
  return lines.join("\n")
}

/**
 * The first flag of the arguments that the level does not know.
 *
 * The value of a flag is the word that follows it and that is no flag itself: a flag that
 * follows another flag is the next flag, and the flag before it stands without a value.
 */
export function unknownFlagOf(level: LevelNode, args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]
    if (!word?.startsWith("-")) continue
    if (!level.flags.includes(nameOfFlag(word))) return word
    if (!carriesItsValue(word) && isValueOf(args[index + 1])) index += 1
  }
  return undefined
}

/**
 * The name of a flag, without the value that a word of the form `--flag=value` carries.
 *
 * A flag that takes its value in the same word is the flag of its name: `--config=file` is
 * the flag `--config`.
 */
function nameOfFlag(word: string): string {
  const equal = word.indexOf("=")
  return equal === -1 ? word : word.slice(0, equal)
}

/** Tells whether a word of the form `--flag=value` carries its own value. */
function carriesItsValue(word: string): boolean {
  return word.includes("=")
}

/** Tells whether a word is the value of the flag that stands before it. */
function isValueOf(word: string | undefined): boolean {
  return word !== undefined && !word.startsWith("-")
}

/**
 * The words of the arguments that are values of the level.
 *
 * A level that takes a value reads it here: the values are the words that are not a flag
 * and not the value of a flag.
 */
export function valuesOf(level: LevelNode, args: readonly string[]): string[] {
  const values: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]
    if (word === undefined) continue
    if (word.startsWith("-")) {
      if (
        level.flags.includes(nameOfFlag(word)) &&
        !carriesItsValue(word) &&
        isValueOf(args[index + 1])
      ) {
        index += 1
      }
      continue
    }
    values.push(word)
  }
  return values
}

/**
 * Tells whether the arguments ask for the usage of the level.
 *
 * The options `--help` and `-h` ask for it at every level.
 */
export function asksForUsage(args: readonly string[]): boolean {
  return args.includes("--help") || args.includes("-h")
}
