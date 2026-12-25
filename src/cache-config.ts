/**
 * The cache knobs of a route: when the control cuts, and when the held cuts are flushed.
 *
 * Every knob is read from the configuration and nowhere else: no value of this module is
 * buried in the code of the gateway, and every one of them can be set for one route alone
 * (SRQ-SRT-011). No knob looks at the size of the context window of a model, because the
 * decision of a cut uses the context of the call alone (SRQ-SRT-004).
 */

import { isRecord, readNumber, showValue } from "./config-values.js"
import { readPressureConfig, type PressureConfig } from "./pressure-config.js"

/** When a route cuts the context of a call. */
export type CachePolicy = "immediate" | "cache-aware"

/** The knobs of one route. */
export interface CacheKnobs {
  /** "immediate" applies every eligible cut at once; "cache-aware" holds them while the cache is warm. */
  readonly cachePolicy: CachePolicy
  /** The seconds a provider keeps a cached prefix warm; after that the flush costs nothing. */
  readonly cacheTtlSeconds: number
  /** What the write of a cache costs, as a factor of the price of the tokens (Anthropic: 1.25). */
  readonly cacheWriteMultiplier: number
  /** What the read of a cache costs, as a factor of the price of the tokens (Anthropic: 0.1). */
  readonly cacheReadMultiplier: number
  /** The calls the session is expected to make while its cache is warm. */
  readonly expectedHorizonCalls: number
  /** The bytes a held cut must reach before the break-even may flush it. */
  readonly minFlushBytes: number
  /** The bytes the held cuts of a session may reach before they are flushed. */
  readonly maxDeferredBytes: number
  /** The calls the cuts of a session may be held before they are flushed. */
  readonly maxHoldCalls: number
  /** The share of the payload that has to drop before the held cuts of a session are dropped. */
  readonly compactionDropRatio: number
  /** Optional opt-in high-pressure deep-clean and compaction-advisory thresholds (SRQ-SRT-021). */
  readonly pressure?: PressureConfig
}

/**
 * Default cache knobs mirroring published provider prompt-cache pricing and TTLs.
 *
 * `maxHoldCalls` defaults to 48 so warm cache rewrites amortize instead of flushing prematurely.
 */
export const DEFAULT_CACHE_KNOBS: CacheKnobs = {
  cachePolicy: "immediate",
  cacheTtlSeconds: 300,
  cacheWriteMultiplier: 1.25,
  cacheReadMultiplier: 0.1,
  expectedHorizonCalls: 10,
  minFlushBytes: 4096,
  maxDeferredBytes: 262144,
  maxHoldCalls: 48,
  compactionDropRatio: 0.3,
}

/**
 * The cache knobs of the gateway: the knobs of every route and the ones of the routes.
 *
 * The shape of this is the shape of the `cache` section of the configuration file: the knobs
 * of every route stand at the top of the section, and the knobs of one route stand under its
 * path. One shape serves the file and the gateway, so that what is written is what is read.
 */
export interface CacheConfig extends CacheKnobs {
  /** The knobs that one route uses over the knobs of every route, by the path of the route. */
  readonly routes: Readonly<Record<string, Partial<CacheKnobs>>>
}

/** The outcome of reading the cache knobs: the knobs, or the reason they are refused. */
export type CacheConfigResult =
  | { ok: true; value: CacheConfig }
  | { ok: false; reason: string }

/**
 * Reads the cache knobs of the configuration.
 *
 * A configuration that names no cache knobs gets the defaults, so that a gateway that was
 * set up before this rule keeps cutting every eligible cut at once.
 */
export function readCacheConfig(raw: unknown): CacheConfigResult {
  if (raw === undefined) {
    return { ok: true, value: { ...DEFAULT_CACHE_KNOBS, routes: {} } }
  }
  if (!isRecord(raw)) {
    return { ok: false, reason: `the field cache must be an object, and the value was: ${showValue(raw)}` }
  }
  const defaults = readKnobs(raw, "cache")
  if (!defaults.ok) return defaults
  const merged = { ...DEFAULT_CACHE_KNOBS, ...defaults.value }
  const sound = soundMultipliers(merged, "cache")
  if (!sound.ok) return sound
  const routes = readRoutes(raw["routes"], merged)
  if (!routes.ok) return routes
  return { ok: true, value: { ...merged, routes: routes.value } }
}

/**
 * The knobs of the route of a call.
 *
 * The path of the call wins, and the path of its protocol is the fallback: the callers that
 * reach a provider under a named upstream share the protocol of the route.
 */
export function resolveCacheKnobs(cache: CacheConfig, path: string, protocolPath?: string): CacheKnobs {
  const { routes, ...defaults } = cache
  const override = routes[path] ?? (protocolPath ? routes[protocolPath] : undefined)
  if (!override) return defaults
  return { ...defaults, ...override }
}

/**
 * Reads the knobs that a part of the configuration names.
 *
 * Only the fields that are there are read: the others keep the value that the caller of the
 * reader gives them.
 */
