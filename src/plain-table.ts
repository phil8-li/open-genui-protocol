// One plain table of an answer, as Markdown or JSON, becomes a surface with numbers in it when a column can be compared. Everything else stays text.
// The rules prefer a table that stays text over a bar that means nothing. Text is data. Host objects can run Proxy traps.
import { isNodeId } from "./events.ts"
import { deepFreeze, detach, Fault, isRecord } from "./protocol.ts"
import type { PlainTableColumn, PlainTableInput, PlainTableLimits, PlainTableModel, PlainTableOptions, PlainTableReason, PlainTableResult, PlainTableRow } from "./plain-table-types.ts"
import type { Json, ProtocolEvent } from "./surface-types.ts"
import { cellsOf, decode, plainText, readRule } from "./table-text.ts"

export const PLAIN_TABLE_LIMITS: PlainTableLimits = Object.freeze({ maxSource: 262_144, maxRows: 1_000, maxColumns: 32, maxCell: 500 })

const MAX_OPS = 256
/** Levels of JSON. A flat table has two. */
const MAX_LEVELS = 64
/** No quantity is longer. */
const MAX_NUMBER = 40

const MESSAGES: Readonly<Record<PlainTableReason, string>> = {
  too_large: "The table is larger than a limit for its text, rows, columns or cells.",
  no_table: "There is no table. Send one Markdown table, or an array of flat objects.",
  unsafe_content: "The text has markup, a script address, the start of a template (`${`), a hidden character or a forbidden name.",
  malformed_json: "The text begins like JSON and is not valid JSON.",
  malformed_table: "Use at least two flat rows with the same named columns. Quote integers outside the safe range.",
  multiple_tables: "There is more than one table.",
  extra_text: "There is text beside the table, and a card would lose it.",
  no_comparable_column: "No column has numbers of 0 or more in one unit in each cell.",
}

/** What both forms of input become. */
type Grid = { label: string; headings: string[]; ends: boolean[]; rows: string[][] }

// ---------------------------------------------------------------- unsafe content

