// Version 0.4.0 keeps the behaviour of 0.3.0 and does less work for it. CI machines are shared, so the checks look at growth and at ratios
// that are measured in turn, never at milliseconds.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import test from "node:test"
import * as now from "../dist/surface.js"
import { group, list, open, random, stream, text } from "./surface-fixtures.mjs"

const root = fileURLToPath(new URL("..", import.meta.url)), BASE = "4c22d90"
const urls = new Map()
/** The built files of 0.3.0 from Git, as data URLs. A shallow clone does not have them. */
function oldUrl(name) {
  if (!urls.has(name)) {
    const source = execFileSync("git", ["show", `${BASE}:dist/${name}.js`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 26 })
      .replace(/from "\.\/([\w-]+)\.js"/g, (_, next) => `from ${JSON.stringify(oldUrl(next))}`)
    urls.set(name, `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`)
  }
  return urls.get(name)
}
const loadOld = async (t) => {
  try { return await import(oldUrl("surface")) } catch { t.skip("the checkout has no history"); return undefined }
}
const { start, update, complete } = stream()

// ---------------------------------------------------------------- what leaves the session is frozen

const thaw = (value, path = "", seen = new Set()) => {
  if (typeof value !== "object" || value === null || seen.has(value)) return []
  seen.add(value)
  return [...(Object.isFrozen(value) ? [] : [path]), ...Object.entries(value).flatMap(([key, inner]) => thaw(inner, `${path}/${key}`, seen))]
}
test("everything that a reader gets is frozen at every depth", () => {
  const { session, view, send, changes } = open([
    { id: "r", type: "row", cells: { k: { deep: [1, { x: 1 }] }, b: { $bind: "/a" }, s: { $state: "rows" } }, extra: { n: [{}] } }, group("g", [text("t")], { meta: { list: [1, [2]] } }),
    { id: "f", type: "field", label: "F", options: [{ value: "a", label: "A" }] }, { id: "u", type: "alien", fallback: { type: "row", cells: { q: [[1]] } } },
    { id: "b", type: "button", text: "Go", liveAction: true, action: { name: "go", args: { v: { deep: [{}] }, w: { $bind: "/a" }, f: { $input: "f" } } } },
    { id: "bound", type: "row", cells: { $bind: "/cells" } }, { id: "plain", type: "metric", label: "M", value: { $bind: "/a/b" } },
  ], {}, { data: { a: { b: [1, { c: {} }] }, cells: { z: { y: [] } } }, state: { rows: [{ a: 1 }] }, requires: ["text"] })
  const check = () => {
    for (const { id } of view.snapshot().children) assert.deepEqual(thaw(view.getNode(id)), [], id)
    for (const [name, value] of Object.entries({ data: view.getData(), inner: view.getData("/a/b"), snapshot: view.snapshot(), ids: view.getChildIds("g"), inputs: view.inputs(), info: view.info(), state: session.getState("s"),
      root: session.checkpoint().surfaces[0].root, actions: session.actions() })) assert.deepEqual(thaw(value), [], name)
    for (const change of changes) assert.deepEqual(thaw(change), [])
  }
  check()
  send({ op: "set", nodeId: "r", props: { cells: { k: { deep: [1, { x: 2 }] }, n: [[]] } } }, { op: "data", path: "/a/b/1/c", value: { d: [{}] } }, { op: "data", path: "/cells", value: { p: [{}] } }, { op: "state", name: "rows", value: [{ a: [2] }] })
  check()
  send({ op: "data", path: "/a/b/-", value: [{ e: 1 }] }, { op: "replace", nodeId: "g", node: group("g", [text("t2")], { meta: { list: [{}] } }) }, { op: "insert", parentId: "g", node: { id: "late", type: "row", cells: { a: [{}] } } })
  check()
  assert.ok(view.act("b").ok)
  view.setInput("f", "a")
  check()
  const read = now.readProtocolEvent({ ...start([{ id: "x", type: "row", cells: { a: [{}] } }], { data: { a: [[]] } }), meta: { source: "a" } })
  assert.deepEqual(thaw(read.event), [])
  const other = now.createSurfaceSession()
  assert.ok(other.restore(JSON.parse(JSON.stringify(session.checkpoint()))).ok)
  assert.deepEqual([thaw(other.surface("s").snapshot()), thaw(other.surface("s").getNode("r"))], [[], []])
})

