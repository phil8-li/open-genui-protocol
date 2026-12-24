import assert from "node:assert/strict"
import test from "node:test"
import { createSurfaceSession } from "../dist/surface.js"
import { fakeClock, list, open, random, stream, text } from "./surface-fixtures.mjs"

const s = stream()
const pay = (more = {}, action = {}) => ({ id: "pay", type: "button", text: "Pay", liveAction: true, action: { name: "pay", args: { total: { $bind: "/total" } }, ...action }, ...more })
const data = { data: { total: 20 } }
const code = (result) => result.ok ? "ok" : result.code
const state = (view, id = "pay") => view.getNode(id).action?.state

test("G9: a button is ready when the surface is completed, or at once with liveAction", () => {
  const { view, session, send, changes } = open([pay({ liveAction: false }), { ...pay(), id: "live" }, text("t")], {}, data)
  assert.deepEqual([state(view), state(view, "live"), code(view.act("pay"))], ["waiting", "ready", "waiting"])
  session.receive(s.complete(0))
  assert.deepEqual([changes.at(-1).cause, changes.at(-1).updated], ["status", ["pay"]])
  assert.equal(state(view), "ready")
  send({ op: "set", nodeId: "t", props: { text: "y" } })
  assert.deepEqual([state(view), [...changes.at(-1).updated].sort()], ["waiting", ["pay", "t"]])
  session.receive(s.fail(1))
  assert.deepEqual([state(view), state(view, "live"), code(view.act("live"))], ["off", "off", "disabled"])
})

test("G10: a double click, a reconnect and a restore send one action", () => {
  const { view, session, calls, changes } = open([pay()], { onAction: () => new Promise(() => {}) }, data)
  const first = view.act("pay")
  assert.deepEqual(calls, [{ id: first.action.id, surfaceId: "s", epoch: null, nodeId: "pay", name: "pay", args: { total: 20 }, revision: 0, attempt: 1 }])
  assert.match(first.action.id, /^a_[0-9a-f]{32}$/)
  assert.deepEqual([code(view.act("pay")), state(view)], ["pending", "pending"])
  session.receive(s.start([pay()], data, 1))
  assert.equal(code(view.act("pay")), "pending")
  const saved = JSON.parse(JSON.stringify(session.checkpoint()))
  session.receive(s.result(first.action.id, "succeeded", "Paid"))
  assert.deepEqual([state(view), view.getNode("pay").action.message, changes.at(-1).cause, changes.at(-1).updated], ["done", "Paid", "action", ["pay"]])
  assert.equal(code(view.act("pay")), "already_done")
  assert.equal(session.receive(s.result(first.action.id, "succeeded")).outcome, "stale")

  const later = open(undefined, {})
  later.session.restore(saved)
  assert.deepEqual([state(later.view), code(later.view.act("pay")), later.calls.length], ["unknown", "outcome_unknown", 0])
  assert.equal(later.session.receive(s.result(first.action.id, "succeeded")).outcome, "applied")
  assert.deepEqual([state(later.view), later.calls.length], ["done", 0])
})

test("two sessions, a lost ledger, and a new run: the same intent has the same id, another one has another", () => {
  const id = (children, extra, epoch, touch) => {
    const ctx = open(children, {}, extra, stream("s", epoch))
    touch?.(ctx)
    return ctx.view.act("pay").action.id
  }
  const one = id([pay()], data)
  assert.equal(id([text("above"), pay({ text: "Pay now" })], data), one)
  assert.equal(id([pay()], data, undefined, ({ send }) => send({ op: "data", path: "/other", value: 1 })), one)
  const others = [id([pay()], { data: { total: 21 } }), id([pay()], data, "run-2"), id([pay({}, { name: "refund" })], data), id([pay({}, { key: "k" })], data), id([pay({}, { args: {} })], data)]
  assert.equal(new Set([one, ...others]).size, 6)
  assert.equal(id([pay({}, { args: { a: 1, b: { d: 2, c: 3 } } })]), id([pay({}, { args: { b: { c: 3, d: 2 }, a: 1 } })]))
})

test("a new offer with the same node id can run, and the old one stays done", () => {
  const { view, send, calls } = open([pay()], { onAction: () => ({ status: "succeeded" }) }, data)
  assert.equal(code(view.act("pay")), "ok")
  send({ op: "data", path: "/total", value: 18 })
  assert.deepEqual([state(view), code(view.act("pay")), calls.map(({ args }) => args.total)], ["ready", "ok", [20, 18]])
  send({ op: "data", path: "/total", value: 20 })
  assert.deepEqual([state(view), code(view.act("pay"))], ["done", "already_done"])
})

