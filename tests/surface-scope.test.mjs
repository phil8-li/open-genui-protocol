import assert from "node:assert/strict"
import test from "node:test"
import { createSurfaceSession } from "../dist/surface.js"
import { group, open, stream } from "./surface-fixtures.mjs"

const field = { id: "color", type: "field", label: "Color" }
const button = { id: "ok", type: "button", text: "Preview", liveAction: true, action: { name: "preview", args: { color: { $input: "color" } } } }
const keyed = { ...button, action: { ...button.action, key: "palette-1" } }
const form = [field, keyed]
const a = stream("s", "a"), b = stream("s", "b"), c = stream("s", "c")
const applied = (session, event) => assert.equal(session.receive(event).outcome, "applied")
const type = (view, value = "red") => assert.equal(view.setInput("color", value), true)

for (const scope of ["one", "two"]) test(`step a: type red; b: preview without the field in task ${scope}; c: show it`, () => {
  const ctx = open(form, { scope: "one" }, {}, a)
  type(ctx.view)
  assert.equal(ctx.session.setScope("s", scope), scope !== "one")
  applied(ctx.session, b.start([keyed]))
  applied(ctx.session, b.complete(0))
  const result = ctx.view.act("ok"), same = scope === "one"
  assert.deepEqual(ctx.calls.map(({ args }) => args), same ? [{ color: "red" }] : [])
  assert.equal(result.ok ? "sent" : result.code, same ? "sent" : "invalid_input")
  applied(ctx.session, c.start(form))
  assert.equal(ctx.view.getNode("color").input.value, same ? "red" : null)
})

test("separate sessions isolate inputs but need scopes for distinct action ids with one key and no epoch", () => {
  const send = (scope) => {
    const { view } = open(form, { scope })
    assert.equal(view.getNode("color").input.source, "none")
    type(view)
    return view.act("ok").action.id
  }
  assert.equal(send(undefined), "a_c8439835157898a09627b9b2198f8d73")
  assert.equal(send("one"), send("one"))
  assert.notEqual(send("one"), send("two"))
})

test("a separate session refuses a checkpoint for another task", () => {
  const { session, view } = open(form, { scope: "one" })
  type(view)
  const saved = session.checkpoint()
  assert.equal(createSurfaceSession({ scope: "one" }).restore(saved).ok, true)
  const other = createSurfaceSession({ scope: "two" })
  assert.equal(other.restore(saved).code, "scope_mismatch")
  assert.deepEqual(other.surfaceIds(), [])
})

test("restoring a does not revive a closed run b", () => {
  const { session } = open(form, {}, {}, a)
  const saved = session.checkpoint()
  applied(session, b.start(form))
  session.close("s")
  assert.equal(session.restore(saved).ok, true)
  const late = session.receive(b.start(form))
  assert.deepEqual([late.outcome, late.code], ["stale", "retired_epoch"])
  applied(session, a.update(0, { op: "remove", nodeId: "ok" }))
})

test("without options there are no scope fields, closing and starting again needs no epoch", () => {
  const { session, view, calls } = open(form)
  type(view)
  applied(session, stream().start([keyed], {}, 1))
  assert.equal(view.act("ok").ok, true)
  assert.deepEqual(calls[0].args, { color: "red" })
  const saved = session.checkpoint()
  for (const item of [view.info(), calls[0], saved.actions[0], saved.surfaces[0]]) assert.equal(Object.hasOwn(item, "scope"), false)
  assert.equal(createSurfaceSession({ scope: "one" }).restore(saved).code, "scope_mismatch")
  assert.equal(session.close("s"), true)
  applied(session, stream().start(form))
})

test("only the host can bind a scope, before a start or after a close", () => {
  const options = { scope: "default", onAction: () => {} }
  const session = createSurfaceSession(options)
  options.scope = "mutated"
  assert.equal(session.setScope("s", "task/1"), true)
  const event = a.start(form, { scope: "X" })
  event.scope = event.data.scope = "X"
  event.meta = { scope: "X" }
  applied(session, event)
  const view = session.surface("s")
  type(view)
  assert.equal(view.info().scope, "task/1")
  assert.equal(view.act("ok").action.scope, "task/1")
  const saved = session.checkpoint()
  assert.deepEqual([saved.surfaces[0].scope, saved.actions[0].scope], ["task/1", "task/1"])
  assert.equal(createSurfaceSession().restore(saved).code, "scope_mismatch")
  assert.equal(session.close("s"), true)
  assert.equal(session.receive(stream().start(form)).code, "missing_epoch")
  assert.equal(session.restore(saved).ok, true)
  assert.equal(session.setScope("s"), true)
  applied(session, b.start(form))
  assert.equal(session.surface("s").info().scope, "default")
  assert.equal(session.restore(saved).code, "scope_mismatch")
  assert.equal(session.setScope("s", "default"), false)
  session.dispose()
  assert.equal(session.setScope("s", "different"), false)
})

