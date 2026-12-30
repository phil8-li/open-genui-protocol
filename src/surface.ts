// The headless session: events in any order become surfaces, user values and an action ledger. No DOM, no network, no storage.
import { actionId, corrects, intentOf, isSecretId, isSettled, Ledger, placeOf, placeOfRecord, randomBits, readOutcome, resolveArguments, sameArguments, type Intent, type LedgerEntry } from "./actions.ts"
import { recoveryStarts } from "./window-recovery.ts"
import { coreCatalog } from "./catalog.ts"
import { accepts, fit, heldValue, holds, inputArgument, isNumber, isNumeric, isOffered, ownedValue, PICKED, problemOf, readCatalog, readVerbs, resolve, runVerb, show, stateKeyOf, type Component, type Shown } from "./components.ts"
import { isNodeId, isTransition } from "./events.ts"
import type { State } from "./index.ts"
import { isBinding, isDerived, LiveTree, type Cell, type Commit, type Entry, type StoreRules } from "./live-tree.ts"
import { cut, deepFreeze, detach, equal, fail, Fault, freezeProps, isRecord, isStateName, isTag, isWhole, jsonDepth, lookup, MAX_EVENT_BYTES, MAX_MESSAGE, OwnedEvent, readEvent, sizeOf, textBytes, unsupportedOp, type Reading } from "./protocol.ts"
import type {
  ActCode, ActionOutcome, ActionRecord, ActionRequest, ActionView, ActResult, InputProblem, InputValue, InputView, Json, JsonObject, ProtocolEvent, ReactiveSurfaceSession, ReceiveResult,
  RestoreResult, SnapshotRequest, SurfaceChange, SurfaceCheckpoint, SurfaceClock, SurfaceCode, SurfaceHello, SurfaceInfo, SurfaceLimits, SurfaceMeta, SurfaceOp,
  SurfaceCandidate, SurfaceSessionOptions, SurfaceStatus, SurfaceView, TraceEntry, ViewNode, WireRoot,
} from "./surface-types.ts"

export { commonProps, coreCatalog } from "./catalog.ts"
export { readProtocolEvent, type ReadResult } from "./protocol.ts"
export type * from "./surface-types.ts"

export const DEFAULT_LIMITS: SurfaceLimits = Object.freeze({
  maxSurfaces: 64, maxNodes: 10_000, maxDepth: 64, maxOps: 256, maxEventBytes: MAX_EVENT_BYTES, maxTextLength: 262_144, maxDataBytes: 1024 * 1024,
  maxHeldEvents: 64, maxHeldBytes: MAX_EVENT_BYTES, maxInputs: 1000, maxActions: 256, maxState: 256,
})
const MAX_RETIRED = 16
const MAX_CLOSED = 64
const MAX_TIMER = 2 ** 31 - 1

/** A user's value. It belongs to the session, so a control can come and go. */
type Owned = {
  readonly nodeId: string
  readonly owns: string
  value: InputValue
  /** The producer's last value. undefined: not known after a restore. */
  server: InputValue | null | undefined
  conflict: InputView["conflict"]
  /** An action delivered this value and succeeded, so the producer's next write replaces it. */
  accepted: boolean
  /** It was typed into a password field once. It never leaves the session. */
  secret: boolean
  number: boolean
}

type Surface = {
  readonly id: string
  readonly scope: string | undefined
  readonly tree: LiveTree
  readonly inputs: Map<string, Owned>
  /** Tables and tabs whose view shows a chosen child. When children come, go or change, the child can be gone or unusable. */
  readonly pickers: Set<Entry>
  readonly view: SurfaceView
  readonly slot: Slot
  epoch: string | null
  revision: number
  status: SurfaceStatus
  error: SurfaceInfo["error"]
  requires: readonly string[] | undefined
  missing: readonly string[]
  fallback: string | undefined
  /** Epochs that ended, oldest first. */
  retired: string[]
  info: SurfaceInfo | undefined
  wire: WireRoot | undefined
  /** The answer of `getState`, and of which version it is. */
  state: JsonObject | undefined
  stateVersion: number
  /** What `validateSurface` gets. Made for the first check. */
  candidate: SurfaceCandidate | undefined
  closed: boolean
}

type Read = Extract<Reading, { ok: true }>
type OrderedEvent = Exclude<ProtocolEvent, { type: "surface.action" | "surface.started" }>
type StartEvent = Extract<ProtocolEvent, { type: "surface.started" }>
type Held = { read: Read; epoch: string | null; base: number }

/** The place of one surface id in the streams. It exists before the surface when events arrive early. */
type Slot = {
  readonly id: string
  surface: Surface | undefined
  readonly held: Map<string, Held>
  waiting: SurfaceInfo["waiting"]
  /** An event at the current revision could not be applied. */
  broken: boolean
  /** What `waiting` is about: one timer and one request for each place. */
  place: string | undefined
  /** The last request. */
  asked: { request: SnapshotRequest; at: number } | undefined
  cancelTimer: (() => void) | undefined
}

/** What one event did. Callbacks run after it. */
type Step = Pick<ReceiveResult, "outcome" | "code" | "message"> & { change?: SurfaceChange | undefined; invalid?: readonly string[] | undefined }

const NONE: readonly never[] = Object.freeze([])
/** A press that changes local values only. It has no id of its own, and the ledger does not know it. */
const LOCAL = "local"
const revisionOf = (event: OrderedEvent): number => event.type === "surface.updated" ? event.data.baseRevision : event.data.revision
const inputKey = (owns: string, nodeId: string): string => `${owns} ${nodeId}`

const systemClock: SurfaceClock = {
  now: () => Date.now(),
  schedule(run, ms) {
    const timer = setTimeout(run, ms) as unknown as { unref?(): void }
    timer.unref?.() // a waiting surface must not keep a Node process alive
    return () => clearTimeout(timer as unknown as number)
  },
}

function readLimits(partial: Partial<SurfaceLimits> | undefined): SurfaceLimits {
  const limits = { ...DEFAULT_LIMITS }
  for (const name of Object.keys(DEFAULT_LIMITS) as (keyof SurfaceLimits)[]) {
    const value = partial?.[name] ?? DEFAULT_LIMITS[name]!
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`limits.${name} must be a whole number of 0 or more`)
    limits[name] = value
  }
  return Object.freeze(limits)
}

