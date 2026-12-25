/**
 * The cache epoch of a session: the cuts that are applied and the cuts that are held.
 *
 * While the cache of a provider is warm, the prefix that is forwarded to it has to stay
 * byte-identical, or the provider writes the whole prefix again. The epoch therefore holds
 * the cuts that are eligible but not yet applied, and flushes them when the flush is worth
 * what it costs (SRQ-SRT-011).
 *
 * The state of a session is held in memory and nowhere else: no database, no file. Which
 * cuts are eligible is decided by the context of the call alone (SRQ-SRT-004); the epoch
 * only decides when they are applied.
 */

import type { CacheKnobs } from "./cache-config.js"

/** Maximum sessions tracked in memory so a long-running gateway stays bounded. */
export const DEFAULT_MAX_TRACKED_SESSIONS = 256

/** Idle window after which an inactive session's epoch state is evicted (24 hours). */
export const DEFAULT_SESSION_IDLE_MS = 24 * 60 * 60 * 1000

/** Optional bounds for the in-memory session epoch table. */
export interface CacheEpochsOptions {
  /** Maximum distinct sessions retained in memory before evicting the least recently used. */
  readonly maxSessions?: number
  /** Idle duration in milliseconds after which an inactive session may be evicted. */
  readonly sessionIdleMs?: number
}

/** One cut that the epoch may apply or hold. */
export interface EpochCandidate {
  /** The identity of the cut; the same in every call that carries it. */
  readonly key: string
  /** The bytes the cut saves in the forwarded call. */
  readonly savedBytes: number
  /** The bytes of the call that follow the cut; they are written again when the cut is applied. */
  readonly suffixBytesAfter: number
  /** The note text of the cut, frozen at commit time so the prefix stays byte-identical (SRQ-SRT-011). */
  readonly noteText?: string
  /** Keys of enclosing candidates that supersede this cut once applied (SRQ-SRT-011). */
  readonly subsumedBy?: readonly string[]
}

/** What the epoch is told about the call it decides. */
export interface EpochInput {
  /** The session of the call; a call without one applies every eligible cut. */
  readonly sessionKey: string | null
  /** The knobs of the route of the call. */
  readonly knobs: CacheKnobs
  /** The cuts that are eligible in this call. */
  readonly candidates: readonly EpochCandidate[]
  /** The bytes of the call as it arrived. */
  readonly bytesIn: number
  /** The time of the call, in milliseconds since the epoch. */
  readonly now: number
}

/** What the epoch decided about the cuts of a call. */
export interface EpochDecision {
  /** The keys of the cuts that the call applies. */
  readonly apply: readonly string[]
  /** The keys of the cuts that the call holds. */
  readonly held: readonly string[]
  /** Whether the holds of the session were flushed in this call. */
  readonly flushed: boolean
  /** Why the holds were flushed, when they were. */
  readonly flushReason: FlushReason | null
  /** Whether the payload of the call was smaller than the one before it by the drop ratio. */
  readonly compacted: boolean
  /** The bytes of the cuts that the call holds. */
  readonly heldBytes: number
  /** Frozen note text recorded when each applied cut was committed (SRQ-SRT-011). */
  readonly committedNotes?: ReadonlyMap<string, string>
}

/** Why the holds of a session were flushed. */
export type FlushReason = "idle" | "break_even" | "max_deferred_bytes" | "max_hold_calls"

/** The thing that decides what a call applies and what it holds. */
export interface EpochDecider {
  decide(input: EpochInput): EpochDecision
}

/** A cut that a session holds: eligible, but not applied while the cache is warm. */
interface HeldCut {
  readonly savedBytes: number
  readonly suffixBytesAfter: number
  readonly noteText?: string
}

/** What is held of a session while its cache is warm. */
interface SessionState {
  /** The cuts that are applied and stay applied, mapped to their frozen note text (when recorded). */
  readonly committed: Map<string, string | undefined>
  /** The cuts that are held, with the bytes that say whether a flush is worth its cost. */
  readonly held: Map<string, HeldCut>
  /** The time of the last call of the session. */
  lastCallAt?: number
  /** The bytes of the last call of the session. */
  lastBytesIn?: number
  /** The calls in which the cuts of the session were held. */
  holdCalls: number
}

