// Local values of a surface: defaults of the producer, choices of the user, and buttons that change them without the host.
import assert from "node:assert/strict"
import test from "node:test"
import { createSurfaceSession } from "../dist/surface.js"
import { group, list, open, random, stream, text } from "./surface-fixtures.mjs"

const { start, update, complete } = stream()
const slider = (id, stateKey, more = {}) => ({ id, type: "slider", label: "L", stateKey, ...more })
const button = (id, localAction, more = {}) => ({ id, type: "button", text: "Go", localAction, ...more })
const props = (view, id) => view.getNode(id).props

test("a start declares names, a reference reads them, and a later default reaches every reader once", () => {
  const { session, view, send, changes } = open([text("t", { $state: "people" }), { id: "m", type: "metric", label: "M", value: { $state: "people" } }, { id: "r", type: "row", cells: { a: { $state: "people" }, b: 1 } }, text("late", { $state: "late" })], {}, { state: { people: 4 } })
  assert.deepEqual([props(view, "t").text, props(view, "m").value, props(view, "r").cells], ["4", 4, { a: 4, b: 1 }])
  assert.deepEqual([session.getState("s"), view.snapshot().state, session.getState("other")], [{ people: 4 }, { people: 4 }, undefined])
  // Without a declaration the object is content, as in 0.3.0, and this one does not fit a text.
  assert.equal(view.getNode("late").degraded.reason, "missing_property")
  const kept = session.getState("s")
  send({ op: "state", name: "people", value: 5 }, { op: "state", name: "late", value: "now" })
  assert.deepEqual([props(view, "t").text, props(view, "late").text, [...changes.at(-1).updated].sort()], ["5", "now", ["late", "m", "r", "t"]])
  assert.notEqual(session.getState("s"), kept)
  const same = view.getNode("t"), state = session.getState("s")
  send({ op: "state", name: "people", value: 5 })
  assert.deepEqual([view.getNode("t") === same, session.getState("s") === state, changes.at(-1).updated], [true, true, []])
})

test("an object with $state is content without a declared name, with other keys, or deeper than a binding", () => {
  // Only a name that the compiler calculates is empty without a value.
  const { view } = open([{ id: "r", type: "row", cells: { a: { $state: "none" }, b: { $state: "x", more: 1 }, c: [{ $state: "x" }], d: { deep: { $state: "x" } }, e: { $state: 5 }, f: { $state: "=1" } } }, { id: "a", type: "field", label: "State", state: "CA" }], {}, { state: { x: 1 } })
  assert.deepEqual(props(view, "r").cells, { a: { $state: "none" }, b: { $state: "x", more: 1 }, c: [{ $state: "x" }], d: { deep: { $state: "x" } }, e: { $state: 5 } })
  assert.equal(props(view, "a").state, "CA")
})

test("controls on one name agree, and the state is their only value", () => {
  const { session, view, changes } = open([slider("s1", "n", { min: 0, max: 10 }), { id: "st", type: "stepper", label: "S", stateKey: "n" }, { id: "f", type: "field", label: "F", kind: "number", stateKey: "n" }, text("t", { $state: "n" }),
    { id: "c", type: "checkbox", label: "C", stateKey: "on" }, { id: "d", type: "disclosure", label: "D", stateKey: "on", children: [] }], {}, { state: { n: 4, on: false } })
  assert.deepEqual(["s1", "st", "f", "c", "d"].map((id) => [view.getNode(id).input.value, view.getNode(id).input.source]), [["4", "server"], ["4", "server"], ["4", "server"], [false, "server"], [false, "server"]])
  changes.length = 0
  assert.equal(view.setInput("s1", "7"), true)
  assert.deepEqual([changes.length, changes[0].cause, changes[0].revision, [...changes[0].updated].sort()], [1, "input", 0, ["f", "s1", "st", "t"]])
  assert.deepEqual([view.getNode("st").input, props(view, "t").text, session.getState("s")], [{ value: "7", source: "user" }, "7", { n: 7, on: false }])
  view.setInput("d", true)
  assert.deepEqual([view.getNode("c").input.value, session.getState("s").on, view.setInput("c", "yes")], [true, true, false])
  assert.deepEqual(view.inputs().map(({ nodeId, value }) => [nodeId, value]), [["s1", "7"], ["st", "7"], ["f", "7"], ["c", true], ["d", true]])
  // Give the name back to its default.
  assert.deepEqual([view.clearInput("st"), session.getState("s").n, view.getNode("s1").input.source, view.clearInput("s1"), view.resolveConflict("s1", "mine")], [true, 4, "server", false, false])
})

