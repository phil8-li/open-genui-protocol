import { isSafeCssValue, SANDBOX_BASE_CSS, SANDBOX_TOKENS } from "./sandbox-css.ts"
import type { ActResult, InputValue, JsonObject, SurfaceView, ViewNode } from "./surface-types.ts"

export type PrimitiveTools = Readonly<{
  document: Document
  view: SurfaceView
  id(part: string): string
  /** False when the session refused. The renderer has then drawn the old value again. */
  setInput(value: InputValue): boolean
  act(): ActResult
  listen(target: EventTarget, type: string, run: (event: Event) => void): void
  /** Description, error, conflict and answer below a control. The same function that `field` uses. */
  described(container: HTMLElement): Readonly<{
    sync(control: HTMLElement, node: ViewNode): void
    reveal(): void
    press(): void
    dispose(): void
  }>
  /** Draws another node again after its children changed. */
  refresh(nodeId: string): void
  allowSandbox: boolean
}>

export type PrimitiveInstance = {
  readonly type: string
  readonly element: HTMLElement
  readonly slot?: HTMLElement
}

type PrimitiveHooks = {
  update(node: ViewNode): void
  sync?(): void
  reveal?(): void
  press?(): void
  dispose?(): void
}

const SVG_NS = "http://www.w3.org/2000/svg"
const MAX_DIFF_TOKENS = 2_000
const MAX_DIFF_CELLS = 400_000
const MAX_TIMELINE_ITEMS = 500
const MAX_MARKDOWN_CHARS = 100_000
const MAX_DIAGRAM_SHAPES = 200
const MAX_DIAGRAM_BARS = 64
const MAX_SANDBOX_HTML = 65_536

const CARD_TONES = new Set(["neutral", "positive", "negative", "warning"])
const BADGE_TONES = new Set(["neutral", "accent", "positive", "negative", "warning", "info"])
const TIMELINE_STATUS: Record<string, string> = {
  waiting: "Waiting",
  running: "Running",
  done: "Done",
  failed: "Failed",
}

export const PRIMITIVE_TYPES: readonly string[] = Object.freeze([
  "card",
  "metric",
  "badge",
  "tabs",
  "tab",
  "slider",
  "stepper",
  "diff",
  "timeline",
  "markdown",
  "diagram",
  "sandbox",
])

const PRIMITIVE_SET = new Set<string>(PRIMITIVE_TYPES)
const hookMap = new WeakMap<PrimitiveInstance, PrimitiveHooks>()

export function isPrimitiveType(type: string): boolean {
  return PRIMITIVE_SET.has(type)
}

const str = (v: unknown, fb = ""): string => (typeof v === "string" ? v : fb)
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)
const fmt = (v: unknown): string => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v))
const valOf = (n: ViewNode, key: string): unknown => (n.input ? n.input.value : n.props[key])
const isOff = (n: ViewNode): boolean => n.props.disabled === true || !n.input
const detach = (n: Node | null | undefined): void => { n?.parentNode?.removeChild(n) }
const append = (p: Node, ...cs: Node[]): void => { for (const c of cs) p.appendChild(c) }
const toNumberText = (v: string): string =>
  /^[^.,]*,[^.,]*$/.test(v) && (1.5).toLocaleString().includes(",") ? v.replace(",", ".") : v

function setAttr(el: Element, name: string, value: string | null | undefined): void {
  if (value == null) {
    if (el.getAttribute(name) !== null) el.removeAttribute(name)
  } else if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value)
  }
}

function setAttrs(el: Element, attrs: Record<string, string | null | undefined>): void {
  for (const [k, v] of Object.entries(attrs)) setAttr(el, k, v)
}

function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text
}

function setBool(el: HTMLElement, prop: "hidden" | "disabled", on: boolean): void {
  if (prop in el) (el as unknown as Record<string, boolean>)[prop] = on
  setAttr(el, prop, on ? "" : null)
}

function trimEl(el: Element, len = 0): void {
  while (el.children.length > len) el.removeChild(el.children[el.children.length - 1])
}

function makeH(doc: Document) {
  return (tag: string, attrs?: Record<string, string>, text?: string): HTMLElement => {
    const el = doc.createElement(tag)
    if (attrs) {
      setAttrs(el, attrs)
      if (attrs.type) (el as HTMLInputElement).type = attrs.type
    }
    if (text !== undefined) el.textContent = text
    return el
  }
}

function addSvg(doc: Document, parent: Element, tag: string, attrs?: Record<string, string>, text?: string): Element {
  const s = typeof doc.createElementNS === "function" ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag)
  if (attrs) setAttrs(s, attrs)
  if (text !== undefined) s.textContent = text
  parent.appendChild(s)
  return s
}

function syncOpt(
  doc: Document,
  parent: HTMLElement,
  cur: HTMLElement | null,
  text: string,
  tag: string,
  attrs: Record<string, string>,
  before: Node | null = null,
): HTMLElement | null {
  if (!text) {
    detach(cur)
    return null
  }
  const el = cur ?? makeH(doc)(tag, attrs)
  if (!cur) parent.insertBefore(el, before)
  setText(el, text)
  return el
}

function sanitizeMarkdownHref(raw: string): string | null {
  const u = raw.trim()
  if (!u || /[\u0000-\u001f\u007f]/.test(u) || u.startsWith("//")) return null
  if (/^https?:\/\/\S+$/i.test(u)) return u
  if (/^mailto:\S+$/i.test(u)) return u
  return null
}

function parseFiniteNumber(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined
  if (typeof v === "string") {
    const t = v.trim()
    if (!t) return undefined
    const n = Number(t)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

function roundStep(value: number, step: number): number {
  const s = String(step)
  const dot = s.indexOf(".")
  if (dot < 0) return Math.round(value * 1e9) / 1e9
  const decimals = Math.min(8, s.length - dot - 1)
  const factor = Math.pow(10, decimals)
  return Math.round(value * factor) / factor
}

/** 25% and 25°, but 25 km. */
const isTight = (unit: string): boolean => unit === "%" || unit === "°"
function formatReadout(raw: string, unit: string): string {
  if (!raw) return unit ? `— ${unit}` : "—"
  if (!unit) return raw
  return isTight(unit) ? `${raw}${unit}` : `${raw} ${unit}`
}

function readSel(inp: HTMLInputElement): readonly [number, number, "forward" | "backward" | "none"] | null {
  try {
    return inp.selectionStart !== null && inp.selectionEnd !== null
      ? [inp.selectionStart, inp.selectionEnd, inp.selectionDirection ?? "none"]
      : null
  } catch {
    return null
  }
}

function restoreSel(inp: HTMLInputElement, sel: readonly [number, number, "forward" | "backward" | "none"] | null): void {
  if (!sel) return
  try {
    const len = inp.value.length
    inp.setSelectionRange(Math.min(sel[0], len), Math.min(sel[1], len), sel[2])
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------- diff engine

type DiffRun = Readonly<{ kind: "equal" | "removed" | "added"; text: string }>

function tokenizeDiff(text: string, mode: "words" | "lines", limit: number): string[] | null {
  if (!text) return []
  const out: string[] = []
  if (mode === "lines") {
    let start = 0
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) {
        out.push(text.slice(start, i + 1))
        if (out.length > limit) return null
        start = i + 1
      }
    }
    if (start < text.length) {
      out.push(text.slice(start))
      if (out.length > limit) return null
    }
    return out
  }

  let i = 0
  const n = text.length
  while (i < n) {
    const c = text.charCodeAt(i)
    const start = i
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      while (i < n) {
        const k = text.charCodeAt(i)
        if (k !== 32 && k !== 9 && k !== 10 && k !== 13) break
        i++
      }
    } else if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c >= 128) {
      while (i < n) {
        const k = text.charCodeAt(i)
        if (!((k >= 48 && k <= 57) || (k >= 65 && k <= 90) || (k >= 97 && k <= 122) || k === 95 || k >= 128)) break
        i++
      }
    } else {
      i++
    }
    out.push(text.slice(start, i))
    if (out.length > limit) return null
  }
  return out
}

