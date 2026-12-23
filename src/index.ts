import {
  isNodeId,
  isTransition,
  type Transition,
  parseSurfaceEventResult,
  type ParseSurfaceEventOptions,
  type SurfaceEvent,
} from "./events.ts"
export * from "./events.ts"
export {
  createTreeSession,
  type TreeRejectionCategory,
  type TreeResyncReason,
  type TreeSession,
  type TreeSessionEvent,
  type TreeSessionOptions,
  type TreeSessionStats,
} from "./tree.ts"

export const GENUI_MAX_ITEMS = 128
export const GENUI_MAX_TEXT_LENGTH = 4096
export const GENUI_MAX_OPTIONS = 128

export type FieldOption = Readonly<{
  value: string
  label: string
  disabled?: boolean
}>

export type TextItem = {
  transition?: Transition
  id: string
  type: "heading" | "text" | "button"
  text: string
}

export type FieldItem = {
  transition?: Transition
  id: string
  type: "field"
  label: string
  value?: string
  placeholder?: string
  options?: readonly FieldOption[]
}

export type Item = TextItem | FieldItem

export type SurfaceFailure = Readonly<{
  code: string
  message: string
}>

export type State = {
  id: string
  revision: number
  status: "streaming" | "completed" | "failed"
  items: readonly Item[]
  error?: SurfaceFailure
}

export type SurfaceErrorCode =
  | "event_too_large"
  | "invalid_event"
  | "invalid_start"
  | "invalid_item"
  | "inactive_surface"
  | "stale_revision"
  | "out_of_range"
  | "unknown_node"
  | "replacement_id_mismatch"
  | "duplicate_id"
  | "too_many_items"

export class SurfaceError extends Error {
  readonly code: SurfaceErrorCode