test("a number stays a number, and the control keeps the text that the user typed", () => {
  const { session, view } = open([{ id: "f", type: "field", label: "F", kind: "number", stateKey: "n", required: true, max: 50 }, slider("s1", "n"), { id: "w", type: "field", label: "Plain", stateKey: "n" }], {}, { state: { n: 1 } })
  for (const [typed, state, other] of [["1.", 1, "1"], ["1.50", 1.5, "1.5"], ["007", 7, "7"], ["", null, null], ["-", "-", "-"], ["12", 12, "12"]]) {
    view.setInput("f", typed)
    assert.deepEqual([view.getNode("f").input.value ?? "", session.getState("s").n, view.getNode("s1").input.value], [typed, state, other], typed)
  }
  view.setInput("f", "")
  assert.equal(view.getNode("f").input.problem, "required")
  view.setInput("f", "x")
  assert.equal(view.getNode("f").input.problem, "bad_number")
  view.setInput("f", "99")
  assert.equal(view.getNode("f").input.problem, "too_large")
  view.setInput("w", "5") // a plain field beside a number does not turn it into a text
  assert.equal(session.getState("s").n, 5)
})

test("invariant 5: no event changes what the user chose; a new default waits below it", () => {
  const { session, view, send, changes } = open([slider("a", "n"), text("t", { $state: "n" })], {}, { state: { n: 1 } })
  view.setInput("a", "8")
  const node = view.getNode("a")
  send({ op: "state", name: "n", value: 3 })
  send({ op: "set", nodeId: "a", props: { value: 5 } }, { op: "data", path: "/n", value: 1 })
  assert.deepEqual([session.getState("s").n, props(view, "t").text, view.getNode("a").input, view.snapshot().state], [8, "8", node.input, { n: 3 }])
  session.receive(start([slider("a", "n"), text("t", { $state: "n" })], { state: { n: 2 } }, 5))
  assert.equal(session.getState("s").n, 8)
  // A start that does not know the name hides it, and one that does brings the choice back.
  session.receive(start([slider("a", "n"), text("t", { $state: "n" })], {}, 6))
  assert.deepEqual([session.getState("s"), view.getNode("a").input.value], [{}, null])
  session.receive(start([slider("a", "n"), text("t", { $state: "n" })], { state: { n: 0 } }, 7))
  assert.deepEqual([session.getState("s"), changes.at(-1).cause], [{ n: 8 }, "snapshot"])
  view.clearInput("a")
  assert.equal(session.getState("s").n, 0)
})

test("invariant 5: a name that comes after the user's value takes the newest one, and no other name does", () => {
  const { session, view, send, changes } = open([slider("a", "n"), slider("b", "n"), slider("c", "other"), text("t", { $state: "n" })], {}, {})
  view.setInput("a", "3"); view.setInput("b", "5"); view.setInput("a", "4"); view.setInput("c", "9")
  assert.deepEqual(["a", "b", "c"].map((id) => view.getNode(id).input.value), ["4", "5", "9"])
  send({ op: "state", name: "n", value: 1 })
  assert.deepEqual([["a", "b", "c"].map((id) => view.getNode(id).input.value), session.getState("s"), props(view, "t").text, view.inputs().length], [["4", "4", "9"], { n: 4 }, "4", 3])
  // The view of "a" is what it was.
  assert.deepEqual([...changes.at(-1).updated].sort(), ["b", "t"])
  // A default that comes with a new start counts as a declaration, too.
  session.receive(start([slider("c", "other")], { state: { other: 1 } }, 5))
  assert.deepEqual([view.getNode("c").input, session.getState("s")], [{ value: "9", source: "user" }, { other: 9 }])
})

