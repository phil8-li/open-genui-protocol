export type RunJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly RunJsonValue[]
  | { readonly [key: string]: RunJsonValue }

export const GENUI_STREAM_MAX_EVENT_BYTES = 512 * 1024
export const GENUI_STREAM_MAX_PATCHES = 256
export const GENUI_STREAM_MAX_DEPTH = 64

export type Transition = "none" | "fade" | "slide" | "morph"

export function isTransition(value: unknown): value is Transition {
  return value === "none" || value === "fade" || value === "slide" || value === "morph"
}

export type SurfacePatch = Readonly<{ transition?: Transition }> & (
  | Readonly<{ op: "replace"; nodeId: string; node: RunJsonValue }>
  | Readonly<{ op: "insert"; parentId: string; index: number; node: RunJsonValue }>
  | Readonly<{ op: "remove"; nodeId: string }>
)

/** `epoch` names one run of a surface. It is optional; send the same value on every event of the run. */
export type SurfaceEvent =
  | Readonly<{
      type: "surface.started"
      data: Readonly<{ surfaceId: string; epoch?: string; revision: number; root: RunJsonValue }>
    }>
  | Readonly<{
      type: "surface.updated"
      data: Readonly<{
        surfaceId: string
        epoch?: string
        baseRevision: number
        nextRevision: number
        patch: readonly SurfacePatch[]
      }>
    }>
  | Readonly<{
      type: "surface.completed"
      data: Readonly<{ surfaceId: string; epoch?: string; revision: number }>
    }>
  | Readonly<{
      type: "surface.failed"
      data: Readonly<{
        surfaceId: string
        epoch?: string
        revision: number
        error: Readonly<{ code: string; message: string }>
      }>
    }>

export type ParseSurfaceEventOptions = Readonly<{
  maxBytes?: number
  maxDepth?: number
  wireBytes?: number
}>

export type EventRejectionCategory = "event_too_large" | "invalid_event"

export type ParseSurfaceEventResult =
  | Readonly<{ ok: true; event: SurfaceEvent; byteLength: number }>
  | Readonly<{ ok: false; code: EventRejectionCategory; message: string }>

const textEncoder = new TextEncoder()

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Validate a surface, node, or error identifier shared across event and state APIs. */
export function isNodeId(value: unknown): value is string {
  if (typeof value !== "string" || !value.length || value.length > 128) return false
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
        c === 45 || c === 95 || (i !== 0 && c === 58)) continue
    return false
  }
  return true
}

const isRevision = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value < Number.MAX_SAFE_INTEGER

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  let count = 0
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue
    if (!expected.includes(key)) return false
    count++
  }
  return count === expected.length
}

type JsonCheckStatus = "ok" | "invalid" | "too_large"

// UTF-8 length including JSON quotes, escaping and lone-surrogate handling.
function quotedBytes(text: string): number {
  let bytes = 2
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 32) bytes += (c >= 8 && c <= 13 && c !== 11) ? 2 : 6
    else if (c === 34 || c === 92) bytes += 2
    else if (c < 128) bytes++
    else if (c < 2048) bytes += 2
    else if (c < 0xd800 || c >= 0xe000) bytes += 3
    else if (c < 0xdc00 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4
      i++
    } else bytes += 6
  }
  return bytes
}

type Snapshot = { value: Record<string, unknown>; bytes: number }