const FORBIDDEN = /^(?:__proto__|constructor|prototype)$/
const MARKUP = /<[a-z!\/?]|!\[|\$\{|(?:^|[^a-z\d])on[a-z]{3,}\s*=/i
// Controls, and the characters that change the direction of the text around them.
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/
/** For a text without spaces and controls, because a browser skips them in an address. */
const SCRIPT = /(?:java|vb)script:|data:(?:text\/html|image\/svg|application\/xhtml)|__(?:proto|(?:define|lookup)[gs]etter)__|constructor(?:\.|\[["'`]?)prototype/i

/** Entities that `decode` leaves alone can still hide a character of markup. */
const revealOnce = (text: string): string => text.includes("&") ? decode(text).replace(/&(?:#0*(\d{1,7})|#x0*([\da-f]{1,6})|(lt|gt|colon|tab|newline));?/gi, (found, decimal?: string, hex?: string, name?: string) => {
  if (name) return ({ lt: "<", gt: ">", colon: ":" } as Record<string, string>)[name.toLowerCase()] ?? " "
  const code = decimal ? Number(decimal) : parseInt(hex!, 16)
  return code <= 0x10ffff ? String.fromCodePoint(code) : found
}) : text
/** Twice, because an entity can hide the `&` of another one. A card draws the text as it is, so this guards a host that decodes it again. */
const reveal = (text: string): string => revealOnce(revealOnce(text))

const looksUnsafe = (text: string): boolean => MARKUP.test(text) || HIDDEN.test(text) || SCRIPT.test(text.replace(/[\u0000- ]+/g, ""))
/** Checks the text as it is, without its entities, and without the marks of Markdown that could stand inside a word of markup. */
const isUnsafe = (text: string): boolean => {
  const open = reveal(text), plain = reveal(plainText(text).replaceAll("**", "").replaceAll("`", ""))
  return looksUnsafe(text) || (open !== text && looksUnsafe(open)) || (plain !== open && looksUnsafe(plain))
}
const isUnsafeName = (text: string): boolean => FORBIDDEN.test(text.trim()) || isUnsafe(text)

function hasUnsafe(value: Json): boolean {
  if (typeof value === "string") return isUnsafe(value)
  if (typeof value !== "object" || value === null) return false
  if (Array.isArray(value)) return value.some(hasUnsafe)
  return Object.entries(value).some(([key, inner]) => isUnsafeName(key) || hasUnsafe(inner))
}

// ---------------------------------------------------------------- Markdown

const isBlank = (line: string): boolean => !line.trim()
const isIndentedCode = (line: string): boolean => /^(?: {4}| {0,3}\t)/.test(line)
const isHeading = (line: string): boolean => /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)

/** The alignment when a table begins at this line. */
function tableAt(lines: readonly string[], at: number): ("start" | "end")[] | undefined {
  const line = lines[at], next = lines[at + 1]
  if (next === undefined || !line.includes("|") || isIndentedCode(line) || isIndentedCode(next) || line.trimStart()[0] === ">" || isHeading(line) || readRule(line)) return undefined
  const aligns = readRule(next)
  return aligns && cellsOf(line).length === aligns.length ? aligns : undefined
}

function readMarkdown(source: string, limits: PlainTableLimits): Grid | PlainTableReason {
  const lines = source.split(/\r\n?|\n/), others: string[] = []
  let grid: Grid | undefined, tables = 0, even = true, fence = "", headingBefore = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      others.push(line)
      if (mark?.startsWith(fence) && !line.trim().slice(mark.length)) fence = ""
      continue
    }
    if (isBlank(line)) continue
    const aligns = mark ? undefined : tableAt(lines, i)
    if (!aligns) {
      if (mark) fence = mark
      others.push(line)
      continue
    }
    const headings = cellsOf(line).map(plainText), rows: string[][] = []
    for (i += 2; i < lines.length && !isBlank(lines[i]); i++) {
      const cells = cellsOf(lines[i])
      if (!lines[i].includes("|") || isIndentedCode(lines[i]) || cells.length !== headings.length) even = false
      else rows.push(cells.map(plainText))
    }
    if (tables++) continue
    headingBefore = others.length === 1 && isHeading(others[0])
    grid = { label: headingBefore ? plainText(others[0].trim().replace(/^#+/, "").trim().replace(/[ \t]#+$/, "").trim()) : "", headings, ends: aligns.map((align) => align === "end"), rows }
  }
  if (!grid) return "no_table"
  if (isLarge(grid, limits)) return "too_large"
  if (isUnsafe(source) || isUnsafe(grid.label) || grid.headings.some(isUnsafeName) || grid.rows.some((cells) => cells.some(isUnsafe))) return "unsafe_content"
  if (tables > 1) return "multiple_tables"
  if (!even || !isWhole(grid)) return "malformed_table"
  return others.length > (headingBefore ? 1 : 0) ? "extra_text" : grid
}

// ---------------------------------------------------------------- JSON

// Quote numeric tokens in already valid JSON. A second parse preserves escaped
// keys, quoted strings and the last value of each repeated key.
function numberTexts(source: string): Record<string, string>[] {
  return JSON.parse(source.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    token => token[0] === '"' ? token : '"' + token + '"'))
}

// A value rounded to the boundary already has its decimal scale. Only nonzero
// digits beyond the exact limit can put its magnitude above that limit.
function roundedOutside(token: string): boolean {
  const limit = String(Number.MAX_SAFE_INTEGER)
  const digits = token.split(/[eE]/, 1)[0].replace(/[-.]/g, "").replace(/^0+/, "")
  return digits.startsWith(limit) && /[1-9]/.test(digits.slice(limit.length))
}

// Compare decimals without converting the source significand to a Number.
// Equivalent spellings such as 4.20 and 42e-1 keep their usual display.
function decimalKey(token: string): string {
  const [mantissa, exponent = "0"] = token.split(/[eE]/)
  const [whole, fraction = ""] = mantissa.split(".")
  const digits = (whole + fraction).replace(/^-?0*/, "")
  let end = digits.length
  while (digits[end - 1] === "0") end--
  return digits && digits.slice(0, end) + "e" + (Number(exponent) + digits.length - fraction.length)
}

function sameDecimal(token: string, text: string): boolean {
  return token === text || decimalKey(token) === decimalKey(text)
}

function readJson(input: unknown, limits: PlainTableLimits): Grid | PlainTableReason {
  let value: Json
  try {
    if (typeof input !== "string") {
      if (!Array.isArray(input)) return "no_table"
      // The length costs nothing. A copy of a very long list would.
      if (input.length > limits.maxRows) return "too_large"
    }
    // The length of a text is checked already, and one character has at most three bytes. Ordinary getters are not invoked. Proxy traps can run.
    value = detach(input, typeof input === "string" ? limits.maxSource * 3 : limits.maxSource, MAX_LEVELS).value as Json
  } catch (error) {
    // A proxy can throw anything.
    const code = error instanceof Fault ? error.code : ""
    return code === "invalid_json" ? "malformed_json" : code === "event_too_large" ? "too_large" : "malformed_table"
  }
  if (!Array.isArray(value)) return "no_table"
  const list = value as readonly Json[], headings = isRecord(list[0]) ? Object.keys(list[0]) : [], rows: string[][] = []
  let originals: Record<string, string>[] | undefined
  let flat = headings.length > 0
  for (const [index, row] of list.entries()) {
    if (!isRecord(row) || Object.keys(row).length !== headings.length || !headings.every((key) => Object.hasOwn(row, key) && (typeof row[key] !== "object" || row[key] === null))) flat = false
    else {
      const cells: string[] = []
      for (const key of headings) {
        const cell = row[key]
        let text = cell === null ? "" : String(cell)
        if (typeof cell === "number") {
          const magnitude = Math.abs(cell)
          if (magnitude > Number.MAX_SAFE_INTEGER) return "malformed_table"
          if (typeof input === "string") {
            originals ??= numberTexts(input)
            const token = originals[index][key]
            if (magnitude === Number.MAX_SAFE_INTEGER && roundedOutside(token)) return "malformed_table"
            if (!sameDecimal(token, text)) text = token
          }
        }
        cells.push(text)
      }
      rows.push(cells)
    }
  }
  const grid: Grid = { label: "", headings, ends: headings.map(() => false), rows }
  if (list.length > limits.maxRows || isLarge(grid, limits)) return "too_large"
  if (hasUnsafe(value)) return "unsafe_content"
  return flat && isWhole(grid) ? grid : "malformed_table"
}

const isLarge = ({ label, headings, rows }: Grid, { maxRows, maxColumns, maxCell }: PlainTableLimits): boolean =>
  rows.length > maxRows || headings.length > maxColumns || label.length > maxCell || headings.some((text) => text.length > maxCell) || rows.some((cells) => cells.some((text) => text.length > maxCell))
/** One row compares with nothing. Only the column that names the rows can go without a heading. */
const isWhole = ({ headings, rows }: Grid): boolean => rows.length > 1 && headings.every((text, i) => !i || !isBlank(text))

// ---------------------------------------------------------------- quantities

/** Each line is one unit: its name, then the other forms. `(s)` stands for both. No factor joins two lines, because a mixed column has no common length. */
const MONEY = `USD $ US$ 美元
EUR € 欧元
GBP £ 英镑
CNY RMB 元 人民币 人民币元
¥
JPY 日元 円
万元
亿元
HKD HK$ 港元
CAD C$
AUD A$
KRW ₩
INR ₹
CHF`
const MEASURES = `% percent
ms millisecond(s) 毫秒
s sec secs second(s) 秒
min mins minute(s) 分钟
h hr hrs hour(s) 小时 个小时
d day(s) 天
week(s) wk wks 周
month(s) 个月
year(s) yr yrs
mm 毫米
cm 厘米
m meter(s) metre(s) 米
km kilometer(s) kilometre(s) 公里 千米
mi mile(s) 英里
ft
in
yd
mg 毫克
g gram(s) 克
kg kilogram(s) 千克 公斤
t tonne(s) 吨
lb lbs
oz
KB kB
MB
GB
TB
KiB
MiB
GiB
TiB
kbps
Mbps
Gbps
MB/s
GB/s
km/h kph 公里/小时
mph
m/s
ml mL 毫升
L l liter(s) litre(s) 升
m² m2 平方米
km² km2
W
kW
Wh
kWh
mAh
Hz
kHz
MHz
GHz
kcal
°C ℃
°F ℉
page(s) 页
word(s) 字
copy copies 本 册
item(s)
book(s)
user(s)
people person 人
time(s) 次
stop(s) 站
step(s) 步
seat(s) 座
point(s) pts 分
star(s)
unit(s)
night(s) 晚
个
件
台
份
张
条
篇
杯`
const formsOf = (lines: string): Map<string, string> => new Map(lines.split("\n").flatMap((line) => {
  const forms = line.split(" ").flatMap((form) => form.endsWith("(s)") ? [form.slice(0, -3), `${form.slice(0, -3)}s`] : [form])
  return forms.map((form) => [form, forms[0]] as const)
}))
const MONEY_FORMS = formsOf(MONEY), UNITS = new Map([...MONEY_FORMS, ...formsOf(MEASURES)])
/** `M` and `m` are different units. In a whole word the case says nothing. */
const unitOf = (form: string): string | undefined => UNITS.get(form) ?? (/^[a-z]{4,}$/i.test(form) ? UNITS.get(form.toLowerCase()) : undefined)
/** What can stand before a number: a sign or a code of money. */
const PREFIX = /^(?:[A-Z]{3}|[A-Z]{0,2}[$€£¥₩₹]|人民币)$/

/** Full-width characters become ordinary ones. NFKC would turn `10²` into `102`. */
const narrow = (text: string): string => text.replace(/[\uff01-\uff5e\u3000\u00a0\u2009\u202f\uffe5]/g, (c) => c === "\uffe5" ? "¥" : c < "\uff01" ? " " : String.fromCharCode(c.charCodeAt(0) - 0xfee0)).trim()

const QUANTITY = /^([^\d\s]{0,3}) ?((?:[1-9]\d{0,2}(?:,\d{3})+|0|[1-9]\d*)(?:\.\d+)?)(?: ?([^\d\s].*))?$/
type Quantity = { value: number; unit: string; digits: string }

/** One number of 0 or more with at most one unit, or undefined: a date, a code, a range, a rank and a negative number do not fit. */
function readQuantity(text: string): Quantity | undefined {
  // `1980s` is a decade.
  if (text.length > MAX_NUMBER || /^\d{3}0s$/.test(text)) return undefined
  const found = QUANTITY.exec(text)
  if (!found) return undefined
  const [, before, digits, after = ""] = found
  const decimal = digits.replaceAll(",", ""), value = Number(decimal)
  if (value > Number.MAX_SAFE_INTEGER || !sameDecimal(decimal, String(value))) return undefined
  const money = !before ? "" : PREFIX.test(before) ? MONEY_FORMS.get(before) : undefined, unit = after && unitOf(after)
  if (money === undefined || unit === undefined) return undefined
  if (!money || !unit || money === unit) return { value, unit: unit || money, digits }
  // The sign belongs to two currencies, and the word after the number says which one.
  return money === "¥" && (unit === "CNY" || unit === "JPY") ? { value, unit, digits } : undefined
}

// ---------------------------------------------------------------- numbers that name something

const set = (text: string): ReadonlySet<string> => new Set(text.split(" "))
/** Any of these words says that the numbers are names, dates or ranks. Their plurals count something, so they are not here. */
const NAMING = set("id ids identifier identifiers uid uuid guid sku isbn ean upc code codes zip postal postcode telephone tel fax year yr fy date month quarter week weekday rank ranking position pos place seed version build serial port lat lon lng latitude longitude index room gate platform line route flight train track chapter page level floor seat mobile name no num nr number account barcode contact ext extension hotline invoice ref reference release ticket employee member batch case pin landline call standing season episode n order step stop 年 月 日 周 day phone")
const NAMING_CHINESE = /编号|编码|代码|代号|序号|号码|电话|手机|热线|座机|邮编|条码|账号|工号|学号|年份|年度|日期|月份|星期|排名|排行|名次|位次|版本|型号|单号|房间|楼层|车次|线路|站台|航班/

/** Split before a capital starting a word, including after an acronym. Digits separate words. */
const wordsOf = (heading: string): string[] => heading
  .split(/[^\p{L}]+|(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u)
  .map(word => word.toLowerCase())

function namesSomething(heading: string): boolean {
  return NAMING_CHINESE.test(heading) || /[#№]$/.test(heading) || wordsOf(heading).some(word => NAMING.has(word))
}

/** `20261229`, when the calendar has that day. */
function isCompactDate(digits: string): boolean {
  const found = /^((?:1[89]|2[01])\d\d)(\d\d)(\d\d)$/.exec(digits)
  if (!found) return false
  const month = Number(found[2]), day = Number(found[3])
  return month > 0 && month < 13 && day > 0 && day <= new Date(Date.UTC(Number(found[1]), month, 0)).getUTCDate()
}

/** The unit and the numbers of a column that can be compared. */
function measure(cells: readonly string[], title: string): { unit: string; values: number[] } | undefined {
  const heading = narrow(title), bracket = /\(([^()]{1,20})\)$|\[([^\[\]]{1,20})\]$/.exec(heading)
  const common = bracket ? unitOf((bracket[1] ?? bracket[2]).trim()) ?? "" : ""
  const values: number[] = [], filled: Quantity[] = []
  for (const cell of cells) {
    const text = narrow(cell), quantity = text ? readQuantity(text) : undefined
    if (!quantity) return undefined
    // The heading says which currency the sign stands for.
    if (!quantity.unit || (quantity.unit === "¥" && (common === "CNY" || common === "JPY"))) quantity.unit = common
    // "Cost (EUR)" over "$10": one of the two is wrong.
    if (common && quantity.unit !== common && !(common === "¥" && (quantity.unit === "CNY" || quantity.unit === "JPY"))) return undefined
    // `1.234 €` is 1234 in half of Europe. `$0.125` has one meaning.
    if (MONEY_FORMS.has(quantity.unit) && /^[1-9]\d{0,2}\.\d{3}$/.test(quantity.digits)) return undefined
    if (filled.length && filled[0].unit !== quantity.unit) return undefined
    filled.push(quantity)
    values.push(quantity.value)
  }
  if (filled.length < 2) return undefined
  const { unit } = filled[0]
  // Only an explicit trailing unit overrides identifier words, including those in brackets.
  if (!common && namesSomething(heading)) return undefined
  if (!unit && (!heading
    || filled.every(({ digits }) => /^(?:19\d\d|20\d\d|2100)$/.test(digits))
    || filled.every(({ digits }) => isCompactDate(digits))
    || filled.some(({ digits }) => /^\d{10}/.test(digits))
    || (filled.length > 2 && filled.every(({ value }, i) => value === i + 1)))) return undefined
  return { unit, values }
}

// ---------------------------------------------------------------- the result

/** 53 bits. It tells one content from another. It is no signature. */
function hash(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    a = Math.imul(a ^ unit, 2654435761)
    b = Math.imul(b ^ unit, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(16).padStart(14, "0")
}

function eventsOf({ surfaceId, epoch, label, columns, rows }: PlainTableModel): ProtocolEvent[] {
  // No node can have the id of its surface.
  const id = surfaceId === "t" ? "t0" : "t"
  const events: ProtocolEvent[] = [{ v: 2, type: "surface.started", data: { surfaceId, epoch, revision: 0, root: { children: [
    { id, type: "table", label, columns: columns.map(({ align, ...column }) => align === "end" ? { ...column, align } : column), children: [] },
  ] } } }]
  let revision = 0
  for (let from = 0; from < rows.length; from += MAX_OPS) {
    const patch = rows.slice(from, from + MAX_OPS).map((row) => ({ op: "insert" as const, parentId: id, node: { id: row.id, type: "row", cells: row.cells, values: row.values } }))
    events.push({ v: 2, type: "surface.updated", data: { surfaceId, epoch, baseRevision: revision, nextRevision: ++revision, patch } })
  }
  events.push({ v: 2, type: "surface.completed", data: { surfaceId, epoch, revision } })
  return events
}

const refuse = (reason: PlainTableReason): PlainTableResult => Object.freeze({ ok: false, reason, message: MESSAGES[reason] })

/** Makes a card from one finished table that has a column of quantities in one unit, and says why not for every other input.
 *
 * `input` is Markdown, an array of flat objects with the same keys, or the JSON text of such an array: `[{ "Route": "Tram 4", "Fare": "$2.50" }, …]`.
 * All three meet the same rules. Give it the whole answer, because a later row can end a column. It never throws for an input. A wrong option of the
 * host throws `RangeError`. */
export function compilePlainTable(input: PlainTableInput, options: PlainTableOptions = {}): PlainTableResult {
  const { surfaceId = "table", epoch } = options, limits = { ...PLAIN_TABLE_LIMITS }
  if (!isNodeId(surfaceId)) throw new RangeError("surfaceId needs 1 to 128 letters, digits, '-', '_' or ':'")
  if (epoch !== undefined && !isNodeId(epoch)) throw new RangeError("epoch needs 1 to 128 letters, digits, '-', '_' or ':'")
  for (const name of Object.keys(limits) as (keyof PlainTableLimits)[]) {
    const value = options[name] ?? PLAIN_TABLE_LIMITS[name]
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a whole number of 0 or more`)
    limits[name] = value
  }
  let grid: Grid | PlainTableReason
  if (typeof input === "string") {
    if (input.length > limits.maxSource) return refuse("too_large")
    const text = input.trim()
    grid = /^(?:[{"]|\[\s*[{["\]\d])/.test(text) ? readJson(text, limits) : readMarkdown(input.replace(/^\ufeff/, ""), limits)
  } else grid = readJson(input, limits)
  if (typeof grid === "string") return refuse(grid)

  const { headings, ends, rows: source } = grid
  const measures = headings.map((heading, i) => measure(source.map((cells) => cells[i]), heading))
  if (!measures.some(Boolean)) return refuse("no_comparable_column")
  const label = grid.label || "Table"
  const columns = headings.map((heading, i): PlainTableColumn => ({ key: `c${i + 1}`, label: heading, align: measures[i] || ends[i] ? "end" : "start", ...(measures[i] ? { unit: measures[i].unit } : {}) }))
  const prefix = /^r[1-9]\d*$/.test(surfaceId) ? "row-" : "r"
  const rows = source.map((texts, n): PlainTableRow => {
    const cells: Record<string, string> = {}, values: Record<string, number> = {}
    columns.forEach(({ key }, i) => {
      cells[key] = texts[i]
      const value = measures[i]?.values[n]
      if (value !== undefined) values[key] = value
    })
    return { id: `${prefix}${n + 1}`, cells, values }
  })
  const table: PlainTableModel = { surfaceId, epoch: epoch ?? `t-${hash(JSON.stringify([label, columns, rows]))}`, label, columns, rows }
  return deepFreeze({ ok: true, table, events: eventsOf(table) })
}
