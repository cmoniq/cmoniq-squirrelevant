/**
 * Brings the proxy back when a session of Claude Code starts and nothing answers (SRQ-SRT-022).
 *
 * Claude Code sends its model calls to the proxy, and it waits for the session-start hook before
 * the first call: a proxy that answers when the hook ends is there in time.
 */

import { spawn } from "node:child_process"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { supervisorCommand } from "@cmoniq/cmoniq-config"
import { loadConfig } from "./config.js"
import { readServiceOwner } from "./lifecycle/tools-registry.js"
import { configPath } from "./paths.js"
import { HEALTH_PATH } from "./server.js"

/**
 * The longest time the hook waits for a proxy it started, in milliseconds.
 *
 * It stays below the 2500 ms the hook client of `ide-adapter` waits for its daemon; a longer wait
 * would make the client run the hook a second time.
 */
const PROXY_START_TIMEOUT_MS = 2000

/** The time between two questions to a proxy that is starting, in milliseconds. */
const PROXY_POLL_INTERVAL_MS = 50

/** The longest time one health question may take, in milliseconds. */
const HEALTH_TIMEOUT_MS = 200

/** What the start of a proxy needs from its caller. */
export interface ProxyStartOptions {
  readonly env: NodeJS.ProcessEnv
  readonly fetchImpl: typeof fetch
  readonly spawnImpl: typeof spawn
}

/** A proxy that did not come up: its address, and the command that starts it. */
export interface UnreachableProxy {
  readonly url: string
  readonly startCommand: string
}

/**
 * Asks the service owner to start the proxy when it gives no answer, and waits until it answers.
 *
 * The tools registry names the owner: a unit of systemd is started through systemd, and without
 * such a unit squirrelevant starts the proxy itself. Returns the proxy that did not come up, and
 * nothing in every other case. No proxy is started when `SQUIRRELEVANT_URL` names another address
 * or when the configuration is missing or refused. Two sessions that start together need no lock:
 * the port admits one proxy, and both find it.
 */
export async function startUnreachableProxy(options: ProxyStartOptions): Promise<UnreachableProxy | undefined> {
  const { env } = options
  if (env["SQUIRRELEVANT_URL"]?.trim()) return undefined
  const path = env["SQUIRRELEVANT_CONFIG"]?.trim() || configPath(env)
  const loaded = loadConfig(path)
  if (!loaded.ok || loaded.config.port <= 0) return undefined
  const url = `http://127.0.0.1:${loaded.config.port}`
  if (await proxyAnswers(url, options.fetchImpl)) return undefined

  const supervisor = supervisorCommand(readServiceOwner(env), "start")
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url))
  const [command, ...args] = supervisor ?? [process.execPath, cli, "serve", "--config", path]
  // The proxy outlives the hook and the session; tmpdir() keeps it from holding a project folder.
  // connection: outside — the gateway of squirrelevant itself, or the service manager that owns it
  const child = options.spawnImpl(command as string, args, {
    cwd: tmpdir(),
    detached: true,
    stdio: "ignore",
    env,
  })
  // A start that fails shows as a proxy that never answers.
  child.once("error", () => undefined)
  child.unref()

  const deadline = Date.now() + PROXY_START_TIMEOUT_MS
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, PROXY_POLL_INTERVAL_MS))
    if (await proxyAnswers(url, options.fetchImpl)) return undefined
  }
  return { url, startCommand: supervisor?.join(" ") ?? "squirrelevant serve" }
}

/** Whether the proxy answers its health route. */
async function proxyAnswers(url: string, fetchImpl: typeof fetch): Promise<boolean> {
  try {
    // connection: outside — the gateway of squirrelevant itself
    const response = await fetchImpl(`${url}${HEALTH_PATH}`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    })
    await response.body?.cancel()
    return response.ok
  } catch {
    return false
  }
}
