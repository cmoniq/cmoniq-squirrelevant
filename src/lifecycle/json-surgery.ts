/**
 * The surgical change of a value in the text of a JSON document.
 *
 * The lifecycle changes one value of the settings of a consumer and nothing else: every other
 * key of the file keeps its bytes. That needs the place of the value in the text, not only its
 * value, so this module reads the text of a JSON document and remembers where every value
 * stands. A value that is not there yet is put in, and a value that was not there before is
 * taken out, without touching the rest of the text.
 */

/** The place of a value in the text of a JSON document. */
export interface JsonValuePlace {
  /** The text of the value, as it stands in the document. */
  readonly text: string
  /** The index of the first character of the value. */
  readonly start: number
  /** The index behind the last character of the value. */
  readonly end: number
}

/** The place of a member of an object, with the member that holds it. */
export interface JsonMemberPlace {
  /** The path of the member in the document. */
  readonly path: readonly string[]
  /** The index of the opening quote of the key of the member. */
  readonly keyStart: number
  /** The index behind the closing quote of the key of the member. */
  readonly keyEnd: number
  /** The index of the first character of the value of the member. */
  readonly valueStart: number
  /** The index behind the last character of the value of the member. */
  readonly valueEnd: number
  /** The text of the object that holds the member. */
  readonly parentText: string
  /** Whether the object that holds the member holds another member after it. */
  readonly hasFollowing: boolean
}

interface JsonMember {
  readonly key: string
  readonly keyStart: number
  readonly keyEnd: number
  readonly valueStart: number
  readonly valueEnd: number
  readonly node: JsonNode
}

type JsonNode =
  | {
      readonly kind: "object"
      readonly start: number
      readonly end: number
      readonly members: readonly JsonMember[]
    }
  | {
      readonly kind: "array"
      readonly start: number
      readonly end: number
      readonly items: readonly JsonNode[]
    }
  | { readonly kind: "value"; readonly start: number; readonly end: number }

const SPACE = " \t\n\r"

/** Reads the text of a JSON document and remembers where every value stands. */
class TextReader {
  private index = 0

  constructor(private readonly text: string) {}

  /** Reads the whole document and gives its root. */
  readDocument(): JsonNode {
    this.skipSpace()
    const node = this.readValue()
    this.skipSpace()
    if (this.index !== this.text.length) {
      throw new Error(`the text carries more than one JSON document at ${this.index}`)
    }
    return node
  }

  private readValue(): JsonNode {
    const char = this.text[this.index]
    if (char === "{") return this.readObject()
    if (char === "[") return this.readArray()
    return this.readScalar()
  }

  private readObject(): JsonNode {
    const start = this.index
    this.index += 1
    const members: JsonMember[] = []
    this.skipSpace()
    if (this.text[this.index] === "}") {
      this.index += 1
      return { kind: "object", start, end: this.index, members }
    }
    for (;;) {
      this.skipSpace()
      const keyStart = this.index
      const key = this.readString()
      const keyEnd = this.index
      this.skipSpace()
      this.expect(":")
      this.skipSpace()
      const node = this.readValue()
      members.push({
        key,
        keyStart,
        keyEnd,
        valueStart: node.start,
        valueEnd: node.end,
        node,
      })
      this.skipSpace()
      const char = this.text[this.index]
      if (char === ",") {
        this.index += 1
        continue
      }
      if (char === "}") {
        this.index += 1
        return { kind: "object", start, end: this.index, members }
      }
      throw new Error(`an object of the text is not closed at ${this.index}`)
    }
  }

  private readArray(): JsonNode {
    const start = this.index
    this.index += 1
    const items: JsonNode[] = []
    this.skipSpace()
    if (this.text[this.index] === "]") {
      this.index += 1
      return { kind: "array", start, end: this.index, items }
    }
    for (;;) {
      this.skipSpace()
      items.push(this.readValue())
      this.skipSpace()
      const char = this.text[this.index]
      if (char === ",") {
        this.index += 1
        continue
      }
      if (char === "]") {
        this.index += 1
        return { kind: "array", start, end: this.index, items }
      }
      throw new Error(`an array of the text is not closed at ${this.index}`)
    }
  }

  private readScalar(): JsonNode {
    const start = this.index
    if (this.text[start] === '"') {
      this.readString()
      return { kind: "value", start, end: this.index }
    }
    while (this.index < this.text.length && !",}] \t\n\r".includes(this.text[this.index] ?? "")) {
      this.index += 1
    }
    if (this.index === start) {
      throw new Error(`the text carries a value that it does not name at ${start}`)
    }
    return { kind: "value", start, end: this.index }
  }

  private readString(): string {
    const start = this.index
    if (this.text[start] !== '"') {
      throw new Error(`a key of the text is not a string at ${start}`)
    }
    this.index += 1
    for (;;) {
      const char = this.text[this.index]
      if (char === undefined) {
        throw new Error(`a string of the text is not closed at ${start}`)
      }
      if (char === "\\") {
        this.index += 2
        continue
      }
      if (char === '"') {
        this.index += 1
        return JSON.parse(this.text.slice(start, this.index)) as string
      }
      this.index += 1
    }
  }

  private skipSpace(): void {
    while (this.index < this.text.length && SPACE.includes(this.text[this.index] ?? "")) {
      this.index += 1
    }
  }

