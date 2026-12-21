type RunJsonValue =
  string | number | boolean | null | readonly RunJsonValue[] | { [key: string]: RunJsonValue }
export const GENUI_STREAM_MAX_EVENT_BYTES = 512 * 1024
export const GENUI_STREAM_MAX_PATCHES = 256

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

const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value))
const id = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(value)
const revision = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value < Number.MAX_SAFE_INTEGER
const keys = (value: Record<string, unknown>, expected: readonly string[]) =>
  Object.keys(value).length === expected.length &&
  expected.every((key) => Object.hasOwn(value, key))

export function isSurfaceEventType(type: unknown): type is SurfaceEvent["type"] {
  return (
    type === "surface.started" ||
    type === "surface.updated" ||
    type === "surface.completed" ||
    type === "surface.failed"
  )
}

function patchValid(value: unknown): boolean {
  if (!record(value)) return false
  if (value.op === "remove") return keys(value, ["op", "nodeId"]) && id(value.nodeId)
  if (value.op === "replace")
    return keys(value, ["op", "nodeId", "node"]) && id(value.nodeId) && record(value.node)
  return (
    value.op === "insert" &&
    keys(value, ["op", "parentId", "index", "node"]) &&
    id(value.parentId) &&
    typeof value.index === "number" &&
    Number.isSafeInteger(value.index) &&
    value.index >= 0 &&
    record(value.node)
  )
}

export function parseSurfaceEvent(value: unknown): SurfaceEvent | null {
  if (!record(value) || !isSurfaceEventType(value.type) || !record(value.data)) return null
  const data = value.data
  if (
    !id(data.surfaceId) ||
    !revision(value.type === "surface.updated" ? data.nextRevision : data.revision)
  )
    return null
  if (value.type === "surface.started") {
    if (!keys(data, ["surfaceId", "revision", "root"]) || !record(data.root)) return null
  } else if (value.type === "surface.updated") {
    if (
      !keys(data, ["surfaceId", "baseRevision", "nextRevision", "patch"]) ||
      !revision(data.baseRevision) ||
      data.nextRevision !== data.baseRevision + 1 ||
      !Array.isArray(data.patch) ||
      !data.patch.length ||
      data.patch.length > GENUI_STREAM_MAX_PATCHES ||
      !data.patch.every(patchValid)
    )
      return null
  } else if (value.type === "surface.failed") {
    if (
      !keys(data, ["surfaceId", "revision", "error"]) ||
      !record(data.error) ||
      !keys(data.error, ["code", "message"]) ||
      !id(data.error.code) ||
      typeof data.error.message !== "string" ||
      !data.error.message.trim() ||
      data.error.message.length > 200
    )
      return null
  } else if (!keys(data, ["surfaceId", "revision"])) return null
  try {
    const wire = JSON.stringify({ type: value.type, data })
    if (new TextEncoder().encode(wire).byteLength > GENUI_STREAM_MAX_EVENT_BYTES) return null
    return JSON.parse(wire) as SurfaceEvent
  } catch {
    return null
  }
}