test("failed and rejected actions run again with the same id and the next attempt", async () => {
  const answers = [() => { throw new Error("offline") }, () => Promise.reject(new Error("refused")), () => ({ status: "rejected", message: "No" }), () => Promise.resolve({ status: "succeeded" })]
  const { view, session, calls } = open([pay()], { onAction: () => answers.shift()() }, data)
  const { id } = view.act("pay").action
  assert.deepEqual([state(view), view.getNode("pay").action.message], ["failed", "offline"])
  view.act("pay")
  await null
  await null
  assert.equal(session.actions()[0].message, "refused")
  assert.equal(session.retryAction(id).action.status, "rejected")
  view.act("pay")
  await null
  await null
  assert.deepEqual([state(view), session.actions()[0].message], ["done", undefined])
  assert.deepEqual(calls.map((call) => [call.id, call.attempt]), list(4, (i) => [id, i + 1]))
  assert.equal(code(session.retryAction(id)), "already_done")
  assert.equal(code(session.retryAction("a_none")), "no_action")
})

test("an unknown outcome: timeout, late result, retry, and resend", () => {
  const { view, session, clock, calls } = open([pay()], { actionTimeoutMs: 5000 }, data)
  const { id } = view.act("pay").action
  clock.advance(5000)
  assert.deepEqual([state(view), code(view.act("pay"))], ["unknown", "outcome_unknown"])
  assert.equal(session.retryAction(id).action.attempt, 2)
  clock.advance(5000)
  assert.equal(session.settleAction(id, { status: "succeeded" }), true)
  // The first success wins over anything later.
  assert.deepEqual([session.settleAction(id, { status: "failed" }), state(view), clock.pending()], [false, "done", 0])
  assert.deepEqual([session.settleAction("a_none", { status: "failed" }), session.settleAction(id, { status: "odd" }), session.settleAction(id)], [false, false, false])
  assert.equal(calls.length, 2)

  const same = open([pay()], { actionTimeoutMs: 10, resend: "same-id" }, data)
  same.view.act("pay")
  same.clock.advance(10)
  assert.equal(code(same.view.act("pay")), "ok")
  assert.deepEqual(same.calls.map(({ attempt }) => attempt), [1, 2])
  assert.equal(same.calls[0].id, same.calls[1].id)
})

test("an answer of an earlier attempt cannot fail the running one, but its success counts", async () => {
  const answers = [], { view, session, clock } = open([pay()], { actionTimeoutMs: 10, onAction: () => new Promise((resolve, reject) => { answers.push({ resolve, reject }) }) }, data)
  const { id } = view.act("pay").action
  clock.advance(10)
  session.retryAction(id)
  answers[0].reject(new Error("connection lost"))
  await null
  await null
  assert.equal(session.actions()[0].status, "pending")
  answers[0].resolve({ status: "succeeded" })
  answers[1].resolve({ status: "succeeded" })
  await null
  await null
  assert.equal(session.actions()[0].status, "succeeded")
})

test("key, repeat and change", () => {
  const { view, send, calls, session } = open([pay({}, { key: "order-1" }), { id: "again", type: "button", text: "Refresh", liveAction: true, action: { name: "refresh", repeat: true } },
    { id: "pick", type: "field", label: "Plan", options: [{ value: "a", label: "A" }], action: { name: "pick", args: { plan: { $input: "pick" } } }, value: "a" }], { onAction: () => ({ status: "succeeded" }) }, data)
  view.act("pay")
  send({ op: "data", path: "/total", value: 25 })
  assert.equal(code(view.act("pay")), "key_conflict")
  session.receive(s.complete(1))
  for (const id of ["again", "again", "pick", "pick"]) assert.equal(code(view.act(id)), "ok")
  assert.equal(new Set(calls.map(({ id }) => id)).size, 5)
  assert.deepEqual(calls.at(-1).args, { plan: "a" })
  assert.equal(state(view, "again"), "ready")
})

test("a protocol 1 button sends its own id, and a malformed action is not a protocol 1 button", () => {
  const { view, session, calls, traces } = open([{ id: "confirm", type: "button", text: "Confirm" }, { id: "odd", type: "button", text: "Odd", action: { args: {} } }])
  session.receive(s.complete(0))
  view.act("confirm")
  assert.deepEqual([calls[0].name, calls[0].args], ["confirm", {}])
  assert.deepEqual([view.getNode("odd").action, code(view.act("odd"))], [undefined, "no_action"])
  assert.deepEqual(traces.find((entry) => entry.code === "invalid_property").ids, ["odd"])
})

test("what may not run, and why", () => {
  const field = { id: "f", type: "field", label: "Name", required: true }, optional = { id: "g", type: "field", label: "Note", kind: "number" }
  const { view, calls, send } = open([pay({ disabled: true }), pay({ id: "other" }, { name: "refund" }), { ...pay({}, { args: { name: { $input: "f" } } }), id: "form" }, { ...pay({}, { args: { note: { $input: "g" }, gone: { $input: "nowhere" } } }), id: "lost" },
    { ...pay({}, { args: { x: { $bind: "/later" } } }), id: "early" }, { ...pay(), id: "newer", requires: ["button@2"] }, field, optional, text("t")], { allowActions: ["pay"] }, data)
  assert.deepEqual(["pay", "other", "form", "lost", "early", "newer", "t", "none"].map((id) => code(view.act(id))), ["disabled", "not_allowed", "invalid_input", "invalid_input", "invalid_input", "no_action", "no_action", "unknown_node"])
  assert.deepEqual(view.act("form").problems, [{ nodeId: "f", code: "required" }])
  view.setInput("g", "x")
  assert.deepEqual(view.act("lost").problems, [{ nodeId: "g", code: "bad_number" }])
  assert.equal(calls.length, 0)
  view.setInput("f", "Ada")
  assert.equal(code(view.act("form")), "ok")
  send({ op: "data", path: "/later", value: 1 })
  assert.equal(code(view.act("early")), "ok")
  const { view: silent } = open([pay()], { onAction: null }, data)
  assert.deepEqual([state(silent), code(silent.act("pay"))], ["off", "not_allowed"])
})