  constructor(code: SurfaceErrorCode, message: string) {
    super(message)
    this.name = "SurfaceError"
    this.code = code
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export type ConflictPolicy = "strict" | "drop-stale" | "resync"

export type ResyncReason =
  | "revision_gap"
  | "stale_revision"
  | "terminal_mismatch"
  | "inactive_surface"
  | "unknown_node"
  | "out_of_range"
  | "duplicate_id"
  | "replacement_id_mismatch"
  | "invalid_event"
  | "event_too_large"
  | "too_many_items"
  | "invalid_item"
  | "invalid_start"
  | "surface_failed"
  | "snapshot_reset"

export type RenderMetrics = Readonly<{
  surfaceId: string
  revision: number
  mode: "delta" | "full" | "fallback"
  changedNodes: number
  rerenderedNodes: number
  untouchedNodes: number
  createdNodes: number
  updatedNodes: number
  removedNodes: number
  movedNodes: number
  focusPreserved: boolean
  selectionPreserved: boolean
  composingPreserved: boolean
  activeListeners: number
}>

export type ApplyDiagnostic = Readonly<{
  surfaceId: string | null
  eventType: string | null
  outcome: "applied" | "dropped" | "rejected" | "resync_required" | "resynced"
  revision: number | null
  changedNodes: number
  rejectionCategory: SurfaceErrorCode | null
  resyncReason: ResyncReason | null
  eventIndex?: number
}>

export type ReplayCheckpoint = Readonly<{
  resyncRequired: boolean
  resyncReason: ResyncReason | null
}>

export type SurfaceObserverEvent =
  | Readonly<{ type: "apply"; diagnostic: ApplyDiagnostic }>
  | Readonly<{ type: "render"; metrics: RenderMetrics }>

export type SurfaceObserverStats = Readonly<{
  applyCount: number
  appliedEvents: number
  droppedEvents: number
  rejectedEvents: number
  resyncRequests: number
  resyncCompletions: number
  totalChangedNodes: number
  lastChangedNodes: number
  renderCount: number
  deltaRenders: number
  fullRenders: number
  fallbackRenders: number
  totalRerenderedNodes: number
  lastRerenderedNodes: number
  lastUntouchedNodes: number
  lastRejectionCategory: SurfaceErrorCode | null
  rejectionsByCategory: Readonly<Partial<Record<SurfaceErrorCode, number>>>
  lastResyncReason: ResyncReason | null
  lastRenderMetrics: RenderMetrics | null
  subscriberCount: number
}>

export type SurfaceObserver = {
  stats(): SurfaceObserverStats
  recordApply(diag: ApplyDiagnostic): void
  recordRender(metrics: RenderMetrics): void
  subscribe(listener: (event: SurfaceObserverEvent) => void): () => void
  reset(): void
}

export function classifyResyncReason(
  code: SurfaceErrorCode,
  context?: { baseRevision?: number; currentRevision?: number; terminal?: boolean },
): ResyncReason {
  if (code === "stale_revision") {
    if (context?.terminal) return "terminal_mismatch"
    if (
      context?.baseRevision !== undefined &&
      context?.currentRevision !== undefined &&
      context.baseRevision > context.currentRevision
    ) {
      return "revision_gap"
    }
    return "stale_revision"
  }
  return code
}

export function createSurfaceObserver(): SurfaceObserver {
  const subscribers = new Set<(event: SurfaceObserverEvent) => void>()
  let applyCount = 0
  let appliedEvents = 0
  let droppedEvents = 0
  let rejectedEvents = 0
  let resyncRequests = 0
  let resyncCompletions = 0
  let totalChangedNodes = 0
  let lastChangedNodes = 0
  let renderCount = 0
  let deltaRenders = 0
  let fullRenders = 0
  let fallbackRenders = 0
  let totalRerenderedNodes = 0
  let lastRerenderedNodes = 0
  let lastUntouchedNodes = 0
  let lastRejectionCategory: SurfaceErrorCode | null = null
  let rejectionsByCategory: Partial<Record<SurfaceErrorCode, number>> = {}
  let lastResyncReason: ResyncReason | null = null
  let lastRenderMetrics: RenderMetrics | null = null

  function notify(event: SurfaceObserverEvent): void {
    if (subscribers.size === 0) return
    const snapshot = [...subscribers]
    for (let i = 0; i < snapshot.length; i += 1) {
      try {
        snapshot[i](event)
      } catch {
        // Isolate observer callback failures from protocol state transitions.
      }
    }
  }

  return {
    stats(): SurfaceObserverStats {
      return {
        applyCount,
        appliedEvents,
        droppedEvents,
        rejectedEvents,
        resyncRequests,
        resyncCompletions,
        totalChangedNodes,
        lastChangedNodes,
        renderCount,
        deltaRenders,
        fullRenders,
        fallbackRenders,
        totalRerenderedNodes,
        lastRerenderedNodes,
        lastUntouchedNodes,
        lastRejectionCategory,
        rejectionsByCategory: { ...rejectionsByCategory },
        lastResyncReason,
        lastRenderMetrics,
        subscriberCount: subscribers.size,
      }
    },
    recordApply(diag: ApplyDiagnostic): void {
      applyCount += 1
      if (diag.outcome === "applied") {
        appliedEvents += 1
        totalChangedNodes += diag.changedNodes
        lastChangedNodes = diag.changedNodes
      } else if (diag.outcome === "resynced") {
        appliedEvents += 1
        resyncCompletions += 1
        totalChangedNodes += diag.changedNodes
        lastChangedNodes = diag.changedNodes
      } else if (diag.outcome === "dropped") {
        droppedEvents += 1
      } else if (diag.outcome === "rejected") {
        rejectedEvents += 1
      } else if (diag.outcome === "resync_required") {
        resyncRequests += 1
      }
      if (diag.rejectionCategory !== null) {
        lastRejectionCategory = diag.rejectionCategory
        rejectionsByCategory[diag.rejectionCategory] =
          (rejectionsByCategory[diag.rejectionCategory] ?? 0) + 1
      }
      if (diag.resyncReason !== null) {
        lastResyncReason = diag.resyncReason
      }
      notify({ type: "apply", diagnostic: diag })
    },
    recordRender(metrics: RenderMetrics): void {
      renderCount += 1
      if (metrics.mode === "delta") deltaRenders += 1
      else if (metrics.mode === "full") fullRenders += 1
      else fallbackRenders += 1
      totalRerenderedNodes += metrics.rerenderedNodes
      lastRerenderedNodes = metrics.rerenderedNodes
      lastUntouchedNodes = metrics.untouchedNodes
      lastRenderMetrics = metrics
      notify({ type: "render", metrics })
    },
    subscribe(listener: (event: SurfaceObserverEvent) => void): () => void {
      subscribers.add(listener)
      let active = true
      return () => {
        if (!active) return
        active = false
        subscribers.delete(listener)
      }
    },
    reset(): void {
      applyCount = 0
      appliedEvents = 0
      droppedEvents = 0
      rejectedEvents = 0
      resyncRequests = 0
      resyncCompletions = 0
      totalChangedNodes = 0
      lastChangedNodes = 0
      renderCount = 0
      deltaRenders = 0
      fullRenders = 0
      fallbackRenders = 0
      totalRerenderedNodes = 0
      lastRerenderedNodes = 0
      lastUntouchedNodes = 0
      lastRejectionCategory = null
      rejectionsByCategory = {}
      lastResyncReason = null
      lastRenderMetrics = null
    },
  }
}

export type ApplyOptions = ParseSurfaceEventOptions & {
  immutable?: boolean
  observer?: SurfaceObserver
}

export type DraftScope = {
  forSurface: (surfaceId: string) => Map<string, string>
  clear: (surfaceId?: string) => void
}

/** Host helper to scope user input drafts cleanly per surfaceId. */
export function createDraftScope(): DraftScope {
  const scopes = new Map<string, Map<string, string>>()
  return {
    forSurface(surfaceId: string): Map<string, string> {
      let map = scopes.get(surfaceId)
      if (!map) {
        map = new Map<string, string>()
        scopes.set(surfaceId, map)
      }
      return map
    },
    clear(surfaceId?: string): void {
      if (surfaceId === undefined) scopes.clear()
      else scopes.delete(surfaceId)
    },
  }
}

export type RenderKeyedOptions = {
  onSelect?: (id: string) => void
  /** Optional host-owned session set. Claim each (surface ID, button ID) once,
   * before onSelect, including across remounts. Not authorization or durable dedup. */
  actionKeys?: Set<string>
  drafts?: Map<string, string>
  onDraft?: (id: string, value: string) => void
  draftKey?: (surfaceId: string, nodeId: string) => string
  onComposition?: (id: string, phase: "start" | "update" | "end", data: string) => void
  onMetrics?: (metrics: RenderMetrics) => void
  observer?: SurfaceObserver
}

export type RenderTextOptions = {
  drafts?: Map<string, string>
  draftKey?: (surfaceId: string, nodeId: string) => string
}

export type ReplayOptions = ApplyOptions & {
  initialState?: State
  maxSnapshots?: number
  conflictPolicy?: ConflictPolicy
  checkpoint?: ReplayCheckpoint
  onConflict?: (diag: ApplyDiagnostic) => void
}

export type ReplayResult = {
  snapshots: readonly State[]
  final: State
  checkpoint?: ReplayCheckpoint
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function parseFieldOptions(rawOptions: unknown, freeze: boolean): FieldOption[] {
  if (!Array.isArray(rawOptions) || rawOptions.length > GENUI_MAX_OPTIONS) {
    throw new SurfaceError("invalid_item", "Invalid field options")
  }
  const len = rawOptions.length
  const out = new Array<FieldOption>(len)
  const seen = len > 1 ? new Set<string>() : undefined
  for (let i = 0; i < len; i += 1) {
    const rawOpt = rawOptions[i]
    if (!isPlainRecord(rawOpt)) {
      throw new SurfaceError("invalid_item", "Invalid field option")
    }
    let keyCount = 0
    let hasDisabled = false
    for (const key in rawOpt) {
      if (!Object.hasOwn(rawOpt, key)) continue
      if (key === "disabled") {
        hasDisabled = true
      } else if (key !== "value" && key !== "label") {
        throw new SurfaceError("invalid_item", "Invalid field option key")
      }
      keyCount += 1
    }
    const expectedKeys = hasDisabled ? 3 : 2
    if (
      keyCount !== expectedKeys ||
      typeof rawOpt.value !== "string" ||
      rawOpt.value.length > GENUI_MAX_TEXT_LENGTH ||
      typeof rawOpt.label !== "string" ||
      rawOpt.label.length > GENUI_MAX_TEXT_LENGTH ||
      (hasDisabled && typeof rawOpt.disabled !== "boolean")
    ) {
      throw new SurfaceError("invalid_item", "Invalid field option")
    }
    if (seen) {
      if (seen.has(rawOpt.value)) {
        throw new SurfaceError("invalid_item", `Duplicate option value: ${rawOpt.value}`)
      }
      seen.add(rawOpt.value)
    }
    const opt: FieldOption = hasDisabled
      ? { value: rawOpt.value, label: rawOpt.label, disabled: rawOpt.disabled as boolean }
      : { value: rawOpt.value, label: rawOpt.label }
    out[i] = freeze ? Object.freeze(opt) : opt
  }
  return out
}

function parseItem(raw: unknown, transition?: Transition, freeze = false): Item {
  if (!isPlainRecord(raw) || !isNodeId(raw.id) || typeof raw.type !== "string") {
    throw new SurfaceError("invalid_item", "Invalid item")
  }

  const rawTransition = raw.transition
  if (rawTransition !== undefined && !isTransition(rawTransition)) {
    throw new SurfaceError("invalid_item", "Invalid transition")
  }
  const hint = transition ?? rawTransition
  const type = raw.type
  if (type === "heading" || type === "text" || type === "button") {
    if (typeof raw.text !== "string" || raw.text.length > GENUI_MAX_TEXT_LENGTH) {
      throw new SurfaceError("invalid_item", "Invalid item")
    }
    const expected = rawTransition !== undefined ? 4 : 3
    let keyCount = 0
    for (const _ in raw) keyCount += 1
    if (keyCount !== expected || !Object.hasOwn(raw, "text")) {
      throw new SurfaceError("invalid_item", "Invalid item")
    }
    const item: TextItem = { id: raw.id, type, text: raw.text }
    if (hint !== undefined) item.transition = hint
    return freeze ? Object.freeze(item) : item
  }

  if (type === "field") {
    for (const key in raw) {
      if (!Object.hasOwn(raw, key)) continue
      if (
        key !== "id" &&
        key !== "type" &&
        key !== "label" &&
        key !== "value" &&
        key !== "transition" &&
        key !== "placeholder" &&
        key !== "options"
      ) {
        throw new SurfaceError("invalid_item", "Invalid field item")
      }
    }
    if (typeof raw.label !== "string" || raw.label.length > GENUI_MAX_TEXT_LENGTH) {
      throw new SurfaceError("invalid_item", "Invalid field label")
    }
    if (
      raw.value !== undefined &&
      (typeof raw.value !== "string" || raw.value.length > GENUI_MAX_TEXT_LENGTH)
    ) {
      throw new SurfaceError("invalid_item", "Invalid field value")
    }
    if (
      raw.placeholder !== undefined &&
      (typeof raw.placeholder !== "string" || raw.placeholder.length > GENUI_MAX_TEXT_LENGTH)
    ) {
      throw new SurfaceError("invalid_item", "Invalid field placeholder")
    }
    let parsedOptions: FieldOption[] | undefined
    if (Object.hasOwn(raw, "options")) {
      parsedOptions = parseFieldOptions(raw.options, freeze)
    }
    const field: FieldItem = { id: raw.id, type: "field", label: raw.label }
    if (hint !== undefined) field.transition = hint
    if (raw.value !== undefined) field.value = raw.value
    if (raw.placeholder !== undefined) field.placeholder = raw.placeholder
    if (parsedOptions !== undefined) {
      field.options = freeze ? Object.freeze(parsedOptions) : parsedOptions
    }
    return freeze ? Object.freeze(field) : field
  }

  throw new SurfaceError("invalid_item", `Unsupported item type: ${type}`)
}

function copyItems(src: readonly Item[], frozen: boolean): Item[] {
  return frozen ? Array.from(src) : src.slice()
}

function cloneItem(item: Item, freeze = false): Item {
  if (item.type === "field") {
    const copy: FieldItem = { id: item.id, type: "field", label: item.label }
    if (item.transition !== undefined) copy.transition = item.transition
    if (item.value !== undefined) copy.value = item.value
    if (item.placeholder !== undefined) copy.placeholder = item.placeholder
    if (item.options !== undefined) {
      const len = item.options.length
      const opts = new Array<FieldOption>(len)
      for (let i = 0; i < len; i += 1) {
        const o = item.options[i]
        const opt: FieldOption =
          o.disabled !== undefined
            ? { value: o.value, label: o.label, disabled: o.disabled }
            : { value: o.value, label: o.label }
        opts[i] = freeze ? Object.freeze(opt) : opt
      }
      copy.options = freeze ? Object.freeze(opts) : opts
    }
    return freeze ? Object.freeze(copy) : copy
  }
  const copy: TextItem = { id: item.id, type: item.type, text: item.text }
  if (item.transition !== undefined) copy.transition = item.transition
  return freeze ? Object.freeze(copy) : copy
}

function optionsEqual(
  a: readonly FieldOption[] | undefined,
  b: readonly FieldOption[] | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const oa = a[i]
    const ob = b[i]
    if (
      oa.value !== ob.value ||
      oa.label !== ob.label ||
      (oa.disabled === true) !== (ob.disabled === true)
    ) {
      return false
    }
  }
  return true
}

// Tokens (not pointers to previous states) allow delta rendering without
// retaining an unbounded chain of snapshots. Replacements share the ID map.
// dirtyIndex: >= 0 single dirty index, -1 none, -2 multiple (in `dirty`), -3 not delta-eligible.
type Layout = {
  token: number
  surfaceId: string
  ids: string[]
  positions: Map<string, number>
  base: number
  frozen: boolean
  dirtyIndex: number
  dirty: number[] | undefined
}
let nextLayoutToken = 0
const layouts = new WeakMap<readonly Item[], Layout>()

function indexItems(surfaceId: string, items: readonly Item[], frozen = false): Layout {
  const len = items.length
  if (len > GENUI_MAX_ITEMS) {
    throw new SurfaceError("too_many_items", `Surface exceeds maximum of ${GENUI_MAX_ITEMS} items`)
  }
  const positions = new Map<string, number>()
  const ids: string[] = []
  for (let i = 0; i < len; i += 1) {
    const id = items[i].id
    if (id === surfaceId || positions.has(id)) {
      throw new SurfaceError("duplicate_id", `Duplicate node id: ${id}`)
    }
    positions.set(id, i)
    ids.push(id)
  }
  return {
    token: ++nextLayoutToken,
    surfaceId,
    ids,
    positions,
    base: 0,
    frozen,
    dirtyIndex: -3,
    dirty: undefined,
  }
}

// Item.id remains writable for legacy callers. Verify once per batch, not once
// per operation; immutable snapshots skip the linear scan in O(1).
function currentLayout(surfaceId: string, items: readonly Item[]): Layout {
  const layout = layouts.get(items)
  if (!layout || layout.surfaceId !== surfaceId) {
    return indexItems(surfaceId, items)
  }
  if (layout.frozen) return layout
  const len = items.length
  const ids = layout.ids
  if (ids.length !== len) {
    return indexItems(surfaceId, items)
  }
  for (let i = 0; i < len; i += 1) {
    if (ids[i] !== items[i].id) return indexItems(surfaceId, items)
  }
  return layout
}

let lastApplyChangedNodes = 0

function applyParsedEvent(
  previous: State | undefined,
  event: SurfaceEvent,
  freeze: boolean,
  trackChanged: boolean,
): State {
  const id = event.data.surfaceId

  if (event.type === "surface.started") {
    const root = event.data.root as Record<string, unknown>
    let rootKeysValid = true
    for (const key in root) {
      if (Object.hasOwn(root, key) && key !== "children" && key !== "id") {
        rootKeysValid = false
        break
      }
    }
    if (
      previous ||
      !rootKeysValid ||
      !Array.isArray(root.children) ||
      (root.id !== undefined && root.id !== id)
    ) {
      throw new SurfaceError("invalid_start", "Invalid start")
    }
    const rawChildren = root.children
    const len = rawChildren.length
    const items: Item[] = []
    for (let i = 0; i < len; i += 1) {
      items.push(parseItem(rawChildren[i], undefined, freeze))
    }
    const layout = indexItems(id, items, freeze)
    if (freeze) Object.freeze(items)
    layouts.set(items, layout)
    if (trackChanged) lastApplyChangedNodes = len
    const next: State = { id, revision: event.data.revision, status: "streaming", items }
    return freeze ? Object.freeze(next) : next
  }

  if (!previous || previous.id !== id || previous.status !== "streaming") {
    throw new SurfaceError("inactive_surface", "Inactive surface")
  }

  if (event.type === "surface.completed") {
    if (previous.revision !== event.data.revision) {
      throw new SurfaceError("stale_revision", "Stale terminal event")
    }
    let items: readonly Item[] = previous.items
    if (freeze && !layouts.get(previous.items)?.frozen) {
      const cloned = new Array<Item>(previous.items.length)
      for (let i = 0; i < previous.items.length; i += 1) {
        cloned[i] = cloneItem(previous.items[i], true)
      }
      const layout = indexItems(id, cloned, true)
      Object.freeze(cloned)
      layouts.set(cloned, layout)
      items = cloned
    }
    if (trackChanged) lastApplyChangedNodes = 0
    const next: State =
      previous.error !== undefined
        ? { id: previous.id, revision: previous.revision, status: "completed", items, error: previous.error }
        : { id: previous.id, revision: previous.revision, status: "completed", items }
    return freeze ? Object.freeze(next) : next
  }

  if (event.type === "surface.failed") {
    if (previous.revision !== event.data.revision) {
      throw new SurfaceError("stale_revision", "Stale terminal event")
    }
    let items: readonly Item[] = previous.items
    if (freeze && !layouts.get(previous.items)?.frozen) {
      const cloned = new Array<Item>(previous.items.length)
      for (let i = 0; i < previous.items.length; i += 1) {
        cloned[i] = cloneItem(previous.items[i], true)
      }
      const layout = indexItems(id, cloned, true)
      Object.freeze(cloned)
      layouts.set(cloned, layout)
      items = cloned
    }
    const error: SurfaceFailure = freeze
      ? Object.freeze({ code: event.data.error.code, message: event.data.error.message })
      : { code: event.data.error.code, message: event.data.error.message }
    if (trackChanged) lastApplyChangedNodes = 0
    const next: State = { id: previous.id, revision: previous.revision, status: "failed", items, error }
    return freeze ? Object.freeze(next) : next
  }

  if (event.data.baseRevision !== previous.revision) {
    throw new SurfaceError("stale_revision", "Stale patch")
  }

  const prior = currentLayout(id, previous.items)
  const upgradedFromWritable = freeze && !prior.frozen
  const items = upgradedFromWritable
    ? previous.items.map((item) => cloneItem(item, true))
    : copyItems(previous.items, prior.frozen)

  const patch = event.data.patch
  const patchLen = patch.length

  if (patchLen === 1 && patch[0].op === "replace") {
    const op = patch[0]
    const i = prior.positions.get(op.nodeId)
    if (i === undefined) {
      throw new SurfaceError("unknown_node", `Unknown node: ${op.nodeId}`)
    }
    const nextItem = parseItem(op.node, op.transition, freeze)
    if (nextItem.id !== op.nodeId) {
      throw new SurfaceError(
        "replacement_id_mismatch",
        `Replacement node id "${nextItem.id}" does not match target "${op.nodeId}"`,
      )
    }
    const prevItem = items[i]
    const sameKind =
      !upgradedFromWritable &&
      prevItem.type === nextItem.type &&
      (prevItem.type !== "field" ||
        nextItem.type !== "field" ||
        (prevItem.options !== undefined) === (nextItem.options !== undefined))
    items[i] = nextItem
    if (freeze) Object.freeze(items)
    layouts.set(items, {
      token: ++nextLayoutToken,
      surfaceId: prior.surfaceId,
      ids: prior.ids,
      positions: prior.positions,
      base: upgradedFromWritable ? 0 : prior.token,
      frozen: freeze,
      dirtyIndex: sameKind ? i : -3,
      dirty: undefined,
    })
    if (trackChanged) lastApplyChangedNodes = 1
    const next: State = {
      id: previous.id,
      revision: event.data.nextRevision,
      status: "streaming",
      items,
    }
    return freeze ? Object.freeze(next) : next
  }

  let layout: Layout = {
    token: ++nextLayoutToken,
    surfaceId: prior.surfaceId,
    ids: prior.ids,
    positions: prior.positions,
    base: upgradedFromWritable ? 0 : prior.token,
    frozen: freeze,
    dirtyIndex: upgradedFromWritable ? -3 : -1,
    dirty: undefined,
  }

  const changedIds = trackChanged && patchLen > 1 ? new Set<string>() : undefined

  for (let p = 0; p < patchLen; p += 1) {
    const op = patch[p]
    if (op.op === "insert") {
      if (op.parentId !== id || op.index < 0 || op.index > items.length) {
        throw new SurfaceError("out_of_range", "Invalid insertion")
      }
      const inserted = parseItem(op.node, op.transition, freeze)
      items.splice(op.index, 0, inserted)
      layout = indexItems(id, items, freeze)
      if (changedIds) changedIds.add(inserted.id)
    } else {
      const i = layout.positions.get(op.nodeId)
      if (i === undefined) {
        throw new SurfaceError("unknown_node", `Unknown node: ${op.nodeId}`)
      }
      if (op.op === "remove") {
        items.splice(i, 1)
        layout = indexItems(id, items, freeze)
        if (changedIds) changedIds.add(op.nodeId)
      } else {
        const nextItem = parseItem(op.node, op.transition, freeze)
        if (nextItem.id !== op.nodeId) {
          throw new SurfaceError(
            "replacement_id_mismatch",
            `Replacement node id "${nextItem.id}" does not match target "${op.nodeId}"`,
          )
        }
        const prevItem = items[i]
        if (layout.dirtyIndex !== -3) {
          const sameKind =
            prevItem.type === nextItem.type &&
            (prevItem.type !== "field" ||
              nextItem.type !== "field" ||
              (prevItem.options !== undefined) === (nextItem.options !== undefined))
          if (!sameKind) {
            layout.dirtyIndex = -3
            layout.dirty = undefined
          } else if (layout.dirtyIndex === -1) {
            layout.dirtyIndex = i
          } else if (layout.dirtyIndex === i) {
            // Same index replaced twice in one batch; still single dirty index.
          } else if (layout.dirtyIndex >= 0) {
            layout.dirty = [layout.dirtyIndex, i]
            layout.dirtyIndex = -2
          } else if (!layout.dirty!.includes(i)) {
            layout.dirty!.push(i)
          }
        }
        items[i] = nextItem
        if (changedIds) changedIds.add(op.nodeId)
      }
    }
  }

  if (freeze) Object.freeze(items)
  layouts.set(items, layout)
  if (trackChanged) {
    lastApplyChangedNodes = changedIds ? changedIds.size : patchLen
  }

  const next: State = {
    id: previous.id,
    revision: event.data.nextRevision,
    status: "streaming",
    items,
  }
  return freeze ? Object.freeze(next) : next
}

function eventContextForError(
  previous: State | undefined,
  event: SurfaceEvent | undefined,
): {
  surfaceId: string | null
  eventType: string | null
  revision: number | null
  baseRevision?: number
  currentRevision?: number
  terminal?: boolean
} {
  if (!event) {
    return {
      surfaceId: previous?.id ?? null,
      eventType: null,
      revision: previous?.revision ?? null,
      currentRevision: previous?.revision,
    }
  }
  const surfaceId = event.data.surfaceId
  const eventType = event.type
  if (event.type === "surface.updated") {
    return {
      surfaceId,
      eventType,
      revision: event.data.nextRevision,
      baseRevision: event.data.baseRevision,
      currentRevision: previous?.revision,
      terminal: false,
    }
  }
  const terminal = event.type === "surface.completed" || event.type === "surface.failed"
  return {
    surfaceId,
    eventType,
    revision: event.data.revision,
    baseRevision: event.data.revision,
    currentRevision: previous?.revision,
    terminal,
  }
}

/** Apply a complete event atomically. One root list per surface. */
export function apply(
  previous: State | undefined,
  raw: unknown,
  options?: ApplyOptions,
): State {
  const observer = options?.observer
  const parsed = parseSurfaceEventResult(raw, options)
  if (!parsed.ok) {
    const err = new SurfaceError(parsed.code, parsed.message)
    if (observer) {
      observer.recordApply({
        surfaceId: previous?.id ?? null,
        eventType: null,
        outcome: "rejected",
        revision: previous?.revision ?? null,
        changedNodes: 0,
        rejectionCategory: err.code,
        resyncReason: classifyResyncReason(err.code),
      })
    }
    throw err
  }

  const event = parsed.event
  const freeze = options?.immutable === true
  if (!observer) {
    return applyParsedEvent(previous, event, freeze, false)
  }

  let next: State
  try {
    next = applyParsedEvent(previous, event, freeze, true)
  } catch (err) {
    if (err instanceof SurfaceError) {
      const ctx = eventContextForError(previous, event)
      observer.recordApply({
        surfaceId: ctx.surfaceId,
        eventType: ctx.eventType,
        outcome: "rejected",
        revision: ctx.revision,
        changedNodes: 0,
        rejectionCategory: err.code,
        resyncReason: classifyResyncReason(err.code, ctx),
      })
    }
    throw err
  }
  observer.recordApply({
    surfaceId: next.id,
    eventType: event.type,
    outcome: "applied",
    revision: next.revision,
    changedNodes: lastApplyChangedNodes,
    rejectionCategory: null,
    resyncReason: event.type === "surface.failed" ? "surface_failed" : null,
  })
  return next
}

/** Pure state selector. Supply the complete set of item dependencies for
 * cross-revision reuse; otherwise only repeated reads of one state are cached. */
export function createSelector<T>(selector: (state: State) => T, itemIds?: readonly string[]): (state: State) => T {
  const ids = itemIds?.slice()
  let previous: State | undefined, result: T
  function item(state: State, id: string): Item | undefined {
    const layout = layouts.get(state.items)
    if (!layout) return state.items.find((candidate) => candidate.id === id)
    const i = layout.positions.get(id)
    return i === undefined ? undefined : state.items[i]
  }
  return (state) => {
    if (previous === state) return result
    const last = previous
    if (!last || !ids || last.id !== state.id || last.status !== state.status || last.error !== state.error ||
        ids.some((id) => item(last, id) !== item(state, id))) result = selector(state)
    previous = state
    return result
  }
}

export type HistoryBuffer = {
  readonly size: number
  push(state: State): void
  current(): State | undefined
  back(): State | undefined
  forward(): State | undefined
  jumpToRevision(revision: number): State | undefined
  snapshots(): readonly State[]
}

function sameItem(a: Item, b: Item): boolean {
  if (a === b) return true
  if (a.id !== b.id || a.type !== b.type || a.transition !== b.transition) return false
  return a.type === "field" && b.type === "field"
    ? a.label === b.label && a.value === b.value && a.placeholder === b.placeholder && optionsEqual(a.options, b.options)
    : a.type !== "field" && b.type !== "field" && a.text === b.text
}

/** A bounded single-surface timeline. Repeating the current streaming snapshot
 * is a no-op. Terminal events share its revision; jump selects the latest entry. */
export function createHistoryBuffer({ maxSnapshots = 128 }: { maxSnapshots?: number } = {}): HistoryBuffer {
  if (!Number.isSafeInteger(maxSnapshots) || maxSnapshots < 1) throw new RangeError("Invalid maxSnapshots")
  const slots: (State | undefined)[] = []
  const latest = new Map<number, number>()
  let first = 0, end = 0, cursor = -1
  const at = (position: number) => slots[position % maxSnapshots]
  return {
    get size() { return end - first },
    current: () => at(cursor),
    back: () => cursor > first ? at(--cursor) : undefined,
    forward: () => cursor + 1 < end ? at(++cursor) : undefined,
    jumpToRevision(revision) {
      const position = latest.get(revision)
      if (position === undefined) return undefined
      cursor = position
      return at(cursor)
    },
    snapshots: () => Array.from({ length: end - first }, (_, i) => at(first + i)!),
    push(state) {
      const current = at(cursor)
      if (current && (current.id !== state.id || current.revision > state.revision)) {
        throw new RangeError("History requires one surface with nondecreasing revisions")
      }
      // Ignore reconnect duplicates before discarding forward history. A distinct
      // edit at the same revision is not a duplicate, nor is completion/failure.
      if (current?.status === "streaming" && state.status === "streaming" &&
          current.revision === state.revision && current.items.length === state.items.length &&
          current.items.every((item, i) => sameItem(item, state.items[i]))) return
      // A push after undo discards the abandoned branch and its references.
      while (end > cursor + 1) {
        end--
        latest.delete(at(end)!.revision)
        slots[end % maxSnapshots] = undefined
      }
      if (current) latest.set(current.revision, cursor)
      if (end - first === maxSnapshots) {
        const revision = at(first)!.revision
        if (latest.get(revision) === first) latest.delete(revision)
        first++
      }
      cursor = end++
      slots[cursor % maxSnapshots] = state
      latest.set(state.revision, cursor)
    },
  }
}

function isStaleForState(state: State, event: SurfaceEvent): boolean {
  if (event.data.surfaceId !== state.id) return false
  if (event.type === "surface.updated") {
    return event.data.nextRevision <= state.revision || event.data.baseRevision < state.revision
  }
  if (event.type === "surface.completed" || event.type === "surface.failed") {
    return (
      event.data.revision < state.revision ||
      (state.status !== "streaming" && event.data.revision <= state.revision)
    )
  }
  return event.type === "surface.started" && event.data.revision <= state.revision
}

/** Replay a sequence of surface events, capturing a snapshot after each applied event. */
export function replay(events: Iterable<unknown>, options?: ReplayOptions): ReplayResult {
  const maxSnapshots = options?.maxSnapshots
  if (maxSnapshots !== undefined && (!Number.isSafeInteger(maxSnapshots) || maxSnapshots < 1)) {
    throw new RangeError("Invalid maxSnapshots")
  }
  const policy: ConflictPolicy = options?.conflictPolicy ?? "strict"
  const observer = options?.observer
  const onConflict = options?.onConflict
  const freeze = options?.immutable === true
  const trackChanged = observer !== undefined || onConflict !== undefined
  let state: State | undefined = options?.initialState
  const ring: State[] | undefined = maxSnapshots === undefined ? undefined : []
  let ringHead = 0
  let ringCount = 0
  const snapshots: State[] = []
  let resyncRequired = policy === "resync" && options?.checkpoint?.resyncRequired === true
  let pendingResyncReason: ResyncReason | null = resyncRequired
    ? (options?.checkpoint?.resyncReason ?? null)
    : null
  let resyncSurfaceId: string | null = state?.id ?? null

  function recordSnapshot(next: State): void {
    if (ring !== undefined && maxSnapshots !== undefined) {
      if (ringCount < maxSnapshots) {
        ring.push(next)
        ringCount += 1
      } else {
        ring[ringHead] = next
        ringHead = (ringHead + 1) % maxSnapshots
      }
    } else {
      snapshots.push(next)
    }
  }

  function readSnapshots(): State[] {
    if (ring === undefined || maxSnapshots === undefined) return snapshots
    if (ringCount < maxSnapshots || ringHead === 0) return ring.slice()
    const out: State[] = []
    for (let i = 0; i < ringCount; i += 1) {
      out.push(ring[(ringHead + i) % maxSnapshots])
    }
    return out
  }

  let eventIndex = -1
  for (const raw of events) {
    eventIndex += 1
    const parsed = parseSurfaceEventResult(raw, options)
    if (!parsed.ok) {
      const err = new SurfaceError(parsed.code, parsed.message)
      const reason = classifyResyncReason(err.code)
      if (policy === "resync") {
        const alreadyResync = resyncRequired
        resyncRequired = true
        if (!alreadyResync || pendingResyncReason === null) {
          pendingResyncReason = reason
        }
        const diag: ApplyDiagnostic = {
          surfaceId: state?.id ?? resyncSurfaceId,
          eventType: null,
          outcome: alreadyResync ? "dropped" : "resync_required",
          revision: state?.revision ?? null,
          changedNodes: 0,
          rejectionCategory: err.code,
          resyncReason: reason,
          eventIndex,
        }
        observer?.recordApply(diag)
        onConflict?.(diag)
        continue
      }
      const diag: ApplyDiagnostic = {
        surfaceId: state?.id ?? null,
        eventType: null,
        outcome: "rejected",
        revision: state?.revision ?? null,
        changedNodes: 0,
        rejectionCategory: err.code,
        resyncReason: reason,
        eventIndex,
      }
      observer?.recordApply(diag)
      onConflict?.(diag)
      throw err
    }

    const event = parsed.event

    if (policy === "resync" && resyncRequired) {
      if (
        event.type === "surface.started" &&
        (resyncSurfaceId === null || event.data.surfaceId === resyncSurfaceId)
      ) {
        let next: State | undefined
        let startErr: SurfaceError | undefined
        try {
          next = applyParsedEvent(undefined, event, freeze, trackChanged)
        } catch (err) {
          if (err instanceof SurfaceError) startErr = err
          else throw err
        }
        if (startErr !== undefined) {
          const ctx = eventContextForError(state, event)
          const reason = classifyResyncReason(startErr.code, ctx)
          pendingResyncReason = reason
          const diag: ApplyDiagnostic = {
            surfaceId: ctx.surfaceId,
            eventType: ctx.eventType,
            outcome: "resync_required",
            revision: state?.revision ?? null,
            changedNodes: 0,
            rejectionCategory: startErr.code,
            resyncReason: reason,
            eventIndex,
          }
          observer?.recordApply(diag)
          onConflict?.(diag)
        } else {
          state = next!
          resyncRequired = false
          pendingResyncReason = null
          resyncSurfaceId = next!.id
          recordSnapshot(next!)
          if (trackChanged) {
            const diag: ApplyDiagnostic = {
              surfaceId: next!.id,
              eventType: "surface.started",
              outcome: "resynced",
              revision: next!.revision,
              changedNodes: lastApplyChangedNodes,
              rejectionCategory: null,
              resyncReason: "snapshot_reset",
              eventIndex,
            }
            observer?.recordApply(diag)
            onConflict?.(diag)
          }
        }
      } else {
        const diag: ApplyDiagnostic = {
          surfaceId: event.data.surfaceId,
          eventType: event.type,
          outcome: "dropped",
          revision: state?.revision ?? null,
          changedNodes: 0,
          rejectionCategory: null,
          resyncReason: null,
          eventIndex,
        }
        observer?.recordApply(diag)
        onConflict?.(diag)
      }
      continue
    }

    if (policy === "drop-stale" || policy === "resync") {
      if (
        policy === "resync" &&
        state !== undefined &&
        event.type === "surface.started" &&
        event.data.surfaceId === state.id &&
        (state.status === "failed" || event.data.revision > state.revision)
      ) {
        let next: State | undefined
        let startErr: SurfaceError | undefined
        try {
          next = applyParsedEvent(undefined, event, freeze, trackChanged)
        } catch (err) {
          if (err instanceof SurfaceError) startErr = err
          else throw err
        }
        if (startErr !== undefined) {
          resyncRequired = true
          const ctx = eventContextForError(state, event)
          const reason = classifyResyncReason(startErr.code, ctx)
          pendingResyncReason = reason
          const diag: ApplyDiagnostic = {
            surfaceId: ctx.surfaceId,
            eventType: ctx.eventType,
            outcome: "resync_required",
            revision: state.revision,
            changedNodes: 0,
            rejectionCategory: startErr.code,
            resyncReason: reason,
            eventIndex,
          }
          observer?.recordApply(diag)
          onConflict?.(diag)
        } else {
          state = next!
          pendingResyncReason = null
          resyncSurfaceId = next!.id
          recordSnapshot(next!)
          if (trackChanged) {
            const diag: ApplyDiagnostic = {
              surfaceId: next!.id,
              eventType: "surface.started",
              outcome: "resynced",
              revision: next!.revision,
              changedNodes: lastApplyChangedNodes,
              rejectionCategory: null,
              resyncReason: "snapshot_reset",
              eventIndex,
            }
            observer?.recordApply(diag)
            onConflict?.(diag)
          }
        }
        continue
      }

      if (state !== undefined && isStaleForState(state, event)) {
        const diag: ApplyDiagnostic = {
          surfaceId: event.data.surfaceId,
          eventType: event.type,
          outcome: "dropped",
          revision: state.revision,
          changedNodes: 0,
          rejectionCategory: "stale_revision",
          resyncReason: "stale_revision",
          eventIndex,
        }
        observer?.recordApply(diag)
        onConflict?.(diag)
        continue
      }
    }

    let next: State | undefined
    let applyErr: SurfaceError | undefined
    try {
      next = applyParsedEvent(state, event, freeze, trackChanged)
    } catch (err) {
      if (err instanceof SurfaceError) applyErr = err
      else throw err
    }
    if (applyErr !== undefined) {
      const ctx = eventContextForError(state, event)
      const reason = classifyResyncReason(applyErr.code, ctx)
      if (policy === "resync") {
        resyncRequired = true
        pendingResyncReason = reason
        if (resyncSurfaceId === null) resyncSurfaceId = event.data.surfaceId
        const diag: ApplyDiagnostic = {
          surfaceId: ctx.surfaceId,
          eventType: ctx.eventType,
          outcome: "resync_required",
          revision: state?.revision ?? null,
          changedNodes: 0,
          rejectionCategory: applyErr.code,
          resyncReason: reason,
          eventIndex,
        }
        observer?.recordApply(diag)
        onConflict?.(diag)
        continue
      }
      const diag: ApplyDiagnostic = {
        surfaceId: ctx.surfaceId,
        eventType: ctx.eventType,
        outcome: "rejected",
        revision: ctx.revision,
        changedNodes: 0,
        rejectionCategory: applyErr.code,
        resyncReason: reason,
        eventIndex,
      }
      observer?.recordApply(diag)
      onConflict?.(diag)
      throw applyErr
    }

    state = next!
    resyncSurfaceId = next!.id
    recordSnapshot(next!)
    if (observer) {
      observer.recordApply({
        surfaceId: next!.id,
        eventType: event.type,
        outcome: "applied",
        revision: next!.revision,
        changedNodes: lastApplyChangedNodes,
        rejectionCategory: null,
        resyncReason: event.type === "surface.failed" ? "surface_failed" : null,
        eventIndex,
      })
    }
  }

  if (!state) {
    throw new SurfaceError("invalid_start", "Cannot replay empty event sequence without initialState")
  }
  const finalSnapshots = readSnapshots()
  if (policy === "resync") {
    return {
      snapshots: finalSnapshots,
      final: state,
      checkpoint: {
        resyncRequired,
        resyncReason: resyncRequired ? pendingResyncReason : null,
      },
    }
  }
  return { snapshots: finalSnapshots, final: state }
}

type UnknownItemLike = {
  transition?: unknown
  id?: unknown
  type?: unknown
  text?: unknown
  label?: unknown
  value?: unknown
  placeholder?: unknown
  options?: unknown
}

function extractSafeOptions(raw: unknown): FieldOption[] {
  if (!Array.isArray(raw)) return []
  const out: FieldOption[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i]
    if (
      isPlainRecord(entry) &&
      typeof entry.value === "string" &&
      typeof entry.label === "string"
    ) {
      out.push(
        typeof entry.disabled === "boolean"
          ? { value: entry.value, label: entry.label, disabled: entry.disabled }
          : { value: entry.value, label: entry.label },
      )
    }
  }
  return out
}

function itemFallbackText(raw: UnknownItemLike): string {
  if (typeof raw.text === "string" && raw.text.length > 0) return raw.text
  if (typeof raw.label === "string") {
    if (typeof raw.value === "string" && raw.value.length > 0) {
      return `${raw.label}: ${raw.value}`
    }
    return raw.label
  }
  const kind = typeof raw.type === "string" && raw.type.length > 0 ? raw.type : "unknown"
  return `[${kind}]`
}

function failureAlertText(state: State): string {
  return state.error ? `${state.error.message} (${state.error.code})` : "Surface failed."
}

const defaultDraftKey = (_surfaceId: string, nodeId: string): string => nodeId

type ResolvedSelect = {
  value: string | undefined
  label: string | undefined
  draftValid: boolean
  enabledValues: Set<string>
  firstEnabled: string | undefined
}

function resolveSelectValue(
  options: readonly FieldOption[],
  serverValue: string | undefined,
  draftValue: string | undefined,
): ResolvedSelect {
  const enabledValues = new Set<string>()
  let firstEnabled: string | undefined = undefined
  let firstEnabledLabel: string | undefined = undefined
  let serverValid = false
  let serverLabel: string | undefined = undefined
  let draftValid = false
  let draftLabel: string | undefined = undefined

  for (let i = 0; i < options.length; i += 1) {
    const opt = options[i]
    if (opt.disabled === true) continue
    enabledValues.add(opt.value)
    if (firstEnabled === undefined) {
      firstEnabled = opt.value
      firstEnabledLabel = opt.label
    }
    if (serverValue !== undefined && opt.value === serverValue) {
      serverValid = true
      serverLabel = opt.label
    }
    if (draftValue !== undefined && opt.value === draftValue) {
      draftValid = true
      draftLabel = opt.label
    }
  }

  if (draftValid) {
    return { value: draftValue, label: draftLabel, draftValid: true, enabledValues, firstEnabled }
  }
  if (serverValid) {
    return { value: serverValue, label: serverLabel, draftValid: false, enabledValues, firstEnabled }
  }
  return { value: firstEnabled, label: firstEnabledLabel, draftValid: false, enabledValues, firstEnabled }
}

/** Render a surface state as plain text without requiring a DOM. */
export function renderText(state: State, options?: RenderTextOptions): string {
  const draftKey = options?.draftKey ?? defaultDraftKey
  const lines: string[] = []
  for (const rawNode of state.items as readonly UnknownItemLike[]) {
    const id = typeof rawNode.id === "string" ? rawNode.id : ""
    if (rawNode.type === "heading" && typeof rawNode.text === "string") {
      lines.push(`# ${rawNode.text}`)
    } else if (rawNode.type === "text" && typeof rawNode.text === "string") {
      lines.push(rawNode.text)
    } else if (rawNode.type === "button" && typeof rawNode.text === "string") {
      lines.push(state.status === "completed" ? `[${rawNode.text}]` : `[${rawNode.text}] (disabled)`)
    } else if (rawNode.type === "field" && typeof rawNode.label === "string") {
      const key = draftKey(state.id, id)
      const hasDraft = options?.drafts?.has(key) ?? false
      const draftValue = hasDraft ? options!.drafts!.get(key) : undefined
      const rawServerValue = typeof rawNode.value === "string" ? rawNode.value : undefined
      if (Array.isArray(rawNode.options)) {
        const opts = extractSafeOptions(rawNode.options)
        const optLabels: string[] = []
        for (let i = 0; i < opts.length; i += 1) optLabels.push(opts[i].label)
        const resolved = resolveSelectValue(opts, rawServerValue, draftValue)
        const suffix = optLabels.length > 0 ? ` [${optLabels.join(", ")}]` : ""
        if (resolved.label !== undefined && resolved.label.length > 0) {
          lines.push(`${rawNode.label}: ${resolved.label}${suffix}`)
        } else if (resolved.value !== undefined && resolved.value.length > 0) {
          lines.push(`${rawNode.label}: ${resolved.value}${suffix}`)
        } else if (typeof rawNode.placeholder === "string" && rawNode.placeholder.length > 0) {
          lines.push(`${rawNode.label}: (${rawNode.placeholder})${suffix}`)
        } else {
          lines.push(`${rawNode.label}:${suffix}`)
        }
      } else {
        const value = hasDraft ? draftValue! : (rawServerValue ?? "")
        if (value.length > 0) {
          lines.push(`${rawNode.label}: ${value}`)
        } else if (typeof rawNode.placeholder === "string" && rawNode.placeholder.length > 0) {
          lines.push(`${rawNode.label}: (${rawNode.placeholder})`)
        } else {
          lines.push(`${rawNode.label}:`)
        }
      }
    } else {
      lines.push(itemFallbackText(rawNode))
    }
  }
  if (state.status === "failed") {
    lines.push(`Error: ${failureAlertText(state)}`)
  }
  return lines.join("\n")
}

type FieldBinding = {
  controlKind: "input" | "select"
  surfaceId: string
  nodeId: string
  drafts?: Map<string, string>
  onDraft?: (id: string, value: string) => void
  onComposition?: (id: string, phase: "start" | "update" | "end", data: string) => void
  draftKey: (surfaceId: string, nodeId: string) => string
  dirty: boolean
  composing: boolean
  justEndedComposition: boolean
  lastEmittedValue: string | undefined
  selectedValue: string | undefined
  serverValue: string | undefined
  selectOptions?: readonly FieldOption[]
  labelEl: HTMLElement
  inputEl: HTMLInputElement | HTMLSelectElement
  optionMap?: Map<string, HTMLOptionElement>
  listenerCount: number
  onInput?: () => void
  onCompositionStart?: (ev?: unknown) => void
  onCompositionUpdate?: (ev?: unknown) => void
  onCompositionEnd?: (ev?: unknown) => void
  onChange?: () => void
  onBlur?: () => void
}

type ButtonBinding = {
  nodeId: string
  onSelect?: (id: string) => void
  actionKeys?: Set<string>
  actionKey?: string
  handler: () => void
}

const fieldBindings = new WeakMap<object, FieldBinding>()
const buttonBindings = new WeakMap<object, ButtonBinding>()

function setAttr(el: HTMLElement, name: string, value: string): boolean {
  if (typeof el.setAttribute !== "function") return false
  if (typeof el.getAttribute === "function" && el.getAttribute(name) === value) return false
  el.setAttribute(name, value)
  return true
}

function getAttr(el: HTMLElement, name: string): string | null {
  return typeof el.getAttribute === "function" ? el.getAttribute(name) : null
}

function getActiveElement(root: HTMLElement, doc: Document): unknown {
  if (typeof root.getRootNode === "function") {
    const rootNode = root.getRootNode() as { activeElement?: unknown } | null | undefined
    if (rootNode && rootNode.activeElement != null) return rootNode.activeElement
  }
  return (doc as { activeElement?: unknown }).activeElement
}

function isDescendantOrSelf(ancestor: HTMLElement, node: unknown): boolean {
  if (!node || typeof node !== "object") return false
  if (ancestor === node) return true
  if (typeof ancestor.contains === "function") {
    return ancestor.contains(node as Node)
  }
  let cur = (node as { parentNode?: unknown }).parentNode
  while (cur) {
    if (cur === ancestor) return true
    cur = (cur as { parentNode?: unknown }).parentNode
  }
  return false
}

function isImmediatelyBefore(
  root: HTMLElement,
  node: HTMLElement,
  ref: HTMLElement | null,
): boolean {
  const children = root.children
  const len = children.length
  if (ref === null) {
    return len > 0 && children[len - 1] === node
  }
  if ("previousElementSibling" in ref) {
    return (ref as Element).previousElementSibling === node
  }
  for (let k = 1; k < len; k += 1) {
    if (children[k] === ref) return children[k - 1] === node
  }
  return false
}

function canReconcileInPlace(root: HTMLElement): boolean {
  const candidate = root as unknown as {
    children?: ArrayLike<HTMLElement>
    insertBefore?: unknown
    removeChild?: unknown
  }
  return (
    typeof candidate.insertBefore === "function" &&
    typeof candidate.removeChild === "function" &&
    candidate.children != null &&
    typeof candidate.children.length === "number"
  )
}

function nodeRenderType(raw: UnknownItemLike): string {
  if (
    raw.type === "heading" ||
    raw.type === "text" ||
    raw.type === "button" ||
    raw.type === "field"
  ) {
    return raw.type
  }
  return "fallback"
}

function compositionData(ev: unknown): string {
  if (ev && typeof ev === "object" && typeof (ev as { data?: unknown }).data === "string") {
    return (ev as { data: string }).data
  }
  return ""
}

function getCurrentSelectValue(selectEl: HTMLSelectElement): string | undefined {
  if (typeof selectEl.selectedIndex === "number") {
    return selectEl.selectedIndex < 0 ? undefined : selectEl.value
  }
  return selectEl.value
}

function applySelectTarget(selectEl: HTMLSelectElement, targetValue: string | undefined): boolean {
  if (targetValue === undefined) {
    if (typeof selectEl.selectedIndex === "number") {
      if (selectEl.selectedIndex !== -1) {
        selectEl.selectedIndex = -1
        return true
      }
      return false
    }
    if (selectEl.value !== "") {
      selectEl.value = ""
      return true
    }
    return false
  }
  if (getCurrentSelectValue(selectEl) !== targetValue) {
    selectEl.value = targetValue
    return true
  }
  return false
}

function reconcileSelectOptions(
  doc: Document,
  selectEl: HTMLSelectElement,
  binding: FieldBinding,
  opts: readonly FieldOption[],
): boolean {
  let mutated = false
  const prevMap = binding.optionMap ?? new Map<string, HTMLOptionElement>()
  const nextMap = new Map<string, HTMLOptionElement>()
  const desiredOpts = new Array<HTMLOptionElement>(opts.length)
  const desiredSet = new Set<HTMLElement>()

  for (let i = 0; i < opts.length; i += 1) {
    const opt = opts[i]
    const disabled = opt.disabled === true
    let optEl = prevMap.get(opt.value)
    if (!optEl || optEl.parentNode !== selectEl) {
      optEl = doc.createElement("option") as HTMLOptionElement
      optEl.value = opt.value
      setAttr(optEl, "value", opt.value)
      optEl.textContent = opt.label
      optEl.disabled = disabled
      mutated = true
    } else {
      if (optEl.value !== opt.value) {
        optEl.value = opt.value
        mutated = true
      }
      if (setAttr(optEl, "value", opt.value)) mutated = true
      if (optEl.textContent !== opt.label) {
        optEl.textContent = opt.label
        mutated = true
      }
      if (optEl.disabled !== disabled) {
        optEl.disabled = disabled
        mutated = true
      }
    }
    nextMap.set(opt.value, optEl)
    desiredOpts[i] = optEl
    desiredSet.add(optEl)
  }

  const canReorder = canReconcileInPlace(selectEl)
  if (canReorder) {
    for (let i = selectEl.children.length - 1; i >= 0; i -= 1) {
      const child = selectEl.children[i] as HTMLElement
      if (!desiredSet.has(child)) {
        selectEl.removeChild(child)
        mutated = true
      }
    }
    for (let i = 0; i < desiredOpts.length; i += 1) {
      const target = desiredOpts[i]
      const current = selectEl.children[i] as HTMLElement | undefined
      if (current !== target) {
        selectEl.insertBefore(target, current ?? null)
        mutated = true
      }
    }
  } else if (typeof selectEl.appendChild === "function") {
    for (let i = 0; i < desiredOpts.length; i += 1) {
      if (desiredOpts[i].parentNode !== selectEl) {
        selectEl.appendChild(desiredOpts[i])
        mutated = true
      }
    }
  }

  binding.optionMap = nextMap
  return mutated
}

function syncSelectValue(
  selectEl: HTMLSelectElement,
  binding: FieldBinding,
  isFocused: boolean,
  hasDraft: boolean,
  draftValue: string | undefined,
  serverValue: string | undefined,
  drafts: Map<string, string> | undefined,
  key: string,
  opts: readonly FieldOption[],
  prevSelected: string | undefined,
  isInitial: boolean,
): boolean {
  const resolved = resolveSelectValue(opts, serverValue, hasDraft ? draftValue : undefined)
  const fallback = resolveSelectValue(opts, serverValue, undefined).value
  let targetValue: string | undefined

  if (isInitial) {
    if (hasDraft && draftValue !== undefined && !resolved.draftValid) {
      drafts?.delete(key)
    }
    targetValue = resolved.value
  } else if (hasDraft && draftValue !== undefined) {
    if (resolved.draftValid) {
      targetValue = resolved.value
    } else {
      // Previously selected option was removed or disabled; reconcile cleanly.
      drafts?.delete(key)
      binding.dirty = false
      targetValue = fallback
    }
  } else if (drafts !== undefined) {
    if (!isFocused) {
      binding.dirty = false
      targetValue = fallback
    } else if (prevSelected !== undefined && resolved.enabledValues.has(prevSelected)) {
      targetValue = prevSelected
    } else {
      binding.dirty = false
      targetValue = fallback
    }
  } else if (!isFocused && !binding.dirty) {
    targetValue = fallback
  } else if (prevSelected !== undefined && resolved.enabledValues.has(prevSelected)) {
    targetValue = prevSelected
  } else {
    binding.dirty = false
    targetValue = fallback
  }

  binding.selectedValue = targetValue
  return applySelectTarget(selectEl, targetValue)
}

let lastNodeMutated = false

function buildOrUpdateNode(
  root: HTMLElement,
  doc: Document,
  existing: HTMLElement | undefined,
  rawNode: UnknownItemLike,
  state: State,
  options: RenderKeyedOptions,
): HTMLElement {
  lastNodeMutated = existing === undefined
  const element = reconcileNode(root, doc, existing, rawNode, state, options)
  if (isTransition(rawNode.transition)) {
    if (setAttr(element, "data-transition", rawNode.transition)) lastNodeMutated = true
  } else if (existing && getAttr(element, "data-transition") !== null) {
    element.removeAttribute?.("data-transition")
    lastNodeMutated = true
  }
  return element
}

function reconcileNode(
  root: HTMLElement,
  doc: Document,
  existing: HTMLElement | undefined,
  rawNode: UnknownItemLike,
  state: State,
  options: RenderKeyedOptions,
): HTMLElement {
  const nodeId = typeof rawNode.id === "string" ? rawNode.id : ""
  const kind = nodeRenderType(rawNode)
  const draftKey = options.draftKey ?? defaultDraftKey

  if (kind === "button") {
    const button = (existing ?? doc.createElement("button")) as HTMLButtonElement
    if (setAttr(button, "data-surface-id", state.id)) lastNodeMutated = true
    if (setAttr(button, "data-node-id", nodeId)) lastNodeMutated = true
    if (setAttr(button, "data-node-type", "button")) lastNodeMutated = true
    if (button.type !== "button") {
      button.type = "button"
      lastNodeMutated = true
    }
    const text = typeof rawNode.text === "string" ? rawNode.text : ""
    if (button.textContent !== text) {
      button.textContent = text
      lastNodeMutated = true
    }
    const { actionKeys } = options
    const actionKey = actionKeys ? JSON.stringify([state.id, nodeId]) : undefined
    const nextDisabled =
      state.status !== "completed" || (actionKeys !== undefined && actionKeys.has(actionKey!))
    if (button.disabled !== nextDisabled) {
      button.disabled = nextDisabled
      lastNodeMutated = true
    }
    if (!nextDisabled && options.onSelect) {
      let btnBinding = buttonBindings.get(button)
      if (actionKeys) {
        if (
          !btnBinding ||
          btnBinding.actionKeys !== actionKeys ||
          btnBinding.actionKey !== actionKey ||
          button.onclick !== btnBinding.handler
        ) {
          const created: ButtonBinding = {
            nodeId,
            onSelect: options.onSelect,
            actionKeys,
            actionKey,
            handler: () => {
              if (button.onclick !== created.handler) return // stale handler after disposal or replay
              button.disabled = true
              button.onclick = null
              buttonBindings.delete(button)
              // Another mount may have claimed the key since the last render.
              if (actionKeys.has(actionKey!)) return
              actionKeys.add(actionKey!)
              created.onSelect?.(created.nodeId)
            },
          }
          buttonBindings.set(button, created)
          btnBinding = created
        } else {
          btnBinding.nodeId = nodeId
          btnBinding.onSelect = options.onSelect
        }
      } else if (!btnBinding || btnBinding.actionKeys !== undefined) {
        const created: ButtonBinding = {
          nodeId,
          onSelect: options.onSelect,
          handler: () => created.onSelect?.(created.nodeId),
        }
        buttonBindings.set(button, created)
        btnBinding = created
      } else {
        btnBinding.nodeId = nodeId
        btnBinding.onSelect = options.onSelect
      }
      if (button.onclick !== btnBinding.handler) {
        button.onclick = btnBinding.handler
        lastNodeMutated = true
      }
    } else if (button.onclick !== null) {
      button.onclick = null
      lastNodeMutated = true
    }
    return button
  }

  if (kind === "field") {
    const labelText = typeof rawNode.label === "string" ? rawNode.label : ""
    const rawServerValue = typeof rawNode.value === "string" ? rawNode.value : undefined
    const serverValue = rawServerValue ?? ""
    const placeholder = typeof rawNode.placeholder === "string" ? rawNode.placeholder : ""
    const isSelect = Array.isArray(rawNode.options)
    const desiredControl: "input" | "select" = isSelect ? "select" : "input"
    const key = draftKey(state.id, nodeId)
    const hasDraft = options.drafts?.has(key) ?? false
    const draftValue = hasDraft ? options.drafts!.get(key) : undefined

    let container = existing
    let binding = container ? fieldBindings.get(container) : undefined

    if (container && binding && binding.controlKind !== desiredControl) {
      release(container)
      container = undefined
      binding = undefined
      lastNodeMutated = true
    }

    if (!container || !binding) {
      lastNodeMutated = true
      container = doc.createElement("div")
      setAttr(container, "data-surface-id", state.id)
      setAttr(container, "data-node-id", nodeId)
      setAttr(container, "data-node-type", "field")
      setAttr(container, "data-field-control", desiredControl)
      const labelEl = doc.createElement("label")
      labelEl.textContent = labelText

      if (desiredControl === "select") {
        const selectEl = doc.createElement("select") as HTMLSelectElement
        setAttr(selectEl, "data-field-input", nodeId)
        setAttr(selectEl, "aria-label", labelText)
        if (typeof container.appendChild === "function") {
          container.appendChild(labelEl)
          container.appendChild(selectEl)
        }

        const opts = extractSafeOptions(rawNode.options)
        const canAddListener =
          typeof selectEl.addEventListener === "function" &&
          typeof selectEl.removeEventListener === "function"
        const createdBinding: FieldBinding = {
          controlKind: "select",
          surfaceId: state.id,
          nodeId,
          drafts: options.drafts,
          onDraft: options.onDraft,
          onComposition: options.onComposition,
          draftKey,
          dirty: false,
          composing: false,
          justEndedComposition: false,
          lastEmittedValue: undefined,
          selectedValue: undefined,
          serverValue: rawServerValue,
          selectOptions: opts,
          labelEl,
          inputEl: selectEl,
          optionMap: new Map(),
          listenerCount: canAddListener ? 2 : 1,
        }

        const onChange = () => {
          createdBinding.dirty = true
          const val = getCurrentSelectValue(selectEl)
          createdBinding.selectedValue = val
          const currentKey = createdBinding.draftKey(createdBinding.surfaceId, createdBinding.nodeId)
          if (val !== undefined) {
            createdBinding.drafts?.set(currentKey, val)
            createdBinding.onDraft?.(createdBinding.nodeId, val)
            createdBinding.lastEmittedValue = val
          } else {
            createdBinding.drafts?.delete(currentKey)
          }
        }
        const onBlur = () => {
          if (createdBinding.composing) return
          const currentKey = createdBinding.draftKey(createdBinding.surfaceId, createdBinding.nodeId)
          const stillHasDraft = createdBinding.drafts?.has(currentKey) ?? false
          if (stillHasDraft) return
          if (createdBinding.dirty && createdBinding.drafts === undefined) return
          createdBinding.dirty = false
          const resolved = resolveSelectValue(
            createdBinding.selectOptions ?? [],
            createdBinding.serverValue,
            undefined,
          )
          createdBinding.selectedValue = resolved.value
          applySelectTarget(selectEl, resolved.value)
        }
        createdBinding.onChange = onChange
        createdBinding.onBlur = onBlur

        if (canAddListener) {
          selectEl.addEventListener("change", onChange)
          selectEl.addEventListener("blur", onBlur)
        } else {
          selectEl.onchange = onChange
          selectEl.onblur = onBlur
        }

        reconcileSelectOptions(doc, selectEl, createdBinding, opts)
        syncSelectValue(
          selectEl,
          createdBinding,
          false,
          hasDraft,
          draftValue,
          rawServerValue,
          options.drafts,
          key,
          opts,
          undefined,
          true,
        )

        fieldBindings.set(container, createdBinding)
        return container
      }

      const inputEl = doc.createElement("input") as HTMLInputElement
      inputEl.type = "text"
      setAttr(inputEl, "data-field-input", nodeId)
      setAttr(inputEl, "aria-label", labelText)
      inputEl.placeholder = placeholder
      inputEl.value = hasDraft ? draftValue! : serverValue

      if (typeof container.appendChild === "function") {
        container.appendChild(labelEl)
        container.appendChild(inputEl)
      }

      const canAddListener =
        typeof inputEl.addEventListener === "function" &&
        typeof inputEl.removeEventListener === "function"

      const createdBinding: FieldBinding = {
        controlKind: "input",
        surfaceId: state.id,
        nodeId,
        drafts: options.drafts,
        onDraft: options.onDraft,
        onComposition: options.onComposition,
        draftKey,
        dirty: false,
        composing: false,
        justEndedComposition: false,
        lastEmittedValue: undefined,
        selectedValue: undefined,
        serverValue: rawServerValue,
        labelEl,
        inputEl,
        listenerCount: canAddListener ? 5 : 1,
      }

      const onInput = () => {
        createdBinding.dirty = true
        if (createdBinding.composing) {
          return
        }
        const val = inputEl.value
        if (createdBinding.justEndedComposition) {
          createdBinding.justEndedComposition = false
          if (val === createdBinding.lastEmittedValue) return
        }
        const currentKey = createdBinding.draftKey(createdBinding.surfaceId, createdBinding.nodeId)
        createdBinding.drafts?.set(currentKey, val)
        createdBinding.onDraft?.(createdBinding.nodeId, val)
        createdBinding.lastEmittedValue = val
      }

      const onCompositionStart = (ev?: unknown) => {
        createdBinding.composing = true
        createdBinding.justEndedComposition = false
        createdBinding.onComposition?.(createdBinding.nodeId, "start", compositionData(ev))
      }

      const onCompositionUpdate = (ev?: unknown) => {
        createdBinding.composing = true
        createdBinding.onComposition?.(createdBinding.nodeId, "update", compositionData(ev))
      }

      const onCompositionEnd = (ev?: unknown) => {
        createdBinding.composing = false
        createdBinding.dirty = true
        createdBinding.onComposition?.(createdBinding.nodeId, "end", compositionData(ev))
        const finalVal = inputEl.value
        const currentKey = createdBinding.draftKey(createdBinding.surfaceId, createdBinding.nodeId)
        createdBinding.drafts?.set(currentKey, finalVal)
        createdBinding.onDraft?.(createdBinding.nodeId, finalVal)
        createdBinding.lastEmittedValue = finalVal
        createdBinding.justEndedComposition = true
      }

      const onBlur = () => {
        if (createdBinding.composing) return
        const currentKey = createdBinding.draftKey(createdBinding.surfaceId, createdBinding.nodeId)
        const stillHasDraft = createdBinding.drafts?.has(currentKey) ?? false
        if (stillHasDraft) return
        if (createdBinding.dirty && createdBinding.drafts === undefined) return
        createdBinding.dirty = false
        const target = createdBinding.serverValue ?? ""
        if (inputEl.value !== target) inputEl.value = target
      }

      createdBinding.onInput = onInput
      createdBinding.onCompositionStart = onCompositionStart
      createdBinding.onCompositionUpdate = onCompositionUpdate
      createdBinding.onCompositionEnd = onCompositionEnd
      createdBinding.onBlur = onBlur

      if (canAddListener) {
        inputEl.addEventListener("input", onInput)
        inputEl.addEventListener("compositionstart", onCompositionStart)
        inputEl.addEventListener("compositionupdate", onCompositionUpdate)
        inputEl.addEventListener("compositionend", onCompositionEnd)
        inputEl.addEventListener("blur", onBlur)
      } else {
        inputEl.oninput = onInput
        inputEl.onblur = onBlur
      }

      fieldBindings.set(container, createdBinding)
      return container
    }

    binding.surfaceId = state.id
    binding.nodeId = nodeId
    binding.drafts = options.drafts
    binding.onDraft = options.onDraft
    binding.onComposition = options.onComposition
    binding.draftKey = draftKey
    binding.serverValue = rawServerValue

    if (binding.labelEl.textContent !== labelText) {
      binding.labelEl.textContent = labelText
      lastNodeMutated = true
    }
    if (setAttr(binding.inputEl, "aria-label", labelText)) lastNodeMutated = true

    if (binding.controlKind === "select") {
      const selectEl = binding.inputEl as HTMLSelectElement
      const prevSelected = getCurrentSelectValue(selectEl)
      const opts = extractSafeOptions(rawNode.options)
      binding.selectOptions = opts
      const optsMutated = reconcileSelectOptions(doc, selectEl, binding, opts)
      if (optsMutated) lastNodeMutated = true
      const isFocused = getActiveElement(root, doc) === selectEl
      const valMutated = syncSelectValue(
        selectEl,
        binding,
        isFocused,
        hasDraft,
        draftValue,
        rawServerValue,
        options.drafts,
        key,
        opts,
        prevSelected,
        false,
      )
      if (valMutated) lastNodeMutated = true
      return container
    }

    const inputEl = binding.inputEl as HTMLInputElement
    if (inputEl.placeholder !== placeholder) {
      inputEl.placeholder = placeholder
      lastNodeMutated = true
    }

    if (binding.composing) {
      return container
    }

    const isFocused = getActiveElement(root, doc) === inputEl
    if (hasDraft) {
      if (!isFocused && inputEl.value !== draftValue!) {
        inputEl.value = draftValue!
        lastNodeMutated = true
      }
    } else if (options.drafts !== undefined) {
      if (!isFocused) {
        binding.dirty = false
        if (inputEl.value !== serverValue) {
          inputEl.value = serverValue
          lastNodeMutated = true
        }
      }
    } else if (!isFocused && !binding.dirty) {
      if (inputEl.value !== serverValue) {
        inputEl.value = serverValue
        lastNodeMutated = true
      }
    }

    return container
  }

  if (kind === "heading" || kind === "text") {
    const element = existing ?? doc.createElement(kind === "heading" ? "h2" : "p")
    if (setAttr(element, "data-surface-id", state.id)) lastNodeMutated = true
    if (setAttr(element, "data-node-id", nodeId)) lastNodeMutated = true
    if (setAttr(element, "data-node-type", kind)) lastNodeMutated = true
    const text = typeof rawNode.text === "string" ? rawNode.text : ""
    if (element.textContent !== text) {
      element.textContent = text
      lastNodeMutated = true
    }
    return element
  }

  const fallback = existing ?? doc.createElement("p")
  if (setAttr(fallback, "data-surface-id", state.id)) lastNodeMutated = true
  if (setAttr(fallback, "data-node-id", nodeId)) lastNodeMutated = true
  if (setAttr(fallback, "data-node-type", "fallback")) lastNodeMutated = true
  const fallbackText = itemFallbackText(rawNode)
  if (fallback.textContent !== fallbackText) {
    fallback.textContent = fallbackText
    lastNodeMutated = true
  }
  return fallback
}

/** Use a persistent, host-owned sibling region. Failures retain role=alert. */
export function announce(region: HTMLElement, message: string): void {
  setAttr(region, "aria-live", "polite")
  setAttr(region, "aria-atomic", "true")
  if (region.textContent !== message) region.textContent = message
}

function buildOrUpdateAlert(
  doc: Document,
  existing: HTMLElement | undefined,
  state: State,
): HTMLElement {
  const alertEl = existing ?? doc.createElement("div")
  setAttr(alertEl, "data-surface-alert", "true")
  setAttr(alertEl, "role", "alert")
  const message = failureAlertText(state)
  if (alertEl.textContent !== message) alertEl.textContent = message
  return alertEl
}

type Mount = {
  elements: HTMLElement[]
  fields: number[]
  options: RenderKeyedOptions
  token: number
  id: string
  status: State["status"]
  frozen: boolean
  activeListeners: number
  rendered: Item[]
}
const mounts = new WeakMap<HTMLElement, Mount>()

function release(element: HTMLElement): void {
  const binding = fieldBindings.get(element)
  if (binding) {
    const { inputEl } = binding
    if (binding.controlKind === "input") {
      if (binding.onInput) {
        inputEl.removeEventListener?.("input", binding.onInput)
        if ((inputEl as HTMLInputElement).oninput === binding.onInput) {
          (inputEl as HTMLInputElement).oninput = null
        }
      }
      if (binding.onCompositionStart) {
        inputEl.removeEventListener?.("compositionstart", binding.onCompositionStart)
      }
      if (binding.onCompositionUpdate) {
        inputEl.removeEventListener?.("compositionupdate", binding.onCompositionUpdate)
      }
      if (binding.onCompositionEnd) {
        inputEl.removeEventListener?.("compositionend", binding.onCompositionEnd)
      }
    } else if (binding.onChange) {
      inputEl.removeEventListener?.("change", binding.onChange)
      if ((inputEl as HTMLSelectElement).onchange === binding.onChange) {
        (inputEl as HTMLSelectElement).onchange = null
      }
    }
    if (binding.onBlur) {
      inputEl.removeEventListener?.("blur", binding.onBlur)
      if (inputEl.onblur === binding.onBlur) {
        inputEl.onblur = null
      }
    }
    fieldBindings.delete(element)
  }
  if (element.onclick) element.onclick = null
  buttonBindings.delete(element)
}

/** Disconnect handlers before the host discards or repurposes a container. */
export function disposeKeyed(root: HTMLElement): void {
  const mount = mounts.get(root)
  if (!mount) return
  for (let i = 0; i < mount.elements.length; i += 1) release(mount.elements[i])
  mounts.delete(root)
}

function remember(
  root: HTMLElement,
  state: State,
  options: RenderKeyedOptions,
  elements: HTMLElement[],
): number {
  const fields: number[] = []
  let activeListeners = 0
  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i]
    const binding = fieldBindings.get(el)
    if (binding) {
      fields.push(i)
      activeListeners += binding.listenerCount
    }
    if (el.onclick) activeListeners += 1
  }
  const layout = layouts.get(state.items)
  const frozen = layout?.frozen === true
  const len = state.items.length
  const rendered: Item[] = []
  if (frozen) {
    for (let i = 0; i < len; i += 1) rendered.push(state.items[i])
  } else {
    for (let i = 0; i < len; i += 1) rendered.push(cloneItem(state.items[i]))
  }
  mounts.set(root, {
    elements,
    fields,
    options: {
      onSelect: options.onSelect,
      actionKeys: options.actionKeys,
      drafts: options.drafts,
      onDraft: options.onDraft,
      draftKey: options.draftKey,
      onComposition: options.onComposition,
    },
    token: layout ? layout.token : 0,
    id: state.id,
    status: state.status,
    frozen,
    activeListeners,
    rendered,
  })
  return activeListeners
}

