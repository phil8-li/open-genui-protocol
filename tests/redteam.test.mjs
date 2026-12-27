// The model is hostile here: injected text, a poisoned tool result, or a broken generator. Each case has the number of the threat table.
// What is protected: the page and its origin, the user's values, the permission to act, and the time of the main thread.
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import test from "node:test"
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
/** Twice the input may cost a little more than twice the time. The best of several tries, because the machine is shared. */
function growsLinearly(name, run, sizes = [60_000, 120_000]) {
  let best = Infinity
  for (let attempt = 0; attempt < 8 && best > 2.6; attempt++) {
    const [small, large] = sizes.map((size) => Math.min(...list(3, () => { const from = performance.now(); run(size); return performance.now() - from })))
    // Below a tenth of a millisecond the clock decides and not the work.
    best = Math.min(best, large < 0.5 ? 1 : large / small)
  }
  assert.ok(best <= 2.6, `${name}: twice the input took ${best.toFixed(1)} times as long`)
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

test("RT-10: no text makes the compiler read twice: 30 shapes grow linearly", () => {
  const shapes = { stars: "*", brackets: "[", pipes: "|", rows: "|a|\n", less: "<", names: "<a ", glued: "a<x>", broken: "a<x,", dollars: "${", values: "${x}", braces: "{", ticks: "`", fences: "```\n", hashes: "# ", colons: ":::\n", quotes: "<card title=\"", tags: "<card a={{", spaces: " ", lines: "a\n", items: "- a\n\n", entities: "<text>&", escapes: "\\", comments: "<!--", ends: "</card>", scripts: "<script></scrip", numbers: "1", emails: "a@a.", links: "[a](", code: "`a", state: "<state x={1} />" }
  for (const [name, piece] of Object.entries(shapes)) {
    const make = (size) => piece.repeat(Math.ceil(size / piece.length))
    growsLinearly(name, (size) => { const { compiler } = connect(); compiler.write(make(size)); compiler.end() })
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
  assert.deepEqual([view.getNode("r").props.cells, view.getNode("t").degraded.reason], [{ a: { $state: "=1" }, b: { $state: "=1; drop" } }, "missing_property"])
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
