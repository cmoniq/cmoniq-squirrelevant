import { test } from "node:test"
import { DEFAULT_CACHE_KNOBS } from "../src/cache-config.js"
import { parseConfig } from "../src/config.js"
import { buildConfig } from "./helpers.js"

/**
 * The cache knobs of the configuration — the tests of the row SRQ-SRT-011.
 *
 * Every knob of the cache is read from the configuration and nowhere else: the file names
 * them, and the gateway uses what the file names.
 */

/** The knobs that a configuration file names for the routes. */
const KNOB_NAMES = [
  "cachePolicy",
  "cacheTtlSeconds",
  "cacheWriteMultiplier",
  "cacheReadMultiplier",
  "expectedHorizonCalls",
  "minFlushBytes",
  "maxDeferredBytes",
  "maxHoldCalls",
  "compactionDropRatio",
] as const

test("TST-SRT-011: the nine cache knobs of a route are read from the configuration", () => {
  const cache = {
    cachePolicy: "cache-aware",
    cacheTtlSeconds: 120,
    cacheWriteMultiplier: 1.5,
    cacheReadMultiplier: 0.2,
    expectedHorizonCalls: 5,
    minFlushBytes: 1024,
    maxDeferredBytes: 2048,
    maxHoldCalls: 3,
    compactionDropRatio: 0.5,
  }
  const raw = { ...buildConfig() } as Record<string, unknown>
  raw["cache"] = cache
  const result = parseConfig(JSON.stringify(raw))
  if (!result.ok) throw new Error(`the configuration was refused: ${result.reason}`)

  const read = result.config.cache
  for (const name of KNOB_NAMES) {
    const wanted = cache[name as keyof typeof cache]
    const got = (read as unknown as Record<string, unknown>)[name]
    if (got !== wanted) throw new Error(`the knob ${name} was read as ${String(got)} and not as ${String(wanted)}`)
  }
})

test("TST-SRT-011: a configuration that names no cache knobs gets the defaults", () => {
  if (DEFAULT_CACHE_KNOBS.maxHoldCalls !== 48) {
    throw new Error(`expected default maxHoldCalls to be 48, got ${DEFAULT_CACHE_KNOBS.maxHoldCalls}`)
  }
  const raw = { ...buildConfig() } as Record<string, unknown>
  delete raw["cache"]
  const result = parseConfig(JSON.stringify(raw))
  if (!result.ok) throw new Error(`the configuration was refused: ${result.reason}`)
  const read = result.config.cache
  for (const name of KNOB_NAMES) {
    const got = (read as unknown as Record<string, unknown>)[name]
    const wanted = (DEFAULT_CACHE_KNOBS as unknown as Record<string, unknown>)[name]
    if (got !== wanted) throw new Error(`the knob ${name} was not the default`)
  }
})

test("TST-SRT-011: a route takes its own knobs over the knobs of every route", () => {
  const raw = { ...buildConfig() } as Record<string, unknown>
  raw["cache"] = {
    cachePolicy: "immediate",
    cacheTtlSeconds: 300,
    routes: { "/v1/messages": { cachePolicy: "cache-aware", cacheTtlSeconds: 60 } },
  }
  const result = parseConfig(JSON.stringify(raw))
  if (!result.ok) throw new Error(`the configuration was refused: ${result.reason}`)
  const read = result.config.cache
  if (read.routes["/v1/messages"]?.cachePolicy !== "cache-aware") {
    throw new Error("the route kept no policy of its own")
  }
  if (read.routes["/v1/messages"]?.cacheTtlSeconds !== 60) {
    throw new Error("the route kept no time to live of its own")
  }
  if (read.cachePolicy !== "immediate") throw new Error("the knobs of every route changed")
})

test("TST-SRT-011: a wrong value of a knob is refused with the name of the field", () => {
  const cases: Array<[string, unknown, string]> = [
    ["cachePolicy", "soon", "cache.cachePolicy"],
    ["cacheTtlSeconds", 0, "cache.cacheTtlSeconds"],
    ["cacheWriteMultiplier", "1.25", "cache.cacheWriteMultiplier"],
    ["cacheReadMultiplier", -1, "cache.cacheReadMultiplier"],
    ["expectedHorizonCalls", 0, "cache.expectedHorizonCalls"],
    ["minFlushBytes", -1, "cache.minFlushBytes"],
    ["maxDeferredBytes", 0, "cache.maxDeferredBytes"],
    ["maxHoldCalls", 0, "cache.maxHoldCalls"],
    ["compactionDropRatio", 2, "cache.compactionDropRatio"],
  ]
  for (const [name, value, field] of cases) {
    const raw = { ...buildConfig() } as Record<string, unknown>
    raw["cache"] = { [name]: value }
    const result = parseConfig(JSON.stringify(raw))
    if (result.ok) throw new Error(`the value ${String(value)} of ${name} was accepted`)
    if (!result.reason.includes(field)) {
      throw new Error(`the refusal does not name the field ${field}: ${result.reason}`)
    }
  }
})

test("TST-SRT-011: a cache that is written for no more than it is read is refused", () => {
  const raw = { ...buildConfig() } as Record<string, unknown>
  raw["cache"] = { cacheWriteMultiplier: 0.1, cacheReadMultiplier: 0.1 }
  const result = parseConfig(JSON.stringify(raw))
  if (result.ok) throw new Error("a cache that is written as cheap as it is read was accepted")
  if (!result.reason.includes("cacheWriteMultiplier")) {
    throw new Error(`the refusal does not name the field: ${result.reason}`)
  }
})
