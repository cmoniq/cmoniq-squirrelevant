import assert from "node:assert/strict"
import { test } from "node:test"
import type { CacheKnobs } from "../src/cache-config.js"
import { CacheEpochs, type EpochCandidate, type EpochDecision } from "../src/epoch.js"

/**
 * The cache epoch of a session — the tests of the row SRQ-SRT-011.
 *
 * The epoch decides when a cut is applied and when it is held. The cuts that are eligible
 * come from the context of the call alone (SRQ-SRT-004); the epoch never looks at the size
 * of the context window of a model.
 */

/** The knobs of a route that holds its cuts while the cache of the provider is warm. */
const AWARE: CacheKnobs = {
  cachePolicy: "cache-aware",
  cacheTtlSeconds: 300,
  cacheWriteMultiplier: 1.25,
  cacheReadMultiplier: 0.1,
  expectedHorizonCalls: 10,
  minFlushBytes: 4096,
  maxDeferredBytes: 262144,
  maxHoldCalls: 8,
  compactionDropRatio: 0.3,
}

/** The knobs of a route that cuts at once. */
const IMMEDIATE: CacheKnobs = { ...AWARE, cachePolicy: "immediate" }

/** One cut that the epoch may apply or hold. */
function candidate(key: string, savedBytes = 1000, suffixBytesAfter = 1000): EpochCandidate {
  return { key, savedBytes, suffixBytesAfter }
}

/** Decides one call of a session. */
function decide(
  epochs: CacheEpochs,
  input: {
    knobs?: CacheKnobs
    sessionKey?: string | null
    candidates?: readonly EpochCandidate[]
    bytesIn?: number
    now?: number
  },
): EpochDecision {
  return epochs.decide({
    sessionKey: input.sessionKey === undefined ? "ses_test" : input.sessionKey,
    knobs: input.knobs ?? AWARE,
    candidates: input.candidates ?? [candidate("area:a,b")],
    bytesIn: input.bytesIn ?? 10000,
    now: input.now ?? 1000,
  })
}

test("TST-SRT-004: the immediate policy applies every eligible cut on the same call", () => {
  const epochs = new CacheEpochs()
  const decision = decide(epochs, {
    knobs: IMMEDIATE,
    candidates: [candidate("area:a,b"), candidate("section:c")],
  })
  if (decision.apply.length !== 2) throw new Error("the immediate policy did not apply every cut")
  if (decision.held.length !== 0) throw new Error("the immediate policy held a cut")
  if (decision.flushed) throw new Error("the immediate policy flushed a cut")
  if (decision.flushReason !== null) throw new Error("the immediate policy named a reason")
})

test("TST-SRT-011: the cache-aware policy holds the cuts that became eligible", () => {
  const epochs = new CacheEpochs()
  const decision = decide(epochs, { candidates: [candidate("area:a,b"), candidate("section:c")] })
  if (decision.apply.length !== 0) throw new Error("the cache-aware policy applied a cut right away")
  if (decision.held.length !== 2) throw new Error("the cache-aware policy did not hold the cuts")
  if (decision.flushed) throw new Error("the cache-aware policy flushed a cut right away")
  if (decision.heldBytes !== 2000) throw new Error(`the held bytes are ${decision.heldBytes}`)
})

test("TST-SRT-011: a call without a session applies every eligible cut", () => {
  const epochs = new CacheEpochs()
  const decision = decide(epochs, { sessionKey: null })
  if (decision.apply.length !== 1) throw new Error("a call without a session did not apply its cut")
  if (decision.held.length !== 0) throw new Error("a call without a session held a cut")
})

test("TST-SRT-011: the holds of a session are flushed when the cache is gone", () => {
  const epochs = new CacheEpochs()
  decide(epochs, { now: 1000 })
  const decision = decide(epochs, { now: 1000 + 301_000 })
  if (!decision.flushed) throw new Error("the holds of an idle session were not flushed")
  if (decision.flushReason !== "idle") throw new Error(`the flush was ${decision.flushReason}`)
  if (decision.apply.length !== 1) throw new Error("the flush did not apply the held cut")
  if (decision.held.length !== 0) throw new Error("the holds were not empty after the flush")
})

test("TST-SRT-011: a cut that is committed is applied again, so that the prefix stays the same", () => {
  const epochs = new CacheEpochs()
  decide(epochs, { now: 1000 })
  decide(epochs, { now: 1000 + 301_000 })
  const third = decide(epochs, { now: 1000 + 302_000 })
  if (third.apply.length !== 1) throw new Error("the committed cut was not applied again")
  if (third.held.length !== 0) throw new Error("the committed cut was held again")
  if (third.flushed) throw new Error("the session flushed without a hold")
})

