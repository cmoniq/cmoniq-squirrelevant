/**
 * The report of the state of the gateway on a machine.
 *
 * Every check names what it looked at, what it found and the exact command that makes it
 * whole again: a report that names a problem without a way out is a report that sends the
 * reader looking for the way out on their own.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { connect } from "node:net"
import { join } from "node:path"
import { loadConfig } from "../config.js"
import { storePath } from "../paths.js"
import { detectRoutes } from "./consumers.js"
import { isOwnLoopback, loopbackOrigin, resolveEnvPlaceholders } from "./upstream-chain.js"
import { TOOL_NAME, readServiceOwner, readToolEntry } from "./tools-registry.js"
import { checkSquirrelevantIdeHooks } from "./ide-hooks.js"
import { checkSquirrelevantSkills } from "./skills.js"
import { readSquirrelevantTelemetryStatus } from "./telemetry.js"
import { readConnectionData, readMapExtension, supervisorCommand, type TelemetryDoctorStatus } from "@cmoniq/cmoniq-config"
import { inspectDoctorConnections, type DoctorConnectionsReport } from "@cmoniq/cmoniq-map"

/** The port of the gateway, when the configuration of the machine names none. */
const FALLBACK_PORT = 8792

/** What the report was asked to look at. */
export interface DoctorOptions {
  /** The file of the configuration of the gateway. */
  readonly configPath: string
}

/** One check of the report. */
export interface DoctorCheck {
  /** The name of the check. */
  readonly name: string
  /** Whether the check found the machine as it should be. */
  readonly ok: boolean
  /** What the check found. */
  readonly detail: string
  /** The exact command that makes the machine whole again. */
  readonly remediation?: string
}

/** The report of the state of the gateway on a machine. */
export interface DoctorResult {
  /** The file of the configuration of the gateway. */
  readonly configPath: string
  /** Whether every check found the machine as it should be. */
  readonly ok: boolean
  /** Current opt-in telemetry and local check-in state (SRQ-SRT-018). */
  readonly telemetry: TelemetryDoctorStatus
  /** The checks of the report. */
  readonly checks: readonly DoctorCheck[]
  /** Map connection check results owned by squirrelevant doctor (SRQ-HRN-147). */
  readonly connections: DoctorConnectionsReport
}

/** Reports the state of the gateway on a machine. */
export async function runDoctor(options: DoctorOptions): Promise<DoctorResult> {
  const config = loadConfig(options.configPath)
  const port = config.ok ? config.config.port : FALLBACK_PORT
  const checks: DoctorCheck[] = [
    checkConfiguration(options.configPath, config),
    await checkGateway(port, options.configPath),
    checkSelfLoop(options.configPath, config, port),
    checkRecallStore(config.ok ? config.config.storePath : storePath()),
    checkIdeRouting(port),
    checkToolsRegistry(),
    checkSquirrelevantIdeHooks(),
    checkSkills(options.configPath),
  ]
  return {
    configPath: options.configPath,
    ok: checks.every((check) => check.ok),
    telemetry: readSquirrelevantTelemetryStatus(),
    checks,
    connections: inspectDoctorConnections(
      TOOL_NAME,
      () => readConnectionData(process.env),
      () => readMapExtension(process.env),
    ),
  }
}

/** The check of the configuration of the gateway. */
function checkConfiguration(
  configPath: string,
  config: ReturnType<typeof loadConfig>,
): DoctorCheck {
  if (config.ok) {
    return {
      name: "configuration",
      ok: true,
      detail: `the configuration ${configPath} is valid: the gateway would serve on 127.0.0.1:${config.config.port}`,
    }
  }
  return {
    name: "configuration",
    ok: false,
    detail: `the configuration ${configPath} is not valid: ${config.reason}`,
    remediation: `squirrelevant init --yes --config ${configPath}`,
  }
}

/** The check of the loopback address of the gateway: does anything answer there. */
async function checkGateway(port: number, configPath: string): Promise<DoctorCheck> {
  const origin = loopbackOrigin(port)
  const answering = await answersOnLoopback(port)
  if (answering) {
    return {
      name: "gateway",
      ok: true,
      detail: `something answers on ${origin}`,
    }
  }
  return {
    name: "gateway",
    ok: false,
    detail: `nothing answers on ${origin}`,
    remediation:
      supervisorCommand(readServiceOwner(), "start")?.join(" ") ?? `squirrelevant serve --config ${configPath}`,
  }
}

/** Tells whether something answers on the loopback address of the gateway. */
function answersOnLoopback(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    // connection: outside — the gateway of squirrelevant itself
    const socket = connect({ host: "127.0.0.1", port })
    const finish = (answering: boolean): void => {
      socket.destroy()
      resolve(answering)
    }
    socket.setTimeout(1000)
    socket.once("connect", () => finish(true))
    socket.once("timeout", () => finish(false))
    socket.once("error", () => finish(false))
  })
}

