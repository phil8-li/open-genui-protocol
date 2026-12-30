// One plain table becomes one card when a column holds quantities of one unit. Everything else stays text, with a reason, and nothing throws.
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import test from "node:test"
import { compileDocument, compilePlainTable, PLAIN_TABLE_LIMITS } from "../dist/compile.js"
import { createSurfaceSession } from "../dist/surface.js"
import { plainText } from "../dist/table-text.js"
import { nodesOf } from "./compile-fixtures.mjs"
import { random } from "./surface-fixtures.mjs"

/** Markdown of a table. The first row is the heading. */
const md = (...rows) => [rows[0], rows[0].map(() => "---"), ...rows.slice(1)].map((row) => `| ${row.join(" | ")} |`).join("\n")
const names = ["Tram 4", "Bus 9", "Ferry", "Night bus", "Funicular"]
/** The unit of the second column. The first one names the row. */
const unitOf = (cells, heading = "Value") => {
  const result = compilePlainTable(md(["Route", heading], ...cells.map((cell, i) => [names[i % 5], cell])))
  if (!result.ok) return result.reason
  assert.deepEqual(result.table.columns.filter(({ unit }) => unit !== undefined).map(({ key }) => key), ["c2"])
  return result.table.columns[1].unit
}
const valuesOf = (cells, heading) => {
  const result = compilePlainTable(md(["Route", heading ?? "Value"], ...cells.map((cell, i) => [names[i % 5], cell])))
  return result.ok ? result.table.rows.map(({ values }) => values.c2) : result.reason
}
const reasonOf = (input, options) => {
  const result = compilePlainTable(input, options)
  if (result.ok) return "converted"
  assert.deepEqual(Object.keys(result), ["ok", "reason", "message"])
  assert.ok(result.message.length > 10)
  return result.reason
}
const NONE = "no_comparable_column"
const good = md(["Route", "Time", "Fare"], ["Tram 4", "24 min", "$2.50"], ["Bus 9", "31 min", "$2.00"])
const deepFrozen = (value) => typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(deepFrozen))

// ---------------------------------------------------------------- the shape of a result

test("one simple table: the frozen model and a whole run of events", () => {
  const result = compilePlainTable(`## Ways to the museum\n\n| Route | Time | Fare |\n| --- | --- | ---: |\n| **Tram 4** | 24 min | $2.50 |\n| [Bus 9](https://example.com/9) | 31 min | |\n| Ferry | 18 min | $6.25 |\n`)
  assert.equal(result.ok, true)
  const { table, events } = result
  assert.match(table.epoch, /^t-[\da-f]{14}$/)
  assert.deepEqual(table, {
    surfaceId: "table", epoch: table.epoch, label: "Ways to the museum",
    columns: [{ key: "c1", label: "Route", align: "start" }, { key: "c2", label: "Time", align: "end", unit: "min" }, { key: "c3", label: "Fare", align: "end" }],
    rows: [
      { id: "r1", cells: { c1: "Tram 4", c2: "24 min", c3: "$2.50" }, values: { c2: 24 } },
      { id: "r2", cells: { c1: "Bus 9", c2: "31 min", c3: "" }, values: { c2: 31 } },
      { id: "r3", cells: { c1: "Ferry", c2: "18 min", c3: "$6.25" }, values: { c2: 18 } },
    ],
  })
  const { epoch } = table
  assert.deepEqual(events, [
    { v: 2, type: "surface.started", data: { surfaceId: "table", epoch, revision: 0, root: { children: [{ id: "t", type: "table", label: "Ways to the museum",
      columns: [{ key: "c1", label: "Route" }, { key: "c2", label: "Time", align: "end", unit: "min" }, { key: "c3", label: "Fare", align: "end" }], children: [] }] } } },
    { v: 2, type: "surface.updated", data: { surfaceId: "table", epoch, baseRevision: 0, nextRevision: 1, patch: table.rows.map(({ id, cells, values }) => ({ op: "insert", parentId: "t", node: { id, type: "row", cells, values } })) } },
    { v: 2, type: "surface.completed", data: { surfaceId: "table", epoch, revision: 1 } },
  ])
  assert.ok(deepFrozen(result))
})

test("an array, its JSON text and Markdown meet the same decision", () => {
  const rows = [{ Route: "Tram 4", Time: "24 min", Fare: "$2.50" }, { Route: "Bus 9", Time: "31 min", Fare: "$2.00" }]
  const markdown = compilePlainTable(good), array = compilePlainTable(rows)
  assert.equal(array.ok, true)
  assert.deepEqual(array.table.rows, markdown.table.rows)
  assert.deepEqual(array.table.columns, markdown.table.columns)
  for (const text of [JSON.stringify(rows), ` \n${JSON.stringify(rows, null, 2)}\n`]) assert.deepEqual(compilePlainTable(text), array)
  // Each cell gives the same answer in both forms.
  for (const cells of [["1,234", "980"], ["10 km", "500 m"], ["-5", "3"], ["2026-12-29", "2026-12-30"], ["¥10", "¥12.5"], ["2小时", "3 小时"], ["00123", "00124"], ["5%", "7 %"], ["", "3", "4"]]) {
    const json = compilePlainTable(cells.map((cell, i) => ({ Route: names[i], Value: cell })))
    assert.equal(json.ok ? json.table.columns[1].unit : json.reason, unitOf(cells), cells.join())
  }
})

test("JSON numbers are exact, null is empty, and a heading is the key as it is", () => {
  const rows = [{ book_title: "River", pagesRead: 120, done: true, note: null }, { book_title: "Hill", pagesRead: 88.5, done: false, note: null }, { book_title: "Lake", pagesRead: null, done: true, note: null }]
  assert.equal(reasonOf(rows), NONE)
  const result = compilePlainTable([...rows.slice(0, 2), { ...rows[2], pagesRead: 0 }])
  assert.equal(result.ok, true)
  assert.deepEqual(result.table.columns, [{ key: "c1", label: "book_title", align: "start" }, { key: "c2", label: "pagesRead", align: "end", unit: "" }, { key: "c3", label: "done", align: "start" }, { key: "c4", label: "note", align: "start" }])
  assert.deepEqual(result.table.rows.map(({ cells, values }) => [cells.c2, cells.c3, cells.c4, values]), [["120", "true", "", { c2: 120 }], ["88.5", "false", "", { c2: 88.5 }], ["0", "true", "", { c2: 0 }]])
  assert.equal(compilePlainTable([{ a: "x", b: -0 }, { a: "y", b: 4 }]).table.rows[0].cells.c2, "0")
})

test("of a repeated key in JSON text the last value counts, as in JSON.parse", () => {
  const result = compilePlainTable('[{"a":"x","p":1,"p":9},{"a":"y","p":4}]')
  assert.deepEqual(result.table.columns.map(({ label }) => label), ["a", "p"])
  assert.deepEqual(result.table.rows.map(({ cells, values }) => [cells.c2, values.c2]), [["9", 9], ["4", 4]])
})

