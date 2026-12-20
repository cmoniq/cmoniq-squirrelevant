/**
 * The archive of a run: the event of a failure and the cause behind it.
 *
 * The refusal on the error output is read by a human; the archive is read by the next
 * session that has to know why the run stopped. The test proves that a failure lands in the
 * archive with its event and its cause - once in an archive of its own, once in the archive
 * of a real run of the command line.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { closeLogger, createSquirrelevantLogger, setLogger } from "../src/logging/logger.js"
import { reportNote } from "../src/logging/output.js"
import { SquirrelevantServer } from "../src/server.js"
import { buildConfig, callGateway, startFakeNextHop } from "./helpers.js"

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const CLI_ENTRY = join(PACKAGE_ROOT, "dist", "src", "cli.js")

/** The lines of the archive files of a folder, the summary of the run left aside. */
function archiveLines(dir: string): string[] {
  const files: string[] = []
  const walk = (path: string): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".log") && !entry.name.endsWith("_csummary.log")) files.push(full)
    }
  }
  walk(dir)
  return files.flatMap((file) => readFileSync(file, "utf8").split("\n"))
}

/** The line of the archive that carries the given level. */
function errorLine(dir: string): string {
  const line = archiveLines(dir).find((entry) => entry.includes("| ERROR"))
  assert.ok(line, `the archive of ${dir} holds no ERROR line`)
  return line
}

