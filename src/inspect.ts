import type { Json, JsonObject, ReceiveResult, SurfaceCode, SurfaceSession, SurfaceView, TraceEntry } from "./surface-types.ts"

export type Recording = Readonly<{
  format: "open-genui-recording"; version: 1; dropped: number; events: readonly Readonly<{ at: number; event: Json }>[]
}>

const freeze = Object.freeze
const cap = (n: number | undefined, d: number) => Math.max(0, Math.floor(n ?? d))
const isStr = (v: unknown): v is string => typeof v === "string"
const isObj = (v: unknown): v is JsonObject => !!v && typeof v === "object" && !Array.isArray(v)
const has = (s: string, v: string) => !v.includes(" ") && s.includes(` ${v} `)
const ENUMS: Readonly<Record<string, string>> = {
  live: " off polite assertive ", transition: " none fade slide morph ", layout: " stack row grid ",
  gap: " none small medium large ", role: " group form list region ", align: " start end ",
  tone: " neutral positive negative warning info success error primary danger ",
  kind: " text multiline number email url date password bar line ",
  status: " waiting running done failed succeeded rejected pending unknown ",
}

// Where a value is: v event, d data, r root, o operation, n node, p props of a set, e error, a action, c column, m meta, x content.
// References live in a property (b), one level inside it (i), in the arguments (g) and one level inside them (h). Never deeper.
const KEPT = " v.type d.surfaceId d.epoch d.actionId r.id o.op o.nodeId o.parentId o.prop o.path n.id n.type e.code a.name a.key c.key h.$input "
const SUB = " v.meta:m v.data:d d.root:r d.error:e d.patch:o d.items:n r.children:n o.node:n o.props:p n.children:n n.action:a n.columns:c n.fallback:n n.*:b p.action:a p.columns:c p.fallback:n p.*:b a.args:g a.*:i b.*:i g.*:h "
const at = (path: string) => SUB.split(` ${path}:`)[1]?.[0]

// Keep protocol identifiers and catalog enums only at their protocol positions; redact all content.
// A list of open containers and no recursion, so depth cannot overflow the stack.
function redact(event: Json): Json {
  const open: [Record<string, Json>, string, string][] = []
  const copy = (v: Json, ctx: string, k: string): Json => {
    const ck = `${ctx}.${k}`
    if (typeof v === "number") return has(" v.v d.revision d.baseRevision d.nextRevision o.index ", ck) ? v : 0
    if (isStr(v)) {
      return ctx === "m" || has(KEPT, ck) || (k === "$bind" && v[0] === "/" && "nabigh".includes(ctx)) ||
        (Object.hasOwn(ENUMS, k) && has(ENUMS[k], v) && ("np".includes(ctx) || has(" d.status o.transition c.align ", ck))) ? v : "x".repeat(v.length)
    }
    if (!v || v === true) return v
    // A spread defines own properties, so a "__proto__" key stays data.
    const next = (Array.isArray(v) ? [...v] : { ...v as JsonObject }) as Record<string, Json>
    // JSON of 4 MiB cannot have as many. Without an end, a cycle would fill the memory.
    if (open.push([next, ctx, k]) > 15e5) throw new RangeError("Not JSON")
    return next as Json
  }
  const out = copy(event, "v", "")
  for (const [box, ctx, k] of open) for (const key of Object.keys(box)) {
    const v = box[key]
    if (!Array.isArray(box)) box[key] = copy(v, isObj(v) ? at(`${ctx}.${key}`) ?? at(`${ctx}.*`) ?? "x" : ctx, key)
    else if (!isStr(v) || !has(" r.requires n.requires p.requires o.unset ", `${ctx}.${k}`)) box[key] = copy(v, at(`${ctx}.${k}`) ?? "x", "")
  }
  return out
}

export function redactEvent(event: Json): Json { return redact(event) }

export function createRecorder(options?: {
  maxEvents?: number; maxBytes?: number; redact?: boolean; now?: () => number
}): { record(raw: unknown): void; recording(): Recording; clear(): void } {
  const maxE = cap(options?.maxEvents, 1000), maxB = cap(options?.maxBytes, 4 * 1024 * 1024)
  const { redact: hide = true, now = Date.now } = options ?? {}
  let list: [Readonly<{ at: number; event: Json }>, number][] = [], total = 0, dropped = 0
  return {
    record(raw) {
      let entry: Readonly<{ at: number; event: Json }>, bytes: number
      try {
        let val: Json
        if (isStr(raw)) { try { val = JSON.parse(raw) as Json } catch { val = raw } }
        else val = JSON.parse(JSON.stringify(raw)) as Json
        entry = freeze({ at: now(), event: hide ? redact(val) : val })
        bytes = new TextEncoder().encode(JSON.stringify(entry)).length
      } catch { return void dropped++ }
      if (!maxE || bytes > maxB) return void dropped++
      while (list.length >= maxE || total + bytes > maxB) { total -= list.shift()![1]; dropped++ }
      list.push([entry, bytes]); total += bytes
    },
    recording: () => freeze({ format: "open-genui-recording" as const, version: 1 as const, dropped, events: freeze(list.map((x) => x[0])) }),
    clear() { list = []; total = dropped = 0 },
  }
}

