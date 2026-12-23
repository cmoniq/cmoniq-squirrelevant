/**
 * Telemetry and feedback CLI handlers and fail-open lifecycle telemetry wiring for squirrelevant (SRQ-SRT-018).
 */
import {
  clearInstallIdIfLastToolPurged,
  finalizeToolCliTelemetry,
  maybeDispatchToolDailyPulse,
  maybeDispatchToolUninstallPulse,
  readTelemetryDoctorStatus,
  recordToolUsageActivity,
  runFeedbackCliCommand,
  runTelemetryCliCommand,
  type PulseSendResult,
  type TelemetryDoctorStatus,
  type TelemetryFetch,
  type ToolTelemetryIdentity,
} from "@cmoniq/cmoniq-config"
import { collectProblemEventCounts, redactText } from "@cmoniq/cmoniq-logging"
import type { LevelNode } from "../cli-levels.js"
import { printResult, reportRefusal } from "../logging/output.js"
import { configPath } from "../paths.js"
import { VERSION } from "../version.js"
import { TOOL_NAME } from "./tools-registry.js"

const SKIP_CLI_TELEMETRY = new Set(["serve", "telemetry", "feedback", "uninstall", "help", "--help", "-h", "version", "--version", "-V"])

export const SQUIRRELEVANT_TELEMETRY_LEVEL: LevelNode = {
  name: "telemetry",
  summary: "inspect, preview, enable, mute, disable, or rotate optional anonymous telemetry",
  usage: "[status|preview|enable|mute|disable|reset-id] [--json]",
  flags: ["--json"],
  children: [
    { name: "status", summary: "show current telemetry state", usage: "[--json]", flags: ["--json"], children: [] },
    { name: "preview", summary: "preview the exact daily_pulse JSON without sending", usage: "[--json]", flags: ["--json"], children: [] },
    { name: "enable", summary: "opt in to anonymous daily_pulse telemetry", usage: "[--json]", flags: ["--json"], children: [] },
    { name: "mute", summary: "mute local check-in prompts without changing daily_pulse", usage: "[--json]", flags: ["--json"], children: [] },
    { name: "disable", summary: "disable telemetry and clear installId", usage: "[--json]", flags: ["--json"], children: [] },
    { name: "reset-id", summary: "rotate the random anonymous installId", usage: "[--json]", flags: ["--json"], children: [] },
  ],
}

export const SQUIRRELEVANT_FEEDBACK_LEVEL: LevelNode = {
  name: "feedback",
  summary: "preview or send redacted voluntary product feedback",
  usage: "[--rating 1-5] [--category <cat>] [--summary <text>] [--origin human|agent_assisted] [--dry-run|--send] [--json]",
  flags: ["--rating", "--category", "--summary", "--origin", "--dry-run", "--send", "--json"],
  children: [],
}

export const squirrelevantTelemetryIdentity: ToolTelemetryIdentity = {
  tool: TOOL_NAME,
  version: VERSION,
  configFilePath: (env) => configPath(env),
  collectProblemStats: ({ env, now }) => collectProblemEventCounts({ env, now }),
}

export interface SquirrelevantTelemetryCliOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly baseUrl?: string
  readonly now?: Date | string
  readonly fetchImpl?: TelemetryFetch
  readonly generateId?: () => string
}

export function readSquirrelevantTelemetryStatus(env: NodeJS.ProcessEnv = process.env): TelemetryDoctorStatus {
  return readTelemetryDoctorStatus(env)
}

export function runSquirrelevantTelemetryCommand(
  args: readonly string[],
  options: SquirrelevantTelemetryCliOptions = {},
): number {
  const env = options.env ?? process.env
  try {
    const problemSummary = collectProblemEventCounts({ env, now: options.now })
    const result = runTelemetryCliCommand(args, {
      tool: TOOL_NAME,
      version: VERSION,
      env,
      baseUrl: options.baseUrl,
      now: options.now,
      topProblemEvents: problemSummary.topProblemEvents,
      generateId: options.generateId,
    })
    printResult(result.text)
    return 0
  } catch (err) {
    reportRefusal(err instanceof Error ? err.message : String(err), "squirrelevant.telemetry.refused")
    return 2
  }
}

export async function runSquirrelevantFeedbackCommand(
  args: readonly string[],
  options: SquirrelevantTelemetryCliOptions = {},
): Promise<number> {
  const env = options.env ?? process.env
  try {
    const result = await runFeedbackCliCommand(args, {
      tool: TOOL_NAME,
      version: VERSION,
      redact: redactText,
      env,
      baseUrl: options.baseUrl,
      fetchImpl: options.fetchImpl,
    })
    printResult(result.text)
    return 0
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    reportRefusal(message, "squirrelevant.feedback.refused")
    return message.startsWith("ERROR:") ? 1 : 2
  }
}

export async function maybeDispatchSquirrelevantDailyPulse(
  options: SquirrelevantTelemetryCliOptions = {},
): Promise<PulseSendResult> {
  return maybeDispatchToolDailyPulse(squirrelevantTelemetryIdentity, options)
}

export async function maybeDispatchSquirrelevantUninstallPulse(
  options: SquirrelevantTelemetryCliOptions = {},
): Promise<PulseSendResult> {
  return maybeDispatchToolUninstallPulse(squirrelevantTelemetryIdentity, options)
}

export function clearSquirrelevantInstallIdIfLastPurged(env: NodeJS.ProcessEnv = process.env): void {
  clearInstallIdIfLastToolPurged(env)
}

export function recordSquirrelevantUsage(input: {
  readonly env?: NodeJS.ProcessEnv
  readonly now?: Date | string
  readonly runs?: number
  readonly errors?: number
  readonly refusals?: number
}): void {
  recordToolUsageActivity({ tool: TOOL_NAME, version: VERSION, ...input })
}

export function finalizeSquirrelevantCliTelemetry(
  argv: readonly string[],
  exitCode: number,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const cmd = argv[0] ?? ""
  if (cmd === "" || SKIP_CLI_TELEMETRY.has(cmd)) return
  finalizeToolCliTelemetry(squirrelevantTelemetryIdentity, argv, exitCode, env)
}
