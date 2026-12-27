// Protocol 2 on the wire: turn untrusted input into one frozen event, or say why not.
// Unknown content is skipped and reported. A malformed envelope is refused.
import { isJsonValue, isNodeId, isTransition } from "./events.ts"
import type { ActionOutcome, Json, JsonObject, ProtocolEvent, SurfaceCode, SurfaceMeta, SurfaceOp } from "./surface-types.ts"

export type ReadResult =
  | Readonly<{ ok: true; event: ProtocolEvent; byteLength: number; skipped: readonly string[] }>
  | Readonly<{ ok: false; code: SurfaceCode; message: string; surfaceId: string | null }>

/** The reader's result inside a session. A refusal can name the place in the stream, so the session can ask for a snapshot. */
export type Reading =
  | { ok: true; event: ProtocolEvent; /** The size as JSON. -1 when nobody asked yet: `sizeOf` counts it. */ bytes: number; skipped: string[]; longest: number; must: string | undefined }
  | { ok: false; code: SurfaceCode; message: string; surfaceId: string | null; epoch?: string | null; base?: number }

export type ReadLimits = { maxBytes: number; maxDepth: number; maxOps: number; /** Count the bytes at once. */ exact?: boolean }

/** An event that this package made itself. The session skips only the copy and the check of its form: ids, limits, types, order and atomicity
 * are still checked. JSON cannot make an instance, and no entry exports the class. The maker promises plain JSON with valid ids, legal
 * operations and finite numbers, at most `maxOps` operations, and that it keeps no reference. */
export class OwnedEvent {
  readonly event: ProtocolEvent
  /** At least the length of the longest text in the event. */
  readonly longest: number
  constructor(event: ProtocolEvent, longest: number) {
    this.event = event
    this.longest = longest
  }
  /** A host that records what a session receives gets the event. */
  toJSON(): ProtocolEvent { return this.event }
}

/** A refusal inside the reader or the store. It never leaves the package. */
export class Fault {
  readonly code: SurfaceCode
  readonly message: string
  constructor(code: SurfaceCode, message: string) {
    this.code = code
    this.message = message
  }
}
export const fail = (code: SurfaceCode, message: string): never => { throw new Fault(code, message) }

export const MAX_MESSAGE = 4096
const MAX_SKIPPED = 100
const MAX_POINTER = 1024
const MAX_POINTER_KEYS = 64
const MAX_STATE_NAME = 64

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** `__proto__` is an ordinary own key here. A plain assignment would change the prototype. */
export function put(target: object, key: string, value: unknown): void {
  if (key === "__proto__") Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
  else (target as Record<string, unknown>)[key] = value
}

export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!equal(a[i], b[i])) return false
    return true
  }
  if (Array.isArray(b)) return false
  let count = 0
  for (const key in a) {
    if (!Object.hasOwn(b, key) || !equal((a as JsonObject)[key], (b as JsonObject)[key])) return false
    count++
  }
  for (const _ in b) count--
  return !count
}

/** A value that leaves the session cannot be changed. What is frozen already is frozen at every depth, so shared branches cost nothing. */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value
  if (Array.isArray(value)) for (let i = 0; i < value.length; i++) deepFreeze(value[i])
  else for (const key in value) {
    const child = value[key]
    if (typeof child === "object" && child !== null) deepFreeze(child)
  }
  return Object.freeze(value)
}

/** The same for the properties of a node, which are new most of the time. */
export function freezeProps(props: JsonObject): JsonObject {
  for (const key in props) {
    const value = props[key]
    if (typeof value === "object" && value !== null) deepFreeze(value)
  }
  return Object.freeze(props)
}

