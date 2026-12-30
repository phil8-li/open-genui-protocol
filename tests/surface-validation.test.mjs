// `validateSurface`, and the rollback of a whole event: tree, order, user values, local values, answers and cached views. (Invariants 1, 4, 5, 10, 11)
import assert from "node:assert/strict"
import test from "node:test"
import { coreCatalog, createSurfaceSession } from "../dist/surface.js"
import { fakeClock, group, open, random, stream, text } from "./surface-fixtures.mjs"

const { start, update, complete, fail } = stream()
const field = (id, more = {}) => ({ id, type: "field", label: id, value: "server", ...more })
const go = (args = {}, more = {}) => ({ id: "go", type: "button", text: "Go", liveAction: true, action: { name: "go", args }, ...more })
const walk = (view) => {
  const ids = [], visit = (id) => { for (const kid of view.getChildIds(id)) { ids.push(kid); visit(kid) } }
  visit(view.id)
  return ids
}
/** Everything that a reader can get. The lists `same` have to hold the same objects again, not only equal ones. */
function capture(session, id = "s") {
  const view = session.surface(id), ids = walk(view), nodes = ids.map((node) => view.getNode(node)), info = view.info()
  return { ids, info, inputs: view.inputs(), size: view.size, actions: session.actions(), parents: ids.map((node) => [view.getParentId(node), view.getNextId(node)]), surfaces: session.surfaceIds(),
    same: [...nodes, ...ids.map((node) => view.getChildIds(node)), view.getChildIds(id), view.snapshot(), view.getData(), session.getState(id)] }
}
/** What differs between two captures, or undefined. `quiet`: `info()` has to be the same object too, because the session asked for a snapshot before. */
function difference(before, after, quiet) {
  if (before.same.length !== after.same.length) return "the number of nodes"
  for (let i = 0; i < before.same.length; i++) if (before.same[i] !== after.same[i]) return `an object that was read before: ${JSON.stringify([before.same[i], after.same[i]])}`
  for (const key of ["ids", "inputs", "size", "actions", "parents", "surfaces"]) if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) return `${key}: ${JSON.stringify([before[key], after[key]])}`
  if (quiet) return before.info === after.info ? undefined : "info() without a new request"
  return JSON.stringify({ ...before.info, waiting: "snapshot" }) === JSON.stringify(after.info) ? undefined : `info(): ${JSON.stringify([before.info, after.info])}`
}

// ---------------------------------------------------------------- the candidate

test("the check sees the whole surface as it would be, for every cause", () => {
  const seen = []
  let session
  const { view, send, ...rest } = open([group("g", [text("a", "one"), field("f")]), text("b", { $bind: "/n" })], { scope: "trip-7", validateSurface(candidate) {
    const { cause, id, scope, epoch, revision, status, error, missing, size } = candidate
    seen.push({ cause, id, scope, epoch, revision, status, error, missing, size, a: candidate.getNode("a")?.props.text, b: candidate.getNode("b").props.text, state: candidate.getState(), data: candidate.getData("/n"),
      kids: candidate.getChildIds("s"), parent: candidate.getParentId("f"), next: candidate.getNextId("g"), root: candidate.snapshot().children.length, inputs: candidate.inputs().map(({ nodeId, value }) => [nodeId, value]) })
    assert.ok(Object.isFrozen(candidate))
    // The session shows the candidate too while the check runs.
    if (session?.surface("s")) assert.deepEqual([session.surface("s").info().revision, session.surface("s").info().status], [revision, status])
    for (const name of ["setInput", "clearInput", "resolveConflict", "act", "info"]) assert.equal(candidate[name], undefined, name)
    return true
  } }, { data: { n: "1" }, state: { tab: "x" } })
  session = rest.session
  view.info()
  view.setInput("f", "mine")
  assert.equal(send({ op: "set", nodeId: "a", props: { text: "two" } }, { op: "data", path: "/n", value: "2" }, { op: "state", name: "tab", value: "y" }).outcome, "applied")
  assert.equal(session.receive(complete(1)).outcome, "applied")
  assert.equal(session.receive(start([text("b", "new")], {}, 2)).outcome, "applied")
  assert.equal(session.receive(fail(2)).outcome, "applied")
  const same = { id: "s", scope: "trip-7", epoch: null, error: undefined, missing: [] }
  const both = { ...same, size: 4, kids: ["g", "b"], parent: "g", next: "b", root: 2 }, alone = { ...same, size: 1, a: undefined, b: "new", state: {}, data: undefined, kids: ["b"], parent: undefined, next: undefined, root: 1, inputs: [], revision: 2 }
  assert.deepEqual(seen, [
    { ...both, cause: "surface.started", revision: 0, status: "streaming", a: "one", b: "1", state: { tab: "x" }, data: "1", inputs: [["f", "server"]] },
    { ...both, cause: "surface.updated", revision: 1, status: "streaming", a: "two", b: "2", state: { tab: "y" }, data: "2", inputs: [["f", "mine"]] },
    { ...both, cause: "surface.completed", revision: 1, status: "completed", a: "two", b: "2", state: { tab: "y" }, data: "2", inputs: [["f", "mine"]] },
    { ...alone, cause: "surface.started", status: "streaming" },
    { ...alone, cause: "surface.failed", status: "failed", error: { code: "timeout", message: "It took too long" } },
  ])
})

test("the check runs after the cleanup: a hidden control has no value in the candidate", () => {
  let last
  const { view, send, session } = open([group("g", [field("f"), field("k", { stateKey: "key" })])], { inputRetention: "visible", validateSurface: (candidate) => { last = [candidate.inputs().map(({ value }) => value), candidate.getState()]; return true } }, { state: { key: "default" } })
  view.setInput("f", "mine")
  view.setInput("k", "chosen")
  send({ op: "set", nodeId: "g", props: { title: "T" } })
  assert.deepEqual(last, [["mine", "chosen"], { key: "chosen" }])
  send({ op: "set", nodeId: "g", props: { hidden: true } })
  assert.deepEqual(last, [["server", "default"], { key: "default" }])
  assert.deepEqual(session.getState("s"), { key: "default" })
})