test("the ledger is bounded: settled actions go first, open ones never", () => {
  const { view, session } = open(list(4, (i) => ({ ...pay(), id: `b${i}` })), { limits: { maxActions: 2 } }, data)
  const first = view.act("b0").action.id
  view.act("b1")
  assert.equal(code(view.act("b2")), "max_actions")
  session.settleAction(first, { status: "succeeded" })
  assert.deepEqual([code(view.act("b2")), session.actions().map(({ nodeId }) => nodeId), state(view, "b0")], ["ok", ["b1", "b2"], "ready"])
})

test("close and dispose stop the handler of that surface only", () => {
  const signals = [], { session, view, clock } = open([pay()], { onAction: (_, { signal }) => { signals.push(signal) } }, data)
  session.receive(stream("t").start([pay()], data))
  view.act("pay")
  session.surface("t").act("pay")
  session.close("s")
  assert.deepEqual([signals.map(({ aborted }) => aborted), session.actions().length, clock.pending()], [[true, false], 1, 1])
  session.dispose()
  assert.deepEqual([signals[1].aborted, clock.pending()], [true, 0])
})

test("a new attempt stops the earlier one, and a close stops them all", async () => {
  const signals = [], answers = [], { session, view, clock } = open([pay()], { actionTimeoutMs: 10, onAction: (_, { signal }) => { signals.push(signal); return new Promise((resolve) => answers.push(resolve)) } }, data)
  const { id } = view.act("pay").action
  clock.advance(10)
  assert.equal(signals[0].aborted, false)
  // Whoever hears of the stop cannot start a third request.
  signals[0].addEventListener("abort", () => assert.equal(code(session.retryAction(id)), "pending"))
  session.retryAction(id)
  assert.deepEqual([signals.map(({ aborted }) => aborted), session.actions()[0].attempt], [[true, false], 2])
  answers[0]({ status: "succeeded" })
  await null
  await null
  assert.equal(state(view), "done")
  session.close("s")
  assert.deepEqual([signals.map(({ aborted }) => aborted), clock.pending()], [[true, true], 0])
})

test("a listener that closes the surface while the ledger makes room leaves no timer", () => {
  const { session, view, calls, clock } = open(list(2, (i) => ({ ...pay(), id: `b${i}` })), { limits: { maxActions: 1 } }, data)
  session.settleAction(view.act("b0").action.id, { status: "succeeded" })
  session.subscribe(({ cause }) => { if (cause === "action") session.close("s") })
  view.act("b1")
  assert.deepEqual([calls.length, session.actions().length, clock.pending()], [1, 0, 0])
})

test("a key does not prove that the arguments are the same, so a request without its arguments is not sent again", () => {
  const button = (kind) => [{ id: "f", type: "field", label: "F", value: "", ...(kind ? { kind } : {}) }, pay({}, { key: "k1", args: { value: { $input: "f" } } })]
  for (const [kind, options] of [["password", undefined], [undefined, { inputs: false }]]) for (const outcome of ["unknown", "failed"]) {
    const first = open(button(kind), { onAction: () => outcome === "failed" ? { status: "failed" } : undefined })
    first.view.setInput("f", "one")
    const { id } = first.view.act("pay").action, later = open(undefined, { resend: "same-id" })
    later.session.restore(first.session.checkpoint(options))
    for (const value of [undefined, "one", "two"]) {
      if (value) later.view.setInput("f", value)
      assert.deepEqual([code(later.session.retryAction(id)), code(later.view.act("pay"))], ["invalid_input", "key_conflict"], `${kind} ${outcome} ${value}`)
    }
    assert.equal(later.calls.length, 0)
    // The service knows the result, or the producer sends a new key.
    later.send({ op: "set", nodeId: "pay", props: { action: { name: "pay", key: "k2", args: { value: { $input: "f" } } } } })
    assert.deepEqual([code(later.view.act("pay")), later.calls[0].args], ["ok", { value: "two" }])
  }
  // With its arguments in the checkpoint the same request goes out again.
  const first = open(button(), {}), later = open(undefined, {})
  first.view.setInput("f", "one")
  const { id } = first.view.act("pay").action
  later.session.restore(first.session.checkpoint())
  later.view.setInput("f", "two")
  assert.deepEqual([code(later.session.retryAction(id)), later.calls[0].args], ["ok", { value: "one" }])
})

