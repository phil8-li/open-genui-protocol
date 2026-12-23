// The store of one surface: mutable child order, position hints, an undo log and lazy snapshots.
// It runs no host code, so nobody can read it during a transaction. The cost of a change follows the change, not the list.
import { arrayIndex, entryBytes, equal, fail, isRecord, jsonBytes, lookup, parsePointer, put, reuse } from "./protocol.ts"
import type { Json, JsonObject, SurfaceLimits, SurfaceOp, ViewNode, WireNode } from "./surface-types.ts"

/** What a node reads: pointers into the data, and the user's values that its action sends. */
type Links = { paths: string[]; inputs: string[] }

export type Entry = {
  readonly id: string
  type: string
  /** Frozen. Without id, type and children. */
  props: JsonObject
  parent: Entry | null
  kids: Entry[] | undefined
  /** Last known position. Never renumbered: `position` corrects it when somebody asks. */
  at: number
  ids: readonly string[] | undefined
  snap: WireNode | undefined
  /** The session's cached view of this node. */
  view: ViewNode | undefined
  links: Links | undefined
  /** Transactions that created it, changed its properties, and listed it as placed. */
  born: number
  changed: number
  placed: number
}

/** What the store must know about components. */
export type StoreRules = {
  container(type: string): boolean
  acts(type: string): boolean
  accepts(type: string, prop: string, value: Json): boolean
}

export type Commit = {
  placed: readonly string[]
  removed: readonly string[]
  /** Nodes from before whose view can differ: other properties, other bound values, or children for the first time. */
  updated: Entry[]
  /** Nodes that this commit put into the tree. A node that left and came back is here too. */
  fresh: readonly Entry[]
  /** Nodes whose `set` carried a value that their component does not accept. */
  invalid: readonly string[]
}

type Undo =
  | { op: "props"; entry: Entry; type: string; props: JsonObject }
  | { op: "insert"; entry: Entry }
  | { op: "remove"; entry: Entry; parent: Entry; at: number; gone: Entry[] }
  | { op: "move"; entry: Entry; parent: Entry; at: number }
  | { op: "kids"; entry: Entry; kids: Entry[] | undefined }
  /** The index lost and gained these entries. */
  | { op: "swap"; gone: readonly Entry[]; fresh: readonly Entry[] }
  | { op: "data"; data: Json | undefined; bytes: number }

/** Entries that wait for their id to come back, and the entries that were created. */
type Pool = { entries?: Map<string, Entry>; fresh: Entry[] }

const NONE: readonly never[] = Object.freeze([])

export const isBinding = (value: unknown): value is { $bind: string } =>
  isRecord(value) && Object.hasOwn(value, "$bind") && typeof value.$bind === "string"
export const isInputRef = (value: unknown): value is { $input: string } =>
  isRecord(value) && Object.hasOwn(value, "$input") && typeof value.$input === "string"

/** A binding is a whole property, a value directly inside an object property, or a value of `action.args`. Never deeper. */
function linksOf(props: JsonObject): Links | undefined {
  let links: Links | undefined
  const add = (value: Json): boolean => {
    if (isBinding(value)) (links ??= { paths: [], inputs: [] }).paths.push(value.$bind)
    else return false
    return true
  }
  for (const key in props) {
    const value = props[key]
    if (typeof value !== "object" || value === null || Array.isArray(value) || add(value)) continue
    for (const inner of Object.values(value)) add(inner)
    const args = key === "action" ? (value as JsonObject).args : undefined
    if (!isRecord(args)) continue
    for (const arg of Object.values(args as JsonObject)) {
      if (!add(arg) && isInputRef(arg)) (links ??= { paths: [], inputs: [] }).inputs.push(arg.$input)
    }
  }
  return links
}

/** Pointer to nodes, as a trie: a change of the data finds the nodes above, at and below its path without a scan. */
class PathIndex {
  entries: Set<Entry> | undefined
  below: Map<string, PathIndex> | undefined

  add(keys: readonly string[], entry: Entry, at = 0): void {
    if (at === keys.length) (this.entries ??= new Set()).add(entry)
    else {
      let next = (this.below ??= new Map()).get(keys[at])
      if (!next) this.below.set(keys[at], next = new PathIndex())
      next.add(keys, entry, at + 1)
    }
  }
  /** Returns true when nothing is left here. */
  delete(keys: readonly string[], entry: Entry, at = 0): boolean {
    if (at === keys.length) this.entries?.delete(entry)
    else if (this.below?.get(keys[at])?.delete(keys, entry, at + 1)) this.below.delete(keys[at])
    return !this.entries?.size && !this.below?.size
  }
  visit(keys: readonly string[], out: Set<Entry>, at = 0): void {
    if (this.entries) for (const entry of this.entries) out.add(entry)
    if (at < keys.length) this.below?.get(keys[at])?.visit(keys, out, at + 1)
    else if (this.below) for (const next of this.below.values()) next.visit(keys, out, at)
  }
}

