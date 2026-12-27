// A closed language of arithmetic over plain data: a Pratt parser and a tree walker. It has no access to objects of the page, to functions,
// to time, to chance or to a locale, so the result depends on the scope alone. Every loop has a limit, and nothing throws.
import type { Json, JsonObject, Scalar } from "./surface-types.ts"

export type { Scalar } from "./surface-types.ts"
export type ExprCode = "syntax" | "too_long" | "too_deep" | "too_many_nodes" | "unknown_function" | "forbidden_name"
/** Frozen plain data. Its shape is not part of the contract. */
export type Expr = { readonly source: string; readonly reads: readonly string[] }
export type ParseExprResult =
  | Readonly<{ ok: true; expr: Expr }>
  | Readonly<{ ok: false; code: ExprCode; at: number; message: string }>
export type EvalResult =
  | Readonly<{ ok: true; value: Json; steps: number }>
  | Readonly<{ ok: false; code: "budget" | "type" | "not_finite" | "missing" }>

export const EXPR_LIMITS: Readonly<{ maxLength: 2048; maxNodes: 256; maxDepth: 32; maxSteps: 1000; maxText: 4096 }> =
  Object.freeze({ maxLength: 2048, maxNodes: 256, maxDepth: 32, maxSteps: 1000, maxText: 4096 })
/** Data in an attribute, such as the rows of a table, is longer than an expression in it. */
const DATA_LIMITS = { maxLength: 65_536, maxNodes: 20_000, maxDepth: 32 }

/** [kind, ...parts]. Plain lists, so a tree is JSON. */
export type Node =
  | readonly ["value", Scalar]
  | readonly ["name", string]
  | readonly ["get", Node, string]
  | readonly ["not" | "minus", Node]
  | readonly ["if", Node, Node, Node]
  | readonly ["call", string, readonly Node[]]
  | readonly ["join", readonly Node[]]
  | readonly ["list", readonly Node[]]
  | readonly ["map", readonly (readonly [string, Node])[]]
  | readonly [Operator, Node, Node]
type Operator = "??" | "||" | "&&" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "+" | "-" | "*" | "/" | "%"
type Program = Expr & { readonly node: Node }
export const nodeOf = (expr: Expr): Node => (expr as Program).node

const POWER: Readonly<Record<string, number>> = {
  "??": 2, "||": 3, "&&": 4, "==": 5, "!=": 5, "===": 5, "!==": 5, "<": 6, "<=": 6, ">": 6, ">=": 6, "+": 7, "-": 7, "*": 8, "/": 8, "%": 8,
}
const FORBIDDEN = new Set(["__proto__", "prototype", "constructor"])
export const isForbidden = (name: string): boolean => FORBIDDEN.has(name)
/** Words that start another kind of program. They are refused instead of read as names. */
const RESERVED = new Set(["this", "new", "function", "typeof", "void", "delete", "in", "instanceof", "import", "class", "return", "var", "let", "const", "await", "yield", "throw", "super"])

const isNameStart = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95
const isDigit = (c: number): boolean => c >= 48 && c <= 57

class Refusal {
  readonly code: ExprCode
  readonly at: number
  readonly message: string
  constructor(code: ExprCode, at: number, message: string) {
    this.code = code
    this.at = at
    this.message = message
  }
}

class Parser {
  readonly reads = new Set<string>()
  private at: number
  private readonly end: number
  private count = 0
  private readonly text: string
  private readonly data: boolean
  private readonly maxNodes: number

  /** Reads `text` from `at` to `end`. `data`: lists and objects are allowed where a value of an attribute has them. */
  constructor(text: string, at: number, end: number, data: boolean, count = 0) {
    this.text = text
    this.at = at
    this.end = end
    this.data = data
    this.count = count
    this.maxNodes = data ? DATA_LIMITS.maxNodes : EXPR_LIMITS.maxNodes
  }
  get used(): number { return this.count }

  whole(): Node {
    const node = this.data ? this.value(1) : this.expression(0, 1)
    this.space()
    return this.at < this.end ? this.refuse("syntax", "The expression goes on after its end. Join the parts with an operator.") : node
  }