/** `next`, but every branch that equals the old one is the old object. Returns `old` when nothing changed. Copies only when it must. */
export function reuse<T extends Json>(old: Json | undefined, next: T): T {
  if (old === next || typeof next !== "object" || next === null || typeof old !== "object" || old === null) return next
  if (Array.isArray(next) !== Array.isArray(old)) return next
  if (Array.isArray(next)) return reuseList(old as readonly Json[], next) as Json as T
  const before = old as JsonObject, after = next as JsonObject
  let same = true, count = 0, copy: Record<string, Json> | undefined
  for (const key in after) {
    count++
    const value = after[key], known = Object.hasOwn(before, key) ? before[key] : undefined, kept = reuse(known, value)
    if (kept !== known) same = false
    if (kept !== value) put(copy ??= { ...after }, key, kept)
  }
  if (same) {
    for (const _ in before) count--
    if (!count) return old as T
  }
  return copy ? copy as T : next
}
function reuseList(old: readonly Json[], next: readonly Json[]): readonly Json[] {
  let same = old.length === next.length, copy: Json[] | undefined
  for (let i = 0; i < next.length; i++) {
    const known = i < old.length ? old[i] : undefined, kept = reuse(known, next[i])
    if (kept !== known) same = false
    if (kept !== next[i]) (copy ??= next.slice())[i] = kept
  }
  return same ? old : copy ?? next
}

/** UTF-8 length. `quoted` adds the quotes and escapes of a JSON string. */
export function textBytes(text: string, quoted: boolean): number {
  let bytes = quoted ? 2 : 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 128) bytes += quoted && (c === 34 || c === 92) ? 2 : quoted && c < 32 ? 6 : 1
    else if (c < 2048) bytes += 2
    else if ((c & 0xfc00) === 0xd800 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4
      i++
    } else bytes += 3
  }
  return bytes
}

/** Close to the size as JSON. It depends on the value only, so it can be added and subtracted. */
export function jsonBytes(value: Json | undefined): number {
  if (value === undefined) return 0
  if (typeof value === "string") return textBytes(value, true)
  if (typeof value !== "object" || value === null) return String(value).length
  let bytes = 2
  if (Array.isArray(value)) for (const item of value) bytes += jsonBytes(item) + 1
  else for (const key of Object.keys(value)) bytes += entryBytes(key, (value as JsonObject)[key])
  return bytes
}
/** The same for a value that nobody copied: one branch can stand in it many times. Infinity when it is larger than `most` or deeper than `room`,
 * and no more than `most` is ever read. */
export function sharedBytes(value: Json | undefined, most: number, room: number): number {
  if (typeof value !== "object" || value === null) return typeof value === "string" && value.length > most ? Infinity : jsonBytes(value)
  if (!room) return Infinity
  let bytes = 2
  for (const key in value) {
    bytes += Array.isArray(value) ? 1 : textBytes(key, true) + 2
    bytes += sharedBytes((value as JsonObject)[key], most - bytes, room - 1)
    if (bytes > most) return Infinity
  }
  return bytes
}
export const entryBytes = (key: string, value: Json | undefined): number => textBytes(key, true) + jsonBytes(value) + 2

// ---------------------------------------------------------------- pointers, RFC 6901

/** Many nodes read the same few pointers. */
const parsed = new Map<string, readonly string[] | null>()
/** The keys of a pointer, or null when it is malformed or longer than this protocol allows. The list is shared. */
export function parsePointer(pointer: string): readonly string[] | null {
  let keys = parsed.get(pointer)
  if (keys !== undefined) return keys
  keys = readPointer(pointer)
  if (pointer.length <= 128) {
    if (parsed.size >= 256) parsed.clear()
    parsed.set(pointer, keys)
  }
  return keys
}
function readPointer(pointer: string): readonly string[] | null {
  if (pointer === "") return []
  if (pointer[0] !== "/" || pointer.length > MAX_POINTER) return null
  const keys = pointer.slice(1).split("/")
  if (keys.length > MAX_POINTER_KEYS) return null
  if (!pointer.includes("~")) return keys
  if (/~(?![01])/.test(pointer)) return null
  return keys.map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"))
}

/** An existing position, or -1. */
export function arrayIndex(key: string, length: number): number {
  if (!/^(0|[1-9]\d{0,9})$/.test(key)) return -1
  const index = Number(key)
  return index < length ? index : -1
}

export function lookup(data: Json | undefined, pointer: string): Json | undefined {
  if (pointer === "") return data
  const keys = parsePointer(pointer)
  if (!keys) return undefined
  let value = data
  for (let i = 0; i < keys.length && value !== undefined; i++) value = childOf(value, keys[i])
  return value
}
/** One step of a pointer. */
export const childOf = (value: Json | undefined, key: string): Json | undefined =>
  Array.isArray(value) ? value[arrayIndex(key, value.length)] : isRecord(value) && Object.hasOwn(value, key) ? value[key] as Json : undefined