/** Positions in `values` of one longest increasing subsequence. */
function increasing(values: readonly number[]): Set<number> {
  const tails: number[] = [], before = new Array<number>(values.length)
  for (let i = 0; i < values.length; i++) {
    let low = 0, high = tails.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (values[tails[middle]] < values[i]) low = middle + 1
      else high = middle
    }
    before[i] = low ? tails[low - 1] : -1
    tails[low] = i
  }
  const kept = new Set<number>()
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = before[i]) kept.add(i)
  return kept
}

function hasLongText(value: unknown, max: number): boolean {
  if (typeof value === "string") return value.length > max
  return typeof value === "object" && value !== null && Object.values(value).some((child) => hasLongText(child, max))
}

export class LiveTree {
  readonly root: Entry
  data: Json | undefined
  /** Nodes whose component can start an action. */
  readonly acting = new Set<Entry>()
  /** Input node id to the nodes whose action sends its value. */
  readonly senders = new Map<string, Set<Entry>>()
  private readonly index = new Map<string, Entry>()
  private readonly bound = new PathIndex()
  private readonly limits: SurfaceLimits
  private readonly rules: StoreRules
  private dataBytes = 0
  private stamp = 0
  private log: Undo[] = []
  private paths: string[][] = []
  private invalid: string[] = []
  private longest = 0

  constructor(id: string, limits: SurfaceLimits, rules: StoreRules) {
    this.root = { id, type: "", props: {}, parent: null, kids: [], at: 0, ids: undefined, snap: undefined, view: undefined, links: undefined, born: 0, changed: 0, placed: 0 }
    this.limits = limits
    this.rules = rules
  }

  get size(): number { return this.index.size }
  get(id: string): Entry | undefined { return this.index.get(id) }
  entries(): Iterable<Entry> { return this.index.values() }

  // ---------------------------------------------------------------- reading

  /** Usually the hint is right or a few steps off, because only siblings before it moved. */
  position(entry: Entry): number {
    const kids = entry.parent!.kids!
    if (kids[entry.at] === entry) return entry.at
    for (let step = 1; ; step++) {
      if (kids[entry.at + step] === entry) return entry.at += step
      if (kids[entry.at - step] === entry) return entry.at -= step
      if (entry.at + step >= kids.length && entry.at - step < 0) throw new Error("The child list lost a node")
    }
  }

  childIds(entry: Entry): readonly string[] {
    return entry.ids ??= entry.kids?.length ? Object.freeze(entry.kids.map((kid) => kid.id)) : NONE
  }

  snapshot(entry: Entry = this.root): WireNode {
    if (entry.snap) return entry.snap
    const node = { id: entry.id, type: entry.type, ...entry.props }
    return entry.snap = Object.freeze(entry.kids ? { ...node, children: Object.freeze(entry.kids.map((kid) => this.snapshot(kid))) } : node) as WireNode
  }

  // ---------------------------------------------------------------- transactions

  /** Applies every operation or none. Throws a Fault after it restored the state. */
  apply(patch: readonly SurfaceOp[], longest = 0): Commit {
    return this.run(longest, () => { for (let i = 0; i < patch.length; i++) this.step(patch[i], i) })
  }

  /** Takes a full snapshot. Nodes are matched by id, and what did not change stays the same object. */
  reset(children: readonly WireNode[], data: Json | undefined, longest = 0): Commit {
    return this.run(longest, () => {
      const pool = this.release(this.root.kids!)
      this.arrange(this.root, children, 1, pool)
      this.log.push({ op: "data", data: this.data, bytes: this.dataBytes })
      this.data = data === undefined ? undefined : reuse(this.data, data)
      this.dataBytes = jsonBytes(data)
      this.paths.push([])
      this.checkData()
    })
  }

  private run(longest: number, work: () => void): Commit {
    this.stamp++
    this.longest = longest
    try {
      work()
      return this.commit()
    } catch (error) {
      while (this.log.length) this.undo(this.log.pop()!)
      throw error
    } finally {
      if (this.log.length) this.log = []
      if (this.paths.length) this.paths = []
      if (this.invalid.length) this.invalid = []
    }
  }

