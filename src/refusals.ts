/**
 * The refusals of the gateway.
 *
 * Every refusal carries the same parts in the same order: the verdict on the first line, the
 * cause with the values that caused it, the nearest match when the gateway knows one, and
 * the way out as a command that works as it is printed.
 */
import { findNearestMatches } from "./nearest-match.js"

/**
 * A value of the caller, as a message shows it.
 *
 * A value that carries a line break would split the refusal into two texts, and the second
 * one would lose the verdict.
 */
function asOneLine(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").trim()
}

/** The refusal of a configuration that cannot be used. */
export function configRefusal(path: string, reason: string): string {
  return [
    "REFUSED: the configuration of the gateway was not used.",
    `The cause: ${reason}`,
    `The configuration that was read: ${path}`,
    "The way out:",
    "  1. Correct the configuration in that file.",
    `  2. Check it: squirrelevant check --config ${path}`,
  ].join("\n")
}

/** The refusal of a command line that names no command. */
export function noCommandRefusal(commands: readonly string[]): string {
  return [
    "REFUSED: the command line names no command.",
    `The commands of the tool: ${commands.join(", ")}`,
    "The way out:",
    "  1. Name one of them: squirrelevant help",
  ].join("\n")
}

/** The refusal of a recall that names no id. */
export function missingRecallIdRefusal(): string {
  return [
    "REFUSED: the recall names no id of what to recall.",
    "The way out:",
    "  1. Name the id that a note of a cut names: squirrelevant recall <id>",
    "  2. See what the recall takes: squirrelevant recall --help",
  ].join("\n")
}

/**
 * How many ids a refusal names.
 *
 * The store of a busy machine holds thousands of ids, and the reader of the refusal is mostly
 * an agent: the whole list would fill the context that the gateway keeps small.
 */
const NAMED_IDS_LIMIT = 3

/** The line that names the ids of the store nearest to the id that was asked for. */
function nearestIdsLine(id: string, knownIds: readonly string[]): string {
  if (knownIds.length === 0) return "The store holds nothing yet: no cut was kept under any id."
  const nearest = findNearestMatches(id, knownIds, NAMED_IDS_LIMIT)
  return `The store holds ${knownIds.length} id(s). The nearest: ${nearest.join(", ")}`
}

/** The refusal of a recall whose id the store does not know. */
export function unknownRecallIdRefusal(
  id: string,
  storePath: string,
  knownIds: readonly string[],
): string {
  const lines = [
    `REFUSED: the store of the gateway keeps nothing under the id ${asOneLine(id)}.`,
    `The store that was looked up: ${storePath}`,
  ]
  lines.push(nearestIdsLine(id, knownIds))
  lines.push("The way out:", "  1. Recall one of the ids above: squirrelevant recall <id>")
  return lines.join("\n")
}

/** The refusal of a gateway that did not start. */
export function startRefusal(cause: string): string {
  return [
    "ERROR: the gateway did not start.",
    `The cause: ${cause}`,
    "The way out:",
    "  1. Check the configuration: squirrelevant check --config <path to the configuration>",
  ].join("\n")
}

/** The refusal of a call that the gateway does not serve with the method it came with. */
export function methodRefusal(method: string, path: string): string {
  return [
    "REFUSED: the gateway serves the model calls with POST.",
    `The method of the call was: ${asOneLine(method)}`,
    `The path of the call was: ${asOneLine(path)}`,
    "The way out:",
    "  1. Send the call as POST: curl -X POST http://127.0.0.1:<port>/v1/chat/completions",
  ].join("\n")
}

/** The refusal of a path that the gateway does not serve. */
export function routeRefusal(path: string): string {
  return [
    "REFUSED: the gateway serves no route at that path.",
    `The path of the call was: ${asOneLine(path)}`,
    "The routes of the gateway: /v1/chat/completions, /v1/messages, /recall/<id>, /health",
    "The way out:",
    "  1. Send the call to one of them: curl -X POST http://127.0.0.1:<port>/v1/chat/completions",
  ].join("\n")
}

/** The refusal of a body that the gateway did not read. */
export function bodyRefusal(reason: string, limitBytes: number): string {
  return [
    "REFUSED: the body of the call was not read.",
    `The cause: ${reason}`,
    `The size that the gateway accepts: ${limitBytes} bytes`,
    "The way out:",
    "  1. Send a smaller body: cut the context of the call before it is sent",
  ].join("\n")
}

/** The refusal of a next hop that did not answer. */
export function nextHopRefusal(reason: string, hop: string): string {
  return [
    "REFUSED: the next hop did not answer.",
    `The cause: ${reason}`,
    `The next hop that was asked: ${asOneLine(hop)}`,
    "The way out:",
    "  1. Check that the next hop runs: curl -X POST <the next hop>/v1/chat/completions",
    "  2. Name another next hop in the configuration: the field nextHops of the configuration file",
  ].join("\n")
}

/** The refusal of a health check that was asked for with another method than GET. */
export function healthMethodRefusal(method: string, path: string): string {
  return [
    "REFUSED: the health check of the gateway answers with GET.",
    `The method of the call was: ${asOneLine(method)}`,
    `The path of the call was: ${asOneLine(path)}`,
    "The way out:",
    "  1. Ask for it with GET: curl http://127.0.0.1:<port>/health",
  ].join("\n")
}

/** The refusal of a recall that was asked for with another method than GET. */
export function recallMethodRefusal(method: string, path: string): string {
  return [
    "REFUSED: the recall of the gateway answers with GET.",
    `The method of the call was: ${asOneLine(method)}`,
    `The path of the call was: ${asOneLine(path)}`,
    "The way out:",
    "  1. Ask for it with GET: curl http://127.0.0.1:<port>/recall/<id>",
  ].join("\n")
}

/** The warning of a sweep of the store of the recall that did not go through. */
export function recallSweepWarning(path: string, cause: string): string {
  return [
    "WARNING: the store of the recall was not swept; the files that are too old stay on the disk.",
    `The cause: ${asOneLine(cause)}`,
    `The store that was not swept: ${path}`,
    "The way out:",
    "  1. Give the store the room it needs and start the gateway again: squirrelevant serve",
  ].join("\n")
}

/** The refusal of a recall that names no id. */
export function missingRecallRouteRefusal(path: string): string {
  return [
    "REFUSED: the route of the recall needs the id of what to recall.",
    `The path of the call was: ${asOneLine(path)}`,
    "The way out:",
    "  1. Name the id that a note of a cut names: curl http://127.0.0.1:<port>/recall/<id>",
  ].join("\n")
}

/** The refusal of a recall whose id the store does not know. */
export function unknownRecallRouteRefusal(
  id: string,
  storePath: string,
  knownIds: readonly string[],
): string {
  const lines = [
    `REFUSED: the store of the gateway keeps nothing under the id ${asOneLine(id)}.`,
    `The store that was looked up: ${storePath}`,
  ]
  lines.push(nearestIdsLine(id, knownIds))
  lines.push("The way out:", "  1. Recall one of the ids above: curl http://127.0.0.1:<port>/recall/<id>")
  return lines.join("\n")
}

/** The warning of a configuration that the gateway keeps as it is. */
export function configIgnoredWarning(path: string, reason: string): string {
  return [
    "WARNING: the gateway keeps the configuration it has, because the new one cannot be used.",
    `The cause: ${reason}`,
    `The configuration that was read: ${path}`,
    "The way out:",
    "  1. Correct the configuration in that file; the gateway takes it on the next write.",
  ].join("\n")
}
