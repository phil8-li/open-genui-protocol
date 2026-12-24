import assert from "node:assert/strict"
import test from "node:test"
import { createSurfaceSession } from "../dist/surface.js"
import { fakeClock, group, list, open, random, stream, text } from "./surface-fixtures.mjs"

const s = stream()

/** One run: a start, updates, and sometimes an end. Every event keeps the run valid. */
function makeRun(surfaceId, epoch, next, length) {
  const pick = (n) => Math.floor(next() * n), events = stream(surfaceId, epoch), ids = ["a", "b"]
  const run = [events.start([group("g", [text("a"), text("b")])], { data: { n: 0 } })]
  for (let i = 0; i < length; i++) {
    const r = next(), id = ids[pick(ids.length)]
    if (r < 0.3 || ids.length < 2) {
      ids.push(`${epoch}x${i}`)
      run.push(events.update(i, { op: "insert", parentId: next() < 0.5 ? "g" : surfaceId, index: 0, node: text(`${epoch}x${i}`, { $bind: "/n" }) }))
    } else if (r < 0.4) run.push(events.update(i, { op: "remove", nodeId: ids.splice(ids.indexOf(id), 1)[0] }))
    else if (r < 0.6) run.push(events.update(i, { op: "move", nodeId: id, parentId: "g", index: 0 }))
    else if (r < 0.8) run.push(events.update(i, { op: "set", nodeId: id, props: { text: `${epoch}-${i}` } }))
    else run.push(events.update(i, { op: "data", path: "/n", value: i }))
  }
  const r = next()
  if (r < 0.4) run.push(events.complete(length))
  else if (r < 0.6) run.push(events.fail(length))
  return run
}
const view = (session, id) => {
  const surface = session.surface(id), { waiting, ...info } = surface.info()
  return { info, root: surface.snapshot(), waiting }
}

const schedules = Number(process.env.SURFACE_SCHEDULES ?? 10_000)
test(`G2 G3 G5: ${schedules} schedules of swaps, duplicates, loss, two runs and three surfaces end like in-order delivery`, () => {
  const next = random(20261223), pick = (n) => Math.floor(next() * n)
  let lost = 0, asked = 0, held = 0, stale = 0
  for (let round = 0; round < schedules; round++) {
    const runs = ["A", "B", "C"].map((id) => ({ id, events: [...makeRun(id, "one", next, 7 + pick(6)), ...(next() < 0.5 ? makeRun(id, "two", next, pick(10)) : [])] }))
    const inOrder = createSurfaceSession({ clock: fakeClock() })
    for (const { events } of runs) for (const event of events) assert.equal(inOrder.receive(event).outcome, "applied")

    // Interleave the surfaces, move each event at most 6 places in its own stream, repeat some, lose some.
    const streams = runs.map(({ events }) => events.map((event, i) => ({ event, at: i + next() * 6 })).sort((a, b) => a.at - b.at).map(({ event }) => event))
    const wire = []
    while (streams.some((events) => events.length)) {
      const event = streams[pick(3)].shift()
      if (event && next() < 0.03 && round % 2) lost++
      else if (event) wire.push(event)
      if (wire.length && next() < 0.2) wire.push(wire[Math.max(0, wire.length - 1 - pick(12))])
    }
    const clock = fakeClock(), requests = []
    const session = createSurfaceSession({ clock, onSnapshotNeeded: (request) => requests.push(request) })
    for (const event of wire) {
      const { outcome } = session.receive(next() < 0.5 ? event : JSON.stringify(event))
      if (outcome === "held") held++
      if (outcome === "stale") stale++
      assert.notEqual(outcome, "rejected")
    }
    if (round % 2 === 0) assert.equal(requests.length, 0)
    clock.advance(5000)
    if (round % 2 === 0) assert.equal(requests.length + clock.pending(), 0)
    // The producer answers each request with its present state, twice, and the end of the stream again.
    const answer = ({ id, events }) => {
      const end = events.at(-1), run = inOrder.surface(id), { epoch, revision } = run.info()
      const snapshot = stream(id, epoch).start(run.snapshot().children, { data: run.getData() }, revision)
      for (const event of [snapshot, snapshot, end]) if (event.type !== "surface.updated") session.receive(event)
      asked++
    }
    for (let turn = 0; requests.length; turn++) {
      assert.ok(turn < 3, "requests must stop")
      const surfaces = new Set(requests.splice(0).map(({ surfaceId }) => surfaceId))
      for (const run of runs) if (surfaces.has(run.id)) answer(run)
      clock.advance(5000)
    }
    for (const { id, events } of runs) {
      // The last events of a run can get lost without a trace. A producer that ends a run repeats its end.
      const now = session.surface(id)?.info(), info = inOrder.surface(id).info()
      if (now?.epoch !== info.epoch || now.revision !== info.revision || now.status !== info.status) answer({ id, events })
      assert.deepEqual(view(session, id), view(inOrder, id), `round ${round}, surface ${id}`)
    }
    assert.equal(clock.pending(), 0)
  }
  assert.ok(lost && asked && held && stale)
})