  private undo(record: Undo): void {
    const { op } = record
    if (op === "props") {
      record.entry.type = record.type
      record.entry.props = record.props
    } else if (op === "insert") {
      record.entry.parent!.kids!.splice(this.position(record.entry), 1)
    } else if (op === "remove") {
      record.parent.kids!.splice(record.at, 0, record.entry)
      for (const node of record.gone) this.index.set(node.id, node)
    } else if (op === "move") {
      const { entry } = record
      entry.parent!.kids!.splice(this.position(entry), 1)
      record.parent.kids!.splice(record.at, 0, entry)
      entry.parent = record.parent
      entry.at = record.at
    } else if (op === "kids") {
      record.entry.kids = record.kids
      this.adopt(record.entry)
    } else if (op === "swap") {
      for (const node of record.fresh) this.index.delete(node.id)
      for (const node of record.gone) {
        this.index.set(node.id, node)
        this.adopt(node)
      }
      // A failure can come before the new child lists were logged, so set every parent again.
      if (record.gone.length) this.adopt(this.root)
    } else {
      this.data = record.data
      this.dataBytes = record.bytes
    }
  }

  private adopt(entry: Entry): void {
    entry.kids?.forEach((kid, at) => {
      kid.parent = entry
      kid.at = at
    })
  }

  private each(entry: Entry, visit: (entry: Entry) => void): void {
    visit(entry)
    if (entry.kids) for (const kid of entry.kids) this.each(kid, visit)
  }

  // ---------------------------------------------------------------- operations

  private step(op: SurfaceOp, i: number): void {
    if (op.op === "data") return this.write(op.path, Object.hasOwn(op, "value") ? op.value : undefined, i)
    if (op.op === "insert") {
      const parent = this.container(op.parentId, i), kids = parent.kids!, at = op.index ?? kids.length
      if (at > kids.length) fail("out_of_range", `Operation ${i} inserts at ${at}, but "${parent.id}" has ${kids.length} children.`)
      const pool: Pool = { fresh: [] }
      this.log.push({ op: "swap", gone: NONE, fresh: pool.fresh })
      const entry = this.admit(op.node, parent, at, this.depth(parent) + 1, pool)
      kids.splice(at, 0, entry)
      this.log.push({ op: "insert", entry })
      return
    }
    const entry = this.index.get(op.nodeId)
    if (!entry) return fail(op.nodeId === this.root.id ? "invalid_target" : "unknown_node", op.nodeId === this.root.id
      ? `Operation ${i} (${op.op}) names the surface itself.` : `Unknown node "${op.nodeId}" in operation ${i}.`)
    if (op.op === "set") this.set(entry, op.props, op.unset)
    else if (op.op === "append") {
      const prop = op.prop ?? "text", text = Object.hasOwn(entry.props, prop) ? entry.props[prop] : undefined
      if (typeof text !== "string") return fail("invalid_target", `Operation ${i} appends to "${prop}" of "${entry.id}", which is not a string.`)
      if (!op.text) return
      if (text.length + op.text.length > this.limits.maxTextLength) fail("max_text", `Operation ${i} makes "${prop}" of "${entry.id}" longer than ${this.limits.maxTextLength} characters.`)
      const next: Record<string, Json> = { ...entry.props }
      put(next, prop, text + op.text)
      this.setProps(entry, entry.type, Object.freeze(next))
    } else if (op.op === "remove") {
      const parent = entry.parent!, at = this.position(entry), gone: Entry[] = []
      this.each(entry, (node) => {
        gone.push(node)
        this.index.delete(node.id)
      })
      parent.kids!.splice(at, 1)
      this.log.push({ op: "remove", entry, parent, at, gone })
    } else if (op.op === "move") this.move(entry, op.parentId, op.index, i)
    else {
      if (op.node.id !== entry.id) fail("replacement_id_mismatch", `Operation ${i} replaces "${entry.id}" with a node named "${op.node.id}".`)
      const pool = this.release([entry])
      this.admit(op.node, entry.parent!, entry.at, this.depth(entry.parent!) + 1, pool)
    }
  }

  private container(id: string, i: number): Entry {
    const parent = id === this.root.id ? this.root : this.index.get(id)
    if (!parent) return fail("unknown_node", `Unknown parent "${id}" in operation ${i}.`)
    if (!parent.kids) {
      if (!this.rules.container(parent.type)) fail("invalid_target", `Operation ${i} puts a node into "${id}", which takes no children.`)
      this.log.push({ op: "kids", entry: parent, kids: undefined })
      parent.kids = []
    }
    return parent
  }

