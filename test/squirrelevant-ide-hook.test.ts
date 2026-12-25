/**
 * Native `@cmoniq/cmoniq-ide-adapter` hook and plugin-slot lifecycle tests — SRQ-SRT-020.
 */

import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {
  createClaudeCodeAdapter,
  createOpenCodeAdapter,
  dispatchEvent,
  inspectIdePlugins,
  type Tool,
} from "@cmoniq/cmoniq-ide-adapter"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { createSquirrelevantTool } from "../src/ide-hook.js"
import { SquirrelevantServer } from "../src/server.js"
import { SESSION_HEADER } from "../src/session-key.js"
import { buildConfig, callGateway, landmark, runCli, startFakeNextHop } from "./helpers.js"

const QUIET_LOGGER = createLogger({ name: "squirrelevant-hook-test", console: false, file: false, env: {} })

function areaContext(tag: string): string {
  return [
    landmark("rattorney.message", `msg-${tag}`, `cmon-msg-${tag}`),
    `cut body ${tag} ${"y".repeat(500)}`,
    landmark("rattorney.request", `req-${tag}`, `cmon-req-${tag}`),
    `req ${tag}`,
    landmark("rattorney.validation", `req-${tag}`, `cmon-val-${tag}`),
    `val ${tag}`,
    landmark("rattorney.decision", `req-${tag}`, `cmon-dec-${tag}`),
    `dec ${tag}`,
  ].join("\n")
}

test("TST-SRT-020: createSquirrelevantTool emits bounded recall preservation on compaction.before, resets on compaction.after, and fails open", async () => {
  const storeDir = mkdtempSync(join(tmpdir(), "squirrelevant-hook-store-"))
  const hop = await startFakeNextHop(() => ({
    body: JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1200, completion_tokens: 20 } }),
  }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        switch: true,
        storePath: storeDir,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
        compaction: { maxPreservedRecallIds: 2 },
      }),
  })
  try {
    const port = await gateway.listen(0)
    const gatewayUrl = `http://127.0.0.1:${port}`
    const tool = createSquirrelevantTool({ gatewayUrl })

    // Session with zero cuts returns no actions (zero prompt bloat).
    await callGateway(
      port,
      "/v1/chat/completions",
      JSON.stringify({ model: "m", messages: [{ role: "user", content: "plain turn" }] }),
      { [SESSION_HEADER]: "ses-zero" },
    )
    const zeroActions = await tool.handle({ kind: "compaction.before", ide: "claude-code", sessionId: "ses-zero" })
    assert.deepEqual(zeroActions, [])

    // Session with applied cuts emits one inform-compaction directive capped to 2 active recall ids.
    await callGateway(
      port,
      "/v1/chat/completions",
      JSON.stringify({ model: "m", messages: [{ role: "user", content: areaContext("H1") }] }),
      { [SESSION_HEADER]: "ses-cuts" },
    )
    const actions = await tool.handle({ kind: "compaction.before", ide: "claude-code", sessionId: "ses-cuts" })
    assert.equal(actions.length, 1)
    assert.equal(actions[0]?.kind, "inform-compaction")
    const text = actions[0]?.kind === "inform-compaction" ? actions[0].text : ""
    assert.match(text, /Keep ONLY these active `squirrelevant recall <id>` pointers/)
    assert.match(text, /drop any older or unlisted/)
    const bullets = text.split("\n").filter((line) => line.startsWith("- `squirrelevant recall "))
    assert.equal(bullets.length, 2, "capped to maxPreservedRecallIds=2")

    // compaction.after resets the session epoch on the gateway so subsequent compaction.before emits nothing.
    const afterActions = await tool.handle({ kind: "compaction.after", ide: "claude-code", sessionId: "ses-cuts" })
    assert.deepEqual(afterActions, [])
    const postReset = await tool.handle({ kind: "compaction.before", ide: "claude-code", sessionId: "ses-cuts" })
    assert.deepEqual(postReset, [])

    // Unreachable gateway fails open cleanly without throwing.
    const offlineTool = createSquirrelevantTool({ gatewayUrl: "http://127.0.0.1:1", timeoutMs: 100 })
    assert.deepEqual(
      await offlineTool.handle({ kind: "compaction.before", ide: "opencode", sessionId: "ses-cuts" }),
      [],
    )
    assert.deepEqual(
      await offlineTool.handle({ kind: "compaction.after", ide: "opencode", sessionId: "ses-cuts" }),
      [],
    )
  } finally {
    await gateway.close()
    await hop.close()
    rmSync(storeDir, { recursive: true, force: true })
  }
})

