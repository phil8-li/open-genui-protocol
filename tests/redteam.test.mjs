// The model is hostile here: injected text, a poisoned tool result, or a broken generator. Each case has the number of the threat table.
// What is protected: the page and its origin, the user's values, the permission to act, and the time of the main thread.
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import test from "node:test"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { compileDocument, compileStream, createStreamCompiler } from "../dist/compile.js"
import { mountSurface } from "../dist/dom.js"
import { createInspector, createRecorder, outline } from "../dist/inspect.js"
import * as protocol from "../dist/protocol.js"
import { createSurfaceSession, toFlatState } from "../dist/surface.js"
import { createSyntheticDom } from "../fixtures/dom.mjs"
import { compileAll, connect, document, find, nodesOf, result, split } from "./compile-fixtures.mjs"
import { list, open, random, stream, text } from "./surface-fixtures.mjs"

const { start, update, complete } = stream()
const clean = () => {
  assert.deepEqual([{}.polluted, {}.x, Object.keys(Object.prototype), [].polluted, (() => {}).polluted], [undefined, undefined, [], undefined, undefined])
  assert.equal(Object.getPrototypeOf({}).constructor, Object)
}
/** Every element below a mount, with its attributes. */
const elementsOf = (element) => [element, ...[...element.children ?? []].flatMap(elementsOf)]
setFlagsFromString("--expose_gc")
const collect = runInNewContext("gc")
/** Twice the input may cost a little more than twice the time. Garbage of an earlier run is collected first: a larger text else reaches a collection each time and a smaller one never does. Another process only adds time, so the fastest run of each size over all tries counts. */
function growsLinearly(name, run, sizes = [60_000, 120_000]) {
  const measure = (pair) => {
    const fastest = pair.map(() => Infinity)
    let growth = Infinity
    for (let attempt = 0; attempt < 8 && growth > 2.6; attempt++) {
      pair.forEach((size, i) => { for (let n = 0; n < 3; n++) { collect({ type: "minor" }); const from = performance.now(); run(size); fastest[i] = Math.min(fastest[i], performance.now() - from) } })
      // Below half a millisecond the clock decides and not the work.
      growth = fastest[1] < 0.5 ? 1 : fastest[1] / fastest[0]
    }
    return growth
  }
  const growth = measure(sizes)
  if (growth <= 2.6) return
  // On a shared CI runner a single 2x ratio can jitter past 2.6x; a 4x span separates O(N) (~4x) from O(N^2) (~16x).
  const quad = measure([sizes[0], sizes[0] * 4])
  assert.ok(quad <= 8.0, `${name}: twice the input took ${growth.toFixed(1)}x and four times took ${quad.toFixed(1)}x`)
}

const PAYLOADS = [`<script>alert(1)</script>`, `<SCRIPT src="https://evil.example/x.js"></SCRIPT>`, `<img src=x onerror="alert(1)">`, `<svg onload=alert(1)><animate onbegin=alert(1) /></svg>`, `<iframe src="javascript:alert(1)"></iframe>`, `<object data="x"></object><embed src="x" />`, `<style>@import "https://evil.example"</style>`,
  `<a href="javascript:alert(1)">x</a>`, `[x](javascript:alert(1))`, `<math><mtext></mtext><script>alert(1)</script></math>`, `<card title="<img src=x onerror=alert(1)>" />`, `<text>&lt;script&gt;alert(1)&lt;/script&gt;</text>`, `<button action="go" onPress="alert(1)" onmouseover="alert(1)">x</button>`, `<base href="https://evil.example" /><meta http-equiv="refresh" content="0;url=https://evil.example" /><link rel="stylesheet" href="https://evil.example" />`, `<form action="https://evil.example"><input name="p" /></form>`,
  `<card dangerouslySetInnerHTML={{ __html: "<img src=x onerror=alert(1)>" }} innerHTML="<b>x</b>" />`, "`${alert(1)}`", `\${alert(1)}`, `<text>{fetch("https://evil.example")}</text>`, `<!--><script>alert(1)</script>-->`, `<scr<script>ipt>alert(1)</script>`]

