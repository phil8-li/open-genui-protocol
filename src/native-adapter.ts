import type {
  JsonObject,
  SurfaceChange,
  SurfaceInfo,
  SurfaceSession,
  SurfaceView,
  ViewNode,
} from "./surface-types.ts"

export type NativeTrait = "disabled" | "selected" | "busy" | "header" | "adjustable" | "secure" | "invalid"

export type NativeRange = Readonly<{
  min?: number
  max?: number
  step?: number
  now?: number
}>

export type NativeNode = Readonly<{
  id: string
  type: string
  role: string
  label: string
  value?: string
  hint?: string
  traits: readonly NativeTrait[]
  range?: NativeRange
  children: readonly NativeNode[]
}>

export type NativeViewDescriptor = Readonly<{
  surfaceId: string
  status: SurfaceInfo["status"]
  revision: number
  nodes: readonly NativeNode[]
  alert?: string
}>

export type NativeInstruction =
  | Readonly<{ op: "reset"; descriptor: NativeViewDescriptor }>
  | Readonly<{ op: "upsert"; parentId: string; index: number; node: NativeNode }>
  | Readonly<{ op: "update"; node: NativeNode }>
  | Readonly<{ op: "remove"; nodeId: string }>
  | Readonly<{ op: "status"; status: SurfaceInfo["status"]; revision: number; alert?: string }>

export type NativeAdapter = {
  readonly surfaceId: string
  snapshot(): NativeViewDescriptor | null
  subscribe(listener: (instructions: readonly NativeInstruction[], descriptor: NativeViewDescriptor | null) => void): () => void
  dispose(): void
}

const freeze = Object.freeze
const MAX_WALK_DEPTH = 64

const str = (v: unknown, fb = ""): string => (typeof v === "string" ? v : fb)
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
const fmt = (v: unknown): string => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v))