test("TST-SRT-020: squirrelevant and peer rizzstructions hooks compose cleanly in parallel through ide-adapter", async () => {
  const storeDir = mkdtempSync(join(tmpdir(), "squirrelevant-parallel-hook-"))
  const toolsFile = join(storeDir, "cmoniq-tools.json")
  writeFileSync(toolsFile, JSON.stringify({ version: 1, tools: {} }), "utf8")
  const hop = await startFakeNextHop(() => ({ body: "{}" }))
  const gateway = new SquirrelevantServer({
    config: () =>
      buildConfig({
        switch: true,
        storePath: storeDir,
        nextHops: {
          "/v1/chat/completions": `http://127.0.0.1:${hop.port}`,
          "/v1/messages": `http://127.0.0.1:${hop.port}`,
        },
      }),
  })
  try {
    const port = await gateway.listen(0)
    await callGateway(
      port,
      "/v1/chat/completions",
      JSON.stringify({ model: "m", messages: [{ role: "user", content: areaContext("PAR1") }] }),
      { [SESSION_HEADER]: "ses-par" },
    )
    const peerRizzstructions: Tool = {
      id: "rizzstructions",
      order: 10,
      handle: (event) =>
        event.kind === "compaction.before"
          ? [{ kind: "inform-compaction", text: "Keep active scopes: simon-workbench" }]
          : [],
    }
    const squirrelevantTool = createSquirrelevantTool({ gatewayUrl: `http://127.0.0.1:${port}` })
    const event = { kind: "compaction.before" as const, ide: "claude-code" as const, sessionId: "ses-par" }
    const env = { CMONIQ_TOOLS_FILE: toolsFile }

    // Claude Code PreCompact composes both blocks joined by blank line.
    const claudeResult = await dispatchEvent(
      event,
      [squirrelevantTool, peerRizzstructions],
      createClaudeCodeAdapter(),
      { event, payload: { hook_event_name: "PreCompact", session_id: "ses-par" } },
      QUIET_LOGGER,
      env,
    )
    assert.equal(claudeResult.carried, 2)
    assert.equal(claudeResult.uncarried.length, 0)
    const claudeText = String(claudeResult.answer)
    assert.match(claudeText, /Keep active scopes: simon-workbench/)
    assert.match(claudeText, /squirrelevant recall /)

    // OpenCode pushes both blocks into compaction.system[].
    const ocEvent = { kind: "compaction.before" as const, ide: "opencode" as const, sessionId: "ses-par" }
    const ocResult = await dispatchEvent(
      ocEvent,
      [squirrelevantTool, peerRizzstructions],
      createOpenCodeAdapter({}),
      { event: ocEvent, payload: {} },
      QUIET_LOGGER,
      env,
    )
    const ocAnswer = ocResult.answer as { system: string[] }
    assert.equal(ocAnswer.system.length, 2)
    assert.match(ocAnswer.system[0]!, /Keep active scopes/)
    assert.match(ocAnswer.system[1]!, /squirrelevant recall /)
  } finally {
    await gateway.close()
    await hop.close()
    rmSync(storeDir, { recursive: true, force: true })
  }
})

