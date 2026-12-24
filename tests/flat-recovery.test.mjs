// Order, duplicates, other surfaces and named runs in replay() and replaySurfaces().
import test from "node:test"
import assert from "node:assert/strict"
import {
  SurfaceError,
  apply,
  createHistoryBuffer,
  createSurfaceObserver,
  decodeSurfaceEventBatch,
  encodeSurfaceEventBatch,
  parseSurfaceEvent,
  replay,
  replaySurfaces,
} from "../dist/index.js"

const text = (id, value) => ({ id, type: "text", text: value })
const put = (id, value) => ({ op: "replace", nodeId: id, node: text(id, value) })
const run = (epoch) => (epoch === undefined ? {} : { epoch })
const start = (surfaceId, children, revision = 0, epoch) => ({
  type: "surface.started",
  data: { surfaceId, ...run(epoch), revision, root: { children } },
})
const update = (surfaceId, baseRevision, patch, epoch) => ({
  type: "surface.updated",
  data: { surfaceId, ...run(epoch), baseRevision, nextRevision: baseRevision + 1, patch },
})
const completed = (surfaceId, revision, epoch) => ({ type: "surface.completed", data: { surfaceId, ...run(epoch), revision } })
const failed = (surfaceId, revision, epoch) => ({
  type: "surface.failed",
  data: { surfaceId, ...run(epoch), revision, error: { code: "upstream", message: "Upstream failed" } },
})

/** step(i, epoch) goes from revision i to i + 1 and shows the new number. */
const step = (i, epoch) => update("job", i, [put("p", `${epoch ?? ""}${i + 1}`)], epoch)
const first = (epoch, revision = 0) => start("job", [text("p", `${epoch ?? ""}${revision}`)], revision, epoch)

function resync(events, options) {
  const seen = []
  const observer = createSurfaceObserver()
  observer.subscribe((entry) => {
    if (entry.type === "apply") {
      const { eventIndex, outcome, rejectionCategory, resyncReason } = entry.diagnostic
      seen.push([eventIndex, outcome, rejectionCategory, resyncReason])
    }
  })
  const result = replay(events, { conflictPolicy: "resync", observer, ...options })
  return { ...result, seen, shown: result.final.items[0].text, revision: result.final.revision }
}
const STALE = ["dropped", "stale_revision", "stale_revision"]
const healthy = { resyncRequired: false, resyncReason: null }

function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---------------------------------------------------------------------------
// G2: names for runs
// ---------------------------------------------------------------------------

test("G2: a late duplicate of the first event does not roll a named run back", () => {
  const base = [first("a"), step(0, "a"), step(1, "a"), step(2, "a")]

  const healthyRun = resync([...base, first("a")])
  assert.equal(healthyRun.revision, 3)
  assert.deepEqual(healthyRun.seen.at(-1), [4, ...STALE])

  const gap = resync([...base, step(7, "a"), first("a")])
  assert.equal(gap.revision, 3)
  assert.equal(gap.shown, "a3")
  assert.deepEqual(gap.seen.at(-1), [5, ...STALE])
  assert.deepEqual(gap.checkpoint, { resyncRequired: true, resyncReason: "revision_gap" })

  const afterFailure = resync([...base, failed("job", 3, "a"), first("a")])
  assert.equal(afterFailure.revision, 3)
  assert.equal(afterFailure.final.status, "failed")
})

test("G2: a snapshot of the same run recovers at an equal or higher revision", () => {
  const base = [first("a"), step(0, "a"), step(3, "a")]
  const higher = resync([...base, first("a", 4)])
  assert.equal(higher.shown, "a4") // step(3) is part of the snapshot
  assert.deepEqual(higher.checkpoint, healthy)
  const equal = resync([...base, first("a", 1)])
  assert.deepEqual(equal.seen.at(-1), [3, "resynced", null, "snapshot_reset"])
  assert.deepEqual(equal.checkpoint, { resyncRequired: true, resyncReason: "revision_gap" }) // revision 3 still waits
  assert.equal(resync([...base, first("a", 1), step(1, "a"), step(2, "a")]).shown, "a4")
})

test("G2: a new run replaces the surface, and its predecessor can never come back", () => {
  const result = resync([
    first("a"), step(0, "a"), step(1, "a"),
    first("b"), // a real restart at revision 0
    step(0, "b"),
    first("a"), step(1, "a"), completed("job", 2, "a"), // late traffic of the old run
    completed("job", 1, "b"),
  ])
  assert.equal(result.shown, "b1")
  assert.equal(result.final.epoch, "b")
  assert.equal(result.final.status, "completed")
  assert.deepEqual(result.checkpoint, { ...healthy, retiredEpochs: ["a"] })
  assert.deepEqual(result.seen[3], [3, "resynced", null, "snapshot_reset"])
  assert.deepEqual(result.seen.slice(5, 8), [[5, ...STALE], [6, ...STALE], [7, ...STALE]])

  // The checkpoint carries the names into the next call.
  const later = resync([first("a"), first("c"), first("b", 9)], { initialState: result.final, checkpoint: result.checkpoint })
  assert.equal(later.final.epoch, "c")
  assert.deepEqual(later.checkpoint.retiredEpochs, ["a", "b"])
})

