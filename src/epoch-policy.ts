/**
 * Pure cache-epoch policy calculations and shared session snapshot types (SRQ-SRT-011, SRQ-SRT-019).
 *
 * Isolates break-even, idle, bloat-cap, and compaction-drop rules from the stateful session map.
 */

import type { CacheKnobs } from "./cache-config.js"
import type { PressureThresholds } from "./pressure-config.js"
import type { SessionUsageSummary } from "./session-usage.js"

/** Why the holds of a session were flushed. */
export type FlushReason = "idle" | "break_even" | "max_deferred_bytes" | "max_hold_calls" | "deep_clean"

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

/** One recall pointer recorded for a session after a cut was applied (SRQ-SRT-019). */
export interface SessionRecallRecord {
  /** Primary recall id usable with `squirrelevant recall <id>`. */
  readonly id: string
  /** Category of the cut stored under `id`. */
  readonly kind: "area" | "section" | "span"
  /** Concise non-secret label describing what was cut. */
  readonly summary: string
}

/** Compaction advisory state exposed on `GET /sessions/<id>` when pressure policy is configured. */
export interface CompactionAdvisory {
  readonly recommended: boolean
  readonly advised: boolean
  readonly autoCompact: boolean
  readonly reason: "pruning_exhausted_above_ceiling" | null
  readonly observedPromptTokens: number | null
  readonly ceilingTokens: number | null
}

/** Read-only view of one tracked session exposed by `GET /sessions/<id>` (SRQ-SRT-019, SRQ-SRT-021, SRQ-SRT-023). */
export interface SessionEpochSnapshot {
  readonly session: string
  readonly lastPromptTokens: number | null
  readonly heldCuts: number
  readonly heldBytes: number
  readonly deepCleanApplied: boolean
  readonly compaction: CompactionAdvisory
  readonly recalls: readonly SessionRecallRecord[]
  readonly usage: SessionUsageSummary
}

/** A cut that a session holds: eligible, but not applied while the cache is warm. */
export interface HeldCut {
  readonly savedBytes: number
  readonly suffixBytesAfter: number
  readonly noteText?: string
}

/** Subset of session state read by pure flush and compaction predicates. */
export interface EpochPolicyState {
  readonly held: ReadonlyMap<string, HeldCut>
  readonly lastCallAt?: number
  readonly lastBytesIn?: number
  readonly holdCalls: number
}

/** Tells whether any enclosing cut named in `subsumedBy` is present in `active`. */
export function isSubsumedIn(
  candidate: EpochCandidate,
  active: { has(key: string): boolean },
): boolean {
  if (!candidate.subsumedBy || candidate.subsumedBy.length === 0) return false
  return candidate.subsumedBy.some((key) => active.has(key))
}

/** Tells whether the payload of a call shrank by at least the configured compaction drop ratio. */
export function compactedSince(state: EpochPolicyState, bytesIn: number, ratio: number): boolean {
  if (state.lastBytesIn === undefined) return false
  return state.lastBytesIn - bytesIn >= state.lastBytesIn * ratio
}

/** Decides whether held cuts should flush now due to TTL expiry, break-even, or bloat caps. */
export function flushReasonOf(
  state: EpochPolicyState,
  now: number,
  knobs: CacheKnobs,
): FlushReason | null {
  if (state.held.size === 0) return null
  const idleSeconds = state.lastCallAt === undefined ? 0 : (now - state.lastCallAt) / 1000
  if (idleSeconds >= knobs.cacheTtlSeconds) return "idle"
  if (breaksEven(state, knobs)) return "break_even"
  if (heldBytesOf(state) >= knobs.maxDeferredBytes) return "max_deferred_bytes"
  if (state.holdCalls >= knobs.maxHoldCalls) return "max_hold_calls"
  return null
}

/** Tells whether read savings over the expected horizon cover the suffix cache-rewrite cost. */
export function breaksEven(state: EpochPolicyState, knobs: CacheKnobs): boolean {
  const heldBytes = heldBytesOf(state)
  if (heldBytes < knobs.minFlushBytes) return false
  const suffixAfterEarliest = suffixAfterEarliestOf(state)
  const saved = heldBytes * knobs.expectedHorizonCalls * knobs.cacheReadMultiplier
  const cost = suffixAfterEarliest * (knobs.cacheWriteMultiplier - knobs.cacheReadMultiplier)
  return saved >= cost
}