test("the check does not run for writes of the user or the host, and not for events that change nothing", () => {
  let calls = 0
  const { session, view, send, calls: requests } = open([field("f"), go(), field("k", { stateKey: "key" })], { validateSurface: () => { calls++; return calls === 1 } }, { state: { key: "x" } })
  assert.equal(calls, 1)
  assert.ok(view.setInput("f", "mine") && view.setInput("k", "y") && view.clearInput("f") && session.setState("s", { key: "z" }))
  assert.ok(view.act("go").ok)
  assert.equal(session.receive(stream().result(requests[0].id, "succeeded")).outcome, "applied")
  assert.equal(session.receive(start([], {}, 0)).outcome, "stale")
  assert.equal(session.receive(update(4, { op: "remove", nodeId: "f" })).outcome, "held")
  assert.equal(session.receive("{").code, "invalid_json")
  assert.equal(send({ op: "remove", nodeId: "nobody" }).code, "unknown_node")
  assert.equal(calls, 1)
})

// ---------------------------------------------------------------- the answer

const promise = Promise.resolve(true)
const REFUSALS = [() => false, () => undefined, () => null, () => 0, () => 1, () => "true", () => promise, () => ({}), () => ({ ok: false }), () => ({ ok: "yes" }), () => ({ ok: 1 }), () => [true],
  () => { throw new Error("private words") }, () => { throw undefined }, () => ({ get ok() { throw new Error("private words") } }), () => ({ ok: false, get code() { throw new Error("private words") } })]

test("only true and ok: true accept", () => {
  for (const verdict of [true, { ok: true }, { ok: true, code: "fine", message: "Fine" }]) {
    assert.equal(createSurfaceSession({ validateSurface: () => verdict }).receive(start([text("a")])).outcome, "applied")
  }
  for (const refuse of REFUSALS) {
    let deny = false
    const { view, send } = open([text("a", "old")], { validateSurface: () => !deny || refuse() }), result = (deny = true, send({ op: "set", nodeId: "a", props: { text: "new" } }))
    assert.deepEqual([result.outcome, result.code, result.revision, view.getNode("a").props.text], ["rejected", "validation_failed", 0, "old"], String(refuse))
    assert.ok(!result.message.includes("private words"))
  }
})

test("a refusal names the revision, the code and the message of the host, and the trace has the code only", () => {
  let verdict = true
  const { send, traces } = open([text("a")], { validateSurface: () => verdict }), change = { op: "set", nodeId: "a", props: { text: "new" } }
  verdict = { ok: false, code: "no_total", message: "The order has no total" }
  const { message } = send(change)
  for (const part of ["revision 1", "no_total", "The order has no total", 'surface.started for "s" at revision 0']) assert.ok(message.includes(part), `${part} in ${message}`)
  const entries = traces.filter(({ kind, outcome }) => kind === "event" && outcome === "rejected")
  assert.deepEqual(entries.map(({ code }) => code), ["validation_failed"])
  assert.ok(!JSON.stringify(traces).includes("total"))
  verdict = { ok: false, code: "not a tag!", message: "x".repeat(10_000) }
  const long = send(change).message
  assert.ok(!long.includes("not a tag") && long.length < 4400)
  verdict = { ok: false, code: 7, message: { a: 1 } }
  assert.equal(send(change).code, "validation_failed")
})

// ---------------------------------------------------------------- rollback

test("a refused event of each kind leaves every object as it was, and one request for a snapshot follows", () => {
  const events = { "surface.updated": (rev) => update(rev, { op: "remove", nodeId: "f" }, { op: "insert", parentId: "s", index: 0, node: text("new") }, { op: "data", path: "/n", value: 2 }, { op: "state", name: "key", value: "other" }),
    "surface.completed": complete, "surface.failed": fail, "surface.started": (rev) => start([text("only")], { requires: ["hologram@4"], fallback: "Update the app" }, rev + 1) }
  for (const inputRetention of ["scope", "visible"]) for (const [cause, event] of Object.entries(events)) for (const refuse of REFUSALS) {
    let deny = false, asked = 0
    const { session, view, changes, requests } = open([group("g", [field("f"), text("n", { $bind: "/n" })]), field("k", { stateKey: "key" }), go({ f: { $input: "f" } })],
      { inputRetention, onAction: () => ({ status: "succeeded" }), validateSurface: (candidate) => { asked++; if (deny) { capture(session); walk(candidate).forEach(candidate.getNode); candidate.snapshot(); candidate.getState() } return !deny || refuse() } }, { data: { n: 1 }, state: { key: "x" } })
    view.setInput("f", "mine")
    view.setInput("k", "chosen")
    assert.ok(view.act("go").ok)
    const before = capture(session), told = changes.length
    deny = true
    assert.equal(session.receive(event(0)).code, "validation_failed")
    assert.equal(difference(before, capture(session), false), undefined, `${cause} ${refuse}`)
    // The only news is that the session waits: no node, no revision, no content.
    assert.deepEqual(changes.slice(told), [{ surfaceId: "s", revision: 0, cause: "status", placed: [], removed: [], updated: [], info: true }])
    assert.deepEqual(requests, [{ surfaceId: "s", epoch: null, revision: 0, reason: "validation_failed" }])
    const waiting = capture(session)
    assert.equal(session.receive(event(0)).code, "validation_failed")
    assert.equal(difference(waiting, capture(session), true), undefined)
    assert.deepEqual([changes.length, requests.length, asked], [told + 1, 1, 3], "the second refusal is silent")
    deny = false
    assert.equal(session.receive(start([text("fixed")], {}, 0)).outcome, "applied")
    assert.deepEqual([view.info().waiting, view.getChildIds("s")], ["no", ["fixed"]])
  }
})