test("TST-SRT-011: the holds are flushed when the reads of the horizon pay for the write", () => {
  const epochs = new CacheEpochs()
  // 5000 saved bytes read ten times at 0.1 pay 5000; the suffix of 1000 bytes written at
  // 1.25 costs 1150. The flush is worth its cost.
  const decision = decide(epochs, { candidates: [candidate("area:a,b", 5000, 1000)] })
  if (!decision.flushed) throw new Error("the break-even flush did not happen")
  if (decision.flushReason !== "break_even") throw new Error(`the flush was ${decision.flushReason}`)
})

test("TST-SRT-011: a small hold is not flushed even when the suffix is small", () => {
  const epochs = new CacheEpochs()
  const decision = decide(epochs, { candidates: [candidate("area:a,b", 1000, 1000)] })
  if (decision.flushed) throw new Error("a hold below the minimum was flushed")
  if (decision.flushReason !== null) throw new Error("a hold below the minimum named a reason")
})

test("TST-SRT-011: a hold that is big enough to pay for itself is flushed", () => {
  const epochs = new CacheEpochs()
  // 5000 saved bytes read ten times at 0.1 pay 5000; the suffix of 100000 bytes written at
  // 1.25 costs 115000. The flush costs more than it saves.
  const decision = decide(epochs, { candidates: [candidate("area:a,b", 5000, 100000)] })
  if (decision.flushed) throw new Error("a hold that does not pay for itself was flushed")
})

test("TST-SRT-011: the holds are flushed when they grow too much for the context", () => {
  const epochs = new CacheEpochs()
  const knobs: CacheKnobs = { ...AWARE, maxDeferredBytes: 1000 }
  const decision = decide(epochs, { knobs, candidates: [candidate("area:a,b", 1500, 1000)] })
  if (!decision.flushed) throw new Error("the bloat cap did not flush the holds")
  if (decision.flushReason !== "max_deferred_bytes") throw new Error(`the flush was ${decision.flushReason}`)
})

test("TST-SRT-011: the holds are flushed when they are held for too many calls", () => {
  const epochs = new CacheEpochs()
  const knobs: CacheKnobs = { ...AWARE, maxHoldCalls: 2 }
  const first = decide(epochs, { knobs, candidates: [candidate("area:a,b", 1000, 100000)] })
  if (first.flushed) throw new Error("the holds were flushed on the first call")
  const second = decide(epochs, { knobs, candidates: [candidate("area:a,b", 1000, 100000)] })
  if (second.flushed) throw new Error("the holds were flushed on the second call")
  const third = decide(epochs, { knobs, candidates: [candidate("area:a,b", 1000, 100000)] })
  if (!third.flushed) throw new Error("the holds were not flushed after the third call")
  if (third.flushReason !== "max_hold_calls") throw new Error(`the flush was ${third.flushReason}`)
})

test("TST-SRT-011: a payload that shrank by the drop ratio drops the holds of the session", () => {
  const epochs = new CacheEpochs()
  const knobs: CacheKnobs = { ...AWARE, maxHoldCalls: 2 }
  decide(epochs, { knobs, bytesIn: 10000 })
  const compacted = decide(epochs, { knobs, bytesIn: 1000 })
  if (!compacted.compacted) throw new Error("the drop of the payload was not seen")
  if (compacted.held.length !== 1) throw new Error("the hold was not dropped with the payload")
  // The counter of the held calls starts again: the third call does not flush the holds.
  const third = decide(epochs, { knobs, bytesIn: 1000 })
  if (third.flushed) throw new Error("the holds were flushed although the counter was reset")
  if (third.compacted) throw new Error("a payload that did not shrink was seen as compacted")
})

test("TST-SRT-011: the epoch of one session does not touch the epoch of another", () => {
  const epochs = new CacheEpochs()
  decide(epochs, { sessionKey: "ses_one" })
  const other = decide(epochs, { sessionKey: "ses_two" })
  if (other.apply.length !== 0) throw new Error("the holds of a session were applied in another")
  if (other.held.length !== 1) throw new Error("the second session holds nothing")
})