export function createSurfaceSession(options: SurfaceSessionOptions = {}): ReactiveSurfaceSession {
  const { onAction, onSnapshotNeeded, onTrace, clock = systemClock, gapTimeoutMs = 1000, actionTimeoutMs = 60_000, resend = "never", scope: defaultScope, validateSurface } = options
  const catalog = options.catalog ?? coreCatalog, components = readCatalog(catalog), limits = readLimits(options.limits)
  for (const [name, ms] of [["gapTimeoutMs", gapTimeoutMs], ["actionTimeoutMs", actionTimeoutMs]] as const) {
    if (typeof ms !== "number" || !(ms >= 0)) throw new RangeError(`${name} must be a number of 0 or more`)
  }
  const allowed = options.allowActions && new Set(options.allowActions)
  const wireLimits = { maxBytes: limits.maxEventBytes, maxDepth: jsonDepth(limits.maxDepth), maxOps: limits.maxOps }
  const rules: StoreRules = {
    container: (type) => components.get(type)?.definition.children ?? !components.get(type),
    acts: (type) => components.get(type)?.definition.emits !== undefined,
    accepts(type, prop, value) {
      const rule = (components.get(type)?.rules ?? components.common).get(prop)
      return !rule || accepts(rule, value, true)
    },
    keyed: (type) => components.get(type)?.keyed ?? false,
    quick(type, props, prop) {
      const component = components.get(type)
      if (!component || component.definition.owns !== undefined || component.definition.emits || prop === "hidden" || Object.hasOwn(props, "requires") || Object.hasOwn(props, "fallback")) return false
      // A property that the component cannot use is left out of a view, so such a node takes the general way.
      for (const key in props) {
        const rule = key === prop ? undefined : component.rules.get(key)
        if (rule && !accepts(rule, props[key])) return false
      }
      return component.required.every((key) => Object.hasOwn(props, key))
    },
    fit: (type, prop, value) => fit(components.get(type)!.rules.get(prop), value),
  }
  const slots = new Map<string, Slot>(), ledger = new Ledger(limits.maxActions)
  /** Surfaces that the host closed, with their epochs. Late events must not open them again. */
  const closed = new Map<string, readonly string[]>()
  /** Only the host can change these bindings. Capture the default once, too. */
  const scopes = new Map<string, string | undefined>(), scopeOf = (id: string): string | undefined => scopes.get(id) ?? defaultScope
  const checkScope = (scope: string | undefined): void => { if (scope !== undefined && !isTag(scope)) throw new RangeError("A scope needs 1 to 128 letters, digits or . _ : @ / + -") }
  checkScope(defaultScope)
  const { inputRetention = "scope" } = options, strict = inputRetention !== "scope"
  let listeners: readonly ((change: SurfaceChange) => void)[] = NONE
  let disposed = false, open = 0, heldBytes = 0, ids: readonly string[] | undefined, salt: string | undefined
  /** What `receive` got, for the size of an event that has to wait. */
  let incoming: unknown
  /** Set during a transaction: how to put back what belongs to the session and not to the tree. Host code that runs meanwhile cannot change anything. */
  let undo: (() => void)[] | undefined
  /** All values of the user before the first one of the transaction went away. */
  let valuesBefore: Map<string, Owned> | undefined

  // ---------------------------------------------------------------- callbacks

  const jobs: (() => void)[] = []
  let running = false
  /** Host code runs after the commit and never inside another delivery. A failure of an observer changes nothing. */
  function later(job: () => void): void {
    jobs.push(job)
    together(() => {})
  }
  /** Everything that `work` reports goes out after it, in order. */
  function together(work: () => void): void {
    if (running) return work()
    running = true
    try {
      work()
      for (let next = jobs.shift(); next; next = jobs.shift()) next()
    } finally { running = false }
  }
  function deliver(change: SurfaceChange | undefined): void {
    if (!change || !listeners.length) return
    later(() => {
      const all = listeners
      for (const listener of all) {
        if (listeners !== all && !listeners.includes(listener)) continue
        try { listener(change) } catch { /* isolate host callbacks */ }
      }
    })
  }
  function trace(entry: Omit<TraceEntry, "at">): void {
    if (!onTrace) return
    const stamped = Object.freeze({ at: clock.now(), ...entry })
    later(() => { try { onTrace(stamped) } catch { /* isolate host callbacks */ } })
  }
  function changed(s: Surface, cause: SurfaceChange["cause"], updated: readonly string[], info: boolean, commit?: Commit, meta?: SurfaceMeta, more?: Partial<SurfaceChange>): SurfaceChange | undefined {
    if (info) s.info = undefined
    if (!listeners.length) return undefined
    const change = { surfaceId: s.id, revision: s.revision, cause, placed: commit?.placed ?? NONE, removed: commit?.removed ?? NONE,
      updated: updated.length ? Object.freeze(updated) : NONE, info }
    return Object.freeze(meta || more ? { ...change, ...(meta ? { meta } : {}), ...more } : change)
  }
  const schedule = (run: () => void, ms: number): (() => void) => ms > MAX_TIMER ? () => {} : clock.schedule(run, ms)

  // ---------------------------------------------------------------- views

  const shown = (s: Surface, entry: Entry): Shown => show(entry.type, entry.props, !!entry.kids, s.tree, components)
  /** A degraded node or surface offers nothing. */
  const offers = (s: Surface, { degraded }: Shown): boolean => !degraded && !s.missing.length

  /** The user's value for what the node is now. Two components can own a property of the same name with another type. */
  function userValue(s: Surface, nodeId: string, component: Component | undefined): Owned | undefined {
    const owns = component?.definition.owns, owned = owns === undefined ? undefined : s.inputs.get(inputKey(owns, nodeId))
    return owned && holds(component!, owned.value) ? owned : undefined
  }

  /** Only what a renderer offers as a choice: a child that is shown as a row or a tab, and not in place of something unknown. */
  function hasChoice(s: Surface, picker: Entry, id: string, read: (s: Surface, child: Entry) => Pick<ViewNode, "type" | "props" | "degraded"> = shown): boolean {
    const isTabs = picker.type === "tabs", test = (child: Entry | undefined): boolean => {
      const look = child?.parent === picker ? read(s, child) : undefined
      return !!look && look.type === PICKED[picker.type] && !look.degraded && (!isTabs || (look.props.value ?? child!.id) === id)
    }
    return isTabs ? !!picker.kids?.some(test) : test(s.tree.get(id))
  }

  /** The local value behind a control, when it shows one now. A default never covers what the user gave this control before: see `adopt`.
   * It does cover a password, which must not show again when its field becomes a plain one. */
  function keyed(s: Surface, entry: Entry, { component, props }: Shown): { name: string; cell: Cell } | undefined {
    const name = stateKeyOf(component, props), cell = name === undefined ? undefined : s.tree.local(name)
    return cell && (cell.touched || !s.inputs.size || (userValue(s, entry.id, component)?.secret ?? true)) ? { name: name!, cell } : undefined
  }

  function inputOf(s: Surface, entry: Entry, look: Shown): InputView | undefined {
    const { component, props } = look
    if (component.definition.owns === undefined) return undefined
    const local = keyed(s, entry, look), owned = local ? undefined : userValue(s, entry.id, component)
    const server = !local ? ownedValue(component, props) : local.cell.text !== undefined && local.cell.by === entry.id ? local.cell.text : heldValue(component, local.cell.value)
    const value = owned ? owned.value : server, numeric = isNumeric(component, props)
    const problem = problemOf(props, value, numeric) ?? (isOffered(look, value, (id) => hasChoice(s, entry, id)) ? undefined : "not_an_option")
    return Object.freeze({ value, source: owned || local?.cell.touched ? "user" : server === null ? "none" : "server",
      ...(owned?.conflict ? { conflict: owned.conflict } : {}), ...(problem ? { problem } : {}), ...(owned?.secret || props.kind === "password" ? { secret: true } : {}) })
  }

  function intent(entry: Entry, { component, props }: Shown): Intent | undefined {
    const { emits } = component.definition
    if (!emits) return undefined
    if (Object.hasOwn(props, "action")) return intentOf(entry.id, props.action as Intent["args"], emits)
    // Protocol 1: the button's own id is the action. A malformed action, or a local one, is not a protocol 1 button.
    return emits === "press" && !Object.hasOwn(entry.props, "action") && !Object.hasOwn(entry.props, "localAction") ? intentOf(entry.id, undefined, emits) : undefined
  }

  type Prepared = Readonly<{
    id: string; args: ActionRequest["args"]; missing: string | undefined; problems: InputProblem[]; sent: ReadonlyMap<string, InputValue | null>
    /** A password is among the arguments, or its field is empty. */
    secret: boolean; blank: boolean
  }>
  function prepare(s: Surface, entry: Entry, wanted: Intent): Prepared {
    const problems: InputProblem[] = [], sent = new Map<string, InputValue | null>()
    let secret = false, blank = false
    const { args, missing } = resolveArguments(wanted.args, s.tree, (nodeId) => {
      const target = s.tree.get(nodeId), look = target && shown(s, target)
      const input = look && offers(s, look) && (!strict || onScreen(s, target!)) ? inputOf(s, target!, look) : undefined
      if (look && input) {
        const { owns } = look.component.definition, key = inputKey(owns!, nodeId)
        sent.set(key, input.value)
        if (look.props.kind === "password" || s.inputs.get(key)?.secret) {
          secret = true
          blank ||= !input.value
        }
        if (input.problem) problems.push(Object.freeze({ nodeId, code: input.problem }))
        return inputArgument(input.value, isNumeric(look.component, look.props), look.component.boolean)
      }
      // The control is away, for example an earlier step of a workflow. The user's value is still here.
      if (!strict && !target) for (const [key, owned] of s.inputs) if (owned.nodeId === nodeId) {
        sent.set(key, owned.value)
        secret ||= owned.secret
        blank ||= owned.secret && !owned.value
        return inputArgument(owned.value, owned.number, typeof owned.value === "boolean")
      }
      return undefined
    })
    // An id made from a password could be guessed back, so it needs a secret of this session.
    const salted = secret && !wanted.repeat && wanted.key === undefined, extra = wanted.repeat ? randomBits() : salted ? salt ??= randomBits() : undefined
    return { id: actionId(s.id, s.epoch, entry.id, wanted, args, extra, salted, s.scope), args, missing, problems, sent, secret, blank }
  }

  /** The ledger entry of what the node offers now. A new offer with the same node id has none. */
  function sentBefore(s: Surface, entry: Entry, wanted: Intent, place: string, prepared?: Prepared): LedgerEntry | undefined {
    const same = ({ record }: LedgerEntry) => record.name === wanted.name
    if (!ledger.has(place)) return undefined
    if (wanted.repeat) return ledger.last(place, same)
    // After a restore nobody can tell whether the password is the same one, so the earlier request counts.
    return ledger.get((prepared ?? prepare(s, entry, wanted)).id) ?? ledger.last(place, (item) => item.opaque && isSecretId(item.record.id) && same(item))
  }

  function blocked(s: Surface, props: JsonObject, name: string): "off" | "waiting" | undefined {
    if (props.disabled === true || !onAction || (allowed && !allowed.has(name)) || s.status === "failed") return "off"
    return s.status === "completed" || props.liveAction === true ? undefined : "waiting"
  }

  /** A button that only changes local values. It works while the surface streams, because nothing leaves the page. */
  const isLocal = (entry: Entry, { component }: Shown): boolean =>
    component.definition.emits === "press" && Object.hasOwn(entry.props, "localAction") && !Object.hasOwn(entry.props, "action")
  const READY: ActionView = Object.freeze({ name: LOCAL, state: "ready" }), OFF: ActionView = Object.freeze({ name: LOCAL, state: "off" })

  function actionOf(s: Surface, entry: Entry, look: Shown): ActionView | undefined {
    if (isLocal(entry, look)) return look.props.disabled !== true && readVerbs(look.props.localAction) ? READY : OFF
    const wanted = intent(entry, look)
    if (!wanted) return undefined
    const place = placeOf(s.id, s.epoch, entry.id), record = sentBefore(s, entry, wanted, place)?.record, last = ledger.answers.get(place)?.record, status = record?.status
    const failed = status === "failed" || status === "rejected"
    const state = status && !failed && !wanted.repeat ? (status === "succeeded" ? "done" : status) : blocked(s, look.props, wanted.name) ?? (failed ? "failed" : "ready")
    return Object.freeze({ name: wanted.name, state, ...(record?.message ? { message: record.message } : {}),
      ...(last ? { last: Object.freeze({ id: last.id, ...readOutcome(last)! }) } : {}) })
  }

  function build(s: Surface, entry: Entry): ViewNode {
    const look = shown(s, entry), { definition } = look.component, offered = (definition.owns !== undefined || !!definition.emits) && offers(s, look)
    const input = offered ? inputOf(s, entry, look) : undefined, action = offered ? actionOf(s, entry, look) : undefined
    if (input?.value && Object.hasOwn(PICKED, look.type) && !s.pickers.has(entry)) {
      undo?.push(() => s.pickers.delete(entry))
      s.pickers.add(entry)
    }
    const node: { -readonly [K in keyof ViewNode]: ViewNode[K] } = { id: entry.id, type: look.type, props: look.flat ? Object.freeze(look.props) : freezeProps(look.props) }
    if (look.degraded) node.degraded = look.degraded
    if (input) node.input = input
    if (action) node.action = action
    return Object.freeze(node)
  }
  const viewOf = (s: Surface, entry: Entry): ViewNode => {
    if (entry.view) return entry.view
    s.tree.keep(entry)
    return entry.view = entry.shown === undefined ? build(s, entry) : s.tree.viewOf(entry)
  }

  /** Keeps a cached view that is still right. `unseen` also reports nodes that nobody has read yet. */
  function review(s: Surface, entries: Iterable<Entry>, updated: string[], unseen: boolean): void {
    for (const entry of entries) {
      if (entry.view) {
        const next = build(s, entry)
        if (equal(entry.view, next)) continue
        s.tree.keep(entry)
        entry.view = next
      } else if (!unseen) continue
      // What was on the screen decides what an action sends, so the next change of this node has to be compared.
      else if (strict) {
        s.tree.keep(entry)
        entry.view = build(s, entry)
      }
      updated.push(entry.id)
    }
  }
  /** `review` after a new status or epoch. A node without a request in the ledger can only get another state. */
  function restate(s: Surface, entries: readonly Entry[], updated: string[]): void {
    for (const entry of entries) {
      const { view } = entry, action = view?.action
      if (s.tree.get(entry.id) !== entry) continue
      if (!action || action === READY || action === OFF || action.last || ledger.has(placeOf(s.id, s.epoch, entry.id))) {
        review(s, [entry], updated, false)
        continue
      }
      const state = blocked(s, view!.props, action.name) ?? "ready"
      if (state === action.state) continue
      s.tree.keep(entry)
      entry.view = Object.freeze({ ...view!, action: Object.freeze({ name: action.name, state }) })
      updated.push(entry.id)
    }
  }
  /** Reads the views of all nodes with an action, because a new status or epoch can change them. */
  function watch(s: Surface): Entry[] {
    const entries = [...s.tree.acting]
    for (const entry of entries) viewOf(s, entry)
    return entries
  }

  // ---------------------------------------------------------------- user values

  function release(s: Surface, owned: Owned): void {
    // The order has a meaning, so a value cannot come back at the end.
    if (undo) valuesBefore ??= new Map(s.inputs)
    s.inputs.delete(inputKey(owned.owns, owned.nodeId))
  }

  /** The producer wrote this node. Its value can only conflict with the user's, or replace one that was delivered. */
  function syncInput(s: Surface, entry: Entry): void {
    const component = components.get(entry.type), owned = userValue(s, entry.id, component)
    if (!component || !owned) return
    const { props } = resolve(entry.props, s.tree, component.rules), server = ownedValue(component, props)
    if (undo) {
      const was = { ...owned }
      undo.push(() => Object.assign(owned, was))
    }
    if (!owned.secret && props.kind === "password") {
      owned.secret = true
      const key = inputKey(owned.owns, owned.nodeId)
      // A restored request can predate edits or a change of button. Its input keys are unknown.
      for (const item of ledger.all()) {
        if (item.record.surfaceId === s.id && (item.restored || item.sent?.has(key)) && !item.secret) {
          undo?.push(() => { item.secret = false })
          item.secret = true
        }
      }
    }
    owned.number = isNumeric(component, props)
    if (server === owned.server) return
    if (owned.accepted) return release(s, owned)
    if (owned.server !== undefined) owned.conflict = server === owned.value ? undefined : Object.freeze({ value: server, revision: s.revision })
    owned.server = server
  }

  /** A fallback can replace an entire container. A closed disclosure still offers its children. */
  function onScreen(s: Surface, node: Entry): boolean {
    for (let entry = node; entry !== s.tree.root; entry = entry.parent!) {
      const { props, type } = shown(s, entry)
      if (props.hidden === true || (entry !== node && !rules.container(type))) return false
    }
    return true
  }

  function outlived(s: Surface, owned: Owned): boolean {
    if (!strict) return false
    const found = ownedOf(s, owned.nodeId)
    return found?.owned !== owned || !onScreen(s, found.entry)
  }

  function writes(s: Surface, { nodeId, owns }: Owned, op: SurfaceOp): boolean {
    if (op.op === "data") {
      const source = s.tree.get(nodeId)?.props[owns]
      return isBinding(source) && (source.$bind === op.path || source.$bind.startsWith(`${op.path}/`))
    }
    return op.op === "set" && op.nodeId === nodeId ? (!!op.props && Object.hasOwn(op.props, owns)) || !!op.unset?.includes(owns)
      : op.op === "append" && op.nodeId === nodeId && (op.prop ?? "text") === owns
  }

  /** A change of this node can take controls inside it on or off the screen. Read before the cached view is renewed. */
  function screenChanged(s: Surface, entry: Entry): boolean {
    if (s.tree.isSettled(entry)) return false
    const was = entry.view
    if (!was) return true
    const now = shown(s, entry)
    return was.type !== now.type || !was.degraded !== !now.degraded || (was.props.hidden === true) !== (now.props.hidden === true)
  }

  /** User values, cached views and the list of changed nodes after the tree changed. `s.revision` is already the new one. `whole`: a start. */
  function absorb(s: Surface, commit: Commit, patch: readonly SurfaceOp[], whole = false): string[] {
    const updated: string[] = []
    // Without such a change every control is where it was, so nothing about the other nodes has to be read again.
    const moved = strict && (whole || commit.placed.length > 0 || commit.removed.length > 0 || commit.updated.some((entry) => screenChanged(s, entry)))
    // A node that comes back later is a new one. An answer that arrives while it is away waits for it. Without an answer no node needs its name here.
    if (ledger.answers.size) for (const nodeId of commit.removed) {
      const place = placeOf(s.id, s.epoch, nodeId), answer = ledger.answers.get(place)
      if (!answer) continue
      undo?.push(() => ledger.show(place, answer))
      ledger.show(place)
    }
    if (s.inputs.size) {
      for (const entry of commit.updated) if (!s.tree.isSettled(entry)) syncInput(s, entry)
      for (const entry of commit.fresh) syncInput(s, entry)
      // Writing the same value again still counts, for example an empty value that clears a form after it was sent.
      for (const owned of s.inputs.values()) {
        if (!(moved && outlived(s, owned)) && (!owned.accepted || !patch.some((op) => writes(s, owned, op)))) continue
        release(s, owned)
        const entry = s.tree.get(owned.nodeId)
        if (entry) review(s, [entry], updated, true)
      }
    }
    const known = updated.length ? new Set(updated) : undefined
    for (const entry of commit.updated) {
      if (known?.has(entry.id)) continue
      if (s.tree.isSettled(entry)) updated.push(entry.id)
      else review(s, [entry], updated, true)
    }
    // Every cached view is right again from here on, so a table does not resolve its row anew.
    const pick = (picker: Entry) => {
      const input = picker.view?.input
      if (s.tree.get(picker.id) !== picker || !input?.value) {
        undo?.push(() => s.pickers.add(picker))
        s.pickers.delete(picker)
      }
      else if (hasChoice(s, picker, String(input.value), viewOf) === (input.problem === "not_an_option")) review(s, [picker], updated, false)
    }
    if (s.pickers.size) {
      if (commit.placed.length || commit.removed.length) s.pickers.forEach(pick)
      else for (const { id, parent } of commit.updated) if (parent && s.pickers.has(parent) && (parent.type === "tabs" || parent.view?.input?.value === id)) pick(parent)
    }
    // What an action sends decides whether it was sent before.
    // Hiding a container changes what its descendants can send without changing their ids.
    if (moved) review(s, s.tree.acting, updated, false)
    else if (s.tree.senders.size) for (const id of [...updated, ...commit.removed, ...commit.fresh.map((entry) => entry.id)]) review(s, s.tree.senders.get(id) ?? NONE, updated, false)
    if (s.inputs.size && s.tree.hasState) adopt(s, commit.declared, updated)
    if (moved) releaseLocal(s, updated)
    return updated
  }

  // ---------------------------------------------------------------- local values

  const QUIET = { placed: NONE, removed: NONE, fresh: NONE, invalid: NONE }
  /** `updated` of a write that follows a commit, without the nodes that the commit named already. */
  function absorbMore(s: Surface, entries: Entry[], updated: string[]): void {
    const known = new Set(updated)
    for (const id of absorb(s, { ...QUIET, updated: entries }, NONE)) if (!known.has(id)) updated.push(id)
  }
  /** A control can arrive before its state. What the user gave it until then becomes the value of the state as soon as somebody declares the
   * name, and the newest one counts. A name that had a declaration before keeps what the user chose for it. */
  function adopt(s: Surface, declared: ReadonlySet<string> | undefined, updated: string[]): void {
    const writes = new Map<string, Pick<Cell, "value" | "touched" | "text" | "by">>(), taken: Owned[] = []
    for (const owned of s.inputs.values()) {
      const entry = s.tree.get(owned.nodeId), key = entry?.props.stateKey
      if (!entry || key === undefined || (typeof key === "string" && !s.tree.local(key))) continue
      const look = shown(s, entry), name = stateKeyOf(look.component, look.props), cell = name === undefined ? undefined : s.tree.local(name)
      // What was a password once never leaves the session, so it never becomes a state.
      if (!cell || owned.secret || userValue(s, entry.id, look.component) !== owned || (cell.touched && !declared?.has(name!))) continue
      taken.push(owned)
      // The service has this value, and the default is what the producer writes after it.
      if (!owned.accepted) writes.set(name!, { ...typed(look, cell, owned.value), touched: true, by: entry.id })
    }
    const entries = taken.length ? s.tree.assign(writes) : undefined
    // Without room the control keeps its value for itself.
    if (!entries) return
    for (const owned of taken) release(s, owned)
    for (const { nodeId } of taken) if (!entries.some(({ id }) => id === nodeId)) entries.push(s.tree.get(nodeId)!)
    absorbMore(s, entries, updated)
  }
  /** `inputRetention: "visible"`: a local value ends with the control that wrote it last. */
  function releaseLocal(s: Surface, updated: string[]): void {
    const gone = new Map<string, null>()
    for (const [name, { by }] of s.tree.allCells()) if (by !== undefined) {
      const entry = s.tree.get(by), look = entry && shown(s, entry)
      if (!look || !offers(s, look) || stateKeyOf(look.component, look.props) !== name || !onScreen(s, entry!)) gone.set(name, null)
    }
    if (gone.size) absorbMore(s, s.tree.assign(gone) ?? [], updated)
  }

  /** Writes outside of an event. They have no revision, and they never start an action. */
  function writeLocal(s: Surface, values: Map<string, Pick<Cell, "value" | "touched" | "text" | "by"> | null>, outcome: string, nodeId?: string): boolean {
    for (const [name, write] of values) {
      const cell = s.tree.cell(name)
      if (write ? cell && cell.touched === write.touched && cell.text === write.text && (write.touched || cell.declared) && equal(cell.value, write.value) : !cell?.touched) values.delete(name)
    }
    if (!values.size) return true
    const entries = s.tree.assign(values)
    if (!entries) return false
    together(() => {
      const updated = absorb(s, { ...QUIET, updated: entries }, NONE)
      trace({ kind: "input", outcome, surfaceId: s.id, revision: s.revision, ids: nodeId === undefined ? updated.slice(0, 100) : [nodeId] })
      deliver(changed(s, "input", updated, false))
    })
    return true
  }

  /** What a control writes. A number stays a number, and the control keeps the text that the user typed. */
  function typed({ component, props }: Shown, { initial }: Cell, value: InputValue): { value: Json; text: string | undefined } {
    const numeric = typeof value === "string" && (isNumeric(component, props) || typeof initial === "number")
    const next = numeric ? inputArgument(value, true, false) : value
    return { value: next, text: numeric && isNumber(value as string) && String(next) !== value ? value as string : undefined }
  }

  function pressLocal(s: Surface, entry: Entry, look: Shown): void {
    const values = new Map<string, { value: Json; touched: true; text: undefined; by: undefined }>()
    for (const verb of readVerbs(look.props.localAction) ?? NONE) {
      const name = "$set" in verb ? verb.$set : "$inc" in verb ? verb.$inc : "$toggle" in verb ? verb.$toggle : verb.$select, cell = s.tree.local(name)
      const now = values.has(name) ? values.get(name)!.value : cell?.value, next = cell && runVerb(verb, now)
      if (next !== undefined && next !== now) values.set(name, { value: next, touched: true, text: undefined, by: undefined })
    }
    writeLocal(s, values, "local", entry.id)
  }

  function stateOf(s: Surface): JsonObject {
    if (!s.state || s.stateVersion !== s.tree.stateVersion) {
      const state: Record<string, Json> = {}
      for (const [name, cell] of s.tree.allCells()) if (cell.declared && !isDerived(name)) state[name] = cell.value!
      s.stateVersion = s.tree.stateVersion
      if (!s.state || !equal(s.state, state)) s.state = deepFreeze(state)
    }
    return s.state
  }

  function setState(id: string, values: JsonObject, as: "host" | "user" | "derived" = "host"): boolean {
    if (undo) return false
    const s = slots.get(id)?.surface, writes = new Map<string, Pick<Cell, "value" | "touched" | "text" | "by">>()
    if (!s || disposed || !isRecord(values)) return false
    let own: unknown
    // Expressions run in this package, and their results are new values. Anything else is a copy of what the host has.
    try { own = as === "derived" ? values : detach(values, limits.maxDataBytes + 1024, wireLimits.maxDepth).value } catch { return false }
    for (const [name, value] of Object.entries(own as JsonObject)) {
      if (as === "derived" ? !/^=\d{1,9}$/.test(name) : !isStateName(name)) return false
      writes.set(name, { value, touched: as === "user", text: undefined, by: undefined })
    }
    return writeLocal(s, writes, as)
  }

  function setInput(s: Surface, nodeId: string, value: InputValue): boolean {
    if (undo) return false
    const entry = s.closed ? undefined : s.tree.get(nodeId), look = entry && shown(s, entry)
    if (!entry || !look || !offers(s, look) || look.component.definition.owns === undefined || !holds(look.component, value)) return false
    if ((typeof value === "string" && value.length > limits.maxTextLength) || (strict && !onScreen(s, entry))) return false
    const { owns } = look.component.definition, key = inputKey(owns, nodeId), owned = userValue(s, nodeId, look.component), local = keyed(s, entry, look)
    if (local) return writeLocal(s, new Map([[local.name, { ...typed(look, local.cell, value), touched: true, by: entry.id }]]), "set", entry.id)
    if (owned) {
      if (owned.value === value) return true
      owned.value = value
      owned.accepted = false
      // The newest value goes last, because it is the one that a state takes over.
      if (look.props.stateKey !== undefined) {
        s.inputs.delete(key)
        s.inputs.set(key, owned)
      }
      if (value === owned.server) owned.conflict = undefined
    } else {
      if (!s.inputs.has(key) && s.inputs.size >= limits.maxInputs) {
        // A delivered value of a node that is gone is the only one that nobody can miss.
        const old = [...s.inputs.values()].find((other) => other.accepted && !s.tree.get(other.nodeId))
        if (!old) return false
        release(s, old)
      }
      s.inputs.set(key, { nodeId, owns, value, server: ownedValue(look.component, look.props), conflict: undefined, accepted: false, secret: look.props.kind === "password", number: isNumeric(look.component, look.props) })
    }
    inputChanged(s, entry, "set")
    return true
  }
  const inputChanged = (s: Surface, entry: Entry, outcome: string): void => together(() => {
    const updated: string[] = []
    review(s, [entry], updated, true)
    review(s, s.tree.senders.get(entry.id) ?? NONE, updated, false)
    trace({ kind: "input", outcome, surfaceId: s.id, revision: s.revision, ids: [entry.id] })
    deliver(changed(s, "input", updated, false))
  })
  /** The value of the control that the user sees now. A degraded node shows none, and keeps it. */
  function ownedOf(s: Surface, nodeId: string): { entry: Entry; owned: Owned } | undefined {
    const entry = s.closed ? undefined : s.tree.get(nodeId), look = entry && shown(s, entry)
    const owned = look && offers(s, look) ? userValue(s, nodeId, look.component) : undefined
    return entry && owned && { entry, owned }
  }
  function clearInput(s: Surface, nodeId: string, outcome: string): boolean {
    if (undo) return false
    const entry = s.closed ? undefined : s.tree.get(nodeId), look = entry && shown(s, entry), local = look && offers(s, look) ? keyed(s, entry!, look) : undefined
    if (local) return local.cell.touched && writeLocal(s, new Map([[local.name, null]]), outcome, nodeId)
    const found = ownedOf(s, nodeId)
    if (!found) return false
    release(s, found.owned)
    inputChanged(s, found.entry, outcome)
    return true
  }

  // ---------------------------------------------------------------- actions

  const refuse = (s: Surface | undefined, nodeId: string, code: ActCode, message: string, problems?: readonly InputProblem[]): ActResult => {
    trace({ kind: "action", outcome: "refused", surfaceId: s?.id ?? null, code, ids: s?.tree.get(nodeId) || ledger.get(nodeId) ? [nodeId] : NONE })
    return Object.freeze({ ok: false, code, message, ...(problems?.length ? { problems: Object.freeze(problems) } : {}) })
  }

  const BUSY: ActResult = Object.freeze({ ok: false, code: "waiting", message: "An event is being checked. Act after validateSurface returned." })

  function act(s: Surface, nodeId: string): ActResult {
    if (undo) return BUSY
    if (disposed || s.closed) return refuse(undefined, nodeId, "disposed", "The surface is closed. Open it again with a new surface.started.")
    const entry = s.tree.get(nodeId)
    if (!entry) return refuse(s, nodeId, "unknown_node", `The surface has no node "${nodeId}". Read the ids again with getChildIds.`)
    const look = shown(s, entry)
    if (offers(s, look) && isLocal(entry, look)) {
      if (look.props.disabled === true || !readVerbs(look.props.localAction)) return refuse(s, nodeId, "disabled", `Node "${nodeId}" is disabled, or its localAction is malformed. Wait for the producer to change it.`)
      pressLocal(s, entry, look)
      return Object.freeze({ ok: true, action: Object.freeze({ id: LOCAL, surfaceId: s.id, ...(s.scope === undefined ? {} : { scope: s.scope }), epoch: s.epoch, nodeId, name: LOCAL, args: Object.freeze({}),
        revision: s.revision, attempt: 1, status: "succeeded", createdAt: clock.now() }) })
    }
    const wanted = offers(s, look) ? intent(entry, look) : undefined
    if (!wanted) return refuse(s, nodeId, "no_action", `Node "${nodeId}" offers no action. Only a node whose view has "action" can act.`)
    const prepared = prepare(s, entry, wanted), last = sentBefore(s, entry, wanted, placeOf(s.id, s.epoch, nodeId), prepared)
    // A repeated intent is a new request, except after a failure: the service may have done the first one, and the answer got lost.
    // After `rejected` nothing was done, and a service that remembers its answers would refuse the old id for ever.
    const old = !wanted.repeat || (last?.record.status === "failed" && last.record.args && sameArguments(last.record.args, prepared.args)) ? last : undefined
    if (old?.record.args && !(strict && prepared.missing !== undefined) && !sameArguments(old.record.args, prepared.args)) {
      return refuse(s, nodeId, "key_conflict", `The key of "${wanted.name}" was already used with other arguments. Send a new key for a new action.`)
    }
    if (old?.record.status === "pending") return refuse(s, nodeId, "pending", `"${wanted.name}" is running. Wait for its result.`)
    if (old?.record.status === "succeeded") return refuse(s, nodeId, "already_done", `"${wanted.name}" is done. Change an argument, or let the producer send repeat: true.`)
    if (look.props.disabled === true) return refuse(s, nodeId, "disabled", `Node "${nodeId}" is disabled. Wait for the producer to enable it.`)
    if (s.status === "failed") return refuse(s, nodeId, "disabled", "The surface failed. Wait for a new surface.started.")
    if (!onAction || (allowed && !allowed.has(wanted.name))) return refuse(s, nodeId, "not_allowed", `"${wanted.name}" may not run here. Pass onAction, and add the name to allowActions.`)
    if (blocked(s, look.props, wanted.name)) return refuse(s, nodeId, "waiting", "The surface still changes. Wait for surface.completed, or let the producer send liveAction: true.")
    if (old?.record.status === "unknown" && resend === "never") {
      return refuse(s, nodeId, "outcome_unknown", `The result of "${wanted.name}" is unknown. Check with the service, then call settleAction or retryAction.`)
    }
    if (prepared.problems.length) return refuse(s, nodeId, "invalid_input", "Some values are missing or not valid. Correct the fields in problems.", prepared.problems)
    if (prepared.missing !== undefined) return refuse(s, nodeId, "invalid_input", `The argument "${prepared.missing}" has no value. Wait until its data or its field is there.`)
    if (old?.opaque && wanted.key !== undefined) {
      return refuse(s, nodeId, "key_conflict", `The arguments of "${wanted.name}" were not stored, so nobody can tell whether they are the same. Send a new key for a new action.`)
    }
    if (old?.opaque && prepared.blank) return refuse(s, nodeId, "invalid_input", "The password was not stored. Type it again.")
    // The verbs beside a host action run with it, and only when it was accepted.
    const press = (item: LedgerEntry): void => together(() => {
      run(item, prepared)
      if (look.component.definition.emits === "press" && look.props.localAction !== undefined && !s.closed) pressLocal(s, entry, look)
    })
    if (old) {
      press(old)
      return Object.freeze({ ok: true, action: old.record })
    }
    const room = ledger.makeRoom()
    if (!room) return refuse(s, nodeId, "max_actions", `${limits.maxActions} actions have no result yet. Settle one with settleAction.`)
    const record: ActionRecord = Object.freeze({ id: prepared.id, surfaceId: s.id, ...(s.scope === undefined ? {} : { scope: s.scope }), epoch: s.epoch, nodeId, name: wanted.name, args: prepared.args,
      revision: s.revision, attempt: 0, status: "pending", createdAt: clock.now() })
    const item: LedgerEntry = { record, secret: prepared.secret, opaque: false }
    ledger.add(item)
    together(() => {
      if (room !== true) actionChanged(room)
      press(item)
    })
    return Object.freeze({ ok: true, action: item.record })
  }

  /** Sends one attempt. The record is `pending` and everybody knows it before the handler runs. */
  function run(item: LedgerEntry, { args, sent, secret }: Pick<Prepared, "args" | "sent" | "secret">): ActResult {
    const { message: _message, ...record } = item.record, attempt = record.attempt + 1
    item.record = Object.freeze({ ...record, args, attempt, status: "pending" })
    item.sent = sent
    // Omitted arguments say nothing about the replacement. Otherwise, never downgrade an existing secret.
    item.secret = secret || (item.secret && !item.opaque)
    item.opaque = false
    ledger.show(placeOfRecord(item.record))
    const earlier = item.controller, controller = item.controller = new AbortController(), { id } = record
    item.cancelTimer = schedule(() => {
      if (item.record.status !== "pending" || item.record.attempt !== attempt) return
      item.record = Object.freeze({ ...item.record, status: "unknown" })
      actionChanged(item)
    }, actionTimeoutMs)
    // One request at a time. The earlier one can still report a success.
    earlier?.abort()
    actionChanged(item)
    later(() => {
      // A listener can close the surface or settle the action.
      if (ledger.get(id) !== item || item.record.status !== "pending" || item.record.attempt !== attempt) return
      const request: ActionRequest = Object.freeze({ id, surfaceId: record.surfaceId, ...(record.scope === undefined ? {} : { scope: record.scope }), epoch: record.epoch, nodeId: record.nodeId, name: record.name, args, revision: record.revision, attempt })
      const finished = (value: unknown) => {
        // What the service did stays done, whichever attempt brings the news. A refusal or an error of an earlier attempt says nothing about the one after it.
        if (ledger.get(id) === item && (item.record.attempt === attempt || readOutcome(value)?.status === "succeeded")) settle(item, value)
      }
      const failed = (error: unknown) => finished({ status: "failed", message: error instanceof Error && error.message })
      try {
        const answer: unknown = onAction!(request, { signal: controller.signal })
        // No answer, or one that is not an outcome: the result comes later, or the time runs out.
        if (isRecord(answer) && "then" in answer) Promise.resolve(answer).then(finished, failed)
        else finished(answer)
      } catch (error) { failed(error) }
    })
    return Object.freeze({ ok: true, action: item.record })
  }

  function settle(item: LedgerEntry, value: unknown): boolean {
    const { message: _message, ...record } = item.record, outcome = readOutcome(value)
    if (!outcome || !corrects(outcome, record)) return false
    item.cancelTimer?.()
    item.record = Object.freeze({ ...record, ...outcome })
    ledger.show(placeOfRecord(item.record), item)
    const s = slots.get(record.surfaceId)?.surface
    if (outcome.status === "succeeded" && s) for (const [key, value] of item.sent ?? sentValues(s, item.record)) {
      const owned = s.inputs.get(key)
      if (owned?.value === value) owned.accepted = true
    }
    actionChanged(item)
    return true
  }
  /** After a restore: which of the user's values the arguments still show. */
  function* sentValues(s: Surface, { nodeId, name, args }: ActionRecord): Iterable<[string, InputValue]> {
    const entry = s.tree.get(nodeId), wanted = entry && intent(entry, shown(s, entry))
    if (!wanted || wanted.name !== name || !args) return
    for (const [arg, source] of Object.entries(wanted.args)) for (const [key, owned] of s.inputs) {
      if (isRecord(source) && owned.nodeId === source.$input && inputArgument(owned.value, owned.number, typeof owned.value === "boolean") === args[arg]) yield [key, owned.value]
    }
  }

  const actionChanged = ({ record }: LedgerEntry): void => together(() => {
    trace({ kind: "action", outcome: record.status, surfaceId: record.surfaceId, ids: [record.id, record.nodeId] })
    const s = slots.get(record.surfaceId)?.surface
    if (!s) return
    const entry = s.tree.get(record.nodeId), updated: string[] = []
    if (entry) review(s, [entry], updated, true)
    deliver(changed(s, "action", updated, false))
  })

  function retryAction(id: string): ActResult {
    if (undo) return BUSY
    const item = ledger.get(id), record = item?.record, s = record && slots.get(record.surfaceId)?.surface
    if (disposed) return refuse(s, id, "disposed", "The session is disposed. Create a new one.")
    if (!item || !record) return refuse(s, id, "no_action", "There is no action with this id. Read the ids with actions().")
    if (record.status === "pending") return refuse(s, id, "pending", `"${record.name}" is running. Wait for its result.`)
    if (record.status === "succeeded") return refuse(s, id, "already_done", `"${record.name}" is done.`)
    if (!onAction || (allowed && !allowed.has(record.name))) return refuse(s, id, "not_allowed", `"${record.name}" may not run here. Pass onAction, and add the name to allowActions.`)
    if (record.args) return run(item, { args: record.args, secret: item.secret, sent: item.sent ?? new Map(s ? sentValues(s, record) : []) })
    // The checkpoint did not hold the arguments. They can come from the form again when the user typed them again and the id proves that
    // they are the same. An id from a password proves only the intent, so the password must be there. An id from a key proves nothing.
    const entry = s?.tree.get(record.nodeId), wanted = entry && intent(entry, shown(s!, entry))
    const prepared = wanted && record.epoch === s!.epoch && wanted.name === record.name ? prepare(s!, entry!, wanted) : undefined
    if (!prepared || prepared.problems.length || prepared.missing !== undefined || wanted!.key !== undefined ||
      (isSecretId(id) ? !prepared.secret || prepared.blank || wanted!.repeat : prepared.id !== id)) {
      return refuse(s, id, "invalid_input", "The arguments of this action were not stored. Fill in the form again, then retry.", prepared?.problems)
    }
    return run(item, prepared)
  }

  // ---------------------------------------------------------------- order

  const at = (code: SurfaceCode, message: string): Step => ({ outcome: "rejected", code, message })
  const stale = (code: SurfaceCode, message: string): Step => ({ outcome: "stale", code, message })
  const again = (s: Surface): string => `Send a new surface.started for "${s.id}" at revision ${s.revision} or later.`

  const askForSnapshot = (slot: Slot, reason: SurfaceCode, epoch: string | null, revision: number): void => together(() => {
    slot.cancelTimer?.()
    slot.cancelTimer = undefined
    const request: SnapshotRequest = Object.freeze({ surfaceId: slot.id, epoch, revision, reason })
    slot.asked = { request, at: clock.now() }
    setWaiting(slot, "snapshot")
    trace({ kind: "snapshot_request", outcome: "asked", surfaceId: slot.id, revision, code: reason })
    if (onSnapshotNeeded) later(() => {
      // A listener before this one can close the surface or bring the snapshot.
      if (slots.get(slot.id) !== slot || slot.waiting !== "snapshot" || slot.asked?.request !== request) return
      try { onSnapshotNeeded(request) } catch { /* isolate host callbacks */ }
    })
  })
  /** The request or its answer can get lost too. Later events show that the stream lives, so ask again, but not often. */
  function askAgain(slot: Slot): void {
    const { waiting, asked } = slot
    if (waiting === "snapshot" && asked && clock.now() - asked.at >= Math.max(1000, 10 * gapTimeoutMs)) {
      askForSnapshot(slot, asked.request.reason, asked.request.epoch, asked.request.revision)
    }
  }
  function setWaiting(slot: Slot, waiting: Slot["waiting"]): void {
    if (slot.waiting === waiting) return
    slot.waiting = waiting
    if (slot.surface) deliver(changed(slot.surface, "status", NONE, true))
  }
  /** An event at the current revision is lost for this consumer. Ask once for each revision. */
  function broke(slot: Slot, reason: SurfaceCode): void {
    const s = slot.surface!, place = `${s.epoch} ${s.revision}`
    if (slot.broken && slot.place === place) return
    const asked = slot.waiting === "snapshot" && slot.place === place
    slot.broken = true
    slot.place = place
    if (!asked) askForSnapshot(slot, reason, s.epoch, s.revision)
  }
  /** After each event: close the wait, or start one timer for the place where the stream stopped. */
  function watchGap(slot: Slot): void {
    const s = slot.surface
    if (slot.broken) return
    let next: Held | undefined
    // An event of this run says that an update is missing. An event of another run says that its start is missing.
    for (const held of slot.held.values()) if (!next || (s && held.epoch === s.epoch)) next = held
    if (!next) {
      slot.cancelTimer?.()
      slot.cancelTimer = undefined
      slot.place = undefined
      setWaiting(slot, "no")
      if (!s) slots.delete(slot.id)
      return
    }
    const { epoch } = next, mine = s?.epoch === epoch, revision = s && mine ? s.revision : 0, place = `${epoch} ${mine ? revision : "start"}`
    if (slot.place === place) return
    slot.place = place
    slot.cancelTimer?.()
    slot.cancelTimer = schedule(() => { if (slot.place === place && slot.held.size) askForSnapshot(slot, "revision_gap", epoch, revision) }, gapTimeoutMs)
    setWaiting(slot, "gap")
  }

  function dropHeld(slot: Slot, test: (held: Held) => boolean): void {
    for (const [key, held] of slot.held) if (test(held)) {
      slot.held.delete(key)
      heldBytes -= held.read.bytes
    }
  }
  function hold(slot: Slot | undefined, read: Read, event: OrderedEvent): Step {
    const { surfaceId } = event.data, epoch = event.data.epoch ?? null, base = revisionOf(event)
    if (!slot) {
      if (slots.size - open >= limits.maxSurfaces) return at("max_held", `Events for ${limits.maxSurfaces} unknown surfaces wait already. Send the surface.started of "${surfaceId}" first.`)
      slots.set(surfaceId, slot = createSlot(surfaceId))
    }
    const key = `${epoch ?? ""} ${base} ${event.type}`, message = slot.surface
      ? `An earlier event is missing. The surface is at revision ${slot.surface.revision}.` : `The surface.started of "${surfaceId}" is missing.`
    if (slot.held.has(key)) return { outcome: "held", code: "revision_gap", message }
    const bytes = sizeOf(read, incoming)
    if (slot.held.size >= limits.maxHeldEvents || heldBytes + bytes > limits.maxHeldBytes) {
      if (slot.waiting !== "snapshot") {
        const s = slot.surface, mine = s?.epoch === epoch
        slot.place = `${epoch} ${mine ? s!.revision : "start"}`
        askForSnapshot(slot, "max_held", epoch, mine ? s!.revision : 0)
      }
      return at("max_held", `Too many events wait for "${surfaceId}". Send a new surface.started.`)
    }
    slot.held.set(key, { read, epoch, base })
    heldBytes += bytes
    return { outcome: "held", code: "revision_gap", message }
  }
  /** Events that can never apply to this run. `over` names one more run that ended, or this one. */
  function dropOld(slot: Slot, { epoch, revision, retired }: Surface, over: string | null): void {
    dropHeld(slot, (held) => held.epoch === epoch ? held.base < revision : held.epoch === null || held.epoch === over || retired.includes(held.epoch))
  }
  function nextHeld(slot: Slot): Held | undefined {
    const s = slot.surface
    if (!s || !slot.held.size) return undefined
    // An end at this revision came before an update that starts from it.
    for (const type of ["surface.completed", "surface.failed", "surface.updated"]) {
      const held = slot.held.get(`${s.epoch ?? ""} ${s.revision} ${type}`)
      if (held) {
        dropHeld(slot, (other) => other === held)
        return held
      }
    }
    return undefined
  }

  /** Applies what was waiting. A listener can deliver the same events or close the surface, so everything is read again each time. */
  function drain(surfaceId: string): void {
    for (;;) {
      const slot = slots.get(surfaceId)
      // Most events arrive in order: nothing waits, and nobody was asked for anything.
      if (slot?.surface && !slot.held.size && slot.waiting === "no" && slot.place === undefined && !slot.cancelTimer) return
      const held = slot && nextHeld(slot)
      if (held) report(held.read, advance(held.read, held.read.event as OrderedEvent))
      else {
        if (slot?.surface && slot.held.size) dropOld(slot, slot.surface, slot.surface.epoch)
        if (slot) watchGap(slot)
        return
      }
    }
  }

  // ---------------------------------------------------------------- transactions

  let cause: SurfaceCandidate["cause"]
  /** One object for all checks of a surface: a new one for each would cost more than a small event. */
  function candidateOf(s: Surface): SurfaceCandidate {
    const { id, scope, tree, view: { getNode, getChildIds, getParentId, getNextId, getData, snapshot, inputs } } = s
    return Object.freeze<SurfaceCandidate>({ id, ...(scope === undefined ? {} : { scope }), getNode, getChildIds, getParentId, getNextId, getData, snapshot, inputs, getState: () => stateOf(s),
      get cause() { return cause }, get epoch() { return s.epoch }, get revision() { return s.revision }, get status() { return s.status }, get error() { return s.error }, get missing() { return s.missing }, get size() { return tree.size } })
  }
  /** The host's answer, read once. An exception, also one of an accessor, is a refusal. */
  function check(s: Surface): void {
    if (!validateSurface) return
    let ok = false, more = ""
    try {
      const verdict: unknown = validateSurface(s.candidate ??= candidateOf(s))
      ok = verdict === true || (isRecord(verdict) && verdict.ok === true)
      if (!ok && isRecord(verdict)) {
        const { code, message } = verdict
        more = `${isTag(code) ? ` (${code})` : ""}${typeof message === "string" && message ? `: ${cut(message)}` : ""}`
      }
    } catch { more = ": validateSurface failed" }
    if (!ok) fail("validation_failed", `The host refused revision ${s.revision}${more}`)
  }

  /** Changes a surface, cleans up and asks the host. Returns undefined, or why nothing happened: then every value, cached object and answer is as it was.
   * `work` opens a transaction of the tree. `watching`: the status or the epoch can change, so it gets the nodes with an action. `trial`: nothing stays in any case. */
  function attempt(s: Surface, by: SurfaceCandidate["cause"], watching: boolean, work: (watched: readonly Entry[]) => void, trial = false): Fault | undefined {
    const { epoch, revision, status, error, requires, missing, fallback, retired, info, wire, state, stateVersion } = s
    let failure: unknown
    try {
      const watched = watching ? watch(s) : NONE
      undo = []
      s.info = undefined
      work(watched)
      if (by === "surface.started" && recoveryStarts.has(incoming as object)) {
        cause = "surface.updated"
        check(s)
      }
      cause = by
      check(s)
      if (!trial) {
        s.tree.seal()
        return undefined
      }
    } catch (error) {
      // Only a catalog with accessors can throw something else. What it says can have content.
      failure = error instanceof Fault ? error : new Fault("validation_failed", "The event could not be applied")
    } finally {
      const steps = undo ?? NONE, values = valuesBefore
      undo = valuesBefore = undefined
      if (failure || trial) {
        s.tree.revert()
        for (let i = steps.length - 1; i >= 0; i--) steps[i]()
        if (values) {
          s.inputs.clear()
          for (const [key, owned] of values) s.inputs.set(key, owned)
        }
        Object.assign(s, { epoch, revision, status, error, requires, missing, fallback, retired, info, wire, state, stateVersion })
      }
    }
    return failure as Fault | undefined
  }

  function advance(read: Read, event: OrderedEvent): Step {
    const { data } = event, epoch = data.epoch ?? null, base = revisionOf(event), slot = slots.get(data.surfaceId), s = slot?.surface
    if (!slot || !s) {
      const past = closed.get(data.surfaceId)
      if (past && (epoch === null || past.includes(epoch))) return stale(epoch === null ? "inactive_surface" : "retired_epoch", "The surface was closed. Send a new surface.started to open it again.")
      return hold(slot, read, event)
    }
    if (epoch !== s.epoch) {
      if (epoch === null) return stale("missing_epoch", `The event has no epoch, but the surface runs with epoch "${s.epoch}". Send the epoch with each event.`)
      if (s.retired.includes(epoch)) return stale("retired_epoch", `The run "${epoch}" ended. Send events of the current run.`)
      return hold(slot, read, event)
    }
    if (base < s.revision) return stale("stale_revision", `The surface is already at revision ${s.revision}.`)
    if (base > s.revision) return hold(slot, read, event)

    if (s.status === "failed") {
      return event.type === "surface.failed" ? stale("stale_revision", "The surface has already failed.") : at("inactive_surface", `The surface failed. ${again(s)}`)
    }
    if (event.type !== "surface.updated") {
      const status = event.type === "surface.completed" ? "completed" : "failed", updated: string[] = []
      if (s.status === status) return stale("stale_revision", "The surface is already completed.")
      const failure = attempt(s, event.type, true, (watched) => {
        s.tree.hold()
        s.status = status
        s.error = event.type === "surface.failed" ? deepFreeze(event.data.error) : undefined
        restate(s, watched, updated)
      })
      if (failure) return at(failure.code, `${failure.message}. ${again(s)}`)
      return { outcome: "applied", change: changed(s, "status", updated, true, undefined, event.meta) }
    }
    let commit!: Commit, updated!: string[], invalid: readonly string[] | undefined
    const failure = attempt(s, event.type, s.status === "completed", (watched) => {
      if (read.must) fail("unsupported_op", unsupportedOp(read.must))
      commit = s.tree.apply(event.data.patch, read.longest)
      s.revision = event.data.nextRevision
      s.status = "streaming"
      updated = absorb(s, commit, event.data.patch)
      restate(s, watched, updated)
      if (onTrace) invalid = invalidNodes(s, commit)
    })
    if (failure) return at(failure.code, `${failure.message}. ${again(s)}`)
    slot.broken = false
    if (!slot.held.size) slot.waiting = "no"
    return { outcome: "applied", change: changed(s, "event", updated, true, commit, event.meta), invalid }
  }

  function start(read: Read, event: StartEvent): Step {
    const { surfaceId: id, revision, root } = event.data, epoch = event.data.epoch ?? null
    let slot = slots.get(id)
    const s = slot?.surface
    if (!s) {
      if (epoch !== null && closed.get(id)?.includes(epoch)) return stale("retired_epoch", `The surface was closed in the run "${epoch}". Start a new run with a new epoch.`)
      // The scope of a late start without an epoch is not known.
      if (epoch === null && closed.has(id) && (scopes.has(id) || defaultScope !== undefined)) return stale("missing_epoch", "This surface has used a scope. Send a new epoch when reopening it.")
      if (open >= limits.maxSurfaces) return at("max_surfaces", `${limits.maxSurfaces} surfaces are open. Close one first.`)
    } else if (epoch === null && s.epoch !== null) return stale("missing_epoch", `The start has no epoch, but the surface runs with epoch "${s.epoch}". Send the epoch with each event.`)
    else if (epoch !== null && s.retired.includes(epoch)) return stale("retired_epoch", `The run "${epoch}" ended. Send events of the current run.`)
    else if (epoch === s.epoch && revision <= s.revision) {
      // Without an epoch a late duplicate looks like a restart. Accept it only while a snapshot is wanted.
      const wanted = slot!.waiting === "snapshot" || s.status === "failed"
      if (!wanted || (epoch !== null && revision !== s.revision)) return stale("stale_revision", `The surface is already at revision ${s.revision}.`)
    }
    slot ??= createSlot(id)
    const next = s ?? createSurface(slot), wasMissing = next.missing.length > 0
    let commit!: Commit, updated!: string[], invalid: readonly string[] | undefined
    const failure = attempt(next, event.type, !!s, (watched) => {
      commit = next.tree.reset(root, read.longest)
      if (s && s.epoch !== epoch && s.epoch !== null) s.retired = [...s.retired, s.epoch].slice(-MAX_RETIRED)
      if (!s) next.retired = [...closed.get(id) ?? []]
      next.epoch = epoch
      next.revision = revision
      next.status = "streaming"
      next.error = undefined
      readRoot(next, root)
      updated = absorb(next, commit, NONE, true)
      restate(next, watched, updated)
      if (s && wasMissing !== next.missing.length > 0) review(next, next.tree.entries(), updated, false)
      if (onTrace) invalid = invalidNodes(next, commit)
    })
    if (failure) return at(failure.code, `${failure.message}. ${s ? again(s) : "Send a corrected surface.started."}`)
    // The host asked for one run and got another one, so the run that it asked for is over.
    const over = slot.waiting === "snapshot" ? slot.asked!.request.epoch : epoch
    dropOld(slot, next, over)
    slot.broken = false
    slot.place = undefined
    slot.cancelTimer?.()
    slot.cancelTimer = undefined
    if (!slot.held.size) slot.waiting = "no"
    if (!s) install(slot, next)
    return { outcome: "applied", change: changed(next, s ? "snapshot" : "opened", updated, true, commit, event.meta), invalid }
  }

  function readRoot(s: Surface, { requires, fallback }: WireRoot): void {
    s.requires = deepFreeze(requires)
    s.fallback = fallback
    s.missing = Object.freeze(requires?.filter((name) => !components.meets(name)) ?? [])
  }
  function install(slot: Slot, s: Surface): void {
    slot.surface = s
    slots.set(s.id, slot)
    closed.delete(s.id)
    open++
    ids = undefined
  }
  /** Nodes with a property that their component cannot use. */
  function invalidNodes(s: Surface, commit: Commit): readonly string[] {
    const found = new Set(commit.invalid)
    for (const entry of [...commit.updated, ...commit.fresh]) if (shown(s, entry).invalid.length) found.add(entry.id)
    return [...found]
  }

  /** Callbacks for one step: first the trace, then the change, then what was waiting for it. */
  const report = (read: Read, step: Step): void => together(() => {
    const { event, skipped } = read, { surfaceId } = event.data, slot = slots.get(surfaceId)
    if (slot && (step.outcome === "held" || step.outcome === "rejected")) askAgain(slot)
    if (onTrace) {
      const base = { kind: "event", surfaceId, ...(slot?.surface ? { revision: slot.surface.revision } : {}), eventType: event.type } as const
      trace({ ...base, outcome: step.outcome, ...(step.code ? { code: step.code } : {}), ...(skipped.length ? { skipped } : {}), ...(event.meta ? { meta: event.meta } : {}) })
      if (step.invalid?.length) trace({ ...base, outcome: step.outcome, code: "invalid_property", ids: step.invalid.slice(0, 100) })
    }
    deliver(step.change)
    if (step.outcome === "rejected" && slot?.surface && step.code !== "inactive_surface" && step.code !== "max_held") broke(slot, step.code!)
  })

  function receive(raw: unknown): ReceiveResult {
    if (disposed) return { outcome: "rejected", surfaceId: null, revision: null, code: "disposed", message: "The session is disposed. Create a new one." }
    if (undo) return { outcome: "rejected", surfaceId: null, revision: null, code: "validation_failed", message: "Another event is being checked. Send this one again after validateSurface returned." }
    // JSON cannot make such an instance, so input from outside always takes the full check.
    const read: Reading = raw instanceof OwnedEvent ? { ok: true, event: raw.event, bytes: -1, skipped: [], longest: raw.longest, must: undefined } : readEvent(raw, wireLimits)
    if (!read.ok) return unreadable(read)
    const { event, skipped } = read, { surfaceId } = event.data
    if (event.meta) deepFreeze(event.meta)
    incoming = raw
    let step: Step
    if (event.type === "surface.action") {
      const item = ledger.get(event.data.actionId)
      step = item?.record.surfaceId !== surfaceId ? { outcome: "ignored", code: "unknown_action", message: "No action with this id waits here. Send the id of the request." }
        : settle(item, event.data) ? { outcome: "applied" } : stale("stale_revision", "The action already has a result.")
    } else step = event.type === "surface.started" ? start(read, event) : advance(read, event)
    incoming = undefined
    report(read, step)
    drain(surfaceId)
    if (!step.code && !skipped.length) return Object.freeze({ outcome: step.outcome, surfaceId, revision: slots.get(surfaceId)?.surface?.revision ?? null })
    return Object.freeze({ outcome: step.outcome, surfaceId, revision: slots.get(surfaceId)?.surface?.revision ?? null,
      ...(step.code ? { code: step.code, message: step.message } : {}), ...(skipped.length ? { skipped: Object.freeze(skipped) } : {}) })
  }

  function unreadable({ code, message, surfaceId, epoch, base }: Extract<Reading, { ok: false }>): ReceiveResult {
    const slot = surfaceId === null ? undefined : slots.get(surfaceId), s = slot?.surface
    const outcome = code === "unsupported_event" ? "ignored" : "rejected"
    together(() => {
      trace({ kind: "event", outcome, surfaceId, ...(s ? { revision: s.revision } : {}), code })
      // The next event of this run is unreadable, so waiting for it is useless.
      if (s && base === s.revision && epoch === s.epoch && s.status !== "failed") broke(slot!, code)
      if (slot) askAgain(slot)
    })
    return Object.freeze({ outcome, surfaceId, revision: slots.get(surfaceId!)?.surface?.revision ?? null, code, message })
  }

  // ---------------------------------------------------------------- surfaces

  function setScope(id: string, scope?: string): boolean {
    if (undo) return false
    checkScope(scope)
    if (!isNodeId(id)) throw new RangeError("setScope needs the id of a surface")
    if (disposed || (scope ?? defaultScope) === scopeOf(id)) return false
    // Even after returning to the default, a late start of an earlier task could have no epoch.
    scopes.set(id, scope)
    close(id)
    return true
  }

  const createSlot = (id: string): Slot => ({ id, surface: undefined, held: new Map(), waiting: "no", broken: false, place: undefined, asked: undefined, cancelTimer: undefined })

  function createSurface(slot: Slot): Surface {
    const { id } = slot, tree = new LiveTree(id, limits, rules), scope = scopeOf(id)
    const s: Surface = {
      id, scope, tree, slot, inputs: new Map(), pickers: new Set(), epoch: null, revision: 0, status: "streaming", error: undefined, requires: undefined, missing: NONE, fallback: undefined,
      retired: [], info: undefined, wire: undefined, state: undefined, stateVersion: -1, candidate: undefined, closed: false,
      view: Object.freeze<SurfaceView>({
        id,
        get size() { return tree.size },
        info: () => s.info ??= Object.freeze({ id, ...(scope === undefined ? {} : { scope }), epoch: s.epoch, revision: s.revision, status: s.status, ...(s.error ? { error: s.error } : {}),
          waiting: slot.waiting, missing: s.missing, ...(s.fallback === undefined ? {} : { fallback: s.fallback }) }),
        getNode(nodeId) {
          const entry = tree.get(nodeId)
          return entry && viewOf(s, entry)
        },
        getChildIds(nodeId) {
          const entry = nodeId === id ? tree.root : tree.get(nodeId)
          return entry ? tree.childIds(entry) : NONE
        },
        getParentId: (nodeId) => tree.get(nodeId)?.parent!.id,
        getNextId(nodeId) {
          const entry = tree.get(nodeId)
          return entry && entry.parent!.kids![tree.position(entry) + 1]?.id
        },
        getData: (pointer = "") => deepFreeze(lookup(tree.data, pointer)),
        snapshot: () => snapshot(s),
        inputs() {
          const found: (Readonly<{ nodeId: string } & InputView>)[] = [], visit = (entry: Entry) => {
            const input = viewOf(s, entry).input
            if (input) found.push(Object.freeze({ nodeId: entry.id, ...input }))
            entry.kids?.forEach(visit)
          }
          tree.root.kids!.forEach(visit)
          return Object.freeze(found)
        },
        setInput: (nodeId, value) => setInput(s, nodeId, value),
        clearInput: (nodeId) => clearInput(s, nodeId, "cleared"),
        resolveConflict(nodeId, keep) {
          if (undo) return false
          const found = ownedOf(s, nodeId)
          if (!found?.owned.conflict) return false
          if (keep === "theirs") return clearInput(s, nodeId, "theirs")
          found.owned.conflict = undefined
          inputChanged(s, found.entry, "mine")
          return true
        },
        act: (nodeId) => act(s, nodeId),
      }),
    }
    return s
  }

  function snapshot(s: Surface): WireRoot {
    const children = s.tree.snapshot().children!, data = deepFreeze(s.tree.data), { wire } = s
    let state: Record<string, Json> | undefined
    if (s.tree.hasState) {
      state = {}
      for (const [name, cell] of s.tree.allCells()) if (cell.declared && !isDerived(name)) state[name] = cell.initial!
      state = wire && equal(wire.state, state) ? wire.state : deepFreeze(state)
    }
    if (wire && wire.children === children && wire.data === data && wire.state === state && wire.requires === s.requires && wire.fallback === s.fallback) return wire
    return s.wire = Object.freeze({ children, ...(data === undefined ? {} : { data }), ...(state ? { state } : {}), ...(s.requires ? { requires: s.requires } : {}), ...(s.fallback === undefined ? {} : { fallback: s.fallback }) })
  }

  function close(id: string): boolean {
    if (undo) return false
    const slot = slots.get(id), s = slot?.surface
    if (slot) {
      slots.delete(id)
      slot.cancelTimer?.()
      dropHeld(slot, () => true)
    }
    // A restore can bring actions without a surface. Remove them all before abort listeners can open another run.
    const ending = [...ledger.all()].filter((item) => item.record.surfaceId === id)
    for (const item of ending) ledger.delete(item, false)
    const abort = () => { for (const item of ending) item.controller?.abort() }
    if (!s) { abort(); return false }
    open--
    ids = undefined
    s.closed = true
    closed.set(id, (s.epoch === null ? s.retired : [...s.retired, s.epoch]).slice(-MAX_RETIRED))
    if (closed.size > MAX_CLOSED) closed.delete(closed.keys().next().value!)
    together(() => {
      deliver(changed(s, "closed", NONE, true, undefined, undefined, { removed: Object.freeze(Array.from(s.tree.entries(), (entry) => entry.id)) }))
      abort()
    })
    return true
  }

  // ---------------------------------------------------------------- checkpoint

  /** For calls that have no answer for "not now". */
  const mustRest = (): void => { if (undo) throw new Error("An event is being checked. Call this after validateSurface returned.") }

  function checkpoint({ inputs = true }: { inputs?: boolean } = {}): SurfaceCheckpoint {
    mustRest()
    const surfaces: SurfaceCheckpoint["surfaces"][number][] = []
    for (const { surface: s } of slots.values()) if (s) {
      const values = inputs ? [...s.inputs.values()].filter(({ secret }) => !secret) : []
      surfaces.push({ id: s.id, ...(s.scope === undefined ? {} : { scope: s.scope }), epoch: s.epoch, revision: s.revision, status: s.status, ...(s.error ? { error: s.error } : {}), root: snapshot(s), retired: [...s.retired],
        inputs: values.map(({ nodeId, owns, value, accepted, conflict, server, number }) => {
          const here = components.get(s.tree.get(nodeId)?.type ?? "")?.definition.owns === owns
          return { nodeId, owns, value, ...(accepted ? { accepted } : {}), ...(conflict ? { conflict } : {}),
            ...(here || server === undefined ? {} : { server }), ...(here || !number ? {} : { number }) }
        }), ...(inputs ? chosenState(s) : {}) })
    }
    return { format: "open-genui-checkpoint", version: 1, surfaces,
      actions: Array.from(ledger.all(), (item) => ({ ...item.record, args: item.secret || !inputs ? null : item.record.args, last: ledger.answers.get(placeOfRecord(item.record)) === item })) }
  }

  /** The local values that the user chose. Not when the control that wrote one holds a password by now. */
  function chosenState(s: Surface): { state?: JsonObject } {
    const state: Record<string, Json> = {}
    for (const [name, { value, touched, by }] of s.tree.allCells()) {
      const writer = by === undefined ? undefined : s.tree.get(by)
      if (touched && !(writer && shown(s, writer).props.kind === "password")) state[name] = value!
    }
    return Object.keys(state).length ? { state } : {}
  }

  function restore(raw: unknown): RestoreResult {
    if (undo) return Object.freeze({ ok: false, code: "invalid_checkpoint", message: "An event is being checked. Restore after validateSurface returned." })
    const refused = (code: Extract<RestoreResult, { ok: false }>["code"], message: string): RestoreResult => {
      trace({ kind: "restore", outcome: "rejected", surfaceId: null, code })
      return Object.freeze({ ok: false, code, message })
    }
    if (disposed) return refused("invalid_checkpoint", "The session is disposed. Create a new one.")
    const made: Surface[] = [], actions: (LedgerEntry & { last: boolean })[] = []
    try {
      const { value } = detach(raw, Math.min(limits.maxEventBytes * (limits.maxSurfaces + 1), 2 ** 29), 2 * wireLimits.maxDepth + 32)
      if (!isRecord(value) || value.format !== "open-genui-checkpoint" || !Number.isSafeInteger(value.version)) return refused("invalid_checkpoint", "This is not a checkpoint. Pass the result of checkpoint().")
      if (value.version !== 1) return refused("unsupported_checkpoint", `This version reads checkpoint version 1, not ${value.version}. Keep the stored checkpoint and use a newer version of the package.`)
      if (!Array.isArray(value.surfaces) || !Array.isArray(value.actions)) return refused("invalid_checkpoint", "The checkpoint has no surfaces or no actions.")
      deepFreeze(value)
      const surfaces = value.surfaces
      for (const saved of surfaces) made.push(readSurface(saved))
      for (const saved of value.actions) actions.push(readAction(saved))
      if (new Set(made.map(({ id }) => id)).size < made.length) return refused("invalid_checkpoint", "The checkpoint has one surface twice.")
      // The file sets no scope, it only has to come from the present one.
      if (made.some((s, i) => s.scope !== surfaces[i].scope) || actions.some(({ record }) => record.scope !== scopeOf(record.surfaceId))) {
        return refused("scope_mismatch", "The checkpoint is from another scope. Check its owner before restoring it.")
      }
      for (const { id } of made) if (slots.get(id)?.surface) return refused("surface_exists", `Surface "${id}" is open. Close it before the restore.`)
      if (open + made.length > limits.maxSurfaces) return refused("invalid_checkpoint", `The checkpoint opens more than ${limits.maxSurfaces} surfaces.`)
    } catch (error) {
      // Only a proxy of the caller can throw something else.
      return refused("invalid_checkpoint", `The checkpoint cannot be used: ${error instanceof Fault ? error.message : "It cannot be read as plain JSON."}`)
    }
    const unsettled = [...ledger.all(), ...actions].filter(({ record }) => !isSettled(record)).length
    if (unsettled > limits.maxActions) return refused("invalid_checkpoint", `The checkpoint has more than ${limits.maxActions} actions without a result.`)
    // A stored file cannot go around the check. Nothing of it stays: the views do not know the actions of the file yet.
    if (validateSurface) for (const s of made) {
      const failure = attempt(s, "restore", false, () => s.tree.hold(), true)
      if (failure) return refused("invalid_checkpoint", `The checkpoint cannot be used: ${failure.message}.`)
    }
    // Every surface is there before a listener hears of the first one.
    together(() => {
      const touched: LedgerEntry[] = []
      for (const { last, ...item } of actions) if (!ledger.get(item.record.id)) {
        const room = ledger.makeRoom()
        if (typeof room === "object") touched.push(room)
        if (!room) continue
        ledger.add(item)
        if (last) ledger.show(placeOfRecord(item.record), isSettled(item.record) ? item : undefined)
        // A surface that was open before has listeners and views.
        if (slots.get(item.record.surfaceId)?.surface) touched.push(item)
      }
      trace({ kind: "restore", outcome: "restored", surfaceId: null, ids: made.slice(0, 100).map(({ id }) => id) })
      for (const s of made) install(s.slot, s)
      for (const s of made) deliver(changed(s, "opened", NONE, true, undefined, undefined, { placed: Object.freeze([...s.view.getChildIds(s.id)].reverse()) }))
      for (const item of touched) actionChanged(item)
    })
    // Events that came before the restore can close their gap now.
    for (const { id } of made) drain(id)
    return Object.freeze({ ok: true, surfaceIds: Object.freeze(made.map(({ id }) => id)) })
  }

  function readSurface(saved: unknown): Surface {
    const bad = (what: string): never => fail("invalid_event", `The checkpoint has a surface with a bad ${what}.`)
    if (!isRecord(saved) || !isNodeId(saved.id)) return bad("id")
    const { id, epoch, revision, status, error, root, retired, inputs } = saved
    if (epoch !== null && !isNodeId(epoch)) bad("epoch")
    if (saved.scope !== undefined && !isTag(saved.scope)) bad("scope")
    // The same checks as for an event: a stored file is input like any other.
    const read = readEvent({ v: 2, type: "surface.started", data: { surfaceId: id, revision, root } }, { ...wireLimits, maxBytes: Number.MAX_SAFE_INTEGER, maxDepth: 2 * wireLimits.maxDepth })
    if (!read.ok) return fail(read.code, read.message)
    if (status !== "streaming" && status !== "completed" && status !== "failed") bad("status")
    if (error !== undefined && (!isRecord(error) || !isTag(error.code) || !isMessage(error.message))) bad("error")
    if (!Array.isArray(retired) || !retired.every(isNodeId)) return bad("list of retired epochs")
    if (!Array.isArray(inputs) || inputs.length > limits.maxInputs) return bad("list of inputs")
    const { data } = read.event as StartEvent
    const s = createSurface(slots.get(id) ?? createSlot(id))
    s.tree.reset(data.root, read.longest)
    s.tree.seal()
    readRoot(s, data.root)
    if (saved.state !== undefined) {
      if (!isRecord(saved.state) || !Object.keys(saved.state).every(isStateName) ||
        !s.tree.assign(new Map(Object.entries(saved.state as JsonObject).map(([name, value]) => [name, { value, touched: true, text: undefined, by: undefined }])))) bad("list of local values")
    }
    // Restore the saved run, not permission to restart the runs closed since the file was saved.
    const past = new Set<string>(retired)
    for (const run of closed.get(id) ?? []) { past.delete(run); past.add(run) }
    if (typeof epoch === "string") past.delete(epoch)
    Object.assign(s, { epoch, revision: data.revision, status, retired: [...past].slice(-MAX_RETIRED) })
    if (isRecord(error)) s.error = Object.freeze({ code: error.code as string, message: error.message as string })
    const isValue = (value: unknown, max = limits.maxTextLength): value is InputValue => typeof value === "boolean" || (typeof value === "string" && value.length <= max)
    // The producer's value can come from the data, which has its own limit.
    const isServer = (value: unknown): value is InputValue | null => value === null || isValue(value, Math.max(limits.maxTextLength, limits.maxDataBytes))
    for (const item of inputs) {
      const conflict = isRecord(item) ? item.conflict : undefined
      if (!isRecord(item) || !isNodeId(item.nodeId) || typeof item.owns !== "string" || !isValue(item.value) ||
        (item.server !== undefined && !isServer(item.server)) || (conflict !== undefined && (!isRecord(conflict) || !isServer(conflict.value) || !isWhole(conflict.revision)))) return bad("user value")
      const { nodeId, owns, value } = item, entry = s.tree.get(nodeId), component = entry && components.get(entry.type), here = component?.definition.owns === owns
      const { props } = here ? resolve(entry!.props, s.tree, component!.rules) : { props: undefined }
      s.inputs.set(inputKey(owns, nodeId), { nodeId, owns, value, conflict: conflict as Owned["conflict"], accepted: item.accepted === true, secret: props?.kind === "password",
        server: props ? ownedValue(component!, props) : item.server as Owned["server"], number: props ? isNumeric(component!, props) : item.number === true })
    }
    if (strict) for (const owned of s.inputs.values()) if (outlived(s, owned)) release(s, owned)
    return s
  }

  const isMessage = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_MESSAGE
  function readAction(saved: unknown): LedgerEntry & { last: boolean } {
    const good = isRecord(saved) && isNodeId(saved.id) && isNodeId(saved.surfaceId) && (saved.scope === undefined || isTag(saved.scope)) && (saved.epoch === null || isNodeId(saved.epoch)) && isNodeId(saved.nodeId) &&
      typeof saved.name === "string" && (saved.args === null || isRecord(saved.args)) && isWhole(saved.revision) && isWhole(saved.attempt) && saved.attempt > 0 &&
      typeof saved.createdAt === "number" && (saved.message === undefined || isMessage(saved.message)) && (saved.last === undefined || typeof saved.last === "boolean") &&
      (saved.status === "pending" || saved.status === "unknown" || !!readOutcome(saved))
    if (!good) return fail("invalid_event", "The checkpoint has a bad action.")
    const { id, surfaceId, epoch, nodeId, name, args, revision, attempt, status, message, createdAt, scope } = saved as unknown as ActionRecord
    // Nobody waits for the answer any more, so nobody knows how it ended.
    return { record: Object.freeze({ id, surfaceId, ...(scope === undefined ? {} : { scope }), epoch, nodeId, name, args, revision, attempt, status: status === "pending" ? "unknown" : status, ...(message ? { message } : {}), createdAt }),
      secret: args === null, opaque: args === null, restored: true,
      // Version 0.2.0 did not write which answer a node shows. Then its newest request decides. What this session knows about the node is newer than the file.
      last: saved.last !== false && !ledger.has(placeOf(surfaceId, epoch, nodeId)) }
  }

  // ---------------------------------------------------------------- session

  return {
    receive,
    surface: (id) => slots.get(id)?.surface?.view,
    surfaceIds: () => ids ??= Object.freeze([...slots.values()].filter(({ surface }) => surface).map(({ id }) => id)),
    subscribe(listener) {
      // Wrapped, so the same function can listen twice and each stop ends one of them.
      const entry = (change: SurfaceChange) => listener(change)
      if (!disposed && !undo) listeners = [...listeners, entry]
      return () => { if (!undo) listeners = listeners.filter((other) => other !== entry) }
    },
    actions: (surfaceId) => Object.freeze(Array.from(ledger.all(), ({ record }) => record).filter((record) => surfaceId === undefined || record.surfaceId === surfaceId)),
    settleAction(id, outcome) {
      const item = undo ? undefined : ledger.get(id)
      return !!item && settle(item, outcome)
    },
    retryAction,
    checkpoint,
    restore,
    setScope,
    hello: (): SurfaceHello => Object.freeze({ protocol: Object.freeze({ min: 1, max: 2 }), catalog: `${catalog.id}@${catalog.version}`, components: Object.freeze([...components.names]), limits }),
    close,
    getState(id) {
      const s = slots.get(id)?.surface
      return s && stateOf(s)
    },
    setState,
    dispose() {
      mustRest()
      disposed = true
      listeners = NONE
      jobs.length = 0
      for (const { surface, cancelTimer } of slots.values()) {
        cancelTimer?.()
        if (surface) surface.closed = true
      }
      for (const item of [...ledger.all()]) ledger.delete(item)
      slots.clear()
      closed.clear()
      scopes.clear()
      ids = undefined
      open = heldBytes = 0
    },
  }
}