export function replayInto(session: SurfaceSession, recording: Recording, options?: { until?: number }): readonly ReceiveResult[] {
  if (recording?.format !== "open-genui-recording" || recording.version !== 1 || !Array.isArray(recording.events)) return freeze([])
  return freeze(recording.events.slice(0, cap(options?.until, Infinity)).flatMap((item) => isObj(item) && Object.hasOwn(item, "event") ? [session.receive(item.event)] : []))
}

const RESYNC = "; send surface.started.", LIM = " limit; trim or raise."
const EXPLAIN: Readonly<Record<SurfaceCode, string>> = {
  event_too_large: `Byte${LIM}`, invalid_json: "Invalid JSON; fix framing.",
  invalid_event: "Invalid event; check fields.", unsupported_event: "Unknown event; ignore.",
  unsupported_op: "Unknown op; send supported.", stale_revision: "Stale revision; drop.",
  retired_epoch: "Retired epoch; send active.", missing_epoch: "Missing epoch; send active.",
  revision_gap: `Revision gap${RESYNC}`, inactive_surface: `Inactive surface${RESYNC}`,
  unknown_node: `Unknown node${RESYNC}`, duplicate_id: "Duplicate id; rename or replace.",
  replacement_id_mismatch: "Id mismatch; match nodeId.", out_of_range: "Index out of range; clamp.",
  invalid_move: "Move into subtree; change parent.", invalid_target: "Invalid target; check node.",
  invalid_path: "Invalid pointer; fix path.", max_surfaces: `Surface${LIM}`,
  max_nodes: `Node${LIM}`, max_depth: `Depth${LIM}`, max_text: `Text${LIM}`, max_data: `Data${LIM}`,
  max_held: `Buffer full${RESYNC}`, unknown_action: "Unknown action; ignore.",
  disposed: "Disposed; new session.",
}

export function createInspector(options?: { limit?: number }): {
  onTrace(entry: TraceEntry): void
  entries(filter?: { surfaceId?: string; kind?: TraceEntry["kind"] }): readonly TraceEntry[]
  counts(): Readonly<Record<string, number>>
  explain(entry: TraceEntry): string
  clear(): void
} {
  const limit = cap(options?.limit, 500)
  let buf: TraceEntry[] = [], tally: Record<string, number> = {}
  return {
    onTrace(e) {
      const k = `${e.kind}:${e.outcome}`
      tally[k] = (tally[k] ?? 0) + 1
      if (buf.push(freeze({ ...e })) > limit) buf.shift()
    },
    entries: (f) => freeze(buf.filter((e) => (f?.surfaceId === undefined || e.surfaceId === f.surfaceId) && (f?.kind === undefined || e.kind === f.kind))),
    counts: () => freeze({ ...tally }),
    explain: (e) => e.code && Object.hasOwn(EXPLAIN, e.code) ? EXPLAIN[e.code as SurfaceCode]
      : `${e.kind} ${e.outcome}${e.kind === "snapshot_request" ? RESYNC : !e.code && !has(" rejected refused failed unknown error ", e.outcome) ? "; no repair needed." : `${e.code ? ` (${e.code})` : ""}; check and retry.`}`,
    clear() { buf = []; tally = {} },
  }
}

export function outline(view: SurfaceView): string {
  const info = view.info()
  if (info.missing.length) return `fallback: ${info.fallback ?? info.missing.join(", ")}`
  const lines: string[] = [], stack: [string, number][] = []
  const push = (pid: string, d: number) => { const c = view.getChildIds(pid); for (let i = c.length - 1; i >= 0; i--) stack.push([c[i], d]) }
  push(view.id, 0)
  while (stack.length) {
    const [id, d] = stack.pop()!, n = view.getNode(id)
    if (!n) continue
    const p = n.props
    let t = [p.text, p.label, p.title, p.summary].find((v) => isStr(v) && v) as string ?? ""
    if (!t && n.type === "row" && isObj(p.cells)) {
      t = Object.values(p.cells).filter((v) => v != null).map((v) => isStr(v) ? v : JSON.stringify(v)).join(" | ")
    }
    let line = `${"  ".repeat(d)}${n.type}${n.degraded ? ` [degraded:${n.degraded.type}]` : ""} #${n.id}${t ? ` "${t.replace(/\r?\n/g, "\\n")}"` : ""}`
    if (n.input) {
      if (n.input.value !== null) line += ` value=${(n.input.secret || p.kind === "password") && n.input.value !== "" ? "[redacted]" : JSON.stringify(n.input.value)}`
      if (n.input.conflict) line += " conflict"
      if (n.input.problem) line += ` problem=${n.input.problem}`
    }
    if (n.action) line += ` action=${n.action.name}:${n.action.state}`
    lines.push(line); push(id, d + 1)
  }
  return lines.join("\n")
}