function pushRun(runs: DiffRun[], kind: DiffRun["kind"], text: string): void {
  if (!text) return
  const last = runs[runs.length - 1]
  if (last && last.kind === kind) runs[runs.length - 1] = { kind, text: last.text + text }
  else runs.push({ kind, text })
}

function computeDiffRuns(before: string, after: string, mode: "words" | "lines"): DiffRun[] {
  if (before === after) return before ? [{ kind: "equal", text: before }] : []
  const a = tokenizeDiff(before, mode, MAX_DIFF_TOKENS)
  const b = tokenizeDiff(after, mode, MAX_DIFF_TOKENS)
  if (!a || !b) {
    const fallback: DiffRun[] = []
    if (before) fallback.push({ kind: "removed", text: before })
    if (after) fallback.push({ kind: "added", text: after })
    return fallback
  }

  let pre = 0
  const minLen = Math.min(a.length, b.length)
  while (pre < minLen && a[pre] === b[pre]) pre++

  let suf = 0
  while (suf < minLen - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++

  const aMid = a.slice(pre, a.length - suf)
  const bMid = b.slice(pre, b.length - suf)
  const runs: DiffRun[] = []

  if (pre > 0) pushRun(runs, "equal", a.slice(0, pre).join(""))

  if (aMid.length === 0) {
    if (bMid.length > 0) pushRun(runs, "added", bMid.join(""))
  } else if (bMid.length === 0) {
    pushRun(runs, "removed", aMid.join(""))
  } else if (aMid.length * bMid.length > MAX_DIFF_CELLS) {
    pushRun(runs, "removed", aMid.join(""))
    pushRun(runs, "added", bMid.join(""))
  } else {
    const m = aMid.length
    const n = bMid.length
    const cols = n + 1
    const dp = new Int32Array((m + 1) * cols)
    for (let i = m - 1; i >= 0; i--) {
      const row = i * cols
      const nextRow = (i + 1) * cols
      const ai = aMid[i]
      for (let j = n - 1; j >= 0; j--) {
        if (ai === bMid[j]) dp[row + j] = dp[nextRow + j + 1] + 1
        else {
          const down = dp[nextRow + j]
          const right = dp[row + j + 1]
          dp[row + j] = down >= right ? down : right
        }
      }
    }
    let i = 0
    let j = 0
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        pushRun(runs, "equal", aMid[i])
        i++
        j++
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        pushRun(runs, "removed", aMid[i])
        i++
      } else {
        pushRun(runs, "added", bMid[j])
        j++
      }
    }
    while (i < m) pushRun(runs, "removed", aMid[i++])
    while (j < n) pushRun(runs, "added", bMid[j++])
  }

  if (suf > 0) pushRun(runs, "equal", a.slice(a.length - suf).join(""))
  return runs
}

// ---------------------------------------------------------------- safe markdown renderer (DOM nodes only, O(n))

function appendTextOrNode(doc: Document, parent: HTMLElement, text: string): void {
  if (!text) return
  if (typeof doc.createTextNode === "function") parent.appendChild(doc.createTextNode(text))
  else {
    const span = doc.createElement("span")
    span.textContent = text
    parent.appendChild(span)
  }
}

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: "\u00a0" }
const ENTITY = /&(amp|lt|gt|quot|apos|#39|nbsp);/y
const EMPHASIS: Readonly<Record<string, string>> = { "**": "strong", "__": "strong", "*": "em", "_": "em", "~~": "del" }
const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}_]/u.test(c)
const isBlank = (c: string | undefined): boolean => c === undefined || c === " " || c === "\t" || c === "\n"

/** A piece of a line. A mark is text until its other half comes. `rest`: without the other half it still counts up to the end of the line. */
type Piece = { text: string; side?: "open" | "close"; rest?: boolean; draw?: (into: HTMLElement) => void }

/** Bold, italic, struck out, code, links, backslashes and entities, also inside each other. API.md has the list.
 * Each character is read a fixed number of times, and one kind of mark is open once at most, so neither the time nor the depth grows with the text. */
