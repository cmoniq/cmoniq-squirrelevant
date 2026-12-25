import { test } from "node:test"
import { runCli } from "./helpers.js"

/**
 * The levels of the command line of the gateway — the tests of the rows SRQ-HRN-093 and
 * SRQ-HRN-094.
 *
 * The tests walk every level of the command line with `--help` and with `-h`, and they
 * offer the command line a word that it does not know. The command line of the gateway
 * holds no key and makes no model call.
 */

/** The levels of the command line of the gateway, with the word that names each of them. */
const LEVELS: readonly (readonly string[])[] = [
  [],
  ["serve"],
  ["check"],
  ["recall"],
  ["help"],
  ["version"],
]

test("squirrelevant prints the package version on --version and -V and exits 0", async () => {
  const expected = (await runCli(["version"])).stdout.trim()
  for (const flag of ["--version", "-V"]) {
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
  for (const word of ["serve", "check", "recall", "help", "version"]) {
    if (!answer.stderr.includes(word)) {
      throw new Error(`the refusal did not list the word ${word}: ${answer.stderr}`)
    }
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
  for (const word of [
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
  ]) {
    if (!answer.stderr.includes(word)) {
      throw new Error(`missing-command refusal omitted command ${word}: ${answer.stderr}`)
    }
  }
})
