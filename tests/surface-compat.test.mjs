import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { apply, isJsonValue, renderText, replay } from "../dist/index.js"
import { commonProps, coreCatalog, createSurfaceSession, DEFAULT_LIMITS, readProtocolEvent, toFlatState } from "../dist/surface.js"
import { checkoutConflictEvents, checkoutEvents, checkoutFailedBatchEvent, checkoutFailedEvents, checkoutReorderOptionsEvents } from "../fixtures/checkout-replay.mjs"
import { fakeClock, group, list, open, random, stream, text } from "./surface-fixtures.mjs"

const s = stream()

test("G4: six additive changes and a newer version keep the known content", () => {
  const price = text("price", "$5")
  const shows = (event, more = []) => {
    const { session, view } = open([price])
    const results = [event, ...more].map((item) => session.receive(item))
    return { text: view.getNode("price").props.text, results, view }
  }
  const chart = shows(s.start([price, { id: "sales", type: "sankey", text: "Sales: 3, 5, 9", flows: [3, 5] }], {}, 1))
  assert.deepEqual([chart.text, chart.view.getNode("sales").type, chart.view.getNode("sales").props.text, chart.view.getNode("sales").degraded], ["$5", "text", "Sales: 3, 5, 9", { type: "sankey", reason: "unknown_component" }])
  const property = shows(s.start([{ ...price, sparkle: { level: 9 } }], {}, 1))
  assert.deepEqual([property.text, property.view.getNode("price").props.sparkle], ["$5", { level: 9 }])
  const envelope = shows({ ...s.start([price], { layout: "wide" }, 1), v: 9, trace: "abc" })
  assert.deepEqual([envelope.text, envelope.results[0].skipped], ["$5", ["/trace", "/data/root/layout"]])
  const type = shows({ type: "surface.progress", data: { surfaceId: "s", revision: 0, percent: 40 } }, [s.update(0, { op: "set", nodeId: "price", props: { text: "$6" } })])
  assert.deepEqual([type.text, type.results.map(({ outcome }) => outcome), type.results[0].code, type.view.info().waiting], ["$6", ["ignored", "applied"], "unsupported_event", "no"])
  const operation = shows(s.update(0, { op: "sparkle", nodeId: "price" }, { op: "set", nodeId: "price", props: { text: "$7" }, speed: 2 }))
  assert.deepEqual([operation.text, operation.results[0].skipped], ["$7", ["/data/patch/0", "/data/patch/1/speed"]])
  const only = shows(s.update(0, { op: "sparkle" }))
  assert.deepEqual([only.results[0].outcome, only.results[0].revision], ["applied", 1])
  const must = shows(s.update(0, { op: "set", nodeId: "price", props: { text: "$7" } }, { op: "encrypt", must: true }))
  assert.deepEqual([must.text, must.results[0].outcome, must.results[0].code, must.view.info().waiting], ["$5", "rejected", "unsupported_op", "snapshot"])
})

test("unknown content becomes something known, with the reason, and offers no action or input", () => {
  const more = { id: "x", type: "map", action: { name: "go" }, value: "v" }
  const { view } = open([
    { ...more, id: "a", fallback: "Oslo on a map" }, { ...more, id: "b", fallback: { id: "z", type: "notice", text: "Open the web page", tone: "info" } }, { ...more, id: "c" }, { ...more, id: "d", fallback: { type: "alien", label: "Said" } },
    { ...more, id: "e", title: "Map of Oslo", children: [text("inside", "kept")] }, { id: "f", type: "text" }, { id: "g", type: "text", text: { $bind: "/none" } }, { id: "h", type: "button", text: "Pay", requires: ["button@2"], fallback: "Pay on the web page" },
    { id: "i", type: "group", requires: ["map"], fallback: "No map here", children: [text("hidden")] }, { id: "j", type: "field", label: 7 }, { id: "k", type: "__proto__" }, { id: "l", type: "constructor", text: "x" }, { ...more, id: "m", hidden: true, description: "D" },
  ])
  const look = (id) => { const { type, props, degraded, input, action } = view.getNode(id); assert.equal(input ?? action, undefined, id); return [type, props.text ?? props.title, degraded?.reason] }
  assert.deepEqual(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m"].map(look), [
    ["text", "Oslo on a map", "unknown_component"], ["notice", "Open the web page", "unknown_component"], ["text", "[map]", "unknown_component"], ["text", "Said", "unknown_component"],
    ["group", "Map of Oslo", "unknown_component"], ["text", "[text]", "missing_property"], ["text", undefined, undefined], ["text", "Pay on the web page", "missing_requirement"],
    ["text", "No map here", "missing_requirement"], ["text", "[field]", "missing_property"], ["text", "[__proto__]", "unknown_component"], ["text", "x", "unknown_component"], ["text", "[map]", "unknown_component"]])
  assert.deepEqual([view.getNode("m").props.hidden, view.getNode("m").props.description, view.getNode("inside").props.text], [true, "D", "kept"])
  assert.deepEqual([view.setInput("j", "x"), view.act("a").code], [false, "no_action"])
})