test("a restore that pushes an old result out of the ledger reports the button", () => {
  const saved = open([pay()], { onAction: () => ({ status: "succeeded" }) }, data, stream("t"))
  saved.view.act("pay")
  const { session, view, changes } = open([pay()], { onAction: () => ({ status: "succeeded" }), limits: { maxActions: 1 } }, data)
  view.act("pay")
  assert.equal(state(view), "done")
  changes.length = 0
  session.restore(saved.session.checkpoint())
  assert.deepEqual([state(view), changes.map(({ surfaceId, cause, updated }) => [surfaceId, cause, [...updated]])], ["ready", [["t", "opened", []], ["s", "action", ["pay"]]]])
})

test("a number field sends zero for minus zero, because JSON has only one zero", () => {
  const { view, calls } = open([{ id: "n", type: "field", label: "N", kind: "number" }, pay({}, { args: { n: { $input: "n" } } })])
  view.setInput("n", "-0")
  view.act("pay")
  assert.ok(Object.is(calls[0].args.n, 0))
})

test("a listener that closes the surface or clicks again cannot make an action run twice", () => {
  const { session, view, calls } = open([pay()], {}, data)
  session.subscribe(({ cause }) => { if (cause === "action") view.act("pay") })
  assert.equal(code(view.act("pay")), "ok")
  assert.equal(calls.length, 1)
  const other = open([pay()], {}, data)
  other.session.subscribe(({ cause }) => { if (cause === "action") other.session.close("s") })
  other.view.act("pay")
  assert.equal(other.calls.length, 0)
})

test("receive, restore and every producer event never call onAction", () => {
  const { session, view, calls, send } = open([pay({}, { repeat: true })], {}, data)
  session.receive(s.complete(0))
  send({ op: "set", nodeId: "pay", props: { text: "Pay!" } })
  session.receive(s.result("a_x", "succeeded"))
  session.receive(s.start([pay()], data, 3))
  assert.equal(calls.length, 0)
  view.act("pay")
  const later = createSurfaceSession({ clock: fakeClock(), onAction: () => assert.fail("restore ran an action") })
  assert.equal(later.restore(session.checkpoint()).ok, true)
})

test("a button follows the fields that it sends, also when they come and go", () => {
  const plan = (value) => ({ id: "plan", type: "field", label: "Plan", value }), { view, send, changes } = open([plan("a"), pay({}, { args: { plan: { $input: "plan" } } })], { onAction: () => ({ status: "succeeded" }) })
  view.act("pay")
  assert.equal(state(view), "done")
  send({ op: "remove", nodeId: "plan" })
  assert.deepEqual([state(view), changes.at(-1).updated], ["ready", ["pay"]])
  send({ op: "insert", parentId: "s", node: plan("a") })
  assert.deepEqual([state(view), changes.at(-1).updated], ["done", ["pay"]])
  view.setInput("plan", "b")
  assert.deepEqual([state(view), changes.at(-1).updated], ["ready", ["plan", "pay"]])
})

test("a repeated action that failed goes out again under its id, any other press is a new request", async () => {
  const answers = [() => Promise.reject(new Error("timeout")), () => ({ status: "failed" }), () => ({ status: "succeeded" }), () => ({ status: "rejected" }), () => ({ status: "failed" }), () => ({ status: "succeeded" })]
  const { view, calls } = open([{ id: "add", type: "button", text: "Add", liveAction: true, action: { name: "add", args: { what: { $input: "f" } }, repeat: true } }, { id: "f", type: "field", label: "What", value: "a" }], { onAction: () => answers.shift()() })
  const click = async () => { assert.equal(code(view.act("add")), "ok"); await null; await null }
  await click()
  assert.equal(state(view, "add"), "failed")
  for (let i = 0; i < 4; i++) await click()
  const [first, , , second, third] = calls
  // The service answered `rejected`, so nothing was done, and the next press is a new request.
  assert.deepEqual(calls.map(({ id, attempt }) => [id, attempt]), [[first.id, 1], [first.id, 2], [first.id, 3], [second.id, 1], [third.id, 1]])
  assert.equal(new Set([first.id, second.id, third.id]).size, 3)
  // Another value is another intent, also after a failure.
  view.setInput("f", "b")
  await click()
  assert.deepEqual([calls[5].attempt, calls[5].args, new Set(calls.map(({ id }) => id)).size], [1, { what: "b" }, 4])
})

test("a field with an action sends the same value again under its id after a failure", () => {
  const answers = ["failed", "succeeded", "succeeded"]
  const { view, session, calls } = open([{ id: "plan", type: "field", label: "Plan", action: { name: "pick", args: { plan: { $input: "plan" } } } }], { onAction: () => ({ status: answers.shift() }) })
  session.receive(s.complete(0))
  view.setInput("plan", "a")
  for (let i = 0; i < 3; i++) assert.equal(code(view.act("plan")), "ok")
  assert.deepEqual([calls.map(({ attempt }) => attempt), calls[0].id === calls[1].id, calls[1].id === calls[2].id], [[1, 2, 1], true, false])
})

// ---------------------------------------------------------------- the answer stays with its button

const offer = (value) => ({ op: "data", path: "/total", value })
const last = (view, id = "pay") => view.getNode(id).action?.last