type FocusSnapshot = {
  hadFocus: boolean
  activeEl: HTMLElement | null
  selStart: number | undefined
  selEnd: number | undefined
  selDir: string | undefined
  hadComposing: boolean
  composingContainer: HTMLElement | undefined
}

function captureFocusSnapshot(doc: Document, root: HTMLElement): FocusSnapshot {
  const active = getActiveElement(root, doc) as HTMLElement | null | undefined
  const hadFocus = active != null && isDescendantOrSelf(root, active)
  let selStart: number | undefined
  let selEnd: number | undefined
  let selDir: string | undefined
  if (hadFocus && active && typeof (active as HTMLInputElement).selectionStart === "number") {
    selStart = (active as HTMLInputElement).selectionStart ?? undefined
    selEnd = (active as HTMLInputElement).selectionEnd ?? undefined
    selDir = (active as HTMLInputElement).selectionDirection ?? undefined
  }
  let hadComposing = false
  let composingContainer: HTMLElement | undefined
  const mount = mounts.get(root)
  if (mount) {
    const fields = mount.fields
    for (let i = 0; i < fields.length; i += 1) {
      const container = mount.elements[fields[i]]
      const binding = fieldBindings.get(container)
      if (binding?.composing) {
        hadComposing = true
        composingContainer = container
        break
      }
    }
  }
  return {
    hadFocus,
    activeEl: hadFocus ? active! : null,
    selStart,
    selEnd,
    selDir,
    hadComposing,
    composingContainer,
  }
}

