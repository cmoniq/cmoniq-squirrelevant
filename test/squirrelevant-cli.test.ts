import { test } from "node:test"
import { runCli as invokeCli } from "../src/cli.js"
import { runCli as runCliSubprocess } from "./helpers.js"

/** Run `squirrelevant` CLI in-process while capturing stdout and stderr. */
async function runCli(args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out: string[] = []
  const err: string[] = []
  const origOut = process.stdout.write
  const origErr = process.stderr.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    out.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    err.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }) as typeof process.stderr.write
  try {
    const code = await invokeCli([...args])
    return { code, stdout: out.join(""), stderr: err.join("") }
  } finally {
    process.stdout.write = origOut
    process.stderr.write = origErr
  }
}

/**
 * The levels of the command line of the gateway — the tests of the rows SRQ-HRN-093 and
 * SRQ-HRN-094.
 *
 * The tests walk every level of the command line with `--help` and with `-h`, and they
 * offer the command line a word that it does not know. The command line of the gateway
 * holds no key and makes no model call.
 */

/**
 * Every registered top-level command of the gateway, in the order the command line holds
 * them (`src/cli-usage.ts`).
 */
const COMMANDS: readonly string[] = [
  "serve",
  "check",
  "recall",
  "init",
  "update",
  "uninstall",
  "doctor",
  "telemetry",
  "feedback",
  "help",
  "version",
]

/**
 * The flags that the command line honors at its root (`src/cli.ts`).
 *
 * The root level of the level tree declares no flag of its own: these two are the flags
 * of the root, and the usage of the root names them.
 */
const ROOT_FLAGS: readonly string[] = ["--version", "-V"]

/** The levels of the command line of the gateway, with the word that names each of them. */
const LEVELS: readonly (readonly string[])[] = [
  [],
  ...COMMANDS.map((command): readonly string[] => [command]),
]

test("squirrelevant prints the package version on --version and -V and exits 0", async () => {
  const expected = (await runCliSubprocess(["version"])).stdout.trim()
  for (const flag of ROOT_FLAGS) {
    const answer = await runCli([flag])
    if (answer.code !== 0) {
      throw new Error(`squirrelevant ${flag} exited with ${answer.code}: ${answer.stderr}`)
    }
    if (answer.stdout.trim() !== expected) {
      throw new Error(`squirrelevant ${flag} printed ${answer.stdout.trim()}, expected ${expected}`)
    }
    if (answer.stderr !== "") {
      throw new Error(`squirrelevant ${flag} wrote to stderr: ${answer.stderr}`)
    }
  }
})

test("TST-HRN-093: every level of the command line prints its own usage and does nothing else", async () => {
  for (const level of LEVELS) {
    for (const option of ["--help", "-h"]) {
      const answer = await runCli([...level, option])
      const name = level.length > 0 ? `squirrelevant ${level.join(" ")}` : "squirrelevant"
      if (answer.code !== 0) {
        throw new Error(`${name} ${option} answered with the code ${answer.code}: ${answer.stderr}`)
      }
      if (!answer.stdout.includes(name)) {
        throw new Error(`${name} ${option} printed no usage of its level: ${answer.stdout}`)
      }
      if (answer.stdout.includes("listens on")) {
        throw new Error(`${name} ${option} did more than printing the usage`)
      }
      if (answer.stderr !== "") {
        throw new Error(`${name} ${option} wrote to the error output: ${answer.stderr}`)
      }
    }
  }
})

test("TST-HRN-094: an unknown command is refused, named, and answered with the words of the level", async () => {
  const answer = await runCli(["bogus"])
  if (answer.code !== 2) {
    throw new Error(`the unknown command answered with the code ${answer.code}: ${answer.stderr}`)
  }
  if (!answer.stderr.includes("unknown command: bogus")) {
    throw new Error(`the unknown command was not named: ${answer.stderr}`)
  }
  if (!answer.stderr.includes("commands of this level:")) {
    throw new Error(`the refusal did not list the words of the level: ${answer.stderr}`)
  }
  // The refusal names every command of the level, in the order the level holds them.
  if (!answer.stderr.includes(`The commands of this level: ${COMMANDS.join(", ")}`)) {
    throw new Error(`the refusal did not list every command of the level: ${answer.stderr}`)
  }
  for (const word of COMMANDS) {
    if (!answer.stderr.includes(word)) {
      throw new Error(`the refusal did not list the word ${word}: ${answer.stderr}`)
    }
  }
  if (!answer.stderr.startsWith("REFUSED:")) {
    throw new Error(`the refusal carries no verdict: ${answer.stderr}`)
  }
  if (!answer.stderr.includes("The way out:")) {
    throw new Error(`the refusal carries no way out: ${answer.stderr}`)
  }
  if (answer.stdout !== "") {
    throw new Error(`the unknown command printed something: ${answer.stdout}`)
  }
})

test("TST-HRN-094: an unknown flag is refused, named, and answered with the flags of the level", async () => {
  const atRoot = await runCli(["--bogus"])
  if (atRoot.code !== 2) {
    throw new Error(`the unknown flag answered with the code ${atRoot.code}: ${atRoot.stderr}`)
  }
  if (!atRoot.stderr.includes("unknown flag: --bogus")) {
    throw new Error(`the unknown flag was not named: ${atRoot.stderr}`)
  }
  // The root level answers with every command it holds, so that the reader of the refusal
  // sees the whole level and not only the part that failed.
  if (!atRoot.stderr.includes(`The commands of this level: ${COMMANDS.join(", ")}`)) {
    throw new Error(`the refusal did not list every command of the root level: ${atRoot.stderr}`)
  }
  if (!atRoot.stderr.startsWith("REFUSED:")) {
    throw new Error(`the refusal carries no verdict: ${atRoot.stderr}`)
  }
  if (!atRoot.stderr.includes("The way out:")) {
    throw new Error(`the refusal carries no way out: ${atRoot.stderr}`)
  }

  // The root level takes no flag of its own in the level tree: the flags of the root are
  // the two that the command line honors there, and the usage of the root names them.
  if (atRoot.stderr.includes("flags of this level")) {
    throw new Error(`the refusal of the root level named a flag of its own: ${atRoot.stderr}`)
  }
  const usage = await runCli(["--help"])
  for (const flag of ROOT_FLAGS) {
    if (!usage.stdout.includes(flag)) {
      throw new Error(`the usage of the root named no ${flag}: ${usage.stdout}`)
    }
  }

  const atServe = await runCli(["serve", "--bogus"])
  if (atServe.code !== 2) {
    throw new Error(`the unknown flag answered with the code ${atServe.code}: ${atServe.stderr}`)
  }
  if (!atServe.stderr.includes("unknown flag: --bogus")) {
    throw new Error(`the unknown flag was not named: ${atServe.stderr}`)
  }
  if (!atServe.stderr.includes("flags of this level: --config")) {
    throw new Error(`the refusal did not list the flags of the level: ${atServe.stderr}`)
  }
})

test("TST-HRN-093: running squirrelevant with no command lists every registered top-level command", async () => {
  const answer = await runCli([])
  if (answer.code !== 2) {
    throw new Error(`missing command answered with ${answer.code}: ${answer.stderr}`)
  }
  if (!answer.stderr.includes(`The commands of the tool: ${COMMANDS.join(", ")}`)) {
    throw new Error(`missing-command refusal omitted a command: ${answer.stderr}`)
  }
  for (const word of COMMANDS) {
    if (!answer.stderr.includes(word)) {
      throw new Error(`missing-command refusal omitted command ${word}: ${answer.stderr}`)
    }
  }
})
