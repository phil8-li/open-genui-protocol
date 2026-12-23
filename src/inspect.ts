import type { Json, JsonObject, ReceiveResult, SurfaceCode, SurfaceSession, SurfaceView, TraceEntry } from "./surface-types.ts"

export type Recording = Readonly<{
  format: "open-genui-recording"; version: 1; dropped: number; events: readonly Readonly<{ at: number; event: Json }>[]
}>

const enc = new TextEncoder(), freeze = Object.freeze
const has = (s: string | undefined, v: string) => Boolean(s && !v.includes(" ") && s.includes(` ${v} `))
const KEPT_STR = " type surfaceId id nodeId parentId actionId epoch op prop path code $bind $input "
const KEPT_NUM = " v revision baseRevision nextRevision index "
const CONTENT = " cells value options series points "
const ENUMS: Readonly<Record<string, string>> = {
  live: " off polite assertive ", transition: " none fade slide morph ", layout: " stack row grid ",
  gap: " none small medium large ", role: " group form list region ", align: " start end ",
  tone: " neutral positive negative warning info success error primary danger ",
  kind: " text multiline number email url date password bar line ",
  status: " waiting running done failed succeeded rejected pending unknown ",
}

type Ctx = "s" | "a" | "c" | "m" | "x"

function redact(v: Json, ctx: Ctx, k = ""): Json {
  if (v === null || typeof v === "boolean") return v
  if (typeof v === "number") return ctx === "s" && has(KEPT_NUM, k) ? v : 0
  if (typeof v === "string") {
    return k === "$bind" || k === "$input" || ctx === "m" || (ctx === "a" && (k === "name" || k === "key")) || (ctx === "c" && k === "key") ||
      ((ctx === "s" || ctx === "c") && (has(KEPT_STR, k) || has(ENUMS[k], v))) ? v : "x".repeat(v.length)
  }
  if (Array.isArray(v)) {
    if (ctx === "s" && (k === "requires" || k === "unset")) return v.map((e) => typeof e === "string" ? e : redact(e, "x"))
    return v.map((e) => redact(e, ctx !== "s" ? "x" : k === "columns" ? "c" : k === "children" || k === "patch" ? "s" : "x"))
  }
  const obj = v as JsonObject, out: Record<string, Json> = {}
  for (const key of Object.keys(obj)) {
    const next: Ctx = ctx === "s"
      ? (key === "meta" ? "m" : key === "action" ? "a" : has(CONTENT, key) || (key === "data" && k === "root") ? "x" : "s")
      : (ctx === "a" && key === "args" ? "x" : ctx)
    const r = redact(obj[key], next, key)
    if (key === "__proto__") Object.defineProperty(out, key, { value: r, enumerable: true, writable: true, configurable: true })
    else out[key] = r
  }
  return out
}

export function redactEvent(event: Json): Json { return redact(event, "s") }

export function createRecorder(options?: {
  maxEvents?: number; maxBytes?: number; redact?: boolean; now?: () => number
}): { record(raw: unknown): void; recording(): Recording; clear(): void } {
  const maxE = Math.max(0, Math.floor(options?.maxEvents ?? 1000))
  const maxB = Math.max(0, Math.floor(options?.maxBytes ?? 4 * 1024 * 1024))
  const doRedact = options?.redact ?? true, now = options?.now ?? Date.now
  let list: [Readonly<{ at: number; event: Json }>, number][] = [], total = 0, dropped = 0
  return {
    record(raw) {
      let val: Json
      try {
        if (typeof raw === "string") { try { val = JSON.parse(raw) as Json } catch { val = raw } }
        else val = JSON.parse(JSON.stringify(raw)) as Json
      } catch { dropped++; return }
      const entry = freeze({ at: now(), event: doRedact ? redact(val, "s") : val })
      const bytes = enc.encode(JSON.stringify(entry)).byteLength
      if (!maxE || bytes > maxB) { dropped++; return }
      while (list.length >= maxE || total + bytes > maxB) { total -= list.shift()![1]; dropped++ }
      list.push([entry, bytes]); total += bytes
    },
    recording: () => freeze({ format: "open-genui-recording" as const, version: 1 as const, dropped, events: freeze(list.map((x) => x[0])) }),
    clear() { list = []; total = 0; dropped = 0 },
  }
}

