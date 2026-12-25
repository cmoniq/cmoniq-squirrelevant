/**
 * Pure cache-epoch policy calculations and shared session snapshot types (SRQ-SRT-011, SRQ-SRT-019).
 *
 * Isolates break-even, idle, bloat-cap, and compaction-drop rules from the stateful session map.
 */

import type { CacheKnobs } from "./cache-config.js"

/** Why the holds of a session were flushed. */
export type FlushReason = "idle" | "break_even" | "max_deferred_bytes" | "max_hold_calls"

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

/** Read-only view of one tracked session exposed by `GET /sessions/<id>` (SRQ-SRT-019). */
export interface SessionEpochSnapshot {
  readonly session: string
  readonly lastPromptTokens: number | null
  readonly heldCuts: number
  readonly heldBytes: number
  readonly recalls: readonly SessionRecallRecord[]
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