test("G5: a gap that closes in time asks for nothing; a late event still closes it after the request", () => {
  const { session, clock, requests, view, changes } = open([text("p", "0")])
  const set = (i) => s.update(i, { op: "set", nodeId: "p", props: { text: String(i + 1) } })
  assert.deepEqual([session.receive(set(1)).outcome, view.info().waiting], ["held", "gap"])
  clock.advance(999)
  assert.equal(session.receive(set(0)).revision, 2)
  assert.equal(view.info().waiting, "no")
  clock.advance(10_000)
  assert.deepEqual([requests.length, clock.pending()], [0, 0])
  session.receive(set(3))
  session.receive(set(4))
  clock.advance(1000)
  assert.deepEqual(requests, [{ surfaceId: "s", epoch: null, revision: 2, reason: "revision_gap" }])
  assert.equal(view.info().waiting, "snapshot")
  clock.advance(60_000)
  assert.equal(requests.length, 1)
  session.receive(set(2))
  assert.deepEqual([view.info().revision, view.info().waiting, view.getNode("p").props.text], [5, "no", "5"])
  assert.deepEqual(changes.slice(-3).map(({ revision }) => revision), [3, 4, 5])
})

test("a lost answer to a snapshot request is asked for again, only while events arrive, and not often", () => {
  const { session, clock, requests } = open([text("p", "0")]), late = (i) => session.receive(s.update(i, { op: "append", nodeId: "p", text: "!" }))
  late(1)
  clock.advance(100_000)
  assert.equal(requests.length, 1)
  for (let i = 2; i < 30; i++) {
    late(i)
    clock.advance(1000)
  }
  assert.equal(requests.length, 4)
  assert.deepEqual(new Set(requests.map(({ revision, reason }) => `${revision} ${reason}`)), new Set(["0 revision_gap"]))
})

test("G2: a late start never rolls a surface back when it has an epoch", () => {
  const e = stream("s", "run-1"), { session, view } = open([text("p", "0")], {}, {}, e)
  const set = (i) => e.update(i, { op: "set", nodeId: "p", props: { text: String(i + 1) } })
  for (const i of [0, 1, 2]) session.receive(set(i))
  const late = () => session.receive(e.start([text("p", "0")]))
  assert.equal(late().code, "stale_revision")
  session.receive(set(7))
  assert.equal(late().code, "stale_revision")
  session.receive(e.fail(3))
  assert.equal(late().code, "stale_revision")
  assert.equal(view.getNode("p").props.text, "3")
  assert.equal(session.receive(e.start([text("p", "3")], {}, 3)).outcome, "applied")
  assert.equal(view.info().status, "streaming")
})

test("a new epoch starts a new run, and nothing of the old one comes back", () => {
  const one = stream("s", "one"), two = stream("s", "two"), { session, view, requests, clock } = open([text("p", "old")], {}, {}, one)
  const node = view.getNode("p")
  assert.equal(session.receive(two.update(0, { op: "append", nodeId: "p", text: "!" })).outcome, "held")
  assert.equal(session.receive(two.start([text("p", "old")])).revision, 1)
  assert.equal(view.getNode("p").props.text, "old!")
  assert.notEqual(view.getNode("p"), node)
  for (const late of [one.start([text("p", "x")], {}, 9), one.update(0, { op: "remove", nodeId: "p" }), one.complete(0)]) {
    assert.deepEqual([session.receive(late).outcome, session.receive(late).code], ["stale", "retired_epoch"])
  }
  assert.deepEqual([session.receive(s.start([])).code, session.receive(s.complete(1)).code], ["missing_epoch", "missing_epoch"])
  assert.equal(view.size, 1)
  clock.advance(5000)
  assert.equal(requests.length, 0)
  for (let i = 0; i < 40; i++) session.receive(stream("s", `n${i}`).start([]))
  assert.equal(session.checkpoint().surfaces[0].retired.length, 16)
})

