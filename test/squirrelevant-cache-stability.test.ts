import { test } from "node:test"
import type { CacheKnobs } from "../src/cache-config.js"
import { applyContextControl } from "../src/context.js"
import { CacheEpochs, type EpochDecision } from "../src/epoch.js"
import type { StandaloneConfig } from "../src/standalone-config.js"

/**
 * The prefix of a session that stays the same — the tests of the rows SRQ-SRT-011 and SRQ-SRT-012.
 *
 * While the cache of the provider is warm, every turn that does not flush forwards the same
 * prefix byte for byte: a bulky output that grows, a read that a later read made out of date.
 */

const FILE = "/tmp/a-file.ts"

const CACHE_KNOBS: CacheKnobs = {
  cachePolicy: "cache-aware",
  cacheTtlSeconds: 300,
  cacheWriteMultiplier: 1.25,
  cacheReadMultiplier: 0.1,
  expectedHorizonCalls: 10,
  minFlushBytes: 4096,
  maxDeferredBytes: 10_000_000,
  maxHoldCalls: 4,
  compactionDropRatio: 0.3,
}

const BOTH_STANDALONE: StandaloneConfig = {
  duplicateFileReads: { enabled: true },
  bulkyToolOutputs: { enabled: true, minBytes: 50, minAgeTurns: 1 },
}

function sectionBlock(id: string, bodyText: string): string {
  return [
    `Informative note to all agents: This is the start of a context section that holds the rizzstructions.skill of skill:demo within your context: ${id}. It can serve as a point of reference.`,
    bodyText,
    `Informative note to all agents: This is the end of the context section ${id}. It can serve as a point of reference.`,
  ].join("\n")
}