// ---------------------------------------------------------------- numbers and units

test("numbers: groups of three, decimals and full-width characters", () => {
  assert.deepEqual(valuesOf(["1,234", "1,234.56", "0", "0.5", "12345"]), [1234, 1234.56, 0, 0.5, 12345])
  assert.deepEqual(valuesOf(["$1,234,567", "$ 9", "$0.99"]), [1234567, 9, 0.99])
  assert.deepEqual(valuesOf(["１２", "３．５"]), [12, 3.5])
  assert.deepEqual(valuesOf(["￥１２", "¥3"]), [12, 3])
  assert.deepEqual(valuesOf(["**12&nbsp;km**", "`3` km"]), [12, 3])
  for (const bad of ["12,34", "1234,567", "0,123", "1.234,56", "1 234", "1.2.3", "1.", ".5", "1e6", "٣", "10²", "9007199254740993", "9".repeat(41), "1/2", "4.5/5", "3:2", "5-7", "5–7", "~5", "<5", "> 5", "≈5", "+5", "(5)", "5?", "5*", "1h 30m", "5  km"]) {
    assert.equal(unitOf([bad, "7"]), NONE, bad)
    assert.equal(unitOf([bad, bad]), NONE, bad)
  }
})

test("money: a symbol, a code or a word of the same currency", () => {
  for (const [unit, ...cells] of [
    ["USD", "$10", "US$ 12", "USD 5", "7 USD", "$3 USD", "8 美元"], ["EUR", "€10", "10 €", "EUR 4", "4.20 EUR", "3 欧元"], ["GBP", "£10", "GBP 8", "8 GBP", "9英镑"],
    ["CNY", "10元", "10 CNY", "RMB 12", "12 RMB", "¥100元", "15人民币"], ["¥", "¥10", "¥ 20", "¥1,200"], ["JPY", "JPY 900", "900 日元", "¥900円"], ["万元", "3.5万元", "12 万元"], ["亿元", "2亿元", "1.5 亿元"],
    ["HKD", "HK$10", "12 HKD", "9港元"], ["CAD", "C$10", "CAD 4"], ["AUD", "A$10", "4 AUD"], ["KRW", "₩9,000", "KRW 800"], ["INR", "₹90", "80 INR"], ["CHF", "CHF 9", "8 CHF"],
  ]) assert.equal(unitOf(cells), unit, cells.join())
  for (const mixed of [["$10", "€20"], ["¥10", "20元"], ["10元", "3万元"], ["$10", "10"], ["USD 5", "GBP 5"], ["$5 EUR", "$5 EUR"], ["$5m", "$6m"], ["$5 km", "$6 km"], ["$5/day", "$6/day"], ["-$10", "$4"], ["$-10", "$4"], ["($10)", "$4"]]) assert.equal(unitOf(mixed), NONE, mixed.join())
})

test("units in English and Chinese: the forms of one line are one unit", () => {
  const lines = {
    "%": "%|percent|Percent", ms: "ms|millisecond|milliseconds|毫秒", s: "s|sec|secs|second|seconds|秒", min: "min|mins|minute|minutes|分钟", h: "h|hr|hrs|hour|hours|Hours|小时|个小时", d: "d|day|days|天", week: "week|weeks|wk|wks|周",
    month: "month|months|个月", year: "year|years|yr|yrs", mm: "mm|毫米", cm: "cm|厘米", m: "m|meter|metres|米", km: "km|kilometer|kilometres|公里|千米", mi: "mi|mile|miles|英里", ft: "ft", in: "in", yd: "yd", mg: "mg|毫克", g: "g|gram|grams|克",
    kg: "kg|kilogram|kilograms|千克|公斤", t: "t|tonne|tonnes|吨", lb: "lb|lbs", oz: "oz", KB: "KB|kB", MB: "MB", GB: "GB", TB: "TB", KiB: "KiB", MiB: "MiB", GiB: "GiB", TiB: "TiB", kbps: "kbps", Mbps: "Mbps", Gbps: "Gbps", "MB/s": "MB/s", "GB/s": "GB/s",
    "km/h": "km/h|kph|公里/小时", mph: "mph", "m/s": "m/s", ml: "ml|mL|毫升", L: "L|l|liter|litres|升", "m²": "m²|m2|平方米", "km²": "km²", W: "W", kW: "kW", Wh: "Wh", kWh: "kWh", mAh: "mAh", Hz: "Hz", kHz: "kHz", MHz: "MHz", GHz: "GHz", kcal: "kcal",
    "°C": "°C|℃", "°F": "°F|℉",
  }
  const seen = new Set()
  for (const [unit, forms] of Object.entries(lines)) {
    const cells = forms.split("|").flatMap((form) => [`4 ${form}`, `12.5${form}`])
    assert.equal(unitOf(cells), unit, forms)
    seen.add(unit)
  }
  assert.equal(seen.size, Object.keys(lines).length)
  for (const forms of ["page|pages|页", "word|words|字", "copy|copies|本|册", "item|items", "book|books", "user|users", "people|person|人", "time|times|次", "stop|stops|站", "step|steps|步", "seat|seats|座", "point|points|pts|分", "star|stars", "unit|units", "night|nights|晚", "个", "件", "台", "份", "张", "条", "篇", "杯"]) {
    const unit = unitOf(forms.split("|").flatMap((form) => [`4 ${form}`, `12${form}`]))
    assert.notEqual(unit, NONE, forms)
    assert.ok(unit.length)
  }
})

test("two units are never one, also when a factor connects them", () => {
  for (const mixed of [["10 km", "500 m"], ["2小时", "30分钟"], ["10%", "10"], ["1 GB", "900 MB"], ["1 KB", "1 KiB"], ["3 s", "300 ms"], ["2 days", "4 h"], ["1 kg", "900 g"], ["5 °C", "41 °F"], ["3本", "3件"], ["10 km", "fast"], ["10 Mbps", "10 MB/s"]]) assert.equal(unitOf(mixed), NONE, mixed.join())
  // A closed list: letters keep their case and an unknown word ends the column.
  for (const cell of ["10 AM", "5 Oct", "7B", "42A", "2x", "5 KM", "5 M", "5 widgets", "5 km away", "3.5 (est.)", "10 constructor", "10 toString", "10 __proto__"]) assert.equal(unitOf([cell, cell]), cell.includes("__proto__") ? "unsafe_content" : NONE, cell)
})