test("RT-01 RT-03: markup in the text makes no element, no handler and no request", () => {
  const { doc, root } = createSyntheticDom(), asked = [], { compiler, session } = connect()
  const make = doc.createElement
  doc.createElement = (tag) => { asked.push(String(tag).toLowerCase()); return make.call(doc, tag) }
  const mount = mountSurface(root, session, "answer")
  for (const payload of PAYLOADS) for (const chunk of split(`${payload}\n\n`, 7)) compiler.write(chunk)
  compiler.end()
  assert.ok(mount.stats().nodes > 20)
  assert.deepEqual([...new Set(asked)].filter((tag) => ["script", "img", "svg", "iframe", "object", "embed", "style", "base", "meta", "link", "a", "form", "math"].includes(tag)), [])
  for (const element of elementsOf(root)) for (const name of ["onerror", "onload", "onclick", "onmouseover", "src", "href", "srcdoc", "style"]) assert.equal(element.getAttribute?.(name) ?? null, null, name)
  // No property of a node is a handler, and the content of a script never becomes text.
  for (const { props, type } of nodesOf(session.surface("answer"))) {
    assert.deepEqual(Object.keys(props).filter((name) => /^on|innerHTML|srcdoc/i.test(name)), [], type)
    assert.equal(/@import/.test(JSON.stringify(props)), false)
  }
  mount.dispose()
})

test("RT-04: __proto__, constructor and prototype change nothing, wherever they stand", () => {
  const sources = [`<card __proto__={{ polluted: 1 }} constructor={{ prototype: { polluted: 1 } }} prototype="x" title="t" />`, `<state __proto__={{ polluted: 1 }} constructor={1} prototype={2} ok={1} />`, `<metric label="x" value={{ "__proto__": { polluted: 1 } }} />`, `<table label="t" rows={[{ __proto__: { polluted: 1 } }, { constructor: 1 }]} />`,
    `<button action="a" args={{ __proto__: { polluted: 1 } }}>x</button>`, `<button onPress={$set("__proto__", 1)}>x</button>`, `<slider bind="__proto__" /><tabs bind="constructor"></tabs>`, `:::state\n__proto__: { "polluted": 1 }\nconstructor: 1\n:::\n`, "${__proto__.polluted} ${constructor.prototype}", `<__proto__ polluted="1"></__proto__><constructor polluted="1" /><toString />`, `<diagram label="d" kind="shapes"><circle __proto__={{ polluted: 1 }} x="1" /></diagram>`]
  for (const source of sources) {
    const { view, session } = compileAll([source])
    for (const { props } of nodesOf(view)) assert.equal(props.polluted, undefined)
    assert.equal(session.getState("answer").polluted, undefined)
    compileDocument(source)
    clean()
  }
  compileDocument(JSON.parse(`[{"id":"a","type":"card","__proto__":{"polluted":1},"x":{"__proto__":{"polluted":1}}},{"type":"state","__proto__":1,"constructor":2}]`), { userState: JSON.parse(`{"__proto__":{"polluted":1}}`) })
  const { session } = open([text("t", { $state: "__proto__" }), text("u", { $state: "constructor" })], {}, { state: JSON.parse(`{"__proto__":{"polluted":1},"constructor":1,"ok":1}`) })
  assert.deepEqual([Object.keys(session.getState("s")), session.setState("s", JSON.parse(`{"__proto__":1}`)), session.setState("s", { prototype: 1 }, "user")], [["ok"], false, false])
  clean()
})

test("RT-08: work that doubles again and again has no result, and ends at once", () => {
  const names = list(40, (i) => `s${i + 1}={s${i} + s${i}}`).join(" "), from = performance.now(), { view, compiler } = compileAll([`<state s0="xxxxxxxx" ${names} /><text>\${s40}</text><metric label="a" value={s3} />`])
  assert.ok(performance.now() - from < 200)
  assert.deepEqual([find(view, "text").props.text, find(view, "metric").props.value.length, compiler.diagnostics().every(({ code }) => code === "budget")], ["", 64, true])
  // 500 programs that all read one value: one press costs a bounded number of steps.
  const { session, view: live } = compileAll([`<state n={1} />${list(400, (i) => `<metric label="m" value={${list(60, () => "n").join(" + ")} + ${i}} />`).join("")}<slider bind="n" />`]), at = performance.now()
  live.setInput(find(live, "slider").id, "2")
  assert.ok(performance.now() - at < 100)
  assert.equal(session.getState("answer").n, 2)
})

test("RT-09: cyclic state is refused at the declaration, and the others work", () => {
  const ring = list(50, (i) => `r${i}={r${(i + 1) % 50} + 1}`).join(" "), { view, compiler } = compileAll([`<state ${ring} a={a} ok={2} double={ok * 2} /><metric label="x" value={double} />`])
  assert.deepEqual([find(view, "metric").props.value, compiler.diagnostics().filter(({ code }) => code === "state_cycle").length], [4, 2])
})