test("a refused cleanup gives back values, their order, conflicts, local values, answers, passwords and choices", () => {
  let deny = false
  const rows = [{ id: "r1", type: "row", cells: { a: "1" } }, { id: "r2", type: "row", cells: { a: "2" } }]
  const { session, view, send, changes } = open([
    group("g", [field("f"), field("early", { stateKey: "later" }), field("k", { stateKey: "key" }), { id: "t", type: "table", label: "T", selectable: true, columns: [{ key: "a", label: "A" }], children: rows }]),
    { id: "tabs", type: "tabs", label: "V", children: [{ id: "t1", type: "tab", label: "1" }, { id: "t2", type: "tab", label: "2" }] }, field("last"), go({ f: { $input: "f" } })],
    { inputRetention: "visible", onAction: () => ({ status: "succeeded", message: "Saved" }), validateSurface: () => !deny }, { state: { key: "x" } })
  for (const [id, value] of [["f", "mine"], ["early", "waits"], ["k", "chosen"], ["t", "r2"], ["tabs", "t2"], ["last", "end"]]) assert.ok(view.setInput(id, value), id)
  assert.equal(send({ op: "set", nodeId: "last", props: { value: "theirs" } }).outcome, "applied")
  assert.ok(view.act("go").ok)
  assert.equal(view.getNode("last").input.conflict.value, "theirs")
  assert.equal(view.getNode("go").action.last.message, "Saved")
  const stored = JSON.stringify(session.checkpoint())
  const kept = (event, what) => {
    const before = capture(session), told = changes.length
    deny = true
    assert.equal(session.receive(event).code, "validation_failed", what)
    deny = false
    assert.equal(difference(before, capture(session), before.info.waiting === "snapshot"), undefined, what)
    assert.equal(JSON.stringify(session.checkpoint()), stored, what)
    assert.ok(changes.slice(told).every(({ cause, placed, removed, updated }) => cause === "status" && !placed.length && !removed.length && !updated.length), what)
  }
  kept(update(1, { op: "set", nodeId: "g", props: { hidden: true } }), "everything in a group goes away")
  kept(update(1, { op: "state", name: "later", value: "default" }), "a state takes over what a control waits with")
  kept(update(1, { op: "remove", nodeId: "go" }), "a node with an answer goes away")
  kept(update(1, { op: "set", nodeId: "f", props: { kind: "password" } }), "a field becomes a password")
  kept(update(1, { op: "remove", nodeId: "r2" }), "the chosen row goes away")
  kept(update(1, { op: "remove", nodeId: "t2" }, { op: "remove", nodeId: "k" }), "the chosen tab and the writer of a state go away")
  kept(update(1, { op: "set", nodeId: "f", props: { value: "delivered" } }), "the producer replaces a delivered value")
  kept(update(1, { op: "set", nodeId: "last", props: { value: "end" } }), "a conflict ends")
  kept(start([field("f"), field("early", { stateKey: "later" })], { state: { later: "new" } }, 2), "a snapshot brings other nodes and other states")
  assert.equal(send({ op: "remove", nodeId: "r2" }).outcome, "applied")
  assert.equal(view.getNode("t").input.problem, "not_an_option", "a table still knows that somebody chose a row")
  assert.equal(send({ op: "remove", nodeId: "t2" }).outcome, "applied")
  assert.equal(view.getNode("tabs").input.problem, "not_an_option")
})

test("a refused change of a value with many readers gives each one its old look, also when nobody reads in between", () => {
  let deny = false
  const readers = Array.from({ length: 50 }, (_, i) => text(`a${i}`, { $bind: "/n" }))
  readers.splice(20, 0, { id: "m", type: "metric", label: "M", value: { $bind: "/n" } })
  readers.splice(30, 0, field("f", { value: { $bind: "/n" } }))
  const { session, send, view } = open(readers,
    { validateSurface: (candidate) => { if (deny) candidate.getNode("a7"); return !deny } }, { data: { n: 1 } })
  const at = (value) => ({ op: "data", path: "/n", value }), look = () => walk(view).map((id) => view.getNode(id).props.text ?? view.getNode(id).props.value)
  view.getNode("a3")
  send(at(2))
  deny = true
  assert.equal(send(at(3)).code, "validation_failed")
  assert.equal(send(at(4)).code, "validation_failed")
  deny = false
  assert.deepEqual([...new Set(look().map(String))], ["2"])
  assert.equal(view.getNode("f").input.value, "2")
  const before = capture(session)
  deny = true
  send(at(5), { op: "set", nodeId: "a9", props: { tone: "warning" } })
  assert.equal(difference(before, capture(session), true), undefined)
  deny = false
  send({ op: "set", nodeId: "a5", props: { tone: "warning" } })
  assert.equal(view.getNode("a5").props.text, "2")
  send(at(6))
  assert.deepEqual([...new Set(look().map(String))], ["6"])
})

test("what a session reports after a refusal does not depend on the refused event", () => {
  const run = (refused) => {
    let deny = false
    const { send, changes } = open([text("z", { $bind: "/n" }), group("g", [text("a"), text("b")])], { validateSurface: ({ getChildIds }) => { getChildIds("g"); return !deny } }, { data: { n: 1 } })
    send({ op: "data", path: "/n", value: 2 }, { op: "insert", parentId: "g", node: text("c") })
    deny = true
    if (refused) assert.equal(send({ op: "set", nodeId: "z", props: { tone: "warning" } }, { op: "remove", nodeId: "a" }).code, "validation_failed")
    deny = false
    // The binding has no value, so the node looks the same as before.
    send({ op: "set", nodeId: "z", props: { description: { $bind: "/missing" } } })
    return changes.filter(({ cause }) => cause !== "status")
  }
  assert.deepEqual(run(true), run(false))
  assert.deepEqual(run(true).at(-1).updated, [])
})

test("a list that nobody read before the check has its old order after a refusal", () => {
  let deny = false
  const { send, view } = open([group("g", [text("a"), text("b")])], { validateSurface: ({ getChildIds }) => { if (deny) getChildIds("g"); return !deny } })
  deny = true
  assert.equal(send({ op: "move", nodeId: "b", parentId: "g", index: 0 }).code, "validation_failed")
  assert.deepEqual(view.getChildIds("g"), ["a", "b"])
})