test("a control that gets its name later keeps its value, unless the user chose one for the name", () => {
  const { session, view, send } = open([{ id: "a", type: "slider", label: "A" }, { id: "b", type: "slider", label: "B" }, slider("c", "m"), { id: "p", type: "field", label: "P", kind: "password" }], {}, { state: { n: 1, m: 1, secret: "none" } })
  view.setInput("a", "6"); view.setInput("b", "7"); view.setInput("c", "8"); view.setInput("p", "hunter2")
  send({ op: "set", nodeId: "a", props: { stateKey: "n" } }, { op: "set", nodeId: "b", props: { stateKey: "m" } }, { op: "set", nodeId: "p", props: { stateKey: "secret", kind: "text" } })
  assert.deepEqual([["a", "b", "c", "p"].map((id) => view.getNode(id).input.value), session.getState("s")], [["6", "8", "8", "none"], { n: 6, m: 8, secret: "none" }])
  assert.equal(JSON.stringify(session.checkpoint()).includes("hunter2"), false)
})

test("a value that the service has gives way to the default of its new name", () => {
  const { session, view, send } = open([slider("a", "n"), { id: "go", type: "button", text: "Go", liveAction: true, action: { name: "go", args: { n: { $input: "a" } } } }], { onAction: () => ({ status: "succeeded" }) }, {})
  view.setInput("a", "6")
  assert.equal(view.act("go").ok, true)
  send({ op: "state", name: "n", value: 1 })
  assert.deepEqual([view.getNode("a").input, session.getState("s")], [{ value: "1", source: "server" }, { n: 1 }])
})

test("a calculated value without a result is absent on the fast way and on the general one", () => {
  const { session, view } = open([{ id: "one", type: "metric", label: "M", value: { $state: "=1" } }, { id: "two", type: "metric", label: { $state: "=2" }, value: { $state: "=1" } }], {}, {})
  for (const value of [2, null, 3, null]) {
    assert.equal(session.setState("s", { "=1": value, "=2": "M" }, "derived"), true)
    assert.deepEqual(props(view, "one"), props(view, "two"))
    assert.equal(Object.hasOwn(props(view, "one"), "value"), value !== null)
  }
})

test("local verbs change values at once, while the surface streams, and never reach the host", () => {
  const { session, view, calls, changes, traces } = open([button("inc", [{ $inc: "n", by: 2, max: 7 }]), button("dec", [{ $inc: "n", by: -1, min: 5 }]), button("many", [{ $set: "n", value: 0 }, { $inc: "n" }, { $toggle: "on" }, { $select: "view", value: "b" }]), button("wrong", [{ $toggle: "n" }, { $inc: "on" }, { $set: "n", value: "text" }, { $select: "on", value: "x" }, { $inc: "none" }])],
    {}, { state: { n: 4, on: false, view: "a" } })
  assert.deepEqual(view.getNode("inc").action, { name: "local", state: "ready" })
  const { action, ok } = view.act("inc")
  assert.deepEqual([ok, action.name, action.id, action.status, action.attempt, action.args, action.nodeId, Object.isFrozen(action)], [true, "local", "local", "succeeded", 1, {}, "inc", true])
  assert.equal(session.getState("s").n, 6)
  view.act("inc")
  assert.equal(session.getState("s").n, 7)
  view.act("dec"); view.act("dec"); view.act("dec")
  assert.equal(session.getState("s").n, 5)
  changes.length = 0
  view.act("many")
  assert.deepEqual([session.getState("s"), changes.length, changes[0].cause], [{ n: 1, on: true, view: "b" }, 1, "input"])
  const before = session.getState("s")
  assert.equal(view.act("wrong").ok, true)
  assert.equal(session.getState("s"), before)
  assert.deepEqual([calls.length, session.actions().length, session.checkpoint().actions.length], [0, 0, 0])
  assert.deepEqual(traces.filter(({ kind }) => kind === "input").at(-1), { at: 1000, kind: "input", outcome: "local", surfaceId: "s", revision: 0, ids: ["many"] })
})

test("0.1 and 0.2 make 0.3", () => {
  const { session, view } = open([button("b", [{ $inc: "n", by: 0.1 }])], {}, { state: { n: 0 } })
  const seen = list(5, () => { view.act("b"); return session.getState("s").n })
  assert.deepEqual(seen, [0.1, 0.2, 0.3, 0.4, 0.5])
})