test("G2: at most 16 finished runs are remembered", () => {
  const result = resync(Array.from({ length: 20 }, (_, i) => first(`r${i}`)))
  assert.deepEqual(result.checkpoint.retiredEpochs, Array.from({ length: 16 }, (_, i) => `r${i + 3}`))
})

test("G2: events with and without an epoch never mix", () => {
  // A surface with a name refuses a start without one, also after a failure.
  const named = resync([first("a"), step(0, "a"), failed("job", 1, "a"), first(undefined, 5)])
  assert.equal(named.revision, 1)
  assert.deepEqual(named.seen.at(-1), [3, ...STALE])

  // An update without the epoch is visible as a gap; an old one is only stale.
  const unnamed = resync([first("a"), step(0, "a"), step(0), step(1), step(1, "a")])
  assert.equal(unnamed.shown, "a2")
  assert.deepEqual(unnamed.seen.slice(2), [
    [2, ...STALE],
    [3, "resync_required", "stale_revision", "revision_gap"],
    [4, "resynced", null, "revision_gap"],
  ])

  // The first named start ends a run without a name.
  const upgraded = resync([first(), step(0), first("a"), first(), step(0, "a")])
  assert.equal(upgraded.shown, "a1")
  assert.deepEqual(upgraded.checkpoint, healthy)
})

test("G2: the first events of a new run may arrive before its start", () => {
  const result = resync([first("a"), step(0, "b"), step(0, "a"), step(1, "b"), first("b")])
  assert.equal(result.shown, "b2")
  assert.deepEqual(result.seen, [
    [0, "applied", null, null],
    [1, "resync_required", "stale_revision", "revision_gap"],
    [2, "applied", null, null], // closes the gap of run a, but run b still waits
    [3, "dropped", null, null],
    [4, "resynced", null, "snapshot_reset"],
    [1, "applied", null, null],
    [3, "applied", null, null],
  ])
  assert.deepEqual(result.checkpoint, { ...healthy, retiredEpochs: ["a"] })
})

test("G2: without an epoch, allowRevisionReset decides about a start below the current revision", () => {
  const base = [first(), step(0), step(1), step(2)]
  for (const tail of [[first()], [step(7), first()], [failed("job", 3), first()]]) {
    const strictReset = resync([...base, ...tail], { allowRevisionReset: false })
    assert.equal(strictReset.revision, 3)
    assert.deepEqual(strictReset.seen.at(-1).slice(1), STALE)
  }
  // The default still accepts a real reset, and events from before the reset stay out.
  const reset = resync([...base, step(7), first(), step(0)])
  assert.equal(reset.revision, 1)
  assert.deepEqual(reset.checkpoint, healthy)
  // A snapshot at the same revision recovers in both modes.
  const same = resync([...base, step(7), first(undefined, 3)], { allowRevisionReset: false })
  assert.deepEqual(same.seen.at(-1), [5, "resynced", null, "snapshot_reset"])
})

test("G2: apply, strict and drop-stale refuse an event of another run", () => {
  const state = apply(undefined, first("a"))
  assert.equal(state.epoch, "a")
  assert.equal(apply(state, step(0, "a")).epoch, "a")
  assert.equal(apply(apply(state, step(0, "a")), completed("job", 1, "a")).epoch, "a")
  assert.equal(apply(state, failed("job", 0, "a"), { immutable: true }).epoch, "a")
  const multi = apply(state, update("job", 0, [put("p", "x"), { op: "insert", parentId: "job", index: 0, node: text("q", "y") }], "a"))
  assert.equal(multi.epoch, "a")
  assert.equal("epoch" in apply(undefined, first()), false)
  for (const event of [step(0, "b"), step(0), completed("job", 0, "b")]) {
    assert.throws(() => apply(state, event), (err) => err instanceof SurfaceError && err.code === "stale_revision")
    for (const conflictPolicy of ["strict", "drop-stale"]) {
      assert.throws(() => replay([first("a"), event], { conflictPolicy }), { code: "stale_revision" })
    }
  }
  assert.throws(() => apply(undefined, step(0, "a")), { code: "inactive_surface" })
  assert.throws(() => replay([first("a"), first("b")], { conflictPolicy: "drop-stale" }), { code: "invalid_start" })

  // A new run at the same revision is not a reconnect duplicate in a history.
  const history = createHistoryBuffer()
  const items = [text("p", "same")]
  history.push(apply(undefined, start("job", items, 0, "a")))
  history.push(apply(undefined, start("job", items, 0, "b")))
  assert.equal(history.size, 2)
})