/** Total bytes saved by the cuts currently held for a session. */
export function heldBytesOf(state: EpochPolicyState): number {
  let total = 0
  for (const cut of state.held.values()) total += cut.savedBytes
  return total
}

/** Longest suffix trailing any held cut, matching the earliest cut in the conversation prefix. */
export function suffixAfterEarliestOf(state: EpochPolicyState): number {
  let longest = 0
  for (const cut of state.held.values()) {
    if (cut.suffixBytesAfter > longest) longest = cut.suffixBytesAfter
  }
  return longest
}

/** Mutable pressure and advisory flags held on a session state object. */
export interface PressureFlagState {
  deepCleanApplied: boolean
  deepCleanArmed: boolean
  compactionRecommended: boolean
  compactionAdvised: boolean
  compactionAutoCompact: boolean
  compactionCeilingTokens?: number
  lastPromptTokens?: number
}

/** Fraction of `deepCleanAboveTokens` tokens must drop to before re-arming another forced `deep_clean`. */
export const DEEP_CLEAN_REARM_RATIO = 0.9

/** Updates Stage 2/3 deep-clean and compaction advisory flags on a single boundary (SRQ-SRT-021). */
export function updatePressureAdvisory(
  state: PressureFlagState,
  pressure: PressureThresholds,
  lastTokens: number,
  flushReason: FlushReason | null,
  preFlushHeldBytes: number,
  minFlushBytes: number,
): void {
  if (flushReason === "deep_clean") {
    state.deepCleanApplied = true
    state.deepCleanArmed = false
    const estimatedSavedTokens = Math.round(preFlushHeldBytes / pressure.estimatedBytesPerToken)
    const estimatedPostClean = Math.max(0, lastTokens - estimatedSavedTokens)
    if (estimatedPostClean >= pressure.compactionAdviseAboveTokens) {
      state.compactionRecommended = true
      state.compactionCeilingTokens = pressure.compactionAdviseAboveTokens
      state.compactionAutoCompact = pressure.autoCompact
    } else {
      state.compactionRecommended = false
    }
    return
  }
  if (lastTokens >= pressure.deepCleanAboveTokens && preFlushHeldBytes < minFlushBytes) {
    state.deepCleanApplied = true
    state.deepCleanArmed = false
    if (lastTokens >= pressure.compactionAdviseAboveTokens) {
      state.compactionRecommended = true
      state.compactionCeilingTokens = pressure.compactionAdviseAboveTokens
      state.compactionAutoCompact = pressure.autoCompact
    }
  }
}

/** Projects internal session advisory flags into the JSON shape returned by `GET /sessions/<id>`. */
export function advisoryOf(state: PressureFlagState): CompactionAdvisory {
  return {
    recommended: state.compactionRecommended,
    advised: state.compactionAdvised,
    autoCompact: state.compactionAutoCompact,
    reason: state.compactionRecommended ? "pruning_exhausted_above_ceiling" : null,
    observedPromptTokens: state.lastPromptTokens ?? null,
    ceilingTokens: state.compactionCeilingTokens ?? null,
  }
}

/** Session fields captured before an atomic flush so an upstream HTTP 400 can roll it back. */
export interface EpochFlushRollback {
  readonly committed: ReadonlyMap<string, string | undefined>
  readonly held: ReadonlyMap<string, HeldCut>
  readonly recalls: ReadonlyMap<string, SessionRecallRecord>
  readonly holdCalls: number
  readonly deepCleanApplied: boolean
  readonly deepCleanArmed: boolean
  readonly compactionRecommended: boolean
  readonly compactionAdvised: boolean
  readonly compactionAutoCompact: boolean
  readonly compactionCeilingTokens?: number
  readonly flushedKeys: readonly string[]
}

/** Mutable session fields managed by epoch reset and flush-rollback helpers. */
export interface ResettableSessionState extends PressureFlagState {
  readonly committed: Map<string, string | undefined>
  readonly held: Map<string, HeldCut>
  readonly recalls: Map<string, SessionRecallRecord>
  readonly rejected: Set<string>
  holdCalls: number
  lastBytesIn?: number
  observedBytesIn?: number
  lastCallAt?: number
}