test("TST-SRT-011: the epoch of a session holds the cuts of many calls and flushes them at once", () => {
  const epochs = new CacheEpochs()
  const knobs: CacheKnobs = { ...AWARE, cacheTtlSeconds: 30 }

  const first = decide(epochs, { knobs, now: 1000, candidates: [candidate("area:a,b")] })
  if (first.held.length !== 1) throw new Error("the first call holds nothing")

  const second = decide(epochs, { knobs, now: 2000, candidates: [candidate("area:a,b")] })
  if (second.held.length !== 1) throw new Error("the second call holds nothing")
  if (second.apply.length !== 0) throw new Error("the second call applied a held cut")

  const third = decide(epochs, {
    knobs,
    now: 3000,
    candidates: [candidate("area:a,b"), candidate("section:c")],
  })
  if (third.held.length !== 2) throw new Error("the third call holds one cut only")

  const fourth = decide(epochs, {
    knobs,
    now: 3000 + 31_000,
    candidates: [candidate("area:a,b"), candidate("section:c")],
  })
  if (!fourth.flushed) throw new Error("the epoch did not flush the holds of the session")
  if (fourth.apply.length !== 2) throw new Error("the flush did not apply every held cut")
  if (fourth.held.length !== 0) throw new Error("the holds were not empty after the flush")
})

test("TST-SRT-011: held cuts refresh suffixBytesAfter as the conversation grows", () => {
  const epochs = new CacheEpochs()
  // Turn 1: cut is below minFlushBytes with a small suffix (1000 B).
  const first = decide(epochs, { now: 1000, candidates: [candidate("area:a,b", 2000, 1000)] })
  if (first.flushed) throw new Error("the small hold was flushed on turn 1")

  // Turn 2: a second cut arrives (total 5000 B >= minFlushBytes), while the tail after area:a,b
  // has grown to 100000 B. Break-even must use the live 100000 B suffix and stay held.
  const second = decide(epochs, {
    now: 2000,
    candidates: [candidate("area:a,b", 2000, 100000), candidate("section:c", 3000, 500)],
  })
  if (second.flushed) throw new Error("stale suffixBytesAfter caused a premature break-even flush")
  if (second.held.length !== 2) throw new Error(`expected 2 held cuts, got ${second.held.length}`)
})

test("TST-SRT-011: a vanished candidate is dropped from held cuts", () => {
  const epochs = new CacheEpochs()
  decide(epochs, { now: 1000, candidates: [candidate("area:a,b", 1000, 1000)] })
  const second = decide(epochs, { now: 2000, candidates: [] })
  if (second.held.length !== 0) throw new Error("a vanished candidate remained held")
  if (second.heldBytes !== 0) throw new Error(`expected 0 heldBytes, got ${second.heldBytes}`)
})

test("TST-SRT-011: compaction clears committed cuts as well as held cuts", () => {
  const epochs = new CacheEpochs()
  decide(epochs, { now: 1000, bytesIn: 10000, candidates: [candidate("area:a,b", 5000, 1000)] })
  // Compaction shrinks bytesIn by >30%, resetting committed cuts.
  const afterCompact = decide(epochs, {
    now: 2000,
    bytesIn: 1000,
    candidates: [candidate("area:a,b", 1000, 100000)],
  })
  if (!afterCompact.compacted) throw new Error("compaction was not detected")
  if (afterCompact.apply.length !== 0) throw new Error("committed cut survived compaction")
  if (afterCompact.held.length !== 1) throw new Error("post-compaction candidate was not held")
})

test("TST-SRT-011: committed cut keeps its frozen noteText when later candidate text changes", () => {
  const epochs = new CacheEpochs()
  const first = decide(epochs, {
    now: 1000,
    candidates: [{ key: "span:tool-result:t1", savedBytes: 5000, suffixBytesAfter: 1000, noteText: "bulky note" }],
  })
  if (!first.flushed) throw new Error("expected break-even flush on first call")
  if (first.committedNotes?.get("span:tool-result:t1") !== "bulky note") {
    throw new Error("committed note was not recorded on flush")
  }

  const second = decide(epochs, {
    now: 2000,
    candidates: [{ key: "span:tool-result:t1", savedBytes: 5000, suffixBytesAfter: 1000, noteText: "duplicate note" }],
  })
  if (second.committedNotes?.get("span:tool-result:t1") !== "bulky note") {
    throw new Error(`expected frozen bulky note, got ${second.committedNotes?.get("span:tool-result:t1")}`)
  }
})