test("a refused first start leaves nothing, and a corrected one opens the surface", () => {
  let deny = true
  const changes = [], requests = [], clock = fakeClock(), session = createSurfaceSession({ clock, onSnapshotNeeded: (request) => requests.push(request), validateSurface: () => !deny })
  session.subscribe((change) => changes.push(change))
  const result = session.receive(start([text("a")]))
  assert.deepEqual([result.outcome, result.code, result.revision, session.surface("s"), session.surfaceIds(), changes, requests, session.checkpoint().surfaces], ["rejected", "validation_failed", null, undefined, [], [], [], []])
  assert.equal(session.receive(update(0, { op: "set", nodeId: "a", props: { text: "early" } })).outcome, "held")
  assert.equal(session.receive(start([text("a")])).code, "validation_failed")
  assert.deepEqual([session.surfaceIds(), changes], [[], []])
  deny = false
  assert.equal(session.receive(start([text("a")])).outcome, "applied")
  assert.deepEqual([session.surface("s").getNode("a").props.text, session.surface("s").info().waiting, clock.pending()], ["early", "no", 0], "what waited is still there")
})

test("events that waited are checked one by one, and the first refused one stops the run", () => {
  const seen = [], { session, view, changes, requests } = open([text("a", "0")], { validateSurface: ({ cause, revision, getNode }) => { seen.push([cause, revision]); return getNode("a").props.text !== "2" } })
  const set = (rev) => update(rev, { op: "set", nodeId: "a", props: { text: String(rev + 1) } })
  assert.deepEqual([set(1), set(2), complete(3)].map((event) => session.receive(event).outcome), ["held", "held", "held"])
  assert.equal(session.receive(set(0)).outcome, "applied")
  assert.deepEqual(seen, [["surface.started", 0], ["surface.updated", 1], ["surface.updated", 2]])
  assert.deepEqual([view.info().revision, view.getNode("a").props.text, view.info().status, view.info().waiting, requests.length], [1, "1", "streaming", "snapshot", 1])
  assert.deepEqual(changes.filter(({ cause }) => cause !== "status").map(({ cause, revision }) => [cause, revision]), [["opened", 0], ["event", 1]])
  assert.equal(session.receive(start([text("a", "ok")], {}, 2)).outcome, "applied")
  assert.deepEqual([view.info().revision, view.info().status, view.info().waiting, seen.length], [3, "completed", "no", 6], "the rest goes on after the snapshot")
})

// ---------------------------------------------------------------- a host that calls back

test("the check cannot change any surface, whatever it calls and whatever it answers", () => {
  for (const answer of [true, false]) {
    let inside = false
    const results = {}, other = stream("other"), { session, view, changes, calls, requests } = open([field("f"), field("c"), go({}, { id: "go" }), go({}, { id: "old", action: { name: "old" } })], { onAction: ({ name }) => name === "old" ? { status: "failed" } : undefined, validateSurface() {
      if (!inside) return true
      const at = session.surface("s"), peer = session.surface("other"), id = session.actions()[0].id
      Object.assign(results, {
        receive: session.receive(update(0, { op: "remove", nodeId: "f" })), peer: session.receive(other.update(0, { op: "remove", nodeId: "f" })), fresh: session.receive(stream("third").start([])), broken: session.receive("{"),
        setInput: at.setInput("f", "evil"), peerInput: peer.setInput("f", "evil"), clearInput: at.clearInput("f"), keep: at.resolveConflict("c", "mine"), take: at.resolveConflict("c", "theirs"), setState: session.setState("s", { key: "evil" }), derived: session.setState("s", { "=1": 1 }, "derived"),
        settle: session.settleAction(id, { status: "succeeded" }), close: session.close("s"), closePeer: session.close("other"), scope: session.setScope("s", "trip-8"), act: at.act("go"), retry: session.retryAction(id), restore: session.restore(empty) })
      for (const name of ["checkpoint", "dispose"]) try { results[name] = session[name]() } catch (error) { results[name] = error }
      return answer
    } }, { state: { key: "x" } })
    const empty = createSurfaceSession().checkpoint()
    session.receive(other.start([field("f")]))
    view.setInput("f", "mine")
    view.setInput("c", "mine")
    session.receive(update(0, { op: "set", nodeId: "c", props: { value: "theirs" } }))
    assert.equal(view.act("old").ok, true)
    const before = capture(session), peer = capture(session, "other"), told = changes.length, stored = JSON.stringify(session.checkpoint())
    inside = true
    const result = session.receive(update(1, { op: "insert", parentId: "s", node: text("n") }))
    inside = false
    for (const name of ["receive", "peer", "fresh", "broken"]) assert.deepEqual([results[name].outcome, results[name].code], ["rejected", "validation_failed"], name)
    for (const name of ["setInput", "peerInput", "clearInput", "keep", "take", "setState", "derived", "settle", "close", "closePeer", "scope"]) assert.equal(results[name], false, name)
    for (const name of ["act", "retry"]) assert.deepEqual([results[name].ok, results[name].code], [false, "waiting"], name)
    assert.deepEqual([results.restore.ok, results.restore.code], [false, "invalid_checkpoint"])
    for (const name of ["checkpoint", "dispose"]) assert.ok(results[name] instanceof Error, name)
    assert.deepEqual([result.outcome, calls.length, session.surfaceIds()], [answer ? "applied" : "rejected", 1, ["s", "other"]])
    assert.equal(difference(peer, capture(session, "other"), true), undefined)
    if (answer) assert.deepEqual([view.size, view.info().revision, changes.slice(told).map(({ cause, placed }) => [cause, placed]), requests.length], [5, 2, [["event", ["n"]]], 0])
    else {
      assert.equal(difference(before, capture(session), false), undefined)
      assert.equal(JSON.stringify(session.checkpoint()), stored)
      assert.deepEqual(changes.slice(told).map(({ cause }) => cause), ["status"])
    }
    // The guard ends with the call.
    assert.ok(view.setInput("f", "again") && session.setState("s", { key: "y" }) && session.close("other"))
    assert.equal(view.getNode("f").input.value, "again")
    session.dispose()
  }
})

