/**
 * The knobs of the standalone rules: the rules that need no mark of the context.
 *
 * A standalone rule prunes the context of a call with what the protocol of the call says
 * about its own tools: a file read that a later read of the same range made out of date, and
 * a tool output that is bulky and no longer recent (SRQ-SRT-012). Every knob is read from the
 * configuration and nowhere else, and every rule stays off until the configuration turns it
 * on: a rule that prunes the context of a call without being asked to is a rule that changes
 * work the developer did not lose.
 */

import { isRecord, readBoolean, readNumber, showValue, type FieldResult } from "./config-values.js"

/** The rule of the duplicate file reads. */
export interface DuplicateFileReadsConfig {
  /** Whether a file read that a later read made out of date is cut. */
  readonly enabled: boolean
}

/** The rule of the bulky tool outputs. */
export interface BulkyToolOutputsConfig {
  /** Whether a tool output that is bulky and no longer recent is cut. */
  readonly enabled: boolean
  /** The bytes a tool output needs before the rule may cut it. */
  readonly minBytes: number
  /** The turns a tool output needs to be old before the rule may cut it. */
  readonly minAgeTurns: number
}

/** The standalone rules of the gateway and the knobs of each of them. */
export interface StandaloneConfig {
  /** The rule of the duplicate file reads. */
  readonly duplicateFileReads: DuplicateFileReadsConfig
  /** The rule of the bulky tool outputs. */
  readonly bulkyToolOutputs: BulkyToolOutputsConfig
}

/**
 * The standalone rules of a configuration that names none: every rule is off.
 *
 * The bytes and the turns are the ones of a tool output that is worth keeping a while: a
 * kilobyte of output is small enough to be read again, and three turns is soon enough for the
 * output to be what the work is about.
 */
export const DEFAULT_STANDALONE_CONFIG: StandaloneConfig = {
  duplicateFileReads: { enabled: false },
  bulkyToolOutputs: { enabled: false, minBytes: 2048, minAgeTurns: 3 },
}

/** The outcome of reading the standalone rules: the rules, or the reason they are refused. */
export type StandaloneConfigResult =
  | { ok: true; value: StandaloneConfig }
  | { ok: false; reason: string }

/**
 * Reads the standalone rules of the configuration.
 *
 * A configuration that names no rule gets the defaults: no rule cuts anything until the
 * configuration turns it on.
 */
export function readStandaloneConfig(raw: unknown): StandaloneConfigResult {
  if (raw === undefined) return { ok: true, value: DEFAULT_STANDALONE_CONFIG }
  if (!isRecord(raw)) {
    return { ok: false, reason: `the field standalone must be an object, and the value was: ${showValue(raw)}` }
  }
  const duplicate = readDuplicateFileReads(raw["duplicateFileReads"])
  if (!duplicate.ok) return duplicate
  const bulky = readBulkyToolOutputs(raw["bulkyToolOutputs"])
  if (!bulky.ok) return bulky
  return {
    ok: true,
    value: {
      duplicateFileReads: duplicate.value,
      bulkyToolOutputs: bulky.value,
    },
  }
}

/** Reads the rule of the duplicate file reads. */
function readDuplicateFileReads(raw: unknown): FieldResult<DuplicateFileReadsConfig> {
  if (raw === undefined) return { ok: true, value: DEFAULT_STANDALONE_CONFIG.duplicateFileReads }
  if (!isRecord(raw)) {
    return {
      ok: false,
      reason: `the field standalone.duplicateFileReads must be an object, and the value was: ${showValue(raw)}`,
    }
  }
  const enabled = readBoolean(raw, "standalone.duplicateFileReads", "enabled")
  if (!enabled.ok) return enabled
  return { ok: true, value: { enabled: enabled.value ?? false } }
}

/** Reads the rule of the bulky tool outputs. */
function readBulkyToolOutputs(raw: unknown): FieldResult<BulkyToolOutputsConfig> {
  if (raw === undefined) return { ok: true, value: DEFAULT_STANDALONE_CONFIG.bulkyToolOutputs }
  if (!isRecord(raw)) {
    return {
      ok: false,
      reason: `the field standalone.bulkyToolOutputs must be an object, and the value was: ${showValue(raw)}`,
    }
  }
  const enabled = readBoolean(raw, "standalone.bulkyToolOutputs", "enabled")
  if (!enabled.ok) return enabled
  const minBytes = readNumber(
    raw,
    "standalone.bulkyToolOutputs",
    "minBytes",
    "a number that is not negative",
    (value) => value >= 0,
  )
  if (!minBytes.ok) return minBytes
  const minAgeTurns = readNumber(
    raw,
    "standalone.bulkyToolOutputs",
    "minAgeTurns",
    "a number that is not negative",
    (value) => value >= 0,
  )
  if (!minAgeTurns.ok) return minAgeTurns
  return {
    ok: true,
    value: {
      enabled: enabled.value ?? false,
      minBytes: minBytes.value ?? DEFAULT_STANDALONE_CONFIG.bulkyToolOutputs.minBytes,
      minAgeTurns: minAgeTurns.value ?? DEFAULT_STANDALONE_CONFIG.bulkyToolOutputs.minAgeTurns,
    },
  }
}