// ---------------------------------------------------------------- reading

export const isWhole = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER
/** The name of a local value. A name with "=" belongs to the compiler, and no event can write it. */
export const isStateName = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_STATE_NAME && /^[A-Za-z_]\w*$/.test(value) &&
  value !== "__proto__" && value !== "constructor" && value !== "prototype"
/** Error codes and attribution: identifiers, never sentences. */
export const isTag = (value: unknown): value is string => typeof value === "string" && /^[\w.:@/+-]{1,128}$/.test(value)

function skip(skipped: string[], pointer: string): void {
  if (skipped.length < MAX_SKIPPED) skipped.push(pointer)
  // The last entry is the pointer to the whole event: more was skipped than this list can hold.
  else if (skipped.length === MAX_SKIPPED) skipped.push("")
}

function skipUnknown(value: Record<string, unknown>, known: readonly string[], at: string, skipped: string[]): void {
  for (const key in value) {
    if (!Object.hasOwn(value, key) || known.includes(key)) continue
    skip(skipped, key.length > MAX_POINTER ? at : `${at}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`)
  }
}

type Copy = { left: number; longest: number; numbers: number }
const NOT_JSON = Symbol()

/** One walk that checks, counts and copies. Each property is read once through its descriptor, so an accessor never runs and a proxy cannot
 * give two answers. `left` counts the expanded copy with its keys and never more than its real size, so shared branches cannot grow. */
function copyJson(source: object, room: number, path: object[], state: Copy): unknown {
  if (room < 1 || path.includes(source)) throw NOT_JSON
  const list = Array.isArray(source), proto = Object.getPrototypeOf(source), names = Reflect.ownKeys(source)
  if (list ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) throw NOT_JSON
  let count = names.length
  if (list) {
    const length = Object.getOwnPropertyDescriptor(source, "length")?.value
    // Every index and "length": no holes and no other keys.
    if (typeof length !== "number" || count !== length + 1) throw NOT_JSON
    count = length
  }
  // A proxy that refuses an ordinary read is not plain data. Its answer here is not used.
  if (count) Reflect.get(source, names[0])
  const out: Record<string, unknown> | unknown[] = list ? new Array(count) : {}
  path.push(source)
  state.left -= 2
  for (let i = 0; i < count; i++) {
    const key = names[i]
    if (typeof key !== "string" || (list && key !== String(i))) throw NOT_JSON
    const property = Object.getOwnPropertyDescriptor(source, key)
    if (!property?.enumerable || !Object.hasOwn(property, "value")) throw NOT_JSON
    let value: unknown = property.value
    if (i) state.left--
    if (!list) state.left -= key.length + 3
    if (typeof value === "string") {
      state.left -= value.length + 2
      if (value.length > state.longest) state.longest = value.length
    } else if (typeof value === "number") {
      if (!Number.isFinite(value)) throw NOT_JSON
      if (value === 0) value = 0 // JSON has no negative zero
      state.left--
      state.numbers++
    } else if (typeof value === "object" && value !== null) value = copyJson(value, room - 1, path, state)
    else if (value === null || typeof value === "boolean") state.left -= 4
    else throw NOT_JSON
    if (state.left < 0) throw state
    if (list) (out as unknown[])[i] = value
    else put(out, key, value)
  }
  path.pop()
  return out
}