test("the order table for a surface without an epoch", () => {
  const { session, view, clock } = open([text("p", "0")])
  session.receive(s.update(0, { op: "append", nodeId: "p", text: "1" }))
  assert.equal(session.receive(s.start([], {}, 1)).code, "stale_revision")
  assert.equal(session.receive(s.start([], {}, 0)).code, "stale_revision")
  session.receive(s.update(5, { op: "append", nodeId: "p", text: "6" }))
  assert.equal(session.receive(s.start([], {}, 0)).code, "stale_revision")
  clock.advance(1000)
  // Now a snapshot is wanted, so a start at a lower revision counts as a restart of the producer.
  assert.equal(session.receive(s.start([text("p", "again")], {}, 0)).outcome, "applied")
  assert.equal(view.info().revision, 0)
  assert.equal(view.info().waiting, "gap")
  session.receive(s.start([text("p", "six")], {}, 5))
  assert.deepEqual([view.info().revision, view.getNode("p").props.text, view.info().waiting], [6, "six6", "no"])
  assert.equal(session.receive(stream("s", "one").start([], {}, 0)).outcome, "applied")
  assert.equal(view.info().epoch, "one")
})

test("an event that cannot apply is refused whole, asks once, and a corrected one still applies", () => {
  const { session, view, requests, clock } = open([text("p", "0")])
  const bad = s.update(0, { op: "set", nodeId: "p", props: { text: "1" } }, { op: "remove", nodeId: "none" })
  for (let i = 0; i < 3; i++) assert.equal(session.receive(bad).code, "unknown_node")
  assert.equal(view.getNode("p").props.text, "0")
  assert.deepEqual(requests, [{ surfaceId: "s", epoch: null, revision: 0, reason: "unknown_node" }])
  assert.equal(view.info().waiting, "snapshot")
  session.receive(s.update(1, { op: "append", nodeId: "p", text: "!" }))
  clock.advance(10_000)
  assert.equal(requests.length, 1)
  session.receive(s.update(0, { op: "set", nodeId: "p", props: { text: "1" } }))
  assert.deepEqual([view.getNode("p").props.text, view.info().waiting, view.info().revision], ["1!", "no", 2])
  // An unreadable event at the present place is lost as well.
  session.receive({ type: "surface.updated", data: { surfaceId: "s", baseRevision: 2, nextRevision: 3, patch: [{ op: "remove" }] } })
  assert.deepEqual(requests.at(-1), { surfaceId: "s", epoch: null, revision: 2, reason: "invalid_event" })
  session.receive({ type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "remove" }] } })
  assert.equal(requests.length, 2)
  session.receive(s.start([text("p", "new")], {}, 2))
  assert.deepEqual([view.getNode("p").props.text, view.info().waiting], ["new", "no"])
})

test("a held event that fails keeps the good part and asks for a snapshot", () => {
  const { session, view, requests } = open([text("p", "0")])
  session.receive(s.update(1, { op: "remove", nodeId: "none" }))
  session.receive(s.update(2, { op: "append", nodeId: "p", text: "3" }))
  assert.deepEqual([session.receive(s.update(0, { op: "append", nodeId: "p", text: "1" })).revision, view.getNode("p").props.text], [1, "01"])
  assert.deepEqual(requests.map(({ revision, reason }) => [revision, reason]), [[1, "unknown_node"]])
  session.receive(s.start([text("p", "02")], {}, 2))
  assert.deepEqual([view.info().revision, view.getNode("p").props.text], [3, "023"])
})