function evaluateFocusPreservation(
  doc: Document,
  root: HTMLElement,
  snap: FocusSnapshot,
): { focusPreserved: boolean; selectionPreserved: boolean; composingPreserved: boolean } {
  const curActive = getActiveElement(root, doc) as HTMLElement | null | undefined
  const focusPreserved = !snap.hadFocus || curActive === snap.activeEl
  let selectionPreserved = focusPreserved
  if (focusPreserved && snap.hadFocus && snap.activeEl && snap.selStart !== undefined) {
    const inp = snap.activeEl as HTMLInputElement
    selectionPreserved =
      inp.selectionStart === snap.selStart &&
      inp.selectionEnd === snap.selEnd &&
      inp.selectionDirection === snap.selDir
  }
  let composingPreserved = true
  if (snap.hadComposing && snap.composingContainer) {
    const binding = fieldBindings.get(snap.composingContainer)
    composingPreserved =
      binding?.composing === true && snap.composingContainer.parentNode === root
  }
  return { focusPreserved, selectionPreserved, composingPreserved }
}

function verifyFrozenChildren(
  children: ArrayLike<Element>,
  elements: readonly HTMLElement[],
  len: number,
): boolean {
  for (let i = 0; i < len; i += 1) {
    if (children[i] !== elements[i]) return false
  }
  return true
}