test("a required property that is bound to data of the wrong kind is missing, and one without data only waits", () => {
  const { view, send } = open([text("t", { $bind: "/label" }), { id: "tab", type: "table", label: "T", columns: { $bind: "/cols" } }, { id: "f", type: "field", label: { $bind: "/name" } }], {}, { data: { cols: 123, label: { bad: 1 } } })
  const reasons = () => ["t", "tab", "f"].map((id) => view.getNode(id).degraded?.reason)
  assert.deepEqual(reasons(), ["missing_property", "missing_property", undefined])
  assert.equal(view.getNode("tab").input, undefined)
  send({ op: "data", path: "/label", value: "Good" }, { op: "data", path: "/cols", value: [{ key: "n", label: "N" }] }, { op: "data", path: "/name", value: [1] })
  assert.deepEqual(reasons(), [undefined, undefined, "missing_property"])
  assert.deepEqual([view.getNode("t").props.text, view.setInput("f", "x")], ["Good", false])
})

test("a container that gains or loses children is shown again", () => {
  const { view, send, changes } = open([{ id: "x", type: "carousel", title: "Photos" }])
  assert.equal(view.getNode("x").type, "text")
  send({ op: "insert", parentId: "x", node: text("one") })
  assert.deepEqual([view.getNode("x").type, changes.at(-1).updated, changes.at(-1).placed], ["group", ["x"], ["one"]])
  send({ op: "replace", nodeId: "x", node: { id: "x", type: "carousel", title: "Photos" } })
  assert.deepEqual([view.getNode("x").type, changes.at(-1).updated, changes.at(-1).removed], ["text", ["x"], ["one"]])
})

test("a malformed property is left out, and in a set the last good value stays", () => {
  const { view, send, traces } = open([text("t", "ok", { tone: "loud" }), { id: "p", type: "progress", label: "Upload", value: 0.5 }])
  assert.equal("tone" in view.getNode("t").props, false)
  send({ op: "set", nodeId: "p", props: { value: 7, detail: "half" } }, { op: "set", nodeId: "t", props: { text: 5 } })
  assert.deepEqual([view.getNode("p").props.value, view.getNode("p").props.detail, view.getNode("t").props.text], [0.5, "half", "ok"])
  assert.deepEqual(traces.filter((entry) => entry.code === "invalid_property").map(({ ids }) => [...ids].sort()), [["t"], ["p", "t"]])
})

test("requirements of the surface, and what a consumer says about itself", () => {
  const { session, view } = open([text("t"), { id: "b", type: "button", text: "Go", liveAction: true }], {}, { requires: ["text@1", "chart@2", "map", "text@x"], fallback: "Use a newer app." })
  assert.deepEqual([view.info().missing, view.info().fallback], [["chart@2", "map", "text@x"], "Use a newer app."])
  assert.equal(view.act("b").code, "no_action")
  assert.deepEqual(toFlatState(view).state.items, [{ id: "fallback", type: "text", text: "Use a newer app." }])
  const hello = session.hello()
  assert.deepEqual([hello.protocol, hello.catalog, hello.components.includes("chart@1"), hello.limits], [{ min: 1, max: 2 }, "core@1", true, DEFAULT_LIMITS])
  assert.ok(isJsonValue(hello) && commonProps.hidden)
  const catalog = { id: "mine", version: 3, components: { ...coreCatalog.components, map: { version: 2, props: { city: { type: "string", required: true } } } } }
  const mine = open([{ id: "m", type: "map", city: "Oslo", requires: ["map@2"] }], { catalog })
  assert.deepEqual([mine.view.getNode("m").type, mine.view.getNode("m").degraded, mine.session.hello().catalog], ["map", undefined, "mine@3"])
  assert.throws(() => createSurfaceSession({ catalog: { id: "x", version: 1, components: {} } }), /"text" and "group"/)
  assert.throws(() => createSurfaceSession({ limits: { maxNodes: -1 } }), /maxNodes/)
  assert.throws(() => createSurfaceSession({ gapTimeoutMs: Number.NaN }), /gapTimeoutMs/)
})

test("protocol 1 events of the fixtures end with the same text as replay", () => {
  for (const events of [checkoutEvents, checkoutFailedEvents, checkoutReorderOptionsEvents, checkoutConflictEvents]) {
    const { final } = replay(events, { conflictPolicy: "resync" }), clock = fakeClock(), session = createSurfaceSession({ clock })
    for (const event of events) {
      session.receive(event)
      if (event.type === "surface.updated") clock.advance(1000)
    }
    const { state, omitted } = toFlatState(session.surface(final.id))
    assert.equal(renderText(state), renderText(final))
    assert.deepEqual([state.items, state.status, state.revision, omitted], [final.items, final.status, final.revision, []])
  }
  const session = createSurfaceSession()
  session.receive(checkoutEvents[0])
  assert.equal(session.receive(checkoutFailedBatchEvent).code, "unknown_node")
  assert.equal(session.surface("checkout:order-1").getNode("price").props.text, "Total: $128.00")
})

