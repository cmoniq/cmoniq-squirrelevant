import { after, test } from "node:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  runDoctorCommand,
  runInitCommand,
  runUninstallCommand,
  runUpdateCommand,
} from "../src/lifecycle/cli-lifecycle.js"
import { closeLogger, createSquirrelevantLogger, setLogger } from "../src/logging/logger.js"
import { runCli } from "./helpers.js"

/**
 * The lifecycle of the gateway on a machine — the tests of the rows SRQ-SRT-013, SRQ-SRT-014
 * and SRQ-SRT-015.
 *
 * Every test works on a machine of its own: the root that the environment names holds the
 * settings of the consumers, the configuration of the gateway and the registry of the tools of
 * the machine. The settings of the machine of the developer are never read and never written.
 */

/** A machine of the test: the root of it and the files of the consumers on it. */
interface Machine {
  readonly root: string
  readonly claude: string
  readonly opencode: string
  readonly registry: string
  readonly config: string
  readonly backup: string
  readonly store: string
}

/** The settings of Claude Code of the machine of the test, as they were before the installation. */
const CLAUDE_BEFORE = [
  "{",
  '  "theme": "dark",',
  '  "env": {',
  '    "ANTHROPIC_BASE_URL": "https://proxy.example.com"',
  "  }",
  "}",
  "",
].join("\n")

/** The settings of OpenCode of the machine of the test, as they were before the installation. */
const OPENCODE_BEFORE = [
  "{",
  '  "model": "some/model",',
  '  "provider": {',
  '    "openrouter": {',
  '      "settings": {',
  '        "baseURL": "https://openrouter.ai/api/v1"',
  "      }",
  "    }",
  "  }",
  "}",
  "",
].join("\n")

/** The registry of the tools of the machine of the test, as it was before the installation. */
const REGISTRY_BEFORE = [
  "{",
  '  "version": 1,',
  '  "tools": {',
  '    "other": {',
  '      "package": "@cmoniq/cmoniq-other"',
  "    }",
  "  }",
  "}",
  "",
].join("\n")

/**
 * Builds a machine of the test, with the consumers that carry the address of a provider.
 *
 * A machine without a consumer is a machine of a reader that has no coding agent on it: the
 * settings of the consumers are left away, so that the report of the doctor has nothing to
 * route.
 */
const machineDirs: string[] = []
after(() => {
  for (const dir of machineDirs) rmSync(dir, { recursive: true, force: true })
})

function buildMachine(withConsumers = true): Machine {
  const root = mkdtempSync(join(tmpdir(), "squirrelevant-lifecycle-"))
  machineDirs.push(root)
  const claude = join(root, ".claude", "settings.json")
  const opencode = join(root, ".config", "opencode", "opencode.json")
  const registry = join(root, ".config", "cmoniq", "cmoniq-tools.json")
  const config = join(root, ".config", "squirrelevant", "config.json")
  const backup = join(root, ".config", "squirrelevant", "upstream-backup.json")
  const store = join(root, ".local", "state", "squirrelevant", "recall")
  mkdirSync(join(root, ".claude"), { recursive: true })
  mkdirSync(join(root, ".config", "opencode"), { recursive: true })
  mkdirSync(join(root, ".config", "cmoniq"), { recursive: true })
  if (withConsumers) {
    writeFileSync(claude, CLAUDE_BEFORE, "utf8")
    writeFileSync(opencode, OPENCODE_BEFORE, "utf8")
  }
  writeFileSync(registry, REGISTRY_BEFORE, "utf8")
  return { root, claude, opencode, registry, config, backup, store }
}

/** The environment of a run of the command line on the machine of the test. */
function environmentOf(machine: Machine): Record<string, string> {
  return {
    SQUIRRELEVANT_HOME: machine.root,
    // The registry of the tools belongs to the machine, not to the root of the gateway: it is
    // resolved by cmoniq-config, so the test names the registry of its own machine explicitly.
    CMONIQ_TOOLS_FILE: machine.registry,
    // The machine of the developer may carry an address of its own; the machine of the test
    // carries none, so that the test reads the address of the consumer and nothing else.
    ANTHROPIC_BASE_URL: "",
    OPENAI_BASE_URL: "",
  }
}

/** Reads a JSON file of the machine of the test. */
function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
}