function verifyItemUnchanged(old: Item, item: Item): boolean {
  if (old.id !== item.id || old.type !== item.type || old.transition !== item.transition) {
    return false
  }
  if (old.type !== "field") {
    return old.text === (item as TextItem).text
  }
  const fItem = item as FieldItem
  return (
    old.label === fItem.label &&
    old.value === fItem.value &&
    old.placeholder === fItem.placeholder &&
    optionsEqual(old.options, fItem.options)
  )
}

function verifyWritableSingleDirty(
  children: ArrayLike<Element>,
  elements: readonly HTMLElement[],
  rendered: readonly Item[],
  items: readonly Item[],
  len: number,
  dirtyIdx: number,
): boolean {
  for (let i = 0; i < dirtyIdx; i += 1) {
    if (children[i] !== elements[i] || !verifyItemUnchanged(rendered[i], items[i])) return false
  }
  if (children[dirtyIdx] !== elements[dirtyIdx]) return false
  const dirtyOld = rendered[dirtyIdx]
  const dirtyItem = items[dirtyIdx]
  if (dirtyOld.id !== dirtyItem.id || dirtyOld.type !== dirtyItem.type) return false
  if (
    dirtyOld.type === "field" &&
    (dirtyOld.options !== undefined) !== ((dirtyItem as FieldItem).options !== undefined)
  ) {
    return false
  }
  for (let i = dirtyIdx + 1; i < len; i += 1) {
    if (children[i] !== elements[i] || !verifyItemUnchanged(rendered[i], items[i])) return false
  }
  return true
}