function parseFinite(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined
  if (typeof v === "string") {
    const t = v.trim()
    if (!t) return undefined
    const n = Number(t)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

function isSecret(node: ViewNode): boolean {
  return node.input?.secret === true || node.props.kind === "password"
}

function roleFor(node: ViewNode): string {
  const p = node.props
  switch (node.type) {
    case "group": return str(p.role) || "group"
    case "heading": return "heading"
    case "text": return "text"
    case "notice": return str(p.tone) === "error" ? "alert" : "status"
    case "button": return "button"
    case "field": {
      if (isSecret(node)) return "secureField"
      if (Array.isArray(p.options)) return "picker"
      return "textField"
    }
    case "checkbox": return "checkbox"
    case "disclosure": return "disclosure"
    case "progress": return "progress"
    case "table": return "table"
    case "row": return "row"
    case "chart": return "chart"
    case "asset": {
      const mt = str(p.mediaType)
      return mt.startsWith("image/") ? "image" : mt.startsWith("audio/") ? "audio" : "link"
    }
    case "card": return "card"
    case "metric": return "metric"
    case "badge": return "badge"
    case "tabs": return "tablist"
    case "tab": return "tab"
    case "slider": return "slider"
    case "stepper": return "stepper"
    case "diff": return "diff"
    case "timeline": return "list"
    case "markdown": return "text"
    case "diagram": return "image"
    case "sandbox": return "sandbox"
    default: return "text"
  }
}

function labelFor(node: ViewNode): string {
  const p = node.props
  for (const key of ["label", "title", "text", "summary"] as const) {
    const v = str(p[key])
    if (v) return v
  }
  if (node.type === "row" && p.cells && typeof p.cells === "object" && !Array.isArray(p.cells)) {
    const parts = Object.values(p.cells as JsonObject)
      .filter((v) => v != null && typeof v !== "object")
      .map((v) => String(v))
    if (parts.length > 0) return parts.join(" | ")
  }
  return node.type
}

function isTabSelected(view: SurfaceView, node: ViewNode): boolean {
  const pid = view.getParentId(node.id)
  if (!pid) return false
  const parent = view.getNode(pid)
  if (!parent || parent.type !== "tabs") return false
  const kids = view.getChildIds(pid)
  const visible: Array<readonly [string, string]> = []
  for (const cid of kids) {
    const ch = view.getNode(cid)
    if (!ch || ch.type !== "tab" || ch.degraded || ch.props.hidden === true) continue
    visible.push([cid, str(ch.props.value) || cid])
  }
  if (visible.length === 0) return false
  const raw = parent.input ? parent.input.value : parent.props.selected
  const desired = raw != null ? fmt(raw) : ""
  if (desired) {
    const match = visible.find(([cid, val]) => val === desired || cid === desired)
    if (match) return match[0] === node.id
  }
  return visible[0][0] === node.id
}

function isRowSelected(view: SurfaceView, node: ViewNode): boolean {
  const pid = view.getParentId(node.id)
  if (!pid) return false
  const parent = view.getNode(pid)
  if (!parent || parent.type !== "table" || parent.props.selectable !== true) return false
  const sel = parent.input ? parent.input.value : parent.props.selected
  return sel != null && fmt(sel) === node.id
}

function describeNode(view: SurfaceView, node: ViewNode, depth: number): NativeNode {
  const p = node.props
  const secret = isSecret(node)
  const traits: NativeTrait[] = []

  if (node.type === "heading") traits.push("header")
  if (node.type === "slider" || node.type === "stepper") traits.push("adjustable")
  if (secret) traits.push("secure")

  const isBusy = p.busy === true || (node.type === "button" && node.action?.state === "pending")
  if (isBusy) traits.push("busy")

  const isControl =
    node.type === "field" ||
    node.type === "checkbox" ||
    node.type === "disclosure" ||
    node.type === "tabs" ||
    node.type === "slider" ||
    node.type === "stepper"
  const btnDisabled =
    node.type === "button" &&
    (p.disabled === true ||
      !node.action ||
      node.action.state === "off" ||
      node.action.state === "waiting" ||
      node.action.state === "done" ||
      node.action.state === "pending")
  if ((isControl && (p.disabled === true || !node.input)) || btnDisabled || (node.type === "row" && Boolean(node.degraded))) {
    traits.push("disabled")
  }

  const isSelected =
    (node.type === "checkbox" && Boolean(node.input ? node.input.value : p.checked)) ||
    (node.type === "disclosure" && (!node.input || Boolean(node.input.value))) ||
    (node.type === "tab" && isTabSelected(view, node)) ||
    (node.type === "row" && isRowSelected(view, node))
  if (isSelected) traits.push("selected")

  const errText = str(p.error) || (node.input?.problem ? node.input.problem : "")
  if (errText) traits.push("invalid")

  // Compute safe non-secret value
  let value: string | undefined
  if (!secret) {
    if (node.type === "metric") {
      const unit = str(p.unit)
      const v = fmt(p.value)
      value = unit ? (unit === "%" || unit === "°" ? `${v}${unit}` : `${v} ${unit}`) : v
    } else if (node.type === "progress") {
      const v = num(p.value)
      value = v !== undefined ? `${Math.round(Math.min(1, Math.max(0, v)) * 100)}%` : str(p.status, "running")
    } else if (node.type === "diff") {
      value = str(p.after)
    } else if (node.type === "slider" || node.type === "stepper") {
      const raw = node.input ? node.input.value : p.value
      const unit = str(p.unit)
      const v = raw != null ? fmt(raw) : ""
      if (v) value = unit ? (unit === "%" || unit === "°" ? `${v}${unit}` : `${v} ${unit}`) : v
    } else if (node.type === "field" || node.type === "tabs" || node.type === "table" || node.type === "chart") {
      const raw = node.input ? node.input.value : p.value ?? p.selected
      if (raw != null && fmt(raw) !== "") value = fmt(raw)
    } else if (node.type === "checkbox") {
      value = Boolean(node.input ? node.input.value : p.checked) ? "true" : "false"
    } else if (node.type === "disclosure") {
      value = !node.input || Boolean(node.input.value) ? "expanded" : "collapsed"
    } else if (node.type === "timeline" && Array.isArray(p.items)) {
      value = `${p.items.length} items`
    }
  }

  // Compute safe hint
  const hintParts: string[] = []
  const desc = str(p.description) || str(p.subtitle) || str(p.detail) || str(p.caption)
  if (desc) hintParts.push(desc)
  if (node.type === "metric" && p.delta != null && fmt(p.delta)) hintParts.push(fmt(p.delta))
  if (errText) hintParts.push(errText)
  const msg = node.action?.message ?? node.action?.last?.message
  if (msg) hintParts.push(msg)
  const hint = hintParts.length > 0 ? hintParts.join(" — ") : undefined

  // Compute range for adjustable/progress nodes
  let range: NativeRange | undefined
  if (node.type === "slider" || node.type === "stepper") {
    const min = num(p.min) ?? (node.type === "slider" ? 0 : undefined)
    const max = num(p.max) ?? (node.type === "slider" ? 100 : undefined)
    const rawStep = num(p.step)
    const step = rawStep !== undefined && rawStep > 0 ? rawStep : 1
    const now = parseFinite(node.input ? node.input.value : p.value)
    range = freeze({
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      step,
      ...(now !== undefined ? { now } : {}),
    })
  } else if (node.type === "progress") {
    const now = num(p.value)
    range = freeze({ min: 0, max: 1, ...(now !== undefined ? { now: Math.min(1, Math.max(0, now)) } : {}) })
  }

  // Build visible children (skip inactive tab panel children and hidden subtrees)
  const children: NativeNode[] = []
  const includeKids = depth < MAX_WALK_DEPTH && (node.type !== "tab" || isSelected) && (node.type !== "disclosure" || isSelected)
  if (includeKids) {
    for (const cid of view.getChildIds(node.id)) {
      const ch = view.getNode(cid)
      if (!ch || ch.props.hidden === true) continue
      children.push(describeNode(view, ch, depth + 1))
    }
  }

  return freeze({
    id: node.id,
    type: node.type,
    role: roleFor(node),
    label: labelFor(node),
    ...(value !== undefined ? { value } : {}),
    ...(hint !== undefined ? { hint } : {}),
    traits: freeze(traits),
    ...(range !== undefined ? { range } : {}),
    children: freeze(children),
  })
}

/** Describes what a native host draws for `view` as frozen plain JSON. Never exposes secret values. */
export function describeSurface(view: SurfaceView): readonly NativeNode[] {
  const info = view.info()
  if (info.missing.length > 0) {
    return freeze([
      freeze({
        id: `${view.id}:fallback`,
        type: "text",
        role: "text",
        label: info.fallback || "Unsupported surface requirements.",
        traits: freeze([]),
        children: freeze([]),
      }),
    ])
  }
  const roots: NativeNode[] = []
  for (const cid of view.getChildIds(view.id)) {
    const ch = view.getNode(cid)
    if (!ch || ch.props.hidden === true) continue
    roots.push(describeNode(view, ch, 0))
  }
  return freeze(roots)
}

function buildDescriptor(view: SurfaceView): NativeViewDescriptor {
  const info = view.info()
  const alert =
    info.status === "failed"
      ? info.error
        ? `${info.error.code}: ${info.error.message}`
        : "Surface failed."
      : undefined
  return freeze({
    surfaceId: info.id,
    status: info.status,
    revision: info.revision,
    nodes: describeSurface(view),
    ...(alert ? { alert } : {}),
  })
}

/** Headless adapter translating a session's SurfaceChange stream into serializable native view instructions. */
export function createNativeAdapter(session: SurfaceSession, surfaceId: string): NativeAdapter {
  const listeners = new Set<(instructions: readonly NativeInstruction[], descriptor: NativeViewDescriptor | null) => void>()
  let disposed = false
  let current: NativeViewDescriptor | null = null

  const syncFull = () => {
    const view = session.surface(surfaceId)
    current = view ? buildDescriptor(view) : null
    return current
  }
  syncFull()

  const emit = (instructions: readonly NativeInstruction[], descriptor: NativeViewDescriptor | null) => {
    for (const fn of [...listeners]) fn(instructions, descriptor)
  }

  const unsubscribe = session.subscribe((change: SurfaceChange) => {
    if (disposed || change.surfaceId !== surfaceId) return
    const view = session.surface(surfaceId)
    if (change.cause === "closed" || !view) {
      current = null
      emit(freeze([]), null)
      return
    }

    const next = buildDescriptor(view)
    current = next

    if (change.cause === "opened" || change.cause === "snapshot" || view.info().missing.length > 0) {
      emit(freeze([freeze({ op: "reset", descriptor: next })]), next)
      return
    }

    const instructions: NativeInstruction[] = []
    for (const id of change.updated) {
      const n = view.getNode(id)
      if (n && n.props.hidden !== true) {
        instructions.push(freeze({ op: "update", node: describeNode(view, n, 0) }))
      } else {
        instructions.push(freeze({ op: "remove", nodeId: id }))
      }
    }
    for (const id of change.placed) {
      const n = view.getNode(id)
      const pid = view.getParentId(id)
      if (!n || !pid || n.props.hidden === true) continue
      const siblings = view.getChildIds(pid)
      const index = Math.max(0, siblings.indexOf(id))
      instructions.push(freeze({ op: "upsert", parentId: pid, index, node: describeNode(view, n, 0) }))
    }
    for (const id of change.removed) {
      if (!view.getNode(id)) instructions.push(freeze({ op: "remove", nodeId: id }))
    }
    if (change.info) {
      instructions.push(
        freeze({
          op: "status",
          status: next.status,
          revision: next.revision,
          ...(next.alert ? { alert: next.alert } : {}),
        }),
      )
    }

    emit(freeze(instructions), next)
  })

  return {
    surfaceId,
    snapshot: () => current,
    subscribe(listener) {
      if (disposed) return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    dispose() {
      if (disposed) return
      disposed = true
      unsubscribe()
      listeners.clear()
      current = null
    },
  }
}
