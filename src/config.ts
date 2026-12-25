import { readFileSync, watch, type FSWatcher } from "node:fs"
import { dirname, join } from "node:path"
import { readCacheConfig, type CacheConfig } from "./cache-config.js"
import { readCompactionConfig, type CompactionConfig } from "./compaction-config.js"
import { isRecord, showValue } from "./config-values.js"
import { reportWarning } from "./logging/output.js"
import { configPath, expandHomePath, storePath } from "./paths.js"
import { configIgnoredWarning } from "./refusals.js"
import { readStandaloneConfig, type StandaloneConfig } from "./standalone-config.js"

/** The configuration file that is read when nothing else names one. */
export const DEFAULT_CONFIG_PATH = configPath()

/** The time a call to the next hop may take, when the configuration does not name one. */
export const DEFAULT_TIMEOUT_SECONDS = 120

/** The window the watcher waits before it reads a configuration that was just written. */
const RELOAD_DEBOUNCE_MS = 200

/** The time what the control cut is kept, when the configuration does not name one: 30 days. */
export const DEFAULT_RETENTION_SECONDS = 30 * 24 * 60 * 60

/** The place of the store of what the control cut, when the configuration does not name one. */
export const DEFAULT_STORE_PATH = storePath()

/** The protocol that OpenAI and quotapus speak. */
export const CHAT_COMPLETIONS_PATH = "/v1/chat/completions"

/** The protocol that Anthropic and Claude Code speak. */
export const MESSAGES_PATH = "/v1/messages"

/** The protocols of the gateway; each of them has a next hop of its own. */
export const PROTOCOL_PATHS = [CHAT_COMPLETIONS_PATH, MESSAGES_PATH] as const

/** The path of one protocol. */
export type ProtocolPath = (typeof PROTOCOL_PATHS)[number]

export interface SquirrelevantConfig {
  /** The port of the loopback interface the gateway listens on; 0 lets the system choose one. */
  port: number
  /** The switch of the developer: off lets every call pass, on lets the context be cut. */
  switch: boolean
  /** The next hop of every protocol. */
  nextHops: Record<ProtocolPath, string>
  /** Optional named upstream prefixes, e.g. `anthropic` -> `https://api.anthropic.com`. */
  upstreams: Record<string, string>
  /** The time a call to the next hop may take. */
  timeoutSeconds: number
  /** The kinds of the sections that stay in place when an area is cut; empty keeps nothing. */
  keepKinds: string[]
  /** The time what the control cut is kept, in seconds (SRQ-SRT-005). */
  retentionSeconds: number
  /** The place of the store of what the control cut (SRQ-SRT-005). */
  storePath: string
  /** The cache knobs of the routes: when a route cuts, and when it flushes (SRQ-SRT-011). */
  cache: CacheConfig
  /** The standalone rules: the cuts that need no mark of the context (SRQ-SRT-012). */
  standalone: StandaloneConfig
  /** Compaction recall preservation settings for `/sessions/<id>` and IDE hooks (SRQ-SRT-019, SRQ-SRT-020). */
  compaction: CompactionConfig
}

/** The outcome of reading a configuration: the configuration, or the reason it is refused. */
export type ConfigResult =
  | { ok: true; config: SquirrelevantConfig }
  | { ok: false; reason: string; cause?: Error }

/**
 * Tells whether a path is one of the protocols of the gateway.
 *
 * The gateway speaks the two protocols and nothing else: a path that is not one of them has
 * no next hop.
 */
export function isProtocolPath(path: string): path is ProtocolPath {
  return (PROTOCOL_PATHS as readonly string[]).includes(path)
}

/**
 * Resolves a request path to its protocol path and next hop.
 *
 * Accepts either a bare protocol path (`/v1/messages`) routed via `nextHops`, or a named
 * upstream prefix (`/<upstream>/v1/messages`) routed via `upstreams[upstream]`.
 */
export function resolveProtocolRoute(
  path: string,
  config: SquirrelevantConfig,
): { protocolPath: ProtocolPath; nextHop: string } | null {
  if (isProtocolPath(path)) {
    return { protocolPath: path, nextHop: config.nextHops[path] }
  }
  const match = /^\/([a-zA-Z0-9_-]+)(\/v1\/.+)$/.exec(path)
  if (!match) return null
  const [, name, rest] = match
  if (!isProtocolPath(rest)) return null
  const upstream = config.upstreams[name]
  if (!upstream) return null
  return { protocolPath: rest, nextHop: upstream }
}