test("a unit in the heading counts for cells without one", () => {
  assert.equal(unitOf(["5", "7.5"], "Price ($)"), "USD")
  assert.equal(unitOf(["5", "7 kg"], "重量（kg）"), "kg")
  assert.equal(unitOf(["5", "7"], "Share (%)"), "%")
  assert.equal(unitOf(["5 g", "7"], "Weight (kg)"), NONE)
  // The heading and the cells name two units, so one of them is wrong.
  for (const [heading, ...cells] of [["Cost (EUR)", "$10", "$20"], ["Cost (€)", "10 USD", "20 USD"], ["Weight (kg)", "5 g", "7 g"], ["Time (h)", "20 min", "45 min"], ["Share (%)", "$5", "$6"], ["金额（万元）", "¥10", "¥20"]]) assert.equal(unitOf(cells, heading), NONE, heading)
  for (const [unit, heading, ...cells] of [["EUR", "Cost (EUR)", "€10", "20 EUR"], ["kg", "Weight (kilograms)", "5 kg", "7"], ["CNY", "Price (CNY)", "¥10", "¥20"], ["CNY", "价格（元）", "¥10", "20元"], ["JPY", "Price (JPY)", "¥900", "800"], ["CNY", "Price (¥)", "10元", "20元"]]) assert.equal(unitOf(cells, heading), unit, heading)
  // Words that are no unit change nothing.
  assert.equal(unitOf(["5", "7"], "Visitors (thousands)"), "")
  assert.equal(unitOf(["5", "7"], "Room (east)"), NONE)
})

test("an empty cell is missing, and any other text ends the column", () => {
  assert.equal(valuesOf(["$5", "", "$7"]), NONE)
  assert.equal(valuesOf(["$5", "", ""]), NONE)
  for (const text of ["-", "—", "N/A", "TBD", "varies", "free", "?", "null"]) assert.equal(unitOf(["$5", text, "$7"]), NONE, text)
})

test("money with one point and three digits after it can be thousands, so the column stays text", () => {
  for (const cells of [["1.234 €", "999 €"], ["$1.234", "$2"], ["12.500 EUR", "8.000 EUR"], ["£3", "", "£999.999"], ["1.234元", "5元"]]) assert.equal(unitOf(cells), NONE, cells.join())
  assert.equal(unitOf(["1.234", "2.5"], "Price (€)"), NONE)
  // These have one meaning only.
  assert.deepEqual(valuesOf(["$0.125", "$0.002"]), [0.125, 0.002])
  assert.deepEqual(valuesOf(["$1,234.50", "$1.23", "$1.2345"]), [1234.5, 1.23, 1.2345])
  assert.deepEqual(valuesOf(["1.234 km", "2.5 km"]), [1.234, 2.5])
})

// ---------------------------------------------------------------- what is no quantity

test("dates, clock times, versions, codes, phone numbers and ranks are no quantities", () => {
  for (const cells of [
    ["2026-12-29", "2026-12-30"], ["12/29/2026", "12/30/2026"], ["2026年12月", "2026年11月"], ["12月5日", "12月6日"], ["2026年", "2025年"], ["3月", "4月"], ["Dec 29", "Dec 30"], ["29 Dec", "30 Dec"], ["10:30", "11:45"], ["8时", "9时"], ["1980s", "1990s"], ["2026.12.29", "2026.12.30"],
    ["#1042", "#1043"], ["00123", "00124"], ["SKU-99", "SKU-98"], ["v1.2.3", "v1.2.4"], ["1.2.3", "1.2.4"], ["A12", "A13"], ["12号", "13号"], ["007", "12"],
    ["555-0199", "555-0142"], ["+1 415 555 0100", "+1 415 555 0101"], ["(415) 555-0100", "(415) 555-0101"], ["5550100123", "5550100124"],
    ["1st", "2nd"], ["第1名", "第2名"], ["#1", "#2"], ["-5", "-6"], ["-5", "6"], ["−5", "6"], ["-3%", "4%"], ["-10元", "4元"],
  ]) assert.equal(unitOf(cells), NONE, cells.join())
})

test("whole numbers under a heading that names a code, a date or a rank are no quantities", () => {
  for (const heading of ["ID", "Book ID", "bookId", "book_id", "UUID", "ISBN", "SKU", "Postal code", "ZIP", "Phone", "Mobile", "Year", "Fiscal year", "FY", "Date", "Day", "Month", "Quarter", "Rank", "Ranking", "Position", "Place", "Seed", "Version", "Build", "Serial", "Port", "Latitude", "Room", "Gate", "Platform", "Line", "Flight", "Train", "Chapter", "Page", "Level", "Floor", "Seat", "Index",
    "#", "No.", "No", "Number", "Order", "Step", "Stop", "Order number", "Order No.", "Ticket #", "Account", "编号", "商品编号", "邮编", "电话号码", "年份", "年度", "日期", "排名", "名次", "版本", "房间号码", "车次"]) assert.equal(unitOf(["412", "87"], heading), NONE, heading)
  // Only a known unit in the heading overrides identifier words.
  for (const [heading, unit, ...cells] of [["Day", NONE, "3 h", "4 h"], ["Pages", "", "412", "87"], ["Days", "", "12", "9"], ["Seats", "", "40", "62"], ["Stops", "", "12", "9"], ["Cost per day", NONE, "12", "9"], ["Number of books", NONE, "12", "9"], ["Visitors", "", "412", "87"], ["数量", "", "12", "9"], ["Year (kg)", "kg", "12", "9"], ["Dates sold", "", "12", "9"]]) assert.equal(unitOf(cells, heading), unit, heading)
})

test("a compact date is no quantity, and eight digits that are no date can be one", () => {
  for (const heading of ["Due", "When", "Opened"]) for (const cells of [["20261229", "20261230"], ["20240229", "", "20261231"]]) assert.equal(unitOf(cells, heading), NONE, heading)
  assert.equal(reasonOf([{ Task: "Read", Due: 20261229 }, { Task: "Write", Due: 20261230 }]), NONE)
  for (const cells of [["20261229", "20261330"], ["20260229", "20260301"], ["20261229", "412"], ["20,261,229", "20,261,230"], ["12345678", "87654321"]]) assert.equal(unitOf(cells, "Visitors"), "", cells.join())
  assert.equal(unitOf(["$20261229", "$20261230"], "Budget"), "USD")
})

test("more headings that name something: releases, tickets, people, batches, calls and standings", () => {
  for (const [heading, ...cells] of [["Release", "1.2", "1.3", "1.10"], ["Latest release", "1.2", "1.10"], ["Employee", "1001", "1002"], ["Ticket", "1001", "1002"], ["Support ticket", "1001", "1002"], ["Batch", "1001", "1002"], ["Case", "1001", "1002"], ["Member", "1001", "1002"], ["Landline", "5550199", "5550123"], ["Call", "5550199", "5550123"],
    ["PIN", "1234", "9876"], ["Door PIN", "1234", "9876"], ["Standing", "1", "3", "2"], ["Standing (east)", "1", "3", "2"], ["Season", "4", "7"], ["Episode", "12", "3"], ["座机", "5550199", "5550123"]]) assert.equal(unitOf(cells, heading), NONE, heading)
  // Plurals count things. A cell unit alone cannot override an identifier.
  for (const [heading, unit, ...cells] of [["Tickets", "", "412", "87"], ["Members", "", "412", "87"], ["Ticket price", NONE, "12", "9"], ["Batch size", NONE, "64", "128"], ["Cost per call", NONE, "12", "9"], ["Call", NONE, "12 min", "9 min"], ["Season", NONE, "$120", "$90"]]) assert.equal(unitOf(cells, heading), unit, heading)
})

