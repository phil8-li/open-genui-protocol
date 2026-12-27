// Text of a model, as it arrives, becomes protocol 2 events: Markdown for prose, tags for structure, state for interaction.
// One cursor and one stack. An open element is already a whole node, so an unfinished document needs no repair. Nothing in the text runs:
// expressions are calculated by `expr.ts`, and markup is only a name with properties.
import { isNodeId } from "./events.ts"
import { closingBrace, evaluateNode, EXPR_LIMITS, isForbidden, nodeOf, parseCalls, parseData, parseExpr, parseTemplate, type EvalResult, type ExprCode, type Node, type ParseExprResult } from "./expr.ts"
import { equal, isRecord, isStateName, OwnedEvent } from "./protocol.ts"
import type { Json, JsonObject, LocalVerb, ProtocolEvent, ReactiveSurfaceSession, Scalar, SurfaceOp, WireNode, WireRoot } from "./surface-types.ts"

export { evaluateExpr, EXPR_LIMITS, parseExpr, parseTemplate } from "./expr.ts"
export type { EvalResult, Expr, ExprCode, ParseExprResult, Scalar } from "./expr.ts"

export type CompileCode =
  | ExprCode | "unknown_attribute" | "bad_attribute" | "unclosed_tag" | "unexpected_close" | "dropped_element"
  | "duplicate_id" | "duplicate_state" | "state_cycle" | "read_only_state" | "static_expression"
  | "max_source" | "max_pending" | "max_nodes" | "max_depth" | "max_state" | "max_programs" | "max_assets" | "asset_failed"
  /** An expression has no result: too much work, a value of the wrong type, or no finite number. */
  | "budget" | "type" | "not_finite"
  /** An expression reads a name that the text never declares. */
  | "unknown_state"
  /** The session refused what the compiler sent, so the pipe stopped. */
  | "rejected"
export type Diagnostic = Readonly<{ code: CompileCode; at: number; line: number; message: string }>

export type AssetRequest = Readonly<{ nodeId: string; query?: string; uri?: string; label: string }>
export type AssetResult = Readonly<{ uri: string; mediaType: string; label?: string }>

export type CompileOptions = Readonly<{
  /** Default "answer". */
  surfaceId?: string
  epoch?: string
  limits?: Partial<CompileLimits>
  /** Finds the file for an `asset` tag, as soon as the tag ends. The renderer still decides whether its address loads. */
  onResolveAsset?: (request: AssetRequest, context: Readonly<{ signal: AbortSignal }>) => AssetResult | null | Promise<AssetResult | null>
  /** Default 10,000. */
  assetTimeoutMs?: number
  /** Values that the user had before a reload. They count as chosen by the user. */
  userState?: JsonObject
  onDiagnostic?: (diagnostic: Diagnostic) => void
}>

export type CompileLimits = Readonly<{
  maxSource: number
  maxPending: number
  maxNodes: number
  maxDepth: number
  maxState: number
  maxPrograms: number
  maxAssets: number
}>
export const COMPILE_LIMITS: CompileLimits = Object.freeze({
  maxSource: 1_048_576, maxPending: 65_536, maxNodes: 2_000, maxDepth: 32, maxState: 256, maxPrograms: 500, maxAssets: 64,
})

export type CompileStep = Readonly<{
  /** False when a limit stopped the source, or after the end. What came before stays, and `end` still completes. */
  ok: boolean
  /** What this step made, also when it went to a session already. With `schedule` the events go out later, and this is empty. */
  events: readonly ProtocolEvent[]
}>

export type PipeOptions = Readonly<{
  /** Groups chunks: `(run) => requestAnimationFrame(run)`. Default: each `write` at once. */
  schedule?: (run: () => void) => void
}>

export type StreamCompiler = {
  readonly surfaceId: string
  /** Never throws for a text. */
  write(chunk: string): CompileStep
  end(): CompileStep
  /** Sends everything made so far, then each new event, and keeps the expressions alive. One session at a time. Returns the stop function. */
  pipe(session: ReactiveSurfaceSession, options?: PipeOptions): () => void
  /** The first 100. */
  diagnostics(): readonly Diagnostic[]
  dispose(): void
}

// ---------------------------------------------------------------- what the tags mean

const words = (text: string): ReadonlySet<string> => new Set(text.split(" "))
/** Tags of layout. They are a `group`. */
const LAYOUT: Readonly<Record<string, string>> = { stack: "stack", box: "stack", row: "row", grid: "grid" }
const CONTAINERS = words("group card tabs tab disclosure table")
/** The text inside goes to `text`. */
const TEXTS = words("heading text badge notice button markdown")
/** One node without children. The text inside goes to a label that is missing. */
const LEAVES = words("metric slider stepper field checkbox progress chart diff timeline diagram asset sandbox")
const NEEDS_LABEL = words("metric slider stepper field checkbox disclosure progress table chart timeline diagram asset sandbox")
const SHAPES = words("circle line rect arc label")
const NUMBERS = words("min max step level columns width height maxLength bytes x y x2 y2 r w h from to")
const FLAGS = words("disabled required hidden busy scroll open checked selectable liveAction visible")
const STRINGS = words("label text title subtitle footer caption unit delta detail description placeholder beforeLabel afterLabel before after summary error selected time")
/** Attributes of habit from HTML and React. The interface has no place for them. */
const REFUSED = words("children type style class className ref dangerouslySetInnerHTML innerHTML srcdoc srcDoc")
/** Marks inside prose. In a plain text only the content stays. */
const INLINE: Readonly<Record<string, string>> = { b: "**", strong: "**", i: "*", em: "*", code: "`", br: "\n", span: "", u: "", small: "", sub: "", sup: "", mark: "", kbd: "" }
const isKnown = (tag: string): boolean => Object.hasOwn(LAYOUT, tag) || CONTAINERS.has(tag) || TEXTS.has(tag) || LEAVES.has(tag) || tag === "state"

const MAX_OPS = 256
const MAX_HTML = 65_536
/** The longest name of a component that an event can carry. */
const MAX_TYPE = 128
/** The longest address of a file that `readAsset` accepts. */
const MAX_URI = 8192
const MAX_DIAGNOSTICS = 100
const MAX_RUNNING = 8
/** On a server: characters of calculated values that go out again whatever the length of the source is. */
const MAX_REWRITTEN = 65_536
/** Steps for one round of calculations after a change. */
const MAX_ROUND = 10_000
/** Data without a name in it is calculated once, and its limit of parts is its limit of work. */
const MAX_DATA_STEPS = 50_000

// ---------------------------------------------------------------- characters

const isLetter = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 65 && c <= 90)
const isDigit = (c: number): boolean => c >= 48 && c <= 57
const isWord = (c: number): boolean => isLetter(c) || isDigit(c) || c === 95
const isSpace = (c: number): boolean => c === 32 || c === 9
const LF = 10, CR = 13, QUOTE = 34, DOLLAR = 36, AMPERSAND = 38, APOSTROPHE = 39, STAR = 42, MINUS = 45, SLASH = 47, COLON = 58, LESS = 60, EQUALS = 61, MORE = 62, BACKSLASH = 92, TICK = 96, OPEN = 123, PIPE = 124, CLOSE = 125

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: "\u00a0" }
const decode = (text: string): string => text.includes("&") ? text.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, name: string) => ENTITIES[name]) : text
const titled = (name: string): string => {
  const text = name.replace(/_+/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2").trim().toLowerCase()
  return text.slice(0, 1).toUpperCase() + text.slice(1)
}

// ---------------------------------------------------------------- the compiler

/** A node while it is built. The compiler has its own copy of everything that it sent. */
type Draft = { id: string; type: string; children?: Draft[] } & Record<string, unknown>
type Attribute = { name: string; at: number; value: string | true; kind: "text" | "data" | "flag" }
type Read = { node: Node; reads: readonly string[] }

/** A calculated value. Its name in the session is `=` and a number. */
type Program = {
  readonly name: string
  readonly at: number
  node: Node
  reads: readonly string[]
  /** Prose has fixed text between its expressions. */
  parts?: (string | Read)[]
  /** A list whose items stand alone: one without a value is left out, and the others stay. */
  each: boolean
  value: Json | undefined
  state: string | undefined
  waits: boolean
  told: boolean
  /** Where a fixed value has to be written again when the document is compiled without a session. */
  readonly targets: [Draft, string][]
}

/** An element that is open. */
type Frame = {
  tag: string
  draft: Draft
  /** The same node inside the events that did not go out yet. */
  sent: Draft | undefined
  batch: number
  kind: "container" | "text" | "leaf"
  at: number
  /** Closing tags that will come for something inside that has no node. */
  skipped?: Map<string, number>
  shapes?: Shapes
}
/** The shapes inside a diagram. When one of them reads a name, the whole list is one calculated value. */
type Shapes = { list: Json[]; nodes: Node[]; program: Program | undefined; changed: boolean; sentRef: boolean }

/** The text that is growing: a block of prose or the inside of an element. */
type Sink = {
  frame: Frame
  prop: string
  /** Marks and line breaks stay. */
  markdown: boolean
  block: "" | "paragraph" | "heading" | "list" | "fence"
  /** The spaces before its first line. Later lines lose as many. */
  indent: number
  empty: boolean
  code: boolean
  /** Inside an element of Markdown: a line just began, or a fence is open. */
  start: boolean
  fenced: boolean
  gap: boolean
  fence: number
  fenceSize: number
  program: Program | undefined
}

const enum Mode { Block, Text, Tag, Line, Fence, Raw, Expression, Skip }
type Asset = { draft: Draft; request: AssetRequest; controller: AbortController; timer?: ReturnType<typeof setTimeout> }
type Table = { frame: Frame; keys: string[] }

/** The events of one step. A session keeps what it got, so a host gets a copy when it asks. */
class Step implements CompileStep {
  readonly ok: boolean
  #made: readonly ProtocolEvent[]
  #shared: boolean
  constructor(ok: boolean, made: readonly ProtocolEvent[], shared: boolean) {
    this.ok = ok
    this.#made = made
    this.#shared = shared
  }
  get events(): readonly ProtocolEvent[] {
    if (this.#shared) {
      this.#made = clone(this.#made)
      this.#shared = false
    }
    return this.#made
  }
}

function clone<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value
  if (Array.isArray(value)) return value.map(clone) as T
  const out: Record<string, unknown> = {}
  for (const key in value) out[key] = clone(value[key])
  return out as T
}

/** The name of a calculated value in `{ $state: "=1" }`. */
const programRef = (value: unknown): string | undefined => isRecord(value) && typeof value.$state === "string" && value.$state[0] === "=" ? value.$state : undefined

type Setup = { live: boolean; assets: boolean }

class Compiler {
  readonly surfaceId: string
  private readonly options: CompileOptions
  private readonly limits: CompileLimits
  /** Expressions stay references. Without a session they become the values that they have now. */
  private readonly live: boolean
  private readonly found: Diagnostic[] = []
  private readonly limitsTold = new Set<CompileCode>()

  // The text. `text` holds the present chunk and what the last one left, `i` is the cursor and `base` the place of `text` in the source.
  private text = ""
  private i = 0
  private base = 0
  private consumed = 0
  private readonly lines: number[] = []
  private mode: Mode = Mode.Block
  private indent = 0
  private stopped = false
  private ended = false
  /** The start of a token that a chunk cut. Nobody looks at it again before the token ends. */
  private carry = ""
  private from = 0
  /** Where the part begins that is not in `carry`. */
  private mark = 0
  /** The token began inside a text and not at the start of a line. The character before it, and the one before `text`. */
  private inText = false
  private prior = -1
  private before = -1
  private quote = 0
  private depth = 0
  /** Between backticks: the character before was a "$". The braces that were open outside of each expression between backticks. */
  private dollar = false
  private outer: number[] = []
  private sure = false
  private equals = false
  /** The character here is text, whatever it could begin. */
  private literal = false
  /** The line here is text and no table. */
  private plain = false
  private until = ""
  private purpose: "header" | "rule" | "row" | "directive" | "state" = "header"
  private header = ""
  private jsx = false

