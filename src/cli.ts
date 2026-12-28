#!/usr/bin/env node
import { realpathSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { ConfigHolder, DEFAULT_CONFIG_PATH, loadConfig, type SquirrelevantConfig } from "./config.js"
import {
  asksForUsage,
  levelUsage,
  resolveLevel,
  unknownFlagOf,
  unknownWordRefusal,
  valuesOf,
} from "./cli-levels.js"
import { LEVELS, USAGE } from "./cli-usage.js"
import { closeLogger } from "./logging/logger.js"
import { printResult, reportNote, reportRefusal } from "./logging/output.js"
import { RecallStore, sweepRecallStore } from "./recall-store.js"
import { runDoctorCommand, runInitCommand, runUninstallCommand, runUpdateCommand } from "./lifecycle/cli-lifecycle.js"
import {
  finalizeSquirrelevantCliTelemetry,
  runSquirrelevantFeedbackCommand,
  runSquirrelevantTelemetryCommand,
} from "./lifecycle/telemetry.js"
import {
  configRefusal,
  missingRecallIdRefusal,
  noCommandRefusal,
  startRefusal,
  unknownRecallIdRefusal,
} from "./refusals.js"
import { SquirrelevantServer } from "./server.js"
import { VERSION } from "./version.js"

/**
 * Runs the command of the command line.
 *
 * The answer is the exit code of the process: 0 when the command did what it was asked,
 * 1 when the configuration is refused, 2 when the command is not known. The archive of the
 * run is complete when the run is over.
 */
async function main(argv: string[]): Promise<number> {
  let exitCode = 1
  try {
    exitCode = await run(argv)
    return exitCode
  } finally {
    finalizeSquirrelevantCliTelemetry(argv, exitCode)
    closeLogger()
  }
}

/**
 * Runs the command that the words of the command line name.
 *
 * Every refusal of the command line is a line of the archive of the run as well, so that the
 * next session knows why the command stopped.
 */
async function run(argv: string[]): Promise<number> {
  const resolved = resolveLevel(LEVELS, argv)
  if (resolved.unknownCommand !== undefined) {
    reportRefusal(
      unknownWordRefusal("squirrelevant", resolved.path, resolved.level, resolved.unknownCommand, "command"),
      "squirrelevant.command.refused",
    )
    return 2
  }

  const rest = argv.slice(resolved.path.length)
  if (asksForUsage(rest)) {
    printResult(levelUsage("squirrelevant", resolved.path, resolved.level))
    return 0
  }
  if (resolved.path.length === 0 && (rest.includes("--version") || rest.includes("-V"))) {
    if (rest.length > 1) {
      const extra = rest.find((word) => word !== "--version" && word !== "-V") ?? rest[1]
      reportRefusal(
        `REFUSED: "--version" does not accept extra arguments ("${extra}").\nRun: squirrelevant --version`,
        "squirrelevant.flag.refused",
      )
      return 2
    }
    printResult(VERSION)
    return 0
  }
  const unknownFlag = unknownFlagOf(resolved.level, rest)
  if (unknownFlag !== undefined) {
    reportRefusal(
      unknownWordRefusal("squirrelevant", resolved.path, resolved.level, unknownFlag, "flag"),
      "squirrelevant.flag.refused",
    )
    return 2
  }

  const command = resolved.path[0]
  if (command === undefined) {
    reportRefusal(
      noCommandRefusal(LEVELS.children.map((level) => level.name)),
      "squirrelevant.command.refused",
    )
    return 2
  }
  if (command === "help") {
    printResult(USAGE)
    return 0
  }
  if (command === "version") {
    printResult(VERSION)
    return 0
  }
  if (command === "telemetry") return runSquirrelevantTelemetryCommand(argv.slice(1))
  if (command === "feedback") return await runSquirrelevantFeedbackCommand(argv.slice(1))

  const configPath = configPathOf(argv, command)
  if (!configPath.ok) {
    reportRefusal(configPath.reason, "squirrelevant.config.refused")
    return 2
  }
  if (command === "init") return runInitCommand(rest, configPath.path)
  if (command === "update") return runUpdateCommand(rest, configPath.path)
  if (command === "uninstall") return await runUninstallCommand(rest, configPath.path)
  if (command === "doctor") return await runDoctorCommand(rest, configPath.path)
  if (command === "recall") {
    // The words of the recall are read before the configuration: a command line that names
    // the wrong words is wrong on its own, and the configuration is not its affair.
    const values = valuesOf(resolved.level, rest)
    const id = values[0]
    if (id === undefined) {
      reportRefusal(missingRecallIdRefusal(), "squirrelevant.recall.refused")
      return 2
    }
    const extra = values[1]
    if (extra !== undefined) {
      reportRefusal(
        unknownWordRefusal("squirrelevant", resolved.path, resolved.level, extra, "word"),
        "squirrelevant.word.refused",
      )
      return 2
    }
    const recallConfig = configOrRefuse(configPath.path)
    if (!recallConfig) return 1
    return recall(id, recallConfig, rest.includes("--json"))
  }
  const config = configOrRefuse(configPath.path)
  if (!config) return 1
  if (command === "check") {
    if (rest.includes("--json")) {
      printResult(
        JSON.stringify(
          {
            command: "check",
            ok: true,
            configPath: configPath.path,
            port: config.port,
            switch: config.switch,
            nextHops: config.nextHops,
            upstreams: config.upstreams,
            storePath: config.storePath,
          },
          undefined,
          2,
        ),
      )
      return 0
    }
    printResult(
      `the configuration ${configPath.path} is valid: squirrelevant would serve on 127.0.0.1:${config.port}`,
    )
    return 0
  }
  return await serve(configPath.path, config)
}

/**
 * Reads the configuration of the command line.
 *
 * The refusal is printed when the configuration cannot be read: the command line answers
 * with the code 1 then, and it names the reason and the way out.
 */
function configOrRefuse(configPath: string): SquirrelevantConfig | undefined {
  const outcome = loadConfig(configPath)
  if (outcome.ok) return outcome.config
  reportRefusal(
    configRefusal(configPath, outcome.reason),
    "squirrelevant.config.refused",
    outcome.cause,
  )
  return undefined
}

/**
 * Prints what the control cut under an id.
 *
 * The store of the configuration holds what was cut under the ids that the note of the cut
 * names, so the id of the note is the way back to it (SRQ-SRT-005).
 */
function recall(id: string, config: SquirrelevantConfig, json: boolean): number {
  const store = new RecallStore(config.storePath, config.retentionSeconds)
  const found = store.get(id)
  if (!found) {
    reportRefusal(
      unknownRecallIdRefusal(id, config.storePath, store.ids()),
      "squirrelevant.recall.refused",
    )
    return 1
  }
  if (json) {
    printResult(JSON.stringify({ command: "recall", ok: true, id, text: found.text }, undefined, 2))
    return 0
  }
  printResult(found.text)
  return 0
}

/**
 * Serves the gateway until the process is asked to stop.
 *
 * The configuration is followed while the gateway serves: the switch of the developer lives
 * in that file, and the gateway reads it again to see the switch turned.
 */
async function serve(configPath: string, config: SquirrelevantConfig): Promise<number> {
  const holder = new ConfigHolder(configPath, config)
  const server = new SquirrelevantServer({ config: () => holder.config })
  const port = await server.listen(config.port)
  // The stop is wired before the gateway says that it listens: without a handler, a SIGTERM that
  // arrives right after that line kills the process at once, and the run loses its end line.
  // Node runs the handler only after this synchronous setup, so holder.start below is never late.
  const stopped = new Promise<void>((resolve) => {
    const stop = () => {
      holder.stop()
      // Close the gateway before the run archive so aborted in-flight calls finish flushing
      // and the daemon writes its end line with exit_code=0 right before exiting.
      void server.close().finally(() => {
        closeLogger(0)
        resolve()
      })
    }
    process.once("SIGINT", stop)
    process.once("SIGTERM", stop)
  })
  printResult(`squirrelevant listens on 127.0.0.1:${port}`)
  // The store of the recall is swept before the first call arrives: the files of the cuts
  // that are older than the time the configuration sets do not wait for the next write.
  setImmediate(() => {
    const config = holder.config
    sweepRecallStore(config.storePath, config.retentionSeconds)
  })
  reportNote("the gateway serves on the loopback interface", "squirrelevant.serve.started", {
    port,
    switch: config.switch,
    timeout_seconds: config.timeoutSeconds,
    keep_kinds: config.keepKinds.join(",") || "none",
  })
  holder.start((reloaded) => {
    reportNote("the gateway reads a new configuration", "squirrelevant.config.reloaded", {
      switch: reloaded.switch,
      timeout_seconds: reloaded.timeoutSeconds,
      keep_kinds: reloaded.keepKinds.join(",") || "none",
    })
  })

  await stopped
  return 0
}

/**
 * The configuration file of the gateway.
 *
 * The file is named by the command line, by the environment, or it is the file of the
 * machine. The switch of the developer is in that file and nowhere else. A `--config` without
 * a value is a command line that is wrong, and it is refused.
 */
function configPathOf(argv: string[], command: string): ConfigPathOutcome {
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === "--config") {
      const path = argv[index + 1]
      if (path === undefined || path.startsWith("-")) {
        return { ok: false, reason: missingConfigValueRefusal(command) }
      }
      return { ok: true, path }
    }
    if (argument?.startsWith("--config=")) {
      const path = argument.slice("--config=".length)
      if (path === "") return { ok: false, reason: missingConfigValueRefusal(command) }
      return { ok: true, path }
    }
  }
  return { ok: true, path: process.env["SQUIRRELEVANT_CONFIG"] ?? DEFAULT_CONFIG_PATH }
}

/** The outcome of reading the file of the configuration of the gateway. */
type ConfigPathOutcome = { ok: true; path: string } | { ok: false; reason: string }

/** The refusal of a `--config` that carries no value. */
function missingConfigValueRefusal(command: string): string {
  return [
    "REFUSED: the flag --config carries no value.",
    `Run: squirrelevant ${command} --config <path>`,
  ].join("\n")
}

export async function runCli(argv: string[]): Promise<number> {
  return await main(argv)
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href
  } catch {
    return false
  }
}

if (isDirectEntrypoint()) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((reason: unknown) => {
      const message = reason instanceof Error ? reason.message : String(reason)
      reportRefusal(
        startRefusal(message),
        "squirrelevant.start.failed",
        reason instanceof Error ? reason : undefined,
      )
      process.exitCode = 1
    })
}
