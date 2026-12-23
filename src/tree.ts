import { GENUI_STREAM_MAX_PATCHES, isTransition, type Transition } from "./events.ts"

export const GENUI_TREE_MAX_DEPTH = 64
export const GENUI_TREE_MAX_NODES = 10_000

export type SurfaceNode = { id: string; type: string; children?: readonly SurfaceNode[] }
export type SurfaceTree<N extends SurfaceNode> = { id: string; children: readonly N[] }
export type SurfacePatch<N> = { transition?: Transition } & (
  | { op: "replace"; nodeId: string; node: N }
  | { op: "insert"; parentId: string; index: number; node: N }
  | { op: "remove"; nodeId: string }
)

export type TreePatch<N> = SurfacePatch<N>

export type TreeOptions<N extends SurfaceNode = SurfaceNode> = Readonly<{
  maxDepth?: number
  maxNodes?: number
  validateNode?: (node: N) => boolean
}>

export type TreeSessionOptions<N extends SurfaceNode = SurfaceNode> = TreeOptions<N> &
  Readonly<{
    maxPatches?: number
  }>

export type PatchTreeOptions<N extends SurfaceNode = SurfaceNode> = TreeSessionOptions<N> &
  Readonly<{
    /** Opt into frozen, structurally shared snapshots for sequential updates. */
    immutable?: boolean
  }>

type ResolvedTreeOptions<N extends SurfaceNode> = {
  maxDepth: number
  maxNodes: number
  maxPatches: number
  validateNode?: (node: N) => boolean
}