  private expect(char: string): void {
    if (this.text[this.index] !== char) {
      throw new Error(`the text does not carry ${char} at ${this.index}`)
    }
    this.index += 1
  }
}

/** Walks a path through the document and gives the node that stands at its end. */
function findNode(root: JsonNode, path: readonly string[]): JsonNode | undefined {
  let current: JsonNode | undefined = root
  for (const segment of path) {
    if (current === undefined || current.kind !== "object") return undefined
    const member: JsonMember | undefined = current.members.find(
      (candidate) => candidate.key === segment,
    )
    if (member === undefined) return undefined
    current = member.node
  }
  return current
}

/** Walks a path through the document and gives the member that stands at its end. */
function findMember(
  root: JsonNode,
  path: readonly string[],
): { parent: JsonNode & { kind: "object" }; member: JsonMember } | undefined {
  if (path.length === 0) return undefined
  const parent = findNode(root, path.slice(0, -1))
  if (parent === undefined || parent.kind !== "object") return undefined
  const name = path[path.length - 1]
  const member: JsonMember | undefined = parent.members.find((candidate) => candidate.key === name)
  if (member === undefined) return undefined
  return { parent, member }
}

/** Finds the value that stands at a path, with the place where it stands. */
export function findJsonValue(text: string, path: readonly string[]): JsonValuePlace | undefined {
  const root = new TextReader(text).readDocument()
  const node = findNode(root, path)
  if (node === undefined) return undefined
  return { text: text.slice(node.start, node.end), start: node.start, end: node.end }
}

/** Finds the member that stands at a path, with the place where it stands. */
export function findJsonMember(text: string, path: readonly string[]): JsonMemberPlace | undefined {
  const root = new TextReader(text).readDocument()
  const found = findMember(root, path)
  if (found === undefined) return undefined
  const place = found.parent.members.indexOf(found.member)
  return {
    path,
    keyStart: found.member.keyStart,
    keyEnd: found.member.keyEnd,
    valueStart: found.member.valueStart,
    valueEnd: found.member.valueEnd,
    parentText: text.slice(found.parent.start, found.parent.end),
    hasFollowing: place < found.parent.members.length - 1,
  }
}

/** Reads the string that stands at a path, when there is one and it is a string. */
export function readJsonString(text: string, path: readonly string[]): string | undefined {
  const place = findJsonValue(text, path)
  if (place === undefined) return undefined
  const value = JSON.parse(place.text) as unknown
  return typeof value === "string" ? value : undefined
}

/** Puts a text in place of the value that stands at a path. */
export function replaceJsonValue(text: string, path: readonly string[], rawText: string): string {
  const place = findJsonValue(text, path)
  if (place === undefined) {
    throw new Error(`the text carries no value at ${path.join(".")}`)
  }
  return text.slice(0, place.start) + rawText + text.slice(place.end)
}

/** Puts a string at a path, and what the path needs around it when it is not there yet. */
export function setJsonValue(text: string, path: readonly string[], value: string): string {
  if (path.length === 0) throw new Error("the path of a value names nothing")
  const root = new TextReader(text).readDocument()
  if (root.kind !== "object") {
    throw new Error("the text does not carry an object at its root")
  }
  let prefix = 0
  let ancestor: JsonNode = root
  while (prefix < path.length) {
    const name = path[prefix]
    const member: JsonMember | undefined =
      ancestor.kind === "object"
        ? ancestor.members.find((candidate) => candidate.key === name)
        : undefined
    if (member === undefined) break
    prefix += 1
    ancestor = member.node
  }
  if (prefix === path.length) {
    return replaceJsonValue(text, path, JSON.stringify(value))
  }
  if (ancestor.kind !== "object") {
    throw new Error(`the path ${path.join(".")} runs through a value that is not an object`)
  }
  // The name of the member is written below, so the nesting starts at the name after it.
  const nested = nestValue(path.slice(prefix + 1), value)
  const memberText = `${JSON.stringify(path[prefix] ?? "")}: ${nested}`
  if (ancestor.members.length > 0) {
    const last = ancestor.members[ancestor.members.length - 1]!
    return text.slice(0, last.valueEnd) + `, ${memberText}` + text.slice(last.valueEnd)
  }
  const insertAt = ancestor.start + 1
  return text.slice(0, insertAt) + memberText + text.slice(insertAt)
}

/** Takes a member out of the text of a document, with the separator that held it. */
export function removeJsonMember(text: string, path: readonly string[]): string {
  const root = new TextReader(text).readDocument()
  const found = findMember(root, path)
  if (found === undefined) {
    throw new Error(`the text carries no member at ${path.join(".")}`)
  }
  const { parent, member } = found
  const place = parent.members.indexOf(member)
  if (place < parent.members.length - 1) {
    const next = parent.members[place + 1]
    if (next === undefined) throw new Error(`the member at ${path.join(".")} has no follower`)
    return text.slice(0, member.keyStart) + text.slice(next.keyStart)
  }
  const previous = parent.members[place - 1]
  if (previous !== undefined) {
    return text.slice(0, previous.valueEnd) + text.slice(member.valueEnd)
  }
  return text.slice(0, parent.start + 1) + text.slice(member.valueEnd)
}

/** Builds the text of the members that a path needs around a value. */
function nestValue(segments: readonly string[], value: string): string {
  let nested: unknown = value
  for (const segment of [...segments].reverse()) {
    nested = { [segment]: nested }
  }
  return JSON.stringify(nested)
}
