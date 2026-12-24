import assert from "node:assert/strict"
import test from "node:test"
import { coreCatalog, createSurfaceSession } from "../dist/surface.js"
import { group, list, open, stream, text } from "./surface-fixtures.mjs"

const s = stream()
const field = (more = {}) => ({ id: "f", type: "field", label: "City", value: "Oslo", ...more })
const sendButton = { id: "send", type: "button", text: "Send", liveAction: true, action: { name: "send", args: { city: { $input: "f" } }, repeat: true } }

/** Every kind of producer event that can touch a control. `wrote` says what the producer's value is afterwards. */
const producer = {
  "set of the value": { ops: [{ op: "set", nodeId: "f", props: { value: "Bergen" } }], wrote: "Bergen" },
  "set of the user's own value": { ops: [{ op: "set", nodeId: "f", props: { value: "mine" } }], wrote: "mine" },
  "unset of the value": { ops: [{ op: "set", nodeId: "f", unset: ["value"] }], wrote: null },
  "append to the value": { ops: [{ op: "append", nodeId: "f", prop: "value", text: "!" }], wrote: "Oslo!" },
  "set of another property": { ops: [{ op: "set", nodeId: "f", props: { label: "Town", placeholder: "Name" } }] },
  "replace with the same value": { ops: [{ op: "replace", nodeId: "f", node: field({ label: "Town" }) }] },
  "replace with another value": { ops: [{ op: "replace", nodeId: "f", node: field({ value: "Bergen" }) }], wrote: "Bergen" },
  "new options": { ops: [{ op: "set", nodeId: "f", props: { options: [{ value: "Oslo", label: "Oslo" }] } }] },
  "another kind": { ops: [{ op: "set", nodeId: "f", props: { kind: "multiline" } }] },
  "disabled": { ops: [{ op: "set", nodeId: "f", props: { disabled: true } }] },
  "move": { ops: [{ op: "move", nodeId: "f", parentId: "h" }] },
  "remove and insert": { ops: [{ op: "remove", nodeId: "f" }, { op: "insert", parentId: "h", node: field() }] },
  "remove, then insert": { ops: [{ op: "remove", nodeId: "f" }], then: [{ op: "insert", parentId: "s", node: field() }] },
  "remove, then insert with another value": { ops: [{ op: "remove", nodeId: "f" }], then: [{ op: "insert", parentId: "s", node: field({ value: "Bergen" }) }], wrote: "Bergen" },
  "container replaced without it, then back": { ops: [{ op: "replace", nodeId: "g", node: group("g", []) }], then: [{ op: "insert", parentId: "g", node: field() }] },
  "another component, then back": { ops: [{ op: "replace", nodeId: "f", node: { id: "f", type: "checkbox", label: "City", checked: true } }], then: [{ op: "replace", nodeId: "f", node: field() }] },
  "bound value": { ops: [{ op: "data", path: "/city", value: "Bergen" }], bound: true, wrote: "Bergen" },
  "value above the bound one": { ops: [{ op: "data", path: "", value: { city: "Bergen" } }], bound: true, wrote: "Bergen" },
  "snapshot": { event: (r) => s.start([field(), sendButton, group("h", [])], {}, r + 1) },
  "snapshot with another value": { event: (r) => s.start([field({ value: "Bergen" }), sendButton], {}, r + 1), wrote: "Bergen" },
  "new run": { event: () => stream("s", "two").start([field(), sendButton]) },
  "completed": { event: (r) => s.complete(r) },
  "failed": { event: (r) => s.fail(r) },
}
const states = {
  server: () => {},
  user: ({ view }) => view.setInput("f", "mine"),
  empty: ({ view }) => view.setInput("f", ""),
  conflict: ({ view, send }) => {
    view.setInput("f", "mine")
    send({ op: "set", nodeId: "f", props: { value: "Hamar" } })
    assert.deepEqual(view.getNode("f").input.conflict, { value: "Hamar", revision: 1 })
    send({ op: "set", nodeId: "f", props: { value: "Oslo" } })
  },
  accepted: ({ view }) => {
    view.setInput("f", "mine")
    assert.equal(view.act("send").action.status, "succeeded")
  },
}