// ---------------------------------------------------------------- a cleanup that fails

/** A host can pass a catalog with accessors. They run in the middle of a transaction, so one that throws is a failure of any step. */
const bomb = { left: Infinity, fired: false }
const tick = () => { if (--bomb.left < 0) { bomb.fired = true; bomb.left = Infinity; throw new TypeError("private words") } }
const hostile = { ...coreCatalog, components: Object.fromEntries(Object.entries(coreCatalog.components).map(([type, definition]) => [type, {
  props: definition.props, version: 1, get owns() { tick(); return definition.owns }, get emits() { tick(); return definition.emits }, get children() { tick(); return definition.children } }])) }

test("a failure at any point of an event rolls all of it back, also without a check", () => {
  const children = [group("g", [field("f"), field("k", { stateKey: "key" }), text("n", { $bind: "/n" })]), go({ f: { $input: "f" } }), text("p")]
  const events = [
    [0, update(0, { op: "set", nodeId: "g", props: { hidden: true } }, { op: "remove", nodeId: "p" }, { op: "insert", parentId: "g", node: go({ n: { $bind: "/n" } }, { id: "go2" }) }, { op: "data", path: "/n", value: 2 }, { op: "state", name: "later", value: 1 })],
    [0, start([text("p", "new"), field("f", { value: "changed" }), group("g", [text("q")])], { state: { key: "z" } }, 1)], [0, complete(0)], [0, fail(0)],
    [1, update(0, { op: "move", nodeId: "f", parentId: "s", index: 0 }, { op: "set", nodeId: "f", props: { type2: 1 } })],
  ]
  let failures = 0
  for (const [done, event] of events) for (let at = 0; ; at++) {
    const { session, view, changes } = open(children, { catalog: hostile, inputRetention: "visible" }, { data: { n: 1 }, state: { key: "x" } })
    view.setInput("f", "mine")
    view.setInput("k", "chosen")
    view.act("go")
    if (done) session.receive(complete(0))
    const before = capture(session), told = changes.length
    Object.assign(bomb, { left: at, fired: false })
    const result = session.receive(event)
    const { fired } = bomb
    bomb.left = Infinity
    if (!fired) {
      assert.equal(result.outcome, "applied")
      break
    }
    failures++
    assert.deepEqual([result.outcome, result.code], ["rejected", "validation_failed"])
    assert.ok(!result.message.includes("private words"))
    assert.equal(difference(before, capture(session), false), undefined, `${event.type} at ${at}`)
    assert.deepEqual(changes.slice(told).map(({ cause }) => cause), ["status"])
  }
  assert.ok(failures > 60, `${failures} points`)
})

// ---------------------------------------------------------------- restore

test("a restore asks for each surface, and restores all of them or none", () => {
  const { session: first, view } = open([field("f"), go({ f: { $input: "f" } })], { onAction: () => ({ status: "succeeded", message: "Saved" }) }, { state: { key: "x" } })
  first.receive(stream("two").start([text("b", "bad")]))
  view.setInput("f", "mine")
  view.act("go")
  first.setState("s", { key: "chosen" }, "user")
  const file = JSON.parse(JSON.stringify(first.checkpoint())), seen = [], changes = []
  let refuse = "bad"
  const session = createSurfaceSession({ onAction() {}, validateSurface(candidate) {
    seen.push([candidate.cause, candidate.id, candidate.status, candidate.getState(), candidate.inputs().map(({ value }) => value)])
    walk(candidate).forEach(candidate.getNode)
    candidate.snapshot()
    return candidate.getNode("b")?.props.text !== refuse ? { ok: true } : { ok: false, code: "bad_text", message: "No" }
  } })
  session.subscribe((change) => changes.push(change))
  const refused = session.restore(file)
  assert.deepEqual([refused.ok, refused.code, session.surfaceIds(), session.actions(), changes], [false, "invalid_checkpoint", [], [], []])
  assert.ok(refused.message.includes("bad_text"))
  assert.deepEqual(seen, [["restore", "s", "streaming", { key: "chosen" }, ["mine"]], ["restore", "two", "streaming", {}, []]])
  refuse = "nothing"
  assert.equal(session.restore(file).ok, true)
  // The check read the button before its answer was there.
  assert.deepEqual([session.surface("s").getNode("go").action.state, session.surface("s").getNode("go").action.last.message, session.surface("s").getNode("f").input.value], ["done", "Saved", "mine"])
  assert.deepEqual(JSON.parse(JSON.stringify(session.checkpoint())), file)
})

// ---------------------------------------------------------------- random faults

const FAULTS = Number(process.env.SURFACE_VALIDATION_FAULTS ?? 100_000), SEED = 20261230
const LIMITS = { maxNodes: 40, maxDepth: 5, maxDataBytes: 1500, maxTextLength: 120, maxState: 6, maxInputs: 12, maxActions: 10, maxOps: 16 }
/** Two sessions get the same events, writes and reads. Only one of them also gets events that fail. Nobody may ever see a difference: not in what they
 * show, not in the objects, not in what later events report. */