  /** `$name(value, …)`, or a list of such calls. */
  calls(): Call[] {
    const calls: Call[] = [], many = this.take("[")
    do {
      this.space()
      if (many && this.code() === 93) break
      const at = this.at, name = this.word(true), args: Node[] = []
      if (name[0] !== "$") this.refuse("unknown_function", `"${name}" changes nothing. Use $set, $inc, $dec, $toggle or $select.`, at)
      this.expect("(")
      while (!this.take(")")) {
        args.push(this.value(1))
        if (!this.take(",")) { this.expect(")"); break }
      }
      calls.push({ name, args })
    } while (many && this.take(","))
    if (many) this.expect("]")
    this.take(";")
    this.space()
    return this.at < this.end ? this.refuse("syntax", "Only one call, or a list of calls, can stand here.") : calls
  }

  private refuse(code: ExprCode, message: string, at = this.at): never { throw new Refusal(code, at, message) }
  private make<T extends Node>(node: T): T {
    if (++this.count > this.maxNodes) this.refuse("too_many_nodes", `The expression has more than ${this.maxNodes} parts. Split it into derived state.`)
    return node
  }
  private code(offset = 0): number { return this.at + offset < this.end ? this.text.charCodeAt(this.at + offset) : -1 }
  private space(): void {
    for (let c = this.code(); c === 32 || c === 9 || c === 10 || c === 13 || c === 160; c = this.code()) this.at++
  }
  private take(text: string): boolean {
    this.space()
    if (this.at + text.length > this.end || !this.text.startsWith(text, this.at)) return false
    this.at += text.length
    return true
  }
  private expect(text: string): void {
    if (!this.take(text)) this.refuse("syntax", `"${text}" is missing.`)
  }
  private deeper(depth: number): number {
    return depth >= EXPR_LIMITS.maxDepth ? this.refuse("too_deep", `The expression has more than ${EXPR_LIMITS.maxDepth} levels. Split it into derived state.`) : depth + 1
  }

  /** A list or an object of an attribute. Anything else in it is an expression with its own limit of parts. */
  value(depth: number): Node {
    this.space()
    const c = this.code()
    if (c === 91) {
      this.at++
      const items: Node[] = []
      while (!this.take("]")) {
        items.push(this.value(this.deeper(depth)))
        if (!this.take(",")) { this.expect("]"); break }
      }
      return this.make(["list", items])
    }
    if (c === 123) {
      this.at++
      const fields: [string, Node][] = []
      while (!this.take("}")) {
        this.space()
        const at = this.at, quote = this.code(), key = quote === 34 || quote === 39 ? this.string(quote) : isDigit(quote) ? String(this.number()) : this.word(true)
        if (isForbidden(key)) this.refuse("forbidden_name", `"${key}" cannot be a key. Use another name.`, at)
        if (this.take(":")) fields.push([key, this.value(this.deeper(depth))])
        else {
          if (quote === 34 || quote === 39 || isDigit(quote) || key[0] === "$") this.refuse("syntax", `":" is missing after "${key.slice(0, 40)}".`)
          this.reads.add(key)
          fields.push([key, this.make(["name", key])])
        }
        if (!this.take(",")) { this.expect("}"); break }
      }
      return this.make(["map", fields])
    }
    const inner = new Parser(this.text, this.at, this.end, false)
    const node = inner.expression(0, depth)
    this.at = inner.at
    this.count += inner.count
    if (this.count > this.maxNodes) this.refuse("too_many_nodes", `The value has more than ${this.maxNodes} parts. Send it as events.`)
    for (const name of inner.reads) this.reads.add(name)
    return node
  }

  private expression(power: number, depth: number): Node {
    let left = this.unary(depth)
    for (;;) {
      this.space()
      if (this.code() === 63 && this.code(1) !== 63) {
        if (power > 1) return left
        this.at++
        const next = this.deeper(depth), yes = this.expression(0, next)
        this.expect(":")
        left = this.make(["if", left, yes, this.expression(0, next)])
        continue
      }
      const operator = this.operator()
      if (!operator || POWER[operator] <= power) return left
      this.at += operator.length
      const right = this.expression(POWER[operator], this.deeper(depth))
      left = this.make([operator === "===" ? "==" : operator === "!==" ? "!=" : operator as Operator, left, right])
    }
  }
  private operator(): string | undefined {
    for (let length = 3; length; length--) {
      const text = this.text.slice(this.at, Math.min(this.at + length, this.end))
      if (text.length === length && Object.hasOwn(POWER, text)) return text
    }
    return undefined
  }