function appendInlineMarkdown(doc: Document, parent: HTMLElement, line: string, inLink = false): void {
  const n = line.length, pieces: Piece[] = [], open: Piece[] = []
  let i = 0, buf = ""
  /** The next "](", and the "[" that belongs to it. */
  let middle = inLink ? Infinity : -1, bracket = -1
  const add = (piece: Piece): Piece => {
    if (buf) pieces.push({ text: buf })
    buf = ""
    pieces.push(piece)
    return piece
  }

  while (i < n) {
    const ch = line[i]

    if (ch === "\\") {
      // Before a letter, a digit or a space it is an ordinary character.
      if (/[!-/:-@[-`{-~]/.test(line[i + 1] ?? "")) i++
      buf += line[i++]
      continue
    }

    if (ch === "&") {
      ENTITY.lastIndex = i
      const entity = ENTITY.exec(line)
      buf += entity ? ENTITIES[entity[1]] : ch
      i += entity ? entity[0].length : 1
      continue
    }

    if (ch === "\n") {
      add({ text: "", draw: (into) => { into.appendChild(doc.createElement("br")) } })
      i++
      continue
    }

    if (ch === "`") {
      // Without its end, as while the text streams, code goes on to the end of the line.
      const close = line.indexOf("`", i + 1), end = close < 0 ? n : close, code = line.slice(i + 1, end)
      add({ text: "", draw: (into) => { into.appendChild(doc.createElement("code")).textContent = code } })
      i = end + 1
      continue
    }

    if (ch === "*" || ch === "_" || (ch === "~" && line[i + 1] === "~")) {
      // Of three marks at the end of a word, the one that came last closes first.
      const single = line[i + 1] !== ch || (line[i + 2] === ch && open[open.length - 1]?.text === ch), kind = single ? ch : ch + ch
      const before = line[i - 1], after = line[i + kind.length], tag = kind === "**", at = open.findIndex(({ text }) => text === kind)
      // `snake_case` and `2 * 3` have no marks. The compiler writes <b> as two stars, so these can have a space beside them.
      if (at >= 0 && (tag || !isBlank(before)) && !(ch === "_" && isWordChar(after))) {
        open[at].side = "open"
        open.length = at
        add({ text: kind, side: "close" })
      } else if (!isBlank(after) ? !(ch === "_" && isWordChar(before)) : tag && after !== undefined && !isWordChar(before)) {
        // The nearest one counts: the star of "*Note: *this* one" stays.
        if (at >= 0) open.splice(at, 1)
        open.push(add({ text: kind, rest: tag && !isBlank(after) && !isWordChar(before) }))
      } else if (!(tag && after === undefined && isBlank(before))) buf += kind
      i += kind.length
      continue
    }

    if (ch === "[") {
      if (middle < i) {
        middle = line.indexOf("](", i)
        if (middle < 0) middle = Infinity
        else {
          // No character is passed twice, because the next search starts after this one.
          let depth = 0
          for (bracket = middle - 1; bracket >= i; bracket--) {
            if (line[bracket] === "]") depth++
            else if (line[bracket] === "[" && depth-- === 0) break
          }
        }
      }
      if (bracket === i && middle < n) {
        let depth = 0, end = middle + 2
        for (; end < n; end++) {
          if (line[end] === "(") depth++
          else if (line[end] === ")" && depth-- === 0) break
        }
        // An address without an end would be read again for each link before it.
        if (end === n) middle = Infinity
        else if (end > middle + 2) {
          const label = line.slice(i + 1, middle), raw = line.slice(middle + 2, end)
          const address = /^\s*(\S+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*$/.exec(raw)?.[1] ?? raw, href = sanitizeMarkdownHref(address.replaceAll("&amp;", "&"))
          // The renderer loads no picture by itself, so an image is a link to it. Two backslashes before the "!" are one character of the text.
          let slash = i - 2
          while (line[slash] === "\\") slash--
          if (line[i - 1] === "!" && (i - slash) % 2 === 0) buf = buf.slice(0, -1)
          add({ text: "", draw(into) {
            if (!href) return appendInlineMarkdown(doc, into, label, true)
            const a = into.appendChild(doc.createElement("a"))
            setAttrs(a, { href, rel: "noopener noreferrer", target: "_blank" })
            if (label) appendInlineMarkdown(doc, a, label, true)
            else a.textContent = href
          } })
          i = end + 1
          continue
        }
      }
    }

    buf += ch
    i++
  }
  for (const piece of open) if (piece.rest) piece.side = "open"

  const around: HTMLElement[] = []
  let into = parent, text = ""
  const write = () => {
    appendTextOrNode(doc, into, text)
    text = ""
  }
  for (const piece of [...pieces, { text: buf } as Piece]) {
    if (!piece.side && !piece.draw) {
      text += piece.text
      continue
    }
    write()
    if (piece.draw) piece.draw(into)
    else if (piece.side === "close") into = around.pop()!
    else {
      around.push(into)
      into = into.appendChild(doc.createElement(EMPHASIS[piece.text]))
    }
  }
  write()
}

/** Makes `now` equal to `next` and keeps what is the same, so a link keeps the focus and a selection stays while the text below it grows. */
function morph(now: Node, next: Node): void {
  let old = now.firstChild, fresh = next.firstChild
  while (fresh) {
    const following: ChildNode | null = fresh.nextSibling, after: ChildNode | null = old ? old.nextSibling : null
    if (!old) now.appendChild(fresh)
    else if (old.nodeName !== fresh.nodeName) now.replaceChild(fresh, old)
    else if (old.nodeType === 3) {
      if (old.nodeValue !== fresh.nodeValue) old.nodeValue = fresh.nodeValue
    } else {
      // Only the address of a link and the first number of a list can differ.
      if (old.nodeName === "A" || old.nodeName === "OL") for (const name of ["href", "start"]) setAttr(old as Element, name, (fresh as Element).getAttribute(name))
      morph(old, fresh)
    }
    old = after
    fresh = following
  }
  while (old) {
    const after: ChildNode | null = old.nextSibling
    now.removeChild(old)
    old = after
  }
}

function renderMarkdown(doc: Document, container: HTMLElement, raw: string): void {
  // The first text, and a document without the usual lists of nodes, need no comparison.
  if (!container.firstChild) {
    trimEl(container, 0)
    return renderMarkdownBlocks(doc, container, raw)
  }
  const next = doc.createElement("div")
  renderMarkdownBlocks(doc, next, raw)
  morph(container, next)
}

function renderMarkdownBlocks(doc: Document, container: HTMLElement, raw: string): void {
  const text = raw.length > MAX_MARKDOWN_CHARS ? raw.slice(0, MAX_MARKDOWN_CHARS) : raw
  if (!text.trim()) return

  const lines = text.split(/\r?\n/)
  let i = 0
  const n = lines.length

  while (i < n) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) {
      i++
      continue
    }

    // Fenced code block (handles unclosed fence while streaming)
    const fence = /^(?:`{3,}|~{3,})/.exec(trimmed)?.[0]
    if (fence) {
      const codeLines: string[] = []
      // At least as many of the same character, and nothing after them.
      const ends = (t: string): boolean => t.startsWith(fence) && !t.replaceAll(fence[0], "")
      i++
      while (i < n && !ends(lines[i].trim())) {
        codeLines.push(lines[i])
        i++
      }
      if (i < n) i++
      const pre = doc.createElement("pre")
      const code = doc.createElement("code")
      code.textContent = codeLines.join("\n")
      pre.appendChild(code)
      container.appendChild(pre)
      continue
    }

    // Heading (# .. ######)
    if (trimmed[0] === "#") {
      let hashes = 0
      while (hashes < 6 && trimmed[hashes] === "#") hashes++
      if (hashes > 0 && (trimmed[hashes] === " " || trimmed.length === hashes)) {
        const heading = doc.createElement(`h${hashes}`)
        appendInlineMarkdown(doc, heading, trimmed.slice(hashes).trim())
        container.appendChild(heading)
        i++
        continue
      }
    }

    // Horizontal rule
    if (trimmed.length >= 3 && (/^-+$/.test(trimmed) || /^\*+$/.test(trimmed) || /^_+$/.test(trimmed))) {
      container.appendChild(doc.createElement("hr"))
      i++
      continue
    }

    // Blockquote
    if (trimmed[0] === ">") {
      const bq = doc.createElement("blockquote")
      const qLines: string[] = []
      while (i < n) {
        const t = lines[i].trim()
        if (t[0] !== ">") break
        qLines.push(t.slice(1).trimStart())
        i++
      }
      const p = doc.createElement("p")
      appendInlineMarkdown(doc, p, qLines.join(" "))
      bq.appendChild(p)
      container.appendChild(bq)
      continue
    }

    // Unordered list
    if ((trimmed[0] === "-" || trimmed[0] === "*" || trimmed[0] === "+") && trimmed[1] === " ") {
      const ul = doc.createElement("ul")
      while (i < n) {
        const t = lines[i].trim()
        if (!((t[0] === "-" || t[0] === "*" || t[0] === "+") && t[1] === " ")) break
        const li = doc.createElement("li")
        appendInlineMarkdown(doc, li, t.slice(2))
        ul.appendChild(li)
        i++
      }
      container.appendChild(ul)
      continue
    }

    // Ordered list
    const first = /^(\d{1,9})[.)]\s+/.exec(trimmed)
    if (first) {
      const ol = doc.createElement("ol")
      // An empty line or a paragraph between two items ends a list, and the next one goes on counting.
      if (Number(first[1]) !== 1) ol.setAttribute("start", String(Number(first[1])))
      while (i < n) {
        const m = lines[i].trim().match(/^\d{1,9}[.)]\s+(.*)$/)
        if (!m) break
        const li = doc.createElement("li")
        appendInlineMarkdown(doc, li, m[1])
        ol.appendChild(li)
        i++
      }
      container.appendChild(ol)
      continue
    }

    // Paragraph. No other block took its first line, so it takes it whatever it holds, such as "#tag". Otherwise the loop would never go on.
    let para = ""
    while (i < n) {
      const t = lines[i].trim()
      if (para && (!t || t.startsWith("```") || t.startsWith("~~~") || /^#{1,6}(?: |$)/.test(t) || t[0] === ">" || /^[-*+]\s+/.test(t) || /^\d{1,9}[.)]\s+/.test(t))) break
      // Two spaces at the end of a line, or <br />, are a line break.
      if (para) para += /  $/.test(lines[i - 1]) ? "\n" : " "
      para += t
      i++
    }
    const p = doc.createElement("p")
    appendInlineMarkdown(doc, p, para)
    container.appendChild(p)
  }
}

// ---------------------------------------------------------------- diagram renderers

function polarPoint(cx: number, cy: number, r: number, deg: number): readonly [number, number] {
  const rad = (deg * Math.PI) / 180
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)]
}

