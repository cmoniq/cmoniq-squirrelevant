/**
 * The chain of the gateway: consumer -> gateway -> the upstream that was there before.
 *
 * The upstream is the address that the consumer used before the gateway stood in front of it.
 * The gateway must not chain onto itself: an address that is the loopback of the gateway is a
 * loop and not a chain, and a second run of the installation must not make one.
 */

/** The upstream of the Anthropic protocol, when nothing else names one. */
export const DEFAULT_ANTHROPIC_UPSTREAM = "https://api.anthropic.com"

/** The upstream of the OpenAI protocol, when nothing else names one. */
export const DEFAULT_OPENAI_UPSTREAM = "https://api.openai.com"

/** The name of the upstream of the Anthropic protocol. */
export const ANTHROPIC_UPSTREAM = "anthropic"

/** The name of the upstream of the OpenAI protocol. */
export const OPENAI_UPSTREAM = "openai"

/** The address of the gateway itself, on the loopback of the machine. */
export function loopbackOrigin(port: number): string {
  return `http://127.0.0.1:${port}`
}

/**
 * Tells whether an address is the loopback address of the gateway itself.
 *
 * The hosts of the loopback are 127.0.0.1, localhost and ::1, and the port is the port of the
 * gateway: an address on another port is another program and not a loop.
 */
export function isOwnLoopback(url: string, port: number): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  const host = parsed.hostname.toLowerCase()
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1"
  if (!loopback) return false
  const portOfUrl = parsed.port === "" ? (parsed.protocol === "https:" ? "443" : "80") : parsed.port
  return portOfUrl === String(port)
}

/**
 * Puts the address of the environment in place of the placeholders of an address.
 *
 * The settings of OpenCode may name the address of the endpoint as `{env:NAME}`; what the
 * gateway forwards to must be an address that stands on its own.
 */
export function resolveEnvPlaceholders(url: string, env: NodeJS.ProcessEnv): string {
  return url.replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => env[name] ?? "")
}

/**
 * Takes the path of the protocol out of the address of a provider.
 *
 * The gateway carries the call of the caller to the next hop and adds the path of the
 * protocol itself, so an address that ends in the path of the protocol would carry it twice.
 */
export function upstreamUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "")
  return trimmed.endsWith("/v1") ? trimmed.slice(0, -"/v1".length) : trimmed
}

/** Tells whether an address is one that the gateway can forward a call to. */
export function isForwardableUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "http:" || parsed.protocol === "https:"
  } catch {
    return false
  }
}

/**
 * The name of an upstream in the chain, safe for the path of the gateway.
 *
 * The path of the gateway carries the name of the upstream, and the path knows the letters,
 * the digits, the dash and the underscore alone.
 */
export function upstreamName(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, "-")
  return safe.length > 0 ? safe : "upstream"
}

/**
 * The upstream that the first of the addresses names.
 *
 * An address that is the loopback of the gateway is skipped: the upstream of the first run
 * takes its place, and the default takes the place of that.
 */
export function resolveUpstreamOf(
  candidates: readonly (string | undefined)[],
  name: string,
  port: number,
  backedUp: Readonly<Record<string, string>>,
  env: NodeJS.ProcessEnv,
  fallback: string,
): string {
  for (const candidate of candidates) {
    if (candidate === undefined || candidate.trim() === "") continue
    const resolved = resolveEnvPlaceholders(candidate.trim(), env)
    if (!isForwardableUrl(resolved)) continue
    if (isOwnLoopback(resolved, port)) {
      const remembered = backedUp[name]
      if (remembered !== undefined && remembered !== "") return remembered
      continue
    }
    return upstreamUrl(resolved)
  }
  return fallback
}

/** The address that a way out of a consumer carries after the installation. */
export function loopbackBaseUrl(consumer: string, upstream: string, port: number): string {
  const origin = loopbackOrigin(port)
  if (consumer === "claude-code") return origin
  return `${origin}/${upstream}/v1`
}