test("G15 G17: dotted codes, long messages, 10,000 nodes and 64 levels in one event", () => {
  const { session, view } = open(list(10_000, (i) => text(`n${i}`, "row")))
  assert.equal(view.size, 10_000)
  assert.deepEqual(session.receive(s.fail(0, "http.503", "x".repeat(9000))).skipped, ["/data/error/message"])
  assert.deepEqual([view.info().error.code, view.info().error.message.length], ["http.503", 4096])
  assert.equal(session.receive({ type: "surface.failed", data: { surfaceId: "s", revision: 0, error: {} } }).outcome, "stale")
  let deep = text("leaf")
  for (let i = 0; i < 63; i++) deep = group(`d${i}`, [deep])
  assert.equal(open([deep]).view.size, 64)
  assert.equal(open(undefined).session.receive(s.start([group("e", [deep])])).code, "max_depth")
})

test("hostile input is refused with a reason and never throws", () => {
  const { session, view } = open([text("t")]), cyclic = {}, getter = { type: "surface.started", get data() { throw new Error("no") } }
  cyclic.self = cyclic

  const shifty = new Proxy(s.update(0, { op: "remove", nodeId: "t" }), { getOwnPropertyDescriptor() { throw new Error("trap") } })
  const cases = [["{", "invalid_json"], ["", "invalid_json"], ["null", "invalid_event"], [undefined, "invalid_event"], [42, "invalid_event"], [[], "invalid_event"], [cyclic, "invalid_event"], [getter, "invalid_event"], [shifty, "invalid_event"], [() => {}, "invalid_event"], [new Date(), "invalid_event"],
    [{ type: "surface.started" }, "invalid_event"], [s.start([{ id: "bad id", type: "text" }]), "invalid_event"], [s.start([{ id: "a" }]), "invalid_event"], [s.start([{ id: "a", type: "group", children: {} }]), "invalid_event"], [s.start({}), "invalid_event"],
    [{ ...s.start([]), v: 0 }, "invalid_event"], [s.start([], {}, -1), "invalid_event"], [s.start([], {}, 1.5), "invalid_event"], [`{"type":"surface.started","data":{"surfaceId":"z","revision":0,"root":{"children":[],"data":1e999}}}`, "invalid_event"], [stream("s", "bad epoch").start([]), "invalid_event"],
    [s.update(0), "invalid_event"], [{ type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 2, patch: [{ op: "remove", nodeId: "t" }] } }, "invalid_event"], [s.update(0, { op: "set", nodeId: "t", props: { children: [] } }), "invalid_event"], [s.update(0, { op: "set", nodeId: "t", unset: ["type"] }), "invalid_event"],
    [s.update(0, { op: "append", nodeId: "t", prop: "id", text: "x" }), "invalid_event"], [s.update(0, { nodeId: "t" }), "invalid_event"], [`[${"[".repeat(5000)}`, "invalid_json"], [`${"[".repeat(500)}${"]".repeat(500)}`, "invalid_event"]]
  for (const [raw, code] of cases) {
    const result = session.receive(raw)
    assert.deepEqual([result.code, result.outcome], [code, "rejected"], typeof raw === "string" ? raw.slice(0, 60) : JSON.stringify(result))
    assert.match(result.message, /\. .*\.$|\.$/)
  }
  assert.deepEqual([view.size, view.info().revision, {}.polluted], [1, 0, undefined])
  const small = open([text("t")], { limits: { maxEventBytes: 300 } })
  assert.equal(small.session.receive(s.update(0, { op: "append", nodeId: "t", text: "é".repeat(120) })).code, "event_too_large")
  const shared = list(30, () => 0).reduce((below) => ({ a: below, b: below }), {})
  assert.equal(small.session.receive({ type: "x", data: shared }).code, "event_too_large")
  // Long keys count too: the expanded text of this one has 65 MB, and it is refused before it exists.
  const keys = list(4, () => 0).reduce((below) => list(6, () => below), { ["k".repeat(50_000)]: 1 }), { stringify } = JSON
  try {
    JSON.stringify = () => assert.fail("the whole text was built")
    assert.equal(readProtocolEvent({ type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [], data: keys } } }, { maxBytes: 4096 }).code, "event_too_large")
  } finally { JSON.stringify = stringify }
  // The estimate is never above the real size.
  const exact = { type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [], data: { a: [1, "x", null, { b: "" }], "": {}, [`k"\n`]: [[], true] } } } }
  assert.equal(readProtocolEvent(exact, { maxBytes: JSON.stringify(exact).length }).ok, true)
  assert.equal(readProtocolEvent(exact, { maxBytes: JSON.stringify(exact).length - 1 }).code, "event_too_large")
  // The session keeps its own copy.
  const event = s.update(0, { op: "set", nodeId: "t", props: { text: "mine" } })
  small.session.receive(event)
  event.data.patch[0].props.text = "changed"
  assert.equal(small.view.getNode("t").props.text, "mine")
  assert.ok(Object.isFrozen(small.view.getNode("t").props))
})