// ---------------------------------------------------------------- the same answers as 0.3.0

test("100,000 random operations of every kind give the same nodes, changes, results and data as 0.3.0", async (t) => {
  const old = await loadOld(t)
  if (!old) return
  const total = Number(process.env.SURFACE_RANDOM_OPS ?? 100_000)
  for (const inputRetention of ["scope", "visible"]) {
    const next = random(inputRetention === "scope" ? 41 : 42), pick = (n) => Math.floor(next() * n)
    const make = (lib) => {
      const changes = [], traces = [], session = lib.createSurfaceSession({ inputRetention, onAction: () => ({ status: "succeeded" }), onTrace: ({ at, ...entry }) => traces.push(entry), clock: { now: () => 1, schedule: () => () => {} } })
      session.subscribe((change) => changes.push(change))
      return { session, changes, traces }
    }
    const sides = [make(old), make(now)]
    const paths = ["/a", "/b", "/list/0", "/list/2/x", "/o/k", "/o", "/list", "/none", ""], value = () => [pick(4), `${pick(4)}`, `t${pick(4)}`, null, true, { k: pick(3) }, [pick(2), pick(2), { x: pick(3) }]][pick(7)]
    let serial = 0, revision = 0, done = 0
    const bind = () => next() < 0.45 ? { $bind: paths[pick(8)] } : `v${pick(5)}`
    const node = (depth = 0) => {
      const id = `x${serial++}`
      return [
        () => ({ id, type: "text", text: bind(), ...(next() < 0.2 ? { tone: bind() } : {}), ...(next() < 0.1 ? { hidden: bind() } : {}) }),
        () => ({ id, type: "text", text: bind() }), () => ({ id, type: "heading", text: bind(), level: next() < 0.3 ? { $bind: "/a" } : 2 }),
        () => ({ id, type: "row", cells: next() < 0.3 ? { $bind: "/o" } : { a: bind(), b: bind(), c: 1 } }),
        () => ({ id, type: "field", label: "F", value: bind(), kind: ["text", "number"][pick(2)], ...(next() < 0.3 ? { required: true } : {}) }),
        () => ({ id, type: "checkbox", label: "C", checked: next() < 0.5 ? { $bind: "/b" } : next() < 0.5 }),
        () => ({ id, type: "button", text: bind(), ...(next() < 0.5 ? { liveAction: true } : {}), action: { name: "go", args: { d: bind(), i: { $input: `x${pick(serial)}` } } } }),
        () => ({ id, type: "alien", title: bind(), ...(next() < 0.5 && depth < 3 ? { children: list(pick(3), () => node(depth + 1)) } : {}) }),
        () => ({ id, type: "group", ...(next() < 0.3 ? { title: bind() } : {}), ...(next() < 0.15 ? { hidden: next() < 0.5 } : {}), children: depth < 3 ? list(pick(4), () => node(depth + 1)) : [] }),
        () => ({ id, type: "table", label: "T", columns: [{ key: "a", label: "A" }], selected: `x${pick(serial)}`, children: list(pick(3), () => ({ id: `x${serial++}`, type: "row", cells: { a: bind() } })) }),
      ][pick(10)]()
    }
    const both = (run) => {
      const [a, b] = sides.map(({ session, changes, traces }) => { changes.length = traces.length = 0; const result = run(session, session.surface("s")); return { result: result?.action ? { ok: true, state: result.action.name } : result, changes: [...changes], traces: [...traces] } })
      // The order of `updated` has no meaning. Every node is read after each step, because 0.3.0 also lists a node that nobody read when
      // only its raw value differs.
      for (const side of [a, b]) {
        side.changes = side.changes.map((change) => ({ ...change, updated: [...change.updated].sort() }))
        side.traces = side.traces.map((entry) => entry.ids ? { ...entry, ids: [...entry.ids].sort() } : entry)
      }
      assert.deepEqual(b, a)
      return a.result
    }
    const readAll = () => {
      const [a, b] = sides.map(({ session }) => { const view = session.surface("s"), ids = [], visit = (id) => { ids.push(id); view.getChildIds(id).forEach(visit) }; view.getChildIds("s").forEach(visit); return ids.map((id) => view.getNode(id)) })
      assert.deepEqual(b, a)
      return b
    }
    const first = list(12, () => node())
    both((session) => session.receive(start(first, { data: { a: 1, b: "2", list: [1, 2, { x: 1 }], o: { k: "z" } } })))
    let nodes = readAll()
    while (done < total / 2) {
      if (next() < 0.03) {
        serial += 1000
        const event = start(list(12, () => node()), { data: { a: pick(3), o: { k: 1 }, list: [] } }, ++revision)
        both((session) => session.receive(event))
        nodes = readAll()
      }
      const patch = list(1 + pick(5), () => {
        const { id } = nodes[pick(nodes.length)] ?? { id: "s" }, containers = ["s", ...nodes.filter(({ type }) => type === "group" || type === "table").map((one) => one.id)], parentId = containers[pick(containers.length)], r = next()
        done++
        if (r < (nodes.length > 60 ? 0.1 : 0.3)) return { op: "insert", parentId, ...(next() < 0.7 ? { index: pick(3) } : {}), node: node() }
        if (r < 0.4) return { op: "remove", nodeId: id }
        if (r < 0.5) return { op: "move", nodeId: id, parentId, ...(next() < 0.5 ? { index: pick(3) } : {}) }
        if (r < 0.7) return { op: "data", path: paths[pick(9)], ...(next() < 0.9 ? { value: value() } : {}) }
        if (r < 0.85) return { op: "set", nodeId: id, props: { [["text", "title", "label", "value", "hidden", "extra"][pick(6)]]: next() < 0.3 ? bind() : value() }, ...(next() < 0.2 ? { unset: ["tone"] } : {}) }
        if (r < 0.93) return { op: "append", nodeId: id, text: "+" }
        return { op: "replace", nodeId: id, node: { ...node(), id } }
      })
      const result = both((session) => session.receive(update(revision, ...patch)))
      if (result.outcome === "applied") revision++
      // A rejected event asks for a snapshot, which changes nothing here.
      if (next() < 0.1) both((session) => session.receive(complete(revision)))
      nodes = readAll()
      for (let i = pick(3); i; i--) {
        const { id, type } = nodes[pick(nodes.length)] ?? { id: "none" }, input = type === "checkbox" ? next() < 0.5 : `${pick(4)}`, r = next()
        both((_, view) => r < 0.6 ? view.setInput(id, input) : r < 0.8 ? view.act(id) : r < 0.9 ? view.clearInput(id) : view.resolveConflict(id, "mine"))
      }
      if (next() < 0.05) {
        const [a, b] = sides.map(({ session }) => session.checkpoint().surfaces)
        assert.deepEqual(b, a)
      }
      nodes = readAll()
    }
    assert.ok(revision > total / 100)
  }
})

