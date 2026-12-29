import {
  Fragment,
  createElement,
  memo,
  useCallback,
  useSyncExternalStore,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react"
import type {
  SurfaceChange,
  SurfaceInfo,
  SurfaceSession,
  SurfaceView,
  ViewNode,
} from "./surface-types.ts"

/** A key for each view. A surface that opens again has a new view, so its components start again and keep no state of the one before. */
const viewKeys = new WeakMap<SurfaceView, number>()
let viewSeq = 0
function keyOf(view: SurfaceView): number {
  let key = viewKeys.get(view)
  if (!key) viewKeys.set(view, (key = ++viewSeq))
  return key
}

const EMPTY_IDS: readonly string[] = Object.freeze([])

type Listener = () => void

type SurfaceStore = {
  infoListeners: Set<Listener>
  nodeListeners: Map<string, Set<Listener>>
  childListeners: Map<string, Set<Listener>>
  prevChildren: Map<string, readonly string[]>
  parentOf: Map<string, string>
  total: number
  unsubscribe: (() => void) | null
}

const sessionStores = new WeakMap<SurfaceSession, Map<string, SurfaceStore>>()

function emitSet(set: Set<Listener> | undefined): void {
  if (!set || set.size === 0) return
  for (const fn of [...set]) fn()
}

function getStore(session: SurfaceSession, surfaceId: string): SurfaceStore {
  let bySurface = sessionStores.get(session)
  if (!bySurface) {
    bySurface = new Map()
    sessionStores.set(session, bySurface)
  }
  let store = bySurface.get(surfaceId)
  if (!store) {
    store = {
      infoListeners: new Set(),
      nodeListeners: new Map(),
      childListeners: new Map(),
      prevChildren: new Map(),
      parentOf: new Map(),
      total: 0,
      unsubscribe: null,
    }
    bySurface.set(surfaceId, store)
  }
  return store
}

function trackChildren(store: SurfaceStore, pid: string, kids: readonly string[]): void {
  store.prevChildren.set(pid, kids)
  for (let i = 0; i < kids.length; i++) store.parentOf.set(kids[i], pid)
}

function untrackChildren(store: SurfaceStore, pid: string): void {
  const prev = store.prevChildren.get(pid)
  if (!prev) return
  for (let i = 0; i < prev.length; i++) {
    if (store.parentOf.get(prev[i]) === pid) store.parentOf.delete(prev[i])
  }
}

function emitAllChildren(store: SurfaceStore, view: SurfaceView | undefined): void {
  store.parentOf.clear()
  for (const [pid, set] of [...store.childListeners.entries()]) {
    const prev = store.prevChildren.get(pid)
    const next = view?.getChildIds(pid) ?? EMPTY_IDS
    trackChildren(store, pid, next)
    if (prev !== next) emitSet(set)
  }
}

function ensureSubscribed(session: SurfaceSession, surfaceId: string, store: SurfaceStore): void {
  if (store.unsubscribe) return
  store.unsubscribe = session.subscribe((change: SurfaceChange) => {
    if (change.surfaceId !== surfaceId) return
    const view = session.surface(surfaceId)

    if (change.cause === "opened" || change.cause === "closed") {
      emitSet(store.infoListeners)
      for (const set of [...store.nodeListeners.values()]) emitSet(set)
      emitAllChildren(store, view)
      return
    }

    if (change.info) emitSet(store.infoListeners)

    if (change.updated.length > 0) {
      for (let i = 0; i < change.updated.length; i++) {
        emitSet(store.nodeListeners.get(change.updated[i]))
      }
    }
    if (change.placed.length > 0 && store.nodeListeners.size > 0) {
      const stack = [...change.placed]
      while (stack.length > 0) {
        const id = stack.pop()!
        emitSet(store.nodeListeners.get(id))
        const kids = view?.getChildIds(id)
        if (kids && kids.length > 0) {
          for (let i = 0; i < kids.length; i++) stack.push(kids[i])
        }
      }
    }
    if (change.removed.length > 0) {
      for (let i = 0; i < change.removed.length; i++) {
        emitSet(store.nodeListeners.get(change.removed[i]))
      }
    }

    if (store.childListeners.size === 0) return
    if (change.cause === "snapshot") {
      emitAllChildren(store, view)
    } else if (change.placed.length > 0 || change.removed.length > 0) {
      const dirty = new Set<string>()
      for (let i = 0; i < change.placed.length; i++) {
        const id = change.placed[i]
        if (store.childListeners.has(id)) dirty.add(id)
        const oldPid = store.parentOf.get(id)
        if (oldPid && store.childListeners.has(oldPid)) dirty.add(oldPid)
        const nextPid = view?.getParentId(id)
        if (nextPid && store.childListeners.has(nextPid)) dirty.add(nextPid)
      }
      for (let i = 0; i < change.removed.length; i++) {
        const id = change.removed[i]
        if (store.childListeners.has(id)) dirty.add(id)
        const oldPid = store.parentOf.get(id)
        if (oldPid && store.childListeners.has(oldPid)) dirty.add(oldPid)
      }
      if (dirty.size === 0) return
      const changed: Set<Listener>[] = []
      for (const pid of dirty) untrackChildren(store, pid)
      for (const pid of dirty) {
        const prev = store.prevChildren.get(pid)
        const next = view?.getChildIds(pid) ?? EMPTY_IDS
        trackChildren(store, pid, next)
        if (prev !== next) {
          const set = store.childListeners.get(pid)
          if (set) changed.push(set)
        }
      }
      for (let i = 0; i < changed.length; i++) emitSet(changed[i])
    }
  })
}

function maybeCleanup(session: SurfaceSession, surfaceId: string, store: SurfaceStore): void {
  if (store.total > 0) return
  store.unsubscribe?.()
  store.unsubscribe = null
  sessionStores.get(session)?.delete(surfaceId)
}

function addToMap(map: Map<string, Set<Listener>>, key: string, fn: Listener): void {
  let set = map.get(key)
  if (!set) {
    set = new Set()
    map.set(key, set)
  }
  set.add(fn)
}

function removeFromMap(map: Map<string, Set<Listener>>, key: string, fn: Listener): boolean {
  const set = map.get(key)
  if (!set) return false
  set.delete(fn)
  if (set.size === 0) {
    map.delete(key)
    return true
  }
  return false
}

export function useSurface(session: SurfaceSession, surfaceId: string): SurfaceInfo | undefined {
  const subscribe = useCallback(
    (onChange: Listener) => {
      const store = getStore(session, surfaceId)
      store.infoListeners.add(onChange)
      store.total += 1
      ensureSubscribed(session, surfaceId, store)
      return () => {
        if (store.infoListeners.delete(onChange)) {
          store.total -= 1
          maybeCleanup(session, surfaceId, store)
        }
      }
    },
    [session, surfaceId],
  )
  const getSnapshot = () => session.surface(surfaceId)?.info()
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useSurfaceNode(session: SurfaceSession, surfaceId: string, nodeId: string): ViewNode | undefined {
  const subscribe = useCallback(
    (onChange: Listener) => {
      const store = getStore(session, surfaceId)
      addToMap(store.nodeListeners, nodeId, onChange)
      store.total += 1
      ensureSubscribed(session, surfaceId, store)
      return () => {
        removeFromMap(store.nodeListeners, nodeId, onChange)
        store.total -= 1
        maybeCleanup(session, surfaceId, store)
      }
    },
    [session, surfaceId, nodeId],
  )
  const getSnapshot = () => session.surface(surfaceId)?.getNode(nodeId)
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useSurfaceChildren(
  session: SurfaceSession,
  surfaceId: string,
  nodeId: string,
): readonly string[] {
  const subscribe = useCallback(
    (onChange: Listener) => {
      const store = getStore(session, surfaceId)
      if (!store.prevChildren.has(nodeId)) {
        trackChildren(store, nodeId, session.surface(surfaceId)?.getChildIds(nodeId) ?? EMPTY_IDS)
      }
      addToMap(store.childListeners, nodeId, onChange)
      store.total += 1
      ensureSubscribed(session, surfaceId, store)
      return () => {
        if (removeFromMap(store.childListeners, nodeId, onChange)) {
          untrackChildren(store, nodeId)
          store.prevChildren.delete(nodeId)
        }
        store.total -= 1
        maybeCleanup(session, surfaceId, store)
      }
    },
    [session, surfaceId, nodeId],
  )
  const getSnapshot = () => session.surface(surfaceId)?.getChildIds(nodeId) ?? EMPTY_IDS
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export type SurfaceComponentProps = {
  node: ViewNode
  view: SurfaceView
  children?: ReactNode
}

type NodeRendererProps = Readonly<{
  session: SurfaceSession
  surfaceId: string
  nodeId: string
  components: Readonly<Record<string, ComponentType<SurfaceComponentProps>>>
  fallback?: ComponentType<SurfaceComponentProps>
}>

/** What a node says when the host has no component for its type. Nothing disappears without a word, and nothing can be pressed. */
function DefaultComponent({ node, children }: SurfaceComponentProps): ReactElement {
  const { props, type } = node
  const cells = props.cells && typeof props.cells === "object" ? Object.values(props.cells).filter((cell) => cell !== null && typeof cell !== "object").join(", ") : ""
  const text = [props.text, props.label, props.title, props.summary, cells].find((value) => typeof value === "string" && value) ?? `[${type}]`
  return createElement("div", { "data-node-type": type, "data-fallback": "true", hidden: props.hidden === true },
    createElement("p", null, text as string), children)
}

const SurfaceNodeView = memo(function SurfaceNodeView({
  session,
  surfaceId,
  nodeId,
  components,
  fallback,
}: NodeRendererProps): ReactElement | null {
  const node = useSurfaceNode(session, surfaceId, nodeId)
  const childIds = useSurfaceChildren(session, surfaceId, nodeId)
  const view = session.surface(surfaceId)
  if (!node || !view) return null
  const Comp = Object.hasOwn(components, node.type) ? components[node.type] : fallback ?? DefaultComponent
  const children =
    childIds.length > 0
      ? childIds.map((cid) =>
          createElement(SurfaceNodeView, {
            key: cid,
            session,
            surfaceId,
            nodeId: cid,
            components,
            fallback,
          }),
        )
      : undefined
  return createElement(Comp, { node, view, children })
})

export function Surface(props: {
  session: SurfaceSession
  surfaceId: string
  components: Readonly<Record<string, ComponentType<SurfaceComponentProps>>>
  fallback?: ComponentType<SurfaceComponentProps>
  /** Draws the message of a failed surface in place of the default alert. Return null when the page says it already. */
  renderAlert?: (info: SurfaceInfo) => ReactNode
}): ReactElement | null {
  const { session, surfaceId, components, fallback, renderAlert } = props
  const info = useSurface(session, surfaceId)
  const childIds = useSurfaceChildren(session, surfaceId, surfaceId)
  const view = session.surface(surfaceId)
  if (!info || !view) return null
  if (info.missing.length > 0) {
    return createElement("p", { "data-surface-fallback": "true" }, info.fallback || "Unsupported surface requirements.")
  }
  return createElement(
    Fragment,
    { key: keyOf(view) },
    childIds.map((cid) =>
      createElement(SurfaceNodeView, {
        key: cid,
        session,
        surfaceId,
        nodeId: cid,
        components,
        fallback,
      }),
    ),
    info.status !== "failed" ? null : renderAlert ? renderAlert(info) : createElement("p", { role: "alert", "data-surface-alert": "true" },
      info.error ? `${info.error.code}: ${info.error.message}` : "Surface failed."),
  )
}

export { ComparableTableCard, type ComparableTableCardProps } from "./react-comparable-table.ts"
export { VirtualizedTable, type VirtualizedTableProps } from "./react-virtual-table.ts"
export { createTableWindow, type TableWindow, type TableWindowColumn, type TableWindowOptions } from "./table-window.ts"