/** A private copy of plain JSON. Nothing the caller does later can change it. */
export function detach(raw: unknown, maxBytes: number, maxDepth: number): { value: unknown; longest: number } {
  if (typeof raw === "string") {
    // A unit of the text has at most three bytes, so most texts need no count.
    if (raw.length > maxBytes || (raw.length * 3 > maxBytes && textBytes(raw, false) > maxBytes)) fail("event_too_large", tooLarge(maxBytes))
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      return fail("invalid_json", "The event is not valid JSON. Send one complete event in each message.")
    }
    return { value, longest: typeof value === "object" && value !== null ? inspect(value, maxDepth) : 0 }
  }
  const state: Copy = { left: maxBytes, longest: 0, numbers: 0 }
  try {
    if (typeof raw !== "object" || raw === null) throw NOT_JSON
    const value = copyJson(raw, maxDepth, [], state)
    // An escape has at most six bytes for one unit, and a number at most 25.
    if ((maxBytes - state.left) * 6 + state.numbers * 25 > maxBytes && jsonSize(value as Json) > maxBytes) throw state
    return { value, longest: state.longest }
  } catch (error) {
    // Content that is not JSON counts more than the size, wherever it is.
    if (error === state && isJsonValue(raw, maxDepth)) return fail("event_too_large", tooLarge(maxBytes))
    if (error === NOT_JSON || error === state) {
      return fail("invalid_event", `The event is not plain JSON, or it has more than ${maxDepth} levels. Send only null, booleans, finite numbers, strings, arrays and plain objects.`)
    }
    throw error
  }
}
/** The exact UTF-8 length of the JSON text. */
export function jsonSize(value: Json): number {
  if (typeof value === "string") {
    let bytes = textBytes(value, true)
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i)
      if (c < 32) bytes -= c >= 8 && c <= 13 && c !== 11 ? 4 : 0
      // A lone half of a pair is written as an escape.
      else if ((c & 0xf800) === 0xd800) {
        if (c < 0xdc00 && (value.charCodeAt(i + 1) & 0xfc00) === 0xdc00) i++
        else bytes += 3
      }
    }
    return bytes
  }
  if (typeof value !== "object" || value === null) return String(value).length
  let bytes = 2, count = 0
  for (const key in value) {
    bytes += jsonSize((value as JsonObject)[key]) + (Array.isArray(value) ? 0 : jsonSize(key) + 1)
    count++
  }
  return bytes + Math.max(count - 1, 0)
}
const tooLarge = (maxBytes: number) => `The event is larger than ${maxBytes} bytes. Send less at the start and add the rest with insert operations.`

/** Returns the length of the longest string in parsed JSON. Text such as 1e999 becomes Infinity when parsed, so check numbers again.
 * Lists have their own loop, because `for in` makes a string of each index. */
function inspect(value: object, room: number): number {
  let longest = 0
  if (Array.isArray(value)) for (let i = 0; i < value.length; i++) {
    const child: unknown = value[i]
    if (typeof child === "string") {
      if (child.length > longest) longest = child.length
    } else if (typeof child === "object") {
      const inner = child === null ? 0 : inspect(child, deeper(room))
      if (inner > longest) longest = inner
    } else if (typeof child === "number" && isOdd(child)) value[i] = 0
  } else for (const key in value) {
    const child = (value as Record<string, unknown>)[key]
    if (typeof child === "string") {
      if (child.length > longest) longest = child.length
    } else if (typeof child === "object") {
      const inner = child === null ? 0 : inspect(child, deeper(room))
      if (inner > longest) longest = inner
    } else if (typeof child === "number" && isOdd(child)) (value as Record<string, unknown>)[key] = 0
  }
  return longest
}
const deeper = (room: number): number => room < 2 ? fail("invalid_event", "The event has too many JSON levels. Send a flatter structure.") : room - 1
/** True for a negative zero, which JSON does not have. */
const isOdd = (value: number): boolean => value === 0 ? 1 / value < 0
  : Number.isFinite(value) ? false : fail("invalid_event", "The event has a number that JSON cannot hold. Send a finite number.")

function checkNode(node: unknown, room: number): void {
  if (!isRecord(node) || !isNodeId(node.id)) {
    return fail("invalid_event", "A node has no valid id. Use 1 to 128 letters, digits, '-', '_' or ':'.")
  }
  if (typeof node.type !== "string" || !node.type || node.type.length > 128) {
    return fail("invalid_event", `Node "${node.id}" has no valid type. Use a component name of 1 to 128 characters.`)
  }
  if (!Object.hasOwn(node, "children")) return
  if (!Array.isArray(node.children)) return fail("invalid_event", `"children" of node "${node.id}" is not an array. Send an array of nodes.`)
  if (room < 1) return fail("invalid_event", "The event has too many JSON levels. Send a flatter structure.")
  for (const child of node.children) checkNode(child, room - 1)
}