// ---------------------------------------------------------------- less work

/** `make(lib)` prepares one round and returns the timed part. Old and new in turn, and one of three tries has to reach the ratio. */
function atLeast(ratio, old, make, rounds = 9) {
  let best = 0
  for (let attempt = 0; attempt < 3 && best < ratio; attempt++) {
    const times = [[], []]
    for (let i = -3; i < rounds; i++) for (const [side, lib] of [old, now].entries()) {
      const run = make(lib), from = performance.now()
      run()
      if (i >= 0) times[side].push(performance.now() - from)
    }
    const [before, after] = times.map((all) => all.sort((a, b) => a - b)[rounds >> 1])
    best = Math.max(best, before / after)
  }
  assert.ok(best >= ratio, `${best.toFixed(1)}x, and at least ${ratio}x is needed`)
}
const opened = (lib, children, extra, options) => { const session = lib.createSurfaceSession(options); assert.equal(session.receive(start(children, extra)).outcome, "applied"); return session }
const readAll = (session) => { const view = session.surface("s"); for (const id of view.getChildIds("s")) view.getNode(id) }

test("256 inserts at the front of a wide list, one value with 1,000 readers, and events beside 1,000 buttons reach half of their gate", async (t) => {
  const old = await loadOld(t)
  if (!old) return
  const inserts = JSON.stringify(update(0, ...list(256, (i) => ({ op: "insert", parentId: "s", index: 0, node: text(`new${i}`) })))), wide = list(9744, (i) => text(`n${i}`))
  atLeast(5, old, (lib) => { const session = opened(lib, wide); return () => assert.equal(session.receive(inserts).outcome, "applied") })
  const readers = list(1000, (i) => text(`n${i}`, { $bind: "/total" })), writes = list(20, (i) => JSON.stringify(update(i, { op: "data", path: "/total", value: i + 1 })))
  atLeast(5, old, (lib) => { const session = opened(lib, readers, { data: { total: 0 } }); readAll(session); return () => writes.forEach((event) => assert.equal(session.receive(event).outcome, "applied")) })
  const buttons = [text("t"), ...list(1000, (i) => ({ id: `b${i}`, type: "button", text: "Go", action: { name: "go", args: { i } } }))], sets = list(20, (i) => JSON.stringify(update(i, { op: "set", nodeId: "t", props: { text: `v${i}` } })))
  atLeast(25, old, (lib) => { const session = opened(lib, buttons, {}, { onAction() {}, inputRetention: "visible" }); readAll(session); return () => sets.forEach((event) => assert.equal(session.receive(event).outcome, "applied")) })
})

