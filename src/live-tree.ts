// The store of one surface: mutable child order, position hints, an undo log and lazy snapshots.
// A transaction stays open after `apply` and `reset` until the session calls `seal` or `revert`. Meanwhile the host can read the store, so every
// write to a cache is in the journal too. The cost of a change follows the change, not the list.
import { arrayIndex, childOf, deepFreeze, freezeProps, entryBytes, equal, fail, Fault, isRecord, isStateName, jsonBytes, jsonDepth, parsePointer, put, reuse, sharedBytes } from "./protocol.ts"
import type { Json, JsonObject, SurfaceLimits, SurfaceOp, ViewNode, WireNode, WireRoot } from "./surface-types.ts"

/** What a node reads: pointers into the data, names of local values, and the user's values that its action sends. */
type Links = {
  paths: (readonly string[])[]; names: string[]; inputs: string[]
  /** The only thing that the node reads is this property, and nothing else decides how the node looks. */
  quick: string | undefined
}

/** The properties of a wire node. */
function ownProps(node: WireNode): JsonObject {
  // A loop is faster than a rest pattern, and most nodes have few properties.
  const own: Record<string, Json> = {}
  for (const key in node) if (key !== "id" && key !== "type" && key !== "children") put(own, key, node[key])
  return own
}

export class Entry {
  readonly id: string
  type: string
  parent: Entry | null
  kids: Entry[] | undefined
  /** Last known position. Never renumbered: `position` corrects it when somebody asks. */
  at: number
  ids: readonly string[] | undefined = undefined
  snap: WireNode | undefined = undefined
  /** The session's cached view of this node. */
  view: ViewNode | undefined = undefined
  /** In place of `view` after a change of the one value that the node reads: that value as it is shown now. The next reader makes the view. */
  shown: Json | undefined = undefined
  links: Links | undefined = undefined
  /** The transactions that created it, last changed its properties, last listed it as placed and as updated, and last updated `shown`. */
  readonly born: number
  changed = 0
  placed = 0
  listed = 0
  settled = 0
  /** The transaction that wrote down its caches. */
  kept = 0
  /** The node as it came, until somebody needs its properties. Most nodes of a long list are never read. */
  private wire: WireNode | undefined
  private made: JsonObject | undefined

  constructor(id: string, type: string, wire: WireNode | undefined, props: JsonObject | undefined, parent: Entry | null, at: number, born: number) {
    this.id = id
    this.type = type
    this.parent = parent
    this.kids = undefined
    this.at = at
    this.born = born
    this.wire = wire
    this.made = props
  }
  /** Without id, type and children. Private to the session until a view or a snapshot freezes it, so change only a copy. */
  get props(): JsonObject {
    if (this.made) return this.made
    this.made = ownProps(this.wire!)
    this.wire = undefined
    return this.made
  }
  set props(props: JsonObject) {
    this.made = props
    this.wire = undefined
  }
  /** The properties, and maybe id, type and children beside them. */
  get source(): JsonObject { return this.made ?? this.wire as unknown as JsonObject }
}

/** One local value. Replaced and never changed. */
export type Cell = Readonly<{
  /** A producer, the host or the compiler named it. The user's value of a name that is gone waits here. */
  declared: boolean
  initial: Json | undefined
  /** What everybody sees. */
  value: Json | undefined
  /** The user chose it, so no event changes it. */
  touched: boolean
  /** What the user typed for a number, for example "1.", and the control that wrote it. */
  text?: string | undefined
  by?: string | undefined
}>
const ABSENT: Cell = Object.freeze({ declared: false, initial: undefined, value: undefined, touched: false })
const cellBytes = (name: string, cell: Cell | undefined, { maxDataBytes, maxDepth }: SurfaceLimits): number =>
  // The compiler writes a growing text again and again, so its size is not counted character by character.
  isDerived(name) ? typeof cell?.value === "string" ? cell.value.length : sharedBytes(cell?.value, maxDataBytes, jsonDepth(maxDepth))
  : cell && (cell.declared || cell.touched) ? entryBytes(name, cell.initial) + (cell.touched ? jsonBytes(cell.value) : 0) : 0
/** Calculated by the compiler. No event can write such a name. */
export const isDerived = (name: string): boolean => name[0] === "="
/** What a reader of `{ $state: name }` gets. A calculated value without a result is null in the store and absent for a reader. */
export const seen = (name: string, cell: Cell | undefined): Json | undefined => !cell?.declared || (isDerived(name) && cell.value === null) ? undefined : cell.value

/** What the store must know about components. */
export type StoreRules = {
  container(type: string): boolean
  acts(type: string): boolean
  accepts(type: string, prop: string, value: Json): boolean
  /** The component has a control that writes a local value. */
  keyed(type: string): boolean
  /** Only the value of this one property can change how the node looks. */
  quick(type: string, props: JsonObject, prop: string): boolean
  /** The value as it is shown, or undefined when the component cannot use it. */
  fit(type: string, prop: string, value: Json | undefined): Json | undefined
}

export type Commit = {
  placed: readonly string[]
  removed: readonly string[]
  /** Nodes from before whose view can differ: other properties, other bound values, or children for the first time. */
  updated: Entry[]
  /** Nodes that this commit created. A node that left in an earlier commit and came back is here too. */
  fresh: readonly Entry[]
  /** Nodes whose `set` carried a value that their component does not accept. */
  invalid: readonly string[]
  /** Local values that had no declaration before. */
  declared?: ReadonlySet<string> | undefined
}