test("years, long digits and row numbers stay text in any column", () => {
  assert.equal(unitOf(["2024", "2025", "2026"], "Season"), NONE)
  assert.equal(unitOf(["1999", "2101"], "Visitors"), "")
  assert.equal(unitOf(["2,024", "2,025"], "Visitors"), "")
  assert.equal(unitOf(["$2024", "$2025"], "Price"), "USD")
  assert.equal(unitOf(["5550100123", "12"], "Desk"), NONE)
  assert.equal(unitOf(["1", "2", "3"], "Entry"), NONE)
  assert.equal(unitOf(["1", "3", "2"], "Entry"), "")
  assert.equal(unitOf(["1", "2"], "Entry"), "")
  assert.equal(compilePlainTable(md(["Count", "Name"], ["40", "a"], ["7", "b"])).table.columns[0].unit, "")
  assert.equal(compilePlainTable(md(["Fare", "Name"], ["$40", "a"], ["$7", "b"])).table.columns[0].unit, "USD")
})

test("one good column is enough, and the others stay text", () => {
  const { ok, table } = compilePlainTable(md(["ID", "Date", "Change", "Fare", "Speed"], ["101", "2026-12-29", "-4%", "$5", "10 km"], ["102", "2026-12-30", "3%", "$6", "900 m"]))
  assert.equal(ok, true)
  assert.deepEqual(table.columns.map(({ unit }) => unit), [undefined, undefined, undefined, "USD", undefined])
  assert.deepEqual(table.rows.map(({ values }) => values), [{ c4: 5 }, { c4: 6 }])
})

// ---------------------------------------------------------------- what is no single simple table

test("a refusal has the reason of the first rule that fails", () => {
  const cases = {
    no_table: ["", "   ", "Take the tram.", "a | b\nc | d", "```\n" + good + "\n```", "~~~md\n" + good, good.replace(/^/gm, "> "), good.replace(/^/gm, "    "), "| Route | Fare |\n| --- |\n| a | $5 |\n| b | $6 |", '{"Route":"Tram"}', '"text"', 7, null, undefined, true, Symbol("x"), () => 1, { Route: "Tram" }, new Map(), 5n, new Uint8Array(4), "# Fares | today\n|---|---|\n| a | $5 |", "[null,null]"],
    malformed_json: ['[{"Route":"Tram 4","Fare":"$2.50"},', "[{Route: 1}]", '{"a":', "[1,", '[{"Fare":NaN}]', `${JSON.stringify([{ a: 1 }])} and more`],
    malformed_table: [good + "\n| Ferry | 18 min |", good + "\n| Ferry | 18 min | $6 | x |", good + "\nFerry", md(["Route", "Fare"]), md(["Route", "Fare"], ["Tram", "$5"]), md(["Route", ""], ["a", "$5"], ["b", "$6"]), good + "\n    | Ferry | 18 min | $6 |", "[]", "[1,2]", "[[1,2],[3,4]]", '["a","b"]', [null, null], [[1, 2], [3, 4]],
      '[{"a":"$1"}]', '[{"a":"x","b":"$1"},{"a":"y"}]', '[{"a":"x","b":"$1"},{"a":"y","c":"$1"}]', '[{"a":"x","b":"$1"},{"a":"y","b":"$1","c":1}]', '[{"a":"x","b":{"c":1}},{"a":"y","b":{"c":2}}]', '[{"a":"x","b":[1]},{"a":"y","b":[1]}]', '[{"a":"x","b":5},null]', "[{},{}]", '[{"a":"x","":5},{"a":"y","":6}]', '[{"a":"x","b":1e999},{"a":"y","b":4}]'],
    multiple_tables: [`${good}\n\n${good}`, `${good}\n\nOr this:\n\n${good}`],
    extra_text: [`Here are the fares:\n\n${good}`, `${good}\n\nThe tram is faster.`, `# One\n\n# Two\n\n${good}`, `${good}\n\n## After`, `${good}\n\n---`, `${good}\n\n\`\`\`\ncode\n\`\`\``],
    no_comparable_column: [md(["Route", "Note"], ["a", "quiet"], ["b", "loud"])],
  }
  for (const [reason, inputs] of Object.entries(cases)) for (const input of inputs) assert.equal(reasonOf(input), reason, String(input))
  // The order of the rules.
  assert.equal(reasonOf(`Text\n\n${good}\n\n${good}\n| x |`), "multiple_tables")
  assert.equal(reasonOf(`Text\n\n${good}\n| x |`), "malformed_table")
  assert.equal(reasonOf(`<b>x</b>\n\n${good}\n\n${good}`), "unsafe_content")
  // A message never repeats the input.
  const secret = compilePlainTable(md(["Route", "Zanzibar"], ["Quixotic", "a"], ["Quagmire", "b"]))
  assert.equal(/Zanzibar|Qui|Qua/.test(secret.message), false)
})

test("other forms of the same table", () => {
  const events = compilePlainTable(good).events
  for (const text of [`\n\n${good}\n\n`, good.replaceAll("\n", "\r\n"), good.replaceAll("\n", "\r"), `\uFEFF${good}`, good.replace(/^/gm, "   "), good.replace(/^\| | \|$/gm, ""), good.replaceAll("---", ":-:")]) assert.deepEqual(compilePlainTable(text).events, events, JSON.stringify(text))
  assert.equal(compilePlainTable(`# Fares #\n${good}`).table.label, "Fares")
  assert.equal(compilePlainTable(good).table.label, "Table")
  assert.equal(compilePlainTable(md(["", "Fare"], ["a \\| b", "$5"], ["c", "$6"])).table.rows[0].cells.c1, "a | b")
})

