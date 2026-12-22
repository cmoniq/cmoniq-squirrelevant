#!/usr/bin/env node
import { ConfigHolder, DEFAULT_CONFIG_PATH, loadConfig, type SquirrelevantConfig } from "./config.js"
import {
  asksForUsage,
  levelUsage,
  resolveLevel,
  unknownFlagOf,
  unknownWordRefusal,
  valuesOf,
  type LevelNode,
} from "./cli-levels.js"
import { closeLogger } from "./logging/logger.js"
import { printResult, reportNote, reportRefusal } from "./logging/output.js"
import { RecallStore } from "./recall-store.js"
import { runDoctorCommand, runInitCommand, runUninstallCommand, runUpdateCommand } from "./lifecycle/cli-lifecycle.js"
import {
  configRefusal,
  missingRecallIdRefusal,
  noCommandRefusal,
  startRefusal,
  unknownRecallIdRefusal,
} from "./refusals.js"
import { SquirrelevantServer } from "./server.js"
import { VERSION } from "./version.js"

const USAGE = [
  "squirrelevant - the gateway in front of the model providers and in front of quotapus",
  "",
  "Usage:",
  "  squirrelevant serve [--config <path>]   serve the gateway on the loopback interface",
  "  squirrelevant check [--config <path>] [--json]   check the configuration and print what it would do",
  "  squirrelevant recall <id> [--config <path>] [--json]   print what the control cut under that id",
  "  squirrelevant init [--config <path>] [--port <n>] [--upstream-openai <url>] [--upstream-anthropic <url>] [--ide auto|opencode|claude-code|none] [--yes] [--force] [--json]",
  "  squirrelevant update [--config <path>] [--ide auto|opencode|claude-code|none] [--json]",
  "  squirrelevant uninstall [--config <path>] [--purge] [--json]",
  "  squirrelevant doctor [--config <path>] [--json]",
  "  squirrelevant help                      print this text",
  "  squirrelevant version | --version | -V  print the version",
].join("\n")

/** The levels of the command line of the gateway. */
const LEVELS: LevelNode = {
  name: "squirrelevant",
  summary: "the gateway in front of the model providers and in front of quotapus",
  usage: USAGE,
  flags: [],
  children: [
    {
      name: "serve",
      summary: "serve the gateway on the loopback interface",
      usage: "[--config <path>]",
      flags: ["--config"],
      children: [],
    },
    {
      name: "check",
      summary: "check the configuration and print what it would do",
      usage: "[--config <path>] [--json]",
      flags: ["--config", "--json"],
      children: [],
    },
    {
      name: "recall",
      summary: "print what the control cut under an id",
      usage: "<id> [--config <path>] [--json]",
      flags: ["--config", "--json"],
      children: [],
    },
    {
      name: "init",
      summary: "put the gateway in front of the model providers of this machine",
      usage: "[--config <path>] [--port <n>] [--upstream-openai <url>] [--upstream-anthropic <url>] [--ide auto|opencode|claude-code|none] [--yes] [--force] [--json]",
      flags: [
        "--config",
        "--port",
        "--upstream-openai",
        "--upstream-anthropic",
        "--ide",
        "--yes",
        "--force",
        "--json",
      ],
      children: [],
    },
    {
      name: "update",
      summary: "refresh consumer routing and tools registry for an existing gateway install",
      usage: "[--config <path>] [--ide auto|opencode|claude-code|none] [--json]",
      flags: ["--config", "--ide", "--json"],
      children: [],
    },
    {
      name: "uninstall",
      summary: "take the gateway off this machine",
      usage: "[--config <path>] [--purge] [--json]",
      flags: ["--config", "--purge", "--json"],
      children: [],
    },
    {
      name: "doctor",
      summary: "report the state of the gateway on this machine",
      usage: "[--config <path>] [--json]",
      flags: ["--config", "--json"],
      children: [],
    },
    {
      name: "help",
      summary: "print the usage of the tool",
      usage: "help",
      flags: [],
      children: [],
    },
    {
      name: "version",
      summary: "print the version",
      usage: "version",
      flags: [],
      children: [],
    },
  ],
}

/**
 * Runs the command of the command line.
 *
 * The answer is the exit code of the process: 0 when the command did what it was asked,
 * 1 when the configuration is refused, 2 when the command is not known. The archive of the
 * run is complete when the run is over.
 */
async function main(argv: string[]): Promise<number> {
  try {
    return await run(argv)
  } finally {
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
    reportRefusal(noCommandRefusal(), "squirrelevant.command.refused")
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

  const configPath = configPathOf(argv, command)
  if (!configPath.ok) {
    reportRefusal(configPath.reason, "squirrelevant.config.refused")
    return 2
  }
  if (command === "init") return runInitCommand(rest, configPath.path)
  if (command === "update") return runUpdateCommand(rest, configPath.path)
  if (command === "uninstall") return runUninstallCommand(rest, configPath.path)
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
      // The archive of the run is closed with the gateway: the daemon writes its end line
      // when it is asked to stop.
      // A stop by signal is the normal end of the daemon: main returns 0, so the end line says 0.
      closeLogger(0)
      void server.close().then(resolve)
    }
    process.once("SIGINT", stop)
    process.once("SIGTERM", stop)
  })
  printResult(`squirrelevant listens on 127.0.0.1:${port}`)
  // Run an initial non-blocking sweep so expired recall files left from previous runs do not linger.
  setImmediate(() => {
    try {
      new RecallStore(holder.config.storePath, holder.config.retentionSeconds).pruneExpired()
    } catch {
      // Non-fatal: subsequent writes retry on the regular sweep interval.
    }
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
