/**
 * The installation of the gateway on a machine.
 *
 * The installation reads the address that every consumer of the machine uses, chains it as
 * the upstream of the gateway, and puts the gateway in front of the consumer. The address
 * that was there before is written to the backup of the upstream, so that the removal can
 * put it back.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { dirname } from "node:path"
import { DEFAULT_CACHE_KNOBS } from "../cache-config.js"
import { storePath } from "../paths.js"
import { DEFAULT_STANDALONE_CONFIG } from "../standalone-config.js"
import { writeFileAtomic } from "./atomic-write.js"
import { detectRoutes, patchRoute, type ConsumerRoute, type IdeSelection } from "./consumers.js"
import {
  backupPathFor,
  readBackup,
  writeBackup,
  type BackupRoute,
  type UpstreamBackup,
} from "./upstream-backup.js"
import { TOOL_NAME, readToolEntry, upsertToolEntry } from "./tools-registry.js"
import { installSquirrelevantIdeSlots, squirrelevantIdeHookEntry } from "./ide-hooks.js"
import { deliverSquirrelevantSkills, requireSquirrelevantDeckFolder, squirrelevantPushFunction } from "./skills.js"
import {
  ANTHROPIC_UPSTREAM,
  DEFAULT_ANTHROPIC_UPSTREAM,
  DEFAULT_OPENAI_UPSTREAM,
  OPENAI_UPSTREAM,
  loopbackBaseUrl,
  resolveUpstreamOf,
} from "./upstream-chain.js"

/** The port of the gateway, when nothing else names one. */
export const DEFAULT_PORT = 8792

/** The package of the gateway, as the registry of the tools of the machine names it. */
const PACKAGE = "@cmoniq/cmoniq-squirrelevant"

/** What the installation was asked to do. */
export interface InitOptions {
  /** The file of the configuration of the gateway. */
  readonly configPath: string
  /** The port of the gateway, when the developer names one. */
  readonly port?: number
  /** The upstream of the OpenAI protocol, when the developer names one. */
  readonly upstreamOpenai?: string
  /** The upstream of the Anthropic protocol, when the developer names one. */
  readonly upstreamAnthropic?: string
  /** Which consumers the installation touches. */
  readonly ide: IdeSelection
  /** Whether the developer says yes to the change of the machine. */
  readonly yes: boolean
  /** Whether an existing configuration of the gateway is replaced. */
  readonly force: boolean
}

/** A way out of a consumer that the installation changed. */
export interface ChangedRoute {
  /** The consumer that the way out belongs to. */
  readonly consumer: string
  /** The file of the consumer. */
  readonly path: string
  /** The path of the key that carried the address. */
  readonly keyPath: readonly string[]
  /** The address that the key carried before the installation. */
  readonly from: string
  /** The address that the key carries after the installation. */
  readonly to: string
}

/** A way out of a consumer that the installation left alone, and why. */
export interface SkippedRoute {
  /** The consumer that the way out belongs to. */
  readonly consumer: string
  /** The file of the consumer. */
  readonly path: string
  /** The path of the key that carries the address. */
  readonly keyPath: readonly string[]
  /** Why the way out was left alone. */
  readonly reason: string
}

/** What the installation did to the machine. */
export interface InitResult {
  /** The file of the configuration of the gateway. */
  readonly configPath: string
  /** The port of the gateway. */
  readonly port: number
  /** Whether the configuration of the gateway was written. */
  readonly configWritten: boolean
  /** The file of the backup of the upstream. */
  readonly backupPath: string
  /** Whether the backup of the upstream was written. */
  readonly backupWritten: boolean
  /** The upstream of every name of the chain. */
  readonly upstreams: Readonly<Record<string, string>>
  /** The ways out that were changed. */
  readonly changed: readonly ChangedRoute[]
  /** The ways out that were left alone. */
  readonly skipped: readonly SkippedRoute[]
  /** The file of the registry of the tools of the machine. */
  readonly registryPath: string
  /** Skill and rizzplay files written during installation. */
  readonly skillsWritten: readonly string[]
  /** Shared ide-adapter plugin-slot files written during installation. */
  readonly ideSlotsWritten: readonly string[]
  /** Non-fatal IDE plugin registration command failures, if any. */
  readonly ideSlotFailures: readonly string[]
}

/** The outcome of the installation: what it did, or why it did nothing. */
export type InitOutcome = { ok: true; result: InitResult } | { ok: false; reason: string }

/** The chain of the gateway: the upstream of every name and the ways out that changed. */
interface Chain {
  readonly upstreams: Record<string, string>
  readonly changed: ChangedRoute[]
  readonly skipped: SkippedRoute[]
  /** The ways out that carry the address of the gateway after the installation. */
  readonly patched: readonly PatchedRoute[]
}

/** A way out of a consumer that carries the address of the gateway after the installation. */
interface PatchedRoute {
  readonly route: ConsumerRoute
  readonly to: string
}