/**
 * Reads the configuration of the gateway from a file.
 *
 * The reason of a refusal names the file, so that the developer knows what was read.
 */
export function loadConfig(path: string): ConfigResult {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (reason) {
    return {
      ok: false,
      reason: `the configuration ${path} cannot be read: ${messageOf(reason)}`,
      cause: asError(reason),
    }
  }
  return parseConfig(text)
}

/**
 * Reads the configuration of the gateway from its text.
 *
 * Every field is checked and every refusal names the field that is wrong: a configuration
 * that is half read would send the calls of the developer to the wrong next hop.
 */
export function parseConfig(text: string): ConfigResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (reason) {
    return {
      ok: false,
      reason: `the configuration is not valid JSON: ${messageOf(reason)}`,
      cause: asError(reason),
    }
  }
  if (!isRecord(raw)) {
    return { ok: false, reason: `the configuration must be an object, and the value was: ${showValue(raw)}` }
  }

  const port = readPort(raw)
  if (!port.ok) return port
  const state = readSwitch(raw)
  if (!state.ok) return state
  const hops = readNextHops(raw)
  if (!hops.ok) return hops
  const upstreams = readUpstreams(raw)
  if (!upstreams.ok) return upstreams
  const timeout = readTimeout(raw)
  if (!timeout.ok) return timeout
  const keep = readKeepKinds(raw)
  if (!keep.ok) return keep
  const retention = readRetentionSeconds(raw)
  if (!retention.ok) return retention
  const store = readStorePath(raw)
  if (!store.ok) return store
  const cache = readCacheConfig(raw["cache"])
  if (!cache.ok) return cache
  const standalone = readStandaloneConfig(raw["standalone"])
  if (!standalone.ok) return standalone
  const compaction = readCompactionConfig(raw["compaction"])
  if (!compaction.ok) return compaction

  return {
    ok: true,
    config: {
      port: port.value,
      switch: state.value,
      nextHops: hops.value,
      upstreams: upstreams.value,
      timeoutSeconds: timeout.value,
      keepKinds: keep.value,
      retentionSeconds: retention.value,
      storePath: store.value,
      cache: cache.value,
      standalone: standalone.value,
      compaction: compaction.value,
    },
  }
}

/**
 * Holds the configuration of the gateway and follows the file it came from.
 *
 * The switch of the developer lives in that file and nowhere else, so the gateway has to
 * read the file again to see the switch turned - without a restart.
 */
export class ConfigHolder {
  private current: SquirrelevantConfig
  private watcher?: FSWatcher
  private timer?: NodeJS.Timeout

  constructor(
    private readonly path: string,
    config: SquirrelevantConfig,
  ) {
    this.current = config
  }

  /** The configuration as it is now. */
  get config(): SquirrelevantConfig {
    return this.current
  }

  /**
   * Watches the configuration file and takes the new configuration when it is valid.
   *
   * A configuration that cannot be read or is not valid is ignored: the gateway keeps the
   * configuration it has, because a broken file is no reason to stop the calls.
   */
  start(onReload: (config: SquirrelevantConfig) => void): void {
    try {
      this.watcher = watch(dirname(this.path), () => this.scheduleReload(onReload))
    } catch {
      this.watcher = undefined
    }
  }

  /** Stops the watcher of the configuration file. */
  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.watcher?.close()
    this.watcher = undefined
  }

  /** Reads the configuration again once the writing of the file has come to an end. */
  private scheduleReload(onReload: (config: SquirrelevantConfig) => void): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      const outcome = loadConfig(this.path)
      if (!outcome.ok) {
        // The gateway keeps the configuration it has: a broken file is no reason to stop
        // the calls, but a person has to look at it.
        reportWarning(
          configIgnoredWarning(this.path, outcome.reason),
          "squirrelevant.config.ignored",
          outcome.cause,
        )
        return
      }
      this.current = outcome.config
      onReload(outcome.config)
    }, RELOAD_DEBOUNCE_MS)
  }
}

/** Reads the port of the gateway. */
function readPort(raw: Record<string, unknown>): { ok: true; value: number } | { ok: false; reason: string } {
  const value = raw["port"]
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 65535) {
    return { ok: false, reason: `the field port must be an integer between 0 and 65535, and the value was: ${showValue(value)}` }
  }
  return { ok: true, value }
}