test("TST-SRT-020: init installs shared ide-adapter slots, doctor checks ide hooks, and uninstall refcounts other hooked tools", async () => {
  const root = mkdtempSync(join(tmpdir(), "squirrelevant-slot-lifecycle-"))
  try {
    mkdirSync(join(root, ".claude"), { recursive: true })
    mkdirSync(join(root, ".config", "opencode"), { recursive: true })
    mkdirSync(join(root, ".config", "cmoniq"), { recursive: true })
    writeFileSync(join(root, ".claude", "settings.json"), '{"theme":"dark"}\n', "utf8")
    writeFileSync(
      join(root, ".config", "opencode", "opencode.json"),
      '{"providers":{"openrouter":{"settings":{"baseURL":"https://openrouter.ai/api/v1"}}}}\n',
      "utf8",
    )
    const registryPath = join(root, ".config", "cmoniq", "cmoniq-tools.json")
    writeFileSync(registryPath, JSON.stringify({ version: 1, tools: {} }), "utf8")
    const env = {
      SQUIRRELEVANT_HOME: root,
      CMONIQ_TOOLS_FILE: registryPath,
      HOME: root,
      XDG_CONFIG_HOME: join(root, ".config"),
      OPENCODE_CONFIG_DIR: join(root, ".config", "opencode"),
    }

    // Standalone init registers ideHooks and installs shared plugin slots.
    const init = await runCli(["init", "--yes", "--json"], env)
    assert.equal(init.code, 0, init.stderr)
    const regAfterInit = JSON.parse(readFileSync(registryPath, "utf8")) as {
      tools: { squirrelevant?: { ideHooks?: Array<{ create?: string; entry?: string }> } }
    }
    const hooks = regAfterInit.tools.squirrelevant?.ideHooks ?? []
    assert.equal(hooks.length, 1)
    assert.equal(hooks[0]?.create, "createSquirrelevantTool")
    assert.ok(hooks[0]?.entry && existsSync(hooks[0].entry), "registered ideHook entry exists on disk")

    const slotsAfterInit = inspectIdePlugins({ env, ides: ["claude-code", "opencode"] })
    assert.ok(slotsAfterInit.slots.every((slot) => slot.installed), "shared slots installed standalone")

    // Doctor reports ide hooks ok.
    const doctor = await runCli(["doctor", "--json"], env)
    const doctorDoc = JSON.parse(doctor.stdout) as { checks: Array<{ name: string; ok: boolean }> }
    const ideHooksCheck = doctorDoc.checks.find((c) => c.name === "ide hooks")
    assert.ok(ideHooksCheck?.ok, `expected ide hooks check ok, got ${JSON.stringify(ideHooksCheck)}`)

    // Standalone uninstall removes shared plugin slots when no other tool declares ideHooks.
    const uninstallStandalone = await runCli(["uninstall", "--json"], env)
    assert.equal(uninstallStandalone.code, 0, uninstallStandalone.stderr)
    const slotsAfterStandalone = inspectIdePlugins({ env, ides: ["claude-code", "opencode"] })
    assert.ok(slotsAfterStandalone.slots.every((slot) => !slot.installed), "standalone uninstall cleaned slots")

    // Re-init, add a peer tool (rizzstructions) with ideHooks, then uninstall squirrelevant -> slots preserved!
    assert.equal((await runCli(["init", "--yes"], env)).code, 0)
    const regWithPeer = JSON.parse(readFileSync(registryPath, "utf8")) as {
      version: number
      tools: Record<string, unknown>
    }
    regWithPeer.tools["rizzstructions"] = {
      package: "@cmoniq/cmoniq-rizzstructions",
      enabled: true,
      ideHooks: [{ id: "rizzstructions", entry: "/tmp/peer.js", create: "createRizzstructionsTool" }],
    }
    writeFileSync(registryPath, JSON.stringify(regWithPeer, null, 2), "utf8")

    const uninstallShared = await runCli(["uninstall", "--json"], env)
    assert.equal(uninstallShared.code, 0, uninstallShared.stderr)
    const uninstallDoc = JSON.parse(uninstallShared.stdout) as {
      slotsRemoved: string[]
      slotsPreservedFor: string[]
    }
    assert.deepEqual(uninstallDoc.slotsRemoved, [])
    assert.deepEqual(uninstallDoc.slotsPreservedFor, ["rizzstructions"])
    const slotsAfterShared = inspectIdePlugins({ env, ides: ["claude-code", "opencode"] })
    assert.ok(slotsAfterShared.slots.every((slot) => slot.installed), "shared slots preserved for rizzstructions")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