test("G1: no producer event deletes or replaces a user value", () => {
  let checks = 0
  for (const [name, { ops, then, event, wrote, bound }] of Object.entries(producer)) for (const [state, prepare] of Object.entries(states)) {
    const label = `${name}, ${state}`, ctx = open([group("g", [field(bound ? { value: { $bind: "/city" } } : {})]), group("h", []), sendButton], { onAction: () => ({ status: "succeeded" }) }, { data: { city: "Oslo" } })
    prepare(ctx)
    const revision = ctx.view.info().revision, mine = state === "server" ? undefined : state === "empty" ? "" : "mine"
    if (bound && state === "conflict") continue
    if (event) assert.equal(ctx.session.receive(event(revision)).outcome, "applied", label)
    for (const patch of [ops, then]) if (patch) assert.equal(ctx.send(...patch).outcome, "applied", label)
    const { input } = ctx.view.getNode("f"), server = wrote === undefined ? "Oslo" : wrote
    checks++
    if (state === "server") assert.deepEqual([input.value, input.source], [server, server === null ? "none" : "server"], label)
    else if (state === "accepted" && wrote !== undefined) assert.deepEqual([input.value, input.source, input.conflict], [server, server === null ? "none" : "server", undefined], label)
    else {
      assert.deepEqual([input.value, input.source], [mine, "user"], label)
      if (state !== "accepted" && state !== "conflict") assert.deepEqual(input.conflict?.value, server === "Oslo" || server === mine ? undefined : server, label)
      ctx.view.clearInput("f")
      assert.equal(ctx.view.getNode("f").input.value, server, label)
    }
  }
  assert.ok(checks > 100)
})

test("a conflict is visible and ends by the user's choice", () => {
  const { view, send, changes } = open([field(), text("t")])
  view.setInput("f", "Rome")
  const calm = view.getNode("t")
  send({ op: "set", nodeId: "f", props: { value: "Bergen" } })
  assert.deepEqual(view.getNode("f").input, { value: "Rome", source: "user", conflict: { value: "Bergen", revision: 1 } })
  assert.deepEqual(changes.at(-1).updated, ["f"])
  assert.equal(view.resolveConflict("f", "mine"), true)
  assert.equal(view.getNode("f").input.conflict, undefined)
  assert.equal(view.resolveConflict("f", "mine"), false)
  send({ op: "set", nodeId: "f", props: { value: "Paris" } })
  send({ op: "set", nodeId: "f", props: { value: "Rome" } })
  assert.equal(view.getNode("f").input.conflict, undefined)
  send({ op: "set", nodeId: "f", props: { value: "Paris" } })
  assert.equal(view.resolveConflict("f", "theirs"), true)
  assert.deepEqual(view.getNode("f").input, { value: "Paris", source: "server" })
  assert.equal(view.getNode("t"), calm)
  assert.deepEqual([view.clearInput("f"), view.clearInput("none"), view.setInput("none", "x"), view.setInput("t", "x"), view.setInput("f", true)], [false, false, false, false, false])
})

test("only the value that an action delivered is handed back, at the next write of the producer", () => {
  let answer
  const { view, send, session } = open([field({ value: "" }), sendButton], { onAction: () => new Promise((resolve) => { answer = resolve }) })
  view.setInput("f", "first")
  const id = view.act("send").action.id
  view.setInput("f", "second")
  session.settleAction(id, { status: "succeeded" })
  send({ op: "set", nodeId: "f", props: { value: "" } })
  assert.equal(view.getNode("f").input.value, "second")
  session.settleAction(view.act("send").action.id, { status: "failed" })
  send({ op: "set", nodeId: "f", props: { value: "" } })
  assert.equal(view.getNode("f").input.value, "second")
  session.settleAction(view.act("send").action.id, { status: "succeeded" })
  send({ op: "set", nodeId: "f", props: { label: "Next" } })
  assert.equal(view.getNode("f").input.value, "second")
  // The value was empty before, and the producer writes it empty again: the usual way to clear a form after it was sent.
  send({ op: "set", nodeId: "f", props: { value: "" } })
  assert.deepEqual(view.getNode("f").input, { value: "", source: "server" })
  assert.ok(answer)
})