/** Reads the switch of the developer. */
function readSwitch(raw: Record<string, unknown>): { ok: true; value: boolean } | { ok: false; reason: string } {
  const value = raw["switch"]
  if (typeof value !== "boolean") {
    return { ok: false, reason: `the field switch must be true or false, and the value was: ${showValue(value)}` }
  }
  return { ok: true, value }
}

/** Reads the time a call to the next hop may take. */
function readTimeout(raw: Record<string, unknown>): { ok: true; value: number } | { ok: false; reason: string } {
  const value = raw["timeoutSeconds"]
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return { ok: false, reason: `the field timeoutSeconds must be a number greater than zero, and the value was: ${showValue(value)}` }
  }
  return { ok: true, value }
}

/** Reads the kinds of the sections that stay in place when an area is cut. */
function readKeepKinds(
  raw: Record<string, unknown>,
): { ok: true; value: string[] } | { ok: false; reason: string } {
  const value = raw["keepKinds"]
  if (value === undefined) return { ok: true, value: [] }
  if (!Array.isArray(value) || value.some((kind) => typeof kind !== "string")) {
    return { ok: false, reason: `the field keepKinds must be a list of kinds of sections, and the value was: ${showValue(value)}` }
  }
  return { ok: true, value: [...value] as string[] }
}

/** Reads the time what the control cut is kept. */
function readRetentionSeconds(
  raw: Record<string, unknown>,
): { ok: true; value: number } | { ok: false; reason: string } {
  const value = raw["retentionSeconds"]
  if (value === undefined) return { ok: true, value: DEFAULT_RETENTION_SECONDS }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return { ok: false, reason: `the field retentionSeconds must be a number greater than zero, and the value was: ${showValue(value)}` }
  }
  return { ok: true, value }
}

/** Reads the place of the store of what the control cut, expanding a leading `~`. */
function readStorePath(
  raw: Record<string, unknown>,
): { ok: true; value: string } | { ok: false; reason: string } {
  const value = raw["storePath"]
  if (value === undefined) return { ok: true, value: DEFAULT_STORE_PATH }
  if (typeof value !== "string" || value.length === 0) {
    return { ok: false, reason: `the field storePath must name the place of the store, and the value was: ${showValue(value)}` }
  }
  return { ok: true, value: expandHomePath(value) }
}

/** Reads the next hop of every protocol. */
function readNextHops(
  raw: Record<string, unknown>,
): { ok: true; value: Record<ProtocolPath, string> } | { ok: false; reason: string } {
  const value = raw["nextHops"]
  if (!isRecord(value)) {
    return { ok: false, reason: `the field nextHops must be an object, and the value was: ${showValue(value)}` }
  }
  const hops = {} as Record<ProtocolPath, string>
  for (const path of PROTOCOL_PATHS) {
    const hop = value[path]
    if (typeof hop !== "string" || hop.length === 0) {
      return { ok: false, reason: `the field nextHops.${path} must name the next hop of that protocol, and the value was: ${showValue(hop)}` }
    }
    if (!hop.startsWith("http://") && !hop.startsWith("https://")) {
      return { ok: false, reason: `the field nextHops.${path} must be an http or an https address, and the value was: ${showValue(hop)}` }
    }
    hops[path] = hop.replace(/\/+$/, "")
  }
  return { ok: true, value: hops }
}

/** Reads optional named upstream prefixes for callers sharing a protocol path. */
function readUpstreams(
  raw: Record<string, unknown>,
): { ok: true; value: Record<string, string> } | { ok: false; reason: string } {
  const value = raw["upstreams"]
  if (value === undefined) return { ok: true, value: {} }
  if (!isRecord(value)) {
    return { ok: false, reason: `the field upstreams must be an object, and the value was: ${showValue(value)}` }
  }
  const upstreams: Record<string, string> = {}
  for (const [name, hop] of Object.entries(value)) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
      return { ok: false, reason: `the upstream name ${showValue(name)} must use letters, digits, hyphens or underscores` }
    }
    if (typeof hop !== "string" || (!hop.startsWith("http://") && !hop.startsWith("https://"))) {
      return { ok: false, reason: `the field upstreams.${name} must be an http or an https address, and the value was: ${showValue(hop)}` }
    }
    upstreams[name] = hop.replace(/\/+$/, "")
  }
  return { ok: true, value: upstreams }
}

/** The message of a failure, as a short line. */
function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

/** A failure that is not an error, as an error: the archive reads the cause of a line. */
function asError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason))
}