test("the cost of a stream follows its length, with and without expressions", async () => {
  const { createStreamCompiler } = await import("../dist/compile.js")
  const section = (i) => `## Option ${i}\n\nParagraph ${i} explains **the choice** and costs \${n + ${i}} in all.\n\n<row>\n<metric label="Price" value={n * ${i}} />\n<button action="choose" args={{ option: ${i} }}>Choose</button>\n</row>\n\n`
  const run = (count) => {
    const source = `<state n={1} />\n${list(count, section).join("")}`, session = now.createSurfaceSession(), compiler = createStreamCompiler()
    compiler.pipe(session)
    const from = performance.now()
    for (let i = 0; i < source.length; i += 12) compiler.write(source.slice(i, i + 12))
    compiler.end()
    assert.equal(session.surface("answer").size, count * 5)
    return performance.now() - from
  }
  run(100)
  let best = Infinity
  for (let attempt = 0; attempt < 8 && best > 2.6; attempt++) best = Math.min(best, Math.min(...list(3, () => run(160))) / Math.min(...list(3, () => run(80))))
  assert.ok(best <= 2.6, `twice the text took ${best.toFixed(1)} times as long`)
})

test("a change costs the same beside 1,000 and beside 8,000 nodes", () => {
  const run = (count) => {
    const session = opened(now, [text("t"), ...list(count, (i) => text(`n${i}`))]), events = list(400, (i) => JSON.stringify(update(i, { op: "append", nodeId: "t", text: "x" })))
    readAll(session)
    const from = performance.now()
    for (const event of events) session.receive(event)
    return performance.now() - from
  }
  run(1000)
  let best = Infinity
  for (let attempt = 0; attempt < 8 && best > 2; attempt++) best = Math.min(best, Math.min(...list(3, () => run(8000))) / Math.min(...list(3, () => run(1000))))
  assert.ok(best <= 2, `${best.toFixed(1)} times as long`)
})