test("limits: the largest table passes and one more does not", () => {
  assert.deepEqual({ ...PLAIN_TABLE_LIMITS }, { maxSource: 262_144, maxRows: 1_000, maxColumns: 32, maxCell: 500 })
  assert.ok(Object.isFrozen(PLAIN_TABLE_LIMITS))
  const rows = (count) => Array.from({ length: count }, (_, i) => ({ a: `x${i}`, b: 5 }))
  const wide = (count) => [1, 2].map(() => Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, 5])))
  for (const convert of [(value) => value, JSON.stringify, (list) => md(Object.keys(list[0]), ...list.map(Object.values))]) {
    assert.deepEqual([1_000, 1_001].map((count) => reasonOf(convert(rows(count)))), ["converted", "too_large"])
    assert.deepEqual([32, 33].map((count) => reasonOf(convert(wide(count)))), ["converted", "too_large"])
    assert.deepEqual([500, 501].map((length) => reasonOf(convert([{ a: "x".repeat(length), b: 5 }, { a: "y", b: 6 }]))), ["converted", "too_large"])
    assert.deepEqual([500, 501].map((length) => reasonOf(convert([{ a: "y", ["x".repeat(length)]: 5 }, { a: "y", ["x".repeat(length)]: 6 }]))), ["converted", "too_large"])
  }
  assert.deepEqual([good.length, good.length - 1].map((maxSource) => reasonOf(good, { maxSource })), ["converted", "too_large"])
  assert.equal(reasonOf(`# ${"x".repeat(501)}\n${good}`), "too_large")
  assert.equal(reasonOf([{ a: "x".repeat(300), b: 5 }, { a: "y", b: 5 }], { maxSource: 100 }), "too_large")
  assert.equal(reasonOf(new Array(50_000_000)), "too_large")
  // Only a wrong option of the host throws.
  for (const options of [{ surfaceId: "" }, { surfaceId: "a b" }, { epoch: "é" }, { maxRows: -1 }, { maxRows: 1.5 }, { maxCell: NaN }, { maxSource: "9" }]) assert.throws(() => compilePlainTable(good, options), RangeError)
})

// ---------------------------------------------------------------- hostile content

test("unsafe content never becomes a card, wherever it is", () => {
  const payloads = ["<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "<b>x</b>", "a<br>b", "</td>", "<!-- x -->", "<?xml", "<https://example.com>", "&lt;script&gt;", "&amp;lt;script&gt;", "&#60;script>", "&#x3c;script>", "&#x26;lt;script>", "&#38;#60;script>", "&amp;#x26;lt;img src=x>", "java&#x26;#115;cript:alert(1)", "<**script>", "java`script:alert(1)", "javascript:alert(1)", "JaVaScRiPt:alert(1)", "java script:alert(1)", "java\tscript:alert(1)", "javascript&colon;alert(1)", "[x](javascript:alert(1))", "vbscript:x", "data:text/html,x", "[x](data:text/html;base64,eA==)",
    "data:image/svg+xml,x", "![x](https://example.com/a.png)", "${name}", 'x" onclick="alert(1)', "onmouseover = go()", "a\u0000b", "a\u001bb", "a\u007fb", "a\u202eb", "a\u2066b", "__proto__", "constructor.prototype", 'constructor["prototype"]']
  for (const payload of payloads) {
    for (const input of [md(["Route", "Fare"], [payload, "$5"], ["b", "$6"]), md([payload, "Fare"], ["a", "$5"], ["b", "$6"]), `# ${payload}\n\n${md(["Route", "Fare"], ["a", "$5"], ["b", "$6"])}`, [{ Route: payload, Fare: "$5" }, { Route: "b", Fare: "$6" }], [{ [payload]: "a", Fare: "$5" }, { [payload]: "b", Fare: "$6" }], [{ Route: "a", Fare: "$5", x: { y: [payload] } }, { Route: "b", Fare: "$6", x: 1 }]]) {
      assert.equal(reasonOf(input), "unsafe_content", JSON.stringify(input))
      if (typeof input !== "string") assert.equal(reasonOf(JSON.stringify(input)), "unsafe_content", JSON.stringify(input))
    }
  }
  for (const key of ["__proto__", "constructor", "prototype"]) {
    assert.equal(reasonOf(md(["Route", key], ["a", "$5"], ["b", "$6"])), "unsafe_content")
    assert.equal(reasonOf(`[{"Route":"a","${key}":"$5"},{"Route":"b","${key}":"$6"}]`), "unsafe_content")
    assert.equal(reasonOf(`[{"Route":"a","Fare":5,"x":{"${key}":{"polluted":true}}},{"Route":"b","Fare":6,"x":1}]`), "unsafe_content")
    assert.equal(reasonOf([{ Route: "a", Fare: 5, [key]: 1, ...Object.defineProperty({}, "z", { value: 1 }) }, { Route: "b", Fare: 6, [key]: 1 }]), "unsafe_content")
  }
  assert.deepEqual([{}.polluted, Object.keys(Object.prototype)], [undefined, []])
  // Text that only looks close to it is legal.
  for (const text of ["a < b", "x > y", "< 5", "once = 1", "Data: text", "The prototype", "Constructor", "a &copy; b", "A & B", "on time", "$ {x}"]) assert.equal(reasonOf(md(["Route", "Fare"], [text, "$5"], ["b", "$6"])), "converted", text)
  assert.equal(reasonOf(md(["Constructor", "Points"], ["a", "50"], ["b", "61"])), "converted")
  // A template of another language is text like any other. Nothing here or in a renderer reads it.
  for (const text of ["{{ user.name }}", "<%= user.name %>"]) assert.equal(compilePlainTable(md(["Route", "Fare"], [text, "$5"], ["b", "$6"])).table.rows[0].cells.c1, text)
})

test("ordinary getters stay idle and throwing proxies and cycles are refused", () => {
  let ran = 0
  const row = () => ({ a: "x", b: 5 }), cycle = [row(), row()]
  cycle[1].b = cycle
  const { proxy, revoke } = Proxy.revocable([], {})
  revoke()
  class Row { a = "x"; b = 5 }
  const trap = () => { throw new Error("trap") }
  const inputs = [
    [row(), { a: "x", get b() { ran++; return 5 } }], [row(), Object.assign(Object.create({ c: 1 }), row())], [new Row(), new Row()], cycle, proxy, new Proxy([row(), row()], { get: trap }), new Proxy([row(), row()], { ownKeys: trap }), new Proxy([row(), row()], { getPrototypeOf: trap, getOwnPropertyDescriptor: trap }),
    [row(), new Proxy(row(), { ownKeys: trap })], [row(), , row()], Object.assign([row(), row()], { extra: 1 }), [row(), { a: "x", b: NaN }], [row(), { a: "x", b: undefined }], [row(), { a: "x", b: 5n }], [row(), { a: "x", b: Symbol("x") }], [row(), { a: "x", b: () => ran++ }], [row(), { a: "x", b: { toString: () => ran++, toJSON: () => ran++ } }], [row(), { ...row(), [Symbol("x")]: 1 }], [row(), new Date(0)],
  ]
  for (const input of inputs) assert.ok(["malformed_table", "no_table"].includes(reasonOf(input)))
  assert.equal(ran, 0)
  // Later changes of the host's array do not reach the result.
  const rows = [row(), row()], result = compilePlainTable(rows)
  rows[0].b = -1
  assert.equal(result.table.rows[0].values.c2, 5)
})