/** The caches of one node before a transaction, or those of many nodes that show one value. */
type Mark =
  | { entry: Entry; view: ViewNode | undefined; shown: Json | undefined; snap: WireNode | undefined; ids: readonly string[] | undefined; links: Links | undefined; acting: boolean }
  /** `list` from `from` up to `to`: each one showed `was`. `views`: a node of them and its view in turn, when it had no `shown`. */
  | { entry?: undefined; list: readonly Entry[]; from: number; to: number; was: Json | undefined; views: (Entry | ViewNode | undefined)[] }
/** An open transaction. Host code can run before it ends. */
type Open = { stamp: number; marks: Mark[]; log: Undo[] | undefined; pool: Map<string, Entry> | undefined; fresh: Entry[] | undefined }

type Undo =
  | { op: "props"; entry: Entry; type: string; props: JsonObject }
  | { op: "insert"; entry: Entry; into: Entry; start: number; items: Entry[] }
  | { op: "remove"; entry: Entry; parent: Entry; at: number }
  | { op: "move"; entry: Entry; parent: Entry; at: number; into: Entry }
  | { op: "kids"; entry: Entry; kids: Entry[] | undefined }
  | { op: "data"; data: Json | undefined; bytes: number }
  | { op: "cell"; name: string; cell: Cell | undefined; bytes: number }
  | { op: "cells"; cells: Map<string, Cell>; names: number; bytes: number }

const NONE: readonly never[] = Object.freeze([])
const NO_DATA: JsonObject = Object.freeze({})
/** Longer runs of inserts are put in place in parts, because a call has a limit of arguments. */
const MAX_RUN = 4096

/** Keys beside `$bind` are skipped, like every key that this version does not know. Without a pointer such an object is ordinary content. */
export const isBinding = (value: unknown): value is { $bind: string } =>
  isRecord(value) && Object.hasOwn(value, "$bind") && typeof value.$bind === "string" && (value.$bind[0] === "/" || Object.keys(value).length === 1)
export const isInputRef = (value: unknown): value is { $input: string } =>
  isRecord(value) && Object.hasOwn(value, "$input") && typeof value.$input === "string"

/** The name in `{ $state: name }`. It is a reference only while the name is declared. Otherwise the object is ordinary content, except for a calculated name: that one is empty. */
export function stateRef(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.$state !== "string" || !Object.hasOwn(value, "$state")) return undefined
  for (const key in value) if (key !== "$state") return undefined
  return isDerived(value.$state) || isStateName(value.$state) ? value.$state : undefined
}

/** A reference is a whole property, a value directly inside an object property, or a value of `action.args`. Never deeper.
 * `source` can also have the id, the type and the children of the node. */
function linksOf(source: JsonObject, keyed: boolean): Links | undefined {
  let links: Links | undefined, whole = 0
  const get = (): Links => links ??= { paths: [], names: [], inputs: [], quick: undefined }
  const add = (value: Json): boolean => {
    if (typeof value !== "object" || value === null) return false
    if (isBinding(value)) {
      const keys = parsePointer(value.$bind)
      if (keys) get().paths.push(keys)
      return true
    }
    const name = stateRef(value)
    if (name === undefined) return false
    get().names.push(name)
    return true
  }
  for (const key in source) {
    const value = source[key]
    if (typeof value !== "object" || value === null) {
      if (keyed && key === "stateKey" && isStateName(value)) get().names.push(value)
      continue
    }
    if (Array.isArray(value)) continue
    if (add(value)) {
      if (links && links.paths.length + links.names.length === ++whole) links.quick = key
      continue
    }
    for (const inner in value) add((value as JsonObject)[inner])
    const args = key === "action" ? (value as JsonObject).args : undefined
    if (!isRecord(args)) continue
    for (const name in args) {
      const arg = args[name] as Json
      if (!add(arg) && isInputRef(arg)) get().inputs.push(arg.$input)
    }
  }
  if (links && (links.paths.length + links.names.length !== 1 || links.inputs.length)) links.quick = undefined
  return links
}