function arcPath(cx: number, cy: number, r: number, fromDeg: number, toDeg: number): string {
  const delta = clamp(toDeg - fromDeg, -359.9, 359.9)
  const [x1, y1] = polarPoint(cx, cy, r, fromDeg)
  const [x2, y2] = polarPoint(cx, cy, r, fromDeg + delta)
  const large = Math.abs(delta) > 180 ? 1 : 0
  const sweep = delta >= 0 ? 1 : 0
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 ${large} ${sweep} ${x2.toFixed(1)} ${y2.toFixed(1)}`
}

function renderDiagramSvg(
  doc: Document,
  svg: Element,
  kind: string,
  w: number,
  h: number,
  valuesObj: JsonObject,
  shapesList: readonly unknown[],
  unit: string,
): string | null {
  trimEl(svg, 0)
  setAttr(svg, "viewBox", `0 0 ${w} ${h}`)

  const valNum = (key: string, fb: number): number => {
    const raw = Object.hasOwn(valuesObj, key) ? valuesObj[key] : undefined
    return num(raw) ?? fb
  }

  if (kind === "bar") {
    const entries: Array<readonly [string, number]> = []
    for (const key of Object.keys(valuesObj)) {
      if (!Object.hasOwn(valuesObj, key)) continue
      const v = num(valuesObj[key])
      if (v === undefined) continue
      entries.push([key, clamp(v, -1e9, 1e9)])
      if (entries.length > MAX_DIAGRAM_BARS) return `Exceeds limit (${MAX_DIAGRAM_BARS} bars).`
    }
    const padL = 16
    const padR = 16
    const padT = 22
    const padB = 26
    const plotW = Math.max(20, w - padL - padR)
    const plotH = Math.max(20, h - padT - padB)
    let minV = 0
    let maxV = 0
    for (const [, v] of entries) {
      if (v > maxV) maxV = v
      if (v < minV) minV = v
    }
    const span = maxV - minV || 1
    const yOf = (v: number) => padT + plotH - ((v - minV) / span) * plotH
    const zeroY = yOf(0)

    addSvg(doc, svg, "line", {
      x1: String(padL),
      y1: zeroY.toFixed(1),
      x2: String(w - padR),
      y2: zeroY.toFixed(1),
      "data-part": "axis",
    })

    if (entries.length > 0) {
      const slotW = plotW / entries.length
      const barW = Math.max(4, Math.min(48, slotW * 0.64))
      for (let i = 0; i < entries.length; i++) {
        const [name, v] = entries[i]
        const cx = padL + (i + 0.5) * slotW
        const y = yOf(v)
        const bh = v === 0 ? 1 : Math.max(2, Math.abs(zeroY - y))
        const by = v >= 0 ? zeroY - bh : zeroY
        addSvg(doc, svg, "rect", {
          x: (cx - barW / 2).toFixed(1),
          y: by.toFixed(1),
          width: barW.toFixed(1),
          height: bh.toFixed(1),
          rx: "3",
          "data-tone": v < 0 ? "negative" : "accent",
          "data-part": "bar",
        })
        addSvg(
          doc,
          svg,
          "text",
          { x: cx.toFixed(1), y: (v >= 0 ? Math.max(12, by - 5) : Math.min(h - 14, by + bh + 12)).toFixed(1), "text-anchor": "middle", "font-size": "10" },
          formatReadout(String(roundStep(v, 0.01)), unit),
        )
        addSvg(
          doc,
          svg,
          "text",
          { x: cx.toFixed(1), y: String(h - 8), "text-anchor": "middle", "font-size": "10" },
          name.length > 10 ? `${name.slice(0, 9)}…` : name,
        )
      }
    }
    return null
  }

  if (kind === "arc") {
    const sweep = clamp(valNum("sweep", 90), -360, 360)
    const count = Math.trunc(clamp(valNum("count", 8), 1, 40))
    const start = clamp(valNum("start", -90), -360, 360)
    const cx = w / 2
    const cy = h / 2
    const maxR = Math.max(12, Math.min(w, h) * 0.42)
    const minR = maxR * 0.22

    addSvg(doc, svg, "circle", {
      cx: cx.toFixed(1),
      cy: cy.toFixed(1),
      r: maxR.toFixed(1),
      "data-part": "grid",
      "stroke-dasharray": "3 3",
    })
    addSvg(doc, svg, "circle", { cx: cx.toFixed(1), cy: cy.toFixed(1), r: "2.5", "data-tone": "accent" })

    for (let i = 0; i < count; i++) {
      const frac = count === 1 ? 0.65 : i / (count - 1)
      const r = minR + frac * (maxR - minR)
      const offset = start + (i % 3) * 18
      addSvg(doc, svg, "path", {
        d: arcPath(cx, cy, r, offset, offset + sweep),
        "data-tone": i % 2 === 0 ? "accent" : "info",
        "data-stroke-only": "true",
        "stroke-width": i % 3 === 0 ? "2" : "1.4",
        "stroke-linecap": "round",
      })
    }

    addSvg(
      doc,
      svg,
      "text",
      { x: String(w - 10), y: String(h - 10), "text-anchor": "end", "font-size": "11" },
      `${roundStep(sweep, 0.1)}${unit || "°"}`,
    )
    return null
  }

  if (kind === "horizon") {
    const rawFrom = clamp(valNum("from", 210), -360, 720)
    const rawTo = clamp(valNum("to", 330), -360, 720)
    const from = Math.min(rawFrom, rawTo)
    const to = Math.max(rawFrom, rawTo) === from ? from + 90 : Math.max(rawFrom, rawTo)
    const azimuth = clamp(valNum("azimuth", (from + to) / 2), -360, 720)
    const altitude = clamp(valNum("altitude", 12), -90, 90)
    const padX = 20
    const horizonY = h * 0.72
    const skyH = Math.max(20, horizonY - 18)
    const xOfAz = (az: number) => padX + clamp((az - from) / (to - from), 0, 1) * (w - padX * 2)
    const yOfAlt = (alt: number) => clamp(horizonY - (alt / 60) * skyH, 12, h - 18)

    addSvg(doc, svg, "line", {
      x1: String(padX),
      y1: horizonY.toFixed(1),
      x2: String(w - padX),
      y2: horizonY.toFixed(1),
      "data-part": "axis",
      "stroke-width": "1.5",
    })

    const compass: ReadonlyArray<readonly [number, string]> = [
      [0, "N"], [45, "NE"], [90, "E"], [135, "SE"], [180, "S"], [225, "SW"], [270, "W"], [315, "NW"], [360, "N"],
    ]
    for (const [deg, lbl] of compass) {
      if (deg >= from && deg <= to) {
        const tx = xOfAz(deg)
        addSvg(doc, svg, "line", { x1: tx.toFixed(1), y1: (horizonY - 3).toFixed(1), x2: tx.toFixed(1), y2: (horizonY + 4).toFixed(1), "data-part": "axis" })
        addSvg(doc, svg, "text", { x: tx.toFixed(1), y: (horizonY + 16).toFixed(1), "text-anchor": "middle", "font-size": "10" }, lbl)
      }
    }

    const sx = xOfAz(azimuth)
    const sy = yOfAlt(altitude)
    addSvg(doc, svg, "line", {
      x1: sx.toFixed(1),
      y1: sy.toFixed(1),
      x2: sx.toFixed(1),
      y2: horizonY.toFixed(1),
      "data-part": "grid",
      "stroke-dasharray": "3 3",
    })
    addSvg(doc, svg, "circle", {
      cx: sx.toFixed(1),
      cy: sy.toFixed(1),
      r: "7",
      "data-tone": altitude >= 0 ? "warning" : "info",
    })
    addSvg(
      doc,
      svg,
      "text",
      { x: String(w - padX), y: "18", "text-anchor": "end", "font-size": "11" },
      `${roundStep(azimuth, 0.1)}° · ${roundStep(altitude, 0.1)}°`,
    )
    return null
  }

  if (kind === "rhythm") {
    const a = Math.trunc(clamp(valNum("a", 3), 1, 16))
    const b = Math.trunc(clamp(valNum("b", 2), 1, 16))
    const step = clamp(valNum("step", 0), 0, 1024)
    const padL = 32
    const padR = 18
    const trackW = Math.max(20, w - padL - padR)
    const yA = h * 0.35
    const yB = h * 0.68
    const gcd = (x: number, y: number): number => (y === 0 ? x : gcd(y, x % y))
    const cycle = (a * b) / gcd(a, b)
    const pos = cycle > 0 ? ((step % cycle) + cycle) % cycle : 0
    const playX = padL + (pos / cycle) * trackW

    addSvg(doc, svg, "line", { x1: String(padL), y1: yA.toFixed(1), x2: String(w - padR), y2: yA.toFixed(1), "data-part": "axis" })
    addSvg(doc, svg, "line", { x1: String(padL), y1: yB.toFixed(1), x2: String(w - padR), y2: yB.toFixed(1), "data-part": "axis" })
    addSvg(doc, svg, "text", { x: "10", y: (yA + 4).toFixed(1), "font-size": "11" }, String(a))
    addSvg(doc, svg, "text", { x: "10", y: (yB + 4).toFixed(1), "font-size": "11" }, String(b))
    addSvg(doc, svg, "line", {
      x1: playX.toFixed(1),
      y1: "14",
      x2: playX.toFixed(1),
      y2: String(h - 14),
      "data-tone": "warning",
      "data-stroke-only": "true",
      "stroke-width": "1.5",
    })

    for (let i = 0; i < a; i++) {
      const bx = padL + (i / a) * trackW
      const hit = Math.abs(pos - (i * cycle) / a) < 0.05
      addSvg(doc, svg, "circle", { cx: bx.toFixed(1), cy: yA.toFixed(1), r: hit ? "7" : "5", "data-tone": "accent" })
    }
    for (let j = 0; j < b; j++) {
      const bx = padL + (j / b) * trackW
      const hit = Math.abs(pos - (j * cycle) / b) < 0.05
      addSvg(doc, svg, "circle", { cx: bx.toFixed(1), cy: yB.toFixed(1), r: hit ? "7" : "5", "data-tone": "info" })
    }
    return null
  }

  // kind === "shapes" (or fallback)
  if (shapesList.length > MAX_DIAGRAM_SHAPES) return `Exceeds limit (${MAX_DIAGRAM_SHAPES} shapes).`
  const maxR = Math.max(w, h)
  for (let i = 0; i < shapesList.length; i++) {
    const raw = shapesList[i]
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue
    const s = raw as JsonObject
    const shape = str(s.shape)
    const tone = BADGE_TONES.has(str(s.tone)) ? str(s.tone) : "neutral"
    const x = clamp(num(s.x) ?? 0, 0, w)
    const y = clamp(num(s.y) ?? 0, 0, h)

    if (shape === "circle") {
      const r = clamp(num(s.r) ?? 8, 0, maxR)
      addSvg(doc, svg, "circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: r.toFixed(1), "data-tone": tone, "stroke-width": "1.5" })
    } else if (shape === "line") {
      const x2 = clamp(num(s.x2) ?? x, 0, w)
      const y2 = clamp(num(s.y2) ?? y, 0, h)
      addSvg(doc, svg, "line", { x1: x.toFixed(1), y1: y.toFixed(1), x2: x2.toFixed(1), y2: y2.toFixed(1), "data-tone": tone, "data-stroke-only": "true", "stroke-width": "1.5" })
    } else if (shape === "rect") {
      const rw = clamp(num(s.w) ?? 20, 0, w)
      const rh = clamp(num(s.h) ?? 20, 0, h)
      addSvg(doc, svg, "rect", { x: x.toFixed(1), y: y.toFixed(1), width: rw.toFixed(1), height: rh.toFixed(1), rx: "4", "data-tone": tone, "stroke-width": "1.5" })
    } else if (shape === "arc") {
      const r = clamp(num(s.r) ?? 20, 1, maxR)
      const from = clamp(num(s.from) ?? 0, -360, 360)
      const to = clamp(num(s.to) ?? 90, -360, 360)
      addSvg(doc, svg, "path", { d: arcPath(x, y, r, from, to), "data-tone": tone, "data-stroke-only": "true", "stroke-width": "1.8", "stroke-linecap": "round" })
    } else if (shape === "label") {
      addSvg(doc, svg, "text", { x: x.toFixed(1), y: y.toFixed(1), "data-tone": tone, "font-size": "11" }, str(s.text))
    }
  }
  return null
}

// ---------------------------------------------------------------- sandbox document builder

function buildSandboxTokenCss(doc: Document, host: HTMLElement): string {
  const computed = typeof doc.defaultView?.getComputedStyle === "function" ? doc.defaultView.getComputedStyle(host) : null
  const decls: string[] = []
  for (const [name, fallback] of SANDBOX_TOKENS) {
    const read = computed ? computed.getPropertyValue(name).trim() : ""
    decls.push(`${name}:${isSafeCssValue(read) ? read : fallback};`)
  }
  return `:root{${decls.join("")}}${SANDBOX_BASE_CSS}`
}

/** Every element around `el`, also outside of a shadow root. */
function ancestorsOf(el: Element): Element[] {
  const found: Element[] = []
  for (let up: Node | null = el.parentNode; up; up = up.parentNode ?? (up as ShadowRoot).host ?? null) if (up.nodeType === 1) found.push(up as Element)
  return found
}
/** Each new document loads the frame again, so changes that follow each other share one. */
const SANDBOX_WAIT_MS = 100

function buildSandboxSrcdoc(html: string, css: string): string {
  const bounded = html.length > MAX_SANDBOX_HTML ? html.slice(0, MAX_SANDBOX_HTML) : html
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">` +
    `<style>${css}</style></head><body>${bounded}</body></html>`
  )
}