test("G2: drop-stale drops old events of its own run only", () => {
  const base = [first("a"), step(0, "a"), step(1, "a")]
  const refused = (event, code) => assert.throws(() => replay([...base, event], { conflictPolicy: "drop-stale" }), { code })
  for (const epoch of [undefined, "b"]) {
    refused(step(0, epoch), "stale_revision")
    refused(completed("job", 1, epoch), "stale_revision")
    refused(first(epoch), "invalid_start")
  }
  // Also the other way: a surface without a name gets a named event.
  assert.throws(() => replay([first(), step(0), step(0, "a")], { conflictPolicy: "drop-stale" }), { code: "stale_revision" })
  const own = replay([...base, step(0, "a"), completed("job", 1, "a"), first("a")], { conflictPolicy: "drop-stale" })
  assert.equal(own.final.revision, 2)
})

test("G2: the parser accepts an epoch on each event and stays strict about the rest", () => {
  for (const event of [first("a"), step(0, "a"), completed("job", 0, "a"), failed("job", 0, "a")]) {
    assert.deepEqual(parseSurfaceEvent(event), event)
    for (const epoch of [null, 1, "", "no spaces", "x".repeat(129), undefined]) {
      assert.equal(parseSurfaceEvent({ ...event, data: { ...event.data, epoch } }), null, String(epoch))
    }
    assert.equal(parseSurfaceEvent({ ...event, data: { ...event.data, run: "a" } }), null)
  }
})

// ---------------------------------------------------------------------------
// G3: other surfaces
// ---------------------------------------------------------------------------

test("G3: an event for another surface is dropped and blocks nothing", () => {
  const other = [start("b", [text("q", "0")]), update("b", 0, [put("q", "1")]), completed("b", 1)]
  const result = resync([first(), step(0), other[0], step(1), other[1], other[2], completed("job", 2)])
  assert.equal(result.revision, 2)
  assert.equal(result.final.status, "completed")
  assert.deepEqual(result.checkpoint, healthy)
  assert.deepEqual(result.seen.filter(([, outcome]) => outcome === "dropped"), [
    [2, "dropped", "inactive_surface", null],
    [4, "dropped", "inactive_surface", null],
    [5, "dropped", "inactive_surface", null],
  ])
  for (const conflictPolicy of ["strict", "drop-stale"]) {
    assert.throws(() => replay([first(), other[0]], { conflictPolicy }), { code: "invalid_start" })
  }
})

test("G3: replaySurfaces gives one result for each surface and resumes from its own map", () => {
  const events = [
    start("a", [text("p", "0")]), start("b", [text("q", "0")]), update("a", 0, [put("p", "1")]),
    update("b", 0, [put("q", "1")]), completed("a", 1), update("b", 1, [put("q", "2")]), completed("b", 2),
  ]
  for (const conflictPolicy of ["strict", "drop-stale", "resync"]) {
    const whole = replaySurfaces(events, { conflictPolicy })
    assert.deepEqual([...whole.keys()], ["a", "b"])
    for (const id of ["a", "b"]) {
      const own = events.filter((event) => event.data.surfaceId === id)
      assert.deepEqual(whole.get(id), replay(own, { conflictPolicy }))
    }
    for (let split = 1; split < events.length; split += 1) {
      const part = replaySurfaces(events.slice(0, split), { conflictPolicy })
      const rest = replaySurfaces(events.slice(split), { conflictPolicy, resume: part })
      for (const id of ["a", "b"]) assert.deepEqual(rest.get(id).final, whole.get(id).final)
    }
  }
  assert.throws(() => replaySurfaces([events[0], events[3]]), { code: "inactive_surface" })
  assert.throws(() => replaySurfaces([], { maxSnapshots: 0 }), RangeError)
  assert.equal(replaySurfaces([]).size, 0)
})

test("G3: an event that cannot be parsed belongs to no surface", () => {
  const seen = []
  const events = [start("a", [text("p", "0")]), { nonsense: 1 }, start("b", [text("q", "0")]), update("c", 0, [put("p", "1")]), update("a", 0, [put("p", "1")])]
  const result = replaySurfaces(events, { conflictPolicy: "resync", onConflict: (diag) => seen.push(diag) })
  assert.equal(result.get("a").final.revision, 1)
  assert.deepEqual(result.get("a").checkpoint, healthy)
  assert.equal(result.has("c"), false) // no start: nothing to show, but the conflict names it
  assert.deepEqual(seen.map((d) => [d.eventIndex, d.surfaceId, d.outcome, d.rejectionCategory]), [
    [1, null, "rejected", "invalid_event"],
    [3, "c", "resync_required", "inactive_surface"],
  ])
  assert.equal(replaySurfaces(events.slice(0, 3), { conflictPolicy: "drop-stale" }).size, 2)
  assert.throws(() => replaySurfaces(events), { code: "invalid_event" })
})

