import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { compilePlainTable } from "../dist/compile.js"

// Labels come from the column's meaning and completeness, before serialization.
// Cross each case with five value sets, two column orders and two formats.
const corpus = []
for (let n = 0; n < 5; n++) {
  const a = 2 + n, b = 14 + n, c = 9 + n
  const cases = [
    ...["Cost", "Visitors", "Pages", "Distance (km)", "Weight (kg)", "Share (%)", "Price (USD)", "Duration (h)", "Tickets", "Seats", "Stops"].map(title => [true, title, [a, b, c]]),
    ...[" km", "小时", "天", "元", "%", " min", " kg", " m", " USD", " EUR", " s", " h"].map(unit => [true, "Amount", [a, b, c].map(x => x + unit)]),
    ...["$", "€", "£", "¥"].map(sign => [true, "Fare", [a, b, c].map(x => sign + x + ".50")]),
    [true, "Total", [a + ",010", b + ",300", "0"]],
    [true, "Length", [a + " km", b + "km", "0 km"]],
    [true, "Time", [a + " h", b + " hours", c + "小时"]],
    [true, "Distance (km)", [a, b + " km", c]],
    [true, "Price (CNY)", ["¥" + a, b + "元", c]],
    [true, "Ratio", [0, a / 10, b / 10]],
    [true, "Volume", [a + " L", b + " L", c + " L"]],
    [true, "Days", [0, a, b]],
    [false, "Cost per day", [a, b, c]],
    [false, "ISBN13", [a, b, c]],
    [false, "Item ID", [a, b, c]],
    [true, "年份 (years)", [2020 + n, 2021 + n, 2022 + n]],
    [true, "Rank (%)", [a, b, c]],
    [false, "Phone", [5550100 + n, 5550110 + n, 5550120 + n]],
    [false, "Version", ["1." + a, "1." + b, "2." + c]],
    [false, "Distance", [a + " km", b + " m", c + " km"]],
    [false, "Cost", [a, null, b]],
    [false, "Fare", ["$" + a, "", "$" + c]],
    [false, "Cost", [a + "**2", b, c]],
    [false, "Length", [a + "`2", b, c]],
    [false, "Date", [20260110 + n, 20260210 + n, 20260310 + n]],
    [false, "Price", ["$" + a, "€" + b, "$" + c]],
    [false, "Change", [a, -b, c]],
    [false, "Rank", [a + "%", b + "%", c + "%"]],
    [true, "Code (kg)", [a, b, c]],
    [false, "Time", [a + " h", "unknown", b + " h"]],
    [false, "Cost", [a, b, c], true],
  ]
  for (const [expected, title, values, unsafe] of cases) for (const first of [false, true]) {
    const rows = values.map((value, i) => {
      const Name = unsafe && !i ? "<script>0</script>" : "Sample " + n + "-" + i
      return first ? { [title]: value, Name } : { Name, [title]: value }
    })
    const markdown = [Object.keys(rows[0]), ["---", "---"], ...rows.map(Object.values)].map(row => "|" + row.join("|") + "|").join("\n")
    for (const input of [markdown, JSON.stringify(rows)]) corpus.push({ input, expected, unsafe })
  }
}

test("fixed table corpus", () => {
  assert.equal(createHash("sha256").update(JSON.stringify(corpus)).digest("hex"), "8a42a50b73c0714d89e08483cf68c426c5ff8b4e5bdc392a4fde84e977817adb")
  const counts = { tp: 0, fp: 0, tn: 0, fn: 0, unsafePassed: 0 }
  for (const { input, expected, unsafe } of corpus) {
    const { ok } = compilePlainTable(input)
    counts[ok ? expected ? "tp" : "fp" : expected ? "fn" : "tn"]++
    if (unsafe && ok) counts.unsafePassed++
  }
  assert.deepEqual(counts, { tp: 760, fp: 0, tn: 320, fn: 0, unsafePassed: 0 })
})