test("the reason of a refusal stays with its button when the offer changed, whichever comes first", () => {
  for (const answerFirst of [true, false]) {
    const { view, session, send, changes } = open([pay()], {}, data), { id } = view.act("pay").action
    const steps = [() => session.receive(s.result(id, "rejected", "The price changed.")), () => send(offer(21))]
    for (const step of answerFirst ? steps : steps.reverse()) step()
    assert.deepEqual(view.getNode("pay").action, { name: "pay", state: "ready", last: { id, status: "rejected", message: "The price changed." } })
    assert.deepEqual(changes.slice(-2).map(({ cause, updated }) => [cause, [...updated]]), answerFirst ? [["action", ["pay"]], ["event", ["pay"]]] : [["event", ["pay"]], ["action", ["pay"]]])
    // Any other change of the surface leaves it there, and the node stays the same object.
    const node = view.getNode("pay")
    session.receive(s.update(1, { op: "insert", parentId: "s", node: text("t") }))
    assert.equal(view.getNode("pay"), node)
  }
})

test("the last answer ends with a new press, a new epoch or the removal of the node", () => {
  const refused = () => {
    const ctx = open([pay()], {}, data, stream("s", "one")), first = ctx.view.act("pay").action
    const send = (revision, ...patch) => ctx.session.receive(stream("s", "one").update(revision, ...patch))
    send(0, offer(21))
    ctx.session.receive(s.result(first.id, "rejected", "Too late"))
    assert.equal(last(ctx.view).id, first.id)
    return { ...ctx, view: ctx.view, first, send }
  }
  const pressed = refused(), second = pressed.view.act("pay").action
  assert.deepEqual([state(pressed.view), last(pressed.view)], ["pending", undefined])
  // The answer to the new request. The old one does not come back when the new one has no result.
  pressed.clock.advance(60_000)
  assert.deepEqual([state(pressed.view), last(pressed.view)], ["unknown", undefined])
  pressed.session.settleAction(second.id, { status: "succeeded", message: "Paid" })
  assert.deepEqual(pressed.view.getNode("pay").action, { name: "pay", state: "done", message: "Paid", last: { id: second.id, status: "succeeded", message: "Paid" } })

  const run = refused()
  run.session.receive(stream("s", "two").start([pay()], { data: { total: 21 } }))
  assert.deepEqual([run.view.getNode("pay").action, run.changes.at(-1).updated], [{ name: "pay", state: "ready" }, ["pay"]])
  // A late word about the first run changes nothing in the second one.
  run.session.receive(s.result(run.first.id, "succeeded"))
  assert.equal(last(run.view), undefined)

  const gone = refused()
  gone.send(1, { op: "remove", nodeId: "pay" })
  gone.send(2, { op: "insert", parentId: "s", node: pay() })
  assert.deepEqual(gone.view.getNode("pay").action, { name: "pay", state: "ready" })
  // A replacement in one event, and a snapshot without a change, keep the node.
  const kept = refused(), before = last(kept.view)
  kept.send(1, { op: "remove", nodeId: "pay" }, { op: "insert", parentId: "s", node: pay({ text: "Approve" }) })
  kept.send(2, { op: "replace", nodeId: "pay", node: pay({ text: "Pay now" }, { name: "ask" }) })
  kept.session.receive(stream("s", "one").start([pay()], { data: { total: 30 } }, 9))
  assert.deepEqual(last(kept.view), before)
})

test("an answer that arrives while the button is away waits for it", () => {
  const { view, session, send, changes } = open([pay()], {}, data), { id } = view.act("pay").action
  send({ op: "remove", nodeId: "pay" })
  session.receive(s.result(id, "rejected", "Sold out"))
  assert.deepEqual(changes.at(-1).updated, [])
  send(offer(22), { op: "insert", parentId: "s", node: pay() })
  assert.deepEqual(last(view), { id, status: "rejected", message: "Sold out" })
})

test("of two requests of one button the one that ended last is shown, and a repeated action shows its answer too", () => {
  const { view, session, send } = open([pay()], {}, data), first = view.act("pay").action.id
  send(offer(21))
  const second = view.act("pay").action.id
  session.receive(s.result(first, "rejected", "The price changed."))
  assert.deepEqual([state(view), last(view)], ["pending", { id: first, status: "rejected", message: "The price changed." }])
  session.receive(s.result(second, "succeeded"))
  assert.deepEqual([state(view), last(view)], ["done", { id: second, status: "succeeded" }])
  const more = open([pay({}, { repeat: true })], { onAction: () => ({ status: "succeeded", message: "Added" }) }, data)
  more.view.act("pay")
  assert.deepEqual([state(more.view), last(more.view).message], ["ready", "Added"])
})

test("a button whose last answer leaves the full ledger shows none, and says so", () => {
  const { view, session, send, changes } = open([pay(), { ...pay(), id: "other" }], { limits: { maxActions: 1 } }, data)
  session.settleAction(view.act("pay").action.id, { status: "rejected" })
  send(offer(21))
  assert.equal(last(view).status, "rejected")
  changes.length = 0
  view.act("other")
  assert.deepEqual([last(view), changes[0].updated], [undefined, ["pay"]])
})