  private depth(entry: Entry): number {
    let depth = 0
    for (let up = entry.parent; up; up = up.parent) depth++
    return depth
  }

  private move(entry: Entry, parentId: string, index: number | undefined, i: number): void {
    const parent = this.container(parentId, i), from = entry.parent!
    for (let up: Entry | null = parent; up; up = up.parent) {
      if (up === entry) fail("invalid_move", `Operation ${i} moves "${entry.id}" into itself.`)
    }
    const room = parent.kids!.length - (parent === from ? 1 : 0), at = index ?? room
    if (at > room) fail("out_of_range", `Operation ${i} moves to ${at}, but "${parent.id}" has ${room} other children.`)
    const was = this.position(entry)
    if (parent === from && was === at) return
    const depth = this.depth(parent) + 1
    if (depth > this.depth(entry)) this.checkDepth(entry, depth)
    from.kids!.splice(was, 1)
    parent.kids!.splice(at, 0, entry)
    entry.parent = parent
    entry.at = at
    this.log.push({ op: "move", entry, parent: from, at: was })
  }

  private checkDepth(entry: Entry, depth: number): void {
    if (depth > this.limits.maxDepth) fail("max_depth", `Node "${entry.id}" is deeper than ${this.limits.maxDepth} levels.`)
    if (entry.kids) for (const kid of entry.kids) this.checkDepth(kid, depth + 1)
  }

  private set(entry: Entry, props: JsonObject | undefined, unset: readonly string[] | undefined): void {
    let next: Record<string, Json> | undefined
    if (unset?.some((key) => Object.hasOwn(entry.props, key))) {
      next = {}
      for (const key of Object.keys(entry.props)) if (!unset.includes(key)) put(next, key, entry.props[key])
    }
    if (props) for (const key of Object.keys(props)) {
      const now: JsonObject = next ?? entry.props
      if (Object.hasOwn(now, key) && equal(now[key], props[key])) continue
      // The last good value stays.
      if (!this.rules.accepts(entry.type, key, props[key])) this.invalid.push(entry.id)
      else {
        this.checkText(entry.id, props[key])
        put(next ??= { ...entry.props }, key, reuse(Object.hasOwn(now, key) ? now[key] : undefined, props[key]))
      }
    }
    if (next) this.setProps(entry, entry.type, Object.freeze(next))
  }

  private setProps(entry: Entry, type: string, props: JsonObject): void {
    if (entry.changed !== this.stamp) this.log.push({ op: "props", entry, type: entry.type, props: entry.props })
    entry.changed = this.stamp
    entry.type = type
    entry.props = props
  }

  private checkText(id: string, value: unknown): void {
    if (this.longest > this.limits.maxTextLength && hasLongText(value, this.limits.maxTextLength)) {
      fail("max_text", `Node "${id}" has text longer than ${this.limits.maxTextLength} characters.`)
    }
  }

  /** Takes subtrees out of the index. `admit` finds their entries again by id. */
  private release(roots: readonly Entry[]): Pool {
    const entries = new Map<string, Entry>(), fresh: Entry[] = []
    for (const root of roots) this.each(root, (node) => {
      this.index.delete(node.id)
      entries.set(node.id, node)
    })
    this.log.push({ op: "swap", gone: [...entries.values()], fresh })
    return { entries, fresh }
  }

  private admit(node: WireNode, parent: Entry, at: number, depth: number, pool: Pool): Entry {
    const { id, type, children, ...own } = node
    if (depth > this.limits.maxDepth) fail("max_depth", `Node "${id}" is deeper than ${this.limits.maxDepth} levels.`)
    if (id === this.root.id || this.index.has(id)) fail("duplicate_id", `Node id "${id}" exists already.`)
    if (this.index.size >= this.limits.maxNodes) fail("max_nodes", `The surface has more than ${this.limits.maxNodes} nodes.`)
    this.checkText(id, own)
    let entry = pool.entries?.get(id)
    if (entry) {
      const props = reuse(entry.props, own as JsonObject)
      if (props !== entry.props || type !== entry.type) this.setProps(entry, type, Object.freeze(props))
      entry.parent = parent
      entry.at = at
    } else {
      entry = { id, type, props: Object.freeze(own) as JsonObject, parent, kids: undefined, at, ids: undefined, snap: undefined, view: undefined, links: undefined, born: this.stamp, changed: 0, placed: 0 }
      pool.fresh.push(entry)
    }
    this.index.set(id, entry)
    if (children) this.arrange(entry, children, depth + 1, pool)
    else if (entry.kids) {
      this.log.push({ op: "kids", entry, kids: entry.kids })
      entry.kids = undefined
    }
    return entry
  }