/** The value of a key of a JSON file of the machine of the test. */
function valueAt(document: unknown, path: readonly (string | number)[]): unknown {
  let current = document
  for (const segment of path) {
    if (typeof current !== "object" || current === null) return undefined
    current = (current as Record<string | number, unknown>)[segment]
  }
  return current
}

test("TST-SRT-013, WF-SRT-02: the installation chains the upstream that was there before and changes nothing else", async () => {
  const machine = buildMachine()
  const answer = await runCli(["init", "--yes"], environmentOf(machine))
  if (answer.code !== 0) {
    throw new Error(`squirrelevant init answered with the code ${answer.code}: ${answer.stderr}`)
  }
  const config = readJson(machine.config)
  if (valueAt(config, ["nextHops", "/v1/messages"]) !== "https://proxy.example.com") {
    throw new Error(
      `the installation did not chain the upstream of Claude Code: ${JSON.stringify(config["nextHops"])}`,
    )
  }
  if (valueAt(config, ["upstreams", "openrouter"]) !== "https://openrouter.ai/api") {
    throw new Error(
      `the installation did not chain the upstream of the provider of OpenCode: ${JSON.stringify(config["upstreams"])}`,
    )
  }
  if (config["switch"] !== true) {
    throw new Error(`the installation wrote a configuration without the switch on: ${JSON.stringify(config)}`)
  }
  if (valueAt(config, ["cache", "cachePolicy"]) !== "cache-aware") {
    throw new Error(`the installation wrote a configuration without the cache policy: ${JSON.stringify(config["cache"])}`)
  }
  if (valueAt(config, ["standalone", "duplicateFileReads", "enabled"]) !== true) {
    throw new Error(`the installation wrote a configuration without the rule of the duplicate reads: ${JSON.stringify(config["standalone"])}`)
  }
  if (valueAt(config, ["standalone", "bulkyToolOutputs", "enabled"]) !== true) {
    throw new Error(`the installation wrote a configuration without the rule of the bulky outputs: ${JSON.stringify(config["standalone"])}`)
  }
  const claude = readJson(machine.claude)
  if (valueAt(claude, ["env", "ANTHROPIC_BASE_URL"]) !== "http://127.0.0.1:8792") {
    throw new Error(`the installation did not put the gateway in front of Claude Code: ${JSON.stringify(claude)}`)
  }
  if (claude["theme"] !== "dark") {
    throw new Error(`the installation changed another key of the settings of Claude Code: ${JSON.stringify(claude)}`)
  }
  const opencode = readJson(machine.opencode)
  if (
    valueAt(opencode, ["provider", "openrouter", "settings", "baseURL"]) !==
    "http://127.0.0.1:8792/openrouter/v1"
  ) {
    throw new Error(`the installation did not put the gateway in front of OpenCode: ${JSON.stringify(opencode)}`)
  }
  if (opencode["model"] !== "some/model") {
    throw new Error(`the installation changed another key of the settings of OpenCode: ${JSON.stringify(opencode)}`)
  }
  const backup = readJson(machine.backup)
  if (valueAt(backup, ["routes", 0, "baseUrl"]) !== "https://proxy.example.com") {
    throw new Error(`the backup of the upstream does not hold the address as it was: ${JSON.stringify(backup)}`)
  }
  const registry = readJson(machine.registry)
  if (valueAt(registry, ["tools", "squirrelevant", "package"]) !== "@cmoniq/cmoniq-squirrelevant") {
    throw new Error(`the registry of the tools of the machine holds no entry of the gateway: ${JSON.stringify(registry)}`)
  }
  if (valueAt(registry, ["tools", "other", "package"]) !== "@cmoniq/cmoniq-other") {
    throw new Error(`the installation changed another tool of the registry: ${JSON.stringify(registry)}`)
  }
})