function resolveOptions<N extends SurfaceNode>(
  options?: PatchTreeOptions<N>,
): ResolvedTreeOptions<N> | null {
  const maxDepth = options?.maxDepth ?? GENUI_TREE_MAX_DEPTH
  const maxNodes = options?.maxNodes ?? GENUI_TREE_MAX_NODES
  const maxPatches = options?.maxPatches ?? GENUI_STREAM_MAX_PATCHES
  const validateNode = options?.validateNode
  if (
    !Number.isSafeInteger(maxDepth) ||
    maxDepth < 1 ||
    !Number.isSafeInteger(maxNodes) ||
    maxNodes < 0 ||
    !Number.isSafeInteger(maxPatches) ||
    maxPatches < 0 ||
    (validateNode !== undefined && typeof validateNode !== "function")
  ) {
    return null
  }
  return { maxDepth, maxNodes, maxPatches, validateNode }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function isValidRoot<N extends SurfaceNode>(root: unknown): root is SurfaceTree<N> {
  if (!isRecord(root)) return false
  return typeof root.id === "string" && root.id.length > 0 && Array.isArray(root.children)
}

type Entry<N> = { node: N; parent: string; index: number; depth: number }
type Index<N> = Map<string, Entry<N>>

// Node references are immutable, parent links are IDs. Copying a parent therefore
// never requires retargeting every child. Only splices shift sibling positions.
function validNode<N extends SurfaceNode>(node: N, rootId: string): boolean {
  return isRecord(node) && typeof node.id === "string" && !!node.id && node.id !== rootId &&
    typeof node.type === "string" && !!node.type &&
    (node.children === undefined || Array.isArray(node.children))
}

// Both indexing and admission traverse exactly the own slots of a plain array.
// Never delegate traversal or the node budget to a caller-provided iterator.
function childCount(children: readonly SurfaceNode[]): number {
  if (!Array.isArray(children) || Object.getPrototypeOf(children) !== Array.prototype ||
      Object.hasOwn(children, Symbol.iterator)) return -1
  const length = Object.getOwnPropertyDescriptor(children, "length")
  if (!length || length.configurable || length.enumerable || !Number.isSafeInteger(length.value) ||
      length.value < 0 || length.value !== children.length) return -1
  return length.value
}

export function nodeMap<N extends SurfaceNode>(
  root: SurfaceTree<N>,
  options?: TreeOptions<N>,
): Map<string, N> | null {
  try {
    const limits = resolveOptions(options)
    if (!limits || !isValidRoot(root)) return null
    const nodes = new Map<string, N>()
    const stack = [{ children: root.children, depth: 1 }]
    while (stack.length) {
      const { children, depth } = stack.pop()!
      const count = childCount(children)
      if (count < 0 || count > limits.maxNodes - nodes.size || (count && depth > limits.maxDepth)) return null
      for (let i = 0; i < count; i++) {
        if (!Object.hasOwn(children, i)) return null
        const node = children[i]
        if (!validNode(node, root.id)) return null
        const id = node.id
        if (nodes.has(id) || (limits.validateNode && !limits.validateNode(node))) return null
        nodes.set(id, node)
        const nested = node.children as readonly N[] | undefined
        if (nested !== undefined) stack.push({ children: nested, depth: depth + 1 })
      }
    }
    return nodes
  } catch {
    return null
  }
}

// Detach host data once, including arbitrary payload fields. Never freeze caller
// objects. Non-JSON structured-clone types (Date, Map, etc.) have mutable internal
// slots; they remain supported by patchTree but cannot enter the persistent cache.
function preparePayload(value: object, immutable: boolean): boolean {
  // Inspect only the clone. Re-reading the original could invoke getters twice.
  // structuredClone copies ArrayBuffers but retains SharedArrayBuffer storage.
  const canShare = typeof SharedArrayBuffer !== "undefined"
  if (!immutable && !canShare) return true
  const stack = [value]
  const seen = new Set<object>()
  const visit = (child: unknown) => {
    if (child && typeof child === "object") stack.push(child)
  }
  while (stack.length) {
    const next = stack.pop()!
    if (seen.has(next)) continue
    seen.add(next)
    if (immutable && !Array.isArray(next) && Object.getPrototypeOf(next) !== Object.prototype) return false
    if (canShare && next instanceof SharedArrayBuffer) return false
    if (ArrayBuffer.isView(next) || (typeof WebAssembly !== "undefined" && next instanceof WebAssembly.Memory)) {
      if (canShare && next.buffer instanceof SharedArrayBuffer) return false
      continue // no need to enumerate individual bytes
    }
    if (next instanceof Map) {
      for (const [key, item] of next) { visit(key); visit(item) }
    } else if (next instanceof Set) {
      for (const item of next) visit(item)
    } else {
      if (next instanceof Error) visit(next.cause) // non-enumerable on the clone
      for (const child of Object.values(next)) visit(child)
    }
    if (immutable) Object.freeze(next)
  }
  return true
}

type Ownership = { readonly immutable: boolean }
const uncloneable = Symbol("uncloneable payload")
function detach<T extends { children?: readonly SurfaceNode[] }>(source: T, ownership: Ownership): T {
  // Match structuredClone's own enumerable string keys. Spreading the input
  // would also invoke symbol getters and leak untracked symbol-keyed objects.
  const keys = Object.keys(source)
  // Common text items need only a shallow copy when all fields are strings.
  // Preserve property order and never read getters again on a generic fallback.
  if (keys.length === 3 && keys[2] === "text") {
    const fields = source as Record<string, unknown>
    const item = keys[0] === "id" && keys[1] === "type"
      ? { id: fields.id, type: fields.type, text: fields.text }
      : keys[0] === "type" && keys[1] === "id"
      ? { type: fields.type, id: fields.id, text: fields.text }
      : undefined
    if (item) {
      source = item as unknown as T
      if (typeof item.id === "string" && typeof item.type === "string" && typeof item.text === "string") return source
    }
  }
  const copy = {} as T
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] as keyof T
    let value = source[key]
    if (key !== "children" && value !== null &&
        (typeof value === "object" || typeof value === "function" || typeof value === "symbol")) {
      try {
        value = structuredClone(value)
      } catch {
        throw uncloneable
      }
      if (!preparePayload(value as object, ownership.immutable)) throw uncloneable
    }
    if (key === "__proto__") {
      Object.defineProperty(copy, key, { value, enumerable: true, writable: true, configurable: true })
    } else copy[key] = value
  }
  return copy
}