test("readProtocolEvent works alone", () => {
  const event = { ...s.update(0, { op: "replace", nodeId: "t", node: text("t"), transition: "fade" }), meta: { source: "agent-1", task: "has space", other: 1 } }, read = readProtocolEvent(JSON.stringify(event))
  assert.deepEqual([read.ok, read.event.data.patch[0].node.transition, "transition" in read.event.data.patch[0], read.event.meta, read.skipped], [true, "fade", false, { source: "agent-1" }, ["/meta/task", "/meta/other"]])
  assert.equal(read.byteLength, JSON.stringify(event).length)
  assert.deepEqual(readProtocolEvent(s.update(0, { op: "x", must: true })), { ok: false, code: "unsupported_op", message: "This version does not know the required operation at /data/patch/0.", surfaceId: "s" })
  assert.equal(readProtocolEvent(event, { maxBytes: 10 }).code, "event_too_large")
  assert.equal(readProtocolEvent(event, { maxDepth: 2 }).code, "invalid_event")
  assert.throws(() => readProtocolEvent(event, { maxDepth: 0 }), RangeError)
  const many = readProtocolEvent(s.start([], Object.fromEntries(list(200, (i) => [`k${i}`, 1]))))
  assert.deepEqual([many.skipped.length, many.skipped.at(-1)], [101, ""])
})

test("toFlatState: every item passes the first version, and what does not fit is named", () => {
  const { view } = open([group("g", [text("t", "x"), text("long", "x".repeat(5000)), text("hide", "x", { hidden: true })], { title: "Head" }), { id: "c", type: "checkbox", label: "Agree" }, { id: "b", type: "button", text: "Go", disabled: true },
    { id: "f", type: "field", label: "Plan", value: "a", options: [{ value: "a", label: "A" }, { value: "b", label: "B", disabled: true }] }, { id: "dup", type: "field", label: "D", options: [{ value: "a", label: "A" }, { value: "a", label: "B" }] },
    { id: "tab", type: "table", label: "Rates", columns: [{ key: "n", label: "N" }], children: [{ id: "row", type: "row", cells: { n: 1, m: "two" } }] }, { id: "odd", type: "alien" }, ...list(200, (i) => text(`n${i}`, "row"))])
  const { state, omitted } = toFlatState(view)
  assert.deepEqual(state.items.slice(0, 8), [{ id: "g", type: "heading", text: "Head" }, { id: "t", type: "text", text: "x" }, { id: "c", type: "text", text: "Agree" }, { id: "b", type: "text", text: "Go" },
    { id: "f", type: "field", label: "Plan", value: "a", options: [{ value: "a", label: "A" }, { value: "b", label: "B", disabled: true }] }, { id: "tab", type: "text", text: "Rates" }, { id: "row", type: "text", text: "1, two" }, { id: "odd", type: "text", text: "[alien]" }])
  assert.equal(state.items.length, 128)
  assert.deepEqual([omitted.length, omitted.slice(0, 3)], [2 + 80, ["long", "dup", "n120"]])
  const old = apply(undefined, { type: "surface.started", data: { surfaceId: state.id, revision: state.revision, root: { children: state.items } } })
  assert.deepEqual(old.items, state.items)
})

test("toFlatState: a control that offers nothing becomes text, because the first version cannot switch it off", () => {
  const later = (id, fallback) => ({ id, type: "later", fallback }), options = [{ value: "a", label: "Plan A" }]
  const { view } = open([
    later("b", { type: "button", text: "Delete all", action: { name: "nuke" } }), { id: "odd", type: "button", text: "Odd", action: 123 }, { id: "off", type: "button", text: "Off", disabled: true },
    later("f", { type: "field", label: "Name", value: "Ada" }), later("empty", { type: "field", label: "City" }), later("n", { type: "field", kind: "number", label: "Count", value: 0 }), later("sel", { type: "field", label: "Plan", value: "a", options }),
    later("pw", { type: "field", kind: "password", label: "Password", value: "hunter2" }), later("pw2", { type: "field", kind: "password", label: "Code", value: "4711", options: [{ value: "4711", label: "4711 (yours)" }] }), later("c", { type: "checkbox", label: "Agree" }),
    { id: "ok", type: "button", text: "Send" }, { id: "named", type: "button", text: "Go", action: { name: "go" } }, { id: "city", type: "field", label: "City", value: "Oslo" },
  ], { onAction() {} })
  const { state, omitted } = toFlatState(view), words = (id, value) => ({ id, type: "text", text: value })
  assert.deepEqual([state.items, omitted], [[
    words("b", "Delete all"), words("odd", "Odd"), words("off", "Off"), words("f", "Name: Ada"), words("empty", "City"), words("n", "Count: 0"), words("sel", "Plan: Plan A"), words("pw", "Password"), words("pw2", "Code"), words("c", "Agree"),
    { id: "ok", type: "button", text: "Send" }, { id: "named", type: "button", text: "Go" }, { id: "city", type: "field", label: "City", value: "Oslo" },
  ], []])
  assert.deepEqual(apply(undefined, { type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: state.items } } }).items, state.items)
  // Without a host that takes actions the buttons still are buttons: the old entry has its own way to run them.
  assert.deepEqual(toFlatState(open([{ id: "go", type: "button", text: "Go", action: { name: "go" } }], { onAction: null }).view).state.items, [{ id: "go", type: "button", text: "Go" }])
})