// One descriptor walk both validates and detaches. Never read a checked object
// again: the input may be a proxy. Allocate frames only for containers.
function checkJsonValue(value: unknown, maxDepth: number, maxVisits: number, out?: Snapshot): JsonCheckStatus {
  if (value === null || typeof value !== "object") {
    return typeof value === "string" || typeof value === "boolean" || value === null ||
      Number.isFinite(value) ? "ok" : "invalid"
  }
  type Frame = { source: object; copy: object | undefined; depth: number }
  const stack: Frame[] = [{ source: value, copy: out?.value, depth: 0 }]
  // Most events have only a handful of ancestors. Promote once on deep inputs
  // to keep cycle detection linear even when callers raise the depth limit.
  const path: object[] = []
  let ancestors: Set<object> | undefined
  // Shared subgraphs may expand exponentially. Validation-only callers can
  // reuse completed visits at the same or a stricter depth. Parsing instead
  // counts the expanded data against its byte/visit budget.
  const checked = out ? undefined : new WeakMap<object, number>()
  let visits = 1, bytes = 0
  while (stack.length) {
    const { source, copy, depth } = stack.pop()!
    if (depth < 0) {
      if (ancestors) ancestors.delete(source)
      else path.pop()
      checked?.set(source, -depth - 1)
      continue
    }
    if (checked && (checked.get(source) ?? -1) >= depth) continue
    if (ancestors ? ancestors.has(source) : path.includes(source)) return "invalid"
    if (Object.getOwnPropertySymbols(source).length) return "invalid"
    const array = Array.isArray(source)
    const proto = Object.getPrototypeOf(source)
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return "invalid"
    const names = Object.getOwnPropertyNames(source)
    let count = names.length
    if (array) {
      const length = Object.getOwnPropertyDescriptor(source, "length")
      if (!length || length.configurable || length.enumerable || typeof length.value !== "number" ||
          !Number.isSafeInteger(length.value) || length.value < 0) return "invalid"
      count = length.value
      // A proxy's get trap must agree, but never use its result as a loop bound.
      if (names.length !== count + 1 || Reflect.get(source, "length") !== count) return "invalid"
    }
    if (count && depth >= maxDepth) return "invalid"
    visits += count
    if (visits > maxVisits) return "too_large"
    bytes += 2 + Math.max(count - 1, 0)
    let entered = false
    for (let i = 0; i < count; i++) {
      const key = array ? i : names[i]
      const desc = Object.getOwnPropertyDescriptor(source, key)
      if (!desc?.enumerable || !Object.hasOwn(desc, "value")) return "invalid"
      if (copy && typeof key === "string") {
        if (key.length > maxVisits) return "too_large"
        bytes += quotedBytes(key) + 1
      }
      let child = desc.value
      if (child === null) bytes += 4
      else if (typeof child === "string") {
        if (copy) {
          if (child.length > maxVisits) return "too_large"
          bytes += quotedBytes(child)
        }
      } else if (typeof child === "boolean") bytes += child ? 4 : 5
      else if (typeof child === "number") {
        if (!Number.isFinite(child)) return "invalid"
        if (child === 0) child = 0 // JSON normalizes -0
        if (copy) bytes += String(child).length
      } else if (typeof child === "object") {
        if (!entered) {
          entered = true
          if (!ancestors && path.length === 8) ancestors = new Set(path)
          if (ancestors) ancestors.add(source)
          else path.push(source)
          stack.push({ source, copy, depth: -depth - 1 })
        }
        const nested = !copy ? undefined : Array.isArray(child) ? [] : {}
        stack.push({ source: child, copy: nested, depth: depth + 1 })
        child = nested
      } else return "invalid"
      if (copy) {
        if (bytes > maxVisits) return "too_large"
        if (key === "__proto__") {
          Object.defineProperty(copy, key, { value: child, enumerable: true, writable: true, configurable: true })
        } else (copy as Record<string, unknown>)[key] = child
      }
    }
    // Primitive-only containers don't get an exit frame. Their validation is
    // complete here; parsing still expands every alias into its own snapshot.
    if (!entered) checked?.set(source, depth)
  }
  if (out) out.bytes = bytes
  return "ok"
}

/** Check whether a value is strictly JSON-representable without lossy coercion or accessors. */
export function isJsonValue(value: unknown, maxDepth = GENUI_STREAM_MAX_DEPTH): value is RunJsonValue {
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 0) return false
  try {
    return checkJsonValue(value, maxDepth, Number.MAX_SAFE_INTEGER) === "ok"
  } catch {
    return false
  }
}

export function isSurfaceEventType(type: unknown): type is SurfaceEvent["type"] {
  return (
    type === "surface.started" ||
    type === "surface.updated" ||
    type === "surface.completed" ||
    type === "surface.failed"
  )
}

function patchValid(value: unknown): boolean {
  if (!isPlainObject(value)) return false
  const hint = Object.hasOwn(value, "transition")
  if (hint && !isTransition(value.transition)) return false
  if (value.op === "remove")
    return isNodeId(value.nodeId) && hasExactKeys(value, hint ? ["op", "nodeId", "transition"] : ["op", "nodeId"])
  if (value.op === "replace")
    return isNodeId(value.nodeId) && isPlainObject(value.node) &&
      hasExactKeys(value, hint ? ["op", "nodeId", "node", "transition"] : ["op", "nodeId", "node"])
  return (
    value.op === "insert" &&
    hasExactKeys(value, hint ? ["op", "parentId", "index", "node", "transition"] : ["op", "parentId", "index", "node"]) &&
    isNodeId(value.parentId) &&
    typeof value.index === "number" &&
    Number.isSafeInteger(value.index) &&
    value.index >= 0 &&
    isPlainObject(value.node)
  )
}