/** The check of the chain: no upstream of the configuration is the gateway itself. */
function checkSelfLoop(
  configPath: string,
  config: ReturnType<typeof loadConfig>,
  port: number,
): DoctorCheck {
  if (!config.ok) {
    return {
      name: "self loop",
      ok: false,
      detail: "the configuration is not valid, so the chain cannot be read",
      remediation: `squirrelevant init --yes --config ${configPath}`,
    }
  }
  const hops = Object.entries(config.config.nextHops)
  const upstreams = Object.entries(config.config.upstreams)
  const loops = [...hops, ...upstreams].filter(([, hop]) => isOwnLoopback(hop, port))
  if (loops.length === 0) {
    return {
      name: "self loop",
      ok: true,
      detail: `no upstream of the configuration is the loopback address of the gateway on ${port}`,
    }
  }
  const names = loops.map(([name]) => name).join(", ")
  return {
    name: "self loop",
    ok: false,
    detail: `the upstream ${names} is the loopback address of the gateway on ${port}: the gateway would call itself`,
    remediation: "squirrelevant init --yes --force",
  }
}

/** The check of the store of what the control cut: can the gateway write into it. */
function checkRecallStore(path: string): DoctorCheck {
  const probe = join(path, ".doctor-probe")
  try {
    mkdirSync(path, { recursive: true })
    writeFileSync(probe, "probe", "utf8")
    rmSync(probe, { force: true })
  } catch (reason) {
    return {
      name: "recall store",
      ok: false,
      detail: `the store of the recall at ${path} cannot be written: ${messageOf(reason)}`,
      remediation: `mkdir -p ${path}`,
    }
  }
  return {
    name: "recall store",
    ok: true,
    detail: `the store of the recall at ${path} can be written`,
  }
}

/** The check of the routing of the consumers: do they carry the address of the gateway. */
function checkIdeRouting(port: number): DoctorCheck {
  const origin = loopbackOrigin(port)
  const routes = detectRoutes("auto")
  if (routes.length === 0) {
    // A machine without a consumer has no routing to check: the requirement is the routing of
    // every consumer, and a machine that carries none carries nothing that is broken.
    return {
      name: "ide routing",
      ok: true,
      detail: "this machine carries no consumer, so there is no routing to check",
    }
  }
  const routed: string[] = []
  const unrouted: string[] = []
  for (const route of routes) {
    const written = route.baseUrl ?? ""
    const address = resolveEnvPlaceholders(written, process.env)
    if (isOwnLoopback(address, port)) routed.push(route.consumer)
    else unrouted.push(`${route.consumer} (${describeAddress(written, address)})`)
  }
  if (unrouted.length === 0) {
    return {
      name: "ide routing",
      ok: true,
      detail: `every consumer of this machine carries the address of the gateway: ${routed.join(", ")}`,
    }
  }
  return {
    name: "ide routing",
    ok: false,
    detail: `the consumer ${unrouted.join(", ")} does not carry the address of the gateway ${origin}`,
    remediation: "squirrelevant update",
  }
}

/** The address as the file of the consumer names it, with what it stands for when that differs. */
function describeAddress(written: string, address: string): string {
  if (written === "") return "no address"
  return written === address ? written : `${written}, which stands for "${address}"`
}

/** The check of the registry of the tools of the machine. */
function checkToolsRegistry(): DoctorCheck {
  const entry = readToolEntry(TOOL_NAME)
  if (entry !== undefined) {
    return {
      name: "tools registry",
      ok: true,
      detail: `the registry of the tools of the machine holds the entry of the gateway`,
    }
  }
  return {
    name: "tools registry",
    ok: false,
    detail: "the registry of the tools of the machine holds no entry of the gateway",
    remediation: "squirrelevant init --yes",
  }
}

/** The check of installed squirrelevant skills and rizzplays against the bundled rizzdeck. */
function checkSkills(configPath: string): DoctorCheck {
  try {
    const report = checkSquirrelevantSkills({ configPath })
    if (report.upToDate) {
      return {
        name: "skills",
        ok: true,
        detail: "installed squirrelevant skills are up to date",
      }
    }
    const parts: string[] = []
    if (report.missing.length > 0) parts.push(`${report.missing.length} missing`)
    if (report.outdated.length > 0) parts.push(`${report.outdated.length} outdated`)
    if (report.stale.length > 0) parts.push(`${report.stale.length} stale`)
    if (report.leftOver.length > 0) parts.push(`${report.leftOver.length} leftover`)
    if (report.rizzplays.length > 0) parts.push(`${report.rizzplays.length} rizzplay drift`)
    if (report.recordedMissing.length > 0) parts.push(`${report.recordedMissing.length} recorded missing`)
    return {
      name: "skills",
      ok: false,
      detail: `installed squirrelevant skills need refresh (${parts.join(", ")})`,
      remediation: "squirrelevant update",
    }
  } catch (reason) {
    return {
      name: "skills",
      ok: false,
      detail: `squirrelevant skills check failed: ${messageOf(reason)}`,
      remediation: "squirrelevant update",
    }
  }
}

/** The message of a reason. */
function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

/** Tells whether a file is there. */
export function fileExists(path: string): boolean {
  return existsSync(path)
}