test("toFlatState: the first version takes the state as one event, whatever the texts and the ids are", () => {
  const accepts = (state) => apply(undefined, { type: "surface.started", data: { surfaceId: state.id, revision: state.revision, root: { children: state.items } } }).items
  const missing = open([text("t")], {}, { requires: ["alien"], fallback: "Update" }, stream("fallback")).view, flat = toFlatState(missing).state
  assert.deepEqual(accepts(flat), [{ id: "fallback-text", type: "text", text: "Update" }])
  const failed = open([text("t")])
  failed.session.receive(s.fail(0, "timeout", `${"x".repeat(199)}😀`))
  assert.equal(toFlatState(failed.view).state.error.message, "x".repeat(199))
  // One, two and three bytes, a pair of surrogates, half a pair, and characters that JSON escapes.
  for (const unit of ["a", "é", "→", "😀", "\ud800", "\"", "\u0001", "\n"]) {
    const long = unit.repeat(4096 / unit.length), id = `s${"x".repeat(127)}`
    const { view } = open([...list(127, (i) => text(`n${i}`, long)), text("short", "still fits")], {}, {}, stream(id)), { state, omitted } = toFlatState(view)
    assert.deepEqual(accepts(state), state.items)
    assert.equal(state.items.length + omitted.length, 128)
    assert.equal(state.items.at(-1).id, "short")
    // Nothing is left out without a need: one more item would be too much.
    const one = Buffer.byteLength(JSON.stringify(text("n100", long))) + 1
    if (omitted.length) assert.ok(Buffer.byteLength(JSON.stringify(state.items)) + one > 512 * 1024 - 1024, unit)
  }
})

// ---------------------------------------------------------------- properties

function longStream(next, length) {
  const pick = (n) => Math.floor(next() * n), ids = list(6, (i) => `n${i}`), fields = ["f0", "f1"]
  const events = [s.start([group("g", ids.map((id) => text(id))), ...fields.map((id) => ({ id, type: "field", label: id, value: "" })), { id: "go", type: "button", text: "Go", liveAction: true, action: { name: "go", args: { a: { $input: "f0" }, n: { $bind: "/n" } } } }], { data: { n: 0 } })]
  for (let i = 0; i < length; i++) {
    const id = ids[pick(ids.length)]
    events.push(s.update(i, [{ op: "move", nodeId: id, parentId: next() < 0.5 ? "s" : "g", index: 0 }, { op: "set", nodeId: id, props: { text: `t${i}` } }, { op: "data", path: "/n", value: pick(3) }, { op: "set", nodeId: fields[pick(2)], props: { value: `p${i}` } }, { op: "append", nodeId: id, text: "+" }][pick(5)]))
  }
  events.push(s.complete(length))
  return events
}
const everything = (session) => ({ checkpoint: session.checkpoint(), info: session.surface("s").info(), inputs: session.surface("s").inputs(), nodes: ["g", "f0", "f1", "go"].map((id) => session.surface("s").getNode(id)) })

test("a checkpoint at every event of a stream continues like the session that never stopped", () => {
  const next = random(20261223), events = longStream(next, 60), run = (cut) => {
    const make = () => createSurfaceSession({ clock: fakeClock(), onAction: () => ({ status: "succeeded" }) })
    let session = make()
    events.forEach((event, i) => {
      assert.equal(session.receive(event).outcome, "applied")
      if (i % 7 === 3) session.surface("s").setInput("f0", `u${i}`)
      if (i % 11 === 5) session.surface("s").act("go")
      if (i !== cut) return
      const saved = session.checkpoint()
      assert.ok(isJsonValue(saved, 200))
      const wire = JSON.stringify(saved)
      session = make()
      assert.deepEqual(session.restore(JSON.parse(wire)), { ok: true, surfaceIds: ["s"] })
      assert.equal(JSON.stringify(session.checkpoint()), wire)
    })
    return everything(session)
  }
  const whole = run(-1)
  for (let cut = 0; cut < events.length; cut++) assert.deepEqual(run(cut), whole, `cut after event ${cut}`)
})

test("the same events and the same input give equal snapshots and equal action ids", () => {
  const events = longStream(random(7), 80), run = () => {
    const ctx = open(undefined, {})
    for (const [i, event] of events.entries()) {
      ctx.session.receive(event)
      if (i % 9 === 2) ctx.view.setInput("f0", `u${i}`)
      if (i % 9 === 4) ctx.view.act("go")
    }
    return { ...everything(ctx.session), ids: ctx.calls.map(({ id }) => id), changes: ctx.changes }
  }
  assert.deepEqual(run(), run())
  assert.ok(run().ids.length > 3)
})