// ---------------------------------------------------------------- downgrade

const FLAT_ITEMS = 128
const FLAT_TEXT = 4096
/** The first version refuses an event above 512 KiB. The rest is for the envelope of a start: ids have at most 128 characters. */
const FLAT_BYTES = 512 * 1024 - 1024

/** The surface as a protocol 1 state, for a consumer of the first version. `omitted` lists every node that does not fit there. */
export function toFlatState(view: SurfaceView): { state: State; omitted: readonly string[] } {
  const info = view.info(), items: State["items"][number][] = [], omitted: string[] = []
  const short = (value: unknown): value is string => typeof value === "string" && value.length <= FLAT_TEXT
  let bytes = 0
  const add = (id: string, item: State["items"][number] | undefined) => {
    const size = item && items.length < FLAT_ITEMS ? textBytes(JSON.stringify(item), false) + 1 : Infinity
    if (bytes + size > FLAT_BYTES) omitted.push(id)
    else {
      bytes += size
      items.push(item!)
    }
  }
  const text = (type: "heading" | "text" | "button", { id, props }: ViewNode, value: unknown) =>
    short(value) ? { id, type, text: value, ...transition(props) } : undefined
  const visit = (id: string) => {
    const node = view.getNode(id)!, { type, props } = node
    if (props.hidden === true) return
    const words = props.text ?? props.label ?? props.title ?? props.summary
    if (type === "group") {
      if (props.title !== undefined) add(id, text("heading", node, props.title))
    } else if (type === "heading") add(id, text("heading", node, props.text ?? ""))
    // Protocol 1 has no disabled controls, so a button that must not run and a field that takes no value become text.
    else if (type === "button") add(id, text(node.action && props.disabled !== true ? "button" : "text", node, props.text ?? ""))
    else if (type === "field") add(id, node.input ? flatField(node, short) : text("text", node, fieldText(props)))
    else if (type === "metric") add(id, text("text", node, `${words}: ${typeof props.value === "object" ? "" : props.value}${typeof props.unit === "string" ? ` ${props.unit}` : ""}`))
    else if (type === "slider" || type === "stepper") add(id, text("text", node, fieldText({ label: props.label, value: node.input?.value ?? "" })))
    else if (words === undefined && isRecord(props.cells)) add(id, text("text", node, Object.values(props.cells).filter((cell) => typeof cell !== "object").join(", ")))
    else add(id, text("text", node, typeof words === "string" ? words : type === "text" ? "" : `[${type}]`))
    if (!node.degraded || type === "group") view.getChildIds(id).forEach(visit)
  }
  if (info.missing.length) {
    // An item cannot have the id of the surface.
    items.push({ id: view.id === "fallback" ? "fallback-text" : "fallback", type: "text", text: short(info.fallback) ? info.fallback : "This surface needs a newer app." })
    omitted.push(...view.getChildIds(view.id))
  } else view.getChildIds(view.id).forEach(visit)
  const code = info.error?.code.replace(/[^\w:-]/g, "_") ?? ""
  return { state: { id: view.id, revision: info.revision, status: info.status, items,
    ...(info.error ? { error: { code: isNodeId(code) ? code : "error", message: cut(info.error.message, 200).trim() || "The surface failed." } } : {}) }, omitted }
}