test("a failure lands in the archive with its event and its cause", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-archive-"))
  try {
    // The archive of the test is its own: the archive of the machine is never written by a test.
    setLogger(createSquirrelevantLogger({ dir, env: {} }))

    const gateway = new SquirrelevantServer({
      config: () => buildConfig(),
    })
    const port = await gateway.listen(0)
    // The next hop of the test answers nothing: the port of the configuration is closed.
    const answer = await callGateway(port, "/v1/chat/completions", JSON.stringify({ model: "m" }))
    await gateway.close()
    closeLogger()

    assert.equal(answer.status, 502)
    assert.match(answer.text, /REFUSED:/)
    assert.match(answer.text, /The way out:/)

    const line = errorLine(dir)
    assert.match(line, /event=squirrelevant\.call\.failed/)
    assert.match(line, /status=502/)
    assert.doesNotMatch(line, /=missing\b/, "the failed call names every field")
    assert.match(line, /err\.cause=/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a real failed run leaves its failure in its archive", () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-run-"))
  try {
    const run = spawnSync(
      process.execPath,
      [CLI_ENTRY, "check", "--config", join(dir, "there-is-no-configuration.json")],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          // The run writes its archive into the folder of the test.
          CMON_LOG_DIR: dir,
        },
      },
    )
    assert.notEqual(run.status, 0, `the run was expected to fail: ${run.stdout}${run.stderr}`)

    const line = errorLine(dir)
    assert.match(line, /event=squirrelevant\.config\.refused/)
    // The cause of a file that cannot be read is the error code of the system, not a cause.
    assert.match(line, /err\.code=ENOENT/)
    assert.match(run.stderr, /REFUSED: the configuration of the gateway was not used\./)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a forwarded call logs per-call metrics and cut ids, propagates traceparent, and never logs secrets or prompts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-call-"))
  const hop = await startFakeNextHop(() => ({ status: 200, body: "{}" }))
  try {
    setLogger(createSquirrelevantLogger({ dir, env: {} }))
    const config = buildConfig({
      switch: true,
      storePath: join(dir, "recall"),
      nextHops: {
        "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
        "/v1/messages": `http://127.0.0.1:${hop.port}`,
      },
    })
    const gateway = new SquirrelevantServer({ config: () => config })
    const port = await gateway.listen(0)

    const content = [
      "Informative note to all agents: This is the start of a context section that holds the rattorney.task of task-1 within your context: cmon-rattorney-aaaaaaaaaaaa. It can serve as a point of reference.",
      "SECRET_PROMPT_TEXT_OLD",
      "Informative note to all agents: This is the end of the context section cmon-rattorney-aaaaaaaaaaaa. It can serve as a point of reference.",
      "Informative note to all agents: This is the start of a context section that holds the rattorney.task of task-1 within your context: cmon-rattorney-bbbbbbbbbbbb. It can serve as a point of reference.",
      "SECRET_PROMPT_TEXT_NEW",
      "Informative note to all agents: This is the end of the context section cmon-rattorney-bbbbbbbbbbbb. It can serve as a point of reference.",
    ].join("\n")

    const answer = await callGateway(
      port,
      "/v1/chat/completions",
      JSON.stringify({ model: "m", messages: [{ role: "user", content }] }),
      { authorization: ["Bearer", "super-secret-caller-key"].join(" "), "x-opencode-session-id": "ses_caller" },
    )
    await gateway.close()
    closeLogger()

    assert.equal(answer.status, 200)
    assert.ok(hop.calls[0]?.headers["traceparent"], "the next hop received no traceparent header")

    const text = archiveLines(dir).join("\n")
    const calls = archiveLines(dir).filter((line) => line.includes("event=squirrelevant.call."))
    assert.equal(calls.length, 1, `one outcome line for one call: ${calls.join("\n")}`)
    const [line] = calls
    assert.match(line, /\| INFO /)
    assert.match(line, /event=squirrelevant\.call\.answered/)
    assert.match(line, /path=\/v1\/chat\/completions/)
    assert.match(line, /switched=true session=ses_caller /)
    assert.match(line, /bytes_in=\d+/)
    assert.match(line, /bytes_out=\d+/)
    assert.match(line, /cuts=1/)
    assert.doesNotMatch(line, /cut_ids=/)
    assert.match(line, /status=200/)
    assert.match(line, /duration_ms=\d+/)
    assert.doesNotMatch(line, /=missing\b/)
    assert.doesNotMatch(text, /super-secret-caller-key/)
    assert.doesNotMatch(text, /SECRET_PROMPT_TEXT_/)
  } finally {
    await hop.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a non-JSON body with switch on logs a warning and forwards unchanged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-nonjson-"))
  const hop = await startFakeNextHop(() => ({ status: 200, body: "ok" }))
  try {
    setLogger(createSquirrelevantLogger({ dir, env: {} }))
    const config = buildConfig({
      switch: true,
      nextHops: {
        "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
        "/v1/messages": `http://127.0.0.1:${hop.port}`,
      },
    })
    const gateway = new SquirrelevantServer({ config: () => config })
    const port = await gateway.listen(0)

    const answer = await callGateway(port, "/v1/chat/completions", "not-json-body")
    await gateway.close()
    closeLogger()

    assert.equal(answer.status, 200)
    assert.equal(hop.calls[0]?.body.toString("utf8"), "not-json-body")
    const text = archiveLines(dir).join("\n")
    assert.match(text, /\| WARN/)
    assert.match(text, /event=squirrelevant\.context\.failed/)
  } finally {
    await hop.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a refused call names every field on its one line, with the fields that do not apply as null", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-refused-"))
  try {
    setLogger(createSquirrelevantLogger({ dir, env: {} }))
    const gateway = new SquirrelevantServer({ config: () => buildConfig() })
    const port = await gateway.listen(0)
    const answer = await fetch(`http://127.0.0.1:${port}/v1/messages`, { method: "GET" })
    await gateway.close()
    closeLogger()

    assert.equal(answer.status, 405)
    const calls = archiveLines(dir).filter((line) => line.includes("event=squirrelevant.call."))
    assert.equal(calls.length, 1)
    const [line] = calls
    assert.match(line, /\| WARN /)
    assert.match(line, /event=squirrelevant\.call\.refused/)
    assert.match(line, /path=\/v1\/messages next_hop=null switched=false session=null /)
    assert.match(
      line,
      /bytes_in=null bytes_out=null cuts=null cuts_deferred=null epoch_flushed=null tokens_in=null tokens_out=null cache_read_tokens=null cache_write_tokens=null status=405/,
    )
    assert.doesNotMatch(line, /=missing\b/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a note of the gateway names the code that wrote it, not the helper of the output", () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-note-"))
  try {
    setLogger(createSquirrelevantLogger({ dir, env: {}, console: false }))
    reportNote("a note of the gateway", "squirrelevant.call.noted")
    closeLogger()

    const archives = readdirSync(join(dir, "_clog")).filter((name) => name.endsWith(".log") && !name.endsWith("_csummary.log"))
    const line = readFileSync(join(dir, "_clog", archives[0] ?? ""), "utf8").split("\n").find((l) => l.includes("a note of the gateway"))
    assert.ok(line, "the note is in the archive")
    const caller = line.split(" | ")[2] ?? ""
    assert.match(caller, /^squirrelevant-logging\.test:/, `the caller column names a helper: ${caller}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