test("G9: completed is not the end, failed is", () => {
  const { session, view } = open([text("p", "0")])
  session.receive(s.complete(0))
  assert.equal(view.info().status, "completed")
  assert.equal(session.receive(s.complete(0)).code, "stale_revision")
  assert.equal(session.receive(s.update(0, { op: "append", nodeId: "p", text: "1" })).outcome, "applied")
  assert.equal(view.info().status, "streaming")
  session.receive(s.fail(1, "http.503", "Down"))
  assert.deepEqual([view.info().status, view.info().error], ["failed", { code: "http.503", message: "Down" }])
  assert.equal(session.receive(s.update(1, { op: "append", nodeId: "p", text: "2" })).code, "inactive_surface")
  assert.equal(session.receive(s.fail(1)).outcome, "stale")
  assert.equal(session.receive(s.start([text("p", "back")], {}, 1)).outcome, "applied")
  assert.deepEqual([view.info().status, view.info().error], ["streaming", undefined])
})

test("events before their start wait, count, and stay invisible", () => {
  const { session, requests, clock, view } = open(undefined, { limits: { maxHeldEvents: 2, maxSurfaces: 2 } })
  assert.equal(session.receive(s.update(1, { op: "append", nodeId: "p", text: "2" })).outcome, "held")
  assert.equal(session.receive(s.update(0, { op: "append", nodeId: "p", text: "1" })).revision, null)
  assert.equal(session.receive(s.update(2, { op: "append", nodeId: "p", text: "3" })).code, "max_held")
  assert.deepEqual([session.surfaceIds(), view, session.checkpoint().surfaces], [[], undefined, []])
  assert.deepEqual(requests, [{ surfaceId: "s", epoch: null, revision: 0, reason: "max_held" }])
  session.receive(stream("t").complete(0))
  assert.equal(session.receive(stream("u").complete(0)).code, "max_held")
  clock.advance(1000)
  assert.deepEqual(requests.map(({ surfaceId, reason }) => [surfaceId, reason]), [["s", "max_held"], ["t", "revision_gap"]])
  assert.equal(session.receive(s.start([text("p", "0")])).revision, 2)
  assert.equal(session.surface("s").getNode("p").props.text, "012")
  assert.deepEqual(session.surfaceIds(), ["s"])
})

test("the buffer is bounded in events and in bytes, and what it holds stays", () => {
  const { session, view, requests } = open([text("p", "")], { limits: { maxHeldEvents: 3, maxHeldBytes: 2000 } })
  const add = (i, size = 1) => session.receive(s.update(i, { op: "append", nodeId: "p", text: "x".repeat(size) }))
  assert.deepEqual([add(1).outcome, add(2, 3000).code, add(3).outcome, add(4).outcome, add(5).code], ["held", "max_held", "held", "held", "max_held"])
  assert.deepEqual(requests.map(({ reason }) => reason), ["max_held"])
  assert.equal(add(0).revision, 2)
  assert.equal(add(2).revision, 5)
  assert.equal(view.info().waiting, "no")
  for (let i = 0; i < 50; i++) assert.equal(add(6 + (i % 3), 400).outcome, "held")
  session.receive(s.start([text("p")], {}, 9))
  assert.equal(add(10, 1500).outcome, "held")
})

test("a closed surface does not come back by itself, and other surfaces do not notice", () => {
  const a = stream("a", "one"), b = stream("b"), { session, changes } = open([text("p")], {}, {}, a)
  session.receive(b.start([text("p")]))
  const other = session.surface("b"), node = other.getNode("p"), view = session.surface("a")
  assert.equal(session.close("a"), true)
  assert.deepEqual([changes.at(-1).cause, changes.at(-1).removed, session.close("a"), session.surfaceIds()], ["closed", ["p"], false, ["b"]])
  assert.deepEqual([session.receive(a.start([])).code, session.receive(a.update(0, { op: "remove", nodeId: "p" })).code], ["retired_epoch", "retired_epoch"])
  assert.equal(session.receive(stream("a", "two").start([])).outcome, "applied")
  assert.equal(session.receive(a.start([], {}, 5)).code, "retired_epoch")
  assert.deepEqual([view.setInput("p", "x"), view.act("p").code], [false, "disposed"])
  assert.equal(other.getNode("p"), node)
  session.close("b")
  assert.equal(session.receive(b.complete(0)).code, "inactive_surface")
  assert.equal(session.receive(b.start([])).outcome, "applied")
})