  private readonly root: Frame
  private readonly stack: Frame[]
  /** Elements that are too deep are left out. Their content stays, and their closing tags are expected. */
  private readonly ghosts = new Map<string, number>()
  private sink: Sink | undefined
  private table: Table | undefined
  /** White space that waits: at the end of a text it is dropped. `space` belongs to the present line, `above` to the lines before it. */
  private space = ""
  private above = ""
  private heading = ""
  private counter = 0
  private nodes = 0
  private readonly ids = new Set<string>()

  private readonly defaults: Record<string, Json> = {}
  /** Every name that an expression can read, with its present value. */
  private readonly scope = Object.create(null) as Record<string, Json>
  private readonly derived = new Map<string, Program>()
  private readonly programs = new Map<string, Program>()
  private readonly readers = new Map<string, Program[]>()
  private changedPrograms = new Map<string, Json>()
  private names = 0

  private started = false
  private revision = 0
  private completed = false
  private batch = 1
  private ops: SurfaceOp[] = []
  /** Without a session: the properties whose calculated value changed after they went out, and the characters that writing them again took. */
  private readonly stale = new Map<string, readonly [Draft, string]>()
  private rewritten = 0
  private firstState: Record<string, Json> | undefined
  private longest = 0

  private session: ReactiveSurfaceSession | undefined
  private unsubscribe: (() => void) | undefined
  private schedule: PipeOptions["schedule"]
  private scheduled = false
  /** Counts pipes and stops, so a run that an earlier pipe scheduled does nothing. */
  private pipes = 0
  private plainEvents = false
  private maxOps = MAX_OPS
  private seen: JsonObject | undefined

  private readonly queue: Asset[] = []
  private readonly running = new Set<Asset>()
  private assets = 0
  private readonly resolves: boolean
  private wake: (() => void) | undefined
  private disposed = false

