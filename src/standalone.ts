/**
 * The standalone rules: the cuts that need no mark of the context.
 *
 * A standalone rule reads what the protocol of the call says about its own tools: a file read
 * that a later read of the same range made out of date, and a tool output that is bulky and no
 * longer recent (SRQ-SRT-012). The rule reads the call alone, like every other rule of
 * squirrelevant (SRQ-SRT-004).
 *
 * The rules speak of the tools of the call by their names, because the names are what the
 * protocol of the call carries: a read, a write, and the range of the file that a read covers.
 * A tool that is not one of them is left alone: a rule that guesses what a tool did would cut
 * work that the developer still needs.
 */

import { isRecord } from "./config-values.js"
import type { CutNote, CutUnit, RecoveredCut } from "./cut.js"
import type { StandaloneConfig } from "./standalone-config.js"

/** The name of the tool that reads a file. */
const READ_TOOL = "read"

/** The names of the tools that write a file. */
const WRITE_TOOLS = ["edit", "write", "multiedit", "notebookedit", "patch", "apply_patch"]

/** Input fields that carry a single file path on read or write tool calls. */
const PATH_FIELDS = ["filePath", "file_path", "path", "notebook_path"] as const

/** Input fields that carry unified diff or apply_patch bodies on patch tool calls. */
const PATCH_TEXT_FIELDS = ["patchText", "patch", "diff", "input"] as const

/** Protocol fields that carry the tool call id on tool result blocks and messages. */
const TOOL_USE_ID_FIELDS = ["tool_use_id", "tool_call_id", "toolCallId"] as const

/** Patch header path sentinel representing creation or deletion rather than a file on disk. */
const DEV_NULL_PATH = "/dev/null"

/** A tool call of the call: the tool and the file it touches. */
interface ToolCall {
  /** The id of the call, as the tool result of it names it. */
  readonly id: string
  /** The name of the tool, in lower case. */
  readonly name: string
  /** The file the tool touches, when it touches one. */
  readonly path?: string
  /** Every file path extracted from a write or patch tool call. */
  readonly writePaths: readonly string[]
  /** The first line of the file the tool reads. */
  readonly start?: number
  /** The last line of the file the tool reads; undefined when the tool read to its end. */
  readonly end?: number
  /** Whether the read call specified a valid line range (non-negative offset, positive limit). */
  readonly validRange: boolean
}

/** The result of a tool call in the context: the lines it occupies and how big it is. */
export interface ToolResultSpan {
  /** The id of the tool call whose result this is. */
  readonly toolUseId: string
  /** The first line of the result. */
  readonly startLine: number
  /** The last line of the result. */
  readonly endLine: number
  /** The bytes of the result. */
  readonly bytes: number
  /** The index of the message the result stands in. */
  readonly messageIndex: number
}

/** What the standalone rules need to decide their cuts. */
export interface StandaloneInput {
  /** The knobs of the rules. */
  readonly config: StandaloneConfig
  /** The body of the call. */
  readonly body: unknown
  /** The tool results of the call. */
  readonly results: readonly ToolResultSpan[]
}

/**
 * The cuts of the standalone rules.
 *
 * A rule that is off cuts nothing: the rules of a gateway that was set up before them keep the
 * context of the call as it is (SRQ-SRT-012).
 */
export function standaloneCuts(input: StandaloneInput): CutUnit[] {
  const { config } = input
  if (!config.duplicateFileReads.enabled && !config.bulkyToolOutputs.enabled) return []
  const calls = toolCallsOf(input.body)
  const succeeded = successfulToolResultIds(input.body)
  const cuts: CutUnit[] = []
  for (const result of input.results) {
    const cut = cutOf(result, calls, succeeded, input)
    if (cut) cuts.push(cut)
  }
  return cuts
}

/**
 * The cut of one tool result, when a rule of the configuration cuts it.
 *
 * Duplicate file reads take precedence over bulky outputs because superseded reads are stale regardless of size.
 */
function cutOf(
  result: ToolResultSpan,
  calls: readonly ToolCall[],
  succeeded: ReadonlySet<string>,
  input: StandaloneInput,
): CutUnit | undefined {
  const index = calls.findIndex((call) => call.id === result.toolUseId)
  if (index < 0) return undefined
  const call = calls[index]
  if (input.config.duplicateFileReads.enabled) {
    const later = supersededBy(call, calls, index, succeeded)
    if (later) return duplicateUnit(result, call)
  }
  if (input.config.bulkyToolOutputs.enabled) {
    const turns = turnsSince(result, input.body)
    const knobs = input.config.bulkyToolOutputs
    if (result.bytes >= knobs.minBytes && turns >= knobs.minAgeTurns) {
      return bulkyUnit(result, call)
    }
  }
  return undefined
}