export function parseSurfaceEventResult(
  raw: unknown,
  options?: ParseSurfaceEventOptions,
): ParseSurfaceEventResult {
  const maxBytes = options?.maxBytes ?? GENUI_STREAM_MAX_EVENT_BYTES
  const maxDepth = options?.maxDepth ?? GENUI_STREAM_MAX_DEPTH
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 0 ||
    !Number.isSafeInteger(maxDepth) ||
    maxDepth < 1
  ) {
    return { ok: false, code: "invalid_event", message: "Invalid parse options" }
  }

  if (options?.wireBytes !== undefined) {
    if (
      typeof options.wireBytes !== "number" ||
      !Number.isFinite(options.wireBytes) ||
      options.wireBytes < 0
    ) {
      return { ok: false, code: "invalid_event", message: "Invalid wireBytes option" }
    }
    if (options.wireBytes > maxBytes) {
      return {
        ok: false,
        code: "event_too_large",
        message: `Event wire size (${options.wireBytes} bytes) exceeds limit (${maxBytes} bytes)`,
      }
    }
  }

  const snapshot: Snapshot = { value: {}, bytes: 0 }
  const value = snapshot.value
  let jsonStatus: JsonCheckStatus
  try {
    if (!isPlainObject(raw) || !hasExactKeys(raw, ["type", "data"])) {
      return { ok: false, code: "invalid_event", message: "Invalid event envelope" }
    }
    jsonStatus = checkJsonValue(raw, maxDepth, Math.max(1024, maxBytes), snapshot)
  } catch {
    jsonStatus = "invalid"
  }
  if (jsonStatus === "too_large") {
    return {
      ok: false,
      code: "event_too_large",
      message: `Event payload exceeds size budget (${maxBytes} bytes)`,
    }
  }
  if (jsonStatus === "invalid") {
    return {
      ok: false,
      code: "invalid_event",
      message: "Event contains non-JSON values, accessors, or exceeds maximum nesting depth",
    }
  }

  if (
    !hasExactKeys(value, ["type", "data"]) ||
    !isSurfaceEventType(value.type) ||
    !isPlainObject(value.data)
  ) {
    return { ok: false, code: "invalid_event", message: "Invalid event envelope" }
  }

  const data = value.data
  if (
    !isNodeId(data.surfaceId) ||
    !isRevision(value.type === "surface.updated" ? data.nextRevision : data.revision)
  ) {
    return { ok: false, code: "invalid_event", message: "Invalid surfaceId or revision" }
  }
  const hasEpoch = Object.hasOwn(data, "epoch")
  if (hasEpoch && !isNodeId(data.epoch)) {
    return { ok: false, code: "invalid_event", message: "Invalid epoch" }
  }

  if (value.type === "surface.started") {
    if (!hasExactKeys(data, hasEpoch ? ["surfaceId", "epoch", "revision", "root"] : ["surfaceId", "revision", "root"]) || !isPlainObject(data.root)) {
      return { ok: false, code: "invalid_event", message: "Invalid surface.started payload" }
    }
  } else if (value.type === "surface.updated") {
    if (
      !hasExactKeys(data, hasEpoch
        ? ["surfaceId", "epoch", "baseRevision", "nextRevision", "patch"]
        : ["surfaceId", "baseRevision", "nextRevision", "patch"]) ||
      !isRevision(data.baseRevision) ||
      data.nextRevision !== data.baseRevision + 1 ||
      !Array.isArray(data.patch) ||
      !data.patch.length ||
      data.patch.length > GENUI_STREAM_MAX_PATCHES ||
      !data.patch.every(patchValid)
    ) {
      return { ok: false, code: "invalid_event", message: "Invalid surface.updated payload" }
    }
  } else if (value.type === "surface.failed") {
    if (
      !hasExactKeys(data, hasEpoch ? ["surfaceId", "epoch", "revision", "error"] : ["surfaceId", "revision", "error"]) ||
      !isPlainObject(data.error) ||
      !hasExactKeys(data.error, ["code", "message"]) ||
      !isNodeId(data.error.code) ||
      typeof data.error.message !== "string" ||
      !data.error.message.trim() ||
      data.error.message.length > 200
    ) {
      return { ok: false, code: "invalid_event", message: "Invalid surface.failed payload" }
    }
  } else if (!hasExactKeys(data, hasEpoch ? ["surfaceId", "epoch", "revision"] : ["surfaceId", "revision"])) {
    return { ok: false, code: "invalid_event", message: "Invalid surface.completed payload" }
  }

  const byteLength = snapshot.bytes
  if (byteLength > maxBytes) {
    return {
      ok: false,
      code: "event_too_large",
      message: `Event size (${byteLength} bytes) exceeds limit (${maxBytes} bytes)`,
    }
  }
  return { ok: true, event: value as SurfaceEvent, byteLength }
}