test("TST-SRT-011: committed inner cut stays applied while enclosing cut is held, then is superseded on flush", () => {
  const epochs = new CacheEpochs()
  const knobs: CacheKnobs = { ...AWARE, maxHoldCalls: 2 }
  // Commit inner section immediately via break-even.
  const first = decide(epochs, {
    knobs,
    now: 1000,
    candidates: [{ key: "section:s1", savedBytes: 5000, suffixBytesAfter: 1000, noteText: "sec note" }],
  })
  if (!first.flushed || !first.apply.includes("section:s1")) {
    throw new Error("inner section was not committed")
  }

  // Enclosing area becomes eligible but does not break even -> must be held while section:s1 stays applied.
  const second = decide(epochs, {
    knobs,
    now: 2000,
    candidates: [
      { key: "section:s1", savedBytes: 5000, suffixBytesAfter: 100000, noteText: "sec note", subsumedBy: ["area:a,b"] },
      { key: "area:a,b", savedBytes: 1000, suffixBytesAfter: 100000, noteText: "area note" },
    ],
  })
  if (second.flushed) throw new Error("enclosing area flushed prematurely")
  if (!second.apply.includes("section:s1")) throw new Error("committed inner section un-cut itself while area was held")
  if (!second.held.includes("area:a,b")) throw new Error("enclosing area was not held")

  // Next hold call still keeps section:s1 applied.
  const third = decide(epochs, {
    knobs,
    now: 3000,
    candidates: [
      { key: "section:s1", savedBytes: 5000, suffixBytesAfter: 100000, noteText: "sec note", subsumedBy: ["area:a,b"] },
      { key: "area:a,b", savedBytes: 1000, suffixBytesAfter: 100000, noteText: "area note" },
    ],
  })
  if (third.flushed || !third.apply.includes("section:s1")) {
    throw new Error("inner section did not remain applied on second hold call")
  }

  // Third call hits maxHoldCalls=2 -> flushes area:a,b and drops subsumed section:s1 from apply.
  const fourth = decide(epochs, {
    knobs,
    now: 4000,
    candidates: [
      { key: "section:s1", savedBytes: 5000, suffixBytesAfter: 100000, noteText: "sec note", subsumedBy: ["area:a,b"] },
      { key: "area:a,b", savedBytes: 1000, suffixBytesAfter: 100000, noteText: "area note" },
    ],
  })
  if (!fourth.flushed) throw new Error("enclosing area did not flush at maxHoldCalls")
  if (!fourth.apply.includes("area:a,b")) throw new Error("enclosing area was not applied on flush")
  if (fourth.apply.includes("section:s1")) throw new Error("subsumed inner section remained applied after enclosing area flushed")

  // A newly eligible inner cut inside the already-committed area must not enter held cuts.
  const fifth = decide(epochs, {
    knobs,
    now: 5000,
    candidates: [
      { key: "section:s1", savedBytes: 5000, suffixBytesAfter: 100000, noteText: "sec note", subsumedBy: ["area:a,b"] },
      { key: "span:t1", savedBytes: 3000, suffixBytesAfter: 100000, noteText: "span note", subsumedBy: ["area:a,b"] },
      { key: "area:a,b", savedBytes: 1000, suffixBytesAfter: 100000, noteText: "area note" },
    ],
  })
  if (fifth.held.length !== 0) throw new Error(`subsumed inner cut was erroneously held: ${JSON.stringify(fifth.held)}`)
  if (fifth.apply.length !== 1 || fifth.apply[0] !== "area:a,b") {
    throw new Error(`expected only area:a,b applied, got ${JSON.stringify(fifth.apply)}`)
  }
})

test("TST-SRT-011: CacheEpochs bounds in-memory sessions by maxSessions (LRU) and evicts idle sessions", () => {
  const epochs = new CacheEpochs({ maxSessions: 2, sessionIdleMs: 10_000 })
  // Hold a cut in ses_a and ses_b, touch ses_a to make ses_b least-recently-used, then add ses_c.
  decide(epochs, { sessionKey: "ses_a", now: 1_000 })
  decide(epochs, { sessionKey: "ses_b", now: 2_000 })
  decide(epochs, { sessionKey: "ses_a", now: 3_000 })
  decide(epochs, { sessionKey: "ses_c", now: 4_000 })
  assert.equal(epochs.sessionCount, 2)

  // ses_a survived eviction (holdCalls was already 2), while ses_b was evicted and starts fresh.
  const knobs: CacheKnobs = { ...AWARE, maxHoldCalls: 2 }
  const resumedA = decide(epochs, { sessionKey: "ses_a", knobs, now: 5_000 })
  assert.equal(resumedA.flushed, true)

  // Advance past sessionIdleMs (10s): inserting ses_d evicts idle sessions ses_a and ses_c.
  decide(epochs, { sessionKey: "ses_d", now: 20_000 })
  assert.equal(epochs.sessionCount, 1)
})