const EVENT_KEYS = ["v", "type", "meta", "data"]
const DATA_KEYS: Readonly<Record<string, readonly string[]>> = {
  "surface.started": ["surfaceId", "epoch", "revision", "root"],
  "surface.updated": ["surfaceId", "epoch", "baseRevision", "nextRevision", "patch"],
  "surface.completed": ["surfaceId", "epoch", "revision"],
  "surface.failed": ["surfaceId", "epoch", "revision", "error"],
  "surface.action": ["surfaceId", "actionId", "status", "message"],
}
const RESERVED = ["id", "type", "children"]
const OP_KEYS: Readonly<Record<string, readonly string[]>> = {
  insert: ["op", "must", "parentId", "index", "node", "transition"],
  replace: ["op", "must", "nodeId", "node", "transition"],
  remove: ["op", "must", "nodeId", "transition"],
  move: ["op", "must", "nodeId", "parentId", "index"],
  set: ["op", "must", "nodeId", "props", "unset"],
  append: ["op", "must", "nodeId", "prop", "text"],
  data: ["op", "must", "path", "value"],
  state: ["op", "must", "name", "value"],
}

/** Returns what is wrong with a known operation. */
function checkOp(op: Record<string, unknown>, at: string, skipped: string[], maxDepth: number): string | undefined {
  if (op.op === "state") return !isStateName(op.name) ? "needs a name of 1 to 64 letters, digits or '_'" : Object.hasOwn(op, "value") ? undefined : "needs a value"
  if (op.op !== "data" && op.op !== "insert" && !isNodeId(op.nodeId)) return "needs a valid nodeId"
  if (op.op === "insert" || op.op === "move") {
    if (!isNodeId(op.parentId)) return "needs a valid parentId"
    if (op.index !== undefined && !isWhole(op.index)) return "needs an index of 0 or more, or no index"
  }
  if (op.op === "insert" || op.op === "replace") {
    checkNode(op.node, maxDepth)
    // Protocol 1 has the hint beside the node. Here it is a property of the node.
    if (Object.hasOwn(op, "transition")) {
      if (isTransition(op.transition)) (op.node as Record<string, unknown>).transition = op.transition
      else skip(skipped, `${at}/transition`)
      delete op.transition
    }
  } else if (op.op === "set") {
    if (op.props !== undefined && !isRecord(op.props)) return "needs an object in props"
    if (op.unset !== undefined && (!Array.isArray(op.unset) || !op.unset.every((key) => typeof key === "string"))) return "needs an array of property names in unset"
    if (RESERVED.some((key) => (op.props && Object.hasOwn(op.props, key)) || (op.unset as string[] | undefined)?.includes(key))) {
      return "cannot change id, type or children; use replace, insert, remove or move"
    }
  } else if (op.op === "append") {
    if (typeof op.text !== "string") return "needs a string in text"
    if (op.prop !== undefined && (typeof op.prop !== "string" || RESERVED.includes(op.prop))) return "needs the name of a text property in prop"
  } else if (op.op === "data" && typeof op.path !== "string") return "needs a JSON pointer in path"
  return undefined
}

/** Cuts long text and reports it: a failure must never be lost because its message is long. */
function boundedText(value: string, at: string, skipped: string[]): string {
  const kept = cut(value)
  if (kept !== value) skip(skipped, at)
  return kept
}
/** The start of a text. A character of two units stays whole or goes. */
export const cut = (text: string, max = MAX_MESSAGE): string => text.slice(0, (text.charCodeAt(max - 1) & 0xfc00) === 0xd800 ? max - 1 : max)

/** Each one corrects those before it. The service knows more than a broken connection, so its refusal corrects a failure. What it did
 * counts more than what it refused: the same id can go out again after a refusal, also from another page. Nothing corrects a success. */
export const OUTCOMES: readonly unknown[] = ["failed", "rejected", "succeeded"]
export const isOutcomeStatus = (value: unknown): value is ActionOutcome["status"] => OUTCOMES.includes(value)

