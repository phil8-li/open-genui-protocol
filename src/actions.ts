// The ledger of one session: what was sent, under which id, and how it ended.
import { isBinding, isInputRef } from "./live-tree.ts"
import { isOutcomeStatus, isRecord, lookup, put } from "./protocol.ts"
import type { ActionOutcome, ActionRecord, InputValue, Json, JsonObject } from "./surface-types.ts"

/** The `action` property of a node, or the node id for a protocol 1 button. */
export type Intent = Readonly<{ name: string; args: JsonObject; key?: string; repeat: boolean }>

export type LedgerEntry = {
  record: ActionRecord
  /** The user's values that this action delivered, by input key. Unknown after a restore. */
  sent?: ReadonlyMap<string, InputValue | null>
  /** An argument came from a password field, so the arguments never leave this session. */
  secret: boolean
  /** The arguments are gone: the checkpoint did not hold them. */
  opaque: boolean
  /** The view of its node shows this answer. At most one for a node in an epoch. */
  last?: boolean | undefined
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
export function actionId(surfaceId: string, epoch: string | null, nodeId: string, { name, key }: Intent, args: JsonObject, salt?: string, secret = false): string {
  return `a_${digest(canonical([surfaceId, epoch ?? "", nodeId, name, key ?? args, ...(salt === undefined ? [] : [salt])]))}${secret ? SECRET : ""}`
}

export function readOutcome(value: unknown): ActionOutcome | undefined {
  if (!isRecord(value) || !isOutcomeStatus(value.status)) return undefined
  const { status, message } = value
  return typeof message === "string" && message ? { status, message: message.slice(0, 4096) } : { status }
}

const RANK: Readonly<Record<string, number>> = { failed: 1, rejected: 2, succeeded: 3 }
/** The service knows more than a broken connection, so its refusal corrects a failure. What it did counts more than what it refused:
 * the same id can go out again after a refusal, also from another page. Nothing corrects a success. */
export const corrects = (outcome: ActionOutcome, { status }: ActionRecord): boolean => RANK[outcome.status] > (RANK[status] ?? 0)
export const isSettled = ({ status }: ActionRecord): boolean => status === "succeeded" || status === "failed" || status === "rejected"

export class Ledger {
  private readonly entries = new Map<string, LedgerEntry>()
  /** Action ids of each node, oldest first. */
  private readonly nodes = new Map<string, Set<string>>()
  private readonly max: number
  constructor(max: number) { this.max = max }

  get(id: string): LedgerEntry | undefined { return this.entries.get(id) }
  all(): Iterable<LedgerEntry> { return this.entries.values() }
  has(surfaceId: string, nodeId: string): boolean { return this.nodes.has(`${surfaceId} ${nodeId}`) }
  /** The last entry of a node that matches. */
  last(surfaceId: string, nodeId: string, test: (entry: LedgerEntry) => boolean): LedgerEntry | undefined {
    let found: LedgerEntry | undefined
    for (const id of this.nodes.get(`${surfaceId} ${nodeId}`) ?? []) {
      const entry = this.entries.get(id)!
      if (test(entry)) found = entry
    }
    return found
  }

  /** From now on the node shows the answer of `entry`, or none. */
  mark({ surfaceId, epoch, nodeId }: Pick<ActionRecord, "surfaceId" | "epoch" | "nodeId">, entry?: LedgerEntry): void {
    for (const id of this.nodes.get(`${surfaceId} ${nodeId}`) ?? []) {
      const item = this.entries.get(id)!
      if (item.record.epoch === epoch) item.last = item === entry
    }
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
    const { id, surfaceId, nodeId } = entry.record, node = `${surfaceId} ${nodeId}`, ids = this.nodes.get(node)
    this.entries.set(id, entry)
    if (ids) ids.add(id)
    else this.nodes.set(node, new Set([id]))
  }

  /** Stops the timer, tells the handler to stop, and forgets the entry. */
  delete(entry: LedgerEntry): void {
    const { id, surfaceId, nodeId } = entry.record, node = `${surfaceId} ${nodeId}`, ids = this.nodes.get(node)
    entry.cancelTimer?.()
    entry.controller?.abort()
    this.entries.delete(id)
    if (ids?.delete(id) && !ids.size) this.nodes.delete(node)
  }
}

/** Arguments with every reference resolved. `missing` names the first one without data or without an input: it must not run. */
export function resolveArguments(args: JsonObject, data: Json | undefined, read: (nodeId: string) => Json | undefined): { args: JsonObject; missing: string | undefined } {
  const out: Record<string, Json> = {}
  let missing: string | undefined
  for (const key of Object.keys(args)) {
    const raw = args[key], value = isInputRef(raw) ? read(raw.$input) : isBinding(raw) ? lookup(data, raw.$bind) : raw
    if (value === undefined) missing ??= key
    else put(out, key, value)
  }
  return { args: Object.freeze(out), missing }
}