export function replayInto(session: SurfaceSession, recording: Recording, options?: { until?: number }): readonly ReceiveResult[] {
  if (recording?.format !== "open-genui-recording" || recording.version !== 1 || !Array.isArray(recording.events)) return freeze([])
  const n = options?.until === undefined ? recording.events.length : Math.max(0, Math.min(recording.events.length, Math.floor(options.until)))
  const out: ReceiveResult[] = []
  for (let i = 0; i < n; i++) out.push(session.receive(recording.events[i].event))
  return freeze(out)
}

const RESYNC = "; send surface.started.", LIM = " limit reached; trim or raise limit."
const EXPLAIN: Readonly<Record<SurfaceCode, string>> = {
  event_too_large: `Byte${LIM}`, invalid_json: "Invalid JSON; fix framing and resend.",
  invalid_event: "Invalid event; validate fields and depth.", unsupported_event: "Unknown event; ignore or upgrade.",
  unsupported_op: "Unknown required op; send supported op.", stale_revision: "Stale revision; drop or advance.",
  retired_epoch: "Retired epoch; send active epoch.", missing_epoch: "Missing epoch; include active epoch.",
  revision_gap: `Revision gap${RESYNC}`, inactive_surface: `Surface inactive${RESYNC}`,
  unknown_node: `Unknown node${RESYNC}`, duplicate_id: "Duplicate id; use unique id or replace.",
  replacement_id_mismatch: "Replacement id mismatch; match nodeId.", out_of_range: "Index out of range; clamp to child count.",
  invalid_move: "Move into own subtree; pick another parent.", invalid_target: "Invalid op target; use valid container or prop.",
  invalid_path: "Invalid JSON Pointer; fix or create parent.", max_surfaces: `Surface${LIM}`,
  max_nodes: `Node${LIM}`, max_depth: `Depth${LIM}`, max_text: `Text${LIM}`, max_data: `Data${LIM}`,
  max_held: `Buffer full${RESYNC}`, unknown_action: "Unknown action id; ignore stale outcome.",
  disposed: "Session disposed; create a new session.",
}

export function createInspector(options?: { limit?: number }): {
  onTrace(entry: TraceEntry): void
  entries(filter?: { surfaceId?: string; kind?: TraceEntry["kind"] }): readonly TraceEntry[]
  counts(): Readonly<Record<string, number>>
  explain(entry: TraceEntry): string
  clear(): void
} {
  const limit = Math.max(0, Math.floor(options?.limit ?? 500))
  let buf: TraceEntry[] = [], tally: Record<string, number> = {}
  return {
    onTrace(e) {
      const k = `${e.kind}:${e.outcome}`
      tally[k] = (tally[k] ?? 0) + 1
      if (!limit) return
      if (buf.length >= limit) buf.shift()
      buf.push(freeze({ ...e }))
    },
    entries: (f) => freeze(!f ? buf.slice() : buf.filter((e) => (f.surfaceId === undefined || e.surfaceId === f.surfaceId) && (f.kind === undefined || e.kind === f.kind))),
    counts: () => freeze({ ...tally }),
    explain: (e) => e.code && Object.hasOwn(EXPLAIN, e.code)
      ? EXPLAIN[e.code as SurfaceCode]
      : `${e.kind} ${e.outcome}${e.kind === "snapshot_request" ? RESYNC : "; no repair needed."}`,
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
    let t = ""
    for (const k of ["text", "label", "title", "summary"]) if (typeof p[k] === "string" && p[k]) { t = p[k] as string; break }
    if (!t && n.type === "row" && p.cells && typeof p.cells === "object" && !Array.isArray(p.cells)) {
      t = Object.values(p.cells as JsonObject).filter((v) => v != null).map((v) => typeof v === "string" ? v : JSON.stringify(v)).join(" | ")
    }
    let line = `${"  ".repeat(d)}${n.type}${n.degraded ? ` [degraded:${n.degraded.type}]` : ""} #${n.id}${t ? ` "${t.replace(/\r?\n/g, "\\n")}"` : ""}`
    if (n.input) {
      if (n.input.value !== null) line += ` value=${p.kind === "password" && n.input.value !== "" ? "[redacted]" : JSON.stringify(n.input.value)}`
      if (n.input.conflict) line += " conflict"
      if (n.input.problem) line += ` problem=${n.input.problem}`
    }
    if (n.action) line += ` action=${n.action.name}:${n.action.state}`
    lines.push(line); push(id, d + 1)
  }
  return lines.join("\n")
}