test("replaySurfaces has a bound for open surfaces and for surfaces that wait for their start", () => {
  const ids = (n, prefix) => Array.from({ length: n }, (_, i) => `${prefix}${i}`), seen = [], options = { conflictPolicy: "resync", onConflict: (diag) => seen.push(diag) }
  const refused = () => seen.filter((diag) => diag.rejectionCategory === "too_many_items")
  const lost = ids(5000, "lost").map((id) => update(id, 3, [put("p", "x")])), starts = ids(500, "s").map((id) => start(id, [text("p", "0")]))
  const result = replaySurfaces([...lost, ...starts, update("s0", 0, [put("p", "1")]), update("s499", 0, [put("p", "1")])], options)
  // Unknown ids cannot take the room of real surfaces, and every refused event is reported.
  assert.deepEqual([...result.keys()], ids(64, "s"))
  assert.equal(result.get("s0").final.revision, 1)
  assert.equal(refused().length, 5000 - 64 + 500 - 64 + 1)
  assert.deepEqual([refused()[0].surfaceId, refused()[0].eventIndex, refused()[0].outcome, refused().at(-1).surfaceId], ["lost64", 64, "rejected", "s499"])

  // A surface that waited can still start while there is room, and a resumed one always goes on.
  seen.length = 0
  const events = [update("late", 0, [put("p", "1")]), start("a", [text("p", "0")]), start("late", [text("p", "0")]), start("b", [text("p", "0")])]
  const two = replaySurfaces(events, { ...options, maxSurfaces: 2 })
  assert.deepEqual([[...two].map(([id, { final }]) => [id, final.revision]), refused().map(({ surfaceId }) => surfaceId)], [[["late", 1], ["a", 0]], ["b"]])
  const next = replaySurfaces([update("late", 1, [put("p", "2")]), start("c", [])], { ...options, maxSurfaces: 1, resume: two })
  assert.deepEqual([[...next.keys()], next.get("late").final.revision], [["late", "a"], 2])
  assert.equal(replaySurfaces(starts, { ...options, maxSurfaces: 500 }).size, 500)

  assert.throws(() => replaySurfaces(starts), { code: "too_many_items" })
  assert.equal(replaySurfaces(starts, { conflictPolicy: "drop-stale" }).size, 64)
  for (const maxSurfaces of [0, 1.5, NaN, "2"]) assert.throws(() => replaySurfaces([], { maxSurfaces }), RangeError)
})

test("replaySurfaces: a start that cannot be applied needs room among the surfaces that wait", () => {
  const options = { conflictPolicy: "resync", maxSurfaces: 2 }, twice = [text("p", "1"), text("p", "2")], good = [text("p", "0")]
  const run = (events, more) => {
    const seen = []
    const result = replaySurfaces(events, { ...options, ...more, onConflict: ({ surfaceId, outcome, rejectionCategory }) => seen.push([surfaceId, outcome, rejectionCategory]) })
    return { seen, shown: [...result].map(([id, { final }]) => [id, final.revision]) }
  }
  const bad = { twice, many: Array.from({ length: 129 }, (_, i) => text(`n${i}`, "x")), itself: [text("ITSELF", "x")] }
  for (const [name, children] of Object.entries(bad)) {
    const failing = (id) => start(id, children.map((item) => item.id === "ITSELF" ? { ...item, id } : item)), code = { twice: "duplicate_id", many: "too_many_items", itself: "duplicate_id" }[name]
    // Two wait after their failure, so their later events are dropped. The third has no room, and its later event says so.
    const { seen, shown } = run([failing("a"), failing("b"), failing("c"), ...["a", "b", "c"].map((id) => update(id, 0, [put("p", "1")]))])
    assert.deepEqual(seen, [["a", "resync_required", code], ["b", "resync_required", code], ["c", "resync_required", code], ["a", "dropped", null], ["b", "dropped", null], ["c", "rejected", "too_many_items"]], name)
    assert.deepEqual(shown, [])
    // A correct start still opens each one, and one that is open already takes no room among the waiting ones.
    assert.deepEqual(run([failing("a"), failing("b"), failing("c"), start("c", good), start("a", good), failing("a"), failing("d")]).shown, [["a", 0], ["c", 0]], name)
  }
  // Nothing is kept for them, however many there are.
  const ids = Array.from({ length: 5000 }, (_, i) => `s${i}`)
  const { seen } = run([...ids.map((id) => start(id, twice)), ...ids.map((id) => update(id, 0, [put("p", "1")]))])
  assert.equal(seen.filter(([, , code]) => code === "too_many_items").length, 5000 - 2)
})