test("TST-SRT-013: a second installation chains the upstream of the first run and never the gateway itself", async () => {
  const machine = buildMachine()
  const first = await runCli(["init", "--yes"], environmentOf(machine))
  if (first.code !== 0) {
    throw new Error(`squirrelevant init answered with the code ${first.code}: ${first.stderr}`)
  }
  const backupBefore = readFileSync(machine.backup, "utf8")
  const second = await runCli(["init", "--yes"], environmentOf(machine))
  if (second.code !== 0) {
    throw new Error(`the second squirrelevant init answered with the code ${second.code}: ${second.stderr}`)
  }
  const config = readJson(machine.config)
  if (valueAt(config, ["nextHops", "/v1/messages"]) !== "https://proxy.example.com") {
    throw new Error(`the second installation lost the upstream of the first run: ${JSON.stringify(config["nextHops"])}`)
  }
  if (valueAt(config, ["upstreams", "openrouter"]) !== "https://openrouter.ai/api") {
    throw new Error(`the second installation chained the gateway onto itself: ${JSON.stringify(config["upstreams"])}`)
  }
  const hops = Object.values(config["nextHops"] as Record<string, string>)
  const upstreams = Object.values(config["upstreams"] as Record<string, string>)
  for (const hop of [...hops, ...upstreams]) {
    if (hop.includes("127.0.0.1:8792")) {
      throw new Error(`the second installation chained the gateway onto itself: ${hop}`)
    }
  }
  if (readFileSync(machine.backup, "utf8") !== backupBefore) {
    throw new Error("the second installation wrote the backup of the upstream again")
  }
})

test("TST-SRT-014, WF-SRT-02: the removal puts the settings of the consumers back as they were", async () => {
  const machine = buildMachine()
  const installed = await runCli(["init", "--yes"], environmentOf(machine))
  if (installed.code !== 0) {
    throw new Error(`squirrelevant init answered with the code ${installed.code}: ${installed.stderr}`)
  }
  const removed = await runCli(["uninstall"], environmentOf(machine))
  if (removed.code !== 0) {
    throw new Error(`squirrelevant uninstall answered with the code ${removed.code}: ${removed.stderr}`)
  }
  if (readFileSync(machine.claude, "utf8") !== CLAUDE_BEFORE) {
    throw new Error(`the removal did not put the settings of Claude Code back: ${readFileSync(machine.claude, "utf8")}`)
  }
  if (readFileSync(machine.opencode, "utf8") !== OPENCODE_BEFORE) {
    throw new Error(`the removal did not put the settings of OpenCode back: ${readFileSync(machine.opencode, "utf8")}`)
  }
  const registry = readJson(machine.registry)
  if ("squirrelevant" in (registry["tools"] as Record<string, unknown>)) {
    throw new Error(`the removal left the entry of the gateway in the registry: ${JSON.stringify(registry)}`)
  }
  if (valueAt(registry, ["tools", "other", "package"]) !== "@cmoniq/cmoniq-other") {
    throw new Error(`the removal changed another tool of the registry: ${JSON.stringify(registry)}`)
  }
  if (!existsSync(machine.config)) {
    throw new Error("the removal took the configuration of the gateway without being asked to")
  }
  if (existsSync(machine.backup)) {
    throw new Error("the removal left the backup of the upstream behind")
  }
})

test("TST-SRT-014: the removal takes the configuration of the gateway with it when it is asked to", async () => {
  const machine = buildMachine()
  const installed = await runCli(["init", "--yes"], environmentOf(machine))
  if (installed.code !== 0) {
    throw new Error(`squirrelevant init answered with the code ${installed.code}: ${installed.stderr}`)
  }
  const removed = await runCli(["uninstall", "--purge"], environmentOf(machine))
  if (removed.code !== 0) {
    throw new Error(`squirrelevant uninstall answered with the code ${removed.code}: ${removed.stderr}`)
  }
  if (existsSync(machine.config)) {
    throw new Error("the removal kept the configuration of the gateway although it was asked to take it")
  }
})

test("TST-SRT-014: the removal deletes a key that was absent before the installation", async () => {
  const machine = buildMachine()
  const claudeWithoutEnv = '{\n  "theme": "dark"\n}\n'
  writeFileSync(machine.claude, claudeWithoutEnv, "utf8")
  const installed = await runCli(["init", "--yes"], environmentOf(machine))
  if (installed.code !== 0) {
    throw new Error(`squirrelevant init answered with the code ${installed.code}: ${installed.stderr}`)
  }
  const removed = await runCli(["uninstall"], environmentOf(machine))
  if (removed.code !== 0) {
    throw new Error(`squirrelevant uninstall answered with the code ${removed.code}: ${removed.stderr}`)
  }
  if (readFileSync(machine.claude, "utf8") !== claudeWithoutEnv) {
    throw new Error(
      `the removal did not delete the key that was absent before the installation: ${readFileSync(machine.claude, "utf8")}`,
    )
  }
})

/** Finds a loopback port that nothing listens on so doctor checks stay hermetic. */
function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address !== null ? address.port : 0
      server.close((error) => {
        if (error) reject(error)
        else resolve(port)
      })
    })
  })
}