// Traverse sibling lists with one frame per open parent, none per leaf. Only
// the fresh index or the transaction overlay sees partially admitted nodes.
function admitChildren<N extends SurfaceNode>(
  container: SurfaceTree<N> | N, depth: number, rootId: string, remaining: number,
  options: ResolvedTreeOptions<N>, ownership: Ownership,
  register: (node: N, parent: string, index: number, depth: number) => TreeRejectionCategory | undefined,
): TreeRejectionCategory | undefined {
  if (!container.children) return
  const count = childCount(container.children)
  if (count < 0) return "invalid_input"
  remaining -= count
  if (remaining < 0) return "max_nodes"
  const output = new Array<N>(count)
  const stack = [{ children: container.children as readonly N[], next: 0, parent: container.id, depth, output }]
  container.children = output
  while (stack.length) {
    const frame = stack[stack.length - 1]
    const index = frame.next++
    if (index === frame.output.length) {
      stack.pop()
      continue
    }
    if (frame.depth > options.maxDepth) return "max_depth"
    if (!Object.hasOwn(frame.children, index)) return "invalid_input"
    const source = frame.children[index]
    if (!isRecord(source)) return "invalid_input"
    const node = detach(source, ownership)
    if (!validNode(node, rootId)) return "invalid_input"
    const failure = register(node, frame.parent, index, frame.depth)
    if (failure) return failure
    frame.output[index] = node
    if (node.children) {
      const children = node.children as readonly N[]
      const count = childCount(children)
      if (count < 0) return "invalid_input"
      remaining -= count
      if (remaining < 0) return "max_nodes"
      const output = new Array<N>(count)
      node.children = output
      if (count) stack.push({ children, next: 0, parent: node.id, depth: frame.depth + 1, output })
    }
  }
}

// Seal all descendants before exposing the first parent to a schema hook.
function seal(node: SurfaceNode) {
  if (node.children) Object.freeze(node.children)
  Object.freeze(node)
}

// Only recycle allocation for a linear chain of writable outputs. Every slot
// starts empty: no node or payload references, trusted IDs or saved validation.
// A branch or a reentrant call cannot borrow the same workspace twice.
const spareSlots = new WeakMap<object, Index<SurfaceNode | undefined>>()

type Store<N extends SurfaceNode> = Ownership & { root: SurfaceTree<N>; index: Index<N> }
function initialize<N extends SurfaceNode>(
  root: SurfaceTree<N>, options: ResolvedTreeOptions<N>, immutable: boolean,
): Store<N> | null {
  if (!isValidRoot(root)) return null
  const ownership = { immutable }
  const copy = detach(root, ownership)
  if (!isValidRoot(copy)) return null
  const spare = !immutable && !options.validateNode ? spareSlots.get(root) : undefined
  if (spare) spareSlots.delete(root)
  const slots: Index<SurfaceNode | undefined> = spare ?? new Map()
  let size = 0
  const failure = admitChildren<N>(copy, 1, copy.id, options.maxNodes, options, ownership, (node, parent, index, depth) => {
    if (size >= options.maxNodes) return "max_nodes"
    const slot = slots.get(node.id)
    if (slot) {
      if (slot.node) return "duplicate_id"
      slot.node = node
      slot.parent = parent
      slot.index = index
      slot.depth = depth
    } else {
      slots.set(node.id, { node, parent, index, depth })
    }
    size++
  })
  if (failure) return null
  // The host may have removed or renamed nodes. After pruning, all entries
  // contain exactly one freshly admitted N, at its current position.
  if (slots.size !== size) {
    for (const [id, entry] of slots) if (!entry.node) slots.delete(id)
  }
  const index = slots as Index<N>
  if (immutable || options.validateNode) for (const { node } of index.values()) seal(node)
  if (options.validateNode) {
    for (const { node } of index.values()) if (!options.validateNode(node)) return null
  }
  if (immutable) {
    Object.freeze(copy.children)
    Object.freeze(copy)
  }
  return { root: copy, index, immutable }
}