test("TST-SRT-011/012: multi-turn cache-aware prefix stays byte-identical across bulky turns, read upgrades, and held Tier 2 areas", () => {
  const epochs = new CacheEpochs()
  const history: Array<Record<string, unknown>> = [
    {
      role: "user",
      content:
        "Informative note to all agents: This is a context landmark that situates the rattorney.request of req1 within your context: cmon-rattorney-req000000001. It can serve as a point of reference.\n" +
        sectionBlock("cmon-rizzstructions-skill0000001", "old skill body ".repeat(10)),
    },
    {
      role: "assistant",
      content: [
        { type: "tool_use", id: "toolu_read_1", name: "Read", input: { file_path: FILE, offset: 1, limit: 20 } },
      ],
    },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_read_1", content: [{ type: "text", text: "file content ".repeat(10) }] },
      ],
    },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_bash_1", name: "Bash", input: { command: "ls" } }],
    },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_bash_1", content: [{ type: "text", text: "bash output ".repeat(10) }] },
      ],
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "thinking step" }],
    },
    {
      role: "user",
      content: sectionBlock("cmon-rizzstructions-skill0000002", "newer skill body"),
    },
  ]

  let previousForwarded: Array<Record<string, unknown>> | null = null
  const sendTurn = (label: string, expectFlush: boolean): { messages: Array<Record<string, unknown>>; decision: EpochDecision } => {
    const raw = { model: "m", messages: structuredClone(history) }
    const bytesIn = Buffer.byteLength(JSON.stringify(raw), "utf8")
    let decision: EpochDecision | undefined
    applyContextControl(raw, {
      keepKinds: ["rattorney.verdict"],
      epoch: epochs,
      knobs: CACHE_KNOBS,
      standalone: BOTH_STANDALONE,
      sessionKey: "ses_cache_invariant",
      bytesIn,
      onDecision: (d) => {
        decision = d
      },
    })
    if (!decision) throw new Error(`${label}: missing epoch decision`)
    if (decision.flushed !== expectFlush) {
      throw new Error(`${label}: expected flushed=${expectFlush}, got ${decision.flushed} (${decision.flushReason})`)
    }
    const forwarded = raw.messages as Array<Record<string, unknown>>
    if (!decision.flushed && previousForwarded !== null) {
      const prevPrefix = JSON.stringify(previousForwarded)
      const currPrefix = JSON.stringify(forwarded.slice(0, previousForwarded.length))
      if (currPrefix !== prevPrefix) {
        throw new Error(`${label}: non-flush prefix mutated!\nBEFORE: ${prevPrefix}\nAFTER:  ${currPrefix}`)
      }
    }
    previousForwarded = forwarded
    return { messages: forwarded, decision }
  }

  // Turns 1-4: cuts held (maxHoldCalls = 4 -> flushes on turn 5).
  for (let t = 1; t <= 4; t++) {
    sendTurn(`warm-hold-${t}`, false)
    history.push({ role: "assistant", content: [{ type: "text", text: `reply ${t}` }] })
    history.push({ role: "user", content: `followup ${t}` })
  }

  // Turn 5: atomic flush commits section:skill0000001, span:toolu_read_1 (bulky), span:toolu_bash_1 (bulky).
  const flush1 = sendTurn("flush-1", true)
  const read1AfterFlush = JSON.stringify(flush1.messages[2])
  if (!read1AfterFlush.includes("bulky and no longer recent")) {
    throw new Error(`flush-1: expected bulky note for toolu_read_1, got ${read1AfterFlush}`)
  }

  // Turns 6-8: advance turns -> prefix must stay byte-identical (guards against live age counters).
  for (let t = 6; t <= 8; t++) {
    history.push({ role: "assistant", content: [{ type: "text", text: `work ${t}` }] })
    history.push({ role: "user", content: `next ${t}` })
    sendTurn(`post-flush-turn-${t}`, false)
  }

  // Turn 9: later Read covers the same file/range as committed bulky toolu_read_1 -> frozen note stays unchanged.
  history.push({
    role: "assistant",
    content: [
      { type: "tool_use", id: "toolu_read_2", name: "Read", input: { file_path: FILE, offset: 1, limit: 20 } },
    ],
  })
  history.push({
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: "toolu_read_2", content: [{ type: "text", text: "fresh read" }] },
    ],
  })
  const afterDupRead = sendTurn("dup-read-upgrade", false)
  if (JSON.stringify(afterDupRead.messages[2]) !== read1AfterFlush) {
    throw new Error("committed bulky note was rewritten on later duplicate read")
  }

  // Turn 10: rattorney.decision closes enclosing Tier 2 area while held -> inner committed cuts stay applied.
  history.push({
    role: "assistant",
    content: [{ type: "text", text: "closing req1" }],
  })
  history.push({
    role: "user",
    content:
      "Informative note to all agents: This is a context landmark that situates the rattorney.decision of req1 within your context: cmon-rattorney-dec000000001. It can serve as a point of reference.",
  })
  const afterAreaHeld = sendTurn("held-enclosing-area", false)
  if (!afterAreaHeld.decision.held.includes("area:cmon-rattorney-req000000001,cmon-rattorney-dec000000001")) {
    throw new Error(`expected enclosing area to be held, got held=${JSON.stringify(afterAreaHeld.decision.held)}`)
  }

  // Turns 11-13: advance past 10+ total assistant turns while enclosing area remains held.
  for (let t = 11; t <= 13; t++) {
    history.push({ role: "assistant", content: [{ type: "text", text: `more ${t}` }] })
    history.push({ role: "user", content: `ack ${t}` })
    sendTurn(`area-still-held-${t}`, false)
  }

  // Turn 14: enclosing area flushes atomically and replaces inner section + standalone cuts cleanly.
  history.push({ role: "assistant", content: [{ type: "text", text: "turn 14" }] })
  history.push({ role: "user", content: "ack 14" })
  const flush2 = sendTurn("flush-2-area-supersedes", true)
  const serializedFlush2 = JSON.stringify(flush2.messages)
  if (!serializedFlush2.includes("squirrelevant recall cmon-rattorney-req000000001")) {
    throw new Error("flush-2: enclosing area note missing after flush")
  }
  if (serializedFlush2.includes("squirrelevant recall cmon-rizzstructions-skill0000001")) {
    throw new Error("flush-2: inner section note leaked alongside enclosing area note")
  }
  if (serializedFlush2.includes("squirrelevant recall tool-result:toolu_read_1")) {
    throw new Error("flush-2: inner standalone note leaked alongside enclosing area note")
  }

  // Turn 15: a new section superseding one inside the committed area must not be re-held or mutate prefix.
  history.push({ role: "assistant", content: [{ type: "text", text: "turn 15" }] })
  history.push({
    role: "user",
    content: sectionBlock("cmon-rizzstructions-skill0000003", "third skill body"),
  })
  const postAreaTurn = sendTurn("post-area-stable", false)
  if (postAreaTurn.decision.held.includes("section:cmon-rizzstructions-skill0000001")) {
    throw new Error("inner section inside already-committed area was erroneously re-held")
  }
})