/** What a new result does to a known one. The message of an accepted result replaces the old one. */
const ACCEPTED = { pending: ["failed", "rejected", "succeeded"], unknown: ["failed", "rejected", "succeeded"], failed: ["rejected", "succeeded"], rejected: ["succeeded"], succeeded: [] }

test("a late refusal counts like a late success, in every order, by event and by settleAction", () => {
  const results = ["failed", "rejected", "succeeded"]
  for (const from of ["pending", "unknown"]) for (const a of results) for (const b of results) for (const c of results) for (const byEvent of [true, false]) {
    const { view, session, clock } = open([pay()], { actionTimeoutMs: 10 }, data), { id } = view.act("pay").action
    if (from === "unknown") clock.advance(10)
    let now = from
    for (const [i, next] of [a, b, c].entries()) {
      const applied = ACCEPTED[now].includes(next), message = `${next} ${i}`, before = session.actions()[0]
      if (byEvent) assert.equal(session.receive(s.result(id, next, message)).outcome, applied ? "applied" : "stale", `${from} ${a} ${b} ${c}`)
      else assert.equal(session.settleAction(id, { status: next, message }), applied, `${from} ${a} ${b} ${c}`)
      if (applied) now = next
      else assert.equal(session.actions()[0], before)
      assert.deepEqual([session.actions()[0].status, last(view).status], [now, now])
    }
  }
})

test("two pages and one id: both end with the answer of the service", () => {
  const pages = list(2, () => open([pay()], {}, data)), [one, two] = pages, { id } = one.view.act("pay").action
  assert.equal(two.view.act("pay").action.id, id)
  const service = (status, message) => pages.map(({ session }) => session.receive(s.result(id, status, message)).outcome), states = () => pages.map(({ view }) => state(view))
  // The connection of the first page broke. The service refused.
  one.session.settleAction(id, { status: "failed", message: "The request did not arrive." })
  assert.deepEqual(service("rejected", "The price changed."), ["applied", "applied"])
  assert.deepEqual(pages.map(({ view }) => view.getNode("pay").action.message), ["The price changed.", "The price changed."])
  // The second page asks again under the same id, and now the service does it. That is news for the first page too.
  assert.equal(two.view.act("pay").action.attempt, 2)
  assert.deepEqual([service("succeeded", "Paid"), states()], [["applied", "applied"], ["done", "done"]])
  assert.deepEqual([service("rejected"), service("failed"), states()], [["stale", "stale"], ["stale", "stale"], ["done", "done"]])
})

/** One request that went out twice. The first attempt has no answer yet, and each attempt can still get its own. */
function twice(end, options = {}, action = {}) {
  const answers = [], ctx = open([pay({}, action)], { actionTimeoutMs: 10, onAction: () => new Promise((resolve) => { answers.push(resolve) }), ...options }, data)
  const { id } = ctx.view.act("pay").action
  end(ctx, id)
  assert.equal(ctx.session.retryAction(id).action.attempt, 2)
  return { ...ctx, view: ctx.view, id, async answer(attempt, status, message) { answers[attempt - 1]({ status, message }); await null; await null } }
}
const known = ({ view, session, clock }) => [state(view), session.actions()[0].message, last(view)?.message, clock.pending()]

test("a late refusal of an earlier attempt does not end the running one, and the real refusal is shown", async () => {
  // The service refused by event, or nobody knew the result, and the person pressed again.
  for (const end of [({ session }, id) => session.receive(s.result(id, "rejected", "Locked")), ({ clock }) => clock.advance(10)]) {
    const run = twice(end)
    await run.answer(1, "rejected", "Locked")
    assert.deepEqual([known(run), code(run.view.act("pay"))], [["pending", undefined, undefined, 1], "pending"])
    await run.answer(2, "rejected", "Card expired")
    assert.deepEqual(known(run), ["failed", "Card expired", "Card expired", 0])
  }
  // The running attempt keeps its time limit. What it did stays unknown, because the refusal was about another one.
  const slow = twice(({ clock }) => clock.advance(10))
  await slow.answer(1, "rejected", "Locked")
  slow.clock.advance(10)
  assert.deepEqual(known(slow), ["unknown", undefined, undefined, 0])
  const broken = twice(({ clock }) => clock.advance(10))
  await broken.answer(2, "failed", "Offline")
  await broken.answer(1, "rejected", "Locked")
  assert.deepEqual(known(broken), ["failed", "Offline", "Offline", 0])
  // What an earlier attempt did is done.
  const done = twice(({ clock }) => clock.advance(10))
  await done.answer(1, "succeeded", "Paid")
  await done.answer(2, "rejected", "Paid already")
  assert.deepEqual(known(done), ["done", "Paid", "Paid", 0])
})

