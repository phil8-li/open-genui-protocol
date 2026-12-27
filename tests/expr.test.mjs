// The expression language: what it calculates, what it refuses, and that it always ends.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { evaluateExpr, EXPR_LIMITS, parseExpr, parseTemplate } from "../dist/compile.js"
import { list, random } from "./surface-fixtures.mjs"

const scope = { people: 4, price: 12.5, name: "Ada", open: true, none: null, zero: 0, empty: "", list: [3, 1, 2], nested: { a: { b: 7 } }, big: 1e300 }
const value = (source, data = scope) => {
  const result = evaluateExpr(source, data)
  return result.ok ? result.value : result.code
}
const table = (cases) => { for (const [source, expected] of cases) assert.deepEqual(value(source), expected, source) }
const refused = (source) => { const result = parseExpr(source); assert.equal(result.ok, false, source); return result.code }

test("arithmetic, order of operators and comparisons", () => table([
  ["1 + 2 * 3", 7], ["(1 + 2) * 3", 9], ["10 - 4 - 3", 3], ["2 * 3 % 4", 2], ["-people + 1", -3], ["- -2", 2], ["1.5e2 + .5", 150.5], ["people * price", 50], ["7 % -3", 1], ["0.1 + 0.2", 0.3], ["1.1 * 50", 55], ["-0", 0], ["0 * -1", 0],
  ["people > 3 && price < 13", true], ["1 < 2 == true", true], ["people == 4", true], ["people === '4'", false], ["people != 4 || open", true], ["!open", false], ["!!name", true], ["'a' < 'b'", true], ["none == null", true], ["list == list", true],
  ["open ? 'yes' : 'no'", "yes"], ["zero ? 1 : empty ? 2 : 3", 3], ["people > 5 ? 'many' : people > 3 ? 'some' : 'few'", "some"], ["none ?? 'x'", "x"], ["missing ?? 5", 5], ["zero || 9", 9], ["zero ?? 9", 0], ["empty || name", "Ada"], ["missing == null", false],
]))

test("text joins, and nothing else converts", () => table([
  ["'a' + 1", "a1"], ["1 + 'a' + null", "1a"], ["name + ' ' + people", "Ada 4"], ["'x' + (0.1 + 0.2)", "x0.3"], ["'5' * 2", "type"], ["name - 1", "type"], ["true + 1", "type"], ["null + 1", "type"], ["list + 1", "type"], ["list + 'a'", "type"], ["'a' < 1", "type"],
  ["`${people} of ${price * 2}`", "4 of 25"], ["`a\\`b\\n`", "a`b\n"], ['"\\u0041\\"\\t"', 'A"\t'], ["'it\\'s'", "it's"],
]))

test("data is read by its own keys only", () => table([
  ["nested.a.b", 7], ["nested.a.c", "missing"], ["nested.x.y", "missing"], ["name.length", 3], ["list.length", 3], ["name.at", "missing"], ["nested.toString", "missing"], ["nested.hasOwnProperty", "missing"], ["people.toFixed", "missing"], ["toString", "missing"], ["globalThis", "missing"], ["window", "missing"], ["process", "missing"],
]))

test("the 26 functions", () => {
  table([
    ["min(3, people, 9)", 3], ["max(list)", 3], ["min(list)", 1], ["clamp(15, 0, 10)", 10], ["clamp(-1, 0, 10)", 0], ["abs(-3)", 3], ["sign(-3)", -1], ["round(2.5)", 3], ["round(-2.5)", -3], ["round(1.005, 2)", 1.01], ["floor(-1.2)", -2], ["ceil(1.2)", 2], ["sqrt(9)", 3], ["sqrt(-1)", "not_finite"], ["pow(2, 10)", 1024],
    ["sin(30)", 0.5], ["cos(60)", 0.5], ["sin(180)", 0], ["cos(90)", 0], ["tan(45)", 1], ["tan(90)", "not_finite"], ["asin(1)", 90], ["acos(0)", 90], ["asin(2)", "not_finite"], ["atan2(1, 1)", 45],
    ["sum(list)", 6], ["sum(1, 2, 3)", 6], ["avg(list)", 2], ["avg(1, 2)", 1.5], ["len(list)", 3], ["len(name)", 3], ["len(5)", "type"],
    ["fixed(12.345, 2)", "12.35"], ["fixed(1.005, 2)", "1.01"], ["fixed(-1.5)", "-2"], ["fixed(3)", "3"], ["fixed(123456.789123, 16)", "123456.7891230000000000"], ["fixed(0.1, 20)", "0.10000000000000000000"], ["fixed(-12345678901234567, 20)", "-12345678901234568.00000000000000000000"], ["fixed(1 / 3, 5)", "0.33333"], ["round(99999999999.9999, 12)", 99999999999.9999], ["fixed(1, 21)", "type"], ["fixed(1, 1.5)", "type"], ["fixed('a', 1)", "type"], ["percent(0.256, 1)", "25.6%"], ["percent(0.07)", "7%"],
    ['money(1234.5, "$", 2)', "$1,234.50"], ["money(1234567.891)", "$1,234,567.89"], ["money(-5)", "-$5.00"], ["money(-0.001)", "$0.00"], ['money(999, "€", 0)', "€999"], ["pad(7, 2)", "07"], ["pad('ab', 4, '.')", "..ab"], ["pad(1, 65)", "type"],
    ["time(870)", "14:30"], ["time(1440)", "00:00"], ["time(-30)", "23:30"], ["time(59.9)", "00:59"], ["day(172)", "Jun 21"], ["day(1)", "Jan 1"], ["day(59)", "Feb 28"], ["day(60)", "Mar 1"], ["day(365)", "Dec 31"], ["day(366)", "Jan 1"], ["text(1.50)", "1.5"], ["text(true)", "true"], ["text(none)", ""], ["text(list)", "type"],
    ["Math.round(2.4)", 2], ["Math.max(1, people)", 4], ["fixed(1 / 3, 2) + ' kg'", "0.33 kg"], ["min(missing, 1)", "missing"], ["min()", "type"], ["abs(1, 2)", "type"],
  ])
  const names = /Use one of (.*)\.$/.exec(parseExpr("nope(1)").message)[1].split(", ")
  assert.equal(names.length, 26)
})

