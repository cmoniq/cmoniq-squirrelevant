/**
 * Explicit high-pressure deep-clean and compaction-advisory configuration (SRQ-SRT-021).
 *
 * All thresholds are opt-in per route (with optional per-model overrides) and measured against
 * real upstream prompt tokens from UsageTap rather than guessed model context windows.
 */

import { isRecord, readBoolean, readNumber, showValue, type FieldResult } from "./config-values.js"
import type { StandaloneConfig } from "./standalone-config.js"

/** Default byte threshold for bulky tool outputs during high-pressure deep clean. */
export const DEFAULT_DEEP_BULKY_MIN_BYTES = 512

/** Default minimum turn age for bulky tool outputs during deep clean (never cuts current turn). */
export const DEFAULT_DEEP_BULKY_MIN_AGE_TURNS = 1

/** Default byte threshold for aged bulky assistant messages during deep clean. */
export const DEFAULT_AGED_ASSISTANT_MIN_BYTES = 4096

/** Default minimum turn age for aged bulky assistant messages during deep clean. */
export const DEFAULT_AGED_ASSISTANT_MIN_AGE_TURNS = 6

/** Default maximum preview characters retained inline when an aged assistant message is cut. */
export const DEFAULT_AGED_ASSISTANT_PREVIEW_CHARS = 240

/** Default conservative UTF-8 bytes-per-token divisor for estimating post-deep-clean token headroom. */
export const DEFAULT_ESTIMATED_BYTES_PER_TOKEN = 4

/** Configuration for cutting aged bulky assistant messages during high-pressure deep clean. */
export interface AgedAssistantMessagesConfig {
  readonly enabled: boolean
  readonly minBytes: number
  readonly minAgeTurns: number
  readonly previewChars: number
}

/** Lossless pruning rules applied during a high-pressure deep-clean boundary. */
export interface DeepStandaloneConfig extends StandaloneConfig {
  readonly agedAssistantMessages: AgedAssistantMessagesConfig
}

/** Default lossless deep-clean rules when a route enables `pressure` without custom overrides. */
export const DEFAULT_DEEP_STANDALONE_CONFIG: DeepStandaloneConfig = {
  duplicateFileReads: { enabled: true },
  bulkyToolOutputs: {
    enabled: true,
    minBytes: DEFAULT_DEEP_BULKY_MIN_BYTES,
    minAgeTurns: DEFAULT_DEEP_BULKY_MIN_AGE_TURNS,
  },
  agedAssistantMessages: {
    enabled: true,
    minBytes: DEFAULT_AGED_ASSISTANT_MIN_BYTES,
    minAgeTurns: DEFAULT_AGED_ASSISTANT_MIN_AGE_TURNS,
    previewChars: DEFAULT_AGED_ASSISTANT_PREVIEW_CHARS,
  },
}

/** Effective token thresholds and deep-clean policy resolved for one route and model. */
export interface PressureThresholds {
  /** Observed upstream prompt token count at which Stage 2 deep lossless clean activates. */
  readonly deepCleanAboveTokens: number
  /** Token ceiling above which Stage 3 compaction advisory triggers once pruning is exhausted. */
  readonly compactionAdviseAboveTokens: number
  /** Bytes-per-token divisor used to estimate post-deep-clean prompt tokens on the same boundary. */
  readonly estimatedBytesPerToken: number
  /** When true, IDE hooks request programmatic compaction (OpenCode) before falling back to nudge. */
  readonly autoCompact: boolean
  /** Stricter lossless standalone rules applied during deep clean. */
  readonly deepStandalone: DeepStandaloneConfig
}

/** Route-level pressure policy with optional per-model threshold overrides. */
export interface PressureConfig extends PressureThresholds {
  /** Model-specific overrides keyed by exact model id or model prefix. */
  readonly models: Readonly<Record<string, Partial<PressureThresholds>>>
}

/** Reads an optional `pressure` block under `cache` or `cache.routes.<route>`. */
export function readPressureConfig(
  raw: unknown,
  prefix: string,
): FieldResult<PressureConfig | undefined> {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!isRecord(raw)) {
    return { ok: false, reason: `the field ${prefix} must be an object, and the value was: ${showValue(raw)}` }
  }
  const base = readThresholds(raw, prefix, true)
  if (!base.ok) return base
  const thresholds = base.value as PressureThresholds
  const models = readModelOverrides(raw["models"], prefix, thresholds)
  if (!models.ok) return models
  return { ok: true, value: { ...thresholds, models: models.value } }
}

/** Resolves effective pressure thresholds for a specific model name (exact match, else longest prefix). */
export function resolvePressureThresholds(
  pressure: PressureConfig | undefined,
  model: string | undefined,
): PressureThresholds | undefined {
  if (!pressure) return undefined
  const { models, ...defaults } = pressure
  if (!model || Object.keys(models).length === 0) return defaults
  const exact = models[model]
  if (exact) return mergeThresholds(defaults, exact)
  let bestPrefix = ""
  let bestOverride: Partial<PressureThresholds> | undefined
  for (const [pattern, override] of Object.entries(models)) {
    if (model.startsWith(pattern) && pattern.length > bestPrefix.length) {
      bestPrefix = pattern
      bestOverride = override
    }
  }
  return bestOverride ? mergeThresholds(defaults, bestOverride) : defaults
}