test("a listener may call the session, may throw, and sees whole commits in order", () => {
  const { session, view } = open([text("p", "0"), text("q", "0")]), seen = [[], []]
  session.subscribe(() => { throw new Error("listener") })
  session.subscribe((change) => {
    seen[0].push(change.revision)
    if (change.revision < 5 && change.cause === "event") session.receive(s.update(change.revision, { op: "append", nodeId: "p", text: "!" }, { op: "append", nodeId: "q", text: "!" }))
    assert.equal(view.getNode("p").props.text, view.getNode("q").props.text)
  })
  const stop = session.subscribe((change) => {
    seen[1].push(change.revision)
    if (change.revision === 3) stop()
  })
  session.receive(s.update(0, { op: "append", nodeId: "p", text: "!" }, { op: "append", nodeId: "q", text: "!" }))
  assert.deepEqual(seen, [[1, 2, 3, 4, 5], [1, 2, 3]])
})

test("onTrace and onSnapshotNeeded may call the session, and the changes still arrive in order", () => {
  const seen = [], session = createSurfaceSession({ clock: fakeClock(),
    onTrace: ({ outcome, revision }) => { if (outcome === "applied" && revision < 3) session.receive(s.update(revision, { op: "append", nodeId: "p", text: "!" })) },
    onSnapshotNeeded: ({ revision }) => session.receive(s.start([text("p", "again")], {}, revision)) })
  session.subscribe(({ revision, cause }) => seen.push(`${cause} ${revision}`))
  session.receive(s.start([text("p")]))
  assert.deepEqual(seen, ["opened 0", "event 1", "event 2", "event 3"])
  session.receive(s.update(3, { op: "remove", nodeId: "none" }))
  assert.deepEqual([session.surface("s").getNode("p").props.text, session.surface("s").info().waiting], ["again", "no"])
})

test("a listener that delivers a held event itself leaves nothing behind", () => {
  const { session, clock, requests, view } = open([text("p", "0")]), set = (i, value) => s.update(i, { op: "set", nodeId: "p", props: { text: value } })
  session.receive(set(1, "2"))
  session.subscribe(({ revision }) => { if (revision === 1) session.receive(set(1, "2 again")) })
  session.receive(set(0, "1"))
  assert.deepEqual([view.info().revision, view.info().waiting, view.getNode("p").props.text, clock.pending()], [2, "no", "2 again", 0])
  clock.advance(10_000)
  assert.equal(session.receive(set(2, "3")).revision, 3)
  assert.deepEqual([requests.length, view.info().waiting], [0, "no"])
})

test("random calls from every callback: changes stay in a legal order, and the surface can always reach the last state", () => {
  const next = random(20261223), pick = (n) => Math.floor(next() * n), button = { id: "go", type: "button", text: "Go", liveAction: true, action: { name: "go", repeat: true } }
  for (let round = 0; round < 1500; round++) {
    const clock = fakeClock(), runs = ["a", "b"].map((id) => stream(id, "one")), told = new Set()
    const events = runs.map((e) => [e.start([text("p", ""), button]), ...list(6, (i) => e.update(i, { op: "append", nodeId: "p", text: String(i) })), e.complete(6)]), all = events.flat()
    let calls = 12, saved
    const poke = () => {
      if (calls <= 0 || next() < 0.5) return
      calls--
      const r = next(), run = runs[pick(2)], id = run.complete(0).data.surfaceId
      if (r < 0.7) session.receive(all[pick(all.length)])
      else if (r < 0.75) session.close(id)
      else if (r < 0.8) session.surface(id)?.act("go")
      else if (r < 0.85) saved = session.checkpoint()
      else if (r < 0.9) session.restore(saved)
      else if (r < 0.95) session.receive(run.update(pick(6), { op: "remove", nodeId: "none" }))
      else session.receive(run.update(pick(6)))
    }
    const session = createSurfaceSession({ clock, gapTimeoutMs: 10, onTrace: poke, onAction: poke, onSnapshotNeeded: poke })
    session.subscribe(({ surfaceId, cause }) => {
      assert.equal(told.has(surfaceId), cause !== "opened", `round ${round}: ${cause}`)
      if (cause === "opened") told.add(surfaceId)
      if (cause === "closed") told.delete(surfaceId)
      poke()
    })
    for (const { event } of all.map((event, i) => ({ event, at: (i % 8) + next() * 5 })).sort((x, y) => x.at - y.at)) {
      session.receive(event)
      if (next() < 0.1) clock.advance(20)
    }
    calls = 0
    assert.deepEqual([...session.surfaceIds()].sort(), [...told].sort())
    for (const [i, e] of runs.entries()) {
      const view = session.surface(e.complete(0).data.surfaceId)
      if (!view) continue
      for (const event of [e.start([text("p", "012345"), button], {}, 6), ...events[i]]) session.receive(event)
      const { waiting, revision, status } = view.info()
      assert.deepEqual([waiting, revision, status, view.getNode("p").props.text], ["no", 6, "completed", "012345"], `round ${round}`)
      session.close(view.id)
    }
    clock.advance(1e6)
    assert.equal(clock.pending(), 0)
  }
})