function readKnobs(
  raw: Record<string, unknown>,
  prefix: string,
): { ok: true; value: Partial<CacheKnobs> } | { ok: false; reason: string } {
  const policy = readPolicy(raw, prefix)
  if (!policy.ok) return policy
  const ttl = readNumber(raw, prefix, "cacheTtlSeconds", "a number greater than zero", (v) => v > 0)
  if (!ttl.ok) return ttl
  const write = readNumber(raw, prefix, "cacheWriteMultiplier", "a number greater than zero", (v) => v > 0)
  if (!write.ok) return write
  const read = readNumber(raw, prefix, "cacheReadMultiplier", "a number that is not negative", (v) => v >= 0)
  if (!read.ok) return read
  const horizon = readNumber(raw, prefix, "expectedHorizonCalls", "a number of at least one", (v) => v >= 1)
  if (!horizon.ok) return horizon
  const minFlush = readNumber(raw, prefix, "minFlushBytes", "a number that is not negative", (v) => v >= 0)
  if (!minFlush.ok) return minFlush
  const maxDeferred = readNumber(raw, prefix, "maxDeferredBytes", "a number greater than zero", (v) => v > 0)
  if (!maxDeferred.ok) return maxDeferred
  const maxHold = readNumber(raw, prefix, "maxHoldCalls", "a number of at least one", (v) => v >= 1)
  if (!maxHold.ok) return maxHold
  const drop = readNumber(raw, prefix, "compactionDropRatio", "a number greater than zero and at most one", (v) => v > 0 && v <= 1)
  if (!drop.ok) return drop
  const pressure = readPressureConfig(raw["pressure"], `${prefix}.pressure`)
  if (!pressure.ok) return pressure
  return {
    ok: true,
    value: {
      ...(policy.value ? { cachePolicy: policy.value } : {}),
      ...(ttl.value === undefined ? {} : { cacheTtlSeconds: ttl.value }),
      ...(write.value === undefined ? {} : { cacheWriteMultiplier: write.value }),
      ...(read.value === undefined ? {} : { cacheReadMultiplier: read.value }),
      ...(horizon.value === undefined ? {} : { expectedHorizonCalls: horizon.value }),
      ...(minFlush.value === undefined ? {} : { minFlushBytes: minFlush.value }),
      ...(maxDeferred.value === undefined ? {} : { maxDeferredBytes: maxDeferred.value }),
      ...(maxHold.value === undefined ? {} : { maxHoldCalls: maxHold.value }),
      ...(drop.value === undefined ? {} : { compactionDropRatio: drop.value }),
      ...(pressure.value === undefined ? {} : { pressure: pressure.value }),
    },
  }
}

/** Reads the policy of a route. */
function readPolicy(
  raw: Record<string, unknown>,
  prefix: string,
): { ok: true; value: CachePolicy | undefined } | { ok: false; reason: string } {
  const value = raw["cachePolicy"]
  if (value === undefined) return { ok: true, value: undefined }
  if (value !== "immediate" && value !== "cache-aware") {
    return {
      ok: false,
      reason: `the field ${prefix}.cachePolicy must be "immediate" or "cache-aware", and the value was: ${showValue(value)}`,
    }
  }
  return { ok: true, value }
}

/**
 * Reads the knobs that the routes of the configuration name.
 *
 * The knobs of a route are read over the knobs of every route, so that a route that names
 * a multiplier is checked against the one it inherits.
 */
function readRoutes(
  raw: unknown,
  defaults: CacheKnobs,
): { ok: true; value: Record<string, Partial<CacheKnobs>> } | { ok: false; reason: string } {
  if (raw === undefined) return { ok: true, value: {} }
  if (!isRecord(raw)) {
    return { ok: false, reason: `the field cache.routes must be an object, and the value was: ${showValue(raw)}` }
  }
  const routes: Record<string, Partial<CacheKnobs>> = {}
  for (const [route, knobs] of Object.entries(raw)) {
    if (!isRecord(knobs)) {
      return {
        ok: false,
        reason: `the field cache.routes.${route} must be an object of knobs, and the value was: ${showValue(knobs)}`,
      }
    }
    const override = readKnobs(knobs, `cache.routes.${route}`)
    if (!override.ok) return override
    const sound = soundMultipliers({ ...defaults, ...override.value }, `cache.routes.${route}`)
    if (!sound.ok) return sound
    routes[route] = override.value
  }
  return { ok: true, value: routes }
}

/**
 * Tells whether the multipliers of the knobs can carry a break-even.
 *
 * A cache that is written for no more than it is read makes every flush a loss, so the
 * configuration that names such a pair is refused.
 */
function soundMultipliers(
  knobs: CacheKnobs,
  prefix: string,
): { ok: true } | { ok: false; reason: string } {
  if (knobs.cacheWriteMultiplier > knobs.cacheReadMultiplier) return { ok: true }
  return {
    ok: false,
    reason:
      `the field ${prefix}.cacheWriteMultiplier must be greater than ${prefix}.cacheReadMultiplier, ` +
      `and the value was: ${showValue(knobs.cacheWriteMultiplier)}`,
  }
}