/**
 * Puts the gateway on a machine.
 *
 * Without `--yes` the command changes nothing: it names what it would change and the command
 * that does it.
 */
export function runInit(options: InitOptions): InitOutcome {
  const backupPath = backupPathFor(options.configPath)
  if (!options.yes) {
    return { ok: false, reason: initWithoutYes(options, backupPath) }
  }
  const backup = readBackup(backupPath)
  const routes = detectRoutes(options.ide)
  const port = resolvePort(options)
  const chain = resolveChain(options, routes, port, backup)
  const configWritten = writeGatewayConfig(options, port, chain.upstreams)
  const backupWritten = writeBackupOfUpstream(backupPath, backup, routes, chain, port)
  patchConsumers(chain.patched)
  const skillsWritten = deliverSquirrelevantSkills({ configPath: options.configPath, ide: options.ide })
  const registryPath = registerGateway(options.configPath)
  const ideSlots = installSquirrelevantIdeSlots({ ide: options.ide })
  return {
    ok: true,
    result: {
      configPath: options.configPath,
      port,
      configWritten,
      backupPath,
      backupWritten,
      upstreams: chain.upstreams,
      changed: chain.changed,
      skipped: chain.skipped,
      registryPath,
      skillsWritten,
      ideSlotsWritten: ideSlots.written,
      ideSlotFailures: ideSlots.failures,
    },
  }
}

/** The reason why the installation changed nothing, and the command that does it. */
function initWithoutYes(options: InitOptions, backupPath: string): string {
  const routes = detectRoutes(options.ide)
  const addresses =
    routes.length === 0
      ? "  (no consumer of this machine carries an address)"
      : routes
          .map((route) => `  ${route.consumer}: ${route.path} ${route.keyPath.join(".")}`)
          .join("\n")
  const parts = ["--yes"]
  if (options.port !== undefined) parts.push(`--port ${options.port}`)
  if (options.ide !== "auto") parts.push(`--ide ${options.ide}`)
  if (options.force) parts.push("--force")
  const flags = parts.join(" ")
  return [
    "REFUSED: the installation of the gateway changes the machine, and it was not asked to.",
    `It would write the configuration ${options.configPath}, the backup of the upstream ${backupPath}`,
    "and the address of the upstream in the settings of the consumers:",
    addresses,
    `Run: squirrelevant init ${flags}`,
  ].join("\n")
}

/**
 * The port of the gateway: the one that is named, else the one of the configuration, else the
 * default.
 */
function resolvePort(options: InitOptions): number {
  if (options.port !== undefined) return options.port
  const existing = readExistingConfig(options.configPath)
  if (existing !== undefined) return existing.port
  const named = process.env["SQUIRRELEVANT_PORT"]
  const parsed = named === undefined ? Number.NaN : Number.parseInt(named, 10)
  return Number.isInteger(parsed) ? parsed : DEFAULT_PORT
}

/** The configuration of the gateway, when the machine holds one that can be read. */
function readExistingConfig(path: string): { port: number } | undefined {
  if (!existsSync(path)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { port?: unknown }
    const port = parsed.port
    return typeof port === "number" ? { port } : undefined
  } catch {
    return undefined
  }
}

/**
 * The chain of the gateway: the upstream of every name of the chain.
 *
 * The address that is the loopback of the gateway is a loop and not an upstream: the guard
 * keeps the upstream of the first run, so that a second run of the installation never chains
 * the gateway onto itself.
 */
function resolveChain(
  options: InitOptions,
  routes: readonly ConsumerRoute[],
  port: number,
  backup: UpstreamBackup | undefined,
): Chain {
  const upstreams: Record<string, string> = {}
  const changed: ChangedRoute[] = []
  const skipped: SkippedRoute[] = []
  const patched: PatchedRoute[] = []
  const backedUp = backup?.upstreams ?? {}
  const env = process.env

  const claude = routes.find((route) => route.consumer === "claude-code")
  const openAi = routes.find((route) => route.upstream === OPENAI_UPSTREAM)
  upstreams[ANTHROPIC_UPSTREAM] = resolveUpstreamOf(
    [options.upstreamAnthropic, env["ANTHROPIC_BASE_URL"], claude?.baseUrl],
    ANTHROPIC_UPSTREAM,
    port,
    backedUp,
    env,
    DEFAULT_ANTHROPIC_UPSTREAM,
  )
  upstreams[OPENAI_UPSTREAM] = resolveUpstreamOf(
    [options.upstreamOpenai, env["OPENAI_BASE_URL"], openAi?.baseUrl],
    OPENAI_UPSTREAM,
    port,
    backedUp,
    env,
    DEFAULT_OPENAI_UPSTREAM,
  )

  for (const route of routes) {
    const upstream = resolveUpstreamOfRoute(route, port, backedUp, env, upstreams)
    if (upstream === "") {
      skipped.push({
        consumer: route.consumer,
        path: route.path,
        keyPath: route.keyPath,
        reason: `no upstream was found for ${route.upstream}`,
      })
      continue
    }
    if (!(route.upstream in upstreams)) upstreams[route.upstream] = upstream
    const to = loopbackBaseUrl(route.consumer, route.upstream, port)
    changed.push({
      consumer: route.consumer,
      path: route.path,
      keyPath: route.keyPath,
      from: route.baseUrl ?? "(the key was absent)",
      to,
    })
    patched.push({ route, to })
  }
  return { upstreams, changed, skipped, patched }
}

