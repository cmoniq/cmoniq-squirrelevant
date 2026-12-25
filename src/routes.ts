/**
 * Protocol and read-only model-list route resolution for the squirrelevant gateway (SRQ-SRT-008).
 *
 * Resolves bare protocol paths (`/v1/messages`, `/v1/chat/completions`), named upstream prefixes
 * (`/<upstream>/v1/...`), and read-only `GET /v1/models*` routes while rejecting path traversal.
 */

/** The protocol that OpenAI and quotapus speak. */
export const CHAT_COMPLETIONS_PATH = "/v1/chat/completions"

/** The protocol that Anthropic and Claude Code speak. */
export const MESSAGES_PATH = "/v1/messages"

/** Read-only model-listing path prefix forwarded transparently on GET without context control. */
export const MODELS_PATH_PREFIX = "/v1/models"

/** The protocols of the gateway; each of them has a next hop of its own. */
export const PROTOCOL_PATHS = [CHAT_COMPLETIONS_PATH, MESSAGES_PATH] as const

/** The path of one protocol. */
export type ProtocolPath = (typeof PROTOCOL_PATHS)[number]

/** Minimal routing table read by protocol and model-list resolvers. */
export interface RouteTable {
  readonly nextHops: Record<ProtocolPath, string>
  readonly upstreams: Record<string, string>
}

/**
 * Tells whether a path is one of the protocols of the gateway.
 *
 * The gateway speaks the two protocols and nothing else: a path that is not one of them has
 * no next hop.
 */
export function isProtocolPath(path: string): path is ProtocolPath {
  return (PROTOCOL_PATHS as readonly string[]).includes(path)
}

/**
 * Resolves a request path to its protocol path and next hop.
 *
 * Accepts either a bare protocol path (`/v1/messages`) routed via `nextHops`, or a named
 * upstream prefix (`/<upstream>/v1/messages`) routed via `upstreams[upstream]`.
 */
export function resolveProtocolRoute(
  path: string,
  config: RouteTable,
): { protocolPath: ProtocolPath; nextHop: string } | null {
  if (isProtocolPath(path)) {
    return { protocolPath: path, nextHop: config.nextHops[path] }
  }
  const match = /^\/([a-zA-Z0-9_-]+)(\/v1\/.+)$/.exec(path)
  if (!match) return null
  const [, name, rest] = match
  if (!isProtocolPath(rest)) return null
  const upstream = config.upstreams[name]
  if (!upstream) return null
  return { protocolPath: rest, nextHop: upstream }
}

/** Tells whether a GET request path targets a bare or upstream-prefixed `/v1/models*` route. */
export function isModelsRouteCandidate(path: string): boolean {
  if (path === MODELS_PATH_PREFIX || path.startsWith(`${MODELS_PATH_PREFIX}/`)) return true
  return /^\/[a-zA-Z0-9_-]+\/v1\/models(?:\/.*)?$/.test(path)
}

/**
 * Resolves a read-only GET model-list path to its upstream base URL and stripped path.
 *
 * Rejects path traversal segments (`..` or backslashes, raw or percent-encoded) and unknown
 * named upstream prefixes.
 */
export function resolveModelsRoute(
  path: string,
  config: RouteTable,
): { upstreamPath: string; nextHop: string } | null {
  if (isSafeModelsPath(path)) {
    return { upstreamPath: path, nextHop: config.nextHops[CHAT_COMPLETIONS_PATH] }
  }
  const match = /^\/([a-zA-Z0-9_-]+)(\/v1\/models(?:\/.*)?)$/.exec(path)
  if (!match) return null
  const [, name, rest] = match
  if (!isSafeModelsPath(rest)) return null
  const upstream = config.upstreams[name]
  if (!upstream) return null
  return { upstreamPath: rest, nextHop: upstream }
}

/** Rejects malformed encodings, backslashes, or dot-segment traversal under `/v1/models`. */
function isSafeModelsPath(rest: string): boolean {
  if (rest !== MODELS_PATH_PREFIX && !rest.startsWith(`${MODELS_PATH_PREFIX}/`)) return false
  let decoded: string
  try {
    decoded = decodeURIComponent(rest)
  } catch {
    return false
  }
  for (const candidate of [rest, decoded]) {
    if (candidate.includes("\\")) return false
    if (candidate.split("/").some((segment) => segment === "." || segment === "..")) return false
  }
  return true
}