  constructor(options: CompileOptions, { live, assets }: Setup) {
    const surfaceId = options.surfaceId ?? "answer"
    if (!isNodeId(surfaceId)) throw new RangeError("surfaceId needs 1 to 128 letters, digits, '-', '_' or ':'")
    if (options.epoch !== undefined && !isNodeId(options.epoch)) throw new RangeError("epoch needs 1 to 128 letters, digits, '-', '_' or ':'")
    const limits = { ...COMPILE_LIMITS }
    for (const name of Object.keys(limits) as (keyof CompileLimits)[]) {
      const value = options.limits?.[name] ?? COMPILE_LIMITS[name]
      if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`limits.${name} must be a whole number of 0 or more`)
      limits[name] = value
    }
    this.surfaceId = surfaceId
    this.options = options
    this.limits = limits
    this.live = live
    this.resolves = assets && !!options.onResolveAsset
    this.root = { tag: "", draft: { id: surfaceId, type: "", children: [] }, sent: undefined, batch: 0, kind: "container", at: 0 }
    this.stack = [this.root]
    this.ids.add(surfaceId)
  }

  // ---------------------------------------------------------------- the public steps

  write(chunk: string): CompileStep {
    if (this.ended || this.stopped) return new Step(false, NO_EVENTS, false)
    let text = typeof chunk === "string" ? chunk : String(chunk)
    const room = this.limits.maxSource - this.consumed, over = text.length > room
    if (over) text = text.slice(0, room)
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) this.lines.push(this.consumed + at)
    this.consumed += text.length
    this.longest += text.length
    this.feed(text, false)
    if (over && !this.stopped) {
      this.tell("max_source", this.consumed, `The text is longer than ${this.limits.maxSource} characters. The rest is left out.`)
      this.stopped = true
    }
    return this.flush(!this.stopped)
  }

  end(): CompileStep {
    if (this.ended) return new Step(false, NO_EVENTS, false)
    if (!this.stopped) {
      this.feed("", true)
      this.finishToken()
    }
    this.ended = true
    this.closeText()
    while (this.stack.length > 1) this.pop()
    const told = new Set<string>()
    for (const { reads, at } of this.programs.values()) for (const name of reads) {
      if (name in this.scope || this.derived.has(name) || told.has(name)) continue
      told.add(name)
      this.tell("unknown_state", at, `An expression reads "${name}", and no state declares it. Add <state ${name}={…} />.`)
    }
    return this.flush(true, true)
  }

  diagnostics(): readonly Diagnostic[] { return Object.freeze([...this.found]) }

  dispose(): void {
    this.disposed = this.ended = true
    this.stop()
    this.queue.length = 0
    const running = [...this.running]
    this.running.clear()
    for (const { controller, timer } of running) {
      clearTimeout(timer)
      controller.abort()
    }
    this.wake?.()
  }

  /** The document as one value, without references to calculated values. */
  document(): WireRoot {
    const children = this.root.draft.children!.map((draft) => this.settled(draft)) as unknown as WireNode[]
    return { children, ...(this.names ? { state: clone(this.defaults) as JsonObject } : {}) }
  }

  // ---------------------------------------------------------------- reading

  private feed(chunk: string, final: boolean): void {
    this.text = this.text ? this.text + chunk : chunk
    let more = true
    while (more && !this.stopped && this.i < this.text.length) {
      switch (this.mode) {
        case Mode.Block: more = this.readBlock(final); break
        case Mode.Text: more = this.readText(final); break
        case Mode.Tag: more = this.readTag(); break
        case Mode.Line: more = this.readLine(); break
        case Mode.Fence: more = this.readFence(final); break
        case Mode.Raw: more = this.readRaw(final); break
        case Mode.Expression: more = this.readExpression(); break
        case Mode.Skip: more = this.readSkip(); break
      }
    }
    // The chunk can end right where a token began.
    if ((this.mode === Mode.Tag || this.mode === Mode.Line || this.mode === Mode.Expression) && this.mark < this.here) this.keep()
    if (this.i) this.before = this.text.charCodeAt(this.i - 1)
    this.base += this.i
    this.text = this.stopped ? "" : this.text.slice(this.i)
    this.i = 0
  }

  private tell(code: CompileCode, at: number, message: string): void {
    if (this.found.length >= MAX_DIAGNOSTICS) return
    let low = 0, high = this.lines.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.lines[middle] < at) low = middle + 1
      else high = middle
    }
    const diagnostic = Object.freeze({ code, at, line: low + 1, message })
    this.found.push(diagnostic)
    try { this.options.onDiagnostic?.(diagnostic) } catch { /* isolate host callbacks */ }
  }
  /** A limit is told once, because the text can pass it many thousand times. */
  private tellLimit(code: CompileCode, at: number, message: string): void {
    if (this.limitsTold.has(code)) return
    this.limitsTold.add(code)
    this.tell(code, at, message)
  }
  private get here(): number { return this.base + this.i }

  /** Begins a token at the cursor. The characters up to its end are kept, and none of them is read twice. */
  private token(mode: Mode, inText = false): void {
    this.mode = mode
    this.carry = ""
    this.from = this.mark = this.here
    this.prior = this.i > 0 ? this.text.charCodeAt(this.i - 1) : this.before
    this.inText = inText
    this.quote = this.depth = 0
    this.dollar = false
    this.outer = []
    this.sure = this.equals = false
  }
  /** The text of the token up to `to`. */
  private taken(to: number): string { return this.carry + this.text.slice(Math.max(this.mark - this.base, 0), to) }
  /** The chunk ended inside the token. */
  private keep(): boolean {
    this.carry = this.taken(this.text.length)
    this.i = this.text.length
    this.mark = this.here
    return false
  }
  private get pending(): number { return this.here - this.from }
  /** Goes back to the start of the token. Only a token that turned out to be prose does, so a character is read at most twice. */
  private rewind(): void {
    if (this.from < this.base) {
      this.text = this.taken(this.text.length)
      this.base = this.from
      this.before = this.prior
    }
    this.i = this.from - this.base
    this.carry = ""
  }

  /** At the start of a line, or right after an element: decides what begins here. False when a few more characters are needed. */
  private readBlock(final: boolean): boolean {
    const { text } = this, end = text.length
    for (; this.i < end; this.i++) {
      const c = text.charCodeAt(this.i)
      if (c === 32) this.indent++
      else if (c === 9) this.indent += 4 - this.indent % 4
      else if (c !== CR) break
    }
    if (this.i >= end) return true
    const c = text.charCodeAt(this.i), at = this.i
    if (c === LF) {
      this.i++
      this.indent = 0
      this.blankLine()
      return true
    }
    /** True when `n` characters are here, or when the line or the text ends before. */
    const has = (n: number): boolean => final || end - at >= n || text.indexOf("\n", at) >= 0
    const { literal, plain } = this
    if (!literal) {
      if (c === LESS) {
        if (!has(4)) return false
        if (text.startsWith("<!--", at)) return this.raw("-->", 4)
        if (isLetter(text.charCodeAt(at + 1)) || (text.charCodeAt(at + 1) === SLASH && isLetter(text.charCodeAt(at + 2)))) {
          this.token(Mode.Tag)
          return true
        }
      } else if (c === OPEN) {
        if (!has(3)) return false
        if (text.startsWith("{/*", at)) return this.raw("*/}", 3)
      } else if (c === 35) {
        let level = 1
        while (level < 7 && text.charCodeAt(at + level) === 35) level++
        if (!has(level + 1)) return false
        const next = text.charCodeAt(at + level)
        if (level < 7 && isSpace(next)) {
          this.closeText()
          this.leaveLeaf()
          this.i = at + level
          this.openBlock("heading", { type: "heading", level })
          return true
        }
      } else if (c === TICK || c === 126) {
        if (!has(3)) return false
        let size = 1
        while (text.charCodeAt(at + size) === c) size++
        if (!final && at + size >= end && size < 16) return false
        if (size >= 3) {
          this.closeText()
          this.leaveLeaf()
          this.openBlock("fence", { type: "markdown" })
          const { sink } = this
          if (sink) {
            sink.fence = c
            sink.fenceSize = size
          }
          this.mode = Mode.Fence
          return true
        }
      } else if (c === PIPE && !plain) {
        if (!this.table) {
          this.closeText()
          this.leaveLeaf()
        }
        this.purpose = this.table ? "row" : "header"
        this.token(Mode.Line)
        return true
      } else if (c === COLON) {
        if (!has(3)) return false
        if (text.startsWith(":::", at) && !plain) {
          this.closeText()
          this.purpose = "directive"
          this.token(Mode.Line)
          return true
        }
      }
    }
    this.plain = false
    this.closeTable()
    let list = false
    if (c === MINUS || c === STAR || c === 43) {
      if (!has(2)) return false
      list = isSpace(text.charCodeAt(at + 1))
    } else if (isDigit(c)) {
      let size = 1
      while (size < 10 && isDigit(text.charCodeAt(at + size))) size++
      if (!has(size + 2)) return false
      const mark = text.charCodeAt(at + size)
      list = (mark === 46 || mark === 41) && isSpace(text.charCodeAt(at + size + 1))
    }
    this.continueProse(list)
    return true
  }

  private blankLine(): void {
    this.closeTable()
    this.plain = false
    const { sink } = this
    if (!sink) return
    if (sink.block === "list") sink.gap = true
    else if (sink.block) this.closeText()
  }

  /** A line of prose: the next one of the open block, or the first one of a new block. */
  private continueProse(list: boolean): void {
    let { sink } = this
    if (sink?.gap && !list && this.indent <= sink.indent) this.closeText()
    sink = this.sink
    if (sink) {
      // The end of the last line waits in `space`: two spaces there are a line break of Markdown.
      const hard = !sink.gap && this.space.length > 1 && !this.space.includes("\t") ? "  " : ""
      this.space = `${hard}${sink.gap ? "\n\n" : "\n"}${sink.block === "list" ? " ".repeat(Math.min(Math.max(this.indent - sink.indent, 0), 64)) : ""}`
      sink.gap = false
      if (list) sink.block = "list"
    } else {
      this.leaveLeaf()
      this.openBlock(list ? "list" : "paragraph", { type: "markdown" })
    }
    this.mode = Mode.Text
  }

  /** Prose and the inside of an element. */
  private readText(final: boolean): boolean {
    const { text, sink } = this, end = text.length
    if (!sink) {
      // A limit left the block out.
      this.mode = Mode.Block
      return true
    }
    let from = this.i, at = from
    if (this.literal) {
      this.literal = false
      at++
    }
    for (; at < end; at++) {
      const c = text.charCodeAt(at)
      if (c > 96 && c !== OPEN) { if (sink.start) this.startLine(sink); continue }
      if (c === LF) {
        this.put(text.slice(from, at))
        this.i = at + 1
        sink.code = false
        this.indent = 0
        if (sink.block === "heading") {
          this.closeText()
          this.mode = Mode.Block
        } else if (sink.block) this.mode = Mode.Block
        else if (sink.markdown) {
          // Only the present line is read here. Reading the lines before it again would cost the square of the number of empty lines.
          this.above += `${this.space.replace(/[ \t]+$/, "")}\n`
          this.space = ""
          sink.start = true
        } else this.space = " "
        return true
      }
      if (c === 32 || c === 9 || c === CR) {
        if (sink.start) {
          this.indent++
          from = at + 1
          continue
        }
        // One space between two words stays in the text. More than one, and one at the end, wait in `space`.
        if (c === 32 && at === from && (sink.empty || this.space || this.above)) {
          if (!sink.empty) this.space += " "
          from = at + 1
          continue
        }
        const next = at + 1 < end ? text.charCodeAt(at + 1) : 32
        if (c === 32 && next !== 32 && next !== 9 && next !== CR && next !== LF && next !== LESS && next !== OPEN && next !== DOLLAR && next !== AMPERSAND && next !== BACKSLASH && !(sink.block === "heading" && (next === STAR || next === TICK))) continue
        this.put(text.slice(from, at))
        this.space += c === CR ? "" : text[at]
        from = at + 1
        continue
      }
      if (sink.start) {
        if (c === TICK) {
          if (end - at < 3 && !final) { this.i = at; return false }
          if (text.startsWith("```", at)) {
            sink.fenced = !sink.fenced
            this.startLine(sink)
            at += 2
            continue
          }
        }
        this.startLine(sink)
      }
      if (sink.fenced) continue
      if (c === TICK) {
        if (sink.markdown || sink.block) sink.code = !sink.code
        if (sink.block === "heading") {
          this.put(text.slice(from, at))
          from = at + 1
        }
        continue
      }
      if (sink.code) continue
      if (c === AMPERSAND && !sink.markdown) {
        // The renderer of `markdown` reads these. A plain text goes out as it is shown.
        const part = text.slice(at + 1, at + 7), semi = part.indexOf(";")
        if (semi < 0 && part.length < 6 && !final && !part.includes("\n")) {
          this.put(text.slice(from, at))
          this.i = at
          return false
        }
        const name = part.slice(0, Math.max(semi, 0))
        if (Object.hasOwn(ENTITIES, name)) {
          this.put(text.slice(from, at) + ENTITIES[name])
          at += semi + 1
          from = at + 1
        }
        continue
      }
      if (c === STAR && sink.block === "heading") {
        // A heading is a plain text that is bold already, so "## **Title**" loses its marks.
        if (at + 1 >= end && !final) {
          this.put(text.slice(from, at))
          this.i = at
          return false
        }
        if (text.charCodeAt(at + 1) !== STAR) continue
        this.put(text.slice(from, at))
        from = ++at + 1
        continue
      }
      if (c !== LESS && c !== DOLLAR && c !== BACKSLASH && c !== OPEN) continue
      // Each of these can begin something. A few characters decide, so wait for them.
      if (end - at < (c === LESS ? 4 : c === OPEN ? 3 : 2) && !final && text.indexOf("\n", at) < 0 && !(c === LESS && this.isShortTag(at))) {
        this.put(text.slice(from, at))
        this.i = at
        return false
      }
      const next = text.charCodeAt(at + 1)
      if (c === BACKSLASH) {
        if (next !== LESS && next !== DOLLAR && next !== OPEN) {
          // Two backslashes stand for one, so the second one hides nothing.
          if (next === TICK || next === BACKSLASH) at++
          continue
        }
        this.put(text.slice(from, at))
        from = ++at
        continue
      }
      if (c === LESS) {
        if (text.startsWith("<!--", at)) {
          this.put(text.slice(from, at))
          this.i = at
          return this.raw("-->", 4)
        }
        if (!isLetter(next) && !(next === SLASH && isLetter(text.charCodeAt(at + 2)))) continue
        this.put(text.slice(from, at))
        this.i = at
        this.token(Mode.Tag, true)
        return true
      }
      if (c === OPEN && text.startsWith("{/*", at)) {
        this.put(text.slice(from, at))
        this.i = at
        return this.raw("*/}", 3)
      }
      // `${…}` everywhere, and `{…}` between the tags of a plain element.
      if (c === DOLLAR ? next !== OPEN : sink.markdown) continue
      this.put(text.slice(from, at))
      this.i = at
      this.token(Mode.Expression)
      this.jsx = c === OPEN
      this.i += c === DOLLAR ? 2 : 1
      return true
    }
    this.put(text.slice(from, at))
    this.i = at
    return true
  }
  /** `</b>` and `<b>` are complete with fewer characters than the longest thing that can begin with `<`. */
  private isShortTag(at: number): boolean {
    const next = this.text.charCodeAt(at + 1)
    return isLetter(next) || (next === SLASH && isLetter(this.text.charCodeAt(at + 2)))
  }
  /** The first character of a line inside a Markdown element. */
  private startLine(sink: Sink): void {
    if (sink.indent < 0) sink.indent = this.indent
    this.space += " ".repeat(Math.min(Math.max(this.indent - sink.indent, 0), 64))
    sink.start = false
  }

  /** One character inside quotes. A negative quote: this character is escaped. `${` between backticks begins an expression with quotes of its own. */
  private quoted(c: number, escapes: boolean): void {
    const { dollar } = this
    this.dollar = false
    if (this.quote < 0) this.quote = -this.quote
    else if (c === BACKSLASH && escapes) this.quote = -this.quote
    else if (c === this.quote) this.quote = 0
    else if (this.quote === TICK) {
      if (c === OPEN && dollar) {
        this.outer.push(this.depth)
        this.depth = 1
        this.quote = 0
      } else this.dollar = c === DOLLAR
    }
  }
  /** A "}". The text between backticks goes on after its expression. */
  private closeBrace(): void {
    if (--this.depth || !this.outer.length) return
    this.depth = this.outer.pop()!
    this.quote = TICK
  }

  /** Reads to the end of a tag. Quotes and braces hide a ">". */
  private readTag(): boolean {
    const { text } = this, end = text.length
    for (; this.i < end; this.i++) {
      const c = text.charCodeAt(this.i)
      // JSX has no escapes in an attribute without braces.
      if (this.quote) this.quoted(c, this.depth > 0)
      else if (c === QUOTE || c === APOSTROPHE || (c === TICK && this.depth)) {
        if (!this.sure && !this.equals) return this.notTag()
        this.quote = c
        this.sure = true
      } else if (c === OPEN) {
        this.depth++
        this.sure = true
      } else if (this.depth) {
        if (c === CLOSE) this.closeBrace()
      } else if (c === MORE) {
        this.i++
        this.handle(this.taken(this.i), this.from)
        return true
      } else if (!this.sure) {
        if (this.pending > 0 && !isWord(c) && !isSpace(c) && c !== LF && c !== CR && c !== MINUS && c !== SLASH && c !== COLON && c !== EQUALS && !(this.equals && c !== LESS)) return this.notTag()
        if (c === EQUALS) this.equals = true
        else if (c === LF && this.equals) this.equals = false
      } else if (c === LESS) {
        // The ">" of this tag is missing, and the next one begins.
        this.handle(`${this.taken(this.i)}>`, this.from, true)
        return true
      }
      if (this.pending > this.limits.maxPending) {
        this.tell("max_pending", this.from, `A tag is longer than ${this.limits.maxPending} characters. It is left out.`)
        this.carry = ""
        this.mode = Mode.Skip
        return true
      }
    }
    return this.keep()
  }
  /** `a < b` and `<https://…>` are prose. */
  private notTag(): boolean {
    this.rewind()
    this.literal = true
    this.mode = this.inText ? Mode.Text : Mode.Block
    return true
  }

  private readSkip(): boolean {
    const at = this.text.indexOf(">", this.i)
    this.i = at < 0 ? this.text.length : at + 1
    if (at >= 0) this.resume()
    return true
  }
  /** After an element or a comment: the open text goes on, or a new block can begin. */
  private resume(): void {
    if (this.sink) this.mode = this.sink.block === "fence" ? Mode.Fence : Mode.Text
    else {
      this.mode = Mode.Block
      this.indent = 0
    }
  }

  /** Leaves out everything up to `until`, or gives it to a sandbox. */
  private raw(until: string, skip: number): boolean {
    this.i += skip
    this.until = until
    this.mode = Mode.Raw
    return true
  }
  private readRaw(final: boolean): boolean {
    const { text, until } = this, frame = this.stack[this.stack.length - 1], html = until === "</sandbox>"
    let at = text.indexOf(until[0], this.i)
    for (; at >= 0; at = text.indexOf(until[0], at + 1)) {
      const part = text.slice(at, at + until.length)
      if (part.toLowerCase() === until) {
        if (html) this.addHtml(frame, text.slice(this.i, at))
        this.i = at + until.length
        if (html) this.pop()
        this.resume()
        return true
      }
      if (!final && part.length < until.length && until.startsWith(part.toLowerCase())) break
    }
    const to = at < 0 || final ? text.length : at
    if (html) this.addHtml(frame, text.slice(this.i, to))
    this.i = to
    return at < 0 || final
  }
  private addHtml(frame: Frame, part: string): void {
    const now = frame.draft.html as string, text = now ? part : part.trimStart()
    if (!text) return
    if (now.length + text.length > MAX_HTML) return this.tellLimit("max_pending", this.here, `The content of a sandbox is longer than ${MAX_HTML} characters. The rest is left out.`)
    this.append(frame, "html", text)
  }

  /** `${…}` or `{…}`. One line, and no longer than an expression can be. Otherwise it is prose. */
  private readExpression(): boolean {
    const { text } = this, end = text.length
    for (; this.i < end; this.i++) {
      const c = text.charCodeAt(this.i)
      if (c === LF || this.pending > EXPR_LIMITS.maxLength + 2) {
        const raw = this.taken(this.i)
        this.mode = Mode.Text
        this.put(raw)
        return true
      }
      if (this.quote) this.quoted(c, true)
      else if (c === QUOTE || c === APOSTROPHE || c === TICK) this.quote = c
      else if (c === OPEN) this.depth++
      else if (c === CLOSE && this.depth) this.closeBrace()
      else if (c === CLOSE) {
        this.i++
        const raw = this.taken(this.i), at = this.from, skip = this.jsx ? 1 : 2
        this.mode = Mode.Text
        const read = parseExpr(raw.slice(skip, -1))
        if (!read.ok) {
          this.tell(read.code, at + skip + read.at, read.message)
          this.put(raw)
        } else if (this.jsx && !read.expr.reads.every((name) => name in this.scope || this.derived.has(name))) this.put(raw)
        else this.putExpression(read, at)
        return true
      }
    }
    return this.keep()
  }

  // ---------------------------------------------------------------- lines: tables and state

  private readLine(): boolean {
    const at = this.text.indexOf("\n", this.i)
    this.i = at < 0 ? this.text.length : at
    if (this.pending > this.limits.maxPending) {
      this.tell("max_pending", this.from, `A line is longer than ${this.limits.maxPending} characters. It is left out.`)
      return this.raw("\n", 0)
    }
    if (at < 0) return this.keep()
    const line = this.taken(at)
    this.i = at + 1
    this.useLine(line)
    return true
  }
  private useLine(line: string): void {
    const text = line.trim()
    this.indent = 0
    this.mode = Mode.Block
    if (this.purpose === "header") {
      // The header stays a part of the token: without a rule after it both lines are read again as prose.
      this.header = line
      this.purpose = "rule"
      this.mode = Mode.Line
      this.carry = `${line}\n`
      this.mark = this.here
      return
    }
    if (this.purpose === "rule") {
      const rule = line.slice(this.header.length + 1), aligns = readRule(rule)
      if (aligns) return this.openTable(cellsOf(this.header), aligns)
      this.rewind()
      this.plain = true
      return
    }
    if (this.purpose === "row") {
      if (this.table) this.addRow(this.table, cellsOf(text))
      return
    }
    if (this.purpose === "directive") {
      if (text.slice(3).trim() === "state") {
        this.purpose = "state"
        this.token(Mode.Line)
        return
      }
      if (text === ":::") return
      this.rewind()
      this.plain = true
      return
    }
    if (text === ":::") return
    if (text) this.stateLine(text, this.from)
    this.token(Mode.Line)
  }
  private stateLine(line: string, at: number): void {
    const colon = line.search(/[:=]/), name = colon < 0 ? "" : line.slice(0, colon).trim(), value = colon < 0 ? "" : line.slice(colon + 1).trim().replace(/,$/, "")
    if (!name) return this.tell("bad_attribute", at, `A line of state needs "name: value".`)
    const read = value.includes("${") && !/^["'`{[]/.test(value) ? parseTemplate(value) : parseData(value), { node, reads } = read.ok ? { node: nodeOf(read.expr), reads: read.expr.reads } : NOTHING
    // One word without quotes is a text, unless it is the name of a state.
    if (!read.ok || (node[0] === "name" && !(node[1] in this.scope) && !this.derived.has(node[1]))) this.declare(name, { node: ["value", value], reads: NO_NAMES }, at)
    else this.declare(name, { node, reads }, at)
  }

  private openTable(header: readonly string[], aligns: readonly ("start" | "end")[]): void {
    const columns = header.map((label, i) => ({ key: `c${i + 1}`, label: plainText(label), ...(aligns[i] === "end" ? { align: "end" } : {}) }))
    const frame = this.insert({ type: "table", label: plainText(this.heading) || "Table", columns, children: [] }, "table", "container", this.from)
    if (!frame) return
    this.stack.pop() // the table ends with its lines, not by a tag
    this.table = { frame, keys: columns.map(({ key }) => key) }
  }
  private addRow({ frame, keys }: Table, cells: readonly string[]): void {
    const at = this.from, values: Record<string, unknown> = {}
    keys.forEach((key, i) => {
      const text = plainText(cells[i] ?? ""), read = text.includes("${") ? parseTemplate(text) : undefined
      values[key] = read?.ok ? this.bind({ node: nodeOf(read.expr), reads: read.expr.reads }, at) ?? "" : text
    })
    this.insert({ type: "row", cells: values }, "row", "leaf", at, frame)
  }
  private closeTable(): void { this.table = undefined }

  // ---------------------------------------------------------------- fences

  /** Code keeps every character. Only the spaces before the fence itself are taken from each line. */
  private readFence(final: boolean): boolean {
    const { text } = this, sink = this.sink
    if (!sink) {
      this.mode = Mode.Block
      return true
    }
    if (sink.start) {
      while (this.i < text.length && text.charCodeAt(this.i) === 32) { this.indent++; this.i++ }
      if (this.i >= text.length) return true
      if (text.charCodeAt(this.i) === sink.fence) {
        let size = 1
        while (text.charCodeAt(this.i + size) === sink.fence) size++
        if (!final && this.i + size >= text.length && size < 16) return false
        const next = text.charCodeAt(this.i + size)
        if (size >= sink.fenceSize && (this.i + size >= text.length || next === LF || next === CR || isSpace(next))) {
          this.put(`${this.space}${text.slice(this.i, this.i + size)}`, true)
          this.i += size
          this.closeText()
          this.mode = Mode.Block
          this.indent = 0
          return true
        }
      }
      if (text.charCodeAt(this.i) !== LF) this.space += " ".repeat(Math.max(this.indent - sink.indent, 0))
      sink.start = false
    }
    const at = text.indexOf("\n", this.i), to = at < 0 ? text.length : at, part = text.slice(this.i, to).replace("\r", "")
    if (part) {
      this.put(this.space + part, true)
    }
    this.i = to
    if (at >= 0) {
      this.i++
      this.space += "\n"
      this.indent = 0
      sink.start = true
    }
    return true
  }

  // ---------------------------------------------------------------- text that grows

  private openBlock(block: Sink["block"], props: { type: string } & Record<string, unknown>): void {
    const frame = this.insert({ ...props, text: "" }, props.type, "text", this.here)
    this.mode = Mode.Text
    this.takeSpace()
    if (!frame) return
    if (block === "heading") this.heading = ""
    this.stack.pop() // the block ends by itself, not by a tag
    this.sink = this.sinkOf(frame, "text", props.type === "markdown", block)
    this.sink.indent = this.indent
  }
  private sinkOf(frame: Frame, prop: string, markdown: boolean, block: Sink["block"]): Sink {
    return { frame, prop, markdown, block, indent: -1, empty: !frame.draft[prop], code: false, start: false, fenced: false, gap: false, fence: 0, fenceSize: 0, program: undefined }
  }
  private closeText(): void {
    this.sink = undefined
    this.takeSpace()
  }
  /** The white space that waits, in the order of the text. After this nothing waits. */
  private takeSpace(): string {
    const waiting = this.above + this.space
    this.above = this.space = ""
    return waiting
  }

  /** Adds text to the open sink. White space at its start and at its end is left out. */
  private put(text: string, exact = false): void {
    const { sink } = this
    if (!text || !sink) return
    const space = this.takeSpace(), whole = exact || sink.empty || !space ? text : (sink.markdown ? space : " ") + text
    sink.empty = false
    this.append(sink.frame, sink.prop, whole, sink)
    // It becomes the label of what follows, also in a later event.
    if (sink.block === "heading" && this.heading.length < 120) this.heading = (this.heading + whole).slice(0, EXPR_LIMITS.maxText)
  }

  private append(frame: Frame, prop: string, text: string, sink?: Sink): void {
    const { draft } = frame, program = sink?.program
    if (program) {
      const parts = program.parts!, last = parts[parts.length - 1]
      // One part for all the text between two expressions, whatever the chunks were.
      if (typeof last === "string") parts[parts.length - 1] = last + text
      else parts.push(text)
      program.value = `${program.value as string}${text}`
      if (this.live) return void this.changedPrograms.set(program.name, program.value)
    } else draft[prop] = `${draft[prop] as string ?? ""}${text}`
    this.grow(frame, prop, text)
  }
  /** Sends more text for a node. */
  private grow(frame: Frame, prop: string, text: string): void {
    const sent = this.sentOf(frame), last = this.ops[this.ops.length - 1]
    if (sent) sent[prop] = `${sent[prop] as string ?? ""}${text}`
    else if (last?.op === "append" && last.nodeId === frame.draft.id && (last.prop ?? "text") === prop) (last as { text: string }).text += text
    else this.ops.push(prop === "text" ? { op: "append", nodeId: frame.draft.id, text } : { op: "append", nodeId: frame.draft.id, prop, text })
  }
  private sentOf(frame: Frame): Draft | undefined { return frame.batch === this.batch ? frame.sent : undefined }

  /** `${…}` inside a text. From here on the whole text is one calculated value. */
  private putExpression({ expr }: Extract<ParseExprResult, { ok: true }>, at: number): void {
    const { sink } = this, read: Read = { node: nodeOf(expr), reads: expr.reads }
    if (!sink) return
    if (!read.reads.length) {
      const result = evaluateNode(["join", [read.node]], this.scope, EXPR_LIMITS.maxSteps)
      if (result.ok) this.put(result.value as string)
      else this.tell(result.code === "missing" ? "type" : result.code, at, "The expression has no result.")
      return
    }
    if (!this.countExpression(at)) return
    const { draft } = sink.frame
    if (!sink.program) {
      const text = draft[sink.prop] as string ?? "", program = this.program({ node: ["value", null], reads: NO_NAMES }, at, undefined, [text])
      program!.targets.push([draft, sink.prop])
      sink.program = program!
      const ref = { $state: program!.name }
      draft[sink.prop] = ref
      if (this.live) this.assign(sink.frame, sink.prop, ref)
    }
    const space = this.takeSpace()
    if (space && !sink.empty) this.append(sink.frame, sink.prop, sink.markdown ? space : " ", sink)
    sink.empty = false
    const program = sink.program!, value = this.textOf(read, program)
    program.parts!.push(read)
    this.watch(program, read.reads)
    program.value = `${program.value as string}${value}`
    if (this.live) this.changedPrograms.set(program.name, program.value)
    else {
      if (value) this.grow(sink.frame, sink.prop, value)
      this.tell("static_expression", at, "The expression became the value that it has now. Compile in the page to keep it alive.")
    }
  }

  /** Writes one property of a node that exists already. */
  private assign(frame: Pick<Frame, "draft" | "sent" | "batch">, prop: string, value: unknown): void {
    const sent = frame.batch === this.batch ? frame.sent : undefined
    if (sent) {
      if (value === undefined) delete sent[prop]
      else sent[prop] = clone(value)
    } else this.ops.push(value === undefined ? { op: "set", nodeId: frame.draft.id, unset: [prop] } : { op: "set", nodeId: frame.draft.id, props: { [prop]: clone(value) as Json } })
  }

  // ---------------------------------------------------------------- tags

  private handle(raw: string, at: number, unclosed = false): void {
    let size = raw.charCodeAt(1) === SLASH ? 2 : 1
    const closing = size === 2, first = size
    while (isWord(raw.charCodeAt(size)) || raw.charCodeAt(size) === MINUS) size++
    const name = raw.slice(first, size), next = raw.charCodeAt(size), lower = name.toLowerCase(), tag = isKnown(lower) || Object.hasOwn(INLINE, lower) ? lower : name
    const isTag = isSpace(next) || next === LF || next === CR || next === MORE || next === SLASH
    // `Array<string>` is prose. A tag that this package knows is a tag everywhere.
    if (!isTag || (this.inText && isWord(this.prior) && !isKnown(tag) && !Object.hasOwn(INLINE, tag) && !this.stack.some((frame) => frame.tag === tag) && !(closing && this.waiting(tag)))) return void this.notTag()
    if (unclosed) this.tell("unclosed_tag", at, `The tag has no ">" before the next one. It was read as if it had one.`)
    this.carry = ""
    if (Object.hasOwn(INLINE, tag) && !this.stack.some((frame) => frame.tag === tag)) {
      const rest = raw.slice(size, -1).replace(/\/$/, "").trim()
      if (rest) this.tell("unknown_attribute", at + size, `<${tag}> takes no attributes, so "${rest.slice(0, 40)}" is left out. Write \\< for a "<" in prose.`)
      return this.inline(INLINE[tag])
    }
    if (closing) this.close(tag, at)
    else {
      const self = raw.charCodeAt(raw.length - 2) === SLASH
      this.open(tag, raw.slice(size, self ? -2 : -1), at + size, self, at)
    }
  }

  private inline(mark: string): void {
    if (!this.sink || !this.inText) this.continueProse(false)
    const { sink } = this
    if (!sink) return
    if (mark === "\n") {
      this.takeSpace()
      this.space = sink.markdown ? "  \n" : " "
    }
    else if (sink.markdown && mark) this.put(mark)
    this.mode = Mode.Text
  }

  private open(tag: string, source: string, sourceAt: number, self: boolean, at: number): void {
    const top = this.stack[this.stack.length - 1]
    if (tag === "script" || tag === "style") {
      this.tell("dropped_element", at, `<${tag}> and its content are left out. Nothing in the text can run or style the page.`)
      if (self) this.resume()
      else this.raw(`</${tag}>`, 0)
      return
    }
    if (tag === "state") {
      for (const attribute of this.attributes(source, sourceAt)) this.declareAttribute(attribute)
      if (!self) skip(top, tag)
      this.resume()
      return
    }
    if (top.shapes && SHAPES.has(tag)) {
      this.addShape(top, tag, source, sourceAt)
      if (!self) skip(top, tag)
      this.resume()
      return
    }
    if (tag.length > MAX_TYPE || (top.kind === "text" && !isKnown(tag))) {
      // No event can carry such a long name, and an element inside a text has no place of its own. The words inside stay.
      this.tell("dropped_element", at, tag.length > MAX_TYPE ? `The name <${tag.slice(0, 40)}…> is longer than ${MAX_TYPE} characters. The text inside stays.` : `<${tag}> cannot stand inside <${top.tag}>. Its text stays.`)
      if (!self) skip(top, tag)
      this.resume()
      return
    }
    if (top.kind === "text") {
      this.tell("unclosed_tag", top.at, `<${top.tag}> has no closing tag before <${tag}>. It ends there.`)
      this.pop()
    }
    this.closeText()
    this.closeTable()
    this.leaveLeaf()
    this.element(tag, this.attributes(source, sourceAt), self, at)
  }
  /** A leaf without a closing tag ends where the next thing begins, like an image of HTML. */
  private leaveLeaf(): void {
    if (this.stack[this.stack.length - 1].kind === "leaf") this.pop()
  }

  /** Where the closing tag of an element without a node is expected. */
  private waiting(tag: string): Map<string, number> | undefined {
    return [this.stack[this.stack.length - 1].skipped, this.ghosts].find((map) => map?.get(tag))
  }
  private close(tag: string, at: number): void {
    const { stack } = this
    let depth = stack.length - 1
    while (depth > 0 && stack[depth].tag !== tag) depth--
    // The inner one ends first: an element that has no node is always inside the ones that have one.
    const waiting = this.waiting(tag)
    if (waiting) {
      waiting.set(tag, waiting.get(tag)! - 1)
      if (waiting === this.ghosts && this.sink?.block) this.closeText()
      return this.resume()
    }
    if (depth <= 0) {
      this.tell("unexpected_close", at, `</${tag.slice(0, 40)}> closes nothing.`)
      this.resume()
      return
    }
    this.closeText()
    this.closeTable()
    while (stack.length - 1 > depth) {
      const { tag: open, at: from, kind } = stack[stack.length - 1]
      if (kind !== "leaf") this.tell("unclosed_tag", from, `<${open}> has no closing tag before </${tag}>. It ends there.`)
      this.pop()
    }
    this.pop()
    this.resume()
  }
  private pop(): void {
    const frame = this.stack.pop()!
    this.closeText()
    this.closeTable()
    this.showShapes(frame)
    if (frame.draft.type === "asset") this.resolveAsset(frame)
  }

  /** The attributes of a tag. Text between them that is no attribute is reported and skipped. */
  private attributes(source: string, at: number): Attribute[] {
    const found: Attribute[] = [], end = source.length
    /** A brace had no end. The search for it read the whole tag, so it happens once and not for each brace. */
    let i = 0, unclosed = false
    while (i < end) {
      const c = source.charCodeAt(i)
      if (!isWord(c) || isDigit(c)) {
        if (!isSpace(c) && c !== LF && c !== CR && c !== SLASH) {
          const from = i
          if (c === OPEN && !unclosed) {
            const close = closingBrace(source, i + 1)
            unclosed = close < 0
            i = Math.max(close, i)
          }
          while (i < end && !isSpace(source.charCodeAt(i)) && source.charCodeAt(i) !== LF) i++
          this.tell("bad_attribute", at + from, `"${source.slice(from, Math.min(i, from + 40))}" is no attribute. Write name="text" or name={value}.`)
        } else i++
        continue
      }
      const from = i
      while (i < end && (isWord(source.charCodeAt(i)) || source.charCodeAt(i) === MINUS || source.charCodeAt(i) === COLON)) i++
      const name = source.slice(from, i)
      let next = i
      while (next < end && (isSpace(source.charCodeAt(next)) || source.charCodeAt(next) === LF)) next++
      if (source.charCodeAt(next) !== EQUALS) {
        found.push({ name, at: at + from, value: true, kind: "flag" })
        continue
      }
      i = next + 1
      while (i < end && (isSpace(source.charCodeAt(i)) || source.charCodeAt(i) === LF)) i++
      const quote = source.charCodeAt(i)
      if (quote === QUOTE || quote === APOSTROPHE) {
        const close = source.indexOf(source[i], i + 1), to = close < 0 ? end : close
        found.push({ name, at: at + from, value: decode(source.slice(i + 1, to)), kind: "text" })
        i = to + 1
      } else if (quote === OPEN) {
        const close = closingBrace(source, i + 1), to = close < 0 ? end : close
        found.push({ name, at: at + i + 1, value: source.slice(i + 1, to), kind: "data" })
        i = to + 1
      } else {
        const start = i
        while (i < end && !isSpace(source.charCodeAt(i)) && source.charCodeAt(i) !== LF) i++
        found.push({ name, at: at + from, value: source.slice(start, i), kind: "text" })
      }
    }
    return found
  }

  /** The value of an attribute as a tree. undefined when it cannot be read. */
  private read({ kind, value, at }: Attribute): Read | undefined {
    if (value === true) return { node: ["value", true], reads: NO_NAMES }
    if (kind === "text" && !value.includes("${")) return { node: ["value", value], reads: NO_NAMES }
    const read = kind === "text" ? parseTemplate(value) : parseData(value)
    if (read.ok) return { node: nodeOf(read.expr), reads: read.expr.reads }
    this.tell(read.code, at + read.at, read.message)
    return undefined
  }
  /** The value of a tree that reads nothing. */
  private fixed({ node, reads }: Read, at: number): Json | undefined {
    if (node[0] === "value") return node[1]
    const result = evaluateNode(node, reads.length ? this.scope : {}, MAX_DATA_STEPS)
    if (result.ok) return result.value
    this.tell(result.code === "missing" ? "bad_attribute" : result.code, at, "The value cannot be calculated here.")
    return undefined
  }

  /** What a property gets: a value, a reference, or an object with references directly inside it. */
  private bind(read: Read, at: number): unknown {
    const { node, reads } = read
    if (!reads.length) return this.fixed(read, at)
    if (node[0] === "name") {
      const derived = this.derived.get(node[1])
      if (derived) return this.reference(derived)
      if (Object.hasOwn(this.defaults, node[1])) return { $state: node[1] }
    }
    if (node[0] === "map") {
      const out: Record<string, unknown> = {}
      for (const [key, inner] of node[1]) {
        const names = new Set<string>()
        namesOf(inner, names)
        const value = inner[0] === "map" && names.size ? this.reference(this.program({ node: inner, reads: [...names] }, at)) : this.bind({ node: inner, reads: [...names] }, at)
        if (value !== undefined) out[key] = value
      }
      return out
    }
    return this.reference(this.program(read, at))
  }
  private reference(program: Program | undefined): { $state: string } | undefined { return program && { $state: program.name } }

  private element(tag: string, attributes: readonly Attribute[], self: boolean, at: number): void {
    const parent = this.stack[this.stack.length - 1], cells = attributes.some(({ name }) => name === "cells")
    const isRow = tag === "row" && (parent.draft.type === "table" || cells), layout = !isRow && Object.hasOwn(LAYOUT, tag) ? LAYOUT[tag] : undefined
    const type = layout ? "group" : tag, props: Record<string, unknown> = { type, ...(layout ? { layout } : {}) }
    let id: string | undefined, name: unknown, args: unknown, rows: Attribute | undefined
    for (const attribute of attributes) {
      const key = attribute.name, where = attribute.at
      if (isForbidden(key)) this.tell("forbidden_name", where, `"${key}" cannot be an attribute.`)
      else if (key === "id") {
        const value = attribute.kind === "text" ? attribute.value : attribute.kind === "data" ? this.fixed(this.read(attribute) ?? NOTHING, where) : undefined
        if (!isNodeId(value)) this.tell("bad_attribute", where, "The id is not valid. Use 1 to 128 letters, digits, '-', '_' or ':'.")
        else if (this.ids.has(value)) this.tell("duplicate_id", where, `The id "${value}" exists already. This element got another one.`)
        else id = value
      } else if (key === "bind") {
        const read = attribute.kind === "data" ? this.read(attribute) : undefined
        const value = attribute.kind === "text" ? attribute.value : read?.node[0] === "name" ? read.node[1] : read && !read.reads.length ? this.fixed(read, where) : undefined
        if (!isStateName(value)) this.tell("bad_attribute", where, `"bind" needs the name of a state, such as bind="people".`)
        else if (this.derived.has(value)) this.tell("read_only_state", where, `"${value}" is calculated, so a control cannot change it. Bind a name that it reads.`)
        else props.stateKey = value
      } else if (key === "onPress" || key === "onClick") {
        const verbs = type === "button" ? this.verbs(attribute) : void this.tell("unknown_attribute", where, `Only a button has "${key}".`)
        if (verbs) props.localAction = verbs
      } else if (/^on[A-Za-z]/.test(key) || (REFUSED.has(key) && !(key === "type" && type === "field"))) {
        this.tell("unknown_attribute", where, `"${key}" has no meaning here, so it is left out.`)
      } else if (key === "visible") {
        const read = this.read(attribute)
        if (!read) continue
        const hidden = attribute.value === "false" ? true : attribute.kind === "text" && attribute.value === "true" ? false : this.bind({ node: ["not", read.node], reads: read.reads }, where)
        if (hidden !== false && hidden !== undefined) props.hidden = hidden
      } else if (key === "action") {
        const read = this.read(attribute)
        name = read && this.bind(read, where)
      } else if (key === "args") {
        const read = this.read(attribute)
        args = read && (read.node[0] === "map" ? this.bind(read, where) : void this.tell("bad_attribute", where, `"args" needs an object, such as args={{ people: people }}.`))
      } else if (key === "rows" && type === "table") rows = attribute
      else {
        const read = this.read(attribute)
        if (!read) continue
        const target = key === "type" ? "kind" : type === "asset" && key === "src" ? "uri" : type === "asset" && key === "alt" ? "label" : key
        const value = this.coerce(target, type, this.bind(read, where), attribute.kind === "text")
        if (value !== undefined) props[target] = value
      }
    }
    if (name !== undefined) {
      if (isRecord(name) && !programRef(name) && typeof name.name === "string") props.action = args === undefined ? name : { ...name, args }
      else if (typeof name === "string" && name) props.action = { name, ...(isRecord(args) ? { args } : {}) }
      else this.tell("bad_attribute", at, `"action" needs a name, such as action="reserve".`)
    }
    if (type === "table") this.fillTable(props, rows)
    if (type === "chart" && props.series === undefined && Array.isArray(props.values)) {
      props.series = [{ name: typeof props.label === "string" ? props.label : "Value", values: props.values }]
      delete props.values
    }
    if (type === "metric" && props.value === undefined) props.value = null
    if (type === "tab" && props.label === undefined) props.label = props.title ?? props.value ?? "Tab"
    const isText = TEXTS.has(type), leaf = LEAVES.has(type) || isRow, known = isText || leaf || layout !== undefined || CONTAINERS.has(type)
    if (isText) props.text ??= ""
    /** A label between the tags is a label, too. */
    const inner = leaf && !isRow && !self && props.label === undefined && type !== "sandbox" && type !== "diagram"
    if (NEEDS_LABEL.has(type) && props.label === undefined) {
      props.label = inner ? "" : typeof props.stateKey === "string" ? titled(props.stateKey) : type === "field" && typeof props.placeholder === "string" ? props.placeholder : this.heading || titled(type)
    }
    if (type === "sandbox") props.html ??= ""
    if (!isText && !leaf && (known || !self)) props.children = []
    const children = rows ? this.tableRows(rows, props) : NO_CHILDREN
    if (type === "asset" && this.resolves && !(props.uri !== undefined && props.mediaType !== undefined)) props.busy = true
    const frame = this.insert(props as { type: string } & Record<string, unknown>, tag, isText ? "text" : leaf ? "leaf" : "container", at, undefined, id)
    if (!frame) {
      if (!self) this.ghosts.set(tag, (this.ghosts.get(tag) ?? 0) + 1)
      return this.resume()
    }
    for (const row of children) this.insert(row, "row", "leaf", at, frame)
    if (type === "diagram" && props.kind === "shapes") frame.shapes = { list: [], nodes: [], program: undefined, changed: false, sentRef: false }
    if (self) {
      this.pop()
      this.resume()
    } else if (type === "sandbox") this.raw("</sandbox>", 0)
    else if (isText || inner) {
      this.sink = this.sinkOf(frame, isText ? "text" : "label", type === "markdown", "")
      this.takeSpace()
      this.mode = Mode.Text
    } else this.resume()
  }

  /** `min="1"` means a number, and `disabled="false"` means false. */
  private coerce(key: string, type: string, value: unknown, quoted: boolean): unknown {
    if (quoted && typeof value === "string") {
      if ((NUMBERS.has(key) || (key === "value" && (type === "slider" || type === "stepper" || type === "progress"))) && value.trim() && Number.isFinite(Number(value))) return Number(value) + 0
      if (FLAGS.has(key) && (value === "true" || value === "false" || value === "")) return value !== "false"
    } else if (!quoted && STRINGS.has(key) && (typeof value === "number" || typeof value === "boolean") && !(key === "selected" && value === true)) return String(value)
    if ((key === "options" || (key === "columns" && type === "table")) && Array.isArray(value)) {
      return value.map((item) => typeof item !== "string" && typeof item !== "number" ? item : key === "options" ? { value: String(item), label: String(item) } : { key: String(item), label: String(item) })
    }
    return value
  }

  private fillTable(props: Record<string, unknown>, rows: Attribute | undefined): void {
    if (props.columns !== undefined || !rows) {
      props.columns ??= []
      return
    }
    // Without columns the first row names them.
    const read = this.read(rows), first = read?.node[0] === "list" ? read.node[1][0] : undefined
    props.columns = first?.[0] === "map" ? first[1].map(([key]) => ({ key, label: titled(key) })) : first?.[0] === "list" ? first[1].map((_, i) => ({ key: `c${i + 1}`, label: String(i + 1) })) : []
  }
  /** `rows={[…]}` becomes one node for each row, so a cell can follow the state. */
  private tableRows(attribute: Attribute, props: Record<string, unknown>): ({ type: string } & Record<string, unknown>)[] {
    const read = this.read(attribute), keys = Array.isArray(props.columns) ? props.columns.map((column) => isRecord(column) && typeof column.key === "string" ? column.key : "") : []
    if (!read) return []
    let list: readonly Node[]
    if (read.node[0] === "list") list = read.node[1]
    else {
      // The rows of a state are fixed here: nodes cannot come from a value.
      const value = this.fixed(read, attribute.at)
      this.tell("static_expression", attribute.at, `"rows" became the list that it is now. Write the rows in the tag to keep their cells alive.`)
      list = Array.isArray(value) ? value.map(literal) : []
    }
    return list.map((row) => {
      const names = new Set<string>()
      namesOf(row, names)
      const cells = row[0] === "list" ? ["map", row[1].map((cell, i) => [keys[i] || `c${i + 1}`, cell])] as unknown as Node : row
      const value = this.bind({ node: cells, reads: [...names] }, attribute.at)
      return { type: "row", cells: isRecord(value) ? (isRecord(value.cells) ? value.cells : value) : {} }
    })
  }

  private verbs(attribute: Attribute): LocalVerb[] | undefined {
    const { at, value } = attribute, read = parseCalls(value === true ? "" : value)
    if (!read.ok) return void this.tell(read.code, at + read.at, read.message)
    const verbs: LocalVerb[] = []
    for (const { name, args } of read.calls) {
      const [target, second, third] = args, key = target?.[0] === "name" ? target[1] : target?.[0] === "value" ? target[1] : undefined
      const fixed = (node: Node | undefined): Json | undefined => {
        const names = new Set<string>()
        if (node) namesOf(node, names)
        if (names.size) this.tell("static_expression", at, "A verb takes fixed values. This one got the value that the expression has now.")
        return node && this.fixed({ node, reads: [...names] }, at)
      }
      if (!isStateName(key)) return void this.tell("bad_attribute", at, `${name} needs the name of a state first, such as ${name}("people").`)
      if (this.derived.has(key)) return void this.tell("read_only_state", at, `"${key}" is calculated, so a button cannot change it. Change a name that it reads.`)
      const amount = fixed(second)
      if (name === "$set" && (typeof amount !== "object" || amount === null) && amount !== undefined) verbs.push({ $set: key, value: amount as Scalar })
      else if ((name === "$inc" || name === "$dec") && (amount === undefined || typeof amount === "number")) {
        const range = fixed(third), { min, max } = isRecord(range) ? range : {}, by = (amount ?? 1) * (name === "$dec" ? -1 : 1)
        verbs.push({ $inc: key, ...(by === 1 ? {} : { by }), ...(typeof min === "number" ? { min } : {}), ...(typeof max === "number" ? { max } : {}) })
      } else if (name === "$toggle") verbs.push({ $toggle: key })
      else if (name === "$select" && (typeof amount === "string" || typeof amount === "number")) verbs.push({ $select: key, value: String(amount) })
      else return void this.tell(["$set", "$inc", "$dec", "$select"].includes(name) ? "bad_attribute" : "unknown_function", at, `${name.slice(0, 40)} cannot be used like this. Use $set("x", 0), $inc("x", 1), $dec("x", 1), $toggle("open") or $select("view", "a").`)
    }
    if (verbs.length > 8) return void this.tell("bad_attribute", at, "A button has at most 8 local changes.")
    return verbs.length ? verbs : undefined
  }

  private addShape(frame: Frame, shape: string, source: string, at: number): void {
    const fields: [string, Node][] = [["shape", ["value", shape]]], reads = new Set<string>()
    for (const attribute of this.attributes(source, at)) {
      const read = isForbidden(attribute.name) ? undefined : this.read(attribute)
      if (!read) continue
      const value = read.node[0] === "value" ? this.coerce(attribute.name, "shape", read.node[1], attribute.kind === "text") as Scalar : undefined
      fields.push([attribute.name, value === undefined ? read.node : ["value", value]])
      for (const name of read.reads) reads.add(name)
    }
    const shapes = frame.shapes!, node: Node = ["map", fields], names = [...reads]
    if (shapes.nodes.length >= 200) return this.tellLimit("max_nodes", at, "A diagram has at most 200 shapes. The rest is left out.")
    const value = names.length ? undefined : this.fixed({ node, reads: names }, at)
    // A shape without a value is left out alone. The others stay.
    if (!names.length && value === undefined) return
    shapes.nodes.push(node)
    shapes.changed = true
    if (!shapes.program && value !== undefined) {
      shapes.list.push(value)
      frame.draft.shapes = shapes.list
      return
    }
    const list: Node = ["list", [...shapes.nodes]]
    if (shapes.program) {
      shapes.program.node = list
      this.watch(shapes.program, names)
      this.calculate(shapes.program, { left: MAX_ROUND })
      return
    }
    shapes.program = this.program({ node: list, reads: names }, at, undefined, undefined, true)
    if (!shapes.program) return
    frame.draft.shapes = { $state: shapes.program.name }
    this.target(frame.draft, "shapes", frame.draft.shapes)
  }
  /** An open diagram shows the shapes that it has. */
  private showShapes(frame: Frame): void {
    const { shapes } = frame
    if (!shapes?.changed) return
    shapes.changed = false
    // A reference is written once. After that only its value changes.
    if (shapes.program && this.live && shapes.sentRef) return
    shapes.sentRef = !!shapes.program
    this.assign(frame, "shapes", this.live ? frame.draft.shapes : this.settle(frame.draft.shapes, "shapes"))
  }

  // ---------------------------------------------------------------- nodes

  /** Adds a node at the end of its parent and opens it. undefined when a limit leaves it out. */
  private insert(props: { type: string } & Record<string, unknown>, tag: string, kind: Frame["kind"], at: number, into?: Frame, wanted?: string): Frame | undefined {
    const parent = into ?? this.stack[this.stack.length - 1], { type, children, ...own } = props
    if (this.nodes >= this.limits.maxNodes) {
      this.tellLimit("max_nodes", at, `The document has more than ${this.limits.maxNodes} nodes. The rest is left out.`)
      this.stopped = true
      return undefined
    }
    // A container at the last level could not hold anything.
    if (!into && (this.stack.length > this.limits.maxDepth || (children && this.stack.length >= this.limits.maxDepth))) {
      this.tellLimit("max_depth", at, `The document has more than ${this.limits.maxDepth} levels. Deeper elements are left out, and their content stays.`)
      return undefined
    }
    let id = wanted
    // Counted in the order of opening, so the same text always gives the same ids.
    const counted = () => `c-${++this.counter}`
    if (id === undefined) do id = counted(); while (this.ids.has(id))
    this.ids.add(id)
    this.nodes++
    const draft = { id, type, ...own, ...(children ? { children: [] } : {}) } as Draft
    parent.draft.children!.push(draft)
    for (const key in own) this.target(draft, key, own[key])
    const sent = (this.live ? clone({ ...draft }) : this.settled(draft)) as Draft, host = this.sentOf(parent)
    // A node inside a node that did not go out yet travels with it.
    if (host) host.children!.push(sent)
    else this.ops.push({ op: "insert", parentId: parent.draft.id, node: sent as unknown as WireNode })
    const frame: Frame = { tag, draft, sent, batch: this.batch, kind, at }
    if (!into) this.stack.push(frame)
    return frame
  }

  /** Remembers where a calculated value was written. */
  private target(draft: Draft, prop: string, value: unknown): void {
    if (this.live || typeof value !== "object" || value === null || Array.isArray(value)) return
    const name = programRef(value)
    if (name) this.programs.get(name)?.targets.push([draft, prop])
    else for (const key in value) this.target(draft, prop, (value as Record<string, unknown>)[key])
  }
  /** The same value with the present result in place of each reference to a calculation. */
  private settle(value: unknown, key: string): unknown {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return clone(value)
    const name = programRef(value)
    if (name) return clone(this.programs.get(name)?.value) ?? (key === "text" || key === "label" ? "" : undefined)
    const out: Record<string, unknown> = {}
    for (const inner in value) {
      const found = this.settle((value as Record<string, unknown>)[inner], inner)
      if (found !== undefined) out[inner] = found
    }
    return out
  }
  private settled({ children, ...own }: Draft): Draft {
    return { ...this.settle(own, "") as Draft, ...(children ? { children: children.map((child) => this.settled(child)) } : {}) }
  }

  // ---------------------------------------------------------------- state and calculations

  private declareAttribute(attribute: Attribute): void {
    const read = this.read(attribute)
    if (read) this.declare(attribute.name, read, attribute.at)
  }
  private declare(name: string, read: Read, at: number): void {
    if (isForbidden(name)) return this.tell("forbidden_name", at, `"${name}" cannot be the name of a state.`)
    if (!isStateName(name as unknown)) return this.tell("bad_attribute", at, `"${name.slice(0, 40)}" is no name for a state. Use letters, digits and _.`)
    if (Object.hasOwn(this.defaults, name) || this.derived.has(name)) return this.tell("duplicate_state", at, `"${name}" is declared already. The first one stays.`)
    if (this.names + this.derived.size >= this.limits.maxState) return this.tellLimit("max_state", at, `The document declares more than ${this.limits.maxState} names. The rest is left out.`)
    if (read.reads.length) {
      if (this.leadsTo(read.reads, name)) return this.tell("state_cycle", at, `"${name}" would need its own value. It is left out.`)
      const program = this.program(read, at, name)
      if (!program) return
      this.derived.set(name, program)
      if (program.value !== undefined) this.scope[name] = program.value
      this.recalculate([name])
      return
    }
    const value = this.fixed(read, at)
    if (value === undefined) return
    const { userState } = this.options, chosen = userState && Object.hasOwn(userState, name) ? userState[name] : undefined
    this.names++
    this.defaults[name] = value
    this.scope[name] = chosen === undefined ? value : clone(chosen)
    if (!this.started) (this.firstState ??= {})[name] = clone(value)
    else this.ops.push({ op: "state", name, value: clone(value) })
    this.recalculate([name])
  }
  /** True when the calculation of one of `names` needs `name`. */
  private leadsTo(names: readonly string[], name: string): boolean {
    const seen = new Set<string>(), open = [...names]
    for (let next = open.pop(); next !== undefined; next = open.pop()) {
      if (next === name) return true
      if (seen.has(next)) continue
      seen.add(next)
      open.push(...this.derived.get(next)?.reads ?? NO_NAMES)
    }
    return false
  }

  private program({ node, reads }: Read, at: number, state?: string, parts?: (string | Read)[], each = false): Program | undefined {
    if (!parts && !this.countExpression(at)) return undefined
    const program: Program = { name: `=${this.programs.size + 1}`, at, node, reads, each, value: undefined, state, waits: false, told: false, targets: [], ...(parts ? { parts } : {}) }
    this.programs.set(program.name, program)
    this.watch(program, reads)
    this.calculate(program, { left: MAX_ROUND })
    if (!this.live && !parts) this.tell("static_expression", at, "The expression became the value that it has now. Compile in the page to keep it alive.")
    return program
  }
  /** Each expression counts, also each one inside a text. */
  private countExpression(at: number): boolean {
    if (++this.expressions <= this.limits.maxPrograms) return true
    this.tellLimit("max_programs", at, `The document has more than ${this.limits.maxPrograms} expressions. The rest is left out.`)
    return false
  }
  private expressions = 0
  private watch(program: Program, reads: readonly string[]): void {
    if (program.reads !== reads) program.reads = [...new Set([...program.reads, ...reads])]
    for (const name of reads) {
      const list = this.readers.get(name)
      if (!list) this.readers.set(name, [program])
      else if (!list.includes(program)) list.push(program)
    }
  }
  /** The text of an expression inside prose. A missing value is an empty text. */
  private textOf({ node }: Read, program: Program, budget = { left: MAX_ROUND }): string {
    const result = evaluateNode(["join", [["??", node, ["value", ""]]]], this.scope, Math.min(EXPR_LIMITS.maxSteps, budget.left))
    if (result.ok) {
      budget.left -= result.steps
      return result.value as string
    }
    this.failed(program, result, budget)
    return ""
  }
  private failed(program: Program, { code }: Extract<EvalResult, { ok: false }>, budget: { left: number }): void {
    if (code === "budget") budget.left -= EXPR_LIMITS.maxSteps
    // A name can still be declared. `end` reports the ones that never were.
    if (code === "missing" || program.told) return
    program.told = true
    this.tell(code, program.at, code === "budget" ? "The expression needs too much work, or its text is too long. It has no result." : code === "type" ? "The expression got a value of the wrong type. It has no result." : "The expression has no finite result.")
  }
  /** Returns true when the value changed. */
  private calculate(program: Program, budget: { left: number }): boolean {
    let value: Json | undefined
    if (program.parts) value = program.parts.map((part) => typeof part === "string" ? part : this.textOf(part, program, budget)).join("")
    else if (program.each && program.node[0] === "list" && budget.left > 0) {
      const items: Json[] = []
      for (const node of program.node[1]) {
        const result = evaluateNode(node, this.scope, Math.min(MAX_ROUND, budget.left))
        if (result.ok) {
          budget.left -= result.steps
          items.push(result.value)
        } else this.failed(program, result, budget)
      }
      value = items
    } else if (budget.left > 0) {
      const result = evaluateNode(program.node, this.scope, Math.min(program.node[0] === "list" || program.node[0] === "map" ? MAX_ROUND : EXPR_LIMITS.maxSteps, budget.left))
      if (result.ok) {
        budget.left -= result.steps
        value = result.value
      } else this.failed(program, result, budget)
    } else this.failed(program, { ok: false, code: "budget" }, budget)
    if (equal(value, program.value) && (value !== undefined || this.changedPrograms.has(program.name))) return false
    const changed = !equal(value, program.value)
    program.value = value
    if (this.live) this.changedPrograms.set(program.name, value ?? null)
    return changed
  }

  /** After a change of `names`: everything that depends on them, each once and after what it needs. */
  private recalculate(names: readonly string[]): void {
    const waiting: Program[] = [], open = [...names]
    for (let name = open.pop(); name !== undefined; name = open.pop()) for (const program of this.readers.get(name) ?? NO_PROGRAMS) {
      if (program.waits) continue
      program.waits = true
      waiting.push(program)
      if (program.state !== undefined) open.push(program.state)
    }
    if (!waiting.length) return
    const budget = { left: MAX_ROUND }, visit = (program: Program): void => {
      if (!program.waits) return
      program.waits = false
      for (const name of program.reads) {
        const needed = this.derived.get(name)
        if (needed?.waits) visit(needed)
      }
      if (!this.calculate(program, budget)) return
      if (program.state !== undefined) {
        if (program.value === undefined) delete this.scope[program.state]
        else this.scope[program.state] = program.value
      }
      if (!this.live) for (const target of program.targets) this.stale.set(`${target[0].id} ${target[1]}`, target)
    }
    waiting.forEach(visit)
  }
  /** Writes each property that is out of date once, after everything else of this step. When that took much more than the source has, the rest waits for the end, so many late states cannot send one long text again and again. */
  private rewrite(finish: boolean): void {
    for (const [key, [draft, prop]] of this.stale) {
      if (!finish && this.rewritten > MAX_REWRITTEN + 4 * this.consumed) return
      this.stale.delete(key)
      const value = this.settle(draft[prop], prop)
      this.rewritten += typeof value === "string" ? value.length : JSON.stringify(value ?? null).length
      this.ops.push(value === undefined ? { op: "set", nodeId: draft.id, unset: [prop] } : { op: "set", nodeId: draft.id, props: { [prop]: value as Json } })
    }
  }

  // ---------------------------------------------------------------- the end of the text

  /** What the text left open: a tag, a line or an expression. */
  private finishToken(): void {
    const raw = this.carry
    this.carry = ""
    if (this.mode === Mode.Tag && raw) {
      const name = /^<\/?([\w-]*)/.exec(raw)![1].toLowerCase()
      if (this.sure || isKnown(name) || raw.charCodeAt(1) === SLASH) return this.tell("unclosed_tag", this.from, "The text ends inside a tag. The tag is left out.")
      if (!this.sink || this.sink.gap) this.continueProse(false)
      this.put(raw)
    } else if (this.mode === Mode.Expression && raw) {
      this.mode = Mode.Text
      this.put(raw)
    } else if (this.mode === Mode.Line && raw) {
      this.carry = ""
      if (this.purpose === "rule" && readRule(raw.slice(this.header.length + 1)) === undefined) this.finishProse(raw)
      else if (this.purpose === "header" || this.purpose === "directive") this.finishProse(raw)
      else this.useLine(raw)
    }
  }
  /** Lines that waited for a table that never came. */
  private finishProse(raw: string): void {
    this.mode = Mode.Block
    this.indent = 0
    for (const line of raw.split("\n")) {
      // A pipe at the start of the second line is prose, too.
      this.plain = true
      this.feed(`${line}\n`, true)
    }
    this.finishToken()
  }

  // ---------------------------------------------------------------- events

  private event(type: "surface.started" | "surface.updated" | "surface.completed", data: Record<string, unknown>): ProtocolEvent {
    const { epoch } = this.options
    return { v: 2, type, data: { surfaceId: this.surfaceId, ...(epoch === undefined ? {} : { epoch }), ...data } } as unknown as ProtocolEvent
  }

  /** Turns the operations that wait into events. */
  private take(finish: boolean): ProtocolEvent[] {
    if (this.stale.size) this.rewrite(finish)
    const made: ProtocolEvent[] = [], { ops, firstState } = this
    if (!this.started && (ops.length || firstState || finish)) {
      made.push(this.event("surface.started", { revision: 0, root: { children: [], ...(firstState ? { state: firstState } : {}) } }))
      this.started = true
      this.firstState = undefined
    }
    if (ops.length) {
      for (let at = 0; at < ops.length; at += this.maxOps) {
        made.push(this.event("surface.updated", { baseRevision: this.revision, nextRevision: ++this.revision, patch: ops.length <= this.maxOps ? ops : ops.slice(at, at + this.maxOps) }))
      }
      this.ops = []
    }
    if (finish) {
      made.push(this.event("surface.completed", { revision: this.revision }))
      this.completed = true
    }
    // Nobody changes a node that went out.
    this.batch++
    return made
  }

  private flush(ok: boolean, finish = false): CompileStep {
    const open = this.stack[this.stack.length - 1]
    if (open.shapes) this.showShapes(open)
    if (this.session && this.schedule && !finish) {
      if (!this.scheduled && (this.ops.length || this.firstState || this.changedPrograms.size)) {
        this.scheduled = true
        const pipe = this.pipes
        this.schedule(() => {
          if (this.pipes !== pipe) return
          this.scheduled = false
          if (this.session && !this.completed) this.send(this.take(false))
        })
      }
      return new Step(ok, NO_EVENTS, false)
    }
    const made = this.take(finish), shared = !!this.session
    if (shared) this.send(made)
    else if (!this.live) this.changedPrograms.clear()
    return new Step(ok, made, shared)
  }
  private send(events: readonly ProtocolEvent[]): void {
    const { session } = this
    if (!session) return
    for (const event of events) {
      // The values come first, so no node is ever shown without its text.
      if (event.type !== "surface.started") this.sendPrograms()
      if (!this.deliver(event)) return
      if (event.type === "surface.started") this.sendChoices()
    }
    this.sendPrograms()
    // What waits for its end is in no event yet, and goes out as a whole later.
    this.longest = this.carry.length + this.text.length
  }
  /** At least the length of the longest text in the events that wait. The compiler makes a tab four spaces, and gives a node texts of its own. */
  private get bound(): number { return 4 * this.longest + EXPR_LIMITS.maxText + MAX_URI }
  private deliver(event: ProtocolEvent): boolean {
    const session = this.session!, wrapped = () => session.receive(this.plainEvents ? event : new OwnedEvent(event, this.bound))
    let result = wrapped()
    if (!this.plainEvents && result.code === "invalid_event") {
      // The session comes from another copy of this package, and it does not know this class.
      this.plainEvents = true
      result = wrapped()
    }
    if (result.outcome === "applied") return this.session === session
    this.stop()
    this.tell("rejected", this.here, `The session refused an event: ${result.message ?? result.outcome}`)
    return false
  }
  private sendPrograms(): void {
    if (!this.changedPrograms.size || !this.session || !this.started) return
    const values = Object.fromEntries(this.changedPrograms)
    this.changedPrograms.clear()
    if (!this.session.setState(this.surfaceId, values, "derived")) this.tellLimit("max_state", this.here, "The session has no room for more calculated values.")
  }
  private sendChoices(): void {
    const { userState } = this.options
    if (!userState || !this.session) return
    const chosen: Record<string, Json> = {}
    for (const name of Object.keys(userState)) if (isStateName(name)) chosen[name] = userState[name]
    if (Object.keys(chosen).length) this.session.setState(this.surfaceId, chosen, "user")
  }

  pipe(session: ReactiveSurfaceSession, options: PipeOptions = {}): () => void {
    this.stop()
    if (this.disposed) return () => {}
    this.session = session
    this.schedule = options.schedule
    this.plainEvents = false
    this.maxOps = Math.min(MAX_OPS, Math.max(session.hello().limits.maxOps, 1))
    this.seen = undefined
    this.unsubscribe = session.subscribe(({ surfaceId, cause }) => {
      if (surfaceId !== this.surfaceId || this.session !== session) return
      if (cause === "closed") this.stop()
      else this.follow()
    })
    if (this.started || this.ops.length || this.firstState) this.sendAll()
    return () => { if (this.session === session) this.stop() }
  }
  private stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = this.session = this.schedule = undefined
    this.scheduled = false
    this.pipes++
    this.maxOps = MAX_OPS
  }
  /** The whole document for a session that joins now: a start without nodes, the calculated values, then the nodes. */
  private sendAll(): void {
    this.ops = []
    this.firstState = undefined
    this.batch++
    this.longest = this.consumed
    const { completed } = this, children = clone(this.root.draft.children!), parts = Math.ceil(children.length / this.maxOps)
    this.started = true
    this.revision = Math.max(this.revision, parts)
    this.changedPrograms = new Map([...this.programs.values()].map(({ name, value }) => [name, value ?? null]))
    const events = [this.event("surface.started", { revision: this.revision - parts, root: { children: [], ...(this.names ? { state: clone(this.defaults) } : {}) } })]
    for (let i = 0; i < parts; i++) {
      const base = this.revision - parts + i, patch = children.slice(i * this.maxOps, (i + 1) * this.maxOps).map((node) => ({ op: "insert", parentId: this.surfaceId, node }))
      events.push(this.event("surface.updated", { baseRevision: base, nextRevision: base + 1, patch }))
    }
    if (completed) events.push(this.event("surface.completed", { revision: this.revision }))
    this.send(events)
  }

  /** The user or the host changed a local value. */
  private follow(): void {
    const state = this.session?.getState(this.surfaceId)
    if (!state || state === this.seen) return
    this.seen = state
    const changed: string[] = []
    for (const name in state) if (!this.derived.has(name) && !equal(this.scope[name], state[name])) {
      this.scope[name] = state[name]
      changed.push(name)
    }
    if (!changed.length) return
    this.recalculate(changed)
    this.sendPrograms()
  }

  // ---------------------------------------------------------------- assets

  private resolveAsset({ draft }: Frame): void {
    if (!this.resolves || draft.busy !== true) return
    const text = (key: string): string | undefined => { const value = this.settle(draft[key], key); return typeof value === "string" && value ? value : undefined }
    if (++this.assets > this.limits.maxAssets) {
      this.tellLimit("max_assets", this.here, `The document asks for more than ${this.limits.maxAssets} files. The rest stays without one.`)
      return this.patchAsset(draft, {}, ["busy"])
    }
    const query = text("query"), uri = text("uri")
    this.queue.push({ draft, controller: new AbortController(), request: Object.freeze({ nodeId: draft.id, label: text("label") ?? "", ...(query ? { query } : {}), ...(uri ? { uri } : {}) }) })
    this.nextAsset()
  }
  private nextAsset(): void {
    while (this.running.size < MAX_RUNNING && this.queue.length) {
      const asset = this.queue.shift()!, { controller, request } = asset
      this.running.add(asset)
      // The first answer counts, and none after `dispose`.
      const done = (result: unknown, problem?: string): void => {
        if (!this.running.delete(asset)) return
        clearTimeout(asset.timer)
        const file = problem ? undefined : readAsset(result)
        if (problem || (!file && result !== null && result !== undefined)) {
          this.tell("asset_failed", this.here, `The file for "${request.nodeId}" did not come: ${problem ?? "the answer has no usable uri and mediaType"}.`)
        }
        this.patchAsset(asset.draft, file ?? {}, ["busy"])
        this.nextAsset()
        this.late()
      }
      asset.timer = setTimeout(() => {
        done(null, "it took too long")
        controller.abort()
      }, this.options.assetTimeoutMs ?? 10_000)
      // A page that waits for a file must not keep a Node process alive. A stream on a server must end first.
      if (this.live) (asset.timer as unknown as { unref?(): void }).unref?.()
      try {
        Promise.resolve(this.options.onResolveAsset!(request, { signal: controller.signal })).then((result) => done(result), () => done(null, "the host refused"))
      } catch { done(null, "the host refused") }
    }
  }
  private patchAsset(draft: Draft, file: Partial<AssetResult>, unset: readonly string[]): void {
    Object.assign(draft, file)
    for (const key of unset) delete draft[key]
    // The node can be inside an insert that did not go out yet. Then this operation comes after it.
    this.ops.push({ op: "set", nodeId: draft.id, ...(Object.keys(file).length ? { props: { ...file } as JsonObject } : {}), unset })
  }
  /** Sends what an answer changed. After the end it brings its own `surface.completed`, so buttons do not wait. */
  private late(): void {
    if (this.wake) this.wake()
    // Without a session the next step has the change, and a session that joins later gets the whole document.
    else if (this.session && this.ops.length) {
      if (this.ended) this.send(this.take(true))
      else this.flush(true)
    }
  }
  /** For a server: the events of files that come after the text. */
  async *rest(): AsyncGenerator<ProtocolEvent, void, void> {
    for (;;) {
      if (this.ops.length) yield* this.take(true)
      if (this.disposed || !(this.running.size || this.queue.length)) return
      await new Promise<void>((resolve) => { this.wake = resolve })
      this.wake = undefined
    }
  }

  // ---------------------------------------------------------------- nodes built in code

  /** Nodes in the form of the wire, with `{ $expr }`, `{ $state }` and `${…}` in their properties. A node of the type "state" declares names. */
  build(nodes: readonly WireNode[]): void {
    for (const node of nodes) {
      if (this.stopped) return
      const { id, type, children, ...own } = node, props: Record<string, unknown> = {}
      for (const [name, value] of Object.entries(own)) {
        const reads = new Set<string>(), tree = this.treeOf(value as Json, reads)
        if (type === "state") this.declare(name, { node: tree, reads: [...reads] }, 0)
        else {
          const found = this.bind({ node: tree, reads: [...reads] }, 0)
          if (found !== undefined) props[name] = found
        }
      }
      if (type === "state") continue
      const known = isNodeId(id) && !this.ids.has(id)
      if (id !== undefined && !known) this.tell(isNodeId(id) ? "duplicate_id" : "bad_attribute", 0, `The id of a "${type}" is not valid or exists already. It got another one.`)
      const frame = this.insert({ type, ...props, ...(children ? { children: [] } : {}) }, "", "container", 0, undefined, known ? id : undefined)
      if (!frame) continue
      if (children) this.build(children)
      this.stack.pop()
    }
  }
  private treeOf(value: Json, reads: Set<string>): Node {
    const add = (read: ParseExprResult): Node => {
      if (!read.ok) {
        this.tell(read.code, 0, read.message)
        return ["value", null]
      }
      for (const name of read.expr.reads) reads.add(name)
      return nodeOf(read.expr)
    }
    if (typeof value === "string") return value.includes("${") ? add(parseTemplate(value)) : ["value", value]
    if (Array.isArray(value)) return ["list", value.map((item) => this.treeOf(item, reads))]
    if (!isRecord(value)) return ["value", value as Scalar]
    if (typeof value.$expr === "string") return add(parseExpr(value.$expr))
    if (isStateName(value.$state) && Object.keys(value).length === 1) {
      reads.add(value.$state)
      return ["name", value.$state]
    }
    return ["map", Object.entries(value as JsonObject).filter(([key]) => !isForbidden(key)).map(([key, inner]) => [key, this.treeOf(inner, reads)] as const)]
  }
}