test("random broken and hostile text: no exception, and what converts is accepted by a session", () => {
  const next = random(20261230), pick = (items) => items[Math.floor(next() * items.length)]
  const parts = ["|", "|", "|", "\n", "\n", "---", " --- |", ":", "\\", " ", "$5", "7 km", "12", "-3", "1,234", "%", "元", "#", "[", "]", "(", ")", "{", "}", '"', "a", "Fare", "`", "**", "&lt;", "&", "<", "javascript:", "\u0000", "\ud800", "😀", ",", "[{", "}]", '"a":', "null", "```", ">", "\r", "\t", "__proto__"]
  let converted = 0
  for (let i = 0; i < 20_000; i++) {
    let text = i % 2 ? "" : pick([good, JSON.stringify([{ a: "x", b: "$5" }, { a: "y", b: "$6" }])])
    for (let n = Math.floor(next() * (i % 2 ? 30 : 4)); n > 0; n--) {
      const at = Math.floor(next() * (text.length + 1))
      text = text.slice(0, at) + pick(parts) + text.slice(at + Math.floor(next() * 3))
    }
    const result = compilePlainTable(text)
    if (!result.ok) continue
    converted++
    const session = createSurfaceSession()
    for (const event of result.events) assert.equal(session.receive(event).outcome, "applied", JSON.stringify(text))
  }
  assert.ok(converted > 1_000, String(converted))
})

test("the time grows with the length and not with its square", () => {
  for (const mark of ["**", "`"]) {
    const run = "`**".repeat(50_000) + mark
    assert.equal(plainText("1" + run + "2"), "1" + mark + "2")
    assert.equal(plainText("１," + run + "２"), "１," + mark + "２")
    assert.equal(plainText("a" + run + "b"), "ab")
  }
  const time = (text) => { const from = process.cpuUsage().user; for (let i = 0; i < 3; i++) compilePlainTable(text, { maxSource: 1e7, maxCell: 1e7 }); return (process.cpuUsage().user - from) / 3000 }
  for (const piece of ["[", "[a](", "on", "onabc ", "&#0", "#", " #", "|", "| - ", "java", "j ", "1,111", "`", "\\", "&amp;", "constructor", "constructor ", ":-", "\t", "_", "per "]) {
    const texts = (length) => { const long = piece.repeat(Math.ceil(length / piece.length)); return [md(["Route", "Fare"], [long, "$5"], ["b", "$6"]), md(["Route", long], ["a", "5"], ["b", "6"]), `# ${long}\n${good}`, long] }
    for (const [i, text] of texts(200_000).entries()) {
      const spent = time(text)
      // A slow computer may need longer. Then a quarter of the length has to take clearly less than a square would allow.
      if (spent >= 250) { const quarter = time(texts(50_000)[i]); assert.ok(spent < quarter * 8, `${piece} ${quarter} ms, then ${spent} ms`) }
    }
  }
})

// ---------------------------------------------------------------- the session

test("the events apply without a fault, a replay adds nothing, and a new answer replaces the card", () => {
  const traces = [], session = createSurfaceSession({ onTrace: (trace) => traces.push(trace) }), first = compilePlainTable(good), again = compilePlainTable(good)
  assert.deepEqual(first, again)
  assert.deepEqual(first.events.map((event) => session.receive(event).outcome), ["applied", "applied", "applied"])
  assert.deepEqual(traces.filter(({ code }) => code), [])
  const view = session.surface("table"), shot = view.snapshot()
  // A cut connection sends everything again, or a part of it, as text.
  for (const event of [...again.events, ...again.events.slice(1)]) assert.equal(session.receive(JSON.stringify(event)).outcome, "stale")
  assert.equal(view.snapshot(), shot)
  assert.deepEqual(nodesOf(view).map(({ id, type }) => [id, type]), [["t", "table"], ["r1", "row"], ["r2", "row"]])
  assert.deepEqual(view.getNode("r1").props.values, { c2: 24, c3: 2.5 })
  assert.equal(view.info().status, "completed")
  const next = compilePlainTable(good.replace("$2.50", "$2.75"))
  assert.notEqual(next.table.epoch, first.table.epoch)
  for (const event of next.events) assert.equal(session.receive(event).outcome, "applied")
  assert.deepEqual([nodesOf(session.surface("table")).length, session.surface("table").getNode("r1").props.cells.c3], [3, "$2.75"])
})

test("rows go out in updates of 256, always at the same place", () => {
  for (const [count, updates] of [[2, 1], [256, 1], [257, 2], [1_000, 4]]) {
    const { events, table } = compilePlainTable(Array.from({ length: count }, (_, i) => ({ stop: `s${i}`, wait: `${i % 7} min` })))
    const patches = events.filter(({ type }) => type === "surface.updated")
    assert.equal(patches.length, updates)
    patches.forEach(({ data }, n) => {
      assert.deepEqual([data.baseRevision, data.nextRevision, data.patch[0].node.id], [n, n + 1, `r${n * 256 + 1}`])
      assert.ok(data.patch.length <= 256)
    })
    const session = createSurfaceSession()
    for (const event of events) assert.equal(session.receive(event).outcome, "applied")
    assert.deepEqual([session.surface("table").size, table.rows.length, session.surface("table").info().revision], [count + 1, count, updates])
  }
})

test("the host names the surface and the run, and no node takes the name of the surface", () => {
  for (const [surfaceId, node, row] of [["message-7", "t", "r1"], ["t", "t0", "r1"], ["r1", "t", "row-1"], ["r2", "t", "row-1"], ["r0", "t", "r1"]]) {
    const { table, events } = compilePlainTable(good, { surfaceId, epoch: "run-1" }), session = createSurfaceSession()
    for (const event of events) assert.equal(session.receive(event).outcome, "applied")
    assert.deepEqual([table.surfaceId, table.epoch, table.rows[0].id, nodesOf(session.surface(surfaceId)).map(({ id }) => id).slice(0, 2)], [surfaceId, "run-1", row, [node, row]])
  }
})

test("there is one table parser, and both compilers use it", () => {
  const folder = new URL("../src/", import.meta.url), files = readdirSync(folder).map((name) => [name, readFileSync(new URL(name, folder), "utf8")])
  for (const name of ["cellsOf", "readRule", "plainText", "decode", "titled"]) assert.deepEqual(files.filter(([, text]) => new RegExp(`(?:function|const) ${name}\\b`).test(text)).map(([file]) => file), ["table-text.ts"], name)
  for (const file of ["compile.ts", "plain-table.ts"]) assert.match(files.find(([name]) => name === file)[1], /import \{[^}]*\bcellsOf\b[^}]*\breadRule\b[^}]*\} from "\.\/table-text\.ts"/)
})