export type TreeRejectionCategory =
  | "invalid_input" | "max_patches" | "max_nodes" | "max_depth" | "unknown_node"
  | "out_of_range" | "duplicate_id" | "replacement_id_mismatch" | "validation_failed"
  | "uncloneable_payload" | "reentrant_apply"

export type TreeResyncReason =
  | "unknown_node" | "out_of_range" | "duplicate_id" | "replacement_id_mismatch"
  | "limit_exceeded" | "schema_violation" | "invalid_patch" | "reentrant_apply"

function resyncReason(category: TreeRejectionCategory): TreeResyncReason {
  switch (category) {
    case "max_patches": case "max_nodes": case "max_depth": return "limit_exceeded"
    case "validation_failed": return "schema_violation"
    case "invalid_input": case "uncloneable_payload": return "invalid_patch"
    default: return category
  }
}

// Frozen arrays fall off the fast slice path on some engines. The source is
// always a dense, detached sibling list, so indexed copies are sufficient.
function copyArray<T>(source: readonly T[]): T[] {
  const result = new Array<T>(source.length)
  for (let i = 0; i < source.length; i++) result[i] = source[i]
  return result
}

function copyReplace<T>(source: readonly T[], index: number, node: T): T[] {
  const result = copyArray(source)
  result[index] = node
  return result
}

function copyInsert<T>(source: readonly T[], index: number, node: T): T[] {
  const result = new Array<T>(source.length + 1)
  for (let i = 0; i < index; i++) result[i] = source[i]
  result[index] = node
  for (let i = index; i < source.length; i++) result[i + 1] = source[i]
  return result
}

function copyRemove<T>(source: readonly T[], index: number): T[] {
  const result = new Array<T>(source.length - 1)
  for (let i = 0; i < index; i++) result[i] = source[i]
  for (let i = index + 1; i < source.length; i++) result[i - 1] = source[i]
  return result
}

function accepted<N extends SurfaceNode>(node: N, options: ResolvedTreeOptions<N>): boolean {
  try { return !!options.validateNode!(node) } catch { return false }
}

type Commit = { changedEntries: number; changedNodes: number }

// A same-ID leaf replacement preserves size, depth, and every index position.
// Stage the new path alone. Even a throwing ancestor hook sees the old index.
function replaceLeaf<N extends SurfaceNode>(
  store: Store<N>, target: Entry<N>, next: N, options: ResolvedTreeOptions<N>,
): Commit | TreeRejectionCategory {
  if (next.children) next.children = [] // don't seal the caller's empty list
  const path = new Array<N>(target.depth)
  const { root, index, immutable } = store
  let entry = target
  for (let i = 0; ; i++) {
    if (immutable || options.validateNode) seal(next)
    // Match the general transaction's admission check, then its final path check.
    if (i === 0 && options.validateNode && !accepted(next, options)) return "validation_failed"
    path[i] = next
    if (entry.parent === root.id) break
    const above = index.get(entry.parent)!
    const children = copyReplace(above.node.children!, entry.index, next)
    next = { ...above.node, children }
    entry = above
  }
  const children = copyReplace(root.children, entry.index, next)
  const snapshot = { ...root, children }
  if (immutable) {
    Object.freeze(children)
    Object.freeze(snapshot)
  }
  if (options.validateNode) {
    for (const node of path) if (!accepted(node, options)) return "validation_failed"
  }
  for (let i = 0; i < path.length; i++) index.get(path[i].id)!.node = path[i]
  store.root = snapshot
  return { changedEntries: path.length, changedNodes: 1 }
}

class Overlay<N extends SurfaceNode> {
  readonly changes = new Map<string, Entry<N> | null>()
  // Path copies and shifted siblings affect entries, not logical node counts.
  readonly touched = new Set<string>()
  size: number

  constructor(private readonly index: Index<N>) { this.size = index.size }

  get(id: string) {
    const entry = this.changes.get(id)
    return entry === undefined ? this.index.get(id) : entry
  }