/** Remembers that a closing tag will come for something without a node. */
function skip(frame: Frame, tag: string): void { (frame.skipped ??= new Map()).set(tag, (frame.skipped.get(tag) ?? 0) + 1) }

const NO_EVENTS: readonly ProtocolEvent[] = Object.freeze([])
const NO_NAMES: readonly string[] = Object.freeze([])
const NO_PROGRAMS: readonly Program[] = Object.freeze([])
const NO_CHILDREN: readonly never[] = Object.freeze([])
const NOTHING: Read = { node: ["value", null], reads: NO_NAMES }

function namesOf(node: Node, out: Set<string>): void {
  if (node[0] === "value") return
  if (node[0] === "name") return void out.add(node[1])
  for (const part of node.slice(1)) {
    if (!Array.isArray(part)) continue
    if (typeof part[0] === "string" && node[0] !== "list" && node[0] !== "map" && node[0] !== "join" && node[0] !== "call") namesOf(part as unknown as Node, out)
    else for (const inner of part as readonly unknown[]) namesOf((node[0] === "map" ? (inner as [string, Node])[1] : inner) as Node, out)
  }
}
const literal = (value: Json): Node => Array.isArray(value) ? ["list", value.map(literal)] : isRecord(value) ? ["map", Object.entries(value as JsonObject).filter(([key]) => !isForbidden(key)).map(([key, inner]) => [key, literal(inner)] as const)] : ["value", value as Scalar]