test("TST-SRT-015, WF-SRT-02: the report of the doctor is a JSON document that names every check", async () => {
  const machine = buildMachine()
  const port = await freeLoopbackPort()
  const installed = await runCli(["init", "--yes", "--port", String(port)], environmentOf(machine))
  if (installed.code !== 0) {
    throw new Error(`squirrelevant init answered with the code ${installed.code}: ${installed.stderr}`)
  }
  const answer = await runCli(["doctor", "--json"], environmentOf(machine))
  if (answer.code !== 1) {
    throw new Error(`squirrelevant doctor answered with the code ${answer.code}: ${answer.stdout}${answer.stderr}`)
  }
  const document = JSON.parse(answer.stdout) as { command: string; ok: boolean; checks: unknown[] }
  if (document.command !== "doctor") {
    throw new Error(`squirrelevant doctor printed no document of its own: ${answer.stdout}`)
  }
  if (document.ok !== false) {
    throw new Error(`squirrelevant doctor reported a machine that is whole: ${answer.stdout}`)
  }
  const names = (document.checks as { name: string }[]).map((check) => check.name)
  for (const name of ["configuration", "gateway", "self loop", "recall store", "ide routing", "tools registry"]) {
    if (!names.includes(name)) {
      throw new Error(`squirrelevant doctor did not check ${name}: ${answer.stdout}`)
    }
  }
  const withoutJson = await runCli(["doctor"], environmentOf(machine))
  if (withoutJson.stdout.includes("{")) {
    throw new Error(`squirrelevant doctor printed a JSON document without --json: ${withoutJson.stdout}`)
  }
})

test("TST-SRT-015: the report of the doctor passes the routing on a machine without a consumer", async () => {
  const machine = buildMachine(false)
  const installed = await runCli(["init", "--yes"], environmentOf(machine))
  if (installed.code !== 0) {
    throw new Error(`squirrelevant init answered with the code ${installed.code}: ${installed.stderr}`)
  }
  const answer = await runCli(["doctor", "--json"], environmentOf(machine))
  const document = JSON.parse(answer.stdout) as { checks: { name: string; ok: boolean }[] }
  const routing = document.checks.find((check) => check.name === "ide routing")
  if (routing === undefined) {
    throw new Error(`squirrelevant doctor did not check the routing: ${answer.stdout}`)
  }
  if (!routing.ok) {
    throw new Error(
      `squirrelevant doctor failed the routing on a machine that carries no consumer: ${answer.stdout}`,
    )
  }
})

test("TST-SRT-015: the check of the configuration and the recall of a cut are JSON documents too", async () => {
  const machine = buildMachine()
  const installed = await runCli(["init", "--yes"], environmentOf(machine))
  if (installed.code !== 0) {
    throw new Error(`squirrelevant init answered with the code ${installed.code}: ${installed.stderr}`)
  }
  const check = await runCli(["check", "--json"], environmentOf(machine))
  if (check.code !== 0) {
    throw new Error(`squirrelevant check answered with the code ${check.code}: ${check.stderr}`)
  }
  const checkDocument = JSON.parse(check.stdout) as { command: string; port: number }
  if (checkDocument.command !== "check" || checkDocument.port !== 8792) {
    throw new Error(`squirrelevant check printed no document of its own: ${check.stdout}`)
  }
  mkdirSync(machine.store, { recursive: true })
  const id = "area-1"
  writeFileSync(
    join(machine.store, `${encodeURIComponent(id)}.json`),
    JSON.stringify({ ids: [id], kind: "area", text: "what was cut", storedAt: Date.now() }),
    "utf8",
  )
  const recall = await runCli(["recall", id, "--json"], environmentOf(machine))
  if (recall.code !== 0) {
    throw new Error(`squirrelevant recall answered with the code ${recall.code}: ${recall.stderr}`)
  }
  const recallDocument = JSON.parse(recall.stdout) as { command: string; text: string }
  if (recallDocument.command !== "recall" || recallDocument.text !== "what was cut") {
    throw new Error(`squirrelevant recall printed no document of its own: ${recall.stdout}`)
  }
})