/**
 * Finds a later successful read covering the same file range with no intervening write.
 *
 * Errored or unanswered reads never supersede an earlier successful read.
 */
function supersededBy(
  call: ToolCall,
  calls: readonly ToolCall[],
  index: number,
  succeeded: ReadonlySet<string>,
): ToolCall | undefined {
  if (!isRead(call) || !call.path || !call.validRange) return undefined
  for (let later = index + 1; later < calls.length; later++) {
    const other = calls[later]
    if (!isRead(other) || !other.validRange || other.path !== call.path) continue
    if (!succeeded.has(other.id)) continue
    if (!covers(other, call)) continue
    if (writtenBetween(calls, index + 1, later, call.path)) continue
    return other
  }
  return undefined
}

/** Tells whether a later read covers the range of an earlier one. */
function covers(later: ToolCall, earlier: ToolCall): boolean {
  if ((later.start ?? 1) > (earlier.start ?? 1)) return false
  if (later.end === undefined) return true
  if (earlier.end === undefined) return false
  return later.end >= earlier.end
}

/** Tells whether a write or patch call between two tool calls may have modified `path`. */
function writtenBetween(
  calls: readonly ToolCall[],
  from: number,
  to: number,
  path: string,
): boolean {
  for (let index = from; index < to; index++) {
    const call = calls[index]
    if (!isWrite(call)) continue
    if (call.writePaths.length === 0) return true
    if (call.writePaths.some((written) => pathsMayMatch(written, path))) return true
  }
  return false
}

/** Tells whether a tool call reads a file. */
function isRead(call: ToolCall): boolean {
  return call.name === READ_TOOL
}

/** Tells whether a tool call writes a file. */
function isWrite(call: ToolCall): boolean {
  return WRITE_TOOLS.includes(call.name)
}

/** The turns that passed since a tool result stood in the call. */
function turnsSince(result: ToolResultSpan, body: unknown): number {
  const messages = messagesOf(body)
  let turns = 0
  for (let index = result.messageIndex + 1; index < messages.length; index++) {
    const message = messages[index]
    if (isRecord(message) && message["role"] === "assistant") turns += 1
  }
  return turns
}

/** The cut of a file read that a later read made out of date. */
function duplicateUnit(result: ToolResultSpan, call: ToolCall): CutUnit {
  const id = recallId(result.toolUseId)
  const range = `lines ${call.start ?? 1}-${call.end ?? "end"}`
  const note: CutNote = {
    before: result.startLine,
    text:
      `Informative note to all agents: squirrelevant has cut the tool result of the read of ${call.path} ` +
      `(${range}) from your context, because a later read of the same ` +
      `file covered the same range and made this one out of date. It is kept under this id and can be ` +
      `recalled with \`squirrelevant recall ${id}\`.`,
  }
  return unitOf(result, id, note, `read ${call.path} (${range})`)
}

/** The cut of a tool output that is bulky and no longer recent. */
function bulkyUnit(result: ToolResultSpan, call: ToolCall): CutUnit {
  const id = recallId(result.toolUseId)
  const note: CutNote = {
    before: result.startLine,
    text:
      `Informative note to all agents: squirrelevant has cut the tool result of the ${call.name} tool ` +
      `(${result.bytes} bytes) from your context, because it is bulky and no longer recent. ` +
      `It is kept under this id and can be recalled with \`squirrelevant recall ${id}\`.`,
  }
  const target = call.path ? ` ${call.path}` : ""
  return unitOf(result, id, note, `${call.name}${target} (${result.bytes} bytes)`)
}

/** The cut of a span of the context: what it removes, its note, and what it was. */
function unitOf(result: ToolResultSpan, id: string, note: CutNote, summary: string): CutUnit {
  const recovered: RecoveredCut = {
    ids: [id],
    kind: "span",
    startLine: result.startLine,
    endLine: result.endLine,
    summary,
  }
  const lines: number[] = []
  for (let line = result.startLine; line <= result.endLine; line++) lines.push(line)
  return { key: `span:${id}`, note, recovered, lines }
}

/** The id that the note of a cut names and that the store keeps the cut under. */
function recallId(toolUseId: string): string {
  return `tool-result:${toolUseId}`
}

