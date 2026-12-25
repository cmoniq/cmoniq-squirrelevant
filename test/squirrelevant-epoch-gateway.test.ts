import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { DEFAULT_CACHE_KNOBS } from "../src/cache-config.js"
import { closeLogger, createSquirrelevantLogger, setLogger } from "../src/logging/logger.js"
import { SquirrelevantServer } from "../src/server.js"
import { SESSION_HEADER } from "../src/session-key.js"
import { buildConfig, callGateway, landmark, startFakeNextHop } from "./helpers.js"

/**
 * The epoch of a session in the gateway — the tests of the row SRQ-SRT-011.
 *
 * The gateway holds the cuts that became eligible while the cache of the provider is warm,
 * and flushes them when the flush is worth its cost. The tests speak to a fake next hop,
 * never to a provider.
 */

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

/** The context of a call in which an area is no longer relevant. */
function contextWithArea(): string {
  return [
    landmark("rattorney.message", "msg-M3", "cmon-rattorney-message"),
    "the reading of M3, which is a long text that is no longer relevant for the work ahead",
    landmark("rattorney.request", "req-R2", "cmon-rattorney-request"),
    "the request",
    landmark("rattorney.validation", "req-R2", "cmon-rattorney-validation"),
    "the validation",
    landmark("rattorney.decision", "req-R2", "cmon-rattorney-decision"),
    "the decision",
  ].join("\n")
}