function verifyWritableMultiDirty(
  children: ArrayLike<Element>,
  elements: readonly HTMLElement[],
  rendered: readonly Item[],
  items: readonly Item[],
  len: number,
  dirtyList: readonly number[] | undefined,
): boolean {
  for (let i = 0; i < len; i += 1) {
    if (children[i] !== elements[i]) return false
    const old = rendered[i]
    const item = items[i]
    if (old.id !== item.id || old.type !== item.type) return false
    if (dirtyList !== undefined && dirtyList.includes(i)) {
      if (
        old.type === "field" &&
        (old.options !== undefined) !== ((item as FieldItem).options !== undefined)
      ) {
        return false
      }
      continue
    }
    if (old.transition !== item.transition) return false
    if (old.type !== "field") {
      if (old.text !== (item as TextItem).text) return false
    } else {
      const fItem = item as FieldItem
      if (
        old.label !== fItem.label ||
        old.value !== fItem.value ||
        old.placeholder !== fItem.placeholder ||
        !optionsEqual(old.options, fItem.options)
      ) {
        return false
      }
    }
  }
  return true
}

function applyDeltaNode(
  root: HTMLElement,
  doc: Document,
  mount: Mount,
  layout: Layout,
  state: State,
  options: RenderKeyedOptions,
  i: number,
): boolean {
  const item = state.items[i]
  const old = mount.rendered[i]
  const el = mount.elements[i]
  if (item.type === "text" || item.type === "heading") {
    let mutated = false
    if (el.textContent !== item.text) {
      el.textContent = item.text
      mutated = true
    }
    if (old.transition !== item.transition) {
      if (item.transition !== undefined) setAttr(el, "data-transition", item.transition)
      else el.removeAttribute?.("data-transition")
      mutated = true
    }
    if (layout.frozen) {
      mount.rendered[i] = item
    } else {
      ;(old as TextItem).text = item.text
      old.transition = item.transition
    }
    return mutated
  }
  buildOrUpdateNode(root, doc, el, item, state, options)
  mount.rendered[i] = layout.frozen ? item : cloneItem(item)
  return lastNodeMutated
}