test("a repeated action does not get a new id because an earlier attempt was refused", async () => {
  const run = twice(({ clock }) => clock.advance(10), {}, { repeat: true })
  await run.answer(1, "rejected", "Locked")
  await run.answer(2, "failed", "Offline")
  // The service may have done the second attempt. A new id would do it again.
  assert.deepEqual([run.view.act("pay").action.id, run.calls.map(({ id, attempt }) => [id, attempt])], [run.id, [[run.id, 1], [run.id, 2], [run.id, 3]]])
})

test("a restore tells an open surface about its actions, and does not replace what the surface knows", () => {
  const stored = (id, more = {}) => ({ id, surfaceId: "s", epoch: null, nodeId: "pay", name: "pay", args: { total: 10 }, revision: 0, attempt: 1, status: "rejected", message: "Too late", createdAt: 1, last: true, ...more })
  const other = open([text("t")], {}, {}, stream("other")).session, restored = (session, ...actions) => assert.equal(session.restore({ ...JSON.parse(JSON.stringify(other.checkpoint())), actions }).ok, true)
  const fresh = open([pay()], {}, data), before = fresh.view.getNode("pay")
  fresh.changes.length = 0
  restored(fresh.session, stored("a_1"), stored("a_2", { nodeId: "gone" }), stored("a_3", { epoch: "old" }))
  assert.deepEqual([before.action.last, last(fresh.view), fresh.changes.find(({ surfaceId }) => surfaceId === "s").updated], [undefined, { id: "a_1", status: "rejected", message: "Too late" }, ["pay"]])
  // The same request as the button offers now: its state is news too.
  const same = open([pay()], {}, data), { id } = open([pay()], {}, data).view.act("pay").action
  assert.equal(state(same.view), "ready")
  restored(same.session, stored(id, { args: { total: 20 }, status: "succeeded", message: "Paid" }))
  assert.deepEqual([state(same.view), last(same.view).message], ["done", "Paid"])
  // This session has a newer request of the button, with an answer or without one.
  for (const answer of [undefined, { status: "rejected", message: "The price changed." }]) for (const from020 of [false, true]) {
    const { view, session } = open([pay()], {}, data), { id: mine } = view.act("pay").action, { last: _last, ...plain } = stored("a_1")
    if (answer) session.settleAction(mine, answer)
    const now = view.getNode("pay")
    restored(session, from020 ? plain : stored("a_1"))
    assert.deepEqual([view.getNode("pay"), session.actions().length], [now, 2])
  }
})

test("a long message is cut between characters, whichever way the answer comes", async () => {
  const whole = "a".repeat(4095), long = `${whole}\u{1f680}`, cases = [(session, id) => session.settleAction(id, { status: "rejected", message: long }), (session, id) => session.receive(s.result(id, "rejected", long))]
  const messages = cases.map((answer) => { const { view, session } = open([pay()], {}, data); answer(session, view.act("pay").action.id); return last(view).message })
  for (const onAction of [() => ({ status: "failed", message: long }), () => { throw new Error(long) }, () => Promise.reject(new Error(long))]) {
    const { view } = open([pay()], { onAction }, data)
    view.act("pay")
    await null
    await null
    messages.push(last(view).message)
  }
  assert.deepEqual(messages.map((message) => message === whole), [true, true, true, true, true])
  // A character that fits stays.
  const { view, session } = open([pay()], {}, data)
  session.settleAction(view.act("pay").action.id, { status: "rejected", message: `${"a".repeat(4094)}\u{1f680}b` })
  assert.equal(last(view).message, `${"a".repeat(4094)}\u{1f680}`)
})