const transition = (props: ViewNode["props"]) => isTransition(props.transition) ? { transition: props.transition } : {}

/** The label, and the value as the user would see it. A password shows nothing, also when it has options. */
function fieldText({ label = "", value, kind, options }: ViewNode["props"]): string {
  const option = kind !== "password" && Array.isArray(options) ? options.find((choice) => isRecord(choice) && choice.value === value) : undefined
  const words = isRecord(option) ? option.label : kind === "password" || typeof value === "object" ? "" : value ?? ""
  return words === "" ? String(label) : `${label}: ${words}`
}

function flatField({ id, props }: ViewNode, short: (value: unknown) => value is string): State["items"][number] | undefined {
  const { label = "", placeholder, options } = props, value = props.kind === "password" ? undefined : typeof props.value === "number" ? String(props.value) : props.value ?? undefined
  if (!short(label) || (value !== undefined && !short(value)) || (placeholder !== undefined && !short(placeholder))) return undefined
  const choices = Array.isArray(options) ? options.filter(isRecord) : undefined
  if (choices && (choices.length > FLAT_ITEMS || new Set(choices.map((choice) => choice.value)).size < choices.length || !choices.every((choice) => short(choice.value) && short(choice.label)))) return undefined
  return { id, type: "field", label, ...transition(props), ...(value === undefined ? {} : { value }), ...(placeholder === undefined ? {} : { placeholder }),
    ...(choices ? { options: choices.map((choice) => ({ value: choice.value as string, label: choice.label as string, ...(choice.disabled === true ? { disabled: true } : {}) })) } : {}) }
}