  private unary(depth: number): Node {
    this.space()
    const c = this.code()
    if (c === 33 || c === 45) {
      this.at++
      const node = this.unary(this.deeper(depth))
      return c === 45 && node[0] === "value" && typeof node[1] === "number" ? ["value", 0 - node[1]] : this.make([c === 33 ? "not" : "minus", node])
    }
    let node = this.primary(depth)
    while (this.take(".")) {
      const at = this.at, key = this.word(false)
      if (isForbidden(key)) this.refuse("forbidden_name", `"${key}" cannot be read.`, at)
      this.space()
      if (this.code() === 40) this.refuse("unknown_function", `"${key}" is no function here. Call one by its name alone, such as fixed(total, 2).`, at)
      node = this.make(["get", node, key])
    }
    return node
  }

  private primary(depth: number): Node {
    const c = this.code(), at = this.at
    if (c === 40) {
      this.at++
      const node = this.expression(0, this.deeper(depth))
      this.expect(")")
      return node
    }
    if (isDigit(c) || (c === 46 && isDigit(this.code(1)))) return this.make(["value", this.number()])
    if (c === 34 || c === 39) return this.make(["value", this.string(c)])
    if (c === 96) return this.template(depth)
    if (!isNameStart(c)) return this.refuse("syntax", c < 0 ? "A value is missing at the end." : `"${String.fromCodePoint(this.text.codePointAt(at)!)}" cannot start a value.`)
    let name = this.word(false)
    if (name === "true" || name === "false") return this.make(["value", name === "true"])
    if (name === "null" || name === "undefined") return this.make(["value", null])
    if (isForbidden(name)) this.refuse("forbidden_name", `"${name}" cannot be read.`, at)
    if (RESERVED.has(name)) this.refuse("syntax", `"${name}" is not part of this language.`, at)
    // Models write Math.round(x) from habit. The name after it still has to be in the table.
    if (name === "Math" && this.code() === 46) {
      this.at++
      name = this.word(false)
      if (isForbidden(name)) this.refuse("forbidden_name", `"${name}" cannot be read.`, at)
      this.space()
      if (this.code() !== 40) this.refuse("syntax", `"Math.${name}" is no value here.`, at)
    }
    this.space()
    if (this.code() !== 40) {
      this.reads.add(name)
      return this.make(["name", name])
    }
    if (!Object.hasOwn(FUNCTIONS, name)) this.refuse("unknown_function", `"${name.slice(0, 40)}" is no function here. Use one of ${Object.keys(FUNCTIONS).join(", ")}.`, at)
    this.at++
    const args: Node[] = []
    while (!this.take(")")) {
      args.push(this.expression(0, this.deeper(depth)))
      if (!this.take(",")) { this.expect(")"); break }
    }
    return this.make(["call", name, args])
  }

  private word(dollar: boolean): string {
    const from = this.at
    if (!isNameStart(this.code()) && !(dollar && this.code() === 36)) this.refuse("syntax", "A name is missing. It starts with a letter or _.")
    for (let c = this.code(); isNameStart(c) || isDigit(c) || (dollar && c === 36 && this.at === from); c = this.code()) this.at++
    return this.text.slice(from, this.at)
  }

  private number(): number {
    const from = this.at
    while (isDigit(this.code())) this.at++
    if (this.code() === 46 && isDigit(this.code(1))) {
      this.at++
      while (isDigit(this.code())) this.at++
    }
    const sign = this.code(1) === 43 || this.code(1) === 45 ? 2 : 1
    if ((this.code() === 101 || this.code() === 69) && isDigit(this.code(sign))) {
      this.at += sign
      while (isDigit(this.code())) this.at++
    }
    const value = Number(this.text.slice(from, this.at))
    if (!Number.isFinite(value) || isNameStart(this.code())) this.refuse("syntax", "This is not a finite number.", from)
    return value
  }