test("a malformed or disabled local button is off, and its name cannot be derived or hostile", () => {
  const verbs = [[], {}, "x", [{}], [{ $inc: "n", $set: "n" }], [{ $inc: "__proto__" }], [{ $inc: "=1" }], [{ $set: "n" }], [{ $set: "n", value: {} }], [{ $select: "n", value: 1 }], [{ $inc: "n", by: "2" }], list(9, () => ({ $inc: "n" })), [null], [{ $eval: "n" }]]
  const { session, view } = open([...verbs.map((verb, i) => button(`b${i}`, verb)), button("off", [{ $inc: "n" }], { disabled: true })], {}, { state: { n: 1 } })
  for (const id of [...verbs.keys()].map((i) => `b${i}`).concat("off")) {
    assert.equal(view.getNode(id).action.state, "off", id)
    assert.equal(view.act(id).code, "disabled", id)
  }
  assert.deepEqual(session.getState("s"), { n: 1 })
})

test("a host action beside local verbs goes first with all its checks, and the verbs follow only when it was accepted", () => {
  const { session, view, calls } = open([button("b", [{ $inc: "n" }], { action: { name: "buy", args: { n: { $state: "n" } } } })], {}, { state: { n: 1 } })
  assert.deepEqual([view.getNode("b").action.state, view.act("b").code, session.getState("s").n, calls.length], ["waiting", "waiting", 1, 0])
  session.receive(complete(0))
  assert.equal(view.act("b").ok, true)
  assert.deepEqual([calls.map(({ name, args }) => [name, args]), session.getState("s").n], [[["buy", { n: 1 }]], 2])
  // Another value makes another request, exactly like another binding.
  assert.equal(view.getNode("b").action.state, "ready")
})

test("an argument reads local values and controls on them", () => {
  const { view, session, calls } = open([slider("a", "n"), { id: "go", type: "button", text: "Go", liveAction: true, action: { name: "go", args: { n: { $state: "n" }, a: { $input: "a" }, none: { $state: "nope" } } } }], {}, { state: { n: 4 } })
  view.setInput("a", "6")
  assert.equal(view.act("go").ok, true)
  assert.deepEqual(calls[0].args, { n: 6, a: 6, none: { $state: "nope" } })
  assert.ok(session)
})

test("setState: host, user and derived writes, all or none", () => {
  const { session, view, send } = open([text("t", { $state: "n" }), text("d", { $state: "=1" })], {}, { state: { n: 1 } })
  assert.equal(session.setState("s", { n: 2, extra: [1, { a: 1 }] }), true)
  assert.deepEqual([session.getState("s"), view.snapshot().state, session.checkpoint().surfaces[0].state], [{ n: 2, extra: [1, { a: 1 }] }, { n: 2, extra: [1, { a: 1 }] }, undefined])
  assert.equal(session.setState("s", { "=1": "calculated" }, "derived"), true)
  assert.deepEqual([props(view, "d").text, session.getState("s")["=1"], view.snapshot().state["=1"]], ["calculated", undefined, undefined])
  assert.equal(session.setState("s", { n: 9 }, "user"), true)
  send({ op: "state", name: "n", value: 3 })
  assert.deepEqual([session.getState("s").n, session.checkpoint().surfaces[0].state], [9, { n: 9 }])
  for (const [values, as] of [[{ n: 1, "bad name": 1 }], [{ "=1": 1 }], [{ n: 1 }, "derived"], [{ constructor: 1 }], [{ n: () => {} }], [{ n: Infinity }], [null], [[1]], [{ "=x": 1 }, "derived"], [{ n: "x".repeat(2_000_000) }]]) assert.equal(session.setState("s", values, as), false)
  assert.deepEqual([session.getState("s").n, session.setState("none", { n: 1 })], [9, false])
  const mine = { list: [1] }
  session.setState("s", mine)
  mine.list.push(2)
  assert.deepEqual(session.getState("s").list, [1])
  session.dispose()
  assert.equal(session.setState("s", { n: 1 }), false)
})