test("invalid bindings throw without clearing the old task", () => {
  const { session, view } = open(form, { scope: "one" })
  for (const invalid of [null, 1, "", "not valid", "a".repeat(129)]) {
    assert.throws(() => createSurfaceSession({ scope: invalid }), RangeError)
    assert.throws(() => session.setScope("s", invalid), RangeError)
    assert.throws(() => session.setScope(invalid, "two"), RangeError)
  }
  assert.equal(session.surface("s"), view)
  assert.equal(view.info().scope, "one")
})

test("restore checks structure, then ownership of every surface and action, then open ids", () => {
  const { session, view } = open(form, { scope: "one" })
  type(view)
  view.act("ok")
  const saved = session.checkpoint()
  assert.equal(session.restore(saved).code, "surface_exists")
  const other = open(form, { scope: "two" }).session
  other.setScope("other", "one")
  const bad = (surface, action) => ({ ...saved, surfaces: [{ ...saved.surfaces[0], ...surface }], actions: [{ ...saved.actions[0], ...action }] })
  for (const file of [bad({ id: "" }), bad({ scope: 9 }), bad({}, { surfaceId: "" }), bad({}, { scope: " " }), bad({}, { attempt: 0 })]) {
    assert.equal(other.restore(file).code, "invalid_checkpoint")
  }
  for (const file of [saved, bad({ surfaceId: "other" }, { scope: "two" }), bad({ scope: "two" }), { ...saved, surfaces: [] }]) {
    assert.equal(other.restore(file).code, "scope_mismatch")
  }
  assert.deepEqual(other.actions(), [])
  assert.equal(other.surface("s").getNode("color").input.source, "none")
  const later = createSurfaceSession({ scope: "one" })
  assert.equal(later.restore({ ...saved, surfaces: [] }).ok, true)
  assert.equal(later.actions()[0].scope, "one")
  later.setScope("s", "two")
  assert.equal(later.retryAction(saved.actions[0].id).code, "no_action")
})

test("A → B → A: pending work, gaps, replies and held updates do not follow a switch", async () => {
  let finish, signal
  const ctx = open(form, { scope: "first", onAction(request, context) {
    if (request.scope === "first") { signal = context.signal; return new Promise((resolve) => { finish = resolve }) }
  } }, {}, a)
  const { session, view, clock, changes, traces, calls } = ctx
  applied(session, stream("other").start(form))
  type(session.surface("other"), "green")
  type(view, "crimson")
  const id = view.act("ok").action.id
  assert.equal(view.act("ok").code, "pending")
  assert.equal(session.receive(b.update(0, { op: "remove", nodeId: "ok" })).outcome, "held")
  const saved = session.checkpoint()
  assert.equal(session.setScope("s", "second"), true)
  assert.equal(signal.aborted, true)
  assert.equal(clock.pending(), 0)
  assert.equal(changes.at(-1).cause, "closed")
  assert.equal(ctx.view, undefined)
  assert.equal(view.act("ok").code, "disposed")
  assert.equal(view.setInput("color", "late"), false)
  assert.equal(session.receive(stream().start(form)).code, "missing_epoch")
  assert.equal(session.receive(a.start(form)).code, "retired_epoch")
  applied(session, b.start(form))
  assert.equal(ctx.view.info().revision, 0)
  type(ctx.view, "blue")
  const next = ctx.view.act("ok").action.id
  assert.notEqual(next, id)
  assert.deepEqual(calls.map(({ scope, args }) => [scope, args.color]), [["first", "crimson"], ["second", "blue"]])
  finish({ status: "succeeded", message: "late" })
  await Promise.resolve()
  assert.equal(session.settleAction(id, { status: "succeeded" }), false)
  assert.equal(session.retryAction(id).code, "no_action")
  assert.equal(session.receive(a.result(id, "succeeded")).code, "unknown_action")
  assert.equal(session.restore(saved).code, "scope_mismatch")
  assert.deepEqual(ctx.view.getNode("ok").action, { name: "preview", state: "pending" })
  assert.doesNotMatch(JSON.stringify([ctx.view.snapshot(), session.checkpoint()]), /crimson|late/)
  assert.doesNotMatch(JSON.stringify(traces), /crimson|blue|first|second/)
  assert.equal(session.surface("other").getNode("color").input.value, "green")
  session.setScope("s", "first")
  assert.equal(session.restore({ ...saved, surfaces: saved.surfaces.filter(({ id }) => id === "s") }).ok, true)
  assert.equal(ctx.view.getNode("color").input.value, "crimson")
  assert.equal(ctx.view.act("ok").code, "outcome_unknown")
  assert.equal(session.receive(b.start(form)).code, "retired_epoch")
  assert.equal(session.retryAction(next).code, "no_action")
  assert.equal(calls.length, 2)
})

test("an abort listener can open the next task only after the old records and run are gone", () => {
  const seen = []
  const { view, session, changes } = open(form, { scope: "one", onAction(request, { signal }) {
    signal.addEventListener("abort", () => {
      seen.push(session.actions().length, session.receive(a.start(form)).code, session.receive(b.start(form)).outcome)
    })
  } }, {}, a)
  type(view)
  view.act("ok")
  session.setScope("s", "two")
  assert.deepEqual(seen, [0, "retired_epoch", "applied"])
  assert.deepEqual(changes.slice(-2).map(({ cause }) => cause), ["closed", "opened"])
  assert.equal(session.surface("s").info().scope, "two")
})