/**
 * The epochs of the sessions of the gateway.
 *
 * The epoch of a session is decided by the calls of that session alone: the knobs of the
 * route, the cuts that are eligible now, the size of the payload and the time of the call.
 */
export class CacheEpochs implements EpochDecider {
  private readonly sessions = new Map<string, SessionState>()
  private readonly maxSessions: number
  private readonly sessionIdleMs: number

  constructor(options: CacheEpochsOptions = {}) {
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_TRACKED_SESSIONS
    this.sessionIdleMs = options.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS
  }

  /** Number of sessions currently tracked in memory. */
  get sessionCount(): number {
    return this.sessions.size
  }

  /**
   * Decides what a call applies and what it holds.
   *
   * The immediate policy applies every eligible cut on the same call. The cache-aware
   * policy applies the cuts that the session has already committed, holds the cuts that
   * became eligible now, and flushes the holds of the session when the flush is worth what
   * it costs.
   */
  decide(input: EpochInput): EpochDecision {
    const present = new Set(input.candidates.map((candidate) => candidate.key))
    if (input.knobs.cachePolicy === "immediate" || input.sessionKey === null) {
      return {
        apply: input.candidates
          .filter((candidate) => !isSubsumedIn(candidate, present))
          .map((candidate) => candidate.key),
        held: [],
        flushed: false,
        flushReason: null,
        compacted: false,
        heldBytes: 0,
      }
    }
    const state = this.stateOf(input.sessionKey, input.now)
    const compacted = compactedSince(state, input.bytesIn, input.knobs.compactionDropRatio)
    if (compacted) {
      // The caller compacted the context: the cuts that were held or committed are gone with it.
      state.committed.clear()
      state.held.clear()
      state.holdCalls = 0
    }
    const candidateByKey = new Map(input.candidates.map((candidate) => [candidate.key, candidate]))
    for (const key of state.held.keys()) {
      const candidate = candidateByKey.get(key)
      if (!candidate || state.committed.has(key) || isSubsumedIn(candidate, present)) {
        state.held.delete(key)
      }
    }
    for (const candidate of input.candidates) {
      if (state.committed.has(candidate.key)) continue
      // An uncommitted cut already enclosed by another present candidate (committed or held)
      // will be superseded when applied; holding it would double-count or cause no-op flushes.
      if (isSubsumedIn(candidate, present)) continue
      // Refresh savedBytes and suffixBytesAfter every call so break-even uses the live tail size.
      state.held.set(candidate.key, {
        savedBytes: candidate.savedBytes,
        suffixBytesAfter: candidate.suffixBytesAfter,
        noteText: candidate.noteText,
      })
    }
    const flushReason = flushReasonOf(state, input.now, input.knobs)
    if (flushReason) {
      for (const [key, cut] of state.held.entries()) state.committed.set(key, cut.noteText)
      state.held.clear()
      state.holdCalls = 0
    }
    // Prune committed cuts that are now superseded by a committed enclosing cut.
    for (const candidate of input.candidates) {
      if (state.committed.has(candidate.key) && isSubsumedIn(candidate, state.committed)) {
        state.committed.delete(candidate.key)
      }
    }
    const apply = input.candidates
      .filter(
        (candidate) =>
          state.committed.has(candidate.key) && !isSubsumedIn(candidate, state.committed),
      )
      .map((candidate) => candidate.key)
    const committedNotes = new Map<string, string>()
    for (const key of apply) {
      const frozen = state.committed.get(key)
      if (frozen !== undefined) committedNotes.set(key, frozen)
    }
    const held = [...state.held.keys()]
    state.lastCallAt = input.now
    state.lastBytesIn = input.bytesIn
    if (state.held.size > 0) state.holdCalls += 1
    return {
      apply,
      held,
      flushed: flushReason !== null,
      flushReason,
      compacted,
      heldBytes: heldBytesOf(state),
      committedNotes,
    }
  }