  private arrange(entry: Entry, children: readonly WireNode[], depth: number, pool: Pool): void {
    const old = entry.kids, kids = children.map((child, at) => this.admit(child, entry, at, depth, pool))
    if (old && old.length === kids.length && old.every((kid, i) => kid === kids[i])) return
    if (entry.born !== this.stamp) this.log.push({ op: "kids", entry, kids: old })
    entry.kids = kids
  }

  // ---------------------------------------------------------------- data

  private write(path: string, value: Json | undefined, i: number): void {
    const keys = parsePointer(path)
    if (!keys) return fail("invalid_path", `Operation ${i} has a malformed path. Use a JSON pointer such as "/total" with at most 64 keys.`)
    const before = this.data, bytes = this.dataBytes
    // No data at all counts as an empty object, so a producer can start without it.
    const next = this.place(keys.length && before === undefined ? {} : before, keys, 0, value, i)
    if (before === undefined && keys.length) this.dataBytes += 2
    this.log.push({ op: "data", data: before, bytes })
    this.data = next
    this.checkData()
  }

  private place(node: Json | undefined, keys: string[], at: number, value: Json | undefined, i: number): Json | undefined {
    if (at === keys.length) {
      this.dataBytes += jsonBytes(value) - jsonBytes(node)
      this.paths.push(keys)
      return value === undefined ? undefined : reuse(node, value)
    }
    const key = keys[at], last = at === keys.length - 1
    const missing = () => fail("invalid_path", `Operation ${i} writes to a path whose parent "${keys[at - 1] ?? ""}" has no place "${key}".`)
    if (Array.isArray(node)) {
      const copy = node.slice()
      if (key === "-" && last && value !== undefined) {
        this.dataBytes += jsonBytes(value) + 1
        this.paths.push([...keys.slice(0, at), String(node.length)])
        copy.push(value)
      } else {
        const index = arrayIndex(key, node.length)
        if (index < 0) return missing()
        if (last && value === undefined) {
          this.dataBytes -= jsonBytes(node[index]) + 1
          // Every later item has a new position, so a binding to any of them can change.
          this.paths.push(keys.slice(0, at))
          copy.splice(index, 1)
        } else copy[index] = this.place(node[index], keys, at + 1, value, i)!
      }
      return Object.freeze(copy)
    }
    if (!isRecord(node)) return missing()
    const own = Object.hasOwn(node, key), copy: Record<string, Json> = {}
    if (!own && !last) return missing()
    if (last && value === undefined) {
      if (!own) return node
      this.dataBytes -= entryBytes(key, node[key] as Json)
      this.paths.push(keys)
      for (const name of Object.keys(node)) if (name !== key) put(copy, name, node[name])
      return Object.freeze(copy)
    }
    if (!own) this.dataBytes += entryBytes(key, undefined)
    const child = this.place(own ? node[key] as Json : undefined, keys, at + 1, value, i)
    Object.assign(copy, node)
    put(copy, key, child)
    return Object.freeze(copy)
  }

  private checkData(): void {
    if (this.dataBytes > this.limits.maxDataBytes) fail("max_data", `The surface data is larger than ${this.limits.maxDataBytes} bytes.`)
  }

  // ---------------------------------------------------------------- commit

  private attached(entry: Entry): boolean { return this.index.get(entry.id) === entry }

  private link(entry: Entry): void {
    if (this.rules.acts(entry.type)) this.acting.add(entry)
    const links = entry.links = linksOf(entry.props)
    if (!links) return
    for (const path of links.paths) {
      const keys = parsePointer(path)
      if (keys) this.bound.add(keys, entry)
    }
    for (const id of links.inputs) {
      const senders = this.senders.get(id)
      if (senders) senders.add(entry)
      else this.senders.set(id, new Set([entry]))
    }
  }

  private unlink(entry: Entry): void {
    this.acting.delete(entry)
    const { links } = entry
    if (!links) return
    entry.links = undefined
    for (const path of links.paths) {
      const keys = parsePointer(path)
      if (keys) this.bound.delete(keys, entry)
    }
    for (const id of links.inputs) {
      const senders = this.senders.get(id)
      if (senders?.delete(entry) && !senders.size) this.senders.delete(id)
    }
  }