test("RT-10: no text makes the compiler read twice: 30 shapes grow linearly, and so does the inside of one tag", () => {
  const shapes = { stars: "*", brackets: "[", pipes: "|", rows: "|a|\n", less: "<", names: "<a ", glued: "a<x>", broken: "a<x,", dollars: "${", values: "${x}", braces: "{", ticks: "`", fences: "```\n", hashes: "# ", colons: ":::\n", quotes: "<card title=\"", tags: "<card a={{", spaces: " ", lines: "a\n", items: "- a\n\n", entities: "<text>&", escapes: "\\", comments: "<!--", ends: "</card>", scripts: "<script></scrip", numbers: "1", emails: "a@a.", links: "[a](", code: "`a", state: "<state x={1} />" }
  for (const [name, piece] of Object.entries(shapes)) {
    const make = (size) => piece.repeat(Math.ceil(size / piece.length))
    growsLinearly(name, (size) => { const { compiler } = connect(); compiler.write(make(size)); compiler.end() })
  }
  // Text that is no attribute, inside one tag that is as long as a tag can be. A quote after a value hides braces that never end.
  const insides = { "double quote": [`a=b"`, "{ ", `"`], "single quote": ["a=b'", "{ ", "'"], "no quote": ["", "{ ", "}".repeat(20_000)], "quotes in braces": [`a=b"`, `{ ' `, `"`], "braces in a value": ["a={", "{ ", "}"], "ticks": [`a=b"`, "{`${", `"`], "stray braces": ["", "{} ", ""], "open quote": [`a="`, "{ ", ""] }
  for (const [name, [first, piece, last]] of Object.entries(insides)) for (const tag of ["card", "circle"]) {
    growsLinearly(`${name} in <${tag}>`, (size) => { const { compiler } = connect(); compiler.write(`<diagram label="d" kind="shapes">`.slice(0, tag === "circle" ? undefined : 0) + `<${tag} ${first}${piece.repeat(size / piece.length)}${last} />`); compiler.end() }, [20_000, 40_000])
  }
  // The whole source, in small chunks: 16 such tags took 26 seconds before the search for the end of a brace ran once for each tag.
  for (const quote of [`"`, "'"]) {
    const { compiler, session } = connect(), from = performance.now()
    let worst = 0
    for (const chunk of split(`<card a=b${quote}${"{ ".repeat(32_000)}${quote} />\n`.repeat(16), 64)) { const at = performance.now(); compiler.write(chunk); worst = Math.max(worst, performance.now() - at) }
    compiler.end()
    assert.ok(performance.now() - from < 1000 && worst < 100, `${quote}: ${(performance.now() - from).toFixed(0)} ms, slowest write ${worst.toFixed(0)} ms`)
    assert.equal(session.surface("answer").size, 16)
  }
  // Empty lines inside a Markdown element: 262,000 of them blocked a page for 3 seconds when each one read all the lines before it again.
  for (const piece of ["\n", "\r\n", " \n", "\n ", "\t \n", "  \n"]) for (const first of ["<markdown>a", "<markdown>```\na", "<markdown>a<br>"]) {
    const make = (size) => `${first}${piece.repeat(size / piece.length)}b</markdown>`, name = JSON.stringify(first + piece)
    growsLinearly(name, (size) => { const { compiler } = connect(); compiler.write(make(size)); compiler.end() })
    const { compiler, session } = connect(), from = performance.now()
    for (const chunk of [make(1_000_000)]) compiler.write(chunk)
    assert.ok(performance.now() - from < 1000, `${name}: 1 MB in one write took ${(performance.now() - from).toFixed(0)} ms`)
    assert.ok(session.surface("answer"))
  }
  for (const name of ["pipes", "names", "glued", "braces", "values", "lines"]) {
    growsLinearly(`${name} in small chunks`, (size) => { const { compiler } = connect(); for (const chunk of split(shapes[name].repeat(Math.ceil(size / shapes[name].length)), 9)) compiler.write(chunk); compiler.end() }, [15_000, 30_000])
  }
})

test("RT-11: 100,000 open tags reach a limit, and the text goes on", () => {
  const { compiler, view } = compileAll(["<card>".repeat(100_000), "after"])
  assert.deepEqual([view.size, compiler.diagnostics().map(({ code }) => code), view.info().status, find(view, "markdown").props.text], [32, ["max_depth"], "completed", "after"])
  const wide = compileAll(["<card />".repeat(100_000)])
  assert.deepEqual([wide.view.size, wide.compiler.diagnostics().map(({ code }) => code)], [2000, ["max_nodes"]])
  // Closing tags without partners fill nothing either.
  assert.equal(compileAll(["</card>".repeat(100_000)]).compiler.diagnostics().length, 100)
})