test("random answers, offers, runs, removals and reloads on two pages: every button shows what a simple list says", async () => {
  const next = random(20261224), pick = (n) => Math.floor(next() * n), buttons = ["a", "b", "c"], node = (id) => ({ ...pay(), id })
  const seen = { applied: 0, stale: 0, older: 0, ready: 0, reloads: 0, attempts: 0 }
  let run = 0, revision = 0, total = 0, present = new Set(buttons)
  const events = () => stream("s", `run-${run}`)
  // The simple list: one line for each request, in no special place, and a counter instead of a mark.
  // Every attempt has its own answer, which can come after the next attempt started.
  const openPage = (children) => {
    const attempts = [], onAction = ({ id, attempt }) => new Promise((resolve) => { attempts.push({ id, attempt, resolve }) })
    return { ...open(children, { onAction, actionTimeoutMs: 50, limits: { maxActions: 10_000 } }, { data: { total } }, stream("s", "run-0")), attempts }
  }
  const pages = list(2, () => ({ ...openPage(buttons.map(node)), lines: [] }))
  let order = 0
  const both = (event) => { for (const { session } of pages) assert.equal(session.receive(event).outcome, "applied") }
  const update = (...patch) => both(events().update(revision++, ...patch))
  const line = (page, id) => page.lines.find((item) => item.id === id)
  const clear = (page, id) => { for (const item of page.lines) if (item.node === id && item.run === run) item.ended = 0 }
  const timeout = (page) => { for (const item of page.lines) if (item.status === "pending") Object.assign(item, { status: "unknown", message: undefined }) }
  for (let step = 0; step < 10_000; step++) {
    const page = pages[pick(2)], id = buttons[pick(3)], r = next()
    for (const one of pages) one.before = new Map(buttons.map((key) => [key, one.session.surface("s").getNode(key)]))
    if (r < 0.1) {
      // Another attempt of any request without a success, also of an earlier offer or run.
      const open = page.lines.filter(({ status }) => status !== "pending" && status !== "succeeded").slice(-6), again = open[pick(open.length)]
      if (!again) continue
      assert.equal(page.session.retryAction(again.id).action.attempt, ++again.attempt)
      for (const item of page.lines) if (item.node === again.node && item.run === again.run) item.ended = 0
      Object.assign(again, { status: "pending", message: undefined })
    } else if (r < 0.35) {
      const result = page.session.surface("s").act(id)
      if (result.ok) {
        clear(page, id)
        const old = line(page, result.action.id)
        if (old) Object.assign(old, { status: "pending", message: undefined, attempt: old.attempt + 1 })
        else page.lines.push({ id: result.action.id, node: id, run, total, status: "pending", ended: 0, attempt: 1 })
      }
    } else if (r < 0.45) {
      // The handler of one attempt answers. A later attempt of the same request listens only to a success.
      const early = page.attempts.filter(({ id, attempt }) => attempt < line(page, id).attempt), from = early.length && next() < 0.7 ? early : page.attempts.slice(-6), one = from[pick(from.length)]
      if (!one) continue
      const mine = line(page, one.id)
      page.attempts.splice(page.attempts.indexOf(one), 1)
      const status = ["failed", "rejected", "succeeded"][pick(3)], message = `attempt ${step}`
      one.resolve({ status, message })
      await null
      await null
      if (one.attempt < mine.attempt) seen.attempts++
      if ((one.attempt === mine.attempt || status === "succeeded") && ACCEPTED[mine.status].includes(status)) {
        for (const other of page.lines) if (other.node === mine.node && other.run === mine.run) other.ended = 0
        Object.assign(mine, { status, message, ended: ++order })
      }
    } else if (r < 0.7) {
      // An answer to any request, new or old, to one page or to both.
      const known = pages.flatMap(({ lines }) => lines).slice(-12), item = known[pick(known.length)]
      if (!item) continue
      const status = ["failed", "rejected", "succeeded"][pick(3)], message = next() < 0.7 ? `answer ${step}` : undefined, everyone = next() < 0.5
      for (const one of everyone ? pages : [page]) {
        const mine = line(one, item.id), applied = !!mine && ACCEPTED[mine.status].includes(status)
        if (everyone) assert.equal(one.session.receive(s.result(item.id, status, message)).outcome, applied ? "applied" : mine ? "stale" : "ignored")
        else assert.equal(one.session.settleAction(item.id, { status, message }), applied)
        if (mine) seen[applied ? "applied" : "stale"]++
        if (!applied) continue
        // Only one answer of a button is the last one.
        for (const other of one.lines) if (other.node === mine.node && other.run === mine.run) other.ended = 0
        Object.assign(mine, { status, message, ended: ++order })
      }
    } else if (r < 0.85) update(offer(total = pick(4)))
    else if (r < 0.9) {
      if (present.delete(id)) {
        update({ op: "remove", nodeId: id })
        for (const one of pages) clear(one, id)
      } else { present.add(id); update({ op: "insert", parentId: "s", node: node(id) }) }
    } else if (r < 0.92) { page.clock.advance(50); timeout(page) }
    else if (r < 0.93) { run++; revision = 0; both(events().start([...present].map(node), { data: { total } })) }
    else if (r < 0.96) {
      const saved = JSON.stringify(page.session.checkpoint()), other = openPage(undefined)
      assert.equal(other.session.restore(JSON.parse(saved)).ok, true)
      Object.assign(page, { session: other.session, clock: other.clock, changes: other.changes, attempts: other.attempts, before: undefined })
      timeout(page)
      seen.reloads++
    }
    for (const one of pages) {
      const told = new Set(one.changes.splice(0).flatMap(({ placed, removed, updated }) => [...placed, ...removed, ...updated])), view = one.session.surface("s")
      for (const key of buttons) {
        const shown = view.getNode(key), at = `step ${step}, "${key}"`
        assert.equal(!!shown, present.has(key), at)
        if (one.before && one.before.get(key) !== shown) assert.ok(told.has(key), `${at} changed without a report`)
        if (!shown) continue
        const mine = one.lines.filter((item) => item.node === key && item.run === run), now = mine.find((item) => item.total === total), answer = mine.find((item) => item.ended)
        const words = (item) => item?.message ? { message: item.message } : {}
        assert.deepEqual(shown.action, { name: "pay", state: { succeeded: "done", rejected: "failed" }[now?.status] ?? now?.status ?? "ready", ...words(now),
          ...(answer ? { last: { id: answer.id, status: answer.status, ...words(answer) } } : {}) }, at)
        if (answer && answer !== now) seen[now ? "older" : "ready"]++
      }
    }
  }
  assert.ok(Object.entries(seen).every(([name, count]) => count > (name === "attempts" ? 50 : 100)), JSON.stringify(seen))
})
