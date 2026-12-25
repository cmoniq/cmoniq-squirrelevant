/**
 * Contract and security tests for read-only GET model-list passthrough routes (SRQ-SRT-008).
 */

import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { closeLogger, createSquirrelevantLogger, getLogger, setLogger } from "../src/logging/logger.js"
import { SquirrelevantServer } from "../src/server.js"
import { archiveLines, buildConfig, CALLER_KEY, startFakeNextHop } from "./helpers.js"

test("TST-SRT-008: read-only GET /v1/models* and GET /<upstream>/v1/models* pass through cleanly while unknown, traversal, and non-GET stay refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrelevant-models-get-"))
  const previousLogger = getLogger()
  const openrouterHop = await startFakeNextHop((call) => ({
    body: JSON.stringify({
      data: [{ id: "minimax/m3.1" }],
      seenUrl: call.url,
      seenMethod: call.method,
      seenAuth: call.headers["authorization"],
    }),
    headers: { "content-type": "application/json" },
  }))
  const defaultHop = await startFakeNextHop((call) => ({
    body: JSON.stringify({ data: [{ id: "default-model" }], seenUrl: call.url, seenMethod: call.method }),
    headers: { "content-type": "application/json" },
  }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${defaultHop.port}`,
          "/v1/messages": `http://127.0.0.1:${defaultHop.port}`,
        },
        upstreams: {
          openrouter: `http://127.0.0.1:${openrouterHop.port}`,
        },
      }),
    env: { CMONIQ_TOOLS_FILE: join(dir, "cmoniq-tools.json") },
  })
  const port = await gateway.listen(0)
  try {
    setLogger(createSquirrelevantLogger({ dir, env: {}, console: false }))

    const authHeader = ["Bearer", CALLER_KEY].join(" ")
    const orRes = await fetch(`http://127.0.0.1:${port}/openrouter/v1/models/user?limit=5`, {
      headers: { authorization: authHeader },
    })
    assert.equal(orRes.status, 200)
    const orBody = (await orRes.json()) as { seenUrl?: string; seenMethod?: string; seenAuth?: string }
    assert.equal(orBody.seenUrl, "/v1/models/user?limit=5")
    assert.equal(orBody.seenMethod, "GET")
    assert.equal(orBody.seenAuth, authHeader)

    const defRes = await fetch(`http://127.0.0.1:${port}/v1/models`)
    assert.equal(defRes.status, 200)
    const defBody = (await defRes.json()) as { seenUrl?: string; seenMethod?: string }
    assert.equal(defBody.seenUrl, "/v1/models")
    assert.equal(defBody.seenMethod, "GET")

    // Valid GET /v1/models* calls must stay silent in WARN/ERROR and must not pollute model-call telemetry.
    closeLogger()
    const cleanLogs = archiveLines(dir).join("\n")
    assert.doesNotMatch(cleanLogs, /\|\s+(WARN|ERROR)\s+\|/)
    assert.doesNotMatch(cleanLogs, /event=squirrelevant\.call\.answered/)

    // Unknown upstream, encoded/raw path traversal, non-GET, and non-models GET must remain refused.
    const unknownUpstream = await fetch(`http://127.0.0.1:${port}/unknown/v1/models/user`)
    assert.equal(unknownUpstream.status, 404)

    const traversal = await fetch(`http://127.0.0.1:${port}/openrouter/v1/models/..%2Fsecret`)
    assert.ok(traversal.status === 404 || traversal.status === 405, `unexpected traversal status ${traversal.status}`)
    assert.equal(openrouterHop.calls.length, 1, "traversal must never reach upstream")

    const deleteModels = await fetch(`http://127.0.0.1:${port}/openrouter/v1/models/user`, { method: "DELETE" })
    assert.equal(deleteModels.status, 405)

    const getMessages = await fetch(`http://127.0.0.1:${port}/v1/messages`)
    assert.equal(getMessages.status, 405)
  } finally {
    setLogger(previousLogger)
    await gateway.close()
    await openrouterHop.close()
    await defaultHop.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
