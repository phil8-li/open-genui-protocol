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

export type SurfacePatch =
  | Readonly<{ op: "replace"; nodeId: string; node: RunJsonValue }>
  | Readonly<{ op: "insert"; parentId: string; index: number; node: RunJsonValue }>
  | Readonly<{ op: "remove"; nodeId: string }>

export type SurfaceEvent =
  | Readonly<{
      type: "surface.started"
      data: Readonly<{ surfaceId: string; revision: number; root: RunJsonValue }>
    }>
  | Readonly<{
      type: "surface.updated"
      data: Readonly<{
        surfaceId: string
        baseRevision: number
        nextRevision: number
        patch: readonly SurfacePatch[]
      }>
    }>
  | Readonly<{ type: "surface.completed"; data: Readonly<{ surfaceId: string; revision: number }> }>
  | Readonly<{
      type: "surface.failed"
      data: Readonly<{
        surfaceId: string
        revision: number
        error: Readonly<{ code: string; message: string }>
      }>
    }>

export type ParseSurfaceEventOptions = Readonly<{
  maxBytes?: number
  maxDepth?: number
  wireBytes?: number
}>

export type ParseSurfaceEventResult =
  | Readonly<{ ok: true; event: SurfaceEvent; byteLength: number }>
  | Readonly<{ ok: false; code: "event_too_large" | "invalid_event"; message: string }>

const NODE_ID_RE = /^[A-Za-z0-9_-][A-Za-z0-9:_-]{0,127}$/
const textEncoder = new TextEncoder()

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Validate a surface, node, or error identifier shared across event and state APIs. */
export function isNodeId(value: unknown): value is string {
  return typeof value === "string" && NODE_ID_RE.test(value)
}

const isRevision = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value < Number.MAX_SAFE_INTEGER

const hasExactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean =>
  Object.keys(value).length === expected.length &&
  expected.every((key) => Object.hasOwn(value, key))

type JsonCheckStatus = "ok" | "invalid" | "too_large"

function checkJsonValue(value: unknown, maxDepth: number, maxVisits: number): JsonCheckStatus {
  type Frame = { kind: "enter"; value: unknown; depth: number } | { kind: "exit"; obj: object }
  const stack: Frame[] = [{ kind: "enter", value, depth: 0 }]
  const ancestors = new Set<object>()
  let visits = 0

  while (stack.length > 0) {
    const frame = stack.pop()!
    if (frame.kind === "exit") {
      ancestors.delete(frame.obj)
      continue
    }

    visits += 1
    if (visits > maxVisits) return "too_large"
    if (frame.depth > maxDepth) return "invalid"

    const current = frame.value
    if (current === null || typeof current === "string" || typeof current === "boolean") continue
    if (typeof current === "number") {
      if (!Number.isFinite(current)) return "invalid"
      continue
    }
    if (typeof current !== "object") return "invalid"
    if (ancestors.has(current)) return "invalid"
    if (Object.getOwnPropertySymbols(current).length > 0) return "invalid"

    if (Array.isArray(current)) {
      if (Object.getPrototypeOf(current) !== Array.prototype) return "invalid"
      if (Object.getOwnPropertyNames(current).length !== current.length + 1) return "invalid"
      ancestors.add(current)
      stack.push({ kind: "exit", obj: current })
      for (let i = current.length - 1; i >= 0; i -= 1) {
        const desc = Object.getOwnPropertyDescriptor(current, i)
        if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
          return "invalid"
        }
        stack.push({ kind: "enter", value: desc.value, depth: frame.depth + 1 })
      }
      continue
    }

    if (!isPlainObject(current)) return "invalid"
    const keys = Object.getOwnPropertyNames(current)
    ancestors.add(current)
    stack.push({ kind: "exit", obj: current })
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const desc = Object.getOwnPropertyDescriptor(current, keys[i])
      if (!desc || !desc.enumerable || desc.get !== undefined || desc.set !== undefined) {
        return "invalid"
      }
      stack.push({ kind: "enter", value: desc.value, depth: frame.depth + 1 })
    }
  }

  return "ok"
}

/** Check whether a value is strictly JSON-representable without lossy coercion or accessors. */
export function isJsonValue(value: unknown, maxDepth = GENUI_STREAM_MAX_DEPTH): value is RunJsonValue {
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 0) return false
  return checkJsonValue(value, maxDepth, Number.MAX_SAFE_INTEGER) === "ok"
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
  if (value.op === "remove") return hasExactKeys(value, ["op", "nodeId"]) && isNodeId(value.nodeId)
  if (value.op === "replace")
    return hasExactKeys(value, ["op", "nodeId", "node"]) && isNodeId(value.nodeId) && isPlainObject(value.node)
  return (
    value.op === "insert" &&
    hasExactKeys(value, ["op", "parentId", "index", "node"]) &&
    isNodeId(value.parentId) &&
    typeof value.index === "number" &&
    Number.isSafeInteger(value.index) &&
    value.index >= 0 &&
    isPlainObject(value.node)
  )
}

export function parseSurfaceEventResult(
  value: unknown,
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

  if (!isPlainObject(value)) {
    return { ok: false, code: "invalid_event", message: "Invalid event envelope" }
  }

  // Validate the entire input object (keys, values, accessors, non-enumerables, depth)
  // before reading properties or serializing so nothing is silently dropped or invoked.
  const jsonStatus = checkJsonValue(value, maxDepth, Math.max(1024, maxBytes))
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

  if (value.type === "surface.started") {
    if (!hasExactKeys(data, ["surfaceId", "revision", "root"]) || !isPlainObject(data.root)) {
      return { ok: false, code: "invalid_event", message: "Invalid surface.started payload" }
    }
  } else if (value.type === "surface.updated") {
    if (
      !hasExactKeys(data, ["surfaceId", "baseRevision", "nextRevision", "patch"]) ||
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
      !hasExactKeys(data, ["surfaceId", "revision", "error"]) ||
      !isPlainObject(data.error) ||
      !hasExactKeys(data.error, ["code", "message"]) ||
      !isNodeId(data.error.code) ||
      typeof data.error.message !== "string" ||
      !data.error.message.trim() ||
      data.error.message.length > 200
    ) {
      return { ok: false, code: "invalid_event", message: "Invalid surface.failed payload" }
    }
  } else if (!hasExactKeys(data, ["surfaceId", "revision"])) {
    return { ok: false, code: "invalid_event", message: "Invalid surface.completed payload" }
  }

  try {
    const wire = JSON.stringify(value)
    const byteLength = textEncoder.encode(wire).byteLength
    if (byteLength > maxBytes) {
      return {
        ok: false,
        code: "event_too_large",
        message: `Event size (${byteLength} bytes) exceeds limit (${maxBytes} bytes)`,
      }
    }
    return { ok: true, event: JSON.parse(wire) as SurfaceEvent, byteLength }
  } catch {
    return { ok: false, code: "invalid_event", message: "Failed to serialize surface event" }
  }
}

export function parseSurfaceEvent(
  value: unknown,
  options?: ParseSurfaceEventOptions,
): SurfaceEvent | null {
  const result = parseSurfaceEventResult(value, options)
  return result.ok ? result.event : null
}