/** Captures pre-flush session state before moving held cuts into `committed`. */
export function captureFlushRollback(
  state: ResettableSessionState,
  flushedKeys: readonly string[],
): EpochFlushRollback {
  return {
    committed: new Map(state.committed),
    held: new Map(state.held),
    recalls: new Map(state.recalls),
    holdCalls: state.holdCalls,
    deepCleanApplied: state.deepCleanApplied,
    deepCleanArmed: state.deepCleanArmed,
    compactionRecommended: state.compactionRecommended,
    compactionAdvised: state.compactionAdvised,
    compactionAutoCompact: state.compactionAutoCompact,
    compactionCeilingTokens: state.compactionCeilingTokens,
    flushedKeys: [...flushedKeys],
  }
}

/** Restores pre-flush session state and quarantines rejected flush keys for the rest of the epoch. */
export function restoreFlushRollback(
  state: ResettableSessionState,
  rollback: EpochFlushRollback,
): void {
  state.committed.clear()
  for (const [key, note] of rollback.committed.entries()) state.committed.set(key, note)
  state.held.clear()
  const rejected = new Set(rollback.flushedKeys)
  for (const [key, cut] of rollback.held.entries()) {
    if (!rejected.has(key)) state.held.set(key, cut)
  }
  state.recalls.clear()
  for (const [key, record] of rollback.recalls.entries()) state.recalls.set(key, record)
  for (const key of rollback.flushedKeys) state.rejected.add(key)
  state.holdCalls = state.held.size > 0 ? rollback.holdCalls : 0
  state.deepCleanApplied = rollback.deepCleanApplied
  state.deepCleanArmed = rollback.deepCleanArmed
  state.compactionRecommended = rollback.compactionRecommended
  state.compactionAdvised = rollback.compactionAdvised
  state.compactionAutoCompact = rollback.compactionAutoCompact
  state.compactionCeilingTokens = rollback.compactionCeilingTokens
}

/** Clears epoch-scoped cuts, recalls, quarantines, and advisory flags on compaction or reset. */
export function resetSessionFields(state: ResettableSessionState): void {
  state.committed.clear()
  state.held.clear()
  state.recalls.clear()
  state.rejected.clear()
  state.holdCalls = 0
  state.deepCleanApplied = false
  state.deepCleanArmed = true
  state.compactionRecommended = false
  state.compactionAdvised = false
  state.compactionCeilingTokens = undefined
}

/** Updates session prompt-token usage and refreshes deep-clean arming and compaction advisory flags. */
export function applyObservedUsage(
  state: ResettableSessionState,
  promptTokens: number,
  pressure: PressureThresholds | undefined,
): void {
  state.lastPromptTokens = promptTokens
  if (!pressure) return
  if (promptTokens <= pressure.deepCleanAboveTokens * DEEP_CLEAN_REARM_RATIO) {
    state.deepCleanArmed = true
  }
  if (promptTokens < pressure.compactionAdviseAboveTokens) {
    state.compactionRecommended = false
    return
  }
  const estimatedSavedFromHeld = Math.round(heldBytesOf(state) / pressure.estimatedBytesPerToken)
  const estimatedPostHeld = Math.max(0, promptTokens - estimatedSavedFromHeld)
  if (state.deepCleanApplied && (state.held.size === 0 || estimatedPostHeld >= pressure.compactionAdviseAboveTokens)) {
    state.compactionRecommended = true
    state.compactionCeilingTokens = pressure.compactionAdviseAboveTokens
    state.compactionAutoCompact = pressure.autoCompact
  }
}

/** Evaluates Stage 3 compaction advisory when a call had zero eligible cuts under active pressure. */
export function applyNoCutPressureCheck(
  state: ResettableSessionState,
  pressure: PressureThresholds | undefined,
): void {
  if (!pressure) return
  const tokens = state.lastPromptTokens
  if (tokens === undefined || tokens < pressure.deepCleanAboveTokens) return
  state.deepCleanApplied = true
  if (tokens >= pressure.compactionAdviseAboveTokens) {
    state.compactionRecommended = true
    state.compactionCeilingTokens = pressure.compactionAdviseAboveTokens
    state.compactionAutoCompact = pressure.autoCompact
  }
}

/** Resets epoch fields and stale sizing/recency metadata so dead pre-compaction epochs never shadow new ones. */
export function clearSessionOnReset(state: ResettableSessionState): void {
  resetSessionFields(state)
  state.lastBytesIn = undefined
  state.observedBytesIn = undefined
  state.lastPromptTokens = undefined
  state.lastCallAt = undefined
}