  remove(target: N) {
    const removed: SurfaceNode[] = [target]
    while (removed.length) {
      const node = removed.pop()!
      this.changes.set(node.id, null)
      this.touched.add(node.id)
      this.size--
      if (node.children) for (const child of node.children) removed.push(child)
    }
  }
}

/** No writes reach the live index until every operation and schema check passes. */
function transact<N extends SurfaceNode>(
  store: Store<N>, patches: readonly SurfacePatch<N>[], options: ResolvedTreeOptions<N>,
): Commit | TreeRejectionCategory {
  if (!Array.isArray(patches)) return "invalid_input"
  const count = patches.length
  if (!Number.isSafeInteger(count) || count < 0) return "invalid_input"
  if (count > options.maxPatches) return "max_patches"
  let { root } = store
  const { immutable } = store
  let overlay: Overlay<N> | undefined
  let shifted: { children: N[]; start: number } | undefined
  for (let i = 0; i < count; i++) {
    const patch: SurfacePatch<N> = patches[i]
    if (!isRecord(patch)) return "invalid_input"
    const { op, transition } = patch
    if (transition !== undefined && !isTransition(transition)) return "invalid_input"
    let parent: string, index: number, target: Entry<N> | null | undefined
    if (op === "insert") {
      parent = patch.parentId
      index = patch.index
    } else if (op === "replace" || op === "remove") {
      const id = patch.nodeId
      if (typeof id !== "string" || !id) return "invalid_input"
      target = overlay ? overlay.get(id) : store.index.get(id)
      if (!target) return "unknown_node"
      parent = target.parent
      index = target.index
    } else return "invalid_input"

    if (typeof parent !== "string" || !parent) return "invalid_input"
    let entry = parent === root.id ? undefined : overlay ? overlay.get(parent) : store.index.get(parent)
    const container = parent === root.id ? root : entry?.node
    if (!container) return "unknown_node"
    if (!container.children) return "invalid_input"
    const siblings = container.children as readonly N[]
    if (!Number.isSafeInteger(index) || index < 0 || index > siblings.length) return "out_of_range"
    const depth = (entry?.depth ?? 0) + 1
    let next: N | undefined
    if (op !== "remove") {
      if (depth > options.maxDepth) return "max_depth"
      const source = patch.node
      if (!isRecord(source)) return "invalid_input"
      next = detach(source, store)
      if (!validNode(next, root.id)) return "invalid_input"
      if (target) {
        if (next.id !== target.node.id) return "replacement_id_mismatch"
        if (count === 1 && !target.node.children?.length && (!next.children || childCount(next.children) === 0)) {
          return replaceLeaf(store, target, next, options)
        }
      }
    }

    overlay ??= new Overlay(store.index)
    const tx: Overlay<N> = overlay
    if (target) tx.remove(target.node)
    let children: N[]
    if (!next) {
      children = copyRemove(siblings, index)
    } else {
      const added: N[] = []
      const register = (node: N, parent: string, index: number, depth: number): TreeRejectionCategory | undefined => {
        const id = node.id
        if (tx.get(id)) return "duplicate_id"
        if (tx.size >= options.maxNodes) return "max_nodes"
        tx.size++
        tx.changes.set(id, { node, parent, index, depth })
        tx.touched.add(id)
        added.push(node)
      }
      const failure = register(next, parent, index, depth) ??
        admitChildren(next, depth + 1, root.id, options.maxNodes - tx.size, options, store, register)
      if (failure) return failure
      if (immutable || options.validateNode) for (const node of added) seal(node)
      if (options.validateNode) {
        for (const node of added) if (!accepted(node, options)) return "validation_failed"
      }
      children = target ? copyReplace(siblings, index, next) : copyInsert(siblings, index, next)
    }
    if (op !== "replace") {
      const start = index + (op === "insert" ? 1 : 0)
      // Without another op or validator, no one needs intermediate positions.
      // Defer sibling reindexing to commit instead of staging a wide overlay.
      if (count === 1 && !options.validateNode) shifted = { children, start }
      else {
        for (let i = start; i < children.length; i++) {
          const id = children[i].id
          tx.changes.set(id, { ...tx.get(id)!, index: i })
        }
      }
    }

    // Copy only the path back to the root. Defer ancestor schema checks so a
    // remove + insert may temporarily violate a nonempty-group constraint.
    while (entry) {
      const node = { ...entry.node, children }
      if (immutable || options.validateNode) seal(node)
      tx.changes.set(node.id, { ...entry, node })
      const above = entry.parent === root.id ? undefined : tx.get(entry.parent)
      children = copyReplace((above?.node ?? root).children as readonly N[], entry.index, node)
      entry = above
    }
    root = { ...root, children }
    if (immutable) {
      Object.freeze(children)
      Object.freeze(root)
    }
  }
  if (!overlay) return { changedEntries: 0, changedNodes: 0 }
  if (options.validateNode) {
    for (const entry of overlay.changes.values()) {
      if (entry && !accepted(entry.node, options)) return "validation_failed"
    }
  }
  for (const [id, entry] of overlay.changes) {
    if (entry) store.index.set(id, entry)
    else store.index.delete(id)
  }
  if (shifted) {
    for (let i = shifted.start; i < shifted.children.length; i++) {
      store.index.get(shifted.children[i].id)!.index = i
    }
  }
  store.root = root
  return {
    changedEntries: overlay.changes.size + (shifted ? shifted.children.length - shifted.start : 0),
    changedNodes: overlay.touched.size,
  }
}