test("a delivered value is handed back when the producer writes the data above it, also with the same value", () => {
  const { view, send } = open([field({ value: { $bind: "/form/city" } }), sendButton], { onAction: () => ({ status: "succeeded" }) }, { data: { form: { city: "" }, formal: 1 } })
  view.setInput("f", "Rome")
  view.act("send")
  send({ op: "data", path: "/formal", value: 2 })
  assert.equal(view.getNode("f").input.value, "Rome")
  send({ op: "data", path: "/form", value: { city: "" } })
  assert.deepEqual(view.getNode("f").input, { value: "", source: "server" })
  view.setInput("f", "Oslo")
  view.act("send")
  send({ op: "data", path: "", value: { form: { city: "" } } })
  assert.deepEqual(view.getNode("f").input, { value: "", source: "server" })
})

test("a degraded control hides the user's value, and nobody can clear what they do not see", () => {
  const { view, send, changes } = open([field()])
  view.setInput("f", "mine")
  send({ op: "set", nodeId: "f", props: { value: "Bergen", requires: ["field@2"] } })
  changes.length = 0
  assert.deepEqual([view.getNode("f").input, view.clearInput("f"), view.resolveConflict("f", "theirs"), view.resolveConflict("f", "mine"), changes.length], [undefined, false, false, false, 0])
  send({ op: "set", nodeId: "f", unset: ["requires"] })
  assert.deepEqual(view.getNode("f").input, { value: "mine", source: "user", conflict: { value: "Bergen", revision: 1 } })
})

test("a workflow goes forward and back, and every step keeps its values", () => {
  const calls = [], step = (n) => group("step", [{ id: `f${n}`, type: "field", label: `Field ${n}`, kind: n === 1 ? "number" : "text" }])
  const next = { id: "next", type: "button", text: "Book", liveAction: true, action: { name: "book", args: { one: { $input: "f1" }, two: { $input: "f2" }, ok: { $input: "agree" } } } }
  const ctx = open([step(1), { id: "agree", type: "checkbox", label: "I agree" }, next], { onAction: (request) => { calls.push(request) } })
  assert.equal(ctx.view.act("next").code, "invalid_input")
  ctx.view.setInput("f1", "42")
  ctx.send({ op: "replace", nodeId: "step", node: step(2) })
  ctx.view.setInput("f2", "window")
  ctx.view.setInput("agree", true)
  ctx.send({ op: "replace", nodeId: "step", node: step(1) })
  assert.equal(ctx.view.getNode("f1").input.value, "42")
  ctx.send({ op: "replace", nodeId: "step", node: step(2) })
  assert.equal(ctx.view.getNode("f2").input.value, "window")
  const saved = JSON.parse(JSON.stringify(ctx.session.checkpoint()))
  assert.equal(ctx.view.act("next").ok, true)
  // `f1` is on another step, and its value still goes out as a number. After a restore it is the same request.
  assert.deepEqual(calls[0].args, { one: 42, two: "window", ok: true })
  const later = createSurfaceSession({ onAction: (request) => { calls.push(request) } })
  assert.equal(later.restore(saved).ok, true)
  assert.equal(later.surface("s").act("next").ok, true)
  assert.deepEqual([calls[1].args, calls[1].id], [calls[0].args, calls[0].id])
})

test("problems of every kind, on the value that the user sees", () => {
  const check = (props, value, problem) => {
    const { view } = open([field({ value: undefined, ...props })].map((node) => JSON.parse(JSON.stringify(node))))
    if (value !== undefined) assert.equal(view.setInput("f", value), true)
    assert.equal(view.getNode("f").input.problem, problem, `${JSON.stringify(props)} ${value}`)
  }
  check({ required: true }, undefined, "required")
  check({ required: true }, "", "required")
  check({ required: true }, "x", undefined)
  check({}, "", undefined)
  check({ maxLength: 3 }, "abcd", "too_long")
  check({ kind: "number", min: 2, max: 9 }, "1", "too_small")
  check({ kind: "number", min: 2, max: 9 }, "10", "too_large")
  check({ kind: "number", min: 2, max: 9 }, "2.5e0", undefined)
  for (const bad of ["1,5", "ten", "0x10", " 4", "Infinity", "--1", "1e999"]) check({ kind: "number" }, bad, "bad_number")
  for (const [kind, good, bad] of [["email", "a@b.no", "a@b@c"], ["url", "https://example.org/x", "example"], ["date", "2028-02-29", "2027-02-29"]]) {
    check({ kind }, good, undefined)
    check({ kind }, bad, "bad_format")
  }
  const options = [{ value: "a", label: "A" }, { value: "b", label: "B", disabled: true }]
  check({ options }, "a", undefined)
  check({ options }, "b", "not_an_option")
  check({ options, value: "gone" }, undefined, "not_an_option")
  const box = open([{ id: "f", type: "checkbox", label: "I agree", required: true }]).view
  assert.equal(box.getNode("f").input.problem, "required")
  box.setInput("f", true)
  assert.equal(box.getNode("f").input.problem, undefined)
  // An address of 200,000 characters must not take time.
  const began = performance.now()
  check({ kind: "email" }, `${"a".repeat(200_000)}@`, "bad_format")
  assert.ok(performance.now() - began < 1000)
})