type Touch = (entries: ReadonlySet<Entry>, before: Json | undefined, after: Json | undefined) => void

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
  /** Both versions of the data go down together. Where they are the same object, nothing below can differ. */
  visit(keys: readonly string[], before: Json | undefined, after: Json | undefined, touch: Touch, at = 0): void {
    if (before === after) return
    if (this.entries?.size) touch(this.entries, before, after)
    if (at < keys.length) this.below?.get(keys[at])?.visit(keys, childOf(before, keys[at]), childOf(after, keys[at]), touch, at + 1)
    else if (this.below) for (const [key, next] of this.below) next.visit(keys, childOf(before, key), childOf(after, key), touch, at)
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
  /** Local values by name. Derived ones too. */
  private cells = new Map<string, Cell>()
  private readonly named = new Map<string, Set<Entry>>()
  /** How many names producers and the host declared, and a number that changes with each local value that is not derived. */
  private names = 0
  stateVersion = 0
  private stateBytes = 0
  private dataBytes = 0
  private stamp = 0
  // One transaction. Empty parts stay undefined, because most events change one property of one node.
  private log: Undo[] | undefined
  /** Entries that left the index. An entry comes back when its id does, so a node keeps identity. */
  private pool: Map<string, Entry> | undefined
  private fresh: Entry[] | undefined
  private paths: (readonly string[])[] | undefined
  /** Neighbouring inserts of one parent. They enter its child list with one splice, before any other operation looks at a list. */
  private batch: { parent: Entry; depth: number; start: number; items: Entry[] } | undefined
  private invalid: string[] | undefined
  private longest = 0
  private open: Open | undefined

  constructor(id: string, limits: SurfaceLimits, rules: StoreRules) {
    this.root = new Entry(id, "", undefined, {}, null, 0, 0)
    this.root.kids = []
    this.limits = limits
    this.rules = rules
  }

  get size(): number { return this.index.size }
  get(id: string): Entry | undefined { return this.index.get(id) }
  entries(): Iterable<Entry> { return this.index.values() }

  // ---------------------------------------------------------------- reading

  /** Usually the hint is right or a few steps off, because only siblings before it moved. */
  position(entry: Entry, kids = entry.parent!.kids!): number {
    const { at } = entry
    if (at < kids.length && kids[at] === entry) return at
    // A read outside of the list is slow: V8 looks up a negative index as a name.
    for (let up = at + 1, down = Math.min(at, kids.length) - 1; up < kids.length || down >= 0; up++, down--) {
      if (up < kids.length && kids[up] === entry) return entry.at = up
      if (down >= 0 && kids[down] === entry) return entry.at = down
    }
    throw new Error("The child list lost a node")
  }

  childIds(entry: Entry): readonly string[] {
    if (entry.ids) return entry.ids
    this.keep(entry)
    return entry.ids = entry.kids?.length ? Object.freeze(entry.kids.map((kid) => kid.id)) : NONE
  }

  snapshot(entry: Entry = this.root): WireNode {
    if (entry.snap) return entry.snap
    this.keep(entry)
    const { source } = entry, node: Record<string, unknown> = { id: entry.id, type: entry.type }
    for (const key in source) if (key !== "id" && key !== "type" && key !== "children") put(node, key, deepFreeze(source[key]))
    if (entry.kids) node.children = Object.freeze(entry.kids.map((kid) => this.snapshot(kid)))
    return entry.snap = Object.freeze(node) as WireNode
  }

  /** The view of a node whose only read value changed since the last one. */
  viewOf(entry: Entry): ViewNode {
    this.keep(entry)
    const props: Record<string, Json> = { ...entry.props }
    put(props, entry.links!.quick!, entry.shown!)
    entry.shown = undefined
    return entry.view = Object.freeze({ id: entry.id, type: entry.type, props: freezeProps(props) })
  }

  cell(name: string): Cell | undefined { return this.cells.get(name) }
  /** The value behind `{ $state: name }`. */
  local(name: string): Cell | undefined {
    const cell = this.cells.get(name)
    return cell?.declared ? cell : undefined
  }
  allCells(): Iterable<[string, Cell]> { return this.cells }
  get hasState(): boolean { return this.names > 0 }

  // ---------------------------------------------------------------- transactions

  /** Opens a transaction without an operation. */
  hold(): void { this.open = { stamp: ++this.stamp, marks: [], log: undefined, pool: undefined, fresh: undefined } }
  /** The transaction is final. */
  seal(): void { this.open = undefined }
  /** Before a write to a cache of this node. New nodes go away as a whole, so they need no record. */
  keep(entry: Entry): void {
    const { open } = this
    if (!open || entry.kept === open.stamp || entry.born === open.stamp) return
    entry.kept = open.stamp
    open.marks.push({ entry, view: entry.view, shown: entry.shown, snap: entry.snap, ids: entry.ids, links: entry.links, acting: this.acting.has(entry) })
  }
  /** Ends the transaction as if it never began. Every node has the same cached objects again. */
  revert(): void {
    const { open } = this
    if (!open) return
    this.open = undefined
    const { stamp, marks, log, pool, fresh } = open
    for (let i = marks.length - 1; i >= 0; i--) {
      const mark = marks[i], { entry } = mark
      if (!entry) {
        const { list, was, views } = mark
        for (let at = mark.from; at < mark.to; at++) {
          list[at].view = undefined
          list[at].shown = was
        }
        for (let at = 0; at < views.length; at += 2) {
          const one = views[at] as Entry
          one.view = views[at + 1] as ViewNode | undefined
          one.shown = undefined
        }
        continue
      }
      // The old links, and not a new calculation: that reads the catalog of the host.
      if (entry.links !== mark.links) {
        this.unlink(entry)
        if (mark.links) this.attach(entry, mark.links)
      }
      if (mark.acting) this.acting.add(entry)
      else this.acting.delete(entry)
      entry.view = mark.view
      entry.shown = mark.shown
      entry.snap = mark.snap
      entry.ids = mark.ids
    }
    if (log) for (let i = log.length - 1; i >= 0; i--) this.undo(log[i])
    if (fresh) for (const entry of fresh) {
      this.unlink(entry)
      this.index.delete(entry.id)
    }
    if (pool) {
      for (const entry of pool.values()) if (entry.born !== stamp) {
        this.index.set(entry.id, entry)
        this.adopt(entry)
      }
      this.adopt(this.root)
    }
  }

  /** Applies every operation or none. Throws after it restored the state. After a success the transaction is open. */
  apply(patch: readonly SurfaceOp[], longest = 0): Commit {
    return this.run(longest, () => {
      for (let i = 0; i < patch.length; i++) {
        try {
          this.step(patch[i])
        } catch (error) {
          throw error instanceof Fault ? new Fault(error.code, `${error.message} in operation ${i}`) : error
        }
      }
    })
  }

  /** Takes a full snapshot. Nodes are matched by id, and what did not change stays the same object. */
  reset({ children, data, state }: WireRoot, longest = 0): Commit {
    return this.run(longest, () => {
      for (const kid of this.root.kids!) this.release(kid)
      this.arrange(this.root, children, 1)
      this.note({ op: "data", data: this.data, bytes: this.dataBytes })
      this.data = data === undefined ? undefined : reuse(this.data, data)
      this.dataBytes = jsonBytes(data)
      this.paths = [[]]
      if (state || this.cells.size) this.redeclare(state)
      this.checkData()
    })
  }

  private run(longest: number, work: () => void): Commit {
    this.hold()
    this.longest = longest
    const open = this.open!
    let done = false
    try {
      work()
      this.place()
      const commit = this.commit()
      done = true
      return commit
    } finally {
      if (!done) this.place()
      open.log = this.log
      open.pool = this.pool
      open.fresh = this.fresh
      if (!done) this.revert()
      this.log = this.pool = this.fresh = this.paths = this.invalid = this.batch = undefined
    }
  }

  private note(record: Undo): void {
    if (this.log) this.log.push(record)
    else this.log = [record]
  }

  /** Puts lists, properties and data back. A later operation can have given the entry another parent, so each record names its list.
   * The index and the parents of pooled entries follow once at the end. */
  private undo(record: Undo): void {
    if (record.op === "data") {
      this.data = record.data
      this.dataBytes = record.bytes
      return
    }
    if (record.op === "cell") {
      if (record.cell) this.cells.set(record.name, record.cell)
      else this.cells.delete(record.name)
      if (!record.cell?.declared) this.names--
      this.stateBytes = record.bytes
      return
    }
    if (record.op === "cells") {
      this.cells = record.cells
      this.names = record.names
      this.stateBytes = record.bytes
      return
    }
    // The list is as it was right after the inserts.
    if (record.op === "insert") return void record.into.kids!.splice(record.start, record.items.length)
    const { entry } = record
    if (record.op === "props") {
      entry.type = record.type
      entry.props = record.props
    } else if (record.op === "kids") entry.kids = record.kids
    else {
      if (record.op === "move") record.into.kids!.splice(this.position(entry, record.into.kids), 1)
      record.parent.kids!.splice(record.at, 0, entry)
      entry.parent = record.parent
      entry.at = record.at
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

  private step(op: SurfaceOp): void {
    if (op.op === "insert") return this.insert(op.parentId, op.index, op.node)
    if (this.batch) this.place()
    if (op.op === "data") return this.write(op.path, Object.hasOwn(op, "value") ? op.value : undefined)
    if (op.op === "state") return this.declare(op.name, op.value)
    const entry = this.index.get(op.nodeId)
    if (!entry) return fail(op.nodeId === this.root.id ? "invalid_target" : "unknown_node", op.nodeId === this.root.id
      ? `The surface itself cannot be the target` : `Unknown node "${op.nodeId}"`)
    if (op.op === "set") this.set(entry, op.props, op.unset)
    else if (op.op === "append") {
      const prop = op.prop ?? "text", text = Object.hasOwn(entry.props, prop) ? entry.props[prop] : undefined
      if (typeof text !== "string") return fail("invalid_target", `Property "${prop}" of "${entry.id}" is not a string`)
      if (!op.text) return
      if (text.length + op.text.length > this.limits.maxTextLength) fail("max_text", `Node "${entry.id}" gets text longer than ${this.limits.maxTextLength} characters`)
      const next: Record<string, Json> = { ...entry.props }
      put(next, prop, text + op.text)
      this.setProps(entry, entry.type, next)
    } else if (op.op === "remove") {
      const parent = entry.parent!, at = this.position(entry)
      this.release(entry)
      parent.kids!.splice(at, 1)
      this.note({ op: "remove", entry, parent, at })
    } else if (op.op === "move") this.move(entry, op.parentId, op.index)
    else {
      if (op.node.id !== entry.id) fail("replacement_id_mismatch", `The replacement of "${entry.id}" has the id "${op.node.id}"`)
      if (!entry.kids && !op.node.children) return this.renew(entry, op.node)
      this.release(entry)
      this.admit(op.node, entry.parent!, entry.at, this.depth(entry.parent!) + 1)
    }
  }

  private insert(parentId: string, index: number | undefined, node: WireNode): void {
    const parent = this.container(parentId), kids = parent.kids!
    let batch = this.batch
    if (batch && batch.parent !== parent) batch = this.place()
    const total = kids.length + (batch ? batch.items.length : 0), at = index ?? total
    if (at > total) fail("out_of_range", `Index ${at} is past the ${total} children of "${parent.id}"`)
    if (batch && (at < batch.start || at > batch.start + batch.items.length || batch.items.length >= MAX_RUN)) batch = this.place()
    batch ??= this.batch = { parent, depth: this.depth(parent) + 1, start: at, items: [] }
    const entry = this.admit(node, parent, at, batch.depth), { start, items } = batch
    if (at === start + items.length) items.push(entry)
    else items.splice(at - start, 0, entry)
  }

  /** Ends the run of inserts. */
  private place(): undefined {
    const { batch } = this
    if (!batch) return undefined
    this.batch = undefined
    const { parent, start, items } = batch, kids = parent.kids!
    if (!items.length) return undefined
    if (start === kids.length) for (const entry of items) kids.push(entry)
    else kids.splice(start, 0, ...items)
    for (let i = 0; i < items.length; i++) items[i].at = start + i
    this.note({ op: "insert", entry: items[0], into: parent, start, items })
    return undefined
  }

  private container(id: string): Entry {
    const parent = id === this.root.id ? this.root : this.index.get(id)
    if (!parent) return fail("unknown_node", `Unknown parent "${id}"`)
    // A start can give such a node an empty list. That does not make it a container.
    if (!this.rules.container(parent.type)) fail("invalid_target", `Node "${id}" takes no children`)
    if (!parent.kids) {
      this.note({ op: "kids", entry: parent, kids: undefined })
      parent.kids = []
    }
    return parent
  }

  private depth(entry: Entry): number {
    let depth = 0
    for (let up = entry.parent; up; up = up.parent) depth++
    return depth
  }

  private move(entry: Entry, parentId: string, index: number | undefined): void {
    const parent = this.container(parentId), from = entry.parent!
    for (let up: Entry | null = parent; up; up = up.parent) {
      if (up === entry) fail("invalid_move", `Node "${entry.id}" cannot move into itself`)
    }
    const room = parent.kids!.length - (parent === from ? 1 : 0), at = index ?? room
    if (at > room) fail("out_of_range", `Index ${at} is past the ${room} other children of "${parent.id}"`)
    const was = this.position(entry)
    if (parent === from && was === at) return
    const depth = this.depth(parent) + 1
    if (depth > this.depth(entry)) this.checkDepth(entry, depth)
    from.kids!.splice(was, 1)
    parent.kids!.splice(at, 0, entry)
    entry.parent = parent
    entry.at = at
    this.note({ op: "move", entry, parent: from, at: was, into: parent })
  }

  private checkDepth(entry: Entry, depth: number): void {
    if (depth > this.limits.maxDepth) fail("max_depth", `Node "${entry.id}" is deeper than ${this.limits.maxDepth} levels`)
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
      if (!this.rules.accepts(entry.type, key, props[key])) (this.invalid ??= []).push(entry.id)
      else {
        this.checkText(entry.id, props[key])
        put(next ??= { ...entry.props }, key, reuse(Object.hasOwn(now, key) ? now[key] : undefined, props[key]))
      }
    }
    if (next) this.setProps(entry, entry.type, next)
  }

  private setProps(entry: Entry, type: string, props: JsonObject): void {
    if (entry.changed !== this.stamp) {
      // Somebody read this node, so the change is told against the view that they would get now.
      if (entry.shown !== undefined) this.viewOf(entry)
      this.note({ op: "props", entry, type: entry.type, props: entry.props })
    }
    entry.changed = this.stamp
    entry.type = type
    entry.props = props
  }

  private checkText(id: string, value: unknown): void {
    if (this.longest > this.limits.maxTextLength && hasLongText(value, this.limits.maxTextLength)) {
      fail("max_text", `Node "${id}" has text longer than ${this.limits.maxTextLength} characters`)
    }
  }

  /** Takes a subtree out of the index. `admit` finds its entries again by id. */
  private release(entry: Entry): void {
    const pool = this.pool ??= new Map()
    this.each(entry, (node) => {
      this.index.delete(node.id)
      pool.set(node.id, node)
    })
  }

  private admit(node: WireNode, parent: Entry, at: number, depth: number): Entry {
    const { id, type, children } = node
    if (depth > this.limits.maxDepth) fail("max_depth", `Node "${id}" is deeper than ${this.limits.maxDepth} levels`)
    if (id === this.root.id || this.index.has(id)) fail("duplicate_id", `Node id "${id}" exists already`)
    if (this.index.size >= this.limits.maxNodes) fail("max_nodes", `The surface has more than ${this.limits.maxNodes} nodes`)
    let entry = this.pool?.get(id)
    if (entry) {
      this.renew(entry, node)
      entry.parent = parent
      entry.at = at
    } else {
      // A container gets its properties at once: its wire node would keep every first child in memory.
      const own = children || this.longest > this.limits.maxTextLength ? ownProps(node) : undefined
      if (own) this.checkText(id, own)
      entry = new Entry(id, type, node, own, parent, at, this.stamp)
      ;(this.fresh ??= []).push(entry)
    }
    this.index.set(id, entry)
    if (children) this.arrange(entry, children, depth + 1)
    else if (entry.kids) {
      this.note({ op: "kids", entry, kids: entry.kids })
      entry.kids = undefined
    }
    return entry
  }

  /** Gives an entry the type and the properties of a wire node. */
  private renew(entry: Entry, node: WireNode): void {
    const own = ownProps(node)
    this.checkText(node.id, own)
    const props = reuse(entry.props, own)
    if (props !== entry.props || node.type !== entry.type) this.setProps(entry, node.type, props)
  }

  private arrange(entry: Entry, children: readonly WireNode[], depth: number): void {
    const old = entry.kids, kids: Entry[] = []
    for (let at = 0; at < children.length; at++) kids.push(this.admit(children[at], entry, at, depth))
    if (old && old.length === kids.length && old.every((kid, i) => kid === kids[i])) return
    // The first list of a new node needs no record. A later one does: earlier records can name the old list.
    if (old || entry.born !== this.stamp) this.note({ op: "kids", entry, kids: old })
    entry.kids = kids
  }

  // ---------------------------------------------------------------- data

  private write(path: string, value: Json | undefined): void {
    const keys = parsePointer(path)
    if (!keys) return fail("invalid_path", `The path is not a JSON pointer such as "/total" with at most 64 keys`)
    const before = this.data, bytes = this.dataBytes
    // No data at all counts as an empty object, so a producer can start without it.
    const root = keys.length && before === undefined ? NO_DATA : before, next = this.put(root, keys, 0, value)
    if (next === root) return
    if (root !== before) this.dataBytes += 2
    this.note({ op: "data", data: before, bytes })
    this.data = next
    this.checkData()
  }

  private put(node: Json | undefined, keys: readonly string[], at: number, value: Json | undefined): Json | undefined {
    if (at === keys.length) {
      this.dataBytes += jsonBytes(value) - jsonBytes(node)
      this.mark(keys)
      return value === undefined ? undefined : reuse(node, value)
    }
    const key = keys[at], last = at === keys.length - 1
    const missing = () => fail("invalid_path", `The data has no place "/${keys.slice(0, at + 1).join("/").slice(0, 200)}"`)
    if (Array.isArray(node)) {
      // `slice` copies an unfrozen list as one block. A list that a reader has is frozen, and an indexed copy of it is faster.
      let copy: Json[]
      if (!Object.isFrozen(node)) copy = node.slice()
      else {
        copy = new Array<Json>(node.length)
        for (let i = 0; i < node.length; i++) copy[i] = node[i]
      }
      if (key === "-" && last && value !== undefined) {
        this.dataBytes += jsonBytes(value) + 1
        this.mark([...keys.slice(0, at), String(node.length)])
        copy.push(value)
      } else {
        const index = arrayIndex(key, node.length)
        if (index < 0) return missing()
        if (last && value === undefined) {
          this.dataBytes -= jsonBytes(node[index]) + 1
          // Every later item has a new position, so a binding to any of them can change.
          this.mark(keys.slice(0, at))
          copy.splice(index, 1)
        } else copy[index] = this.put(node[index], keys, at + 1, value)!
      }
      return copy
    }
    if (!isRecord(node)) return missing()
    const own = Object.hasOwn(node, key)
    if (!own && !last) return missing()
    if (last && value === undefined) {
      if (!own) return node
      this.dataBytes -= entryBytes(key, node[key] as Json)
      this.mark(keys)
      const copy: Record<string, Json> = {}
      for (const name of Object.keys(node)) if (name !== key) put(copy, name, node[name])
      return copy
    }
    if (!own) this.dataBytes += entryBytes(key, undefined)
    // Spread, not Object.assign: an own "__proto__" key must stay a key.
    const next: Record<string, Json> = { ...node as JsonObject }
    put(next, key, this.put(own ? node[key] as Json : undefined, keys, at + 1, value))
    return next
  }

  private mark(keys: readonly string[]): void { (this.paths ??= []).push(keys) }

  private checkData(): void {
    if (this.dataBytes + this.stateBytes > this.limits.maxDataBytes) fail("max_data", `The surface data is larger than ${this.limits.maxDataBytes} bytes`)
  }

  // ---------------------------------------------------------------- local values

  /** A producer writes the default. The user's value stays. */
  private declare(name: string, value: Json): void {
    const old = this.cells.get(name)
    if (old?.declared && equal(old.initial, value)) return
    this.note({ op: "cell", name, cell: old, bytes: this.stateBytes })
    this.define(name, reuse(old?.initial, value), old)
    this.checkData()
  }
  private define(name: string, initial: Json, old: Cell | undefined): void {
    if (!old?.declared) this.names++
    const cell: Cell = old?.touched ? { ...old, declared: true, initial } : { declared: true, initial, value: initial, touched: false }
    this.stateBytes += cellBytes(name, cell, this.limits) - cellBytes(name, old, this.limits)
    this.cells.set(name, cell)
    this.stateVersion++
    if (this.names > this.maxState) fail("max_data", `The surface declares more than ${this.maxState} local values`)
  }
  private get maxState(): number { return this.limits.maxState ?? 256 }
  /** A new start declares every name again. Derived values belong to the run that ended. */
  private redeclare(state: JsonObject | undefined): void {
    const old = this.cells
    this.note({ op: "cells", cells: old, names: this.names, bytes: this.stateBytes })
    this.cells = new Map()
    this.names = this.stateBytes = 0
    this.stateVersion++
    for (const [name, cell] of old) if (cell.touched) {
      const waiting: Cell = { ...cell, declared: false, initial: undefined }
      this.cells.set(name, waiting)
      this.stateBytes += cellBytes(name, waiting, this.limits)
    }
    for (const name in state) {
      const before = old.get(name), kept = this.cells.get(name)
      this.define(name, reuse(before?.initial, state[name]), kept)
    }
  }

  /** Writes outside of an event: the user, the host or the compiler. `null` gives a name back to its default. The caller checked names and
   * types. Returns the nodes that can look different, or undefined when the store is full and nothing changed. */
  assign(values: ReadonlyMap<string, Pick<Cell, "value" | "touched" | "text" | "by"> | null>): Entry[] | undefined {
    const next: [string, Cell, Cell][] = []
    let { names, stateBytes, cells: { size } } = this
    for (const [name, write] of values) {
      const old = this.cells.get(name) ?? ABSENT, derived = isDerived(name)
      const cell: Cell = write === null ? { declared: old.declared, initial: old.initial, value: old.initial, touched: false }
        : write.touched ? { declared: old.declared, initial: old.initial, value: write.value, touched: true, text: write.text, by: write.by } : { declared: true, initial: write.value, value: write.value, touched: false }
      if (old === ABSENT) size++
      if (!derived && cell.declared && !old.declared) names++
      stateBytes += cellBytes(name, cell, this.limits) - cellBytes(name, old, this.limits)
      next.push([name, old, cell])
    }
    // Names that producers no longer declare, and derived ones, have their own room.
    if (names > this.maxState || size > 2 * this.maxState + 1024 || (stateBytes > this.stateBytes && this.dataBytes + stateBytes > this.limits.maxDataBytes)) return undefined
    if (this.open) {
      // A copy, so the names keep their order when the old map comes back.
      (this.open.log ??= []).push({ op: "cells", cells: this.cells, names: this.names, bytes: this.stateBytes })
      this.cells = new Map(this.cells)
    }
    this.names = names
    this.stateBytes = stateBytes
    this.stamp++
    const updated: Entry[] = []
    for (const [name, , cell] of next) {
      if (cell.declared || cell.touched) this.cells.set(name, cell)
      else this.cells.delete(name)
      if (!isDerived(name)) this.stateVersion++
    }
    for (const [name, old] of next) this.restate(name, old, updated)
    return updated
  }
  private restate(name: string, old: Cell | undefined, updated: Entry[]): void {
    const readers = this.named.get(name), now = this.cells.get(name)
    if (!readers || old === now) return
    const was = !!old?.declared, is = !!now?.declared
    this.touch(readers, seen(name, old), seen(name, now), updated, was !== is || old?.text !== now?.text || old?.touched !== now?.touched)
  }

  // ---------------------------------------------------------------- commit

  private attached(entry: Entry): boolean { return this.index.get(entry.id) === entry }

  private link(entry: Entry): void {
    const acts = this.rules.acts(entry.type), links = linksOf(entry.source, this.rules.keyed(entry.type))
    if (links?.quick !== undefined && !this.rules.quick(entry.type, entry.source, links.quick)) links.quick = undefined
    if (!acts && !links) return
    this.keep(entry)
    if (acts) this.acting.add(entry)
    if (links) this.attach(entry, links)
  }
  private attach(entry: Entry, links: Links): void {
    entry.links = links
    for (const keys of links.paths) this.bound.add(keys, entry)
    for (const name of links.names) {
      const readers = this.named.get(name)
      if (readers) readers.add(entry)
      else this.named.set(name, new Set([entry]))
    }
    for (const id of links.inputs) {
      const senders = this.senders.get(id)
      if (senders) senders.add(entry)
      else this.senders.set(id, new Set([entry]))
    }
  }

  private unlink(entry: Entry): void {
    this.keep(entry)
    this.acting.delete(entry)
    const { links } = entry
    if (!links) return
    entry.links = undefined
    for (const keys of links.paths) this.bound.delete(keys, entry)
    for (const name of links.names) {
      const readers = this.named.get(name)
      if (readers?.delete(entry) && !readers.size) this.named.delete(name)
    }
    for (const id of links.inputs) {
      const senders = this.senders.get(id)
      if (senders?.delete(entry) && !senders.size) this.senders.delete(id)
    }
  }

  /** An ancestor has a cached snapshot only while all its descendants have one. */
  private stale(entry: Entry): void {
    for (let up: Entry | null = entry; up && (up === entry || up.snap); up = up.parent) if (up.snap) {
      this.keep(up)
      up.snap = undefined
    }
  }

  private moved(entry: Entry, placed: Entry[]): void {
    // A new node below a new parent is part of that parent's subtree.
    if (entry.placed === this.stamp || (this.pool && !this.attached(entry)) || (entry.born === this.stamp && entry.parent!.born === this.stamp)) return
    entry.placed = this.stamp
    placed.push(entry)
  }
  private reorder(entry: Entry): void {
    if (entry.ids) this.keep(entry)
    entry.ids = undefined
    this.stale(entry)
  }

  /** Every check passed. From here only a catalog of the host with accessors can fail. */
  private commit(): Commit {
    const { stamp, log, pool, fresh } = this, first = log?.[0]
    // Most events change one node. They need no lists.
    if (first?.op === "props" && log!.length === 1 && !pool && !fresh) {
      return { placed: NONE, removed: NONE, updated: this.refresh(first, true) ? [first.entry] : [], fresh: NONE, invalid: this.invalid ?? NONE }
    }
    const placed: Entry[] = [], updated: Entry[] = []
    let removed: string[] | undefined, before: { data: Json | undefined } | undefined, toggled: Set<Entry> | undefined, named: Map<string, Cell | undefined> | undefined
    if (log) for (const record of log) {
      if (record.op === "data") before ??= record
      else if (record.op === "cell") {
        if (!(named ??= new Map()).has(record.name)) named.set(record.name, record.cell)
      } else if (record.op === "cells") {
        named = new Map(record.cells)
        for (const name of this.cells.keys()) if (!named.has(name)) named.set(name, undefined)
      } else if (record.op === "insert") {
        for (const entry of record.items) this.moved(entry, placed)
        this.reorder(record.into)
      } else if (record.op === "props") {
        if (this.refresh(record)) {
          record.entry.listed = stamp
          updated.push(record.entry)
        }
      } else if (record.op === "kids") {
        const { entry, kids } = record
        this.settle(entry, kids, placed)
        // An unknown component is shown as text without children and as a group with them.
        if (!kids !== !entry.kids && entry.born !== stamp && this.attached(entry)) (toggled ??= new Set()).add(entry)
      }
      else {
        if (record.op !== "remove") this.moved(record.entry, placed)
        this.reorder(record.parent)
        if (record.op === "move") this.reorder(record.into)
      }
    }
    if (toggled) {
      for (const entry of updated) toggled.delete(entry)
      for (const entry of toggled) {
        entry.listed = stamp
        updated.push(entry)
      }
    }
    // Without a removed node every new one is still here.
    if (fresh) for (const entry of fresh) if (!pool || this.attached(entry)) this.link(entry)
    if (pool) for (const entry of pool.values()) {
      if (this.attached(entry)) {
        // A new node took it over, so no old child list names it.
        if (entry.parent!.born === stamp) this.moved(entry, placed)
      } else if (entry.born !== stamp) {
        this.unlink(entry)
        ;(removed ??= []).push(entry.id)
      }
    }
    if (before) {
      const touch: Touch = (entries, was, is) => this.touch(entries, was, is, updated, false)
      for (const keys of this.paths ?? NONE) this.bound.visit(keys, before.data, this.data, touch)
    }
    let declared: Set<string> | undefined
    if (named) for (const [name, cell] of named) {
      if (!cell?.declared && this.local(name)) (declared ??= new Set()).add(name)
      this.restate(name, cell, updated)
    }
    if (placed.length > 1 && inOrder(placed)) placed.reverse()
    else if (placed.length > 1) {
      const order = placed.map((entry) => ({ entry, depth: this.depth(entry), at: this.position(entry) }))
      order.sort((a, b) => a.depth - b.depth || b.at - a.at)
      order.forEach(({ entry }, i) => { placed[i] = entry })
    }
    return { placed: placed.length ? Object.freeze(placed.map((entry) => entry.id)) : NONE, removed: removed ? Object.freeze(removed) : NONE,
      updated, fresh: (pool ? fresh?.filter((entry) => this.attached(entry)) : fresh) ?? NONE, invalid: this.invalid ?? NONE, declared }
  }

  /** True when a node from before really has other properties now. */
  private refresh({ entry, type, props }: Extract<Undo, { op: "props" }>, once = false): boolean {
    if (entry.born === this.stamp || !this.attached(entry)) return false
    // One operation says itself that it changed something. Several can end where they began.
    if (!once && entry.type === type && equal(entry.props, props)) {
      entry.props = props
      return false
    }
    this.stale(entry)
    if (entry.links || entry.type !== type) this.unlink(entry)
    this.link(entry)
    return true
  }

  /** A whole child list was replaced: only nodes outside the longest run in the old order move. */
  private settle(entry: Entry, old: readonly Entry[] | undefined, placed: Entry[]): void {
    if (!this.attached(entry) && entry !== this.root) return
    const was = new Map(old?.map((kid, at) => [kid, at])), stayed: Entry[] = []
    for (const kid of entry.kids ?? NONE) {
      if (was.has(kid)) stayed.push(kid)
      else this.moved(kid, placed)
    }
    const kept = increasing(stayed.map((kid) => was.get(kid)!))
    stayed.forEach((kid, i) => { if (!kept.has(i)) this.moved(kid, placed) })
    this.reorder(entry)
  }

  /** These nodes read a value that was `before` and is `after`. Lists those that can look different. `other`: more than the value changed. */
  private touch(entries: ReadonlySet<Entry>, before: Json | undefined, after: Json | undefined, updated: Entry[], other: boolean): void {
    const { stamp, rules, open } = this
    /** One record for each run of such readers: an object for each node would cost more than the change itself. */
    let group: Extract<Mark, { entry?: undefined }> | undefined, old: Json | undefined
    let same: boolean | undefined, type: string | undefined, prop: string | undefined, look: Json | undefined, usable = false, equalLook = false
    for (const entry of entries) {
      if (entry.listed === stamp || entry.born === stamp) continue
      const { quick } = entry.links!
      if (quick !== undefined && !other) {
        // Readers of one value are often of one kind, so this comparison is made once and not for each of them.
        if (type !== entry.type || prop !== quick) {
          type = entry.type
          prop = quick
          if (group) {
            group.to = updated.length
            group = undefined
          }
          const was = old = rules.fit(type, prop, before)
          look = rules.fit(type, prop, after)
          usable = was !== undefined && look !== undefined
          equalLook = usable && equal(was, look)
        }
        if (usable) {
          if (equalLook) continue
          if (!group && open) open.marks.push(group = { list: updated, from: updated.length, to: 0, was: old, views: [] })
          if (group && entry.shown === undefined) group.views.push(entry, entry.view)
          entry.view = undefined
          entry.shown = look
          entry.settled = entry.listed = stamp
          updated.push(entry)
          continue
        }
      }
      if (!other && (same ??= equal(before, after))) continue
      if (entry.shown !== undefined) this.viewOf(entry)
      if (group) {
        group.to = updated.length
        group = undefined
      }
      entry.listed = stamp
      updated.push(entry)
    }
    if (group) group.to = updated.length
  }
  /** The last transaction already gave this node its new look. */
  isSettled(entry: Entry): boolean { return entry.settled === this.stamp }
}

/** Neighbours or not, all in one list and from front to back. */
function inOrder(entries: readonly Entry[]): boolean {
  const { parent } = entries[0], kids = parent!.kids!
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.parent !== parent || kids[entry.at] !== entry || (i && entry.at <= entries[i - 1].at)) return false
  }
  return true
}