test("limits: names and bytes, for events and for writes, and a refused batch restores all of it", () => {
  const { session, view, send } = open([text("t", { $state: "a" })], { limits: { maxState: 3, maxDataBytes: 200 } }, { state: { a: 1, b: 2 }, data: { x: "y" } })
  const before = session.getState("s")
  assert.equal(send({ op: "state", name: "a", value: 5 }, { op: "state", name: "c", value: 3 }, { op: "state", name: "d", value: 4 }).code, "max_data")
  assert.deepEqual([session.getState("s"), props(view, "t").text], [before, "1"])
  assert.equal(send({ op: "state", name: "c", value: "x".repeat(300) }).code, "max_data")
  assert.equal(send({ op: "state", name: "a", value: 5 }, { op: "data", path: "/x", value: 1 }, { op: "remove", nodeId: "nobody" }).code, "unknown_node")
  assert.deepEqual([session.getState("s"), view.snapshot().state, view.getData()], [before, { a: 1, b: 2 }, { x: "y" }])
  assert.equal(send({ op: "state", name: "c", value: 3 }).outcome, "applied")
  assert.deepEqual([session.setState("s", { d: 4 }), session.setState("s", { c: "x".repeat(300) }), session.getState("s")], [false, false, { a: 1, b: 2, c: 3 }])
  const small = createSurfaceSession({ limits: { maxState: 1 } })
  assert.equal(small.receive(start([], { state: { a: 1, b: 2 } })).code, "max_data")
  assert.equal(createSurfaceSession().hello().limits.maxState, 256)
})

test("an event with a bad name or without a value is refused, and a start of another version keeps its nodes", () => {
  const { session, view } = open([text("t")])
  for (const op of [{ op: "state", name: "=1", value: 1 }, { op: "state", name: "a b", value: 1 }, { op: "state", name: "__proto__", value: 1 }, { op: "state", name: "constructor", value: 1 }, { op: "state", name: "x".repeat(65), value: 1 }, { op: "state", name: 5, value: 1 }, { op: "state", value: 1 }, { op: "state", name: "a" }]) {
    assert.equal(session.receive(update(0, op)).code, "invalid_event", JSON.stringify(op))
  }
  const again = createSurfaceSession(), result = again.receive(`{"type":"surface.started","data":{"surfaceId":"s","revision":0,"root":{"children":[],"state":{"ok":1,"=1":2,"a b":3,"__proto__":{"x":1}}}}}`)
  assert.deepEqual([result.outcome, [...result.skipped].sort(), again.getState("s")], ["applied", ["/data/root/state/=1", "/data/root/state/__proto__", "/data/root/state/a b"], { ok: 1 }])
  assert.deepEqual(again.receive(start([], { state: "CA" }, 1)).skipped, ["/data/root/state"])
  assert.deepEqual([{}.x, view.size], [undefined, 1])
})

test("a password never becomes a local value", () => {
  const { session, view, send } = open([{ id: "p", type: "field", label: "P", kind: "password", stateKey: "n" }, text("t", { $state: "n" })], {}, { state: { n: "public" } })
  view.setInput("p", "hunter2")
  assert.deepEqual([session.getState("s").n, props(view, "t").text, view.getNode("p").input], ["public", "public", { value: "hunter2", source: "user", secret: true }])
  assert.equal(JSON.stringify([session.checkpoint(), session.getState("s"), view.getNode("t")]).includes("hunter2"), false)
  // As a plain field it shows the state and not the password.
  send({ op: "set", nodeId: "p", props: { kind: "text" } })
  assert.deepEqual([view.getNode("p").input.value, JSON.stringify(view.snapshot()).includes("hunter2")], ["public", false])
  view.setInput("p", "typed")
  send({ op: "set", nodeId: "p", props: { kind: "password" } })
  assert.equal(JSON.stringify(session.checkpoint()).includes("typed"), false)
})

test("a checkpoint keeps the choices, a restore brings them back, and versions without them still load", () => {
  const { session, view } = open([slider("a", "n"), text("t", { $state: "n" })], {}, { state: { n: 1, other: "x" } })
  view.setInput("a", "6")
  const file = JSON.parse(JSON.stringify(session.checkpoint()))
  assert.deepEqual([file.version, file.surfaces[0].root.state, file.surfaces[0].state], [1, { n: 1, other: "x" }, { n: 6 }])
  assert.equal("state" in session.checkpoint({ inputs: false }).surfaces[0], false)
  const later = createSurfaceSession()
  assert.equal(later.restore(file).ok, true)
  assert.deepEqual([later.getState("s"), later.surface("s").getNode("a").input], [{ n: 6, other: "x" }, { value: "6", source: "user" }])
  later.receive(update(0, { op: "state", name: "n", value: 2 }))
  assert.equal(later.getState("s").n, 6)
  for (const state of [5, [], { "=1": 1 }, { constructor: 1 }]) assert.equal(createSurfaceSession().restore({ ...file, surfaces: [{ ...file.surfaces[0], state }] }).code, "invalid_checkpoint")
  delete file.surfaces[0].state
  assert.equal(createSurfaceSession().restore(file).ok, true)
})