test("a password never leaves the session", () => {
  const secret = "hunter2-secret", login = { id: "go", type: "button", text: "Log in", liveAction: true, action: { name: "login", args: { password: { $input: "f" } } } }
  const start = [field({ value: "", kind: "password", required: true }), login], calls = []
  const ctx = open(start, { onAction: (request) => { calls.push(request) } })
  ctx.view.setInput("f", secret)
  const { action } = ctx.view.act("go")
  assert.equal(calls[0].args.password, secret)
  assert.equal(ctx.view.getNode("go").action.state, "pending")
  assert.equal(ctx.view.act("go").code, "pending")
  const saved = ctx.session.checkpoint()
  assert.ok(!JSON.stringify([saved, ctx.traces, ctx.changes]).includes(secret))
  assert.deepEqual([saved.surfaces[0].inputs, saved.actions[0].args], [[], null])
  // The id must not help to guess the password: another session makes another one.
  const twin = open(start, {})
  twin.view.setInput("f", secret)
  assert.notEqual(twin.view.act("go").action.id, action.id)

  const again = open(undefined, { onAction: (request) => { calls.push(request) } })
  assert.equal(again.session.restore(saved).ok, true)
  assert.equal(again.view.getNode("go").action.state, "unknown")
  assert.equal(again.view.act("go").code, "outcome_unknown")
  assert.equal(again.session.retryAction(action.id).code, "invalid_input")
  again.view.setInput("f", secret)
  assert.equal(again.session.retryAction(action.id).ok, true)
  assert.deepEqual([calls.at(-1).id, calls.at(-1).attempt, calls.at(-1).args.password], [action.id, 2, secret])

  // The producer may show it as another kind later. It stays secret, and the request still counts as sent.
  ctx.send({ op: "set", nodeId: "f", props: { kind: "text" } })
  const changed = ctx.session.checkpoint(), third = open(undefined, {})
  assert.ok(!JSON.stringify([changed, ctx.traces, ctx.changes]).includes(secret))
  assert.equal(third.session.restore(changed).ok, true)
  third.view.setInput("f", secret)
  assert.deepEqual([third.view.act("go").code, third.calls.length], ["outcome_unknown", 0])
})

test("maxInputs, long values, and values that another component owns", () => {
  const { view } = open([...list(3, (i) => ({ id: `f${i}`, type: "field", label: "F" })), { id: "d", type: "disclosure", label: "More", children: [] }], { limits: { maxInputs: 2, maxTextLength: 10 } })
  assert.deepEqual([view.setInput("f0", "a"), view.setInput("d", true), view.setInput("f1", "b"), view.setInput("f0", "c"), view.setInput("f0", "x".repeat(11))], [true, true, false, true, false])
  assert.deepEqual(view.inputs().map(({ nodeId, value, source }) => [nodeId, value, source]), [["f0", "c", "user"], ["f1", null, "none"], ["f2", null, "none"], ["d", true, "user"]])
})

test("a stored request is not sent again with an empty password", () => {
  const start = [field({ value: "", kind: "password" }), { id: "go", type: "button", text: "Log in", liveAction: true, action: { name: "login", args: { password: { $input: "f" } } } }], first = open(start, {})
  first.view.setInput("f", "hunter2")
  const { id } = first.view.act("go").action, later = open(undefined, { resend: "same-id" })
  later.session.restore(first.session.checkpoint())
  assert.deepEqual([later.view.act("go").code, later.session.retryAction(id).code, later.calls.length], ["invalid_input", "invalid_input", 0])
  later.view.setInput("f", "hunter2")
  assert.deepEqual([later.view.act("go").ok, later.calls[0].id, later.calls[0].args], [true, id, { password: "hunter2" }])
})