test("restore refuses a bad file whole, and an unknown version keeps its data with the host", () => {
  const { session } = open([text("t")], {}, { data: { a: 1 } })
  session.receive(stream("u").start([text("t")]))
  const good = JSON.parse(JSON.stringify(session.checkpoint())), change = (edit) => { const copy = structuredClone(good); edit(copy); return copy }
  const bad = [null, {}, "{", change((c) => { c.format = "x" }), change((c) => { c.surfaces[1].root.children[0].id = "no good" }), change((c) => { c.surfaces[1].revision = -1 }), change((c) => { c.surfaces[1].id = "s" }), change((c) => { c.surfaces[1].status = "odd" }),
    change((c) => { c.surfaces[1].inputs = [{ nodeId: "t" }] }), change((c) => { c.actions = [{ id: "a" }] }), change((c) => { c.surfaces[1].root.children.push({ id: "t", type: "text" }) }), change((c) => { delete c.surfaces }),
    new Proxy(good, { get() { throw new Error("trap") } })]
  const fresh = open(undefined, {})
  for (const file of bad) assert.deepEqual([fresh.session.restore(file).code, fresh.session.surfaceIds(), fresh.changes.length], ["invalid_checkpoint", [], 0])
  assert.equal(fresh.session.restore(change((c) => { c.version = 2 })).code, "unsupported_checkpoint")
  assert.equal(fresh.session.restore(JSON.stringify(good)).ok, true)
  assert.deepEqual([fresh.changes.map(({ cause, surfaceId, placed }) => [cause, surfaceId, placed]), fresh.session.restore(good).code], [[["opened", "s", ["t"]], ["opened", "u", ["t"]]], "surface_exists"])
})

test("restore checks what an event would check: lengths, revisions, attempts and codes", () => {
  const limits = { maxTextLength: 10, maxDataBytes: 40 }, first = open([{ id: "f", type: "field", label: "F", value: { $bind: "/v" } }, { id: "go", type: "button", text: "Go", liveAction: true, action: { name: "go" } }], { limits, onAction: () => ({ status: "failed", message: "No" }) }, { data: { v: "" } })
  first.view.setInput("f", "0123456789")
  first.view.act("go")
  // Data has its own limit, so a producer's value can be longer than a text.
  first.send({ op: "data", path: "/v", value: "x".repeat(25) })
  first.session.receive(s.fail(1, "http.503", "m".repeat(9000)))
  const good = JSON.parse(JSON.stringify(first.session.checkpoint())), restore = (edit) => { const copy = structuredClone(good); edit(copy); return open(undefined, { limits }).session.restore(copy) }
  assert.deepEqual([good.surfaces[0].inputs[0].conflict, good.surfaces[0].error.message.length], [{ value: "x".repeat(25), revision: 1 }, 4096])
  assert.equal(restore(() => {}).ok, true)
  const input = (more) => (c) => { Object.assign(c.surfaces[0].inputs[0], more) }, action = (more) => (c) => { Object.assign(c.actions[0], more) }, error = (more) => (c) => { Object.assign(c.surfaces[0].error, more) }
  for (const edit of [input({ value: "0123456789a" }), input({ conflict: { value: "x".repeat(41), revision: 1 } }), input({ conflict: { value: "x", revision: -1 } }), input({ conflict: { value: "x", revision: 1.5 } }), input({ nodeId: "away", server: "x".repeat(41) }), input({ server: 7 }),
    action({ revision: -5 }), action({ attempt: 0 }), action({ attempt: -10 }), action({ message: "m".repeat(4097) }), action({ last: "false" }), action({ last: 0 }), action({ last: null }), error({ code: "bad code with spaces" }), error({ code: "" }), error({ message: "m".repeat(4097) })]) {
    assert.equal(restore(edit).code, "invalid_checkpoint", edit.toString())
  }
})

