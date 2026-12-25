/**
 * The cache epoch of a session: the cuts that are applied, the cuts that are held, and active recall pointers.
 *
 * While the cache of a provider is warm, the prefix forwarded to it stays byte-identical until
 * flushing is worth its cost (SRQ-SRT-011); in-memory session state also powers loopback inspection (SRQ-SRT-019).
 */

import type { CacheKnobs } from "./cache-config.js"
import type { PressureThresholds } from "./pressure-config.js"
import {
  advisoryOf,
  compactedSince,
  flushReasonOf,
  heldBytesOf,
  isSubsumedIn,
  updatePressureAdvisory,
  type CompactionAdvisory,
  type EpochCandidate,
  type FlushReason,
  type HeldCut,
  type SessionEpochSnapshot,
  type SessionRecallRecord,
} from "./epoch-policy.js"

export type {
  CompactionAdvisory,
  EpochCandidate,
  FlushReason,
  SessionEpochSnapshot,
  SessionRecallRecord,
} from "./epoch-policy.js"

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
  /** Optional resolved pressure thresholds for this route and model (SRQ-SRT-021). */
  readonly pressure?: PressureThresholds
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

/** The thing that decides what a call applies and what it holds. */
export interface EpochDecider {
  decide(input: EpochInput): EpochDecision
}

/** In-memory state tracked per session while its cache is warm. */
interface SessionState {
  readonly committed: Map<string, string | undefined>
  readonly held: Map<string, HeldCut>
  readonly recalls: Map<string, SessionRecallRecord>
  callerScope?: string
  observedBytesIn?: number
  lastCallAt?: number
  lastBytesIn?: number
  lastPromptTokens?: number
  holdCalls: number
  deepCleanApplied: boolean
  compactionRecommended: boolean
  compactionAdvised: boolean
  compactionAutoCompact: boolean
  compactionCeilingTokens?: number
}