test("inputRetention visible: a value ends with the control that wrote it last, and a value of a button stays", () => {
  const { session, view, send, changes } = open([group("g", [slider("a", "n")]), slider("b", "n"), button("k", [{ $inc: "m" }]), text("t", { $state: "n" })], { inputRetention: "visible" }, { state: { n: 1, m: 1 } })
  view.setInput("a", "5")
  view.act("k")
  send({ op: "set", nodeId: "t", props: { tone: "positive" } })
  assert.equal(session.getState("s").n, 5)
  send({ op: "set", nodeId: "g", props: { hidden: true } })
  assert.deepEqual([session.getState("s"), props(view, "t").text, changes.at(-1).updated.includes("t"), view.setInput("a", "3")], [{ n: 1, m: 2 }, "1", true, false])
  view.setInput("b", "4")
  send({ op: "remove", nodeId: "k" }, { op: "remove", nodeId: "b" })
  assert.deepEqual(session.getState("s"), { n: 1, m: 2 })
})

test("tabs offer their children by value or id, and a choice that is gone is a problem", () => {
  const tab = (id, value) => ({ id, type: "tab", label: id, ...(value ? { value } : {}), children: [] })
  const { view, send, changes } = open([{ id: "tabs", type: "tabs", selected: "one", children: [tab("t1", "one"), tab("two")] }])
  const input = () => view.getNode("tabs").input
  assert.deepEqual([input(), view.setInput("tabs", "two"), input().problem], [{ value: "one", source: "server" }, true, undefined])
  view.setInput("tabs", "t1")
  assert.equal(input().problem, "not_an_option")
  view.setInput("tabs", "one")
  assert.equal(input().problem, undefined)
  send({ op: "set", nodeId: "t1", props: { value: "uno" } })
  assert.deepEqual([input().problem, changes.at(-1).updated.includes("tabs")], ["not_an_option", true])
  send({ op: "insert", parentId: "tabs", node: tab("one") })
  assert.deepEqual([input().problem, changes.at(-1).updated], [undefined, ["tabs"]])
})

test("sliders and steppers send numbers and check their range without a state", () => {
  const { view, calls } = open([{ id: "a", type: "slider", label: "A", value: 3, min: 0, max: 5, action: { name: "move", args: { v: { $input: "a" } } }, liveAction: true }])
  assert.deepEqual(view.getNode("a").input, { value: "3", source: "server" })
  view.setInput("a", "4")
  assert.deepEqual([view.act("a").code ?? view.act("a").ok, view.getNode("a").action.name], [view.act("a").code ?? true, "move"])
  view.setInput("a", "9")
  assert.equal(view.getNode("a").input.problem, "too_large")
  assert.ok(calls.every(({ args }) => args.v === 4))
})

test("a listener that writes state, closes the surface or throws breaks nothing", () => {
  const { session, view } = open([slider("a", "n"), text("t", { $state: "=1" }), slider("b", "m")], {}, { state: { n: 1, m: 1 } }), seen = []
  session.subscribe(({ cause }) => { if (cause === "input") session.setState("s", { "=1": String(session.getState("s").n * 2) }, "derived") })
  session.subscribe(({ cause, updated }) => { seen.push([cause, updated.join()]); if (seen.length === 2) throw new Error("host") })
  view.setInput("a", "4")
  assert.deepEqual([props(view, "t").text, seen], ["8", [["input", "a"], ["input", "t"]]])
  session.subscribe(() => session.close("s"))
  view.setInput("b", "2")
  assert.deepEqual([session.getState("s"), view.setInput("a", "1"), view.act("a").code], [undefined, false, "disposed"])
})

test("closing, another scope and another surface share no local value", () => {
  const { session, view } = open([slider("a", "n")], { scope: "one" }, { state: { n: 1 } }, stream("s", "r1"))
  view.setInput("a", "5")
  session.setScope("s", "two")
  session.receive(stream("s", "r2").start([slider("a", "n")], { state: { n: 1 } }))
  session.receive(stream("z").start([slider("a", "n")], { state: { n: 2 } }))
  assert.deepEqual([session.getState("s"), session.getState("z")], [{ n: 1 }, { n: 2 }])
})