test("nothing leaves the numbers: overflow and division by zero have no result", () => table([
  ["1 / 0", "not_finite"], ["0 / 0", "not_finite"], ["1 % 0", "not_finite"], ["big * big", "not_finite"], ["pow(10, 999)", "not_finite"], ["-big * big", "not_finite"],
]))

test("reads names every state that an expression needs", () => {
  assert.deepEqual([...parseExpr("a + b.c * min(d, a) + `${e}` + (true ? 1 : f)").expr.reads], ["a", "b", "d", "e", "f"])
  assert.deepEqual([...parseTemplate("Total ${a * 2} of ${b} or \\${c}").expr.reads], ["a", "b"])
  const { expr } = parseExpr("a + 1")
  assert.ok(Object.isFrozen(expr) && Object.isFrozen(expr.reads) && expr.source === "a + 1")
  assert.deepEqual(expr, JSON.parse(JSON.stringify(expr)))
})

test("templates join text and values", () => {
  const run = (source) => { const read = parseTemplate(source); return read.ok ? evaluateExpr(read.expr, scope) : read.code }
  assert.deepEqual([run("plain").value, run("").value, run("${people} for ${money(people * price)}").value, run("a\\${b}").value, run('${"}"}').value, run("${ {").valueOf(), run("${missing}").code, run("$5 {x}").value], ["plain", "", "4 for $50.00", "a${b}", "}", "syntax", "missing", "$5 {x}"])
  // Two backslashes are one, and one more makes the rest a text.
  assert.deepEqual([run("a\\\\${people}").value, run("a\\\\\\${people}").value, run('${`x${"}`"}`}').value], ["a\\4", "a\\${people}", "x}`"])
})

test("syntax errors have a code and a place", () => {
  for (const source of ["", " ", "1 +", "* 2", "(1", "1)", "a b", "1 2", "'a", "`a", "`${a`", "a ? b", "a ? b :", "min(1", "min(1 2)", "a.", "a.1", "1abc", "1e999", "a = 1", "a += 1", "a; b", "a, b", "[1]", "{a: 1}", "a[0]", "/x/", "x => x", "'\\u12'", "~1", "a & b", "a | b", "a ** 2", "#", "a?.b", "new Date", "this", "function(){}", "import('x')", "typeof a", "...a", "\u0000"]) assert.equal(refused(source), "syntax", source)
  const { at, message } = parseExpr("people * )")
  assert.deepEqual([at, message.endsWith(".")], [9, true])
})