/** Merges base standalone rules with stricter deep-clean standalone rules when deep clean is active. */
export function mergeDeepStandalone(
  base: StandaloneConfig,
  deep: DeepStandaloneConfig,
): StandaloneConfig {
  const dupEnabled = base.duplicateFileReads.enabled || deep.duplicateFileReads.enabled
  const bulkyEnabled = base.bulkyToolOutputs.enabled || deep.bulkyToolOutputs.enabled
  const minBytes =
    base.bulkyToolOutputs.enabled && deep.bulkyToolOutputs.enabled
      ? Math.min(base.bulkyToolOutputs.minBytes, deep.bulkyToolOutputs.minBytes)
      : deep.bulkyToolOutputs.enabled
        ? deep.bulkyToolOutputs.minBytes
        : base.bulkyToolOutputs.minBytes
  const minAgeTurns =
    base.bulkyToolOutputs.enabled && deep.bulkyToolOutputs.enabled
      ? Math.min(base.bulkyToolOutputs.minAgeTurns, deep.bulkyToolOutputs.minAgeTurns)
      : deep.bulkyToolOutputs.enabled
        ? deep.bulkyToolOutputs.minAgeTurns
        : base.bulkyToolOutputs.minAgeTurns
  return {
    duplicateFileReads: { enabled: dupEnabled },
    bulkyToolOutputs: { enabled: bulkyEnabled, minBytes, minAgeTurns },
  }
}

/** Merges one model override onto route default pressure thresholds. */
function mergeThresholds(
  base: PressureThresholds,
  override: Partial<PressureThresholds>,
): PressureThresholds {
  return {
    ...base,
    ...override,
    deepStandalone: override.deepStandalone ?? base.deepStandalone,
  }
}

/** Validates threshold fields (required on route base, optional on per-model overrides). */
function readThresholds(
  raw: Record<string, unknown>,
  prefix: string,
  requireTokens: boolean,
): FieldResult<Partial<PressureThresholds>> {
  const deepAbove = readNumber(raw, prefix, "deepCleanAboveTokens", "a positive integer", (v) => Number.isInteger(v) && v > 0)
  if (!deepAbove.ok) return deepAbove
  if (requireTokens && deepAbove.value === undefined) {
    return { ok: false, reason: `the field ${prefix}.deepCleanAboveTokens is required when ${prefix} is set` }
  }
  const adviseAbove = readNumber(raw, prefix, "compactionAdviseAboveTokens", "a positive integer", (v) => Number.isInteger(v) && v > 0)
  if (!adviseAbove.ok) return adviseAbove
  if (requireTokens && adviseAbove.value === undefined) {
    return { ok: false, reason: `the field ${prefix}.compactionAdviseAboveTokens is required when ${prefix} is set` }
  }
  if (deepAbove.value !== undefined && adviseAbove.value !== undefined && adviseAbove.value < deepAbove.value) {
    return {
      ok: false,
      reason: `the field ${prefix}.compactionAdviseAboveTokens must be >= ${prefix}.deepCleanAboveTokens, and the value was: ${showValue(adviseAbove.value)}`,
    }
  }
  const bpt = readNumber(raw, prefix, "estimatedBytesPerToken", "a number greater than zero", (v) => v > 0)
  if (!bpt.ok) return bpt
  const autoCompact = readBoolean(raw, prefix, "autoCompact")
  if (!autoCompact.ok) return autoCompact
  const deepStandalone = readDeepStandalone(raw["deepStandalone"], `${prefix}.deepStandalone`)
  if (!deepStandalone.ok) return deepStandalone
  return {
    ok: true,
    value: {
      ...(deepAbove.value === undefined ? {} : { deepCleanAboveTokens: deepAbove.value }),
      ...(adviseAbove.value === undefined ? {} : { compactionAdviseAboveTokens: adviseAbove.value }),
      ...(bpt.value === undefined
        ? requireTokens
          ? { estimatedBytesPerToken: DEFAULT_ESTIMATED_BYTES_PER_TOKEN }
          : {}
        : { estimatedBytesPerToken: bpt.value }),
      ...(autoCompact.value === undefined ? (requireTokens ? { autoCompact: false } : {}) : { autoCompact: autoCompact.value }),
      ...(deepStandalone.value === undefined
        ? requireTokens
          ? { deepStandalone: DEFAULT_DEEP_STANDALONE_CONFIG }
          : {}
        : { deepStandalone: deepStandalone.value }),
    },
  }
}