const visible = { inputRetention: "visible" }
const grouped = [group("g", [field]), button]
const set = (nodeId, props) => ({ op: "set", nodeId, props })
const remove = { op: "remove", nodeId: "color" }
const insert = { op: "insert", parentId: "g", node: field }
const hide = set("g", { hidden: true })

for (const [label, patch] of Object.entries({
  removed: remove,
  hidden: set("color", { hidden: true }),
  "hidden parent": hide,
  degraded: set("color", { requires: ["field@9"] }),
  "replacement for the whole group": set("g", { requires: ["group@9"], fallback: "Unavailable" }),
})) test(`visible: a ${label} control loses its value and cannot supply an argument`, () => {
  const { session, send, view, calls } = open(grouped, visible, {}, a)
  type(view, "crimson")
  assert.equal(view.act("ok").ok, true)
  assert.deepEqual(calls[0].args, { color: "crimson" })
  assert.equal(send(patch).outcome, "applied")
  assert.equal(view.setInput("color", "late"), false)
  assert.deepEqual(session.checkpoint().surfaces[0].inputs, [])
  assert.equal(view.act("ok").code, "invalid_input")
  assert.equal(calls.length, 1)
  applied(session, b.start(grouped))
  assert.equal(view.getNode("color").input.source, "none")
  type(view, "blue")
  assert.equal(view.act("ok").ok, true)
  assert.deepEqual(calls[1].args, { color: "blue" })
})

test("visible: hiding a parent invalidates cached actions even with only a producer value", () => {
  const { view, calls, changes, send } = open([group("g", [{ ...field, value: "blue" }]), button], { ...visible, onAction: () => ({ status: "succeeded" }) })
  assert.equal(view.act("ok").ok, true)
  assert.equal(view.getNode("ok").action.state, "done")
  assert.equal(send(hide).outcome, "applied")
  assert.ok(changes.at(-1).updated.includes("ok"))
  assert.equal(view.getNode("ok").action.state, "ready")
  assert.equal(view.act("ok").code, "invalid_input")
  assert.equal(calls.length, 1)
  assert.equal(send(set("g", { hidden: false })).outcome, "applied")
  assert.equal(view.getNode("ok").action.state, "done")
})

test("visible: check the final tree, not a move, temporary removal, failed update or collapsed disclosure", () => {
  const children = [...grouped, { id: "more", type: "disclosure", label: "More", open: false, children: [] }]
  const { view, send, calls, session } = open(children, visible, {}, a)
  type(view)
  assert.equal(send(remove, { op: "remove", nodeId: "missing" }).code, "unknown_node")
  assert.equal(view.getNode("color").input.value, "red")
  assert.equal(send(remove, insert).outcome, "applied")
  assert.equal(view.getNode("color").input.value, "red")
  assert.equal(send({ op: "move", nodeId: "color", parentId: "more" }).outcome, "applied")
  assert.equal(view.getNode("color").input.value, "red")
  assert.equal(view.act("ok").ok, true)
  assert.deepEqual(calls[0].args, { color: "red" })
  applied(session, b.start(children))
  assert.equal(view.getNode("color").input.value, "red")
  applied(session, c.start(children, { requires: ["field@9"], fallback: "Unavailable" }))
  assert.deepEqual(session.checkpoint().surfaces[0].inputs, [])
  assert.equal(view.setInput("color", "late"), false)
})

test("visible: a restore discards off-screen inputs, while the default keeps them", () => {
  for (const patch of [remove, hide, set("color", { hidden: true }), set("color", { requires: ["field@9"] })]) {
    const { session, view, send } = open(grouped)
    type(view)
    assert.equal(send(patch).outcome, "applied")
    const saved = session.checkpoint()
    assert.equal(saved.surfaces[0].inputs.length, 1)
    for (const inputRetention of [undefined, "scope", "visible", "visble"]) {
      const later = open(undefined, { inputRetention })
      assert.equal(later.session.restore(saved).ok, true)
      const strict = inputRetention === "visible" || inputRetention === "visble"
      assert.equal(later.session.checkpoint().surfaces[0].inputs.length, strict ? 0 : 1)
      applied(later.session, a.start(grouped))
      assert.equal(later.view.getNode("color").input.value, strict ? null : "red")
    }
  }
})

test("visible: hiding an input does not let a keyed press override a receipt or send new arguments", () => {
  for (const [status, reason] of [["failed", "invalid_input"], ["rejected", "invalid_input"], ["pending", "pending"], ["succeeded", "already_done"]]) {
    const { session, view, calls, send } = open(form, { ...visible, onAction: () => status === "pending" ? undefined : { status } })
    type(view)
    const id = view.act("ok").action.id
    assert.equal(send(set("color", { hidden: true })).outcome, "applied")
    assert.equal(view.act("ok").code, reason)
    assert.equal(calls.length, 1)
    if (status === "failed") {
      assert.equal(session.retryAction(id).ok, true)
      assert.deepEqual(calls[1].args, { color: "red" })
    }
  }
})