test("known heading units override identifiers and ranks", () => {
  for (const [title, unit] of [["ISBN13"], ["年份 (years)", "year"], ["Rank (%)", "%"], ["ID (kg)", "kg"],
    ["Version (h)", "h"], ["Phone (%)", "%"], ["Identifier (%)", "%"], ["Name"]]) {
    assert.equal(unitOf(["4", "2"], title), unit ?? NONE)
    const { table } = compilePlainTable([{ [title]: 4, Cost: 5 }, { [title]: 2, Cost: 6 }])
    assert.deepEqual(table.columns.map(column => column.unit), [unit, ""], title)
    assert.deepEqual(table.rows.map(row => row.values), unit ? [{ c1: 4, c2: 5 }, { c1: 2, c2: 6 }] : [{ c2: 5 }, { c2: 6 }])
  }
})

test("incomplete quantities stay text", () => {
  assert.equal(reasonOf([2, null, 4].map(Cost => ({ Name: "x", Cost }))), NONE)
})

test("quantity order is immaterial", () => {
  for (const first of [true, false]) {
    const result = compilePlainTable([4, 6].map((Cost, i) => first ? { Cost, Name: names[i] } : { Name: names[i], Cost }))
    assert.equal(result.ok, true)
    assert.equal(result.table.columns[first ? 0 : 1].unit, "")
  }
})

test("unsafe JSON integers refuse the table", () => {
  const input = '[{"id":9007199254740993,"Cost":5},{"id":9007199254740995,"Cost":6}]'
  assert.equal(reasonOf(input), "malformed_table")
  assert.equal(compilePlainTable(input.replace(/\d{16}/g, '"$&"')).table.rows[0].cells.c1, "9007199254740993")
})

test("inline marks cannot join digits", () => {
  for (const cell of ["1**2", "1`2", "1**2**3", "1`2`3"]) {
    assert.equal(unitOf([cell, "4"]), NONE)
    assert.equal(compilePlainTable(md(["Note", "Cost"], [cell, "2"], ["b", "4"])).table.rows[0].cells.c1, cell)
  }
})

test("array proxy traps are observable and documented", () => {
  let reads = 0
  const input = new Proxy([{ Cost: 4, Name: "a" }, { Cost: 6, Name: "b" }], {
    get(target, key) { reads++; return Reflect.get(target, key) },
  })
  compilePlainTable(input)
  assert.ok(reads > 0)
  assert.match(readFileSync(new URL("../docs/API.md", import.meta.url), "utf8"), /Proxy traps can run/)
})

test("digits separate identifier words", () => {
  const titles = [
    "ISBN13Code", "SKU2Code", "ID2Number", "isbn13code", "sku22item", "part2id", "item2sku3x", "Zip4Area",
    "Phone2Home", "Rank2Group", "Version3Beta", "ean13", "ISBN13", "id2", "FY2026", "Code42",
    "ID", "bookId", "Book ID", "Postal code", "Order number", "SKU", "Phone", "Rank", "Year", "Name",
    "Identifier", "Identifiers", "ID (kg)", "Rank (%)", "Version (h)", "Phone (%)", "Code (km)", "Year (kg)",
    "Phone price2 (USD)", "Route length2 (km)", "Flight duration2 (h)", "Phone overpriced (USD)",
    "Flight duration ID (h)", "Route length code (km)", "Price rank (%)", "ISBN13Code (kg)", "Phone2Price (USD)", "Flight4Duration (h)",
  ]
  for (const title of titles) assert.equal(unitOf(["4", "2"], title), /\((kg|%|h|km|USD)\)$/.exec(title)?.[1] ?? NONE, title)
})

test("a quantity word can qualify a named subject", () => {
  const titles = [
    "Flight duration (h)", "Route length (km)", "Phone price (USD)", "flightDuration (min)", "route_length (m)",
    "PHONE PRICE (EUR)", "Train speed (km)", "Room area (m)", "Seat width (m)", "Mobile weight (kg)",
    "Line length (km)", "Flight cost (USD)", "Phone battery capacity (L)", "Gate height (m)", "Track distance (km)",
    "Price", "Tickets", "Ticket price", "Cost per day", "Number of books", "Days", "Pages", "Stops", "Seats",
    "Visitors", "Paid", "Grid", "Liquid", "Video", "Season (USD)", "Day (h)", "Call (min)", "Time (h)",
    "Length (km)", "Weight (kg)", "Amount", "Total", "Cost2", "Q2 sales", "2026 revenue",
  ]
  assert.deepEqual(titles.filter(title => unitOf(["4", "2"], title) === NONE), ["Ticket price", "Cost per day", "Number of books"])
})

test("paired marks beside currency and punctuation preserve quantities", () => {
  for (const [cell, other] of [
    ["$**2**", "$4"], ["**2**%", "4%"], ["€**2**", "€4"], ["£`2`", "£4"], ["`2`%", "4%"],
    ["**2**kg", "4kg"], ["**2** km", "4 km"], ["**$2**", "$4"], ["`2`", "4"], ["**2**", "4"],
    ["$2", "$4"], ["[2](x)%", "4%"],
  ]) assert.deepEqual(valuesOf([cell, other]), [2, 4], cell)
})

test("links cannot splice numeric fragments", () => {
  const cells = ["1[](x)2", "3[]()5", "7[](a)[](b)8", "1[2](x)", "[1](x)2", "1[2](x)3",
    "[1](x)[2](y)", "$2[](x)5", "1[](x)2%", "1[](x)2 kg", "1[](x).2", "1.[](x)2", "1[](x)234", "[1](x)234"]
  assert.deepEqual(cells.filter(cell => unitOf([cell, cell]) !== NONE), [])
  for (const cell of ["[2](x)", "[**2**](x)", "[`2`](x)", "[2]()", "**2**", "2"]) assert.deepEqual(valuesOf([cell, "4"]), [2, 4])
})

test("a link beside a number shows its label and never its address", () => {
  const cells = [["Report 2022[3](https://example.org/ref-3)", "Report 2022 3"], ["1[](x)2", "1 2"], ["1[2](x)3", "1 2 3"],
    [`2022[3](https://example.org/${"a".repeat(600)})`, "2022 3"], ["see [2](x) of 5", "see 2 of 5"]]
  for (const label of ["8", "**8**", "`8`"]) {
    for (const target of ['https://example.org/p0 "ref"', "https://example.org/p0_(b)", "a(b(c)) 'note'", "x (ref)", "x"]) {
      const link = `[${label}](${target})`
      cells.push([`35${link}`, "35 8"], [`${link}9`, "8 9"], [`35${link}9`, "35 8 9"])
    }
  }
  cells.push(["35[**8**](x)[`9`](y)", "35 8 9"], ["3.[**8**](x)", "3. 8"], ["1[2](broken", "1[2](broken"])
  for (const [cell, shown] of cells) {
    const input = md(["Name", "Cost"], [cell, "5"], ["b", "6"])
    assert.equal(compilePlainTable(input).table.rows[0].cells.c1, shown, cell)
    assert.equal(compileDocument(input).root.children[0].children[0].cells.c1, shown, cell)
  }
})