test("no way to a prototype, a constructor or a function", () => {
  for (const source of ["__proto__", "constructor", "prototype", "a.__proto__", "nested.constructor", "min.constructor", "nested.a.prototype", "Math.constructor", "constructor.constructor('x')()", "`${name.constructor}`", "constructor(1)", "__proto__(1)"]) assert.equal(refused(source), "forbidden_name", source)
  for (const source of ["min.call(1)", "name.at(0)", "''.sub()", "name.toString()", "nested.a.b()", "eval('1')", "Function('1')", "alert(1)", "fetch('x')", "toString()", "hasOwnProperty('a')", "valueOf()", "require('fs')", "setTimeout(1)", "name.repeat(9)", "Math.random()", "Math.nope(1)"]) assert.equal(refused(source), "unknown_function", source)
  for (const source of ["min(1)(2)", "[].map", "(min)(1)", "Math.PI", "`a`()"]) assert.equal(refused(source), "syntax", source)
  // A function is not a value, and its name alone is only a name.
  assert.equal(value("min"), "missing")
  assert.equal(value("min + ''"), "missing")
  // Even a scope that the host filled badly gives no function a chance to run.
  let ran = 0
  const bad = { f() { ran++ }, get trap() { ran++; throw new Error("no") } }
  assert.deepEqual([value("f + 1", bad), value("trap + 1", bad), value("f ? 1 : 2", {})], ["type", "type", 2])
  assert.equal(ran, 1) // the accessor ran, its error did not come out
  assert.equal(value("polluted", Object.create({ polluted: 1 })), "missing")
  const source = readFileSync(new URL("../dist/expr.js", import.meta.url), "utf8")
  assert.equal(/\beval\s*\(|new Function|import\s*\(|Date\b|Math\.random|toLocale|Intl/.test(source), false)
})

test("limits of length, depth, parts, steps and text", () => {
  assert.deepEqual(EXPR_LIMITS, { maxLength: 2048, maxNodes: 256, maxDepth: 32, maxSteps: 1000, maxText: 4096 })
  assert.equal(refused("a".repeat(2049)), "too_long")
  assert.equal(parseExpr("a".repeat(2048)).ok, true)
  for (const source of ["(".repeat(1000), "!".repeat(1000) + "a", "-".repeat(1000) + "1", "min(".repeat(400), "a ? ".repeat(400), "`${".repeat(400), `${"(".repeat(40)}1${")".repeat(40)}`]) assert.equal(refused(source), "too_deep", source.slice(0, 8))
  assert.equal(parseExpr(`${"(".repeat(20)}1${")".repeat(20)}`).ok, true)
  assert.equal(refused(list(200, () => "1").join("+")), "too_many_nodes")
  assert.equal(value("s + s", { s: "x".repeat(4096) }), "budget")
  assert.equal(value("s + ''", { s: "x".repeat(4096) }).length, 4096)
  assert.equal(value("sum(l)", { l: list(2000, () => 1) }), "budget")
  assert.equal(evaluateExpr("1 + 2 + 3", {}, { maxSteps: 3 }).code, "budget")
  assert.equal(evaluateExpr("1 + 2 + 3", {}).steps, 5)
  // An amount has no exponent.
  assert.deepEqual([value("money(1e21)"), value("money(0 - 1e300)"), value("money(1e20, '$', 0)")], ["not_finite", "not_finite", "$100,000,000,000,000,000,000"])
})

test("bad input to the functions themselves gives an answer and no error", () => {
  for (const source of [undefined, null, 5, {}, []]) {
    assert.equal(parseExpr(source).ok, false)
    assert.equal(parseTemplate(source).ok, false)
    assert.equal(evaluateExpr(source, {}).ok, false)
  }
  assert.equal(evaluateExpr("a", null).ok, false)
  assert.equal(evaluateExpr({ source: "a", reads: [], node: ["call", "constructor", []] }, {}).ok, false)
  assert.equal(evaluateExpr({ source: "a", reads: [], node: ["nope"] }, {}).ok, false)
})

test("40,000 random texts: always an answer, always the same one, and never far from JavaScript", () => {
  const next = random(7), pick = (items) => items[Math.floor(next() * items.length)]
  const noise = ["a", "b", "1", "2.5", "'x'", "(", ")", "+", "-", "*", "/", "%", "?", ":", "??", "&&", "||", "==", "!=", "<", ">=", "!", ".", ",", "min(", "text(", "`", "${", "}", "{", "[", "constructor", "__proto__", "\\", "\"", " ", "\n", "🍪", "null", "true"]
  const data = { a: 3, b: "t" }
  for (let i = 0; i < 40_000; i++) {
    const source = list(1 + Math.floor(next() * 14), () => pick(noise)).join(next() < 0.5 ? "" : " "), first = evaluateExpr(source, data)
    assert.deepEqual(evaluateExpr(source, data), first)
    if (first.ok) assert.ok(["string", "number", "boolean"].includes(typeof first.value) || first.value === null, source)
  }
  // Legal arithmetic agrees with JavaScript.
  const make = (depth) => depth ? pick([() => `(${make(depth - 1)} ${pick(["+", "-", "*"])} ${make(depth - 1)})`, () => `(${make(depth - 1)} < ${make(depth - 1)} ? ${make(depth - 1)} : ${make(depth - 1)})`, () => `(-${make(depth - 1)})`, () => `max(${make(depth - 1)}, 2)`])() : pick(["a", "b", "1", "7", "0.5"])
  for (let i = 0; i < 2000; i++) {
    const source = make(4), js = new Function("a", "b", `const max = Math.max; return ${source}`)(3, 11)
    assert.ok(Math.abs(value(source, { a: 3, b: 11 }) - js) <= Math.abs(js) * 1e-12, source)
  }
})