test("TST-SRT-011: the gateway holds the cuts of a warm session and flushes them at once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-epoch-"))
  try {
    // The archive of the test is its own: the archive of the machine is never written by a test.
    setLogger(createSquirrelevantLogger({ dir, env: {} }))

    const hop = await startFakeNextHop(() => ({ body: "{}" }))
    const gateway = new SquirrelevantServer({
      config: () =>
        buildConfig({
          switch: true,
          nextHops: {
            "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
            "/v1/messages": `http://127.0.0.1:${hop.port}`,
          },
          // The route of the messages is the one that waits for a warm cache.
          cache: {
            ...DEFAULT_CACHE_KNOBS,
            routes: { "/v1/messages": { cachePolicy: "cache-aware", maxHoldCalls: 1 } },
          },
        }),
    })
    const port = await gateway.listen(0)
    const body = JSON.stringify({ model: "m", messages: [{ role: "user", content: contextWithArea() }] })
    const headers = { [SESSION_HEADER]: "ses_epoch_of_the_test" }

    const first = await callGateway(port, "/v1/messages", body, headers)
    if (first.status !== 200) throw new Error(`the first call was answered with ${first.status}`)
    const forwardedFirst = hop.calls[0]?.body.toString("utf8") ?? ""
    if (!forwardedFirst.includes("the reading of M3")) {
      throw new Error("the first call cut the context although the cache was warm")
    }
    if (forwardedFirst.includes("squirrelevant has cut the context area")) {
      throw new Error("the first call carried a note although no cut was applied")
    }

    const second = await callGateway(port, "/v1/messages", body, headers)
    if (second.status !== 200) throw new Error(`the second call was answered with ${second.status}`)
    const forwardedSecond = hop.calls[1]?.body.toString("utf8") ?? ""
    if (forwardedSecond.includes("the reading of M3")) {
      throw new Error("the second call forwarded the context that is gone")
    }
    if (!forwardedSecond.includes("squirrelevant has cut the context area")) {
      throw new Error("the second call carried no note")
    }

    // The cut that is committed is applied again: the prefix stays the same.
    const third = await callGateway(port, "/v1/messages", body, headers)
    if (third.status !== 200) throw new Error(`the third call was answered with ${third.status}`)
    const forwardedThird = hop.calls[2]?.body.toString("utf8") ?? ""
    if (forwardedThird.includes("the reading of M3")) {
      throw new Error("the third call forwarded the context that is gone")
    }

    await gateway.close()
    await hop.close()
    closeLogger()

    const answered = archiveLines(dir).filter((line) => line.includes("event=squirrelevant.call.answered"))
    if (answered.length !== 3) throw new Error(`the archive holds ${answered.length} outcome lines`)
    // The context of the test carries three areas that are no longer relevant: the one of the
    // message, the one of the request and the one of the validation.
    if (!/\bcuts=0\b/.test(answered[0] ?? "")) throw new Error(`the first call cut something: ${answered[0]}`)
    if (!answered[0]?.includes("cuts_deferred=3")) {
      throw new Error(`the first call deferred no cut: ${answered[0]}`)
    }
    if (!answered[0]?.includes("epoch_flushed=false")) {
      throw new Error(`the first call flushed the epoch: ${answered[0]}`)
    }
    if (!/\bcuts=3\b/.test(answered[1] ?? "")) {
      throw new Error(`the second call did not cut every held area: ${answered[1]}`)
    }
    if (!answered[1]?.includes("cuts_deferred=0")) {
      throw new Error(`the second call deferred a cut: ${answered[1]}`)
    }
    if (!answered[1]?.includes("epoch_flushed=true")) {
      throw new Error(`the second call did not flush the epoch: ${answered[1]}`)
    }
    if (!/\bcuts=3\b/.test(answered[2] ?? "")) {
      throw new Error(`the third call did not apply the committed cuts: ${answered[2]}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("TST-SRT-011: a route that cuts at once applies every eligible cut on the same call", async () => {
  const hop = await startFakeNextHop(() => ({ body: "{}" }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        switch: true,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
  })
  const port = await gateway.listen(0)
  const body = JSON.stringify({ model: "m", messages: [{ role: "user", content: contextWithArea() }] })

  const answer = await callGateway(port, "/v1/chat/completions", body, { [SESSION_HEADER]: "ses_of_the_test" })
  if (answer.status !== 200) throw new Error(`the call was answered with ${answer.status}`)
  const forwarded = hop.calls[0]?.body.toString("utf8") ?? ""
  if (forwarded.includes("the reading of M3")) {
    throw new Error("the gateway forwarded the context that is gone")
  }
  if (!forwarded.includes("squirrelevant has cut the context area")) {
    throw new Error("the gateway forwarded no note")
  }

  await gateway.close()
  await hop.close()
})

test("TST-SRT-010/011: Claude Code requests with changing billing-header cch share one epoch and flush cuts", async () => {
  const hop = await startFakeNextHop(() => ({ body: "{}" }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        switch: true,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
        cache: {
          ...DEFAULT_CACHE_KNOBS,
          routes: { "/v1/messages": { cachePolicy: "cache-aware", maxHoldCalls: 1 } },
        },
      }),
  })
  const port = await gateway.listen(0)
  const makeBody = (cch: string, extraMessages: unknown[] = []) =>
    JSON.stringify({
      model: "claude-opus",
      metadata: { user_id: "user_abc_account_xyz_session_claude-e2e-1" },
      system: [
        { type: "text", text: `x-anthropic-billing-header: cc_version=2.1.358; cc_entrypoint=cli; cch=${cch};` },
        { type: "text", text: "You are Claude Code." },
      ],
      messages: [
        { role: "user", content: contextWithArea() },
        { role: "system", content: [{ type: "text", text: "# Environment\nPrimary working directory: /repo" }] },
        ...extraMessages,
      ],
    })

  // Turn 1 holds cuts; Turn 2 adds mid-conversation role:system control and changes cch= but shares the same epoch and flushes cuts.
  await callGateway(port, "/v1/messages", makeBody("11111"))
  await callGateway(
    port,
    "/v1/messages",
    makeBody("22222", [
      { role: "assistant", content: "Checking." },
      { role: "system", content: [{ type: "text", text: "Explanatory output style is active." }] },
    ]),
  )
  const forwarded1 = hop.calls[0]?.body.toString("utf8") ?? ""
  const forwarded2 = hop.calls[1]?.body.toString("utf8") ?? ""

  if (!forwarded1.includes("the reading of M3")) throw new Error("turn 1 did not hold cuts")
  if (forwarded2.includes("the reading of M3")) throw new Error("turn 2 with new cch= failed to flush held cuts")
  if (!forwarded2.includes("squirrelevant has cut the context area")) throw new Error("turn 2 carried no cut note")
  if (!forwarded2.includes("cch=22222")) throw new Error("forwarded request lost its billing header")

  await gateway.close()
  await hop.close()
})