/** The defaults of a start. A producer of an earlier version can have a key of this name with other content, so what does not fit is skipped. */
function readState(state: unknown, skipped: string[]): JsonObject | undefined {
  if (!isRecord(state)) {
    skip(skipped, "/data/root/state")
    return undefined
  }
  const kept: Record<string, Json> = {}
  for (const name in state) {
    if (isStateName(name as unknown)) kept[name] = state[name] as Json
    else skip(skipped, name.length > MAX_POINTER ? "/data/root/state" : `/data/root/state/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`)
  }
  return kept
}

/** What a held event costs. Most events are never held, so nobody counts them. */
export function sizeOf(read: Extract<Reading, { ok: true }>, raw?: unknown): number {
  if (read.bytes < 0) read.bytes = typeof raw === "string" ? textBytes(raw, false) : jsonSize(read.event as unknown as Json)
  return read.bytes
}

export function readEvent(raw: unknown, limits: ReadLimits): Reading {
  let surfaceId: string | null = null, epoch: string | null = null, base: number | undefined
  try {
    const { value, longest } = detach(raw, limits.maxBytes, limits.maxDepth)
    const bytes = !limits.exact ? -1 : typeof raw === "string" ? textBytes(raw, false) : jsonSize(value as Json)
    const skipped: string[] = []
    if (!isRecord(value) || typeof value.type !== "string" || !isRecord(value.data)) {
      return fail("invalid_event", `The message is not a protocol event. Send { "type": "surface.started", "data": { … } }.`)
    }
    const type = value.type, data = value.data
    if (isNodeId(data.surfaceId)) surfaceId = data.surfaceId
    if (value.v !== undefined && (!isWhole(value.v) || value.v < 1)) return fail("invalid_event", `"v" is not a protocol version. Send 2, or leave it out for protocol 1.`)
    const known = Object.hasOwn(DATA_KEYS, type) ? DATA_KEYS[type] : undefined
    if (!known) return fail("unsupported_event", "This version does not know the event type. Nothing changed. Send surface changes as surface.updated.")
    if (surfaceId === null) return fail("invalid_event", "The event has no valid surfaceId. Use 1 to 128 letters, digits, '-', '_' or ':'.")
    skipUnknown(value, EVENT_KEYS, "", skipped)
    skipUnknown(data, known, "/data", skipped)

    if (value.meta !== undefined) {
      const meta: { -readonly [K in keyof SurfaceMeta]: string } = {}
      if (isRecord(value.meta)) {
        for (const key of ["source", "task", "cause"] as const) {
          if (isTag(value.meta[key])) meta[key] = value.meta[key]
          else if (value.meta[key] !== undefined) skip(skipped, `/meta/${key}`)
        }
        skipUnknown(value.meta, ["source", "task", "cause"], "/meta", skipped)
      } else skip(skipped, "/meta")
      if (Object.keys(meta).length) value.meta = meta
      else delete value.meta
    }
    let must: string | undefined

    if (type === "surface.action") {
      if (!isNodeId(data.actionId) || !isOutcomeStatus(data.status)) {
        return fail("invalid_event", `An action result needs the actionId of the request and the status "succeeded", "failed" or "rejected".`)
      }
      if (typeof data.message === "string") data.message = boundedText(data.message, "/data/message", skipped)
      else if (data.message !== undefined) {
        skip(skipped, "/data/message")
        delete data.message
      }
    } else {
      if (data.epoch !== undefined && !isNodeId(data.epoch)) return fail("invalid_event", "The epoch is not valid. Use 1 to 128 letters, digits, '-', '_' or ':'.")
      epoch = data.epoch ?? null
      const revision = type === "surface.updated" ? data.baseRevision : data.revision
      if (!isWhole(revision)) return fail("invalid_event", "The revision is not a whole number of 0 or more. Count revisions from the start event.")
      // Only these events continue a run. An unreadable start leaves the surface as it is.
      base = type === "surface.started" ? undefined : revision
    }

    if (type === "surface.started") {
      const root = data.root
      if (!isRecord(root) || !Array.isArray(root.children)) return fail("invalid_event", `The start has no root with a "children" array. Send an empty array for an empty surface.`)
      if (root.id !== undefined && root.id !== surfaceId) return fail("invalid_event", "The root id differs from the surfaceId. Leave root.id out.")
      if (root.requires !== undefined && (!Array.isArray(root.requires) || !root.requires.every((name) => typeof name === "string"))) {
        return fail("invalid_event", `"requires" is not an array of names. Send ["chart"] or ["chart@2"].`)
      }
      if (root.fallback !== undefined && typeof root.fallback !== "string") {
        skip(skipped, "/data/root/fallback")
        delete root.fallback
      }
      if (root.state !== undefined) root.state = readState(root.state, skipped)
      if (root.state === undefined) delete root.state
      skipUnknown(root, ["id", "children", "data", "state", "requires", "fallback"], "/data/root", skipped)
      for (const node of root.children) checkNode(node, limits.maxDepth)
    } else if (type === "surface.updated") {
      if (data.nextRevision !== (data.baseRevision as number) + 1) return fail("invalid_event", "nextRevision is not baseRevision + 1. Raise the revision by 1 for each event.")
      const patch = data.patch
      if (!Array.isArray(patch) || !patch.length || patch.length > limits.maxOps) return fail("invalid_event", `The patch needs 1 to ${limits.maxOps} operations. Split a larger change into several events.`)
      const kept = patch.filter((op, i) => {
        const at = `/data/patch/${i}`
        if (!isRecord(op) || typeof op.op !== "string") return fail("invalid_event", `Operation ${i} has no "op" name. Send an object such as { "op": "set", "nodeId": "price", "props": { … } }.`)
        if (!Object.hasOwn(OP_KEYS, op.op)) {
          if (op.must === true) must ??= at
          skip(skipped, at)
          return false
        }
        const problem = checkOp(op, at, skipped, limits.maxDepth)
        if (problem) return fail("invalid_event", `Operation ${i} (${op.op}) ${problem}.`)
        skipUnknown(op, OP_KEYS[op.op], at, skipped)
        return true
      })
      if (kept.length !== patch.length) data.patch = kept as SurfaceOp[]
    } else if (type === "surface.failed") {
      if (!isRecord(data.error)) return fail("invalid_event", `The failure has no "error" object. Send { "code": "timeout", "message": "…" }.`)
      const { code, message } = data.error
      skipUnknown(data.error, ["code", "message"], "/data/error", skipped)
      if (!isTag(code)) skip(skipped, "/data/error/code")
      if (typeof message !== "string" || !message.trim()) skip(skipped, "/data/error/message")
      const tag = isTag(code) ? code : "unknown_error"
      data.error = { code: tag, message: typeof message === "string" && message.trim() ? boundedText(message, "/data/error/message", skipped) : tag }
    }
    return { ok: true, event: value as ProtocolEvent, bytes, skipped, longest, must }
  } catch (error) {
    // Only a proxy or an accessor of the caller can throw something else.
    const { code, message } = error instanceof Fault ? error : new Fault("invalid_event", "The event cannot be read as plain JSON. Send a JSON string.")
    return { ok: false, code, message, surfaceId, epoch, base }
  }
}