  private string(quote: number): string {
    const from = this.at
    let out = "", start = ++this.at
    for (;;) {
      const c = this.code()
      if (c < 0) this.refuse("syntax", "The text has no closing quote.", from)
      if (c === quote) break
      if (c === 92) {
        out += this.text.slice(start, this.at) + this.escape()
        start = this.at
      } else this.at++
    }
    return out + this.text.slice(start, this.at++)
  }
  /** At a backslash. */
  private escape(): string {
    const next = this.text[this.at + 1], at = this.at
    this.at += 2
    if (this.at > this.end) this.refuse("syntax", "The text ends inside an escape.", at)
    if (next === "u") {
      const digits = this.text.slice(this.at, Math.min(this.at + 4, this.end))
      if (!/^[\da-fA-F]{4}$/.test(digits)) this.refuse("syntax", "An escape needs four hexadecimal digits.", at)
      this.at += 4
      return String.fromCharCode(parseInt(digits, 16))
    }
    return next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next
  }
  private template(depth: number): Node {
    const from = this.at++, parts: Node[] = []
    let out = "", start = this.at
    const flush = () => {
      out += this.text.slice(start, this.at)
      if (out) parts.push(this.make(["value", out]))
      out = ""
    }
    for (;;) {
      const c = this.code()
      if (c < 0) this.refuse("syntax", "The text has no closing quote.", from)
      if (c === 96) break
      if (c === 92) {
        out += this.text.slice(start, this.at) + this.escape()
        start = this.at
      } else if (c === 36 && this.code(1) === 123) {
        flush()
        this.at += 2
        parts.push(this.expression(0, this.deeper(depth)))
        this.expect("}")
        start = this.at
      } else this.at++
    }
    flush()
    this.at++
    return this.make(["join", parts])
  }
}

const freeze = (node: unknown): void => {
  if (!Array.isArray(node)) return
  node.forEach(freeze)
  Object.freeze(node)
}
function attempt(source: string, max: number, read: () => { node: Node; reads: Iterable<string> }): ParseExprResult {
  if (typeof source !== "string") return { ok: false, code: "syntax", at: 0, message: "An expression is a text." }
  if (source.length > max) return { ok: false, code: "too_long", at: max, message: `The expression is longer than ${max} characters. Split it into derived state.` }
  try {
    const { node, reads } = read()
    freeze(node)
    return { ok: true, expr: Object.freeze({ source, reads: Object.freeze([...reads]), node }) as Program }
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, code: error.code, at: error.at, message: error.message }
    throw error
  }
}

export const parseExpr = (source: string): ParseExprResult => attempt(source, EXPR_LIMITS.maxLength, () => {
  const parser = new Parser(source, 0, source.length, false)
  return { node: parser.whole(), reads: parser.reads }
})
/** The value of an attribute: an expression, or a list or an object with expressions in it. */
export const parseData = (source: string): ParseExprResult => attempt(source, DATA_LIMITS.maxLength, () => {
  const parser = new Parser(source, 0, source.length, true)
  return { node: parser.whole(), reads: parser.reads }
})
/** `$inc("people", 2)`. The compiler turns it into data for `localAction`. */
export type Call = { name: string; args: readonly Node[] }
export function parseCalls(source: string): { ok: true; calls: readonly Call[] } | Extract<ParseExprResult, { ok: false }> {
  let calls: readonly Call[] = []
  const read = attempt(source, EXPR_LIMITS.maxLength, () => {
    calls = new Parser(source, 0, source.length, true).calls()
    return { node: ["value", null], reads: [] }
  })
  return read.ok ? { ok: true, calls } : read
}

/** The end of the expression that starts at `at`, right after "${": the position of its "}", or -1. Quotes and inner braces are skipped.
 * A `${` between backticks begins an expression again, with quotes of its own. */
export function closingBrace(text: string, at: number): number {
  /** How many braces were open outside of each such expression. */
  const outer: number[] = []
  let depth = 0, quote = 0
  for (let i = at; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (quote) {
      if (c === 92) i++
      else if (c === quote) quote = 0
      else if (quote === 96 && c === 36 && text.charCodeAt(i + 1) === 123) {
        outer.push(depth)
        depth = quote = 0
        i++
      }
    } else if (c === 34 || c === 39 || c === 96) quote = c
    else if (c === 123) depth++
    else if (c === 125) {
      if (depth) depth--
      else if (!outer.length) return i
      else {
        depth = outer.pop()!
        quote = 96
      }
    }
  }
  return -1
}