test("replaySurfaces: the waiting events of all surfaces share one limit of bytes, and an applied one gives its room back", () => {
  const big = (id, base) => update(id, base, Array.from({ length: 100 }, () => put("p", "x".repeat(4000)))), size = JSON.stringify(big("s0", 1)).length, room = Math.floor(4 * 1024 * 1024 / size)
  const ids = Array.from({ length: room + 3 }, (_, i) => `s${i}`), full = []
  const early = ids.map((id) => big(id, 1)), options = { conflictPolicy: "resync", onConflict: (diag) => { if (diag.rejectionCategory === "event_too_large") full.push(diag.surfaceId) } }
  const starts = ids.map((id) => start(id, [text("p", "0")])), missing = ids.map((id) => update(id, 0, [put("p", "1")]))
  const result = replaySurfaces([...starts, ...early, ...missing], options)
  assert.deepEqual(full, ids.slice(room))
  assert.deepEqual(ids.map((id) => result.get(id).final.revision), ids.map((_, i) => i < room ? 2 : 1))
  assert.equal(result.get(ids.at(-1)).checkpoint.resyncRequired, true)
  // The gap of each surface closes before the next one opens, so nothing is refused.
  full.length = 0
  const healed = replaySurfaces([...starts, ...ids.flatMap((_, i) => [early[i], missing[i]])], options)
  assert.deepEqual([full, ids.every((id) => healed.get(id).final.revision === 2)], [[], true])
})

// ---------------------------------------------------------------------------
// G5: gaps that close
// ---------------------------------------------------------------------------

test("G5: a late event closes the gap and everything that waited applies in order", () => {
  const result = resync([first(), step(0), step(3), step(2), step(1), completed("job", 4)])
  assert.equal(result.shown, "4")
  assert.equal(result.final.status, "completed")
  assert.deepEqual(result.snapshots.map((s) => s.revision), [0, 1, 2, 3, 4, 4])
  assert.deepEqual(result.seen, [
    [0, "applied", null, null],
    [1, "applied", null, null],
    [2, "resync_required", "stale_revision", "revision_gap"],
    [3, "dropped", null, null],
    [4, "resynced", null, "revision_gap"],
    [3, "applied", null, null],
    [2, "applied", null, null],
    [5, "applied", null, null],
  ])
  assert.deepEqual(result.checkpoint, healthy)
})

test("G5: a terminal event waits, and a second gap keeps the barrier", () => {
  const early = resync([first(), step(0), completed("job", 2), step(1)])
  assert.equal(early.final.status, "completed")
  assert.deepEqual(early.seen.slice(2), [
    [2, "resync_required", "stale_revision", "terminal_mismatch"],
    [3, "resynced", null, "revision_gap"],
    [2, "applied", null, null],
  ])
  const failure = resync([first(), failed("job", 1), step(0)])
  assert.equal(failure.final.status, "failed")
  assert.deepEqual(failure.seen.at(-1), [1, "applied", null, "surface_failed"])

  const two = resync([first(), step(1), step(3), step(0)])
  assert.equal(two.revision, 2)
  assert.deepEqual(two.seen.at(-2), [3, "applied", null, null]) // not "resynced": revision 2 is still missing
  assert.deepEqual(two.checkpoint, { resyncRequired: true, resyncReason: "revision_gap" })
  assert.equal(resync([first(), step(1), step(3), step(0), step(2)]).revision, 4)
})

test("G5: updates may arrive before the start", () => {
  const result = resync([step(1), step(0), first(), completed("job", 2)])
  assert.equal(result.shown, "2")
  assert.equal(result.final.status, "completed")
  assert.deepEqual(result.seen.slice(0, 3), [
    [0, "resync_required", "inactive_surface", "inactive_surface"],
    [1, "dropped", null, null],
    [2, "resynced", null, "snapshot_reset"],
  ])
  assert.throws(() => resync([step(0)]), { code: "invalid_start" })
})

test("G5: a snapshot drops what is older and applies the rest", () => {
  const result = resync([first(), step(2), step(4), step(5), first(undefined, 4)])
  assert.equal(result.shown, "6")
  assert.deepEqual(result.checkpoint, healthy)
  assert.deepEqual(result.snapshots.map((s) => s.revision), [0, 4, 5, 6])
})

test("G5: a waiting event that cannot apply keeps the last good state and its reason", () => {
  const bad = update("job", 2, [{ op: "remove", nodeId: "missing" }])
  const result = resync([first(), bad, step(3), step(1), step(0), step(2)])
  assert.equal(result.revision, 2)
  assert.deepEqual(result.seen.slice(4), [
    [4, "applied", null, null],
    [3, "applied", null, null],
    [1, "resync_required", "unknown_node", "unknown_node"],
    [5, "dropped", null, null], // after a rejected batch only a start helps
  ])
  assert.deepEqual(result.checkpoint, { resyncRequired: true, resyncReason: "unknown_node" })
  const recovered = resync([first(), bad, step(3), step(1), step(0), first(undefined, 3)])
  assert.equal(recovered.revision, 4)
  assert.deepEqual(recovered.checkpoint, healthy)
})