test("a delivered value of a node that is gone makes room, any other one stays", () => {
  const { view, send } = open([field({ value: "" }), { id: "g", type: "field", label: "G" }, sendButton], { onAction: () => ({ status: "succeeded" }), limits: { maxInputs: 1 } })
  view.setInput("f", "sent")
  assert.equal(view.setInput("g", "x"), false)
  assert.equal(view.act("send").ok, true)
  assert.equal(view.setInput("g", "x"), false)
  send({ op: "remove", nodeId: "f" })
  assert.equal(view.setInput("g", "x"), true)
})

test("a component that owns the same property with another type does not see the value", () => {
  const catalog = { ...coreCatalog, components: { ...coreCatalog.components, toggle: { owns: "value", props: { value: { type: "boolean" } } } } }
  const { view, send } = open([field()], { catalog })
  view.setInput("f", "mine")
  send({ op: "replace", nodeId: "f", node: { id: "f", type: "toggle", value: true } })
  assert.deepEqual(view.getNode("f").input, { value: true, source: "server" })
  assert.deepEqual([view.clearInput("f"), view.setInput("f", "x")], [false, false])
  send({ op: "replace", nodeId: "f", node: field() })
  assert.equal(view.getNode("f").input.value, "mine")
})

test("a chosen row or point that is gone is a problem, and an action does not send it", () => {
  const row = (id) => ({ id, type: "row", cells: { n: id } }), columns = [{ key: "n", label: "No." }], chart = (points, values) => ({ points, series: [{ name: "x", values }] })
  const { view, send, calls, changes } = open([
    { id: "t", type: "table", label: "Invoices", selectable: true, columns, children: [row("r1"), row("r2"), row("r3")] }, { id: "other", type: "table", label: "Other", columns, selected: "x1", children: [row("x1")] },
    { id: "c", type: "chart", label: "Months", ...chart(["a", "b"], [1, 2, 3]) }, { id: "pay", type: "button", text: "Pay", liveAction: true, action: { name: "pay", args: { row: { $input: "t" }, point: { $input: "c" } }, repeat: true } },
  ], { onAction: () => ({ status: "succeeded" }) })
  const problems = () => ["t", "other", "c"].map((id) => view.getNode(id).input.problem)
  assert.deepEqual([problems(), view.setInput("t", "r2"), view.setInput("c", "2"), problems()], [[undefined, undefined, undefined], true, true, [undefined, undefined, undefined]])

  // Other rows come and go: the table stays the same object.
  const before = view.getNode("t")
  send({ op: "remove", nodeId: "r1" }, { op: "insert", parentId: "t", index: 0, node: row("r0") }, { op: "move", nodeId: "r3", parentId: "t", index: 0 })
  assert.equal(view.getNode("t"), before)

  // Removed, moved to another table, or away with a new list: each one shows, and it goes when the row is back.
  for (const [away, back] of [
    [{ op: "remove", nodeId: "r2" }, { op: "insert", parentId: "t", node: row("r2") }],
    [{ op: "move", nodeId: "r2", parentId: "other" }, { op: "move", nodeId: "r2", parentId: "t" }],
    [{ op: "replace", nodeId: "t", node: { id: "t", type: "table", label: "Invoices", selectable: true, columns, children: [row("r3")] } }, { op: "insert", parentId: "t", node: row("r2") }],
  ]) {
    send(away)
    assert.deepEqual([view.getNode("t").input, changes.at(-1).updated], [{ value: "r2", source: "user", problem: "not_an_option" }, ["t"]], away.op)
    const refused = view.act("pay")
    assert.deepEqual([refused.code, refused.problems, calls.length], ["invalid_input", [{ nodeId: "t", code: "not_an_option" }], 0], away.op)
    send(back)
    assert.deepEqual([problems()[0], changes.at(-1).updated], [undefined, ["t"]], away.op)
  }

  // The producer's own choice has the same check, and a chart counts its longest list.
  send({ op: "remove", nodeId: "x1" }, { op: "set", nodeId: "c", props: chart(["a", "b"], [1]) })
  assert.deepEqual([problems(), [...changes.at(-1).updated].sort()], [[undefined, "not_an_option", "not_an_option"], ["c", "other"]])
  for (const [value, problem] of [["1", undefined], ["", undefined], ["2", "not_an_option"], ["01", "not_an_option"], ["-1", "not_an_option"], ["1.0", "not_an_option"], ["a", "not_an_option"]]) {
    view.setInput("c", value)
    assert.equal(view.getNode("c").input.problem, problem, value)
  }
  view.setInput("c", "1")
  view.setInput("t", "nope")
  assert.equal(problems()[0], "not_an_option")
  view.setInput("t", "r3")
  assert.deepEqual([view.act("pay").ok, calls[0].args], [true, { row: "r3", point: "1" }])
})