test("JSON range uses the original decimal magnitude", () => {
  const input = n => `[{"id":${n},"Cost":5},{"id":4,"Cost":6}]`
  for (const sign of ["", "-"]) {
    for (const n of ["9007199254740991.1", "9007199254740991.00001", "9007199254740991.49",
      "90071992547409911e-1", "9.0071992547409911E+15", "0.090071992547409911e17", "9007199254740992"]) {
      assert.equal(reasonOf(input(sign + n)), "malformed_table", sign + n)
      assert.equal(compilePlainTable(input(JSON.stringify(sign + n))).table.rows[0].cells.c1, sign + n)
    }
    for (const n of ["9007199254740991", "9007199254740991.0", "9007199254740990.9", "90071992547409910e-1",
      "9.007199254740991e15", "0.009007199254740991e18", "42.5", "1e-30"]) assert.equal(reasonOf(input(sign + n)), "converted", sign + n)
  }
  assert.equal(reasonOf(input('9007199254740991.1,"id":1')), "converted")
})

test("identifier boundaries survive acronyms, digits and units", () => {
  const titles = ["ISBNCode", "SKUGroup", "UUIDValue", "EANItem", "UPCLabel", "HTTPCode", "ZIPArea",
    "itemIDNumber", "baseURLRank", "FYStart", "ID2Group", "part3Code", "orderID", "RankChange",
    "Item ID weight", "ProductCodeCost", "VersionSize", "ISBN13Value", "ZIP4", "DateAdded"]
  for (const title of titles) for (const suffix of ["", " (kg)"]) {
    const key = title + suffix
    for (const unit of ["", " kg"]) {
      const rows = [17, 43].map(x => ({ [key]: x + unit, Cost: x }))
      assert.deepEqual(compilePlainTable(rows).table.columns.map(c => c.unit), [suffix ? "kg" : undefined, ""], key + unit)
    }
  }
})

test("units qualify measurements without a quantity vocabulary", () => {
  const pairs = [["Flight delay", "min"], ["Room temperature", "°C"], ["Room occupancy", "%"], ["Seat depth", "cm"],
    ["Train acceleration", "m/s"], ["Track clearance", "mm"], ["Gate opening", "cm"], ["Platform slope", "%"],
    ["Route elevation", "m"], ["Line impedance", "%"], ["Flight duration", "h"], ["Room area", "m²"],
    ["Seat width", "m"], ["Phone price", "USD"], ["Route length", "km"]]
  for (const [title, unit] of pairs) {
    for (const key of [title, title + " (" + unit + ")", title + " [" + unit + "]"]) {
      const cells = [17, 43].map(x => key === title ? x + " " + unit : x)
      assert.equal(unitOf(cells, key), key === title ? NONE : unit, key)
      const result = compilePlainTable(cells.map(v => ({ [key]: v, Name: "x" })))
      assert.equal(result.ok ? result.table.columns[0].unit : result.reason, key === title ? NONE : unit)
    }
  }
})

test("JSON preserves digits lost in decimal conversion", () => {
  for (const token of ["9007199254740990.9", "1e-400", "1.0000000000000001", "4.9999999999999999",
    "90071992547409909e-1", "0.1234567890123456789", "2e-324", "6e-324", "9007199254740991", "42.5", "0.1", "1e-30"]) {
    for (const sign of ["", "-"]) {
      const result = compilePlainTable(`[{"id":1,"id":${sign + token},"Cost":5},{"id":4,"Cost":6}]`)
      assert.equal(result.table.rows[0].cells.c1, sign + token)
      assert.deepEqual(result.table.rows[0].values, { c2: 5 })
    }
  }
})

test("identifier words in rate denominators still count", () => {
  for (const title of ["Revenue per year", "Sales per month", "Pages per week", "Rates per quarter", "Cost per flight",
    "Visits per room", "Cost per seat", "Fare per route", "Cost per day", "Cost per call", "Price per ticket", "Cost per order"]) {
    assert.equal(unitOf([17, 43], title), NONE, title)
    assert.equal(unitOf(["17 USD", "43 USD"], title), NONE, title)
  }
})

test("unit-qualified phone measurements retain their device meaning", () => {
  for (const [title, unit] of [["Phone price", "USD"], ["Phone battery capacity", "mAh"], ["Phone weight", "g"],
    ["Phone screen size", "cm"], ["Phone height", "mm"], ["Phone width", "cm"], ["Phone cost", "EUR"],
    ["Phone volume", "L"], ["Phone call duration", "s"], ["Phone speed", "GHz"], ["Phone mass", "g"],
    ["Phone charge time", "min"]]) {
    assert.equal(unitOf([17, 43], title + " (" + unit + ")"), unit, title)
    assert.equal(unitOf(["17 " + unit, "43 " + unit], title), NONE, title)
  }
})

test("identifier words survive ordinary bracketed qualifiers", () => {
  for (const title of ["Ticket No. [local]", "Account No. [US]", "Model No. [EU]", "Part Number [UK]",
    "Ref (local)", "Batch [active]", "Stock [SKU]", "Phone [home]", "Order ID", "Rank", "Date", "ISBN13", "Part [reference] region"]) {
    assert.equal(reasonOf([7, 19].map(n => ({ [title]: n, Name: "item" }))), NONE, title)
    assert.equal(unitOf([7, 19], title), NONE, title)
  }
})

test("known trailing units take precedence over identifier words", () => {
  for (const [title, unit] of [["Phone storage", "GB"], ["Day rate", "USD"], ["Gate 3 width", "m"], ["航班时长", "h"],
    ["Rank", "%"], ["Ticket No.", "kg"], ["ID", "s"], ["Model number", "cm"], ["Flight duration", "min"],
    ["Storage", "GB"], ["Price", "EUR"], ["Distance", "km"]]) {
    for (const key of [title + " (" + unit + ")", title + " [" + unit + "]"]) {
      assert.equal(unitOf([7, 19], key), unit, key)
      assert.equal(unitOf(["7 kg", "19 m"], key), NONE, key)
    }
  }
})

test("only round-tripping decimals get numeric sort keys", () => {
  for (const base of [12, 2, 3, 7, 24, 55, 101, 512, 999, 1543, 12001, 99999]) {
    for (const suffix of [".0000000000000001", ".12500000000000001", ".000", ".125", ".10"]) {
      const token = base + suffix, rounded = String(Number(token))
      const exact = suffix.length <= 4
      for (const first of [true, false]) {
        const row = cost => first ? `{"Cost":${cost},"Mass":4}` : `{"Name":"A","Cost":${cost},"Mass":4}`
        const result = compilePlainTable(`[${row(token)},${row(rounded)}]`)
        const cost = first ? "c1" : "c2", mass = first ? "c2" : "c3"
        assert.equal(result.table.rows[0].cells[cost], exact ? rounded : token)
        for (const { values } of result.table.rows) {
          assert.deepEqual(values, exact ? { [cost]: Number(token), [mass]: 4 } : { [mass]: 4 }, token)
        }
      }
    }
  }
})
