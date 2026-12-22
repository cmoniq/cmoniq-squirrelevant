/**
 * The consumers that the gateway stands in front of: Claude Code and OpenCode.
 *
 * A consumer carries the address of its provider in a file of its own. The installation
 * changes that address and nothing else, and the removal puts the address back as it was.
 */
import { existsSync, readFileSync } from "node:fs"
import { claudeSettingsPath, opencodeConfigPath } from "../paths.js"
import {
  findJsonValue,
  readJsonString,
  removeJsonMember,
  replaceJsonValue,
  setJsonValue,
} from "./json-surgery.js"
import { upstreamName } from "./upstream-chain.js"

/** The consumers that the gateway can stand in front of. */
export type ConsumerName = "claude-code" | "opencode"

/** Which consumers an installation touches. */
export type IdeSelection = "auto" | "claude-code" | "opencode" | "none"

/** A way out of a consumer: the address of the provider that the consumer carries. */
export interface ConsumerRoute {
  /** The consumer that the route belongs to. */
  readonly consumer: ConsumerName
  /** The file of the consumer that carries the address. */
  readonly path: string
  /** The path of the key that carries the address. */
  readonly keyPath: readonly string[]
  /** The path of the object that holds the key. */
  readonly parentPath: readonly string[]
  /** The name of the upstream that the key carries. */
  readonly upstream: string
  /** The address that the key carries, as it stands in the file. */
  readonly baseUrl?: string
  /** The text of the object that holds the key, as it stands in the file. */
  readonly parentText?: string
}

/** The key of Claude Code that carries the address of the Anthropic protocol. */
const CLAUDE_CODE_KEY = ["env", "ANTHROPIC_BASE_URL"] as const

/** The name of the upstream of the Anthropic protocol. */
const ANTHROPIC = "anthropic"

/**
 * The ways out of the consumers that the machine has.
 *
 * A consumer whose file is not there is a consumer that is not installed, and it is not
 * touched: the installation changes the settings of a consumer that is there.
 */
export function detectRoutes(selection: IdeSelection): ConsumerRoute[] {
  const routes: ConsumerRoute[] = []
  if (selection === "none") return routes
  if (selection === "auto" || selection === "claude-code") {
    const route = claudeCodeRoute()
    if (route !== undefined) routes.push(route)
  }
  if (selection === "auto" || selection === "opencode") {
    routes.push(...opencodeRoutes())
  }
  return routes
}

/** The way out of Claude Code, when the machine has it. */
function claudeCodeRoute(): ConsumerRoute | undefined {
  const path = claudeSettingsPath()
  if (!existsSync(path)) return undefined
  const text = readFileSync(path, "utf8")
  const parentText = findJsonValue(text, ["env"])?.text
  return {
    consumer: "claude-code",
    path,
    keyPath: CLAUDE_CODE_KEY,
    parentPath: ["env"],
    upstream: ANTHROPIC,
    baseUrl: readJsonString(text, CLAUDE_CODE_KEY),
    parentText,
  }
}

/** Top-level provider map keys supported by OpenCode (V2 uses `providers`, V1 used `provider`). */
const OPENCODE_PROVIDER_KEYS = ["providers", "provider"] as const

/** The ways out of the providers of OpenCode, when the machine has it. */
function opencodeRoutes(): ConsumerRoute[] {
  const path = opencodeConfigPath()
  if (!existsSync(path)) return []
  const text = readFileSync(path, "utf8")
  const routes: ConsumerRoute[] = []
  const names = new Set<string>()
  for (const rootKey of OPENCODE_PROVIDER_KEYS) {
    const providers = readProviders(text, rootKey)
    for (const [id, provider] of Object.entries(providers)) {
      const settings = isRecord(provider["settings"]) ? provider["settings"] : undefined
      if (settings === undefined) continue
      const baseUrl = readJsonString(text, [rootKey, id, "settings", "baseURL"])
      if (baseUrl === undefined) continue
      const name = uniqueName(upstreamName(id), names)
      routes.push({
        consumer: "opencode",
        path,
        keyPath: [rootKey, id, "settings", "baseURL"],
        parentPath: [rootKey, id, "settings"],
        upstream: name,
        baseUrl,
        parentText: findJsonValue(text, [rootKey, id, "settings"])?.text,
      })
    }
  }
  return routes
}

/**
 * The name of an upstream that no other upstream of the chain carries.
 *
 * The path of the gateway carries the name of the upstream, and two providers that share a name
 * would share a path: the second one gets a number behind the name.
 */
function uniqueName(name: string, taken: Set<string>): string {
  let candidate = name
  let number = 1
  while (taken.has(candidate)) {
    number += 1
    candidate = `${name}-${number}`
  }
  taken.add(candidate)
  return candidate
}

/** The providers of OpenCode under one top-level key, as the file of the consumer names them. */
function readProviders(text: string, rootKey: string): Record<string, Record<string, unknown>> {
  const providers = readJsonRecord(text, rootKey)
  const found: Record<string, Record<string, unknown>> = {}
  for (const [id, provider] of Object.entries(providers)) {
    if (isRecord(provider)) found[id] = provider
  }
  return found
}

/** The members of an object of a JSON document, when the document holds such an object. */
function readJsonRecord(text: string, key: string): Record<string, unknown> {
  const value = readJsonValue(text, key)
  return isRecord(value) ? value : {}
}

/** The value of a JSON document at a key of its root, when the document holds one. */
function readJsonValue(text: string, key: string): unknown {
  const place = findJsonValue(text, [key])
  if (place === undefined) return undefined
  return JSON.parse(place.text) as unknown
}

/** Tells whether a value is an object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Puts an address in place of the address that a way out of a consumer carries. */
export function patchRoute(text: string, route: ConsumerRoute, baseUrl: string): string {
  return setJsonValue(text, route.keyPath, baseUrl)
}

/** Puts the way out of a consumer back as it was. */
export function restoreRoute(text: string, route: ConsumerRoute): string {
  if (route.parentText === undefined) {
    return removeJsonMember(text, route.parentPath)
  }
  return replaceJsonValue(text, route.parentPath, route.parentText)
}