test("G5: an event that is lost for good keeps the barrier when the gap closes", () => {
  const huge = update("job", 2, [put("p", "x".repeat(2000))])
  const badStart = start("job", [{ id: "bad", type: "chart" }], 5)
  for (const epoch of [undefined, "a"]) {
    const named = (event) => (epoch ? { ...event, data: { ...event.data, epoch } } : event)
    for (const [lost, category, reason] of [
      [{ corrupted: true }, "invalid_event", "revision_gap"],
      [named(huge), "event_too_large", "revision_gap"],
      [named(badStart), "invalid_item", "invalid_item"],
    ]) {
      const events = [first(epoch), step(1, epoch), lost, step(0, epoch)]
      const result = resync(events, { maxBytes: 512 })
      assert.equal(result.seen[2][2], category)
      assert.deepEqual(result.seen.at(-1), [3, "dropped", null, null])
      assert.equal(result.revision, 0)
      assert.deepEqual(result.checkpoint, { resyncRequired: true, resyncReason: reason })
      // The snapshot ends it. Everything that still waits, from before and after the loss, applies.
      const healed = resync([...events, step(4, epoch), step(3, epoch), first(epoch, 3)], { maxBytes: 512 })
      assert.equal(healed.revision, 5)
      assert.equal(healed.checkpoint.resyncRequired, false)
    }
  }
})

test("G5: a start after a waiting failure recovers from it, as it does without a gap", () => {
  for (const epoch of [undefined, "a"]) {
    const straight = resync([first(epoch), step(0, epoch), failed("job", 1, epoch), first(epoch, 1)])
    const gap = resync([first(epoch), failed("job", 1, epoch), first(epoch, 1)])
    for (const result of [straight, gap]) {
      assert.equal(result.final.status, "streaming")
      assert.equal(result.revision, 1)
      assert.deepEqual(result.checkpoint, healthy)
    }
  }
  // A completion still holds, and so does the failure of a run that starts late.
  assert.equal(resync([first(), completed("job", 1), first(undefined, 1)]).final.status, "completed")
  assert.equal(resync([first("a"), failed("job", 0, "b"), first("b")]).final.status, "failed")
  assert.equal(resync([failed("job", 0), first()]).final.status, "failed")
})

test("G5: a barrier from an earlier call still waits for a start", () => {
  const part = resync([first(), step(2)])
  const rest = resync([step(0), step(1)], { initialState: part.final, checkpoint: part.checkpoint })
  assert.equal(rest.revision, 0)
  assert.deepEqual(rest.seen, [[0, "dropped", null, null], [1, "dropped", null, null]])
  assert.deepEqual(rest.checkpoint, part.checkpoint)
})

test("G5: the buffer is bounded, and an event that did not fit keeps the barrier up", () => {
  // 1 opens the gap and 63 more fit. Two do not.
  const waiting = Array.from({ length: 66 }, (_, i) => step(i + 1))
  const result = resync([first(), ...waiting, step(0)])
  assert.equal(result.revision, 65)
  assert.equal(result.seen.filter(([, , category]) => category === "event_too_large").length, 2)
  assert.deepEqual(result.checkpoint, { resyncRequired: true, resyncReason: "revision_gap" })
  const again = resync([first(), ...waiting, step(0), step(65), step(66)])
  assert.equal(again.revision, 67)
  assert.deepEqual(again.checkpoint, healthy)
  // The bytes count too: 9 events of about 500 KB do not fit in 4 MiB.
  const items = Array.from({ length: 125 }, (_, i) => text(`n${i}`, ""))
  const big = (i) => update("job", i, items.map(({ id }) => put(id, "x".repeat(4000))))
  const bytes = resync([start("job", items), ...Array.from({ length: 9 }, (_, i) => big(i + 1)), big(0)])
  assert.equal(bytes.revision, 9)
  assert.equal(bytes.checkpoint.resyncRequired, true)
  // A duplicate of a waiting event takes no room.
  const twice = resync([first(), ...waiting.slice(0, 64), ...waiting.slice(0, 64), step(0)])
  assert.equal(twice.revision, 65)
  assert.deepEqual(twice.checkpoint, healthy)
})

test("G5: an event of the next run that did not fit is not forgotten when that run starts", () => {
  const early = Array.from({ length: 65 }, (_, i) => step(i, "b")) // one too many
  const result = resync([first("a"), ...early, step(0, "a"), first("b")])
  assert.equal(result.shown, "b64")
  assert.deepEqual(result.checkpoint, { resyncRequired: true, resyncReason: "revision_gap", retiredEpochs: ["a"] })
  assert.equal(resync([first("a"), ...early, first("b"), step(64, "b")]).checkpoint.resyncRequired, false)
  // A snapshot of the current run settles everything that waited.
  assert.deepEqual(resync([first("a"), ...early, first("a", 1)]).checkpoint, healthy)
})