/**
 * In-memory cache epochs for all active gateway sessions.
 *
 * State lives strictly in memory with LRU and idle eviction bounds; no database is used.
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
   * Immediate routes apply every eligible cut on the same call; cache-aware routes hold new
   * cuts while warm and flush atomically when break-even, idle TTL, or bloat caps trigger.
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
      resetSessionFields(state)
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
      if (isSubsumedIn(candidate, present)) continue
      state.held.set(candidate.key, {
        savedBytes: candidate.savedBytes,
        suffixBytesAfter: candidate.suffixBytesAfter,
        noteText: candidate.noteText,
      })
    }
    const lastTokens = state.lastPromptTokens ?? null
    const pressure = input.pressure
    const pressureActive =
      pressure !== undefined && lastTokens !== null && lastTokens >= pressure.deepCleanAboveTokens
    const preFlushHeldBytes = heldBytesOf(state)
    let flushReason = flushReasonOf(state, input.now, input.knobs)
    if (!flushReason && pressureActive && preFlushHeldBytes >= input.knobs.minFlushBytes) {
      flushReason = "deep_clean"
    }
    if (flushReason) {
      for (const [key, cut] of state.held.entries()) state.committed.set(key, cut.noteText)
      state.held.clear()
      state.holdCalls = 0
    }
    if (pressure && lastTokens !== null) {
      updatePressureAdvisory(state, pressure, lastTokens, flushReason, preFlushHeldBytes, input.knobs.minFlushBytes)
    }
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
    state.observedBytesIn = input.bytesIn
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

  /** Associates an external caller session id (such as a Claude Code UUID) without altering epoch timestamps. */
  recordCallerScope(sessionKey: string, callerScope: string, bytesIn: number, now = Date.now()): void {
    const state = this.stateOf(sessionKey, now)
    state.callerScope = callerScope
    state.observedBytesIn = bytesIn
  }

  /** Records total upstream prompt tokens observed on the latest response and updates pressure state. */
  recordUsage(
    sessionKey: string,
    promptTokens: number,
    pressure?: PressureThresholds,
    now = Date.now(),
  ): void {
    const state = this.stateOf(sessionKey, now)
    state.lastPromptTokens = promptTokens
    if (!pressure) return
    if (promptTokens < pressure.compactionAdviseAboveTokens) {
      state.compactionRecommended = false
      return
    }
    if (state.deepCleanApplied && state.held.size === 0) {
      state.compactionRecommended = true
      state.compactionCeilingTokens = pressure.compactionAdviseAboveTokens
      state.compactionAutoCompact = pressure.autoCompact
    }
  }

  /** Tells whether a session should evaluate deep-clean rules (above threshold or already deep-cleaned in this epoch). */
  isDeepCleanActive(sessionKey: string | null, pressure: PressureThresholds | undefined): boolean {
    if (!sessionKey || !pressure) return false
    const state = this.sessions.get(sessionKey)
    if (!state) return false
    if (state.deepCleanApplied) return true
    return state.lastPromptTokens !== undefined && state.lastPromptTokens >= pressure.deepCleanAboveTokens
  }

  /** Evaluates Stage 3 compaction advisory when a call had zero eligible cuts under active pressure. */
  recordNoCutPressureCheck(
    sessionKey: string,
    pressure: PressureThresholds | undefined,
    now = Date.now(),
  ): void {
    if (!pressure) return
    const state = this.stateOf(sessionKey, now)
    const tokens = state.lastPromptTokens
    if (tokens === undefined || tokens < pressure.deepCleanAboveTokens) return
    state.deepCleanApplied = true
    if (tokens >= pressure.compactionAdviseAboveTokens) {
      state.compactionRecommended = true
      state.compactionCeilingTokens = pressure.compactionAdviseAboveTokens
      state.compactionAutoCompact = pressure.autoCompact
    }
  }

  /** Marks the current epoch's compaction advisory as acknowledged so hooks act at most once per epoch. */
  ackAdvisory(id: string): string | null {
    const resolved = this.resolveSessionId(id)
    if (!resolved) return null
    const state = this.sessions.get(resolved)
    if (!state) return null
    state.compactionAdvised = true
    return resolved
  }

  /** Records recall pointers for cuts applied in this session, preserving oldest-to-newest order. */
  recordAppliedCuts(sessionKey: string, records: readonly SessionRecallRecord[], now = Date.now()): void {
    if (records.length === 0) return
    const state = this.stateOf(sessionKey, now)
    for (const record of records) {
      if (state.recalls.has(record.id)) continue
      state.recalls.set(record.id, record)
    }
  }

  /** Resolves an exact session key or caller session scope, preferring the largest main epoch. */
  resolveSessionId(id: string): string | null {
    if (this.sessions.has(id)) return id
    let bestKey: string | null = null
    let bestBytes = -1
    let bestCallAt = -1
    for (const [key, state] of this.sessions.entries()) {
      if (state.callerScope !== id) continue
      const bytes = state.observedBytesIn ?? state.lastBytesIn ?? 0
      const callAt = state.lastCallAt ?? 0
      if (bytes > bestBytes || (bytes === bestBytes && callAt >= bestCallAt)) {
        bestKey = key
        bestBytes = bytes
        bestCallAt = callAt
      }
    }
    return bestKey
  }

  /** Returns a read-only snapshot of one session for loopback status endpoints, or null if unknown. */
  snapshot(id: string): SessionEpochSnapshot | null {
    const resolved = this.resolveSessionId(id)
    if (!resolved) return null
    const state = this.sessions.get(resolved)
    if (!state) return null
    return {
      session: resolved,
      lastPromptTokens: state.lastPromptTokens ?? null,
      heldCuts: state.held.size,
      heldBytes: heldBytesOf(state),
      deepCleanApplied: state.deepCleanApplied,
      compaction: advisoryOf(state),
      recalls: [...state.recalls.values()],
    }
  }

  /** Clears in-memory epoch, recall, and advisory state for a session (or caller scope) on compaction reset. */
  resetSession(id: string): string | null {
    const resolved = this.resolveSessionId(id)
    if (!resolved) return null
    if (this.sessions.has(id)) {
      clearSessionOnReset(this.sessions.get(id)!)
      return resolved
    }
    for (const state of this.sessions.values()) {
      if (state.callerScope === id) clearSessionOnReset(state)
    }
    return resolved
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
    const state: SessionState = {
      committed: new Map(),
      held: new Map(),
      recalls: new Map(),
      holdCalls: 0,
      deepCleanApplied: false,
      compactionRecommended: false,
      compactionAdvised: false,
      compactionAutoCompact: false,
    }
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

/** Clears epoch-scoped cuts, recalls, and compaction advisory flags on compaction or reset. */
function resetSessionFields(state: SessionState): void {
  state.committed.clear()
  state.held.clear()
  state.recalls.clear()
  state.holdCalls = 0
  state.deepCleanApplied = false
  state.compactionRecommended = false
  state.compactionAdvised = false
  state.compactionCeilingTokens = undefined
}

/** Resets epoch fields and stale sizing/recency metadata so dead pre-compaction epochs never shadow new ones. */
function clearSessionOnReset(state: SessionState): void {
  resetSessionFields(state)
  state.lastBytesIn = undefined
  state.observedBytesIn = undefined
  state.lastPromptTokens = undefined
  state.lastCallAt = undefined
}
