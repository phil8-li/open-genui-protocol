// Usage: node bench.mjs [path-to-baseline-checkout]
// Without an argument load the exact pre-change dist directly from Git.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { createSyntheticDom } from "./fixtures/dom.mjs"
import * as after from "./dist/index.js"
import * as tree from "./dist/tree.js"

const baseline = "a27f9263359d9800c2e5f666d5db36d84318ad2e"
function moduleUrl(name) {
  if (process.argv[2]) return pathToFileURL(resolve(process.argv[2], `dist/${name}.js`)).href
  let source = execFileSync("git", ["show", `${baseline}:dist/${name}.js`], { encoding: "utf8" })
  if (name !== "events") source = source.replaceAll('"./events.js"', JSON.stringify(moduleUrl("events")))
  return "data:text/javascript;base64," + Buffer.from(source).toString("base64")
}
const before = await import(moduleUrl("index"))
const oldTree = await import(moduleUrl("tree"))
console.log(`Node ${process.version}; baseline ${process.argv[2] ?? baseline}; median wall times (ms)`)
function measure(fn, rounds = 5) {
  const samples = []
  for (let i = 0; i < rounds; i++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  return samples.sort((a, b) => a - b)[rounds >> 1]
}
function report(label, oldMs, newMs) {
  console.log(`${label}: ${oldMs.toFixed(3)} -> ${newMs.toFixed(3)} ms (${(oldMs / newMs).toFixed(2)}x)`)
}

// Exactly 10,000 nodes, excluding the root. All timings include initial indexing.
const root = { id: "r", children: Array.from({ length: 100 }, (_, group) => ({
  id: `g${group}`, type: "group", children: Array.from({ length: 99 }, (_, i) => ({
    type: "text", id: `${group}:${i}`, text: "original",
  })),
})) }
const batches = Array.from({ length: 200 }, (_, i) => {
  const id = `${i % 100}:${i % 99}`
  return [{ op: "replace", nodeId: id, node: { type: "text", id, text: `${i}` } }]
})
function patch(api, persistent, immutable = false) {
  let snapshot = root
  const session = persistent ? api.createTreeSession(root) : null
  for (let i = 0; i < batches.length; i++) {
    snapshot = persistent ? session.apply(batches[i]) : api.patchTree(snapshot, batches[i], immutable ? { immutable: true } : undefined)
    assert.equal(snapshot.children[i % 100].children[i % 99].text, `${i}`)
  }
  return snapshot
}
const expected = patch(oldTree, false)
assert.deepEqual(patch(tree, false), expected)
assert.deepEqual(patch(tree, false, true), expected)
assert.deepEqual(patch(tree, true), expected)
const original = measure(() => patch(oldTree, false), 3)
report("200 patches, stateless writable default", original, measure(() => patch(tree, false), 3))
report("200 patches, stateless immutable opt-in", original, measure(() => patch(tree, false, true)))
report("200 patches, session", original, measure(() => patch(tree, true)))

const start = { type: "surface.started", data: { surfaceId: "shop", revision: 0, root: { children: [
  { id: "note", type: "field", label: "Note" },
  ...Array.from({ length: 126 }, (_, i) => ({ type: "text", id: `label${i}`, text: `Label ${i}` })),
  { id: "price", type: "text", text: "$0" },
] } } }
const events = Array.from({ length: 1000 }, (_, i) => ({ type: "surface.updated", data: {
  surfaceId: "shop", baseRevision: i, nextRevision: i + 1,
  patch: [{ op: "replace", nodeId: "price", node: { type: "text", id: "price", text: `$${i+1}` } }],
} }))
function render(api, states) {
  const { doc, root } = createSyntheticDom()
  const options = { drafts: new Map() }
  let state = states ? states[0] : api.apply(undefined, start)
  api.renderKeyed(root, state, options)
  const input = root.children[0].children[1]
  input.focus()
  input.value = "Draft"
  input.dispatchEvent("input")
  for (let i = 0; i < events.length; i++) {
    state = states ? states[i+1] : api.apply(state, events[i])
    api.renderKeyed(root, state, options)
  }
  assert.equal(input, doc.activeElement)
  assert.equal(input.value, "Draft")
  assert.equal(options.drafts.get("note"), "Draft")
  assert.equal(root.children[127].textContent, "$1000")
}
function parse(api) {
  let sum = 0
  for (let i = 0; i < 50; i++) for (const event of events) sum += api.parseSurfaceEvent(event).data.nextRevision
  assert.equal(sum, 50 * 500500)
}
const oldStates = before.replay([start, ...events]).snapshots
const newStates = after.replay([start, ...events]).snapshots
assert.deepEqual(oldStates.at(-1), newStates.at(-1))
for (const api of [before, after]) { render(api); parse(api) }
render(before, oldStates); render(after, newStates)
report("1,000 apply + keyed renders (128 items)", measure(() => render(before)), measure(() => render(after)))
report("1,000 keyed renders alone", measure(() => render(before, oldStates)), measure(() => render(after, newStates)))
report("50,000 parseSurfaceEvent", measure(() => parse(before)), measure(() => parse(after)))
const batch = after.encodeSurfaceEventBatch(events)
assert.deepEqual(after.decodeSurfaceEventBatch(batch), events)
console.log(`1,000 updates: ${Buffer.byteLength(JSON.stringify(events))} JSON bytes -> ${Buffer.byteLength(batch)} framed bytes`)

// Optional sustained-load measurement, after full collections on each side.
// The working set intentionally retains the ring; this is not a peak RSS test.
if (global.gc) {
  const history = after.createHistoryBuffer({ maxSnapshots: 32 })
  const data = { surfaceId: "shop", revision: 0, root: { children: [start.data.root.children.at(-1)] } }
  let state = after.apply(undefined, { type: "surface.started", data })
  global.gc()
  const heap = process.memoryUsage().heapUsed
  let bytes = 0
  while (bytes < 50 * 1024 * 1024) {
    const baseRevision = state.revision
    const text = `${baseRevision}`.padEnd(4096, "x")
    const patch = [{ op: "replace", nodeId: "price", node: { id: "price", type: "text", text } }]
    const event = { type: "surface.updated", data: { surfaceId: "shop", baseRevision, nextRevision: baseRevision + 1, patch } }
    bytes += Buffer.byteLength(JSON.stringify(event))
    state = after.apply(state, event)
    history.push(state)
  }
  global.gc()
  const growth = process.memoryUsage().heapUsed - heap
  assert.equal(history.size, 32)
  assert.equal(history.current(), state)
  console.log(`${bytes} JSON bytes, ${state.revision} revisions, ${history.size} retained: post-GC heap delta ${growth} bytes`)
}