/** One valid stream: 1 to 4 surfaces, each with one or two runs, mixed in a random but valid order. */
function makeStream(next) {
  const pick = (n) => Math.floor(next() * n)
  const queues = Array.from({ length: 1 + pick(4) }, (_, s) => {
    const surfaceId = `s${s}`, named = next() < 0.5, queue = []
    for (let r = named ? pick(2) : 1; r < 2; r += 1) {
      const epoch = named ? `run-${r}` : undefined, ids = ["p", "q"]
      queue.push(start(surfaceId, ids.map((id) => text(id, "0")), 0, epoch))
      const count = 9 + pick(20)
      for (let i = 0; i < count; i += 1) {
        const patch = [put(ids[pick(ids.length)], `${r}.${i}`)]
        if (ids.length < 6) { ids.push(`n${i}`); patch.push({ op: "insert", parentId: surfaceId, index: pick(ids.length), node: text(`n${i}`, "new") }) }
        else patch.push({ op: "remove", nodeId: ids.splice(pick(ids.length), 1)[0] })
        queue.push(update(surfaceId, i, patch, epoch))
      }
      const end = next()
      if (end < 0.4) queue.push(completed(surfaceId, count, epoch))
      else if (end < 0.6) queue.push(failed(surfaceId, count, epoch))
    }
    return queue
  })
  const events = []
  while (queues.some((queue) => queue.length)) {
    const queue = queues[pick(queues.length)]
    if (queue.length) events.push(queue.shift())
  }
  return events
}

const shuffle = (events, next) => events
  .map((event, i) => [i + next() * 8, event])
  .sort((a, b) => a[0] - b[0])
  .map(([, event]) => event)

// Streams without an epoch need allowRevisionReset: false to survive a late start.
const tolerant = { conflictPolicy: "resync", allowRevisionReset: false, maxSnapshots: 1 }
const finals = (results) => Object.fromEntries([...results].sort().map(([id, { final }]) => [id, final]))

test("G3 and G5: 2,000 random streams with swaps, duplicates and several surfaces end like the ordered stream", () => {
  const next = random(20261223)
  for (let n = 0; n < 2000; n += 1) {
    const events = makeStream(next)
    const expected = finals(replaySurfaces(events, tolerant))
    // The ordered stream itself is checked against plain apply(). A new run starts from nothing.
    const plain = {}
    for (const event of events) {
      const id = event.data.surfaceId
      plain[id] = apply(event.type === "surface.started" ? undefined : plain[id], event)
    }
    assert.deepEqual(expected, plain)

    const noisy = events.slice()
    for (let d = 0; d < 4; d += 1) {
      const from = Math.floor(next() * events.length)
      noisy.splice(from + Math.floor(next() * (noisy.length - from + 1)), 0, events[from])
    }
    // A duplicate that lands early swaps with its original, which is the same thing.
    const results = replaySurfaces(shuffle(noisy, next), tolerant)
    assert.deepEqual(finals(results), expected, `stream ${n}`)
    for (const { checkpoint } of results.values()) assert.equal(checkpoint.resyncRequired, false, `stream ${n}`)
  }
})

test("G5: after a loss a snapshot closes the gap in 500 random streams", () => {
  const next = random(20261223)
  let gaps = 0
  for (let n = 0; n < 500; n += 1) {
    const events = makeStream(next)
    const expected = replaySurfaces(events, tolerant)
    const updates = events.flatMap((event, i) => (event.type === "surface.updated" ? [i] : []))
    const lost = updates[Math.floor(next() * updates.length)]
    const part = replaySurfaces(shuffle(events.filter((_, i) => i !== lost), next), tolerant)
    const snapshots = []
    for (const [id, { final, checkpoint }] of part) {
      const target = expected.get(id).final
      if (final.revision === target.revision && final.status === target.status && final.epoch === target.epoch) continue
      gaps += 1
      // Nothing that follows the hole is shown, and the result says that something is missing,
      // or the lost event was the last one and only the producer can know.
      if (target.status !== "streaming" || final.revision < target.revision - 1) {
        assert.equal(checkpoint.resyncRequired, true, `stream ${n}`)
      }
      snapshots.push(start(id, target.items, target.revision, target.epoch))
      if (target.status === "completed") snapshots.push(completed(id, target.revision, target.epoch))
      if (target.status === "failed") snapshots.push(failed(id, target.revision, target.epoch))
    }
    const healed = replaySurfaces(snapshots, { ...tolerant, resume: part })
    assert.deepEqual(finals(healed), finals(expected), `stream ${n}`)
  }
  assert.ok(gaps > 250, String(gaps))
})