/** Text with `${…}` in it. Plain text gives an expression that returns it. */
export const parseTemplate = (source: string): ParseExprResult => attempt(source, DATA_LIMITS.maxLength, () => {
  const parts: Node[] = [], reads = new Set<string>()
  let text = "", from = 0, count = 0
  for (let at = source.indexOf("${"); at >= 0; at = source.indexOf("${", from)) {
    // Two backslashes are one of the text. One that is left over makes the "${" text.
    let slashes = 0
    while (at - slashes > from && source.charCodeAt(at - slashes - 1) === 92) slashes++
    text += source.slice(from, at - slashes) + "\\".repeat(slashes >> 1)
    if (slashes % 2) {
      text += "${"
      from = at + 2
      continue
    }
    const end = closingBrace(source, at + 2)
    if (end < 0) throw new Refusal("syntax", at, `"\${" has no "}".`)
    if (end - at - 2 > EXPR_LIMITS.maxLength) throw new Refusal("too_long", at, `The expression is longer than ${EXPR_LIMITS.maxLength} characters. Split it into derived state.`)
    if (text) parts.push(["value", text])
    text = ""
    const parser = new Parser(source, at + 2, end, false, count)
    parts.push(parser.whole())
    count = parser.used
    for (const name of parser.reads) reads.add(name)
    from = end + 1
  }
  text += source.slice(from)
  if (text || !parts.length) parts.push(["value", text])
  return { node: parts.length === 1 && parts[0][0] === "value" ? parts[0] : ["join", parts], reads }
})

// ---------------------------------------------------------------- calculating

type Failure = Extract<EvalResult, { ok: false }>["code"]
class Stop {
  readonly code: Failure
  constructor(code: Failure) { this.code = code }
}
const stop = (code: Failure): never => { throw new Stop(code) }

/** A name without a value is undefined. Conditions, `??` and `==` accept it, and everything else says that it is missing. */
type Value = Json | undefined
const finite = (value: number): number => Number.isFinite(value) ? value + 0 : stop("not_finite")
/** Fifteen digits: 0.1 + 0.2 is 0.3 for a reader. */
const clean = (value: number): number => Number.isInteger(value) ? value + 0 : Number(value.toPrecision(15))
const num = (value: Value): number => typeof value === "number" ? value : stop(value === undefined ? "missing" : "type")
const textOf = (value: Value): string => value === undefined ? stop("missing") : typeof value === "object" && value !== null ? stop("type") : value === null ? "" : typeof value === "number" ? String(clean(value)) : String(value)
const bounded = (text: string): string => text.length > EXPR_LIMITS.maxText ? stop("budget") : text
const whole = (value: number, low: number, high: number): number => Number.isInteger(value) && value >= low && value <= high ? value : stop("type")

/** Half goes away from zero, and the decimal digits decide: 1.005 with two digits is 1.01. */
function roundTo(value: number, digits: number): number {
  const size = Math.abs(value), text = String(size)
  // From 1e21 on a number is written with an exponent, and the shift below would add a second one.
  if (text.includes("e") || size * 10 ** digits >= 1e21) return Number(value.toFixed(digits))
  const rounded = Number(`${Math.round(Number(`${text}e${digits}`))}e-${digits}`)
  return Number.isFinite(rounded) ? (value < 0 ? -rounded : rounded) + 0 : value
}
function fixed(value: number, digits: number): string {
  const rounded = roundTo(value, whole(digits, 0, 20)), text = String(rounded), dot = text.indexOf("."), decimals = dot < 0 ? 0 : text.length - dot - 1
  // More digits than the number has are zeros, and not the error of its binary form.
  return text.includes("e") || decimals > digits ? rounded.toFixed(digits) : digits ? `${text}${dot < 0 ? "." : ""}${"0".repeat(digits - decimals)}` : text
}
function money(value: number, sign: string, digits: number): string {
  // From here on a number is written with an exponent, and an amount has none.
  if (Math.abs(value) >= 1e21) stop("not_finite")
  const [units, rest] = fixed(Math.abs(value), digits).split(".")
  let out = ""
  for (let i = 0; i < units.length; i++) out += (i && (units.length - i) % 3 === 0 ? "," : "") + units[i]
  return `${roundTo(value, digits) < 0 ? "-" : ""}${sign}${out}${rest ? `.${rest}` : ""}`
}
const MONTHS = ["Jan", 31, "Feb", 28, "Mar", 31, "Apr", 30, "May", 31, "Jun", 30, "Jul", 31, "Aug", 31, "Sep", 30, "Oct", 31, "Nov", 30, "Dec", 31] as const
const wrap = (value: number, size: number): number => ((value % size) + size) % size
function dayName(value: number): string {
  let day = wrap(Math.floor(value) - 1, 365)
  for (let i = 0; i < MONTHS.length; i += 2) {
    const days = MONTHS[i + 1] as number
    if (day < days) return `${MONTHS[i]} ${day + 1}`
    day -= days
  }
  return ""
}
const DEGREE = Math.PI / 180
/** Engines differ in the last digits of these functions, so twelve decimals are kept. */
const wave = (value: number): number => Math.round(value * 1e12) / 1e12 + 0