export const MAX_EVENT_BYTES = 4 * 1024 * 1024
export const jsonDepth = (maxDepth: number): number => 2 * maxDepth + 32

/** Read one event without a session. The result is frozen and holds no reference to the input. */
export function readProtocolEvent(raw: unknown, options?: { maxBytes?: number; maxDepth?: number }): ReadResult {
  const limits = { maxBytes: options?.maxBytes ?? MAX_EVENT_BYTES, maxDepth: options?.maxDepth ?? jsonDepth(64), maxOps: 256, exact: true }
  if (!Number.isSafeInteger(limits.maxBytes) || limits.maxBytes < 1 || !Number.isSafeInteger(limits.maxDepth) || limits.maxDepth < 1) {
    throw new RangeError("maxBytes and maxDepth must be whole numbers above 0")
  }
  const read = readEvent(raw, limits)
  if (!read.ok) return { ok: false, code: read.code, message: read.message, surfaceId: read.surfaceId }
  if (read.must) return { ok: false, code: "unsupported_op", message: `${unsupportedOp(read.must)}.`, surfaceId: read.event.data.surfaceId }
  return { ok: true, event: deepFreeze(read.event), byteLength: read.bytes, skipped: read.skipped }
}
export const unsupportedOp = (at: string): string => `This version does not know the required operation at ${at}`