// Replacements with the same layout need no DOM key scan. Never replay a delta
// against a skipped revision or a different branch with the same revision.
function renderDelta(
  root: HTMLElement,
  mount: Mount,
  state: State,
  options: RenderKeyedOptions,
  trackMetrics: boolean,
): number {
  const layout = layouts.get(state.items)
  if (
    !layout ||
    layout.dirtyIndex === -3 ||
    layout.base === 0 ||
    layout.base !== mount.token ||
    mount.frozen !== layout.frozen
  ) {
    return -1
  }
  const prior = mount.options
  const items = state.items
  const elements = mount.elements
  const len = elements.length
  if (
    mount.rendered.length !== items.length ||
    len !== items.length ||
    mount.id !== state.id ||
    mount.status !== "streaming" ||
    state.status !== "streaming" ||
    prior.actionKeys !== options.actionKeys ||
    prior.onDraft !== options.onDraft ||
    prior.drafts !== options.drafts ||
    prior.draftKey !== options.draftKey ||
    prior.onComposition !== options.onComposition ||
    root.children.length !== len
  ) {
    return -1
  }

  const dirtyIdx = layout.dirtyIndex
  const dirtyList = layout.dirty

  if (layout.frozen) {
    if (!verifyFrozenChildren(root.children, elements, len)) return -1
  } else if (dirtyIdx >= 0) {
    if (!verifyWritableSingleDirty(root.children, elements, mount.rendered, items, len, dirtyIdx)) {
      return -1
    }
  } else if (!verifyWritableMultiDirty(root.children, elements, mount.rendered, items, len, dirtyList)) {
    return -1
  }

  let updatedNodes = 0
  const doc = root.ownerDocument
  const activeEl = getActiveElement(root, doc)
  const mountFields = mount.fields

  for (let k = 0; k < mountFields.length; k += 1) {
    const i = mountFields[k]
    if (i === dirtyIdx || (dirtyList !== undefined && dirtyList.includes(i))) continue
    // Draft maps are host-mutable. An unfocused, non-composing field may need a
    // deferred server value after blur, even if its Item reference has not changed.
    const element = elements[i]
    const binding = fieldBindings.get(element)
    if (!binding) return -1
    if (binding.composing) continue
    if (activeEl === binding.inputEl) continue
    const item = items[i] as FieldItem
    const key = binding.draftKey(state.id, item.id)
    const hasDraft = options.drafts?.has(key) ?? false
    const draft = hasDraft ? options.drafts!.get(key) : undefined
    if (binding.controlKind === "select") {
      const selectEl = binding.inputEl as HTMLSelectElement
      const opts = item.options ?? []
      binding.serverValue = item.value
      binding.selectOptions = opts
      const mutated = syncSelectValue(
        selectEl,
        binding,
        false,
        hasDraft,
        draft,
        item.value,
        options.drafts,
        key,
        opts,
        getCurrentSelectValue(selectEl),
        false,
      )
      if (mutated && trackMetrics) updatedNodes += 1
    } else {
      const inputEl = binding.inputEl as HTMLInputElement
      binding.serverValue = item.value
      if (draft === undefined && options.drafts) binding.dirty = false
      if (draft === undefined && binding.dirty) continue
      const value = draft ?? item.value ?? ""
      if (inputEl.value !== value) {
        inputEl.value = value
        if (trackMetrics) updatedNodes += 1
      }
    }
  }

  if (dirtyIdx >= 0) {
    if (applyDeltaNode(root, doc, mount, layout, state, options, dirtyIdx) && trackMetrics) {
      updatedNodes += 1
    }
  } else if (dirtyList !== undefined) {
    for (let k = 0; k < dirtyList.length; k += 1) {
      if (applyDeltaNode(root, doc, mount, layout, state, options, dirtyList[k]) && trackMetrics) {
        updatedNodes += 1
      }
    }
  }

  mount.token = layout.token
  return updatedNodes
}

