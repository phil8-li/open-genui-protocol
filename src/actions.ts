// The ledger of one session: what was sent, under which id, and how it ended.
import { follow, isContent, type Scope } from "./components.ts"
import { isInputRef } from "./live-tree.ts"
import { cut, deepFreeze, isOutcomeStatus, isRecord, OUTCOMES, put } from "./protocol.ts"
import type { ActionOutcome, ActionRecord, InputValue, Json, JsonObject } from "./surface-types.ts"

/** The `action` property of a node, or the node id for a protocol 1 button. */
export type Intent = Readonly<{ name: string; args: JsonObject; key?: string; repeat: boolean }>

export type LedgerEntry = {
  record: ActionRecord
  /** The user's values that this action delivered, by input key. Unknown after a restore. */
  sent?: ReadonlyMap<string, InputValue | null>
  /** A checkpoint does not identify the original inputs, even if a retry reconstructs some of them. */
  restored?: true
  /** Arguments may contain a password. Omit them from every checkpoint. */
  secret: boolean
  /** The arguments are gone: the checkpoint did not hold them. */
  opaque: boolean
  controller?: AbortController
  cancelTimer?: () => void
}

export function intentOf(nodeId: string, action: JsonObject | undefined, emits: "press" | "change"): Intent {
  const { name, args, key, repeat } = action ?? { name: nodeId }
  return { name: name as string, args: isRecord(args) ? args as JsonObject : {}, ...(typeof key === "string" ? { key } : {}),
    // A control that changes sends each change. A button sends the same intent once.
    repeat: typeof repeat === "boolean" ? repeat : emits === "change" }
}

function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (!isRecord(value)) return JSON.stringify(value)
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as JsonObject)[key])}`).join(",")}}`
}

/** 128 bits from four mixed 32-bit lanes. It names an intent. It is not a signature: the service must authorize every request. */
function digest(text: string): string {
  let a = 1779033703, b = 3144134277, c = 1013904242, d = 2773480762
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    a = b ^ Math.imul(a ^ unit, 597399067)
    b = c ^ Math.imul(b ^ unit, 2869860233)
    c = d ^ Math.imul(c ^ unit, 951274213)
    d = a ^ Math.imul(d ^ unit, 2716044179)
  }
  a = Math.imul(c ^ (a >>> 18), 597399067)
  b = Math.imul(d ^ (b >>> 22), 2869860233)
  c = Math.imul(a ^ (c >>> 17), 951274213)
  d = Math.imul(b ^ (d >>> 19), 2716044179)
  a ^= b ^ c ^ d
  return [a, b ^ a, c ^ a, d ^ a].map((lane) => (lane >>> 0).toString(16).padStart(8, "0")).join("")
}

export function randomBits(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (lane) => lane.toString(16).padStart(8, "0")).join("")
}

export const sameArguments = (a: JsonObject, b: JsonObject): boolean => canonical(a) === canonical(b)

const SECRET = "_s"
/** The id was made from a password, so another session cannot make it again. */
export const isSecretId = (id: string): boolean => id.endsWith(SECRET)

/** The same intent has the same id in every session. `salt` makes an id that nobody can predict or guess back. */
export function actionId(surfaceId: string, epoch: string | null, nodeId: string, { name, key }: Intent, args: JsonObject, salt?: string, secret = false, scope?: string): string {
  return `a_${digest(canonical([surfaceId, epoch ?? "", nodeId, name, key ?? args, ...(salt === undefined ? [] : [salt]), ...(scope === undefined ? [] : [[scope]])]))}${secret ? SECRET : ""}`
}

export function readOutcome(value: unknown): ActionOutcome | undefined {
  if (!isRecord(value) || !isOutcomeStatus(value.status)) return undefined
  const { status, message } = value
  return typeof message === "string" && message ? { status, message: cut(message) } : { status }
}

/** Every result corrects a request without one. */
export const corrects = (outcome: ActionOutcome, { status }: Pick<ActionRecord, "status">): boolean => OUTCOMES.indexOf(outcome.status) > OUTCOMES.indexOf(status)
export const isSettled = ({ status }: ActionRecord): boolean => isOutcomeStatus(status)

/** Names a node in one run of its surface. No id has a space. */
export const placeOf = (surfaceId: string, epoch: string | null, nodeId: string): string => `${surfaceId} ${epoch ?? ""} ${nodeId}`
export const placeOfRecord = ({ surfaceId, epoch, nodeId }: ActionRecord): string => placeOf(surfaceId, epoch, nodeId)

export class Ledger {
  private readonly entries = new Map<string, LedgerEntry>()
  /** Action ids of each place, oldest first. */
  private readonly nodes = new Map<string, Set<string>>()
  /** The request whose answer a node shows: the one that ended last. */
  readonly answers = new Map<string, LedgerEntry>()
  private readonly max: number
  constructor(max: number) { this.max = max }

  get(id: string): LedgerEntry | undefined { return this.entries.get(id) }
  all(): Iterable<LedgerEntry> { return this.entries.values() }
  has(place: string): boolean { return this.nodes.has(place) }
  /** The last entry of a node that matches. */
  last(place: string, test: (entry: LedgerEntry) => boolean): LedgerEntry | undefined {
    let found: LedgerEntry | undefined
    for (const id of this.nodes.get(place) ?? []) {
      const entry = this.entries.get(id)!
      if (test(entry)) found = entry
    }
    return found
  }

  /** From now on the node shows the answer of `entry`, or none. */
  show(place: string, entry?: LedgerEntry): void {
    if (entry) this.answers.set(place, entry)
    else this.answers.delete(place)
  }

  /** Makes room for one entry: the oldest settled one goes. False when every action is still open. */
  makeRoom(): LedgerEntry | boolean {
    if (this.entries.size < this.max) return true
    for (const entry of this.entries.values()) if (isSettled(entry.record)) {
      this.delete(entry)
      return entry
    }
    return false
  }

  add(entry: LedgerEntry): void {
    const { id } = entry.record, place = placeOfRecord(entry.record), ids = this.nodes.get(place)
    this.entries.set(id, entry)
    if (ids) ids.add(id)
    else this.nodes.set(place, new Set([id]))
  }

  /** Stops the timer, tells the handler to stop, and forgets the entry. */
  delete(entry: LedgerEntry, abort = true): void {
    const { id } = entry.record, place = placeOfRecord(entry.record), ids = this.nodes.get(place)
    entry.cancelTimer?.()
    if (this.answers.get(place) === entry) this.answers.delete(place)
    this.entries.delete(id)
    if (ids?.delete(id) && !ids.size) this.nodes.delete(place)
    if (abort) entry.controller?.abort()
  }
}

/** Arguments with every reference resolved. `missing` names the first one without data or without an input: it must not run. */
export function resolveArguments(args: JsonObject, scope: Scope, read: (nodeId: string) => Json | undefined): { args: JsonObject; missing: string | undefined } {
  const out: Record<string, Json> = {}
  let missing: string | undefined
  for (const key of Object.keys(args)) {
    const raw = args[key], found = isInputRef(raw) ? read(raw.$input) : follow(raw, scope), value = isContent(found) ? raw : found as Json | undefined
    if (value === undefined) missing ??= key
    else put(out, key, value)
  }
  return { args: deepFreeze(out), missing }
}