export type TreeSessionStats = Readonly<{
  size: number
  commits: number
  /** Rejected top-level batches. The category counts also include reentrant attempts. */
  rejected: number
  lastChangedEntries: number
  /** Distinct IDs added, replaced or removed by the last commit. */
  lastChangedNodes: number
  totalChangedNodes: number
  lastRejectionCategory: TreeRejectionCategory | null
  rejectionsByCategory: Readonly<Partial<Record<TreeRejectionCategory, number>>>
  lastResyncReason: TreeResyncReason | null
  subscriberCount: number
}>

export type TreeSessionEvent<N extends SurfaceNode> =
  | { type: "commit"; snapshot: SurfaceTree<N>; changedEntries: number; changedNodes: number; size: number }
  | { type: "reject"; snapshot: SurfaceTree<N>; rejectionCategory: TreeRejectionCategory; resyncReason: TreeResyncReason }

export type TreeSession<N extends SurfaceNode> = {
  readonly size: number
  snapshot(): SurfaceTree<N>
  getNode(id: string): N | undefined
  apply(patches: readonly SurfacePatch<N>[]): SurfaceTree<N> | null
  stats(): TreeSessionStats
  subscribe(listener: (event: TreeSessionEvent<N>) => void): () => void
}

export function createTreeSession<N extends SurfaceNode>(
  root: SurfaceTree<N>, options?: TreeSessionOptions<N>,
): TreeSession<N> | null {
  try {
    const limits = resolveOptions(options)
    if (!limits) return null
    const store = initialize(root, limits, true)
    if (!store) return null
    let busy = false, commits = 0, rejected = 0, lastChangedEntries = 0
    let lastChangedNodes = 0, totalChangedNodes = 0
    let lastRejectionCategory: TreeRejectionCategory | null = null
    let lastResyncReason: TreeResyncReason | null = null
    const rejectionsByCategory: Partial<Record<TreeRejectionCategory, number>> = {}
    const subscribers = new Set<{ listener: (event: TreeSessionEvent<N>) => void }>()
    let notifyingRejection = false
    const notify = (event: TreeSessionEvent<N>) => {
      Object.freeze(event)
      // A listener can remove itself or another listener; new listeners start
      // with the next event. An observer failure must never affect a commit.
      for (const subscription of [...subscribers]) {
        if (!subscribers.has(subscription)) continue
        try { subscription.listener(event) } catch { /* isolate host callbacks */ }
      }
    }
    const reject = (category: TreeRejectionCategory) => {
      if (category !== "reentrant_apply") rejected++
      rejectionsByCategory[category] = (rejectionsByCategory[category] ?? 0) + 1
      lastRejectionCategory = category
      lastResyncReason = resyncReason(category)
      // Don't recursively notify if a rejection listener itself calls apply.
      if (subscribers.size && !notifyingRejection) {
        notifyingRejection = true
        try {
          notify({ type: "reject", snapshot: store.root, rejectionCategory: category, resyncReason: lastResyncReason })
        } finally {
          notifyingRejection = false
        }
      }
      return null
    }
    return {
      get size() { return store.index.size },
      snapshot: () => store.root,
      getNode: (id) => store.index.get(id)?.node,
      stats: () => ({
        size: store.index.size, commits, rejected, lastChangedEntries, lastChangedNodes, totalChangedNodes,
        lastRejectionCategory, rejectionsByCategory: { ...rejectionsByCategory }, lastResyncReason,
        subscriberCount: subscribers.size,
      }),
      subscribe(listener) {
        const subscription = { listener }
        subscribers.add(subscription)
        return () => { subscribers.delete(subscription) }
      },
      apply(patches) {
        if (busy) return reject("reentrant_apply")
        busy = true
        try {
          const result = transact(store, patches, limits)
          if (typeof result === "string") return reject(result)
          commits++
          lastChangedEntries = result.changedEntries
          lastChangedNodes = result.changedNodes
          totalChangedNodes += result.changedNodes
          if (subscribers.size) notify({ type: "commit", snapshot: store.root, ...result, size: store.index.size })
          return store.root
        } catch (error) {
          return reject(error === uncloneable ? "uncloneable_payload" : "invalid_input")
        } finally {
          busy = false
        }
      },
    }
  } catch {
    return null
  }
}