/**
 * The upstream of one way out of a consumer.
 *
 * A way out that carries the address of a protocol takes the upstream of that protocol; a way
 * out that carries the address of a provider of its own takes its own address.
 */
function resolveUpstreamOfRoute(
  route: ConsumerRoute,
  port: number,
  backedUp: Readonly<Record<string, string>>,
  env: NodeJS.ProcessEnv,
  upstreams: Readonly<Record<string, string>>,
): string {
  if (route.upstream === ANTHROPIC_UPSTREAM || route.upstream === OPENAI_UPSTREAM) {
    return upstreams[route.upstream] ?? ""
  }
  return resolveUpstreamOf([route.baseUrl], route.upstream, port, backedUp, env, "")
}

/** Writes the configuration of the gateway unless one already exists without `--force`. */
function writeGatewayConfig(
  options: InitOptions,
  port: number,
  upstreams: Readonly<Record<string, string>>,
): boolean {
  if (existsSync(options.configPath) && !options.force) return false
  const config = {
    port,
    switch: true,
    nextHops: {
      "/v1/chat/completions": upstreams[OPENAI_UPSTREAM] || DEFAULT_OPENAI_UPSTREAM,
      "/v1/messages": upstreams[ANTHROPIC_UPSTREAM] || DEFAULT_ANTHROPIC_UPSTREAM,
    },
    upstreams,
    timeoutSeconds: 120,
    keepKinds: [],
    retentionSeconds: 30 * 24 * 60 * 60,
    storePath: storePath(),
    cache: { ...DEFAULT_CACHE_KNOBS, cachePolicy: "cache-aware", routes: {} },
    standalone: {
      duplicateFileReads: { ...DEFAULT_STANDALONE_CONFIG.duplicateFileReads, enabled: true },
      bulkyToolOutputs: { ...DEFAULT_STANDALONE_CONFIG.bulkyToolOutputs, enabled: true },
    },
  }
  mkdirSync(dirname(options.configPath), { recursive: true })
  writeFileAtomic(options.configPath, `${JSON.stringify(config, undefined, 2)}\n`)
  return true
}

/** Writes the backup of the upstream once so removal can restore the pre-install state. */
function writeBackupOfUpstream(
  backupPath: string,
  backup: UpstreamBackup | undefined,
  routes: readonly ConsumerRoute[],
  chain: Chain,
  port: number,
): boolean {
  if (backup !== undefined) return false
  const backupRoutes: BackupRoute[] = routes.map((route) => ({
    consumer: route.consumer,
    path: route.path,
    keyPath: route.keyPath,
    parentPath: route.parentPath,
    parentText: route.parentText,
    baseUrl: route.baseUrl,
  }))
  mkdirSync(dirname(backupPath), { recursive: true })
  writeBackup(backupPath, {
    version: 1,
    createdAt: new Date().toISOString(),
    port,
    routes: backupRoutes,
    upstreams: chain.upstreams,
  })
  return true
}

/** Patches all consumer settings files atomically. */
function patchConsumers(patched: readonly PatchedRoute[]): void {
  const files = new Map<string, PatchedRoute[]>()
  for (const entry of patched) {
    const entries = files.get(entry.route.path)
    if (entries === undefined) files.set(entry.route.path, [entry])
    else entries.push(entry)
  }
  for (const [path, entries] of files) {
    let text = readFileSync(path, "utf8")
    for (const entry of entries) {
      text = patchRoute(text, entry.route, entry.to)
    }
    writeFileAtomic(path, text)
  }
}

/** Registers the gateway, rizzplay push function, and IDE hook in `cmoniq-tools.json`. */
function registerGateway(configPath: string): string {
  const existing = readToolEntry(TOOL_NAME)
  const deckDir = requireSquirrelevantDeckFolder()
  const existingHooks = Array.isArray(existing?.ideHooks) ? existing.ideHooks : []
  const hook = squirrelevantIdeHookEntry()
  const mergedHooks = [
    ...existingHooks.filter((entry) => entry.id !== hook.id && entry.create !== hook.create),
    hook,
  ]
  return upsertToolEntry(TOOL_NAME, {
    ...existing,
    package: PACKAGE,
    enabled: existing?.enabled ?? true,
    serviceOwner: existing?.serviceOwner ?? { kind: "tool" },
    configFiles: [configPath],
    ideHooks: mergedHooks,
    rizzdeck: deckDir,
    pushFunction: squirrelevantPushFunction(deckDir),
  })
}
