/**
 * Compaction preservation knobs for the gateway and its IDE hook (SRQ-SRT-019, SRQ-SRT-020).
 *
 * Explicit configuration with a named default keeps compaction recall lists bounded so
 * repeated compactions never snowball stale recall pointers.
 */

import { isRecord, readNumber, showValue } from "./config-values.js"

/** Default cap on active non-expired recall pointers surfaced before compaction. */
export const DEFAULT_MAX_PRESERVED_RECALL_IDS = 10

/** Configuration controlling compaction-time recall pointer preservation. */
export interface CompactionConfig {
  /** Maximum active recall pointers surfaced by `GET /sessions/<id>` and `compaction.before`. */
  readonly maxPreservedRecallIds: number
}

/** Default compaction preservation settings when `compaction` is omitted from config. */
export const DEFAULT_COMPACTION_CONFIG: CompactionConfig = {
  maxPreservedRecallIds: DEFAULT_MAX_PRESERVED_RECALL_IDS,
}

/** Result of parsing the optional `compaction` configuration section. */
export type CompactionConfigResult =
  | { readonly ok: true; readonly value: CompactionConfig }
  | { readonly ok: false; readonly reason: string }

/**
 * Reads and validates the optional `compaction` configuration section.
 *
 * Missing sections receive `DEFAULT_COMPACTION_CONFIG`; invalid shapes or negative counts fail loudly.
 */
export function readCompactionConfig(raw: unknown): CompactionConfigResult {
  if (raw === undefined) {
    return { ok: true, value: { ...DEFAULT_COMPACTION_CONFIG } }
  }
  if (!isRecord(raw)) {
    return {
      ok: false,
      reason: `the field compaction must be an object, and the value was: ${showValue(raw)}`,
    }
  }
  const maxIds = readNumber(
    raw,
    "compaction",
    "maxPreservedRecallIds",
    "a non-negative integer",
    (value) => Number.isInteger(value) && value >= 0,
  )
  if (!maxIds.ok) return maxIds
  return {
    ok: true,
    value: {
      maxPreservedRecallIds: maxIds.value ?? DEFAULT_MAX_PRESERVED_RECALL_IDS,
    },
  }
}