/** The cells of a line with pipes. `\|` is a pipe in a cell. */
function cellsOf(line: string): string[] {
  const text = line.trim(), cells: string[] = []
  let from = text.charCodeAt(0) === PIPE ? 1 : 0
  for (let i = from; i <= text.length; i++) {
    const c = i < text.length ? text.charCodeAt(i) : PIPE
    if (c === BACKSLASH) i++
    else if (c === PIPE) {
      if (i < text.length || from < i) cells.push(text.slice(from, i).trim().replaceAll("\\|", "|"))
      from = i + 1
    }
  }
  return cells
}
/** `| --- | ---: |`, or undefined for any other line. */
function readRule(line: string): ("start" | "end")[] | undefined {
  if (!line.includes("-") || !line.includes("|")) return undefined
  const aligns: ("start" | "end")[] = []
  for (const cell of cellsOf(line)) {
    if (!/^:?-+:?$/.test(cell)) return undefined
    aligns.push(cell.endsWith(":") && !cell.startsWith(":") ? "end" : "start")
  }
  return aligns.length ? aligns : undefined
}
/** A cell shows text, so the marks around words go, and of a link its label stays. */
const plainText = (text: string): string => decode(text.replace(/\[([^[\]]*)\]\([^()\s]*\)/g, "$1").replaceAll("**", "").replaceAll("`", ""))