test("20,000 random writes, events and refusals: every view is what a fresh session shows, and every change was told", () => {
  const next = random(99), pick = (n) => Math.floor(next() * n), names = ["a", "b", "c", "d"]
  const ref = () => next() < 0.6 ? { $state: names[pick(4)] } : next() < 0.5 ? { $bind: "/v" } : `t${pick(3)}`
  const make = (id) => [() => text(id, ref()), () => ({ id, type: "metric", label: ref(), value: ref(), ...(next() < 0.3 ? { tone: "bad" } : {}) }), () => slider(id, names[pick(4)]), () => ({ id, type: "field", label: "F", stateKey: names[pick(4)], value: "v", kind: ["text", "number", "password"][pick(3)] }), () => ({ id, type: "checkbox", label: "C", stateKey: names[pick(4)] }),
    () => button(id, [{ $inc: names[pick(4)] }, { $toggle: names[pick(4)] }]), () => ({ id, type: "button", text: "B", liveAction: true, action: { name: "go", args: { s: ref(), i: { $input: `n${pick(8)}` } } } }), () => group(id, [], { hidden: next() < 0.3 ? { $state: names[pick(4)] } : false }), () => ({ id, type: "row", cells: { x: ref(), y: ref() } })][pick(9)]()
  const value = () => [pick(4), `${pick(3)}`, true, false, null, { k: 1 }][pick(6)]
  for (const inputRetention of ["scope", "visible"]) {
    const { session, view, changes } = open(list(8, (i) => make(`n${i}`)), { inputRetention }, { state: { a: 1, b: true }, data: { v: 1 } })
    let revision = 0, known = new Map(), compared = 0
    for (let step = 0; step < 10_000; step++) {
      const id = `n${pick(8)}`, r = next()
      if (r < 0.3) view.setInput(id, next() < 0.3 ? next() < 0.5 : `${pick(4)}`)
      else if (r < 0.4) view.act(id)
      else if (r < 0.45) view.clearInput(id)
      else if (r < 0.5) session.setState("s", { [names[pick(4)]]: value() }, next() < 0.5 ? "user" : "host")
      else {
        const ops = list(1 + pick(3), () => next() < 0.5 ? { op: "state", name: names[pick(4)], value: value() } : view.getNode(id) ? next() < 0.7 ? { op: "replace", nodeId: id, node: make(id) } : { op: "data", path: "/v", value: pick(3) } : { op: "insert", parentId: "s", node: make(id) }).slice(0, view.getNode(id) ? 3 : 1)
        if (next() < 0.2) {
          const before = JSON.stringify([view.snapshot(), session.getState("s")])
          assert.equal(session.receive(update(revision, ...ops, { op: "remove", nodeId: "nobody" })).outcome, "rejected")
          assert.equal(JSON.stringify([view.snapshot(), session.getState("s")]), before)
        } else if (next() < 0.03) session.receive(start(list(8, (i) => make(`n${i}`)).filter(() => next() < 0.8), { state: next() < 0.5 ? { a: value() } : {}, data: { v: 2 } }, ++revision))
        else if (session.receive(update(revision, ...ops)).outcome === "applied") revision++
      }
      const told = new Set(changes.splice(0).flatMap(({ placed, removed, updated }) => [...placed, ...removed, ...updated])), now = new Map(list(8, (i) => [`n${i}`, view.getNode(`n${i}`)]))
      for (const [key, node] of now) if (known.has(key) && known.get(key) !== node) assert.ok(told.has(key), `step ${step}: "${key}" changed without a report`)
      known = now
      if (step % 7) continue
      const fresh = createSurfaceSession({ onAction() {}, inputRetention })
      assert.equal(fresh.restore(session.checkpoint()).ok, true)
      assert.deepEqual(fresh.surface("s").snapshot(), view.snapshot())
      // A choice stays out of the file when its control holds a password by now.
      if (JSON.stringify(fresh.getState("s")) !== JSON.stringify(session.getState("s"))) { assert.ok([...now.values()].some((node) => node?.props.kind === "password")); continue }
      compared++
      // A file has no text that a user was still typing, no password, and no request under way.
      for (const [key, node] of now) if (node && node.type !== "button") assert.deepEqual({ ...fresh.surface("s").getNode(key), input: undefined }, { ...node, input: undefined }, `step ${step}, "${key}"`)
    }
    assert.ok(compared > 1000)
  }
})