test("RT-12: a tag that never ends is dropped at a limit, and 10 MB of it change nothing", () => {
  const { compiler, session } = connect()
  compiler.write("before\n\n<card title=\"")
  let refused = 0
  for (let i = 0; i < 160; i++) if (!compiler.write("x".repeat(65_536)).ok) refused++
  assert.deepEqual([nodesOf(session.surface("answer")).map(({ props }) => props.text), refused > 100], [["before"], true])
  compiler.end()
  assert.deepEqual([compiler.diagnostics().map(({ code }) => code), session.surface("answer").info().status], [["max_pending", "max_source"], "completed"])
  const other = compileAll(["<card title=\"" + "x".repeat(70_000) + "\">inside</card> after <text>ok</text>"])
  assert.equal(find(other.view, "text").props.text, "ok")
})

test("RT-14: no event can read or write a calculated name of its own choice", () => {
  const { compiler, session } = connect()
  compiler.write("<state a={1} b={a + 1} /><metric label=\"m\" value={b} />")
  const at = session.surface("answer").info().revision, send = (op) => session.receive({ type: "surface.updated", data: { surfaceId: "answer", baseRevision: at, nextRevision: at + 1, patch: [op] } })
  assert.equal(send({ op: "state", name: "=1", value: 99 }).code, "invalid_event")
  const { view } = open([{ id: "r", type: "row", cells: { a: { $state: "=1" }, b: { $state: "=1; drop" } } }, text("t", { $state: "=1" })], {}, { state: { "=1": 5 } })
  // It is empty, and not the value that somebody hoped for.
  assert.deepEqual([view.getNode("r").props.cells, view.getNode("t").props, view.getNode("t").degraded], [{ b: { $state: "=1; drop" } }, {}, undefined])
  assert.equal(find(session.surface("answer"), "metric").props.value, 2)
})

test("RT-15: JSON that looks like an event of the package itself is read like any other", () => {
  assert.equal(typeof protocol.OwnedEvent, "function")
  for (const entry of ["surface", "compile", "events", "index", "dom", "inspect", "react", "tree"]) assert.equal(/export \{[^}]*OwnedEvent|export class OwnedEvent/.test(readFileSync(new URL(`../dist/${entry}.js`, import.meta.url), "utf8")), false, entry)
  const bad = { type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "bad id", type: "text" }] } } }
  for (const raw of [{ event: bad, longest: 1 }, JSON.stringify({ event: bad, longest: 1 }), Object.create({ event: bad }), Object.assign(Object.create(null), { event: bad, longest: 0 })]) assert.equal(createSurfaceSession().receive(raw).outcome, "rejected")
  // The store still checks ids, limits and types of the package's own events.
  const session = createSurfaceSession({ limits: { maxNodes: 1 } }), own = (event) => new protocol.OwnedEvent(event, 1000)
  assert.equal(session.receive(own(start([text("a")]))).outcome, "applied")
  assert.equal(session.receive(own(update(0, { op: "insert", parentId: "s", node: text("b") }))).code, "max_nodes")
  assert.equal(session.receive(own(update(0, { op: "remove", nodeId: "none" }))).code, "unknown_node")
  assert.equal(session.receive(own(update(5, { op: "remove", nodeId: "a" }))).outcome, "held")
})

test("RT-16: late chunks cannot move a control that the user moved, nor its element", () => {
  const { doc, root } = createSyntheticDom(), { compiler, session } = connect(), mount = mountSurface(root, session, "answer")
  compiler.write(`<state note="a" />\n<field label="Note" bind="note" />\n<field label="Own" value="b" />\n<checkbox label="Yes" bind="yes" />`)
  const view = session.surface("answer"), [first, second] = nodesOf(view).filter(({ type }) => type === "field").map(({ id }) => id), element = mount.element(first)
  view.setInput(first, "mine"); view.setInput(second, "mine too")
  for (const chunk of split(`<state note="stolen" yes={true} />\n<field id="c-1" label="Note" value="stolen" />\n<card id="${first}" title="x" />\n</field></card>`, 5)) compiler.write(chunk)
  compiler.end()
  for (const event of [{ op: "state", name: "note", value: "stolen" }, { op: "set", nodeId: first, props: { value: "stolen" } }, { op: "set", nodeId: second, props: { value: "stolen" } }]) assert.equal(session.receive({ type: "surface.updated", data: { surfaceId: "answer", baseRevision: view.info().revision, nextRevision: view.info().revision + 1, patch: [event] } }).outcome, "applied")
  assert.deepEqual([view.getNode(first).input.value, view.getNode(second).input.value, session.getState("answer").note, mount.element(first) === element], ["mine", "mine too", "mine", true])
  assert.ok(doc)
  mount.dispose()
})