function readAsset(value: unknown): AssetResult | undefined {
  if (!isRecord(value) || typeof value.uri !== "string" || typeof value.mediaType !== "string" || !value.uri || !value.mediaType || value.uri.length > MAX_URI || value.mediaType.length > 256) return undefined
  // Browsers skip control characters and spaces in an address, so skip them here too.
  if (/^(javascript|vbscript|data:text\/html)/i.test(value.uri.replace(/[\u0000- ]/g, ""))) return undefined
  return { uri: value.uri, mediaType: value.mediaType, ...(typeof value.label === "string" && value.label ? { label: value.label.slice(0, 1024) } : {}) }
}

/** Expressions stay alive through `pipe`. */
export function createStreamCompiler(options: CompileOptions = {}): StreamCompiler {
  const compiler = new Compiler(options, { live: true, assets: true })
  return Object.freeze<StreamCompiler>({
    surfaceId: compiler.surfaceId,
    write: (chunk) => compiler.write(chunk),
    end: () => compiler.end(),
    pipe: (session, pipeOptions) => compiler.pipe(session, pipeOptions),
    diagnostics: () => compiler.diagnostics(),
    dispose: () => compiler.dispose(),
  })
}

/** For a server. Expressions become the values that they have with the defaults, with one `static_expression` diagnostic each. */
export async function* compileStream(source: AsyncIterable<string> | Iterable<string>, options: CompileOptions = {}): AsyncGenerator<ProtocolEvent, void, void> {
  const compiler = new Compiler(options, { live: false, assets: true })
  try {
    for await (const chunk of source) {
      const step = compiler.write(chunk)
      yield* step.events
      if (!step.ok) break
    }
    yield* compiler.end().events
    yield* compiler.rest()
  } finally { compiler.dispose() }
}

/** One finished text, or nodes built in code with `$expr`, `$state` and `${…}`. */
export function compileDocument(source: string | readonly WireNode[], options: CompileOptions = {}): Readonly<{ root: WireRoot; diagnostics: readonly Diagnostic[] }> {
  const compiler = new Compiler(options, { live: false, assets: false })
  if (typeof source === "string") compiler.write(source)
  else compiler.build(source)
  compiler.end()
  return Object.freeze({ root: compiler.document(), diagnostics: compiler.diagnostics() })
}
