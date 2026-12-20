/**
 * The fields of the outcome line of a model call are the fields that SRQ-SRT-010 names.
 *
 * The library marks a field of the list that the code never gave, but it cannot know a field
 * that is missing from the list itself. This test ties the list to the row: a field added to
 * the row fails the build until the code names it, and a field the row does not name fails too.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { CALL_FIELDS } from "../src/server.js"

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const REQUIREMENTS = join(PACKAGE_ROOT, ".specify", "system-requirements", "squirrelevant.md")

/** The field names that a row names in the form "(`name`)", in their order. */
function fieldsOfRow(page: string, id: string): string[] {
  const row = page.split("\n").find((line) => line.startsWith(`| ${id} |`))
  assert.ok(row, `the page ${REQUIREMENTS} has no row ${id}`)
  const requirement = row.split(" | ")[1] ?? ""
  return [...requirement.matchAll(/\(`([a-z_]+)`\)/g)].map((match) => match[1])
}

test("TST-SRT-010: the outcome line of a call names exactly the fields of the row", () => {
  const named = fieldsOfRow(readFileSync(REQUIREMENTS, "utf8"), "SRQ-SRT-010")
  // The library measures the duration itself; the code does not name it.
  assert.deepEqual([...CALL_FIELDS, "duration_ms"].sort(), [...named].sort())
})