/**
 * Reconcile surface DOM nodes in-place by `data-node-id` key so existing elements,
 * active focus, selection range, IME composition, and unsaved local field drafts
 * survive unrelated updates and sibling reordering.
 */
export function renderKeyed(
  root: HTMLElement,
  state: State,
  options: RenderKeyedOptions = {},
): void {
  const doc = root.ownerDocument
  const trackMetrics = options.onMetrics !== undefined || options.observer !== undefined
  const focusSnap = trackMetrics ? captureFocusSnapshot(doc, root) : undefined

  if (!canReconcileInPlace(root)) {
    const prevCount = mounts.get(root)?.elements.length ?? 0
    disposeKeyed(root)
    const built = (state.items as readonly UnknownItemLike[]).map((node) =>
      buildOrUpdateNode(root, doc, undefined, node, state, options),
    )
    if (state.status === "failed") {
      built.push(buildOrUpdateAlert(doc, undefined, state))
    }
    root.replaceChildren(...built)
    const activeListeners = remember(root, state, options, built)
    if (trackMetrics && focusSnap) {
      const focusState = evaluateFocusPreservation(doc, root, focusSnap)
      const itemCount = state.items.length
      const metrics: RenderMetrics = {
        surfaceId: state.id,
        revision: state.revision,
        mode: "fallback",
        changedNodes: itemCount,
        rerenderedNodes: itemCount,
        untouchedNodes: 0,
        createdNodes: itemCount,
        updatedNodes: 0,
        removedNodes: prevCount,
        movedNodes: 0,
        focusPreserved: focusState.focusPreserved,
        selectionPreserved: focusState.selectionPreserved,
        composingPreserved: focusState.composingPreserved,
        activeListeners,
      }
      options.observer?.recordRender(metrics)
      options.onMetrics?.(metrics)
    }
    return
  }

  const mount = mounts.get(root)
  if (mount) {
    const deltaUpdated = renderDelta(root, mount, state, options, trackMetrics)
    if (deltaUpdated >= 0) {
      if (trackMetrics && focusSnap) {
        const focusState = evaluateFocusPreservation(doc, root, focusSnap)
        const rerenderedNodes = deltaUpdated
        const untouchedNodes = Math.max(0, state.items.length - rerenderedNodes)
        const metrics: RenderMetrics = {
          surfaceId: state.id,
          revision: state.revision,
          mode: "delta",
          changedNodes: rerenderedNodes,
          rerenderedNodes,
          untouchedNodes,
          createdNodes: 0,
          updatedNodes: deltaUpdated,
          removedNodes: 0,
          movedNodes: 0,
          focusPreserved: focusState.focusPreserved,
          selectionPreserved: focusState.selectionPreserved,
          composingPreserved: focusState.composingPreserved,
          activeListeners: mount.activeListeners,
        }
        options.observer?.recordRender(metrics)
        options.onMetrics?.(metrics)
      }
      return
    }
  }

  const existingById = new Map<string, HTMLElement>()
  let existingAlert: HTMLElement | undefined
  for (let i = 0; i < root.children.length; i += 1) {
    const child = root.children[i] as HTMLElement
    if (getAttr(child, "data-surface-alert") === "true") {
      existingAlert = child
      continue
    }
    const id = getAttr(child, "data-node-id")
    if (id) existingById.set(id, child)
  }

  const desired: HTMLElement[] = []
  const desiredSet = new Set<HTMLElement>()
  let createdNodes = 0
  let updatedNodes = 0
  const changedElements = trackMetrics ? new Set<HTMLElement>() : undefined

  const rawItems = state.items as readonly UnknownItemLike[]
  for (let i = 0; i < rawItems.length; i += 1) {
    const rawNode = rawItems[i]
    const nodeId = typeof rawNode.id === "string" ? rawNode.id : ""
    const kind = nodeRenderType(rawNode)
    const desiredControl =
      kind === "field" ? (Array.isArray(rawNode.options) ? "select" : "input") : null
    const candidate = nodeId ? existingById.get(nodeId) : undefined
    const reusable =
      candidate &&
      getAttr(candidate, "data-surface-id") === state.id &&
      getAttr(candidate, "data-node-type") === kind &&
      (desiredControl === null || getAttr(candidate, "data-field-control") === desiredControl)
        ? candidate
        : undefined
    if (reusable && nodeId) existingById.delete(nodeId)
    const el = buildOrUpdateNode(root, doc, reusable, rawNode, state, options)
    if (trackMetrics) {
      if (!reusable) {
        createdNodes += 1
        changedElements!.add(el)
      } else if (lastNodeMutated) {
        updatedNodes += 1
        changedElements!.add(el)
      }
    }
    desired.push(el)
    desiredSet.add(el)
  }

  if (state.status === "failed") {
    const alertEl = buildOrUpdateAlert(doc, existingAlert, state)
    desired.push(alertEl)
    desiredSet.add(alertEl)
  }

  if (mount) {
    for (let i = 0; i < mount.elements.length; i += 1) {
      const element = mount.elements[i]
      if (!desiredSet.has(element)) release(element)
    }
  }

  // Remove stale nodes first so remaining nodes stay in their current relative order.
  let removedNodes = 0
  for (let i = root.children.length - 1; i >= 0; i -= 1) {
    const child = root.children[i] as HTMLElement
    if (!desiredSet.has(child)) {
      root.removeChild(child)
      removedNodes += 1
      if (changedElements) changedElements.add(child)
    }
  }

  // Focus-anchored minimal-move DOM reordering: never move or detach an element
  // containing activeElement (including Shadow DOM) or an active IME composition session.
  const activeEl = getActiveElement(root, doc)
  let anchorIdx = -1
  for (let i = 0; i < desired.length; i += 1) {
    const el = desired[i]
    if (el.parentNode !== root) continue
    const binding = fieldBindings.get(el)
    if ((binding && binding.composing) || isDescendantOrSelf(el, activeEl)) {
      anchorIdx = i
      break
    }
  }

  let movedNodes = 0
  if (anchorIdx >= 0) {
    // Place desired[0 .. anchorIdx - 1] strictly before anchor without moving anchor.
    for (let i = anchorIdx - 1; i >= 0; i -= 1) {
      const node = desired[i]
      const ref = desired[i + 1]
      if (!isImmediatelyBefore(root, node, ref)) {
        const wasAttached = node.parentNode === root
        root.insertBefore(node, ref)
        if (wasAttached) {
          movedNodes += 1
          if (changedElements) changedElements.add(node)
        }
      }
    }
    // Place desired[anchorIdx + 1 .. desired.length - 1] strictly after anchor.
    for (let i = desired.length - 1; i > anchorIdx; i -= 1) {
      const node = desired[i]
      const ref = i + 1 < desired.length ? desired[i + 1] : null
      if (!isImmediatelyBefore(root, node, ref)) {
        const wasAttached = node.parentNode === root
        root.insertBefore(node, ref)
        if (wasAttached) {
          movedNodes += 1
          if (changedElements) changedElements.add(node)
        }
      }
    }
  } else {
    // Insert or reposition only nodes that are not already at their target index.
    for (let i = 0; i < desired.length; i += 1) {
      const target = desired[i]
      const current = root.children[i] as HTMLElement | undefined
      if (current !== target) {
        const wasAttached = target.parentNode === root
        root.insertBefore(target, current ?? null)
        if (wasAttached) {
          movedNodes += 1
          if (changedElements) changedElements.add(target)
        }
      }
    }
  }

  const activeListeners = remember(root, state, options, desired)

  if (trackMetrics && focusSnap) {
    const focusState = evaluateFocusPreservation(doc, root, focusSnap)
    const rerenderedNodes = createdNodes + updatedNodes
    const untouchedNodes = Math.max(0, state.items.length - rerenderedNodes)
    const metrics: RenderMetrics = {
      surfaceId: state.id,
      revision: state.revision,
      mode: "full",
      changedNodes: changedElements!.size,
      rerenderedNodes,
      untouchedNodes,
      createdNodes,
      updatedNodes,
      removedNodes,
      movedNodes,
      focusPreserved: focusState.focusPreserved,
      selectionPreserved: focusState.selectionPreserved,
      composingPreserved: focusState.composingPreserved,
      activeListeners,
    }
    options.observer?.recordRender(metrics)
    options.onMetrics?.(metrics)
  }
}

export function render(root: HTMLElement, state: State, onSelect: (id: string) => void): void {
  renderKeyed(root, state, { onSelect })
}
