/**
 * The refusals of the gateway: what the reader of the message gets.
 *
 * Every refusal that stops something carries the verdict on the first line, the cause with
 * the values that caused it, the nearest match when the gateway knows one, and the way out
 * as a command that works as it is printed. The tests read the messages of the command line
 * as a reader reads them.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { buildConfig, runCli, scratch, writeConfigFile } from "./helpers.js"

test("an unknown command is refused with the verdict, the word and the way out", async () => {
  const answer = await runCli(["bogus"])
  assert.equal(answer.code, 2)
  assert.equal(answer.stdout, "")
  assert.match(answer.stderr, /^REFUSED: the command line names an unknown command: bogus/)
  assert.match(answer.stderr, /unknown command: bogus/)
  assert.match(answer.stderr, /The commands of this level:/)
  assert.match(answer.stderr, /The way out:/)
  assert.match(answer.stderr, /squirrelevant --help/)
})

test("an unknown flag is refused with the verdict, the word and the way out", async () => {
  const answer = await runCli(["serve", "--bogus"])
  assert.equal(answer.code, 2)
  assert.equal(answer.stdout, "")
  assert.match(answer.stderr, /^REFUSED: the command line names an unknown flag: --bogus/)
  assert.match(answer.stderr, /unknown flag: --bogus/)
  assert.match(answer.stderr, /The flags of this level: --config/)
  assert.match(answer.stderr, /The way out:/)
})

test("a configuration that cannot be read is refused with the cause and the way out", async () => {
  const path = join(scratch, "there-is-no-configuration.json")
  const answer = await runCli(["check", "--config", path])
  assert.equal(answer.code, 1)
  assert.equal(answer.stdout, "")
  assert.match(answer.stderr, /^REFUSED: the configuration of the gateway was not used\./)
  assert.match(answer.stderr, /cannot be read/)
  assert.match(answer.stderr, new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.match(answer.stderr, /The way out:/)
  assert.match(answer.stderr, /squirrelevant check --config/)
})

test("a configuration with a wrong field is refused with the field and the value", async () => {
  const path = writeConfigFile("wrong-field.json", {
    ...buildConfig(),
    port: "not-a-port" as unknown as number,
  })
  const answer = await runCli(["check", "--config", path])
  assert.equal(answer.code, 1)
  assert.match(answer.stderr, /^REFUSED: the configuration of the gateway was not used\./)
  assert.match(answer.stderr, /the field port must be an integer between 0 and 65535/)
  assert.match(answer.stderr, /the value was: "not-a-port"/)
  assert.match(answer.stderr, /The way out:/)
})

test("a recall without an id is refused with the way out", async () => {
  const path = writeConfigFile("recall-without-id.json", buildConfig())
  const answer = await runCli(["recall", "--config", path])
  assert.equal(answer.code, 2)
  assert.equal(answer.stdout, "")
  assert.match(answer.stderr, /^REFUSED: the recall names no id of what to recall\./)
  assert.match(answer.stderr, /The way out:/)
  assert.match(answer.stderr, /squirrelevant recall <id>/)
})

test("a recall of an id is refused when the store holds nothing", async () => {
  const path = writeConfigFile("recall-unknown-id.json", buildConfig())
  const answer = await runCli(["recall", "the-id-of-nothing", "--config", path])
  assert.equal(answer.code, 1)
  assert.equal(answer.stdout, "")
  assert.match(answer.stderr, /^REFUSED: the store of the gateway keeps nothing under the id the-id-of-nothing\./)
  assert.match(answer.stderr, /The store that was looked up:/)
  assert.match(answer.stderr, /The store holds nothing yet/)
  assert.match(answer.stderr, /The way out:/)
})

test("WF-SRT-01: a mistyped recall id is refused with the nearest ids and the total, not with the whole store", async () => {
  const storePath = join(scratch, "recall-of-many-ids")
  mkdirSync(storePath, { recursive: true })
  const storedIds = Array.from({ length: 500 }, (_, i) => `tool-result:call_${String(i).padStart(4, "0")}_stored`)
  for (const id of storedIds) writeFileSync(join(storePath, `${encodeURIComponent(id)}.json`), "{}")
  const path = writeConfigFile("recall-mistyped-id.json", { ...buildConfig(), storePath })

  const answer = await runCli(["recall", "tool-result:call_0042_stord", "--config", path])

  assert.equal(answer.code, 1)
  assert.equal(answer.stdout, "")
  assert.match(answer.stderr, /tool-result:call_0042_stored/, "the nearest id is named")
  assert.match(answer.stderr, /\b500\b/, "the number of the stored ids is named")
  const named = storedIds.filter((id) => answer.stderr.includes(id))
  assert.ok(named.length <= 3, `the refusal names ${named.length} of 500 ids`)
})