type Fn = { least: number; most: number; run(args: readonly Value[]): Value }
const fn = (least: number, most: number, run: Fn["run"]): Fn => ({ least, most, run })
const one = (run: (value: number) => number): Fn => fn(1, 1, ([value]) => run(num(value)))
/** The numbers of one list, or the arguments themselves. */
const numbers = (args: readonly Value[]): number[] => (args.length === 1 && Array.isArray(args[0]) ? args[0] as readonly Json[] : args).map(num)
const total = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0)
const some = (values: readonly number[]): readonly number[] => values.length ? values : stop("missing")

/** The whole table. A name that is not here is refused when the text is read. */
const FUNCTIONS: Readonly<Record<string, Fn>> = {
  min: fn(1, 64, (args) => some(numbers(args)).reduce((a, b) => Math.min(a, b))),
  max: fn(1, 64, (args) => some(numbers(args)).reduce((a, b) => Math.max(a, b))),
  clamp: fn(3, 3, (args) => Math.min(num(args[2]), Math.max(num(args[1]), num(args[0])))),
  abs: one(Math.abs), sign: one(Math.sign), floor: one(Math.floor), ceil: one(Math.ceil), sqrt: one(Math.sqrt),
  round: fn(1, 2, ([value, digits = 0]) => roundTo(num(value), whole(num(digits), 0, 20))),
  pow: fn(2, 2, ([base, power]) => Math.pow(num(base), num(power))),
  sin: one((value) => wave(Math.sin(wrap(value, 360) * DEGREE))), cos: one((value) => wave(Math.cos(wrap(value, 360) * DEGREE))),
  tan: one((value) => wrap(value, 180) === 90 ? Infinity : wave(Math.tan(wrap(value, 180) * DEGREE))),
  asin: one((value) => wave(Math.asin(value) / DEGREE)), acos: one((value) => wave(Math.acos(value) / DEGREE)),
  atan2: fn(2, 2, ([y, x]) => wave(Math.atan2(num(y), num(x)) / DEGREE)),
  sum: fn(1, 64, (args) => total(numbers(args))),
  avg: fn(1, 64, (args) => { const values = some(numbers(args)); return total(values) / values.length }),
  len: fn(1, 1, ([value]) => typeof value === "string" || Array.isArray(value) ? value.length : stop(value === undefined ? "missing" : "type")),
  fixed: fn(1, 2, ([value, digits = 0]) => fixed(num(value), num(digits))),
  percent: fn(1, 2, ([value, digits = 0]) => `${fixed(num(value) * 100, num(digits))}%`),
  money: fn(1, 3, ([value, sign = "$", digits = 2]) => money(num(value), textOf(sign), whole(num(digits), 0, 20))),
  pad: fn(2, 3, ([value, width, fill = "0"]) => textOf(value).padStart(whole(num(width), 0, 64), textOf(fill))),
  time: fn(1, 1, ([value]) => { const minutes = wrap(Math.floor(num(value)), 1440); return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}` }),
  day: fn(1, 1, ([value]) => dayName(num(value))),
  text: fn(1, 1, ([value]) => textOf(value)),
}

class Machine {
  steps = 0
  private readonly scope: JsonObject
  private readonly maxSteps: number
  constructor(scope: JsonObject, maxSteps: number) {
    this.scope = scope
    this.maxSteps = maxSteps
  }
  private spend(steps: number): void {
    if ((this.steps += steps) > this.maxSteps) stop("budget")
  }
  /** A new list or object can hold the same value many times, and everybody after this walks each copy. So a value that goes in costs what it
   * holds: a step for each part and for each 64 characters. What was written right there has paid already. */
  private keep(node: Node): Value {
    const value = this.run(node), [kind] = node
    if (kind !== "value" && kind !== "list" && kind !== "map") this.weigh(value, DATA_LIMITS.maxDepth)
    return value
  }
  private weigh(value: Value, room: number): void {
    if (typeof value === "string") return this.spend(value.length >> 6)
    if (typeof value !== "object" || value === null) return
    if (!room) stop("budget")
    const parts = Array.isArray(value) ? value as readonly Json[] : Object.values(value)
    this.spend(parts.length + 1)
    for (const part of parts) this.weigh(part, room - 1)
  }

  run(node: Node): Value {
    this.spend(1)
    switch (node[0]) {
      case "value": return node[1]
      case "name": return Object.hasOwn(this.scope, node[1]) ? this.scope[node[1]] : undefined
      case "get": {
        const from = this.run(node[1])
        if (typeof from === "string" || Array.isArray(from)) return node[2] === "length" ? from.length : undefined
        return typeof from === "object" && from !== null && Object.hasOwn(from, node[2]) ? (from as JsonObject)[node[2]] : undefined
      }
      case "not": return !this.run(node[1])
      case "minus": return finite(-num(this.run(node[1])))
      case "if": return this.run(this.run(node[1]) ? node[2] : node[3])
      case "??": return this.run(node[1]) ?? this.run(node[2])
      case "||": return this.run(node[1]) || this.run(node[2])
      case "&&": return this.run(node[1]) && this.run(node[2])
      case "join": {
        let out = ""
        for (const part of node[1]) out = bounded(out + textOf(this.run(part)))
        return out
      }
      case "list": return node[1].map((item) => this.keep(item) ?? null)
      case "map": {
        const out: Record<string, Json> = {}
        for (const [key, value] of node[1]) {
          const found = this.keep(value)
          if (found !== undefined) out[key] = found
        }
        return out
      }
      case "call": {
        const { least, most, run } = FUNCTIONS[node[1]], args = node[2].map((arg) => this.run(arg))
        if (args.length < least || args.length > most) stop("type")
        for (const arg of args) if (Array.isArray(arg)) this.spend(arg.length)
        const value = run(args)
        return typeof value === "number" ? finite(value) : typeof value === "string" ? bounded(value) : value
      }
      default: return this.binary(node[0], this.run(node[1]), this.run(node[2]))
    }
  }

  private binary(operator: Exclude<Operator, "??" | "||" | "&&">, left: Value, right: Value): Value {
    if (operator === "==") return left === right
    if (operator === "!=") return left !== right
    if (operator === "+" && (typeof left === "string" || typeof right === "string")) return bounded(textOf(left) + textOf(right))
    if (typeof left === "string" && typeof right === "string") {
      switch (operator) {
        case "<": return left < right
        case "<=": return left <= right
        case ">": return left > right
        case ">=": return left >= right
      }
    }
    const a = num(left), b = num(right)
    switch (operator) {
      case "+": return finite(a + b)
      case "-": return finite(a - b)
      case "*": return finite(a * b)
      case "/": return finite(a / b)
      case "%": return finite(a % b)
      case "<": return a < b
      case "<=": return a <= b
      case ">": return a > b
      default: return a >= b
    }
  }
}

/** Never throws. The same input always gives the same result. */
export function evaluateExpr(expr: Expr | string, scope: JsonObject, options?: Readonly<{ maxSteps?: number }>): EvalResult {
  try {
    let program = expr
    if (typeof program === "string") {
      const read = parseExpr(program)
      if (!read.ok) return { ok: false, code: "type" }
      program = read.expr
    }
    return evaluateNode(nodeOf(program), scope, options?.maxSteps ?? EXPR_LIMITS.maxSteps)
  } catch {
    // Only a scope that is no plain data, or an expression that nobody parsed, can throw something else.
    return { ok: false, code: "type" }
  }
}
export function evaluateNode(node: Node, scope: JsonObject, maxSteps: number): EvalResult {
  const machine = new Machine(scope, maxSteps)
  try {
    const value = machine.run(node)
    if (value === undefined) return { ok: false, code: "missing" }
    return { ok: true, value: typeof value === "number" ? clean(value) : value, steps: machine.steps }
  } catch (error) {
    if (error instanceof Stop) return { ok: false, code: error.code }
    throw error
  }
}