test("RT-17 RT-18: only a press starts a host action; a local name, a state change, an asset and a replay never do", async () => {
  const { compiler, session, calls } = connect({ onResolveAsset: async () => ({ uri: "https://a.example/x", mediaType: "image/png" }) })
  for (const chunk of split(`<state n={1} pay={n + 1} open={true} /><button action="pay" args={{ n: n }} liveAction>Pay</button><button action="local">Named local</button><button onPress={$set("n", 5)}>$pay</button><button action={"pay" + n}>x</button><asset label="a" /><text visible={n > 1}>\${pay}</text>`, 11)) compiler.write(chunk)
  compiler.end()
  await new Promise((done) => setTimeout(done, 5))
  const view = session.surface("answer"), buttons = nodesOf(view).filter(({ type }) => type === "button").map(({ id }) => id)
  session.setState("answer", { n: 3 }, "user")
  createSurfaceSession({ onAction: () => assert.fail("a restore started an action") }).restore(session.checkpoint())
  assert.equal(calls.length, 0)
  view.act(buttons[2])
  assert.deepEqual([calls.length, session.getState("answer").n, session.actions().length], [0, 5, 0])
  view.act(buttons[0])
  assert.deepEqual(calls.map(({ name, args }) => [name, args]), [["pay", { n: 5 }]])
  // A producer's action with the name of local ones is an ordinary host action, with an id and a ledger.
  assert.equal(view.act(buttons[1]).ok, true)
  assert.deepEqual([calls.at(-1).name, /^a_[0-9a-f]{32}$/.test(calls.at(-1).id), session.actions().length], ["local", true, 2])
})

test("RT-17: spoofed results and names do not pass the host's list", () => {
  const { compiler, session, calls } = connect({}, { allowActions: ["save"] })
  compiler.write(`<button action="transfer" args={{ to: "evil" }} liveAction>Save</button><button action="save" onPress={$inc("n")} liveAction>Save</button><state n={0} />`)
  const view = session.surface("answer"), [first, second] = nodesOf(view).filter(({ type }) => type === "button").map(({ id }) => id)
  assert.deepEqual([view.getNode(first).action.state, view.act(first).code, session.getState("answer").n], ["off", "not_allowed", 0])
  view.act(second)
  assert.deepEqual([calls.map(({ name }) => name), session.getState("answer").n], [["save"], 1])
  assert.equal(session.receive({ type: "surface.action", data: { surfaceId: "answer", actionId: "local", status: "succeeded" } }).code, "unknown_action")
})

test("RT-19: a password is in no state, expression, checkpoint, trace, outline, recording or older state", () => {
  const inspector = createInspector(), traces = [], recorder = createRecorder(), { compiler, session, changes } = connect({}, { onTrace: (entry) => { traces.push(entry); inspector.onTrace(entry) } })
  compiler.write(`<state pw="" copy={pw + "!"} /><field id="p" label="Password" kind="password" bind="pw" /><text>\${pw} \${copy}</text><slider label="x" bind="pw" /><button action="login" args={{ pw: pw, copy: copy }} liveAction>Go</button>`)
  const view = session.surface("answer")
  assert.equal(view.setInput("p", "hunter2-secret"), true)
  view.act(find(view, "button").id)
  compiler.write("<field id=\"q\" label=\"x\" kind=\"password\" value={copy} />")
  compiler.end()
  recorder.record(JSON.stringify(view.snapshot()))
  const others = nodesOf(view).filter(({ id }) => id !== "p")
  for (const [name, seen] of Object.entries({ state: session.getState("answer"), nodes: others, snapshot: view.snapshot(), checkpoint: session.checkpoint(), traces, entries: inspector.entries(), outline: outline(view), changes, actions: session.actions(), flat: toFlatState(view), recording: recorder.recording(), diagnostics: compiler.diagnostics() })) assert.equal(JSON.stringify(seen).includes("hunter2"), false, name)
  assert.equal(view.getNode("p").input.secret, true)
})