// The validated tree has sealed nodes and child arrays. Hooks may retain those
// references, so detach again for writable output, but do not rebuild an index.
function writableCopy<N extends SurfaceNode>(root: SurfaceTree<N>): SurfaceTree<N> {
  const ownership = { immutable: false }
  const result = detach(root, ownership)
  const stack: { children?: readonly SurfaceNode[] }[] = [result]
  while (stack.length) {
    const parent = stack.pop()!
    const src = parent.children!
    const dst = new Array<SurfaceNode>(src.length)
    for (let i = 0; i < src.length; i++) {
      const copy = detach(src[i], ownership)
      if (copy.children) stack.push(copy)
      dst[i] = copy
    }
    parent.children = dst
  }
  return result
}

// A linear stateless chain can transfer ownership of ONE index. Consume it
// before reading patch data (which may re-enter); branching an old snapshot
// simply rebuilds. Never trust mutable roots, changed limits or schema hooks.
const indexes = new WeakMap<object, { store: Store<SurfaceNode>; maxNodes: number; maxDepth: number }>()
export function patchTree<N extends SurfaceNode>(
  root: SurfaceTree<N>, patches: readonly SurfacePatch<N>[], options?: PatchTreeOptions<N>,
): SurfaceTree<N> | null {
  try {
    const limits = resolveOptions(options)
    if (!limits || !Array.isArray(patches) || patches.length > limits.maxPatches) return null
    const immutable = options?.immutable === true
    const cached = immutable && !limits.validateNode && indexes.get(root)
    const reusable = cached && cached.maxDepth === limits.maxDepth && cached.maxNodes === limits.maxNodes
    const store = reusable ? cached.store as Store<N> : initialize(root, limits, immutable)
    if (!store) return null
    if (reusable) indexes.delete(root)
    try {
      if (typeof transact(store, patches, limits) === "string") return null
    } finally {
      // Rejections and throwing inputs leave both root and index unchanged.
      if (reusable && store.root === root) indexes.set(root, cached)
    }
    if (!immutable) {
      if (limits.validateNode) return writableCopy(store.root)
      const slots: Index<SurfaceNode | undefined> = store.index
      for (const slot of slots.values()) slot.node = undefined
      spareSlots.set(store.root, slots)
    } else if (!limits.validateNode) {
      indexes.set(store.root, { store, maxNodes: limits.maxNodes, maxDepth: limits.maxDepth })
    }
    return store.root
  } catch {
    return null
  }
}