test("after a close from onTrace nothing more is reported or asked for that surface", () => {
  const unreadable = { type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 9, patch: [{ op: "remove", nodeId: "p" }] } }
  for (const [event, code] of [[unreadable, "invalid_event"], [s.update(0, { op: "remove", nodeId: "none" }), "unknown_node"]]) {
    const { session, changes, requests, clock } = open([text("p")], { onTrace: (entry) => { if (entry.code === code) session.close("s") } })
    assert.equal(session.receive(event).code, code)
    assert.deepEqual([changes.at(-1).cause, changes.filter(({ cause }) => cause === "closed").length, requests.length, session.surfaceIds(), clock.pending()], ["closed", 1, 0, [], 0])
  }
})

test("a restore opens every surface before a listener hears of the first one, in order", () => {
  const field = { id: "f", type: "field", label: "F" }, first = open([field])
  first.session.receive(stream("t").start([field]))
  const { session, changes, clock } = open(undefined)
  // This event came before the restore and waits for it.
  session.receive(stream("t").update(0, { op: "set", nodeId: "f", props: { label: "G" } }))
  session.subscribe(({ surfaceId, cause }) => { if (surfaceId === "s" && cause === "opened") assert.equal(session.surface("t").setInput("f", "early"), true) })
  assert.equal(session.restore(first.session.checkpoint()).ok, true)
  assert.deepEqual(changes.map(({ surfaceId, cause }) => `${surfaceId} ${cause}`), ["s opened", "t opened", "t input", "t event"])
  assert.deepEqual([session.surface("t").info().revision, session.surface("t").getNode("f").input.value, clock.pending()], [1, "early", 0])

  // A listener that closes a surface of the restore ends it.
  const other = open(undefined)
  other.session.subscribe(({ surfaceId, cause }) => { if (surfaceId === "s" && cause === "opened") other.session.close("t") })
  other.session.restore(first.session.checkpoint())
  assert.deepEqual([other.session.surfaceIds(), other.changes.map(({ surfaceId, cause }) => `${surfaceId} ${cause}`)], [["s"], ["s opened", "t opened", "t closed"]])
})

test("an unreadable start leaves a healthy surface alone", () => {
  const { session, view, requests } = open([text("p")])
  assert.equal(session.receive({ type: "surface.started", data: { surfaceId: "s", revision: 0, root: {} } }).code, "invalid_event")
  assert.deepEqual([requests.length, view.info().waiting], [0, "no"])
})

test("maxSurfaces, disposal, and nothing left behind", () => {
  const { session, clock, changes } = open([text("p")], { limits: { maxSurfaces: 1 } })
  assert.equal(session.receive(stream("t").start([])).code, "max_surfaces")
  session.receive(s.update(4, { op: "remove", nodeId: "p" }))
  assert.equal(clock.pending(), 1)
  changes.length = 0
  session.dispose()
  assert.deepEqual([clock.pending(), session.surfaceIds(), changes.length], [0, [], 0])
  assert.deepEqual([session.receive(s.start([])).code, session.restore(session.checkpoint()).ok], ["disposed", false])
  session.dispose()
})