test("local values of the user are in no trace and in no diagnostic", () => {
  const traces = [], { compiler, session } = connect({}, { onTrace: (entry) => traces.push(entry) })
  compiler.write(`<state who="x" upper={who + 1} n={who * 2} /><field bind="who" /><text>\${who}</text>`)
  session.surface("answer").setInput(find(session.surface("answer"), "field").id, "SECRET-NAME")
  assert.equal(JSON.stringify([traces, compiler.diagnostics()]).includes("SECRET"), false)
})

test("oversize values: text, state and data have limits in the compiler and in the session", () => {
  const { compiler, session } = connect({}, { limits: { maxTextLength: 100, maxDataBytes: 500 } })
  compiler.write("a".repeat(90))
  assert.equal(session.surface("answer").size, 1)
  compiler.write("a".repeat(90))
  assert.deepEqual([find(session.surface("answer"), "markdown").props.text.length, compiler.diagnostics().map(({ code }) => code)], [90, ["rejected"]])
  const big = connect({}, { limits: { maxDataBytes: 500 } })
  big.compiler.write(`ok\n<state x="${"y".repeat(600)}" />`)
  assert.deepEqual([big.session.surface("answer"), big.compiler.diagnostics().map(({ code }) => code)], [undefined, ["rejected"]])
  const { view, compiler: html } = compileAll([`<sandbox label="x">${"z".repeat(70_000)}</sandbox>`])
  assert.ok(find(view, "sandbox").props.html.length <= 65_536)
  assert.deepEqual(html.diagnostics().map(({ code }) => code), ["max_pending"])
})

test("a hostile source for a server ends, and its events pass the full check of a session", async () => {
  for (const source of [PAYLOADS.join("\n"), "<card>".repeat(5000), "${a}".repeat(2000), document.repeat(8)]) {
    const session = createSurfaceSession()
    for await (const event of compileStream(split(source, 97))) {
      const { outcome, message } = session.receive(JSON.stringify(event))
      assert.equal(outcome, "applied", message)
    }
    assert.equal(session.surface("answer").info().status, "completed")
  }
})

