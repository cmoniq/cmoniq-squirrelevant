/**
 * CLI usage text and command-level tree for squirrelevant.
 */
import type { LevelNode } from "./cli-levels.js"
import { SQUIRRELEVANT_FEEDBACK_LEVEL, SQUIRRELEVANT_TELEMETRY_LEVEL } from "./lifecycle/telemetry.js"

export const USAGE = [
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
  "  squirrelevant telemetry [status|preview|enable|mute|disable|reset-id] [--json]",
  "  squirrelevant feedback [--rating 1-5] [--category <cat>] [--summary <text>] [--origin human|agent_assisted] [--dry-run|--send] [--json]",
  "  squirrelevant help                      print this text",
  "  squirrelevant version | --version | -V  print the version",
].join("\n")

/** The levels of the command line of the gateway. */
export const LEVELS: LevelNode = {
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
    SQUIRRELEVANT_TELEMETRY_LEVEL,
    SQUIRRELEVANT_FEEDBACK_LEVEL,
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