  /** An ancestor has a cached snapshot only while all its descendants have one. */
  private stale(entry: Entry): void {
    entry.snap = undefined
    for (let up = entry.parent; up?.snap; up = up.parent) up.snap = undefined
  }

  /** Every check passed. From here nothing can fail. */
  private commit(): Commit {
    const { stamp, log } = this, placed: Entry[] = [], fresh: Entry[] = []
    let updated: Entry[] = [], toggled: Entry[] | undefined
    let gone: readonly Entry[] | undefined, before: { data: Json | undefined } | undefined
    const place = (entry: Entry) => {
      // A new node below a new parent is part of that parent's subtree.
      if (entry.placed === stamp || !this.attached(entry) || (entry.born === stamp && entry.parent!.born === stamp)) return
      entry.placed = stamp
      placed.push(entry)
    }
    const reorder = (entry: Entry) => {
      entry.ids = undefined
      this.stale(entry)
    }
    for (const record of log) {
      if (record.op === "insert") {
        place(record.entry)
        reorder(record.entry.parent!)
      } else if (record.op === "move") {
        place(record.entry)
        reorder(record.parent)
        reorder(record.entry.parent!)
      } else if (record.op === "remove") {
        gone = gone ? gone.concat(record.gone) : record.gone
        reorder(record.parent)
      } else if (record.op === "swap") {
        if (record.gone.length) gone = gone ? gone.concat(record.gone) : record.gone
        for (const entry of record.fresh) {
          if (!this.attached(entry)) continue
          fresh.push(entry)
          this.link(entry)
        }
      } else if (record.op === "kids") {
        const { entry } = record, kids = entry.kids ?? [], was = new Map(record.kids?.map((kid, at) => [kid, at]))
        const stayed = kids.filter((kid) => was.has(kid)), kept = increasing(stayed.map((kid) => was.get(kid)!))
        for (const kid of kids) if (!was.has(kid)) place(kid)
        stayed.forEach((kid, i) => { if (!kept.has(i)) place(kid) })
        // An unknown component is shown as text without children and as a group with them.
        if (!record.kids !== !entry.kids && entry.born !== stamp && this.attached(entry) && entry !== this.root) (toggled ??= []).push(entry)
        reorder(entry)
      } else if (record.op === "data") before ??= record
      else if (record.entry.born !== stamp && this.attached(record.entry)) {
        const { entry } = record
        if (entry.type === record.type && equal(entry.props, record.props)) entry.props = record.props
        else {
          updated.push(entry)
          this.stale(entry)
          this.unlink(entry)
          this.link(entry)
        }
      }
    }
    if (toggled) updated = [...new Set([...updated, ...toggled])]
    const removed: string[] = []
    if (gone) for (const entry of new Set(gone)) {
      if (this.attached(entry)) continue
      if (entry.born !== stamp) this.unlink(entry)
      const again = this.index.get(entry.id)
      if (!again) {
        if (entry.born !== stamp) removed.push(entry.id)
      } else if (entry.born !== stamp) {
        // Protocol 1 moves a node by remove and insert. With equal content it is still the same node.
        again.born = entry.born
        if (entry.changed !== stamp && again.type === entry.type && equal(again.props, entry.props)) {
          again.props = entry.props
          again.view = entry.view
        } else updated.push(again)
      }
    }
    if (before) this.rebind(before.data, updated)
    if (placed.length > 1) {
      const order = placed.map((entry) => ({ entry, depth: this.depth(entry), at: this.position(entry) }))
      order.sort((a, b) => a.depth - b.depth || b.at - a.at)
      order.forEach(({ entry }, i) => { placed[i] = entry })
    }
    return { placed: placed.length ? Object.freeze(placed.map((entry) => entry.id)) : NONE, removed: removed.length ? Object.freeze(removed) : NONE,
      updated, fresh, invalid: this.invalid }
  }

  private rebind(before: Json | undefined, updated: Entry[]): void {
    const touched = new Set<Entry>()
    for (const keys of this.paths) this.bound.visit(keys, touched)
    if (!touched.size) return
    for (const entry of updated) touched.delete(entry)
    for (const entry of touched) {
      // The link index is exact, so only the values need a comparison.
      if (entry.born !== this.stamp && entry.links!.paths.some((path) => !equal(lookup(before, path), lookup(this.data, path)))) updated.push(entry)
    }
  }
}
