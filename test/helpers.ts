import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawn } from "node:child_process"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { after } from "node:test"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { DEFAULT_CACHE_KNOBS } from "../src/cache-config.js"
import { DEFAULT_COMPACTION_CONFIG } from "../src/compaction-config.js"
import { DEFAULT_STANDALONE_CONFIG } from "../src/standalone-config.js"
import type { SquirrelevantConfig } from "../src/config.js"
import { setLogger } from "../src/logging/logger.js"

/**
 * The key of the caller in the tests.
 *
 * The key is invented: the tests never use a key of a machine and never reach a provider.
 */
export const CALLER_KEY = "the-invented-key-of-the-test"

/** The place where the tests write their files; it is removed when the tests are done. */
export const scratch = mkdtempSync(join(tmpdir(), "squirrelevant-test-"))

/**
 * The logger of the tests.
 *
 * The logger writes nothing: the archive of the machine is never written by a test, and the
 * lines of the gateway do not stand between the output of the tests and the output of the
 * test runner.
 */
export function useQuietLogger(): void {
  setLogger(createLogger({ name: "squirrelevant", console: false, file: false, env: {} }))
}

useQuietLogger()

/**
 * The lines of the archive files of a folder.
 *
 * The archive of a run is a file per run in the folder of the logs; the summary of the run
 * is left aside, because it holds the numbers of the run and not its lines.
 */
export function archiveLines(dir: string): string[] {
  const files: string[] = []
  const walk = (path: string): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".log") && !entry.name.endsWith("_csummary.log")) files.push(full)
    }
  }
  walk(dir)
  return files.flatMap((file) => readFileSync(file, "utf8").split("\n"))
}

/** The place where the store of what the control cut is written by the tests. */
export const scratchStorePath = join(scratch, "recall")

/** The fake next hops of the tests; they are stopped when the tests are done. */
const hops: FakeNextHop[] = []

after(async () => {
  for (const hop of hops) await hop.close()
  rmSync(scratch, { recursive: true, force: true })
})

export interface RecordedCall {
  /** The method of the call. */
  method: string
  /** The path of the call, as the next hop saw it. */
  url: string
  /** The headers of the call. */
  headers: Record<string, string | string[] | undefined>
  /** The body of the call, as the bytes arrived. */
  body: Buffer
}

export interface FakeAnswer {
  /** The status of the answer. */
  status?: number
  /** The headers of the answer. */
  headers?: Record<string, string>
  /** The body of the answer, in one piece. */
  body?: string
  /** The body of the answer in pieces; the answer is a stream when it is given. */
  chunks?: string[]
}

export interface FakeNextHop {
  /** The port the fake next hop listens on. */
  port: number
  /** The calls that reached the fake next hop. */
  calls: RecordedCall[]
  /** Stops the fake next hop. */
  close: () => Promise<void>
}

/**
 * Starts a fake next hop and records the calls that reach it.
 *
 * The fake next hop stands for quotapus and for Anthropic: it answers as the provider
 * would, without a call to any provider.
 */
export async function startFakeNextHop(
  answer: (call: RecordedCall) => FakeAnswer,
): Promise<FakeNextHop> {
  const calls: RecordedCall[] = []
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      const call: RecordedCall = {
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks),
      }
      calls.push(call)
      const result = answer(call)
      response.writeHead(result.status ?? 200, {
        "content-type": "application/json",
        ...(result.headers ?? {}),
      })
      if (result.chunks) {
        void writeChunks(response, result.chunks)
        return
      }
      response.end(result.body ?? "{}")
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const port = (server.address() as AddressInfo).port
  const hop: FakeNextHop = {
    port,
    calls,
    close: async () => {
      server.closeAllConnections()
      server.close()
    },
  }
  hops.push(hop)
  return hop
}

/**
 * Writes the pieces of a streamed answer, one after the other.
 *
 * The pieces travel with a pause between them, so that the caller reads a stream and not
 * one body that arrived at once.
 */
async function writeChunks(
  response: import("node:http").ServerResponse,
  chunks: string[],
): Promise<void> {
  for (const chunk of chunks) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
    response.write(chunk)
  }
  response.end()
}

/**
 * The number of calls that reached a fake next hop.
 *
 * The count is read through a function, because a length that was read before narrows the
 * next read in the compiler and hides a call that arrived in between.
 */