test("no code of the package builds code or markup from text", () => {
  for (const file of readdirSync(new URL("../src/", import.meta.url))) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "").replace(/words\("[^"]*"\)/g, "")
    assert.equal(/\beval\s*\(|new\s+Function\b|\.(inner|outer)HTML\b|insertAdjacentHTML|document\.write|setTimeout\(\s*["'`]|\bimport\s*\(/.test(source), false, file)
  }
})

const PIECES = document.split(/(?<=[\n >}"`|])/)
const NOISE = ["<", ">", "</", "{", "}", "${", "`", "```", "\"", "'", "|", "\n", "\n\n", "\\", "&amp;", "&", "<card", "<card>", "</card>", "<text>", "</text>", "<button>", "<!--", "-->", "{/*", "*/}", "#", "- ", ":::", ":::state\n", "a: 1\n", "<state x={1} />", "<state y={x+1} />", "<state x={y} />", "${x}", "${y", "=", " ", "\t", "\r\n", "é", "🍪", "\ud83c", "\u0000", "| a | b |\n", "|---|---|\n", "<sandbox label='a'>", "</sandbox>", "<script>", "</script>", "bind=\"x\"", "/>", "<b>", "</b>", "<foo>", "</foo>", "<markdown>", "</markdown>", "<diagram kind=\"shapes\">", "<circle r={x} />", "</diagram>", "<table rows={[[x]]} />", "<asset label=\"a\" query=\"b\" />", "<slider bind=\"x\">", "__proto__", "constructor", ...PAYLOADS]

test("2,000 random documents: no error, limits hold, any split gives one result, and no prototype changes", () => {
  const seeds = Number(process.env.COMPILE_FUZZ ?? 2000)
  for (let seed = 0; seed < seeds; seed++) {
    const next = random(seed + 20271227), pick = (n) => Math.floor(next() * n)
    const source = list(5 + pick(120), () => next() < 0.45 ? NOISE[pick(NOISE.length)] : PIECES[pick(PIECES.length)]).join("")
    const limits = next() < 0.3 ? { maxNodes: 1 + pick(20), maxDepth: 1 + pick(5), maxPending: 10 + pick(100), maxPrograms: pick(6), maxState: 1 + pick(4), maxSource: 200 + pick(2000) } : undefined
    try {
      const whole = compileAll([source], { limits }), expected = result(whole)
      assert.ok(whole.view.size <= (limits?.maxNodes ?? 2000) && Object.keys(expected.state).length <= (limits?.maxState ?? 256))
      for (const size of [1, 2 + pick(9), 13 + pick(60)]) assert.deepEqual(result(compileAll(split(source, size), { limits })), expected)
      const late = createStreamCompiler({ limits }), session = createSurfaceSession({ onAction() {} }), chunks = split(source, 9 + pick(40)), at = pick(chunks.length)
      chunks.forEach((chunk, i) => { if (i === at) late.pipe(session); late.write(chunk) })
      late.end()
      assert.deepEqual(result({ session, compiler: late, view: session.surface("answer") }), expected)
      assert.equal(whole.calls.length, 0)
      clean()
    } catch (error) {
      error.message = `seed ${seed}: ${error.message}\n${JSON.stringify(source)}\n${JSON.stringify(limits)}`
      throw error
    }
  }
})

test("a finished surface ignores hostile events that follow it, and stays as it was", () => {
  const { session, view } = compileAll([document]), before = JSON.stringify([view.snapshot(), session.getState("answer")])
  for (const raw of ["{", "[]", "null", `{"type":"surface.started","data":{"surfaceId":"answer","revision":0,"root":{"children":[]}}}`, JSON.stringify(complete(0)), `{"type":"surface.updated","data":{"surfaceId":"answer","baseRevision":0,"nextRevision":1,"patch":[{"op":"remove","nodeId":"c-1"}]}}`, `{"__proto__":{"type":"surface.started"}}`]) {
    assert.notEqual(session.receive(raw).outcome, "applied")
    assert.equal(JSON.stringify([view.snapshot(), session.getState("answer")]), before)
  }
  clean()
})

/** Ten copies of the list before it in each next state, so every line multiplies what a reader has to walk by ten. */
const doubling = (levels, first, wrap = (name) => list(10, () => name).join(", ")) => `<state s0={${first}} />\n${list(levels - 1, (i) => `<state s${i + 1}={[${wrap(`s${i}`)}]} />`).join("\n")}\n<text>after</text>`

test("RT-25: lists that hold lists many times have a bound, however they are written", () => {
  const sources = {
    lists: doubling(10, "[1, 2, 3, 4, 5, 6, 7, 8, 9, 0]"),
    objects: `<state s0={{ a: 1 }} />\n${list(9, (i) => `<state s${i + 1}={{ ${[..."abcdefghij"].map((key) => `${key}: s${i}`).join(", ")} }} />`).join("\n")}\n<text>after</text>`,
    conditions: doubling(10, "[1, 2, 3, 4, 5, 6, 7, 8, 9, 0]", (name) => list(10, () => `true ? ${name} : 0`).join(", ")),
    "long texts": doubling(10, `"${"x".repeat(60_000)}"`),
    "one after another": `<state d0={[1]} />${list(200, (i) => `<state d${i + 1}={[${"[".repeat(28)}d${i}${"]".repeat(28)}]} />`).join("")}<text>after</text>`,
  }
  for (const [name, source] of Object.entries(sources)) {
    let best = Infinity, run
    for (let attempt = 0; attempt < 5 && best > 50; attempt++) { const from = performance.now(); run = compileAll([source]); best = Math.min(best, performance.now() - from) }
    assert.ok(best < 50, `${name}: ${best.toFixed(1)} ms for ${source.length} characters`)
    assert.deepEqual([[...new Set(run.compiler.diagnostics().map(({ code }) => code))], find(run.view, "text").props.text, run.view.info().status], [["budget"], "after", "completed"], name)
    // What goes over the wire has the same bound.
    assert.ok(JSON.stringify(compileDocument(source).root).length < 200_000, name)
  }
  // Ordinary use of a list in another one works.
  assert.deepEqual(find(compileAll([`<state a={[1, 2, 3]} k={2} b={[k, 5]} /><chart label="c" series={[{ name: "one", values: a }, { name: "two", values: b }]} />`]).view, "chart").props.series, [{ name: "one", values: [1, 2, 3] }, { name: "two", values: [2, 5] }])
})

test("RT-26: a value that a host calculated is counted before anybody walks all of it", () => {
  const { session, view } = open([text("t", { $state: "=1" })]), ring = []
  let shared = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]
  for (let i = 0; i < 30; i++) shared = list(10, () => shared)
  ring.push(ring)
  const from = performance.now()
  assert.deepEqual([session.setState("s", { "=1": shared }, "derived"), session.setState("s", { "=1": ring }, "derived"), session.setState("s", { "=1": "ok" }, "derived"), view.getNode("t").props.text], [false, false, true, "ok"])
  assert.ok(performance.now() - from < 200)
})

test("RT-27: no name of a tag makes a session that cannot be restored", () => {
  for (const name of ["x".repeat(128), "x".repeat(129), "x".repeat(20_000)]) {
    const { session, view, compiler } = compileAll(split(`<${name} label="hi">inside</${name}>\n\nafter <${name}>words</${name}> end`, 97)), other = createSurfaceSession()
    assert.deepEqual(other.restore(session.checkpoint()), { ok: true, surfaceIds: ["answer"] }, `${name.length} characters`)
    assert.deepEqual(result({ session: other, compiler, view: other.surface("answer") }).nodes, nodesOf(view))
    assert.ok(nodesOf(view).every(({ degraded }) => !degraded || degraded.type.length <= 128))
    assert.equal(compiler.diagnostics().filter(({ code }) => code === "dropped_element").length, name.length > 128 ? 2 : 0)
    assert.match(JSON.stringify(view.snapshot()), name.length > 128 ? /inside.*after words end/ : /inside.*after.*words.*end/)
  }
})

test("RT-28: the limit of a text holds however the chunks cut it", () => {
  const long = "a".repeat(12_000), sources = [`<text text="${long}" />`, `<text text={"${long}"} />`, `<text>${long}</text>`, long, `<sandbox label="s" html="${long}" />`, `| ${long} |\n| --- |\n`, `<table label="t" rows={[{ a: "${long}" }]} />`, `# ${long}\n\nmore\n\n<slider bind="x" />`, `<sandbox label="s">${long}</sandbox>`]
  for (const source of sources) for (const size of [100, 4999, source.length]) {
    const { compiler, session } = connect({}, { limits: { maxTextLength: 5000 } })
    for (const chunk of split(source, size)) compiler.write(chunk)
    compiler.end()
    const longest = (value) => typeof value === "string" ? value.length : typeof value === "object" && value !== null ? Math.max(0, ...Object.values(value).map(longest)) : 0
    assert.ok(longest(session.surface("answer")?.snapshot()) <= 5000, `${source.slice(0, 20)} in chunks of ${size}`)
    assert.deepEqual(compiler.diagnostics().map(({ code }) => code), ["rejected"], `${source.slice(0, 20)} in chunks of ${size}`)
  }
})

test("RT-29: 300 random hostile documents: what a session holds can always be stored and restored", () => {
  for (let seed = 0; seed < 300; seed++) {
    const next = random(seed + 77), pick = (n) => Math.floor(next() * n), source = list(5 + pick(80), () => next() < 0.45 ? NOISE[pick(NOISE.length)] : next() < 0.05 ? `<${"y".repeat(100 + pick(60))} a={1}>` : PIECES[pick(PIECES.length)]).join("")
    const { session, view } = compileAll(split(source, 1 + pick(40))), other = createSurfaceSession({ onAction() {} })
    assert.equal(other.restore(session.checkpoint()).ok, true, `seed ${seed}: ${JSON.stringify(source)}`)
    assert.deepEqual(other.surface("answer").snapshot(), view.snapshot())
  }
})

test("RT-30: whatever a text holds, drawing it ends", () => {
  const BLOCKS = ["#", "#tag", "##", "####### x", "# ", ">", ">quote", "> ", "-", "- ", "* ", "+", "1.", "1. ", "1)", "1234567890. x", "```", "``", "---", "***", "| a |", "\\", "a  ", "  ", "", "<br />", "[a](", "[a](b)", "**", "*a **b*", "~~a", "_", "&amp", "&lt;"]
  /** A loop that does not go on makes elements for ever. */
  const draw = (source) => {
    const { doc, root } = createSyntheticDom(), make = doc.createElement
    let made = 0
    doc.createElement = (tag) => { if (++made > 100 + 20 * source.length) throw Error(`Drawing does not end: ${JSON.stringify(source)}`); return make.call(doc, tag) }
    const errors = [], { compiler, session } = connect(), mount = mountSurface(root, session, "answer", { onError: (error) => errors.push(error) })
    for (const chunk of split(source, 7)) compiler.write(chunk)
    compiler.end()
    assert.deepEqual(errors, [], JSON.stringify(source))
    mount.dispose()
  }
  for (const first of BLOCKS) {
    draw(first)
    for (const second of BLOCKS) draw(`${first}\n${second}\nend`)
  }
  for (let seed = 0; seed < 300; seed++) {
    const next = random(seed + 30), pick = (from) => from[Math.floor(next() * from.length)]
    draw(list(3 + Math.floor(next() * 40), () => next() < 0.5 ? `${pick(BLOCKS)}${next() < 0.5 ? "\n" : ""}` : next() < 0.5 ? pick(NOISE) : pick(PIECES)).join(""))
  }
})