/** Validates per-model threshold overrides against their inherited route defaults. */
function readModelOverrides(
  raw: unknown,
  prefix: string,
  defaults: PressureThresholds,
): FieldResult<Record<string, Partial<PressureThresholds>>> {
  if (raw === undefined) return { ok: true, value: {} }
  if (!isRecord(raw)) {
    return { ok: false, reason: `the field ${prefix}.models must be an object, and the value was: ${showValue(raw)}` }
  }
  const models: Record<string, Partial<PressureThresholds>> = {}
  for (const [model, entry] of Object.entries(raw)) {
    if (!isRecord(entry)) {
      return { ok: false, reason: `the field ${prefix}.models.${model} must be an object, and the value was: ${showValue(entry)}` }
    }
    const parsed = readThresholds(entry, `${prefix}.models.${model}`, false)
    if (!parsed.ok) return parsed
    const merged = mergeThresholds(defaults, parsed.value)
    if (merged.compactionAdviseAboveTokens < merged.deepCleanAboveTokens) {
      return {
        ok: false,
        reason: `the field ${prefix}.models.${model}.compactionAdviseAboveTokens must be >= deepCleanAboveTokens`,
      }
    }
    models[model] = parsed.value
  }
  return { ok: true, value: models }
}

/** Validates optional `deepStandalone` overrides while ensuring `minAgeTurns >= 1`. */
function readDeepStandalone(
  raw: unknown,
  prefix: string,
): FieldResult<DeepStandaloneConfig | undefined> {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!isRecord(raw)) {
    return { ok: false, reason: `the field ${prefix} must be an object, and the value was: ${showValue(raw)}` }
  }
  const dupRaw = raw["duplicateFileReads"]
  let dup = DEFAULT_DEEP_STANDALONE_CONFIG.duplicateFileReads
  if (dupRaw !== undefined) {
    if (!isRecord(dupRaw)) {
      return { ok: false, reason: `the field ${prefix}.duplicateFileReads must be an object, and the value was: ${showValue(dupRaw)}` }
    }
    const enabled = readBoolean(dupRaw, `${prefix}.duplicateFileReads`, "enabled")
    if (!enabled.ok) return enabled
    dup = { enabled: enabled.value ?? true }
  }
  const bulkyRaw = raw["bulkyToolOutputs"]
  let bulky = DEFAULT_DEEP_STANDALONE_CONFIG.bulkyToolOutputs
  if (bulkyRaw !== undefined) {
    if (!isRecord(bulkyRaw)) {
      return { ok: false, reason: `the field ${prefix}.bulkyToolOutputs must be an object, and the value was: ${showValue(bulkyRaw)}` }
    }
    const enabled = readBoolean(bulkyRaw, `${prefix}.bulkyToolOutputs`, "enabled")
    if (!enabled.ok) return enabled
    const minBytes = readNumber(bulkyRaw, `${prefix}.bulkyToolOutputs`, "minBytes", "a non-negative number", (v) => v >= 0)
    if (!minBytes.ok) return minBytes
    const minAgeTurns = readNumber(bulkyRaw, `${prefix}.bulkyToolOutputs`, "minAgeTurns", "an integer >= 1", (v) => Number.isInteger(v) && v >= 1)
    if (!minAgeTurns.ok) return minAgeTurns
    bulky = {
      enabled: enabled.value ?? true,
      minBytes: minBytes.value ?? DEFAULT_DEEP_BULKY_MIN_BYTES,
      minAgeTurns: minAgeTurns.value ?? DEFAULT_DEEP_BULKY_MIN_AGE_TURNS,
    }
  }
  const assistRaw = raw["agedAssistantMessages"]
  let assist = DEFAULT_DEEP_STANDALONE_CONFIG.agedAssistantMessages
  if (assistRaw !== undefined) {
    if (!isRecord(assistRaw)) {
      return { ok: false, reason: `the field ${prefix}.agedAssistantMessages must be an object, and the value was: ${showValue(assistRaw)}` }
    }
    const enabled = readBoolean(assistRaw, `${prefix}.agedAssistantMessages`, "enabled")
    if (!enabled.ok) return enabled
    const minBytes = readNumber(assistRaw, `${prefix}.agedAssistantMessages`, "minBytes", "a non-negative number", (v) => v >= 0)
    if (!minBytes.ok) return minBytes
    const minAgeTurns = readNumber(assistRaw, `${prefix}.agedAssistantMessages`, "minAgeTurns", "an integer >= 1", (v) => Number.isInteger(v) && v >= 1)
    if (!minAgeTurns.ok) return minAgeTurns
    const previewChars = readNumber(assistRaw, `${prefix}.agedAssistantMessages`, "previewChars", "a non-negative integer", (v) => Number.isInteger(v) && v >= 0)
    if (!previewChars.ok) return previewChars
    assist = {
      enabled: enabled.value ?? true,
      minBytes: minBytes.value ?? DEFAULT_AGED_ASSISTANT_MIN_BYTES,
      minAgeTurns: minAgeTurns.value ?? DEFAULT_AGED_ASSISTANT_MIN_AGE_TURNS,
      previewChars: previewChars.value ?? DEFAULT_AGED_ASSISTANT_PREVIEW_CHARS,
    }
  }
  return { ok: true, value: { duplicateFileReads: dup, bulkyToolOutputs: bulky, agedAssistantMessages: assist } }
}