/** One button that was refused, a changed offer, and one that was refused and pressed again: what version 0.2.0 stores. */
function refusedOffers({ createSurfaceSession: create }) {
  const session = create({ clock: fakeClock(), onAction() {} }), button = (id) => ({ id, type: "button", text: "Pay", liveAction: true, action: { name: "pay", args: { total: { $bind: "/total" } } } })
  session.receive(s.start([button("a"), button("b"), button("c")], { data: { total: 20 } }))
  const view = session.surface("s")
  for (const id of ["a", "b"]) session.receive(s.result(view.act(id).action.id, "rejected", "The price changed."))
  session.receive(s.update(0, { op: "data", path: "/total", value: 21 }))
  view.act("b")
  view.act("c")
  return session
}
/** Its first request, as version 0.2.0 wrote it. */
const OLD_ACTION = { id: "a_0456ccd28cb0819430327cc0018f3735", surfaceId: "s", epoch: null, nodeId: "a", name: "pay", args: { total: 20 }, revision: 0, attempt: 1, status: "rejected", createdAt: 1000, message: "The price changed." }
/** The entry `./surface` of version 0.2.0 from the Git history, or null in a copy without it. */
async function version020(t) {
  const files = new Map(), read = (name) => {
    if (files.has(name)) return
    files.set(name, execFileSync("git", ["show", `58a48a6703a19089cc254716952356fd0b111591:dist/${name}`], { cwd: new URL("..", import.meta.url), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }))
    for (const [, next] of files.get(name).matchAll(/from "\.\/([\w-]+\.js)"/g)) read(next)
  }
  try { read("surface.js") } catch {
    assert.ok(!process.env.CI, "CI needs the full Git history: fetch-depth: 0")
    return null
  }
  const folder = mkdtempSync(join(tmpdir(), "genui-0.2.0-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  writeFileSync(join(folder, "package.json"), '{"type":"module"}')
  for (const [name, text] of files) writeFileSync(join(folder, name), text)
  return import(pathToFileURL(join(folder, "surface.js")).href)
}

test("a checkpoint of version 0.2.0 loads, and its newest answer is there", () => {
  // Version 0.2.0 has no `last`, so this is what it writes.
  const saved = JSON.parse(JSON.stringify(refusedOffers({ createSurfaceSession }).checkpoint()))
  for (const action of saved.actions) assert.equal(delete action.last, true)
  assert.deepEqual(saved.actions[0], OLD_ACTION)
  const { session } = open(undefined, {})
  assert.equal(session.restore(saved).ok, true)
  const view = session.surface("s"), { id, status, message } = OLD_ACTION
  assert.deepEqual(view.getNode("a").action, { name: "pay", state: "ready", last: { id, status, message } })
  // The newer request of this button has no answer, so the older answer does not come back.
  assert.deepEqual(view.getNode("b").action, { name: "pay", state: "unknown" })
  // What a session of this version writes decides by itself, also when no answer is shown.
  const cleared = refusedOffers({ createSurfaceSession })
  cleared.receive(s.update(1, { op: "remove", nodeId: "a" }))
  cleared.receive(s.update(2, { op: "insert", parentId: "s", node: { id: "a", type: "button", text: "Pay", action: { name: "ask" } } }))
  const later = open(undefined, {})
  later.session.restore(JSON.parse(JSON.stringify(cleared.checkpoint())))
  assert.equal(later.view.getNode("a").action.last, undefined)
})

test("version 0.2.0 and this one read each other's checkpoints", async (t) => {
  const old = await version020(t)
  if (!old) return t.skip("no Git history")
  const now = { createSurfaceSession }, load = (api, saved) => {
    const session = api.createSurfaceSession({ clock: fakeClock(), onAction() {} })
    assert.deepEqual(session.restore(JSON.parse(JSON.stringify(saved))), { ok: true, surfaceIds: ["s"] })
    return session
  }
  const states = (session) => ["a", "b", "c"].map((id) => session.surface("s").getNode(id).action.state)
  // The old version writes what the test above reads.
  const plain = (saved) => ({ ...saved, actions: saved.actions.map(({ last, ...action }) => action) })
  assert.deepEqual(refusedOffers(old).checkpoint().actions[0], OLD_ACTION)
  assert.deepEqual(refusedOffers(old).checkpoint(), plain(refusedOffers(now).checkpoint()))
  const up = load(now, refusedOffers(old).checkpoint())
  assert.deepEqual([states(up), up.surface("s").getNode("a").action.last.message], [["ready", "unknown", "unknown"], "The price changed."])
  // Back: it skips the new key, keeps every request with its id and answer, and sends none again.
  const down = load(old, refusedOffers(now).checkpoint())
  assert.deepEqual([states(down), down.surface("s").getNode("a").action], [["ready", "unknown", "unknown"], { name: "pay", state: "ready" }])
  assert.deepEqual(down.actions(), load(old, refusedOffers(old).checkpoint()).actions())
  assert.equal(down.surface("s").act("b").code, "outcome_unknown")
  // And up again.
  assert.equal(load(now, down.checkpoint()).surface("s").getNode("a").action.last.message, "The price changed.")
})

test("a checkpoint without inputs has no user value, and the same intent is still known", () => {
  const { session, view } = open([{ id: "f", type: "field", label: "Name" }, { id: "go", type: "button", text: "Go", liveAction: true, action: { name: "go", args: { name: { $input: "f" } } } }], {})
  view.setInput("f", "private words")
  const { id } = view.act("go").action, saved = session.checkpoint({ inputs: false })
  assert.ok(!JSON.stringify(saved).includes("private words"))
  assert.deepEqual([saved.surfaces[0].inputs, saved.actions[0].args], [[], null])
  const later = open(undefined, {})
  later.session.restore(saved)
  assert.equal(later.session.retryAction(id).code, "invalid_input")
  later.view.setInput("f", "private words")
  assert.equal(later.view.act("go").code, "outcome_unknown")
  assert.equal(later.session.retryAction(id).action.id, id)
})

test("a trace never holds a property, a user value or an argument", () => {
  const secret = (what) => `SECRET ${what}`, traces = []
  const session = createSurfaceSession({ clock: fakeClock(), onTrace: (entry) => traces.push(entry), onAction: () => { throw new Error(secret("answer")) } })
  const node = { id: "f", type: "field", label: secret("label"), value: secret("value") }
  session.receive({ ...s.start([node, { id: "go", type: "button", text: secret("text"), liveAction: true, action: { name: "go", args: { a: { $input: "f" }, b: secret("argument") } } }], { data: { k: secret("data") } }), meta: { source: "agent", task: secret("task") }, [secret("key")]: 1 })
  const view = session.surface("s")
  view.setInput("f", secret("typed"))
  view.act("go")
  view.act(secret("node"))
  session.receive(s.update(0, { op: "set", nodeId: "f", props: { value: secret("other"), kind: secret("kind") } }))
  session.receive(s.update(1, { op: "remove", nodeId: "none" }))
  session.receive(s.update(1, { op: "data", path: `/${secret("path")}/x`, value: 1 }))
  session.receive(secret("not json"))
  session.receive({ type: secret("type"), data: {} })
  session.receive(s.fail(1, "timeout", secret("error")))
  assert.equal(new Set(traces.map(({ kind }) => kind)).size, 4)
  // A key that this version does not know is named, because the producer's developer needs it. Its value is not.
  assert.deepEqual(traces.filter((entry) => JSON.stringify(entry).includes("SECRET")).map(({ skipped }) => skipped), [["/SECRET key", "/meta/task"]])
})

test("after any mix of events, input and actions every cached view is what a fresh session shows, and every change was reported", () => {
  const next = random(20261223), pick = (n) => Math.floor(next() * n), answer = () => ({ status: ["succeeded", "failed", "rejected"][pick(3)] })
  const button = (id) => ({ id, type: "button", text: "Go", ...(next() < 0.7 ? { liveAction: true } : {}), ...(next() < 0.2 ? { disabled: true } : {}), action: { name: "go", args: { ...(next() < 0.6 ? { a: { $input: `n${pick(9)}` } } : {}), b: { $bind: "/v" } }, ...(next() < 0.3 ? { key: `k${pick(2)}` } : {}) } })
  const make = (id) => [() => text(id, next() < 0.5 ? { $bind: "/v" } : `t${pick(3)}`), () => ({ id, type: "field", label: "F", kind: ["text", "number"][pick(2)], required: next() < 0.5, value: next() < 0.3 ? { $bind: "/v" } : `${pick(3)}` }),
    () => ({ id, type: "checkbox", label: "C", checked: next() < 0.5 }), () => button(id), () => ({ id, type: "alien", title: "A", ...(next() < 0.5 ? { children: [] } : {}) }), () => group(id, []), () => button(id), () => button(id)][pick(8)]()
  const { session, view, changes } = open(list(9, (i) => make(`n${i}`)), { onAction: answer }, { data: { v: "0" } })
  let revision = 0, epoch, known = new Map(), acted = 0, late = 0
  for (let step = 0; step < 4000; step++) {
    const id = `n${pick(9)}`, here = view.getNode(id), e = stream("s", epoch), r = next()
    let event
    if (r < 0.2) view.setInput(id, here?.type === "checkbox" ? next() < 0.5 : `${pick(3)}`)
    else if (r < 0.35) { for (let i = 0; i < 9; i++) if (view.act(`n${i}`).ok) acted++ }
    else if (r < 0.4) view.resolveConflict(id, next() < 0.5 ? "mine" : "theirs") || view.clearInput(id)
    else if (r < 0.43) {
      // A second word about an old request: a refusal after a failure, a success after both, or nothing new.
      const known = session.actions().filter(({ status }) => status !== "succeeded"), { id: actionId } = known[pick(known.length)] ?? {}
      if (actionId && session.settleAction(actionId, { ...answer(), message: `late ${step}` })) late++
    } else if (r < 0.45) event = e.complete(revision)
    else if (r < 0.455) event = e.fail(revision)
    else if (r < 0.5) event = stream("s", epoch = next() < 0.3 ? `e${step}` : epoch).start(list(9, (i) => make(`n${i}`)).filter(() => next() < 0.8), { data: { v: `${pick(3)}` }, ...(next() < 0.2 ? { requires: ["alien"] } : {}) }, ++revision)
    else if (r < 0.6) event = e.update(revision, { op: "data", path: "/v", ...(next() < 0.8 ? { value: next() < 0.5 ? pick(3) : `${pick(3)}` } : {}) })
    else if (!here) event = e.update(revision, { op: "insert", parentId: "s", index: 0, node: make(id) })
    else event = e.update(revision, [{ op: "remove", nodeId: id }, { op: "replace", nodeId: id, node: make(id) }, { op: "set", nodeId: id, props: { label: "L", value: `${pick(3)}`, checked: next() < 0.5 } }, { op: "set", nodeId: id, unset: ["value", "action"] }, { op: "move", nodeId: id, parentId: "s", index: 0 }][pick(5)])
    if (event && session.receive(event).outcome === "applied" && event.type === "surface.updated") revision++
    const reported = new Set(changes.splice(0).flatMap(({ placed, removed, updated }) => [...placed, ...removed, ...updated]))
    const now = new Map(list(9, (i) => [`n${i}`, view.getNode(`n${i}`)]))
    for (const [key, node] of now) if (known.has(key) && known.get(key) !== node) assert.ok(reported.has(key), `step ${step}: "${key}" changed without a report`)
    known = now
    if (step % 5) continue
    const fresh = createSurfaceSession({ clock: fakeClock(), onAction: answer })
    assert.equal(fresh.restore(session.checkpoint()).ok, true)
    for (const [key, node] of now) assert.deepEqual(node, fresh.surface("s").getNode(key), `step ${step}, "${key}"`)
    assert.deepEqual(fresh.surface("s").info(), view.info())
  }
  assert.ok(acted > 50 && late > 30, `${acted} actions, ${late} late answers`)
})