  /** Returns the state of a session, refreshing LRU order and evicting idle or excess entries. */
  private stateOf(sessionKey: string, now: number): SessionState {
    const known = this.sessions.get(sessionKey)
    if (known) {
      this.sessions.delete(sessionKey)
      this.sessions.set(sessionKey, known)
      return known
    }
    this.evictInactive(now)
    const state: SessionState = { committed: new Map(), held: new Map(), holdCalls: 0 }
    this.sessions.set(sessionKey, state)
    if (this.maxSessions > 0) {
      while (this.sessions.size > this.maxSessions) {
        const oldest = this.sessions.keys().next().value
        if (oldest === undefined) break
        this.sessions.delete(oldest)
      }
    }
    return state
  }

  /** Drops sessions that have stayed idle beyond `sessionIdleMs`. */
  private evictInactive(now: number): void {
    if (this.sessionIdleMs <= 0) return
    for (const [key, state] of this.sessions.entries()) {
      if (state.lastCallAt !== undefined && now - state.lastCallAt >= this.sessionIdleMs) {
        this.sessions.delete(key)
      }
    }
  }
}

/** Tells whether any enclosing cut named in `subsumedBy` is present in `active`. */
function isSubsumedIn(
  candidate: EpochCandidate,
  active: { has(key: string): boolean },
): boolean {
  if (!candidate.subsumedBy || candidate.subsumedBy.length === 0) return false
  return candidate.subsumedBy.some((key) => active.has(key))
}

/**
 * Tells whether the payload of a call is smaller than the one before it by the drop ratio.
 *
 * A caller that compacted its context sends a much smaller payload; the cuts that were
 * held are gone with it and are not waited for.
 */
function compactedSince(state: SessionState, bytesIn: number, ratio: number): boolean {
  if (state.lastBytesIn === undefined) return false
  return state.lastBytesIn - bytesIn >= state.lastBytesIn * ratio
}

/**
 * Tells whether the holds of a session are to be flushed now.
 *
 * The cache of the provider is gone when the session was idle for longer than its time to
 * live, so a flush costs nothing then. Otherwise the flush is worth its cost when the
 * reads that the horizon of the session saves pay for the write of the suffix that the
 * flush causes. And the holds are flushed anyway when they grow too much for the context.
 */
function flushReasonOf(state: SessionState, now: number, knobs: CacheKnobs): FlushReason | null {
  if (state.held.size === 0) return null
  const idleSeconds = state.lastCallAt === undefined ? 0 : (now - state.lastCallAt) / 1000
  if (idleSeconds >= knobs.cacheTtlSeconds) return "idle"
  if (breaksEven(state, knobs)) return "break_even"
  if (heldBytesOf(state) >= knobs.maxDeferredBytes) return "max_deferred_bytes"
  if (state.holdCalls >= knobs.maxHoldCalls) return "max_hold_calls"
  return null
}

/**
 * Tells whether the reads of the horizon of a session pay for the write that the flush of
 * its holds causes.
 *
 * The saved bytes are read once per call of the horizon and cost the read price; the suffix
 * after the earliest held cut is written again and costs the difference between the write
 * price and the read price.
 */
function breaksEven(state: SessionState, knobs: CacheKnobs): boolean {
  const heldBytes = heldBytesOf(state)
  if (heldBytes < knobs.minFlushBytes) return false
  const suffixAfterEarliest = suffixAfterEarliestOf(state)
  const saved = heldBytes * knobs.expectedHorizonCalls * knobs.cacheReadMultiplier
  const cost = suffixAfterEarliest * (knobs.cacheWriteMultiplier - knobs.cacheReadMultiplier)
  return saved >= cost
}

/** The bytes that the held cuts of a session save. */
function heldBytesOf(state: SessionState): number {
  let total = 0
  for (const cut of state.held.values()) total += cut.savedBytes
  return total
}

/**
 * The bytes of the call that follow the earliest held cut.
 *
 * The earliest cut has the longest suffix behind it, so the longest suffix of the holds is
 * the one of the earliest cut.
 */
function suffixAfterEarliestOf(state: SessionState): number {
  let longest = 0
  for (const cut of state.held.values()) {
    if (cut.suffixBytesAfter > longest) longest = cut.suffixBytesAfter
  }
  return longest
}