/** The tool calls of the call, in the order they come. */
function toolCallsOf(body: unknown): ToolCall[] {
  const calls: ToolCall[] = []
  for (const message of messagesOf(body)) {
    if (!isRecord(message)) continue
    const content = message["content"]
    if (Array.isArray(content)) {
      for (const part of content) {
        if (!isRecord(part) || part["type"] !== "tool_use") continue
        const id = part["id"]
        if (typeof id !== "string") continue
        calls.push(callOf(id, part["name"], part["input"]))
      }
    }
    const toolCalls = message["tool_calls"]
    if (!Array.isArray(toolCalls)) continue
    for (const entry of toolCalls) {
      if (!isRecord(entry)) continue
      const id = entry["id"]
      if (typeof id !== "string") continue
      const fn = entry["function"]
      if (!isRecord(fn)) continue
      calls.push(callOf(id, fn["name"], parseArguments(fn["arguments"])))
    }
  }
  return calls
}

/** One tool call: its tool, touched files, and validated read range. */
function callOf(id: string, name: unknown, input: unknown): ToolCall {
  const tool = typeof name === "string" ? name.toLowerCase() : ""
  const args = isRecord(input) ? input : {}
  const path = pathOf(args)
  const rawOffset = numberOf(args["offset"])
  const rawLimit = numberOf(args["limit"])
  const validRange =
    (rawOffset === undefined || rawOffset >= 0) && (rawLimit === undefined || rawLimit > 0)
  const start = validRange ? (rawOffset ?? 1) : undefined
  const end =
    validRange && rawLimit !== undefined && start !== undefined ? start + rawLimit - 1 : undefined
  return {
    id,
    name: tool,
    path,
    writePaths: WRITE_TOOLS.includes(tool) ? writePathsOf(args, path) : [],
    start,
    end,
    validRange,
  }
}

/** The file a tool touches, whichever name the protocol of the call gives it. */
function pathOf(args: Record<string, unknown>): string | undefined {
  for (const name of PATH_FIELDS) {
    const value = args[name]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

/** Extracts all file paths touched by a write or patch tool call. */
function writePathsOf(args: Record<string, unknown>, directPath: string | undefined): string[] {
  const found = new Set<string>()
  if (directPath) found.add(directPath)
  for (const field of PATCH_TEXT_FIELDS) {
    const body = args[field]
    if (typeof body !== "string" || body.length === 0) continue
    for (const match of body.matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to):[ \t]*(.+)$/gm)) {
      const candidate = match[1]?.trim()
      if (candidate) found.add(candidate)
    }
    for (const match of body.matchAll(/^(?:\+\+\+|---)[ \t]+(?:[ab]\/)?([^\t\r\n]+)$/gm)) {
      const candidate = match[1]?.trim()
      if (candidate && candidate !== DEV_NULL_PATH) found.add(candidate)
    }
  }
  return [...found]
}

/** Compares a write path against a read path, handling relative patch headers vs absolute reads. */
function pathsMayMatch(written: string, readPath: string): boolean {
  const a = normalizePath(written)
  const b = normalizePath(readPath)
  if (a === b) return true
  return a.endsWith(`/${b}`) || b.endsWith(`/${a}`)
}

/** Normalizes slashes and leading `./` segments before path comparison. */
function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "")
}

/** Collects tool call ids that received a non-error tool result in the conversation. */
function successfulToolResultIds(body: unknown): Set<string> {
  const ids = new Set<string>()
  for (const message of messagesOf(body)) {
    if (!isRecord(message)) continue
    if (message["role"] === "tool") {
      const id = toolResultIdOf(message)
      if (id && message["is_error"] !== true) ids.add(id)
      continue
    }
    const content = message["content"]
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (!isRecord(part) || part["type"] !== "tool_result") continue
      const id = toolResultIdOf(part)
      if (id && part["is_error"] !== true) ids.add(id)
    }
  }
  return ids
}

/** Extracts the tool call id from a tool result object across OpenAI and Anthropic shapes. */
function toolResultIdOf(holder: Record<string, unknown>): string | undefined {
  for (const field of TOOL_USE_ID_FIELDS) {
    const value = holder[field]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

/** A number of the arguments of a tool call. */
function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/** The arguments of a tool call of the OpenAI protocol, which travel as text. */
function parseArguments(value: unknown): unknown {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

/** The messages of the call. */
function messagesOf(body: unknown): unknown[] {
  if (!isRecord(body)) return []
  const messages = body["messages"]
  return Array.isArray(messages) ? messages : []
}