export function parseSurfaceEvent(
  value: unknown,
  options?: ParseSurfaceEventOptions,
): SurfaceEvent | null {
  const result = parseSurfaceEventResult(value, options)
  return result.ok ? result.event : null
}

// Version 1: [1, [tag, surfaceId (null repeats), revision, payload?], ...].
// Updates carry only baseRevision; patch keys are implicit in each opcode.
// Version 2 is the same, but a row may have one more last item: the epoch. At
// least one row has it. A batch without an epoch stays version 1, so a reader of
// version 1 accepts it.
export const GENUI_BATCH_MAX_BYTES = 4 * 1024 * 1024
export const GENUI_BATCH_MAX_EVENTS = 4096

function packPatch(patch: SurfacePatch): unknown[] {
  const row: unknown[] = patch.op === "insert" ? [1, patch.parentId, patch.index, patch.node]
    : patch.op === "replace" ? [0, patch.nodeId, patch.node] : [2, patch.nodeId]
  if (patch.transition !== undefined) row.push(patch.transition)
  return row
}

export function encodeSurfaceEventBatch(events: Iterable<unknown>): string | null {
  const rows = ["1"]
  let prior: string | undefined, bytes = 3
  for (const raw of events) {
    if (rows.length > GENUI_BATCH_MAX_EVENTS) return null
    const event = parseSurfaceEvent(raw)
    if (!event) return null
    const id = prior === event.data.surfaceId ? null : event.data.surfaceId
    prior = event.data.surfaceId
    const cells: unknown[] = event.type === "surface.started" ? [0, id, event.data.revision, event.data.root]
      : event.type === "surface.updated" ? [1, id, event.data.baseRevision, event.data.patch.map(packPatch)]
      : event.type === "surface.completed" ? [2, id, event.data.revision]
      : [3, id, event.data.revision, event.data.error]
    if (event.data.epoch !== undefined) {
      rows[0] = "2"
      cells.push(event.data.epoch)
    }
    const row = JSON.stringify(cells)
    bytes += 1 + textEncoder.encode(row).length
    if (bytes > GENUI_BATCH_MAX_BYTES) return null
    rows.push(row)
  }
  return `[${rows.join(",")}]`
}

function unpackPatch(row: unknown): unknown {
  if (!Array.isArray(row)) return null
  const [op, id, arg, node] = row
  const length = op === 0 ? 3 : op === 1 ? 4 : op === 2 ? 2 : 0
  if (!length || (row.length !== length && row.length !== length + 1)) return null
  const hint = row.length > length ? { transition: row[length] } : {}
  if (op === 0) return { op: "replace", nodeId: id, node: arg, ...hint }
  if (op === 1) return { op: "insert", parentId: id, index: arg, node, ...hint }
  return { op: "remove", nodeId: id, ...hint }
}

export function decodeSurfaceEventBatch(wire: string): SurfaceEvent[] | null {
  if (typeof wire !== "string" || wire.length > GENUI_BATCH_MAX_BYTES ||
      textEncoder.encode(wire).length > GENUI_BATCH_MAX_BYTES) return null
  let rows: unknown
  try { rows = JSON.parse(wire) } catch { return null }
  if (!Array.isArray(rows) || (rows[0] !== 1 && rows[0] !== 2) || rows.length > GENUI_BATCH_MAX_EVENTS + 1) return null
  const result: SurfaceEvent[] = []
  let named = false
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]
    if (!Array.isArray(row)) return null
    const [tag, id, revision, payload] = row
    const length = tag === 2 ? 3 : 4
    if ((row.length !== length && (rows[0] !== 2 || row.length !== length + 1)) || !isRevision(revision)) return null
    const surfaceId = id === null ? result.at(-1)?.data.surfaceId : id
    const run = row.length > length ? { epoch: row[length] } : undefined
    if (run) named = true
    let raw: unknown
    if (tag === 0) raw = { type: "surface.started", data: { surfaceId, ...run, revision, root: payload } }
    else if (tag === 1) {
      if (!Array.isArray(payload) || payload.length > GENUI_STREAM_MAX_PATCHES) return null
      raw = { type: "surface.updated", data: {
        surfaceId, ...run, baseRevision: revision, nextRevision: revision + 1, patch: payload.map(unpackPatch),
      } }
    } else if (tag === 2) raw = { type: "surface.completed", data: { surfaceId, ...run, revision } }
    else if (tag === 3) raw = { type: "surface.failed", data: { surfaceId, ...run, revision, error: payload } }
    else return null
    const event = parseSurfaceEvent(raw)
    if (!event) return null
    result.push(event)
  }
  return rows[0] === 2 && !named ? null : result
}