test("TST-SRT-015: every command of the lifecycle refuses a flag that it does not know", async () => {
  const machine = buildMachine()
  for (const command of ["init", "update", "uninstall", "doctor"]) {
    const answer = await runCli([command, "--bogus"], environmentOf(machine))
    if (answer.code !== 2) {
      throw new Error(`squirrelevant ${command} answered with the code ${answer.code}: ${answer.stdout}${answer.stderr}`)
    }
    if (!answer.stderr.includes("--bogus")) {
      throw new Error(`squirrelevant ${command} refused an unknown flag without naming it: ${answer.stderr}`)
    }

    const extra = await runCli([command, "unexpected-arg"], environmentOf(machine))
    if (extra.code !== 2) {
      throw new Error(`squirrelevant ${command} unexpected-arg answered with ${extra.code}: ${extra.stdout}${extra.stderr}`)
    }
    if (!extra.stderr.includes("unexpected-arg") || !extra.stderr.includes(`squirrelevant ${command} --help`)) {
      throw new Error(`squirrelevant ${command} unexpected-arg refusal lacked arg or usage: ${extra.stderr}`)
    }

    const afterBool = await runCli([command, "--json", "stray-word"], environmentOf(machine))
    if (afterBool.code !== 2) {
      throw new Error(`squirrelevant ${command} --json stray-word answered with ${afterBool.code}: ${afterBool.stdout}${afterBool.stderr}`)
    }
    if (!afterBool.stderr.includes("stray-word")) {
      throw new Error(`squirrelevant ${command} --json stray-word refusal lacked stray-word: ${afterBool.stderr}`)
    }
  }

  // Direct lifecycle command handlers also refuse unknown flags (with nearest match) and extra args.
  const captureErr = async (fn: () => number | Promise<number>): Promise<{ code: number; stderr: string }> => {
    const messages: string[] = []
    closeLogger()
    setLogger(
      createSquirrelevantLogger({
        console: false,
        file: false,
        sinks: [{ name: "capture", write: (event) => { messages.push(event.message) } }],
      }),
    )
    try {
      const code = await fn()
      return { code, stderr: messages.join("\n") }
    } finally {
      closeLogger()
    }
  }

  const initTypo = await captureErr(() => runInitCommand(["--yess"], machine.config))
  if (initTypo.code !== 2 || !initTypo.stderr.includes("--yess") || !initTypo.stderr.includes("--yes")) {
    throw new Error(`runInitCommand(["--yess"]) should refuse with nearest flag --yes: code=${initTypo.code} stderr=${initTypo.stderr}`)
  }
  const updateWrongFlag = await captureErr(() => runUpdateCommand(["--purge"], machine.config))
  if (updateWrongFlag.code !== 2 || !updateWrongFlag.stderr.includes("--purge")) {
    throw new Error(`runUpdateCommand(["--purge"]) should refuse unknown flag: code=${updateWrongFlag.code} stderr=${updateWrongFlag.stderr}`)
  }
  const uninstallExtra = await captureErr(() => runUninstallCommand(["--purge", "extra"], machine.config))
  if (uninstallExtra.code !== 2 || !uninstallExtra.stderr.includes("extra")) {
    throw new Error(`runUninstallCommand(["--purge", "extra"]) should refuse extra arg: code=${uninstallExtra.code} stderr=${uninstallExtra.stderr}`)
  }
  const doctorWrongFlag = await captureErr(() => runDoctorCommand(["--port", "8792"], machine.config))
  if (doctorWrongFlag.code !== 2 || !doctorWrongFlag.stderr.includes("--port")) {
    throw new Error(`runDoctorCommand(["--port", "8792"]) should refuse unknown flag: code=${doctorWrongFlag.code} stderr=${doctorWrongFlag.stderr}`)
  }
})

test("TST-SRT-013, WF-SRT-02: the installation without --yes changes nothing and names the command that does it", async () => {
  const machine = buildMachine()
  const answer = await runCli(["init"], environmentOf(machine))
  if (answer.code !== 1) {
    throw new Error(`squirrelevant init answered with the code ${answer.code}: ${answer.stdout}${answer.stderr}`)
  }
  if (!answer.stderr.includes("squirrelevant init --yes")) {
    throw new Error(`the refusal does not name the command that installs the gateway: ${answer.stderr}`)
  }
  if (existsSync(machine.config)) {
    throw new Error("the installation wrote the configuration of the gateway although it was not asked to")
  }
  if (readFileSync(machine.claude, "utf8") !== CLAUDE_BEFORE) {
    throw new Error("the installation changed the settings of Claude Code although it was not asked to")
  }
})