test(`${FAULTS} failed events leave no trace in a session, against a twin that never got them`, () => {
  const next = random(SEED), chance = (p) => next() < p, below = (n) => Math.floor(next() * n), pick = (items) => items[below(items.length)]
  const counts = { faults: 0, patch: 0, limit: 0, refused: 0, threw: 0, cleanup: 0, callback: 0, notices: 0, applied: 0 }, causes = {}, leaks = []
  const LIMIT = /^max_/
  for (let round = 0; counts.faults < FAULTS && !leaks.length; round++) {
    const inputRetention = pick(["scope", "visible"]), catalog = chance(0.6) ? hostile : coreCatalog, traced = chance(0.3)
    let outcome = "succeeded", reads = 0, verdict, calls = 0, inFault = false, first = true
    const sessions = [0, 1].map((side) => {
      const seen = [], session = createSurfaceSession({ inputRetention, catalog, limits: LIMITS, clock: { now: () => 0, schedule: () => () => {} }, onAction: () => outcome && { status: outcome }, ...(traced ? { onTrace() {} } : {}),
        validateSurface(candidate) {
          const ids = reads ? walk(candidate) : []
          if (reads & 1) for (const id of ids) candidate.getNode(id)
          if (reads & 2) candidate.snapshot()
          if (reads & 4) { candidate.inputs(); candidate.getState(); candidate.getData() }
          if (reads & 8) for (const id of ids.slice(0, 3)) candidate.getNode(id)
          return side || !verdict ? true : verdict(candidate, session, ++calls)
        } })
      session.subscribe((change) => {
        if (!inFault) return void seen.push(change)
        if (change.cause === "status" && !change.placed.length && !change.removed.length && !change.updated.length && first) { counts.notices++; first = false } else leak(`a listener heard of ${JSON.stringify(change)}`)
      })
      return { session, seen }
    })
    const [{ session: a, seen: heardA }, { session: b, seen: heardB }] = sessions, both = (work) => [work(a), work(b)]
    let rev = 0, epoch = "e0", where = ""
    const leak = (what) => { leaks.push(`round ${round}, revision ${rev}, ${where}: ${what}`) }
    const env = (type, data) => ({ v: 2, type: `surface.${type}`, data: { surfaceId: "s", epoch, ...data } })
    const id = () => `n${below(26)}`, value = () => String(below(4)), ref = () => pick(["plain", "1", { $bind: "/v" }, { $bind: "/o/x" }, { $state: "k1" }, { $state: "k2" }])
    const keyed = () => chance(0.4) ? { stateKey: `k${below(4)}` } : {}, act = (more = {}) => ({ action: { name: `do${below(2)}`, args: { q: { $input: id() }, ...(chance(0.3) ? { v: { $bind: "/v" } } : {}), ...(chance(0.2) ? { s: { $state: "k1" } } : {}) }, ...more } })
    const make = (depth, used) => {
      let own = id()
      for (let i = 0; used.has(own) && i < 40; i++) own = id()
      used.add(own)
      const kids = (n) => depth > 2 ? [] : Array.from({ length: below(n) }, () => make(depth + 1, used)), named = (type) => Array.from({ length: 1 + below(3) }, () => { const node = make(3, used); return { id: node.id, type, label: "T", cells: { a: value() } } })
      return { id: own, ...pick([
        () => ({ type: "text", text: ref() }), () => ({ type: "text", text: ref(), tone: "warning" }), () => ({ type: "metric", label: "M", value: ref() }), () => ({ type: "mystery", title: ref(), ...(chance(0.5) ? { children: kids(3) } : {}) }),
        () => ({ type: "group", ...(chance(0.2) ? { hidden: { $bind: "/hide" } } : {}), children: kids(4) }), () => ({ type: "field", label: "F", value: ref(), ...keyed(), ...(chance(0.2) ? { kind: pick(["password", "number"]) } : {}), ...(chance(0.2) ? act() : {}) }),
        () => ({ type: "field", label: "F", value: value(), ...keyed() }), () => ({ type: "checkbox", label: "C", checked: chance(0.5), ...keyed() }), () => ({ type: "slider", label: "S", value: below(9), ...keyed() }),
        () => ({ type: "button", text: "Go", liveAction: chance(0.7), ...act(chance(0.2) ? { repeat: true } : {}) }), () => ({ type: "button", text: "Local", localAction: [{ $set: `k${below(3)}`, value: value() }] }),
        () => ({ type: "table", label: "T", selectable: true, columns: [{ key: "a", label: "A" }], ...(chance(0.3) ? { selected: id() } : {}), children: named("row") }), () => ({ type: "tabs", label: "T", ...keyed(), children: named("tab") }),
        () => ({ type: "disclosure", label: "D", open: chance(0.5), children: kids(3) })])() }
    }
    const root = () => { const used = new Set(); return { data: { v: value(), o: { x: value() }, hide: false }, ...(chance(0.8) ? { state: { k1: value(), ...(chance(0.5) ? { k2: value() } : {}) } } : {}), ...(chance(0.05) ? { requires: ["hologram@4"], fallback: "Old" } : {}), children: Array.from({ length: 3 + below(5) }, () => make(0, used)) } }
    const here = () => walk(a.surface("s")), any = () => pick(ids) ?? "s"
    let ids = []
    /** Mostly legal. What is not, both sessions refuse. */
    const op = () => pick([
      () => ({ op: "insert", parentId: chance(0.6) ? "s" : any(), ...(chance(0.5) ? { index: 0 } : {}), node: make(1, new Set(ids)) }), () => ({ op: "remove", nodeId: any() }), () => ({ op: "move", nodeId: any(), parentId: "s", index: 0 }),
      () => ({ op: "set", nodeId: any(), props: pick([{ value: value() }, { hidden: chance(0.6) }, { text: ref() }, { kind: "password" }, { kind: "text" }, { label: value() }, { selected: any() }, { stateKey: `k${below(4)}` }, { disabled: chance(0.5) }]) }),
      () => ({ op: "set", nodeId: any(), props: { value: value(), text: value() } }), () => ({ op: "set", nodeId: any(), unset: [pick(["value", "stateKey", "text", "hidden", "kind"])] }),
      () => ({ op: "data", path: pick(["/v", "/v", "/o/x", "/hide"]), value: pick([value(), below(5), true]) }), () => ({ op: "data", path: "/o", value: { x: value() } }), () => ({ op: "state", name: `k${below(4)}`, value: pick([value(), below(5)]) }),
      () => { const nodeId = any(), used = new Set(ids); return { op: "replace", nodeId, node: { ...make(1, used), id: nodeId } } }])()
    const patch = (most) => Array.from({ length: 1 + below(most) }, op)
    const BAD = [() => ({ op: "remove", nodeId: "nobody" }), () => ({ op: "insert", parentId: "s", node: { id: "s", type: "text", text: "" } }), () => ({ op: "insert", parentId: "s", index: 999, node: { id: "zz", type: "text", text: "" } }), () => ({ op: "data", path: "/no/such/place", value: 1 }),
      () => ({ op: "replace", nodeId: any(), node: { id: "zz", type: "text", text: "" } }), () => ({ op: "move", nodeId: any(), parentId: "nobody" }), () => ({ op: "append", nodeId: any(), prop: "nothing", text: "x" }), () => ({ op: "warp", must: true }),
      () => ({ op: "set", nodeId: any(), props: { note: "x".repeat(121) } }), () => ({ op: "data", path: "/big", value: Array(20).fill("x".repeat(100)) }), () => ({ op: "insert", parentId: "s", node: group("zz", Array.from({ length: 41 }, (_, i) => text(`z${i}`))) }),
      () => ({ op: "insert", parentId: "s", node: Array(8).fill(0).reduce((node, _, i) => group(`z${i}`, [node]), text("zz")) }), () => ({ op: "state", name: "long", value: "x".repeat(1600) })]
    const states = () => Array.from({ length: 7 }, (_, i) => ({ op: "state", name: `many${i}`, value: i }))
    const evil = (_, session) => {
      const view = session.surface("s"), node = any(), action = session.actions()[0]?.id ?? "a"
      const wrong = [session.receive(env("updated", { baseRevision: rev, nextRevision: rev + 1, patch: [] })).outcome === "rejected", view?.setInput(node, "evil") !== true, view?.clearInput(node) !== true, view?.act(node).ok !== true, !session.setState("s", { k1: "evil" }), !session.settleAction(action, { status: "succeeded" }),
        !session.retryAction(action).ok, !session.close("s"), !session.setScope("s", "other"), !session.restore({}).ok].indexOf(false)
      if (wrong >= 0) leak(`call back ${wrong} was not refused`)
      try { session.dispose(); leak("dispose ran") } catch { /* as it should */ }
      return false
    }
    /** One way to fail. Each gives the operations, and what the check answers. */
    const FAIL = [
      () => { const list = patch(3); list.splice(below(list.length + 1), 0, ...(chance(0.1) ? states() : [pick(BAD)()])); return { patch: list, kind: "patch" } },
      () => ({ patch: patch(4), kind: "refused", verdict: pick(REFUSALS.slice(0, 12)) }), () => ({ patch: patch(4), kind: "refused", verdict: () => ({ ok: false, code: "why", message: "Because" }) }),
      () => ({ patch: patch(3), kind: "threw", verdict: pick(REFUSALS.slice(12)) }), () => ({ patch: patch(2), kind: "callback", verdict: evil }),
      () => ({ patch: patch(4), kind: catalog === hostile ? "cleanup" : "refused", verdict: () => false, at: catalog === hostile ? below(chance(0.7) ? 25 : 200) : Infinity })]
    const known = () => a.surface("s")?.info(), heard = () => {
      const tell = (list) => JSON.stringify(list.filter(({ cause }) => cause !== "status" || list === undefined).map((change) => ({ ...change, updated: [...change.updated].sort() })))
      const [x, y] = [tell(heardA), tell(heardB)]
      heardA.length = heardB.length = 0
      if (x !== y) leak(`later changes: ${x} instead of ${y}`)
    }
    /** Ids of requests with a password or `repeat` are random. */
    const flat = (session) => {
      const { same, info: { waiting: _waiting, ...info }, actions, ...rest } = capture(session), names = new Map()
      const stored = session.checkpoint()
      return JSON.stringify({ info, same, actions, rest, stored }).replace(/a_[0-9a-f]{32}/g, (name) => names.get(name) ?? (names.set(name, `#${names.size}`), names.get(name)))
    }
    const twins = () => { const [x, y] = both(flat); if (x !== y) { let at = 0; while (x[at] === y[at]) at++; leak(`the twin has ${y.slice(at - 60, at + 80)} and not ${x.slice(at - 60, at + 80)}`) } }

    const opening = env("started", { revision: 0, root: root() })
    const [opened, twin] = both((session) => session.receive(opening))
    assert.equal(opened.outcome, twin.outcome)
    if (opened.outcome !== "applied") continue
    for (let step = 0; step < 40 && counts.faults < FAULTS && leaks.length === 0; step++) {
      // Now and then not even a list was read since the last event.
      const cold = known().status === "streaming" && chance(0.25)
      if (!cold) ids = here()
      for (let i = below(3); i > 0; i--) {
        const node = any(), typed = pick(["0", "1", "2", "3", "", true, false, any()]), what = below(8)
        outcome = pick(["succeeded", "succeeded", "failed", undefined])
        const [x, y] = both((session) => {
          const view = session.surface("s")
          if (what < 4) return view.setInput(node, typed)
          if (what === 4) return view.clearInput(node)
          if (what === 5) return session.setState("s", { k1: String(typed) }, "user")
          const result = view.act(node)
          if (!result.ok && result.code === "pending") return session.actions().filter(({ status }) => status === "pending").map(({ id: action }) => session.settleAction(action, { status: "succeeded" })).length
          return result.ok || result.code
        })
        where = "a write"
        if (x !== y) leak(`answered ${x} instead of ${y}`)
      }
      // Read before and compare the same objects, or read afterwards and compare with the twin, or read nothing: then the caches of the last change are still there.
      const { status } = known(), mode = cold && status === "streaming" ? "blind" : status === "streaming" ? pick(["same", "same", "twin", "blind"]) : "same"
      const kind = () => { if (mode === "blind") return "updated"; const type = pick(["updated", "updated", "updated", "started", "other", "completed", "failed"]); return status === "failed" ? pick(["started", "other"]) : status === "completed" && type === "completed" ? "failed" : type }
      if (mode === "same") both((session) => capture(session))
      let before = mode === "same" ? capture(a) : undefined
      for (let i = 1 + below(9); i > 0 && counts.faults < FAULTS; i--) {
        const type = kind(), plan = pick(FAIL)(), held = mode !== "blind" && status !== "failed" && type !== "other" && type !== "started" && chance(0.08)
        if (type !== "updated" && plan.kind === "patch") Object.assign(plan, { kind: "refused", verdict: () => false })
        reads = below(16)
        calls = 0
        const quiet = known().waiting === "snapshot", data = type === "updated" ? { baseRevision: rev, nextRevision: rev + 1, patch: plan.patch } : type === "started" ? { revision: rev + 1, root: root() } : { revision: rev, error: { code: "late", message: "Late" } }
        const event = type === "other" ? { v: 2, type: "surface.started", data: { surfaceId: "t", epoch: "t", revision: 0, root: root() } } : env(type, data)
        if (type === "started" && chance(0.5)) event.data.epoch = `x${counts.faults}`
        where = `${plan.kind} in ${type}${held ? " that waited" : ""}, ${mode}`
        let result
        if (held) {
          // The event after this one waits. This one is legal and both get it. The one that waited fails in the same call.
          const lead = env("updated", { baseRevision: rev, nextRevision: rev + 1, patch: ids.length ? [{ op: "set", nodeId: any(), props: { busy: chance(0.5) } }] : [{ op: "insert", parentId: "s", node: text("n0") }] }), late = env(type, type === "updated" ? { baseRevision: rev + 1, nextRevision: rev + 2, patch: plan.patch } : { ...data, revision: rev + 1 })
          a.receive(late)
          verdict = (candidate, session, call) => {
            if (call > 1) return plan.verdict(candidate, session)
            if (candidate.revision !== rev + 1) leak("the wrong event came first")
            if (plan.kind === "cleanup") Object.assign(bomb, { left: plan.at, fired: false })
            return true
          }
          const x = a.receive(lead)
          bomb.left = Infinity
          const y = b.receive(lead)
          assert.deepEqual([x.outcome, y.outcome, a.surface("s").info().waiting], ["applied", "applied", "snapshot"], String(x.message))
          rev++
          heard()
          result = { outcome: "rejected", code: plan.kind === "patch" ? "unknown_node" : "validation_failed" }
          both((session) => capture(session))
          twins()
          before = mode === "same" ? capture(a) : undefined
        } else {
          verdict = plan.verdict ?? (() => { leak("the check ran after a failed operation"); return false })
          if (plan.kind === "cleanup") Object.assign(bomb, { left: plan.at, fired: false })
          inFault = first = true
          result = a.receive(event)
          inFault = false
          bomb.left = Infinity
          if (first === false && quiet) leak("a second notice for one revision")
        }
        verdict = undefined
        if (result.code === "invalid_event") assert.fail(`the test made an event that nobody can read: ${result.message}`)
        if (result.outcome !== "rejected") leak(`the event was ${result.outcome}, ${result.code}`)
        counts.faults++
        counts[LIMIT.test(result.code) ? "limit" : result.code !== "validation_failed" ? "patch" : plan.kind === "cleanup" && !bomb.fired ? "refused" : plan.kind]++
        causes[`${type === "other" ? "first start" : type}${held ? ", waited" : ""}`] = (causes[`${type === "other" ? "first start" : type}${held ? ", waited" : ""}`] ?? 0) + 1
        if (known().revision !== rev || known().epoch !== epoch || known().status !== a.surface("s").info().status) leak("the place in the stream")
        if (a.surface("t") || a.surfaceIds().length !== 1) leak("a refused surface is open")
        if (before) {
          const after = capture(a), found = difference(before, after, quiet || type === "other")
          if (found) leak(found)
          before = after
        }
        if (held) break
      }
      if (mode === "twin") twins()
      // The run goes on for both. What the failed events left behind would show now.
      const type = known().status === "failed" ? "started" : pick([..."uuuuuuuuuuuu"].map(() => "updated").concat("completed", "failed", "started", "started")), old = known().status
      reads = below(16)
      ids = mode === "blind" ? ids : here()
      if (type === "completed" && old === "completed") continue
      if (type === "started" && chance(0.5)) epoch = `e${counts.faults}`
      const event = env(type, type === "updated" ? { baseRevision: rev, nextRevision: rev + 1, patch: patch(4) } : type === "started" ? { revision: rev + 1, root: root() } : { revision: rev, error: { code: "late", message: "Late" } })
      where = `after ${where}, then ${type}`
      const [x, y] = both((session) => session.receive(event))
      if (x.outcome !== y.outcome || x.code !== y.code) leak(`${x.outcome} ${x.message} instead of ${y.outcome} ${y.message}`)
      heard()
      if (x.outcome === "applied") {
        counts.applied++
        rev = known().revision
      } else epoch = known().epoch
      if (chance(0.5)) twins()
    }
    if (!leaks.length) twins()
    a.dispose()
    b.dispose()
  }
  console.log(JSON.stringify({ seed: SEED, ...counts, leaks: leaks.length, causes }))
  assert.deepEqual(leaks, [])
  if (FAULTS >= 10_000) for (const kind of ["patch", "limit", "refused", "threw", "cleanup", "callback", "applied"]) assert.ok(counts[kind] > FAULTS / 100, `only ${counts[kind]} of ${kind}`)
})

test("rejected validation preserves subscriptions", () => {
  const original = [], added = []
  const session = createSurfaceSession({ validateSurface({ cause }) {
    if (cause !== "surface.updated") return true
    stop()
    session.subscribe(change => added.push(change.cause))
    return false
  } })
  session.receive(start([text("a", "old")]))
  const stop = session.subscribe(change => original.push(change.cause))
  assert.equal(session.receive(update(0, { op: "set", nodeId: "a", props: { text: "new" } })).code, "validation_failed")
  assert.equal(session.receive(start([text("a", "next")], {}, 2)).outcome, "applied")
  assert.deepEqual([original, added], [["status", "snapshot"], []])
})