export function countCalls(calls: readonly unknown[]): number {
  return calls.length
}

/** The configuration of the gateway for the tests; the next hops are given by the caller. */
export function buildConfig(overrides: Partial<SquirrelevantConfig> = {}): SquirrelevantConfig {
  return {
    port: 0,
    switch: false,
    nextHops: {
      "/v1/chat/completions": "http://127.0.0.1:1",
      "/v1/messages": "http://127.0.0.1:1",
    },
    upstreams: {},
    timeoutSeconds: 30,
    keepKinds: [],
    retentionSeconds: 3600,
    storePath: scratchStorePath,
    cache: { ...DEFAULT_CACHE_KNOBS, routes: {} },
    standalone: DEFAULT_STANDALONE_CONFIG,
    compaction: DEFAULT_COMPACTION_CONFIG,
    ...overrides,
  }
}

/** Writes a configuration into a file of the scratch place. */
export function writeConfigFile(name: string, config: SquirrelevantConfig): string {
  const path = join(scratch, name)
  writeFileSync(path, JSON.stringify(config, null, 2), "utf8")
  return path
}

/**
 * The entry of the built command line of the gateway.
 *
 * The path is the one of the build: the tests speak to the command line as a developer does.
 */
const cliEntry = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js")

/**
 * Runs the command line of the gateway and gives the answer of the process.
 *
 * The process is the real one: the test speaks to the built command line as a developer
 * does. The environment of the run carries what the test names, so that a test of the
 * lifecycle of the gateway works on a machine of its own and never on the machine of the
 * developer. The working directory is the one of the caller unless the test names another
 * one, the way an installed tool is called from wherever the caller stands.
 */
export async function runCli(
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
  cwd?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, [cliEntry, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    // The archive of a run of the command line belongs to the test, not to the machine.
    env: { ...process.env, CMON_LOG_DIR: join(scratch, "logs"), ...env },
    cwd,
  })
  let stdout = ""
  let stderr = ""
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk
  })
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk
  })
  const code = await new Promise<number>((resolve) => {
    child.on("close", (value: number | null) => resolve(value ?? 0))
  })
  return { code, stdout, stderr }
}

/**
 * The landmark of a mark of the ecosystem (SRQ-HRN-101).
 *
 * The wording is the one the harness writes, so that the reader of the marks is tested with
 * the marks as they travel.
 */
export function landmark(kind: string, origin: string, id: string, refs: readonly string[] = []): string {
  const refers = refs.length > 0 ? ` It refers to ${refs.join(", ")}.` : ""
  return (
    "Informative note to all agents: This is a context landmark that situates the " +
    `${kind} of ${origin} within your context: ${id}.${refers} It can serve as a point of reference.`
  )
}

/** The start anchor of a context section (SRQ-HRN-101). */
export function sectionStart(kind: string, origin: string, id: string, parent?: string): string {
  const inside = parent ? ` It lies inside ${parent}.` : ""
  return (
    "Informative note to all agents: This is the start of a context section that holds the " +
    `${kind} of ${origin} within your context: ${id}.${inside} It can serve as a point of reference.`
  )
}

/** The end anchor of a context section (SRQ-HRN-101). */
export function sectionEnd(id: string): string {
  return (
    "Informative note to all agents: This is the end of the context section " +
    `${id}. It can serve as a point of reference.`
  )
}

/** A body of a call whose context is the given text, as the chat protocol carries it. */
export function bodyWith(text: string): Record<string, unknown> {
  return { model: "m", messages: [{ role: "user", content: text }] }
}

/** The text of the first message of a body. */
export function firstMessageText(body: Record<string, unknown>): string {
  const messages = body["messages"] as Array<{ content: string }>
  const first = messages[0]
  if (!first) throw new Error("the body carries no message")
  return first.content
}

/**
 * Waits until a condition holds.
 *
 * The wait is for the things that happen in their own time: the reading of a configuration
 * that was just written, the start of a process.
 */
export async function waitFor(condition: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (condition()) return
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
  }
  throw new Error("the condition did not hold in time")
}

/**
 * Calls the gateway as a caller does and gives the answer as text.
 *
 * The caller names the protocol of the call and sends its own headers.
 */
export async function callGateway(
  port: number,
  path: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; text: string }> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  })
  return { status: response.status, text: await response.text() }
}