test("only a child that is shown as a row can be chosen, and the table follows when that changes", () => {
  const row = (id, more = {}) => ({ id, type: "row", cells: { n: id }, ...more })
  const { view, send, calls, changes } = open([
    { id: "t", type: "table", label: "T", selectable: true, columns: [{ key: "n", label: "N" }], children: [row("r1"), row("bound", { cells: { $bind: "/cells" } }), text("note"), { id: "bad", type: "row" }, { id: "later", type: "row_v9", fallback: { type: "row", cells: { n: 1 } } }] },
    { id: "pay", type: "button", text: "Pay", liveAction: true, action: { name: "pay", args: { row: { $input: "t" } }, repeat: true } },
  ], { onAction: () => ({ status: "succeeded" }) }, { data: { cells: { n: 2 } } })
  const problem = () => view.getNode("t").input.problem
  for (const id of ["note", "bad", "later"]) {
    assert.equal(view.setInput("t", id), true)
    assert.deepEqual([problem(), view.act("pay").code, calls.length], ["not_an_option", "invalid_input", 0], id)
  }
  // The chosen row changes and not the list: the row stops to be a choice, and is one again.
  for (const [id, away, back] of [
    ["r1", { op: "set", nodeId: "r1", props: { requires: ["row@9"] } }, { op: "set", nodeId: "r1", unset: ["requires"] }],
    ["r1", { op: "replace", nodeId: "r1", node: { id: "r1", type: "text", text: "Gone" } }, { op: "replace", nodeId: "r1", node: row("r1") }],
    ["r1", { op: "replace", nodeId: "r1", node: { id: "r1", type: "row" } }, { op: "replace", nodeId: "r1", node: row("r1") }],
    ["bound", { op: "data", path: "/cells", value: "words" }, { op: "data", path: "/cells", value: { n: 3 } }],
  ]) {
    view.setInput("t", id)
    assert.equal(problem(), undefined)
    const sent = calls.length
    send(away)
    assert.deepEqual([problem(), [...changes.at(-1).updated].sort()], ["not_an_option", [id, "t"].sort()], JSON.stringify(away))
    assert.deepEqual([view.act("pay").code, calls.length], ["invalid_input", sent])
    send(back)
    assert.deepEqual([problem(), [...changes.at(-1).updated].sort()], [undefined, [id, "t"].sort()], JSON.stringify(back))
    assert.deepEqual([view.act("pay").ok, calls.at(-1).args], [true, { row: id }])
  }
  // A row that is not chosen leaves the table as it is.
  view.setInput("t", "r1")
  const before = view.getNode("t")
  send({ op: "data", path: "/cells", value: "words" })
  assert.equal(view.getNode("t"), before)
})

test("a snapshot and a restore check the chosen row too", () => {
  const row = (id) => ({ id, type: "row", cells: { n: id } }), table = (...ids) => ({ id: "t", type: "table", label: "T", selectable: true, columns: [{ key: "n", label: "N" }], children: ids.map(row) })
  const { session, view, changes } = open([table("a", "b")])
  view.setInput("t", "b")
  assert.equal(view.getNode("t").input.problem, undefined)
  session.receive(s.start([table("a")], {}, 1))
  assert.deepEqual([view.getNode("t").input.problem, changes.at(-1).updated], ["not_an_option", ["t"]])
  const later = createSurfaceSession()
  assert.equal(later.restore(session.checkpoint()).ok, true)
  assert.equal(later.surface("s").getNode("t").input.problem, "not_an_option")
})