test("G5: a healthy checkpoint is true in 3,000 random streams with every kind of fault", () => {
  const next = random(20261223), pick = (n) => Math.floor(next() * n)
  const seen = { healthy: 0, barrier: 0, unreadable: 0, badStart: 0, snapshots: 0 }
  for (let n = 0; n < 3000; n += 1) {
    const epoch = n % 3 ? "a" : undefined, count = 3 + pick(10)
    // Revision r always shows r, so each state can be checked alone.
    let events = [first(epoch), ...Array.from({ length: count }, (_, i) => step(i, epoch)), completed("job", count, epoch)]
    events = events.flatMap((event, i) => {
      const fault = i === 0 ? 1 : next()
      if (fault < 0.08) return []
      if (fault < 0.14) return [{ unreadable: i }]
      if (fault < 0.18) return [update("job", i, [put("p", "x".repeat(2000))], epoch)]
      if (fault < 0.24) return [event, start("job", [{ id: "bad", type: "chart" }], pick(count + 1), epoch)]
      if (fault < 0.36) return [event, first(epoch, pick(count + 1))]
      return fault < 0.44 ? [event, event] : [event]
    })
    events = [events[0], ...shuffle(events.slice(1), next)]
    const { final, checkpoint, seen: log } = resync(events, { allowRevisionReset: false, maxBytes: 1024 })
    const message = `stream ${n}: ${JSON.stringify({ events, log, final, checkpoint })}`

    assert.equal(final.items[0].text, `${epoch ?? ""}${final.revision}`, message)
    if (final.status === "completed") assert.equal(final.revision, count, message)
    // An event that nobody can read is lost until the next snapshot.
    const applied = new Map(), lastLoss = { at: -1 }
    log.forEach(([index, outcome, category], at) => {
      const event = events[index]
      const isStart = event.type === "surface.started"
      if (isStart && (outcome === "resynced" || outcome === "applied")) { lastLoss.at = -1; seen.snapshots += 1 }
      if (category === "invalid_event" || category === "event_too_large") { lastLoss.at = at; seen.unreadable += 1 }
      if (category === "invalid_item") { lastLoss.at = at; seen.badStart += 1 }
      applied.set(index, outcome)
    })
    if (lastLoss.at >= 0) assert.equal(checkpoint.resyncRequired, true, message)
    if (checkpoint.resyncRequired) { seen.barrier += 1; continue }
    seen.healthy += 1
    // A healthy named run has everything that arrived. Without a name, a snapshot after a loss
    // may be a new branch, so what was dropped before it stays out.
    if (epoch === undefined) continue
    for (const event of events) {
      if (event.type === "surface.updated" && JSON.stringify(event).length < 1024) assert.ok(event.data.nextRevision <= final.revision, message)
      if (event.type === "surface.completed") assert.equal(final.status, "completed", message)
    }
  }
  for (const [name, times] of Object.entries(seen)) assert.ok(times > 300, `${name}: ${times}`)
})

// ---------------------------------------------------------------------------
// Compact frame
// ---------------------------------------------------------------------------

test("frame: without an epoch the bytes are those of version 1", () => {
  // Written by the encoder of version 0.1.0.
  const golden = '[1,[0,"job",0,{"children":[{"id":"p","type":"text","text":"0"}]}],[1,null,0,[[0,"p",{"id":"p","type":"text","text":"1"}]]],' +
    '[0,"b",3,{"children":[]}],[2,null,3],[3,"job",1,{"code":"upstream","message":"Upstream failed"}]]'
  const events = [first(), step(0), start("b", [], 3), completed("b", 3), failed("job", 1)]
  assert.equal(encodeSurfaceEventBatch(events), golden)
  assert.deepEqual(decodeSurfaceEventBatch(golden), events)
})

test("frame: one epoch makes version 2, and every row round-trips", () => {
  const events = [first(), first("a"), step(0, "a"), completed("job", 1, "a"), failed("b", 1, "z"), completed("b", 1)]
  const wire = encodeSurfaceEventBatch(events)
  assert.match(wire, /^\[2,/)
  assert.deepEqual(decodeSurfaceEventBatch(wire), events)
  const rows = JSON.parse(wire)
  const variant = (change) => { const copy = structuredClone(rows); change(copy); return decodeSurfaceEventBatch(JSON.stringify(copy)) }
  assert.equal(variant((r) => { r[0] = 1 }), null) // version 1 has no epoch
  assert.equal(variant((r) => { r[0] = 3 }), null)
  assert.equal(variant((r) => { r[2][4] = "not valid" }), null)
  assert.equal(variant((r) => { r[2][4] = null }), null)
  assert.equal(variant((r) => { r[2].push("extra") }), null)
  assert.equal(decodeSurfaceEventBatch(JSON.stringify([2, [2, "job", 0]])), null) // a frame without an epoch is version 1
})