// ---------------------------------------------------------------- main primitive factory

function register(instance: PrimitiveInstance, hooks: PrimitiveHooks): PrimitiveInstance {
  hookMap.set(instance, hooks)
  return instance
}

function resolveTabEntries(view: SurfaceView, tabsNodeId: string): Array<Readonly<{ id: string; value: string; label: string }>> {
  const out: Array<Readonly<{ id: string; value: string; label: string }>> = []
  for (const cid of view.getChildIds(tabsNodeId)) {
    const ch = view.getNode(cid)
    if (!ch || ch.type !== "tab" || ch.degraded || ch.props.hidden === true) continue
    out.push({ id: cid, value: str(ch.props.value) || cid, label: str(ch.props.label) || cid })
  }
  return out
}

function resolveSelectedTabId(tabsNode: ViewNode, entries: readonly Readonly<{ id: string; value: string; label: string }>[]): string | null {
  if (entries.length === 0) return null
  const raw = valOf(tabsNode, "selected")
  const desired = raw != null ? fmt(raw) : ""
  if (desired) {
    const match = entries.find((e) => e.value === desired || e.id === desired)
    if (match) return match.id
  }
  return entries[0].id
}

export function renderPrimitive(node: ViewNode, tools: PrimitiveTools): PrimitiveInstance | null {
  const doc = tools.document
  const h = makeH(doc)

  switch (node.type) {
    case "card": {
      const el = h("section")
      const slot = h("div", { "data-slot": "true" })
      el.appendChild(slot)
      let headerEl: HTMLElement | null = null
      let titleEl: HTMLElement | null = null
      let subEl: HTMLElement | null = null
      let footerEl: HTMLElement | null = null

      const update = (n: ViewNode) => {
        const p = n.props
        const tone = CARD_TONES.has(str(p.tone)) ? str(p.tone) : "neutral"
        const title = str(p.title)
        const subtitle = str(p.subtitle)
        const footer = str(p.footer)
        setAttr(el, "data-tone", tone)

        if (title || subtitle) {
          if (!headerEl) {
            headerEl = h("div", { "data-part": "header" })
            el.insertBefore(headerEl, slot)
          }
          titleEl = syncOpt(doc, headerEl, titleEl, title, "div", { id: tools.id("title"), "data-part": "title" }, subEl)
          subEl = syncOpt(doc, headerEl, subEl, subtitle, "p", { "data-part": "subtitle" })
        } else if (headerEl) {
          detach(headerEl)
          headerEl = titleEl = subEl = null
        }

        setAttr(el, "aria-labelledby", titleEl ? tools.id("title") : null)
        footerEl = syncOpt(doc, el, footerEl, footer, "div", { "data-part": "footer" })
      }
      update(node)
      return register({ type: "card", element: el, slot }, { update })
    }

    case "metric": {
      const el = h("div")
      const labelEl = h("div", { "data-part": "label" })
      const valRow = h("div", { "data-part": "value-row" })
      const valEl = h("span", { "data-part": "value" })
      valRow.appendChild(valEl)
      append(el, labelEl, valRow)
      let unitEl: HTMLElement | null = null
      let deltaEl: HTMLElement | null = null
      let capEl: HTMLElement | null = null

      const update = (n: ViewNode) => {
        const p = n.props
        const tone = CARD_TONES.has(str(p.tone)) ? str(p.tone) : "neutral"
        setAttr(el, "data-tone", tone)
        setText(labelEl, str(p.label))
        setText(valEl, fmt(p.value))
        unitEl = syncOpt(doc, valRow, unitEl, str(p.unit), "span", { "data-part": "unit" })
        setAttr(valRow, "data-tight", isTight(str(p.unit)) ? "true" : null)
        const deltaText = typeof p.delta === "number" && Number.isFinite(p.delta) ? String(p.delta) : str(p.delta)
        deltaEl = syncOpt(doc, el, deltaEl, deltaText, "span", { "data-part": "delta" }, capEl)
        capEl = syncOpt(doc, el, capEl, str(p.caption), "p", { "data-part": "caption" })
      }
      update(node)
      return register({ type: "metric", element: el }, { update })
    }

    case "badge": {
      const el = h("span")
      const update = (n: ViewNode) => {
        const tone = BADGE_TONES.has(str(n.props.tone)) ? str(n.props.tone) : "neutral"
        setAttr(el, "data-tone", tone)
        setText(el, str(n.props.text))
      }
      update(node)
      return register({ type: "badge", element: el }, { update })
    }

    case "tabs": {
      const wrap = h("div")
      const tablist = h("div", { role: "tablist", "data-part": "tablist" })
      const slot = h("div", { "data-slot": "true" })
      append(wrap, tablist, slot)
      const desc = tools.described(wrap)
      let curNode = node
      const lastActive = new Map<string, boolean>()

      const activate = (value: string) => {
        if (isOff(curNode)) return
        if (tools.setInput(value) && curNode.action) tools.act()
      }

      tools.listen(tablist, "click", (ev) => {
        const t = ev.target as HTMLElement | null
        if (!t || t.getAttribute("role") !== "tab") return
        const val = t.getAttribute("data-tab-value")
        if (val !== null) activate(val)
      })

      tools.listen(tablist, "keydown", (ev) => {
        const ke = ev as KeyboardEvent
        const key = ke.key
        if (key !== "ArrowRight" && key !== "ArrowLeft" && key !== "Home" && key !== "End") return
        const buttons = [...tablist.children].filter((c) => c.getAttribute("role") === "tab") as HTMLButtonElement[]
        if (buttons.length === 0) return
        const curIdx = Math.max(0, buttons.indexOf(ke.target as HTMLButtonElement))
        const isRtl = wrap.getAttribute("dir") === "rtl" || doc.documentElement?.getAttribute("dir") === "rtl"
        let nextIdx = curIdx
        if (key === "Home") nextIdx = 0
        else if (key === "End") nextIdx = buttons.length - 1
        else if (key === "ArrowRight") nextIdx = (curIdx + (isRtl ? -1 : 1) + buttons.length) % buttons.length
        else if (key === "ArrowLeft") nextIdx = (curIdx + (isRtl ? 1 : -1) + buttons.length) % buttons.length
        ke.preventDefault?.()
        const target = buttons[nextIdx]
        target.focus()
        const val = target.getAttribute("data-tab-value")
        if (val !== null) activate(val)
      })

      const update = (n: ViewNode) => {
        curNode = n
        const lbl = str(n.props.label)
        setAttr(tablist, "aria-label", lbl || null)
        const off = isOff(n)
        const entries = resolveTabEntries(tools.view, node.id)
        const selectedId = resolveSelectedTabId(n, entries)

        // Reuse existing buttons by index to preserve focus during streaming updates
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i]
          let btn = tablist.children[i] as HTMLButtonElement | undefined
          if (!btn || btn.tagName !== "BUTTON") {
            btn = h("button", { type: "button", role: "tab" }) as HTMLButtonElement
            tablist.appendChild(btn)
          }
          const isSel = entry.id === selectedId
          setText(btn, entry.label)
          setBool(btn, "disabled", off)
          setAttrs(btn, {
            id: tools.id(`tab-${entry.id}`),
            "aria-selected": isSel ? "true" : "false",
            "aria-controls": tools.id(`panel-${entry.id}`),
            tabindex: isSel ? "0" : "-1",
            "data-tab-value": entry.value,
            "data-tab-node": entry.id,
          })
        }
        trimEl(tablist, entries.length)

        // Refresh only child tabs whose active state changed (breaks cycles cleanly)
        const seen = new Set<string>()
        for (const entry of entries) {
          seen.add(entry.id)
          const active = entry.id === selectedId
          if (lastActive.get(entry.id) !== active) {
            lastActive.set(entry.id, active)
            tools.refresh(entry.id)
          }
        }
        for (const oldId of [...lastActive.keys()]) {
          if (!seen.has(oldId)) lastActive.delete(oldId)
        }

        desc.sync(tablist, n)
      }

      update(node)
      return register(
        { type: "tabs", element: wrap, slot },
        { update, sync: () => update(curNode), reveal: desc.reveal, press: desc.press, dispose: desc.dispose },
      )
    }

    case "tab": {
      const wrap = h("div", { "data-part": "tab-host" })
      const panel = h("div", { role: "tabpanel", "data-slot": "true" })
      wrap.appendChild(panel)
      let curNode = node
      let lastParentId: string | undefined = tools.view.getParentId(node.id)
      let lastLabel = str(node.props.label)
      let lastValue = str(node.props.value) || node.id

      const syncPanel = () => {
        const pid = tools.view.getParentId(node.id)
        if (pid) lastParentId = pid
        const pNode = pid ? tools.view.getNode(pid) : undefined
        if (pNode?.type === "tabs" && pid) {
          const entries = resolveTabEntries(tools.view, pid)
          const selectedId = resolveSelectedTabId(pNode, entries)
          const isSel = selectedId === node.id
          setBool(panel, "hidden", !isSel)
          setAttr(wrap, "data-selected", isSel ? "true" : null)
          const emptyId = tools.id("")
          const suffix = `${node.id}-`
          const basePrefix = emptyId.endsWith(suffix) ? emptyId.slice(0, -suffix.length) : ""
          const parentPrefix = `${basePrefix}${pid}-`
          setAttrs(panel, {
            id: `${parentPrefix}panel-${node.id}`,
            "aria-labelledby": `${parentPrefix}tab-${node.id}`,
          })
        } else {
          setBool(panel, "hidden", false)
          setAttr(wrap, "data-selected", null)
          setAttrs(panel, { id: tools.id("panel"), "aria-labelledby": null })
        }
      }

      const update = (n: ViewNode) => {
        curNode = n
        const nextLabel = str(n.props.label)
        const nextValue = str(n.props.value) || n.id
        const metaChanged = nextLabel !== lastLabel || nextValue !== lastValue
        lastLabel = nextLabel
        lastValue = nextValue
        syncPanel()
        if (metaChanged) {
          const pid = tools.view.getParentId(node.id) ?? lastParentId
          if (pid) tools.refresh(pid)
        }
      }

      const sync = () => {
        const pid = tools.view.getParentId(node.id)
        if (pid) {
          lastParentId = pid
          tools.refresh(pid)
        }
        syncPanel()
      }

      const dispose = () => {
        if (lastParentId) tools.refresh(lastParentId)
      }

      update(node)
      return register({ type: "tab", element: wrap, slot: panel }, { update, sync, dispose })
    }

    case "slider": {
      const wrap = h("div")
      const header = h("div", { "data-part": "header" })
      const cid = tools.id("control")
      const labelEl = h("label", { for: cid, "data-part": "label" })
      const outputEl = h("output", { for: cid, id: tools.id("output"), "data-part": "value" })
      const inp = h("input", { type: "range", id: cid, "data-field-control": "true" }) as HTMLInputElement
      append(header, labelEl, outputEl)
      append(wrap, header, inp)
      const desc = tools.described(wrap)

      let curNode = node
      let dragging = false
      let deferredNode: ViewNode | null = null

      const applyNode = (n: ViewNode) => {
        curNode = n
        const p = n.props
        const unit = str(p.unit)
        const min = num(p.min) ?? 0
        const rawMax = num(p.max) ?? 100
        const max = rawMax < min ? min : rawMax
        const rawStep = num(p.step)
        const step = rawStep !== undefined && rawStep > 0 ? rawStep : 1

        setText(labelEl, str(p.label))
        setBool(inp, "disabled", isOff(n))
        setAttrs(inp, { min: String(min), max: String(max), step: String(step) })

        const rawVal = valOf(n, "value")
        const parsed = parseFiniteNumber(rawVal)
        const desiredNum = parsed !== undefined ? clamp(parsed, min, max) : min
        const desiredStr = String(desiredNum)
        if (inp.value !== desiredStr) inp.value = desiredStr

        const readout = formatReadout(desiredStr, unit)
        setText(outputEl, readout)
        setAttr(inp, "aria-valuetext", unit ? readout : null)
        desc.sync(inp, n)
      }

      const endDrag = () => {
        if (!dragging) return
        dragging = false
        if (deferredNode) {
          const next = tools.view.getNode(node.id) ?? deferredNode
          deferredNode = null
          applyNode(next)
        }
      }

      for (const ev of ["pointerdown", "mousedown", "touchstart"]) {
        tools.listen(inp, ev, () => { dragging = true })
      }
      for (const ev of ["pointerup", "pointercancel", "mouseup", "touchend", "blur"]) {
        tools.listen(inp, ev, endDrag)
      }

      tools.listen(inp, "input", () => {
        const unit = str(curNode.props.unit)
        const readout = formatReadout(inp.value, unit)
        setText(outputEl, readout)
        setAttr(inp, "aria-valuetext", unit ? readout : null)
        tools.setInput(inp.value)
      })

      tools.listen(inp, "change", () => {
        endDrag()
        if (curNode.action) tools.act()
      })

      const update = (n: ViewNode) => {
        if (dragging) {
          deferredNode = n
          setText(labelEl, str(n.props.label))
          desc.sync(inp, n)
          return
        }
        applyNode(n)
      }

      applyNode(node)
      return register(
        { type: "slider", element: wrap },
        { update, reveal: desc.reveal, press: desc.press, dispose: desc.dispose },
      )
    }

    case "stepper": {
      const wrap = h("div")
      const cid = tools.id("control")
      const labelEl = h("label", { for: cid, "data-part": "label" })
      const controls = h("div", { "data-part": "controls" })
      const decBtn = h("button", { type: "button", "data-part": "dec" }, "−") as HTMLButtonElement
      const inp = h("input", { type: "text", id: cid, inputmode: "decimal", "data-field-control": "true" }) as HTMLInputElement
      const incBtn = h("button", { type: "button", "data-part": "inc" }, "+") as HTMLButtonElement
      append(controls, decBtn, inp, incBtn)
      append(wrap, labelEl, controls)
      const desc = tools.described(wrap)
      let unitEl: HTMLElement | null = null
      let curNode = node

      const stepBy = (dir: -1 | 1) => {
        if (isOff(curNode)) return
        const p = curNode.props
        const rawStep = num(p.step)
        const step = rawStep !== undefined && rawStep > 0 ? rawStep : 1
        const min = num(p.min)
        const max = num(p.max)
        const current = parseFiniteNumber(valOf(curNode, "value")) ?? parseFiniteNumber(inp.value) ?? min ?? 0
        let next = roundStep(current + dir * step, step)
        if (min !== undefined && next < min) next = min
        if (max !== undefined && next > max) next = max
        if (tools.setInput(String(next)) && curNode.action) tools.act()
      }

      tools.listen(decBtn, "click", () => stepBy(-1))
      tools.listen(incBtn, "click", () => stepBy(1))
      tools.listen(inp, "input", () => { tools.setInput(toNumberText(inp.value)) })
      tools.listen(inp, "change", () => { if (curNode.action) tools.act() })
      tools.listen(inp, "keydown", (ev) => {
        const ke = ev as KeyboardEvent
        if (ke.key === "ArrowUp") { ke.preventDefault?.(); stepBy(1) }
        else if (ke.key === "ArrowDown") { ke.preventDefault?.(); stepBy(-1) }
      })

      const update = (n: ViewNode) => {
        curNode = n
        const p = n.props
        const lbl = str(p.label)
        const min = num(p.min)
        const max = num(p.max)
        const off = isOff(n)

        setText(labelEl, lbl)
        setAttrs(decBtn, { "aria-label": lbl ? `Decrease ${lbl}` : "Decrease" })
        setAttrs(incBtn, { "aria-label": lbl ? `Increase ${lbl}` : "Increase" })
        setBool(inp, "disabled", off)
        setAttr(inp, "inputmode", min !== undefined && min >= 0 ? "decimal" : null)

        const rawVal = valOf(n, "value")
        const desired = fmt(rawVal)
        const focused = doc.activeElement === inp
        if (inp.value !== desired) {
          const sel = focused ? readSel(inp) : null
          inp.value = desired
          if (focused) restoreSel(inp, sel)
        }

        const curNum = parseFiniteNumber(rawVal)
        setBool(decBtn, "disabled", off || (min !== undefined && curNum !== undefined && curNum <= min))
        setBool(incBtn, "disabled", off || (max !== undefined && curNum !== undefined && curNum >= max))

        unitEl = syncOpt(doc, controls, unitEl, str(p.unit), "span", { "data-part": "unit" }, incBtn)
        desc.sync(inp, n)
      }

      update(node)
      return register(
        { type: "stepper", element: wrap },
        { update, reveal: desc.reveal, press: desc.press, dispose: desc.dispose },
      )
    }

    case "diff": {
      const wrap = h("div")
      const header = h("div", { "data-part": "header" })
      const legend = h("div", { "data-part": "legend" })
      const remLeg = h("span", { "data-diff": "removed" })
      const addLeg = h("span", { "data-diff": "added" })
      append(legend, remLeg, addLeg)
      header.appendChild(legend)
      const body = h("div", { "data-part": "body" })
      append(wrap, header, body)
      let labelEl: HTMLElement | null = null
      let lastKey = ""

      const update = (n: ViewNode) => {
        const p = n.props
        const before = str(p.before)
        const after = str(p.after)
        const kind = str(p.kind) === "lines" ? "lines" : "words"
        const lbl = str(p.label)
        setAttr(wrap, "data-kind", kind)
        labelEl = syncOpt(doc, header, labelEl, lbl, "div", { "data-part": "label" }, legend)
        setText(remLeg, str(p.beforeLabel, "Removed"))
        setText(addLeg, str(p.afterLabel, "Added"))

        const key = `${kind}\0${before.length}:${before}\0${after.length}:${after}`
        if (key === lastKey) return
        lastKey = key

        const runs = computeDiffRuns(before, after, kind)
        trimEl(body, 0)
        for (const run of runs) {
          if (run.kind === "equal") {
            const sp = h("span", { "data-diff": "equal" }, run.text)
            body.appendChild(sp)
          } else if (run.kind === "removed") {
            body.appendChild(h("del", { "data-diff": "removed" }, run.text))
          } else {
            body.appendChild(h("ins", { "data-diff": "added" }, run.text))
          }
        }
      }

      update(node)
      return register({ type: "diff", element: wrap }, { update })
    }

    case "timeline": {
      const wrap = h("section", { "aria-labelledby": tools.id("title") })
      const titleEl = h("div", { id: tools.id("title"), "data-part": "label" })
      const listEl = h("ol", { "data-part": "list" })
      append(wrap, titleEl, listEl)
      let limitEl: HTMLElement | null = null

      const update = (n: ViewNode) => {
        const p = n.props
        setText(titleEl, str(p.label))
        const rawItems = Array.isArray(p.items) ? p.items : []
        const over = rawItems.length > MAX_TIMELINE_ITEMS
        setAttr(wrap, "data-limit-exceeded", over ? "true" : null)
        setBool(listEl, "hidden", over)
        if (over) {
          trimEl(listEl, 0)
          limitEl = syncOpt(doc, wrap, limitEl, `Exceeds limit (${MAX_TIMELINE_ITEMS} items).`, "p", { "data-part": "limit" })
          return
        }
        detach(limitEl)
        limitEl = null

        let count = 0
        for (let i = 0; i < rawItems.length; i++) {
          const item = rawItems[i]
          if (!item || typeof item !== "object" || Array.isArray(item)) continue
          const obj = item as JsonObject
          const itemLabel = str(obj.label)
          if (!itemLabel) continue

          let li = listEl.children[count] as HTMLElement | undefined
          if (!li) {
            li = h("li")
            const marker = h("span", { "data-part": "marker", "aria-hidden": "true" })
            const content = h("div", { "data-part": "content" })
            const row = h("div", { "data-part": "row" })
            const lblSpan = h("span", { "data-part": "item-label" })
            const meta = h("span", { "data-part": "meta" })
            append(row, lblSpan, meta)
            content.appendChild(row)
            append(li, marker, content)
            listEl.appendChild(li)
          }

          const rawStatus = str(obj.status)
          const status = Object.hasOwn(TIMELINE_STATUS, rawStatus) ? rawStatus : "waiting"
          setAttr(li, "data-status", status)

          const content = li.children[1] as HTMLElement
          const row = content.children[0] as HTMLElement
          const lblSpan = row.children[0] as HTMLElement
          const meta = row.children[1] as HTMLElement
          setText(lblSpan, itemLabel)

          const statusText = Object.hasOwn(TIMELINE_STATUS, rawStatus) ? TIMELINE_STATUS[rawStatus] : ""
          const timeText = str(obj.time)
          let stEl = meta.children[0]?.getAttribute("data-part") === "status" ? (meta.children[0] as HTMLElement) : null
          let tmEl =
            (meta.children[1]?.getAttribute("data-part") === "time"
              ? meta.children[1]
              : meta.children[0]?.getAttribute("data-part") === "time"
                ? meta.children[0]
                : null) as HTMLElement | null
          stEl = syncOpt(doc, meta, stEl, statusText, "span", { "data-part": "status" }, tmEl)
          tmEl = syncOpt(doc, meta, tmEl, timeText, "time", { "data-part": "time" })

          const detailCur = content.children[1]?.getAttribute("data-part") === "detail" ? (content.children[1] as HTMLElement) : null
          syncOpt(doc, content, detailCur, str(obj.detail), "p", { "data-part": "detail" })
          count++
        }
        trimEl(listEl, count)
      }

      update(node)
      return register({ type: "timeline", element: wrap }, { update })
    }

    case "markdown": {
      const wrap = h("div")
      let lastText = "\0"
      const update = (n: ViewNode) => {
        const next = str(n.props.text)
        if (next === lastText) return
        lastText = next
        renderMarkdown(doc, wrap, next)
      }
      update(node)
      return register({ type: "markdown", element: wrap }, { update })
    }

    case "diagram": {
      const fig = h("figure")
      const caption = h("figcaption", { id: tools.id("title") })
      fig.appendChild(caption)
      const svg = addSvg(doc, fig, "svg", { role: "img", "aria-labelledby": tools.id("title"), "data-part": "drawing" }) as HTMLElement
      let limitEl: HTMLElement | null = null
      let lastKey = ""

      const update = (n: ViewNode) => {
        const p = n.props
        const lbl = str(p.label)
        const kind = str(p.kind, "bar")
        const w = Math.trunc(clamp(num(p.width) ?? 320, 40, 1000))
        const hVal = Math.trunc(clamp(num(p.height) ?? 180, 40, 1000))
        const unit = str(p.unit)
        const valuesObj = (p.values && typeof p.values === "object" && !Array.isArray(p.values) ? p.values : {}) as JsonObject
        const shapesList = Array.isArray(p.shapes) ? p.shapes : []

        setText(caption, lbl)
        setAttr(fig, "data-kind", kind)

        // O(1) limit short-circuit before JSON serialization (RT-22: 1,000,000 shapes under 10 ms)
        if (kind === "shapes" && shapesList.length > MAX_DIAGRAM_SHAPES) {
          setAttr(fig, "data-limit-exceeded", "true")
          setBool(svg, "hidden", true)
          trimEl(svg, 0)
          limitEl = syncOpt(doc, fig, limitEl, `Exceeds limit (${MAX_DIAGRAM_SHAPES} shapes).`, "p", { "data-part": "limit" })
          lastKey = ""
          return
        }
        if (kind === "bar" && Object.keys(valuesObj).length > MAX_DIAGRAM_BARS) {
          setAttr(fig, "data-limit-exceeded", "true")
          setBool(svg, "hidden", true)
          trimEl(svg, 0)
          limitEl = syncOpt(doc, fig, limitEl, `Exceeds limit (${MAX_DIAGRAM_BARS} bars).`, "p", { "data-part": "limit" })
          lastKey = ""
          return
        }

        const key = JSON.stringify([kind, w, hVal, unit, valuesObj, shapesList])
        if (key === lastKey) return
        lastKey = key

        const limitMsg = renderDiagramSvg(doc, svg, kind, w, hVal, valuesObj, shapesList, unit)
        if (limitMsg) {
          setAttr(fig, "data-limit-exceeded", "true")
          setBool(svg, "hidden", true)
          trimEl(svg, 0)
          limitEl = syncOpt(doc, fig, limitEl, limitMsg, "p", { "data-part": "limit" })
        } else {
          setAttr(fig, "data-limit-exceeded", null)
          setBool(svg, "hidden", false)
          detach(limitEl)
          limitEl = null
        }
      }

      update(node)
      return register({ type: "diagram", element: fig }, { update })
    }

    case "sandbox": {
      const fig = h("figure")
      const caption = h("figcaption")
      fig.appendChild(caption)

      if (!tools.allowSandbox) {
        setAttr(fig, "data-sandbox", "disabled")
        const notice = h("p", { "data-part": "notice" }, "Sandbox is disabled by the host.")
        fig.appendChild(notice)
        const update = (n: ViewNode) => {
          setText(caption, str(n.props.label))
        }
        update(node)
        return register({ type: "sandbox", element: fig }, { update })
      }

      setAttr(fig, "data-sandbox", "enabled")
      const frame = h("iframe", {
        sandbox: "",
        inert: "",
        referrerpolicy: "no-referrer",
      }) as HTMLIFrameElement
      fig.appendChild(frame)
      const win = doc.defaultView
      let html = str(node.props.html), last = "", timer = 0, ended = false, watching = false
      let theme: MutationObserver | undefined, size: ResizeObserver | undefined

      const draw = () => {
        timer = 0
        if (ended) return
        watch()
        const next = buildSandboxSrcdoc(html, buildSandboxTokenCss(doc, fig))
        if (next === last) return
        last = next
        if ("srcdoc" in frame) frame.srcdoc = next
        else setAttr(frame, "srcdoc", next)
      }
      // A frame does not get the custom properties of the page, so it is written again when they can have changed.
      const watch = () => {
        if (watching || !win || !fig.isConnected) return
        watching = true
        size?.disconnect()
        if (typeof win.MutationObserver === "function") {
          theme = new win.MutationObserver(draw)
          for (const el of ancestorsOf(fig)) theme.observe(el, { attributes: true })
        }
        if (typeof win.matchMedia === "function") tools.listen(win.matchMedia("(prefers-color-scheme: dark)"), "change", draw)
      }

      const update = (n: ViewNode) => {
        const p = n.props
        const lbl = str(p.label)
        const height = Math.trunc(clamp(num(p.height) ?? 240, 40, 1200))
        setText(caption, lbl)
        setAttrs(frame, { title: lbl || "Sandboxed preview", height: String(height) })
        if (str(p.html) === html) return
        html = str(p.html)
        if (typeof win?.setTimeout !== "function") draw()
        else timer ||= win.setTimeout(draw, SANDBOX_WAIT_MS)
      }

      update(node)
      // An element outside of the document has no custom properties. The mount puts it there in this same task, or its host does it later.
      if (fig.isConnected === false) {
        queueMicrotask(draw)
        if (typeof win?.ResizeObserver === "function") {
          size = new win.ResizeObserver(() => { if (fig.isConnected) draw() })
          size.observe(fig)
        }
      } else draw()
      return register({ type: "sandbox", element: fig }, {
        update,
        dispose() {
          ended = true
          if (timer) win!.clearTimeout(timer)
          theme?.disconnect()
          size?.disconnect()
        },
      })
    }

    default:
      return null
  }
}

/** Adapt registered hooks to the same lifecycle as the core controls. */
export function renderBuiltIn(node: ViewNode, tools: PrimitiveTools) {
  const instance = renderPrimitive(node, tools)
  if (!instance) return null
  const hooks = hookMap.get(instance)!
  return { ...instance, ...hooks, syncRow: hooks.sync }
}

export const mountPrimitive = renderPrimitive

export function updatePrimitive(instance: PrimitiveInstance, node: ViewNode): void {
  hookMap.get(instance)?.update(node)
}

export function syncPrimitive(instance: PrimitiveInstance): void {
  hookMap.get(instance)?.sync?.()
}

export function revealPrimitive(instance: PrimitiveInstance): void {
  hookMap.get(instance)?.reveal?.()
}

export function pressPrimitive(instance: PrimitiveInstance): void {
  hookMap.get(instance)?.press?.()
}

export function disposePrimitive(instance: PrimitiveInstance): void {
  hookMap.get(instance)?.dispose?.()
}
