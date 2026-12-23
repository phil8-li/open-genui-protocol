// Per-operation latency, not throughput. Run `node bench-latency.mjs [grouped|flat]`.
import assert from "node:assert/strict"
import { patchTree, createTreeSession } from "./dist/tree.js"
import { parseSurfaceEvent } from "./dist/events.js"

const nodes = 10_000
const options = { maxNodes: nodes, maxPatches: 1 }
const leaf = (id, text = "original") => ({ type: "text", id, text })
const list = (count, make) => Array.from({ length: count }, (_, i) => make(i))
const shapes = {
  grouped: list(100, i => ({ id: `g${i}`, type: "group", children: list(99, j => leaf(`${i}:${j}`)) })),
  flat: list(nodes, i => leaf(`n${i}`)),
}
function summary(ms) {
  const sorted = ms.toSorted((a, b) => a - b)
  const p = n => +sorted[Math.ceil(n * ms.length / 100) - 1].toFixed(6)
  return { p50: p(50), p95: p(95), p99: p(99), max: p(100), total: +ms.reduce((a, b) => a + b).toFixed(3) }
}
function measure(shape, mode, count, setup) {
  const warmup = mode.startsWith("writable") ? 50 : 1000
  const warm = setup()
  for (let i = 0; i < warmup; i++) warm(i)
  const samples = [], rounds = [], setupMs = []
  let peakHeapBytes = 0
  for (let r = 0; r < 5; r++) {
    const start = performance.now()
    const run = setup()
    setupMs.push(performance.now() - start)
    const times = []
    for (let i = 0; i < count; i++) {
      times.push(run(i))
      if (i % 32 === 0 || i === count - 1) peakHeapBytes = Math.max(peakHeapBytes, process.memoryUsage().heapUsed)
    }
    rounds.push(summary(times))
    samples.push(...times)
  }
  // Five setup observations are too few to estimate tail percentiles.
  const setupMedianMs = setupMs.sort((a, b) => a - b)[2]
  console.log(JSON.stringify({ node: process.version, shape, mode, warmup, count, rounds, ms: summary(samples),
    setupMedianMs, peakHeapBytes, processMaxRssKiB: process.resourceUsage().maxRSS }))
}
for (const shape of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(shapes)) {
  const root = { id: "r", children: shapes[shape] }
  const grouped = shape === "grouped"
  const at = (snapshot, i) => grouped ? snapshot.children[i % 100].children[i % 99] : snapshot.children[i]
  const batches = list(nodes, i => {
    const id = at(root, i).id
    return [{ op: "replace", nodeId: id, node: leaf(id, String(i)) }]
  })
  if (grouped) {
    const events = batches.map((patch, i) => ({ type: "surface.updated", data: {
      surfaceId: "r", baseRevision: i, nextRevision: i + 1, patch,
    } }))
    measure("event", "parseSurfaceEvent", nodes, () => i => {
      const start = performance.now()
      const result = parseSurfaceEvent(events[i])
      const elapsed = performance.now() - start
      assert.equal(result.data.nextRevision, i + 1)
      return elapsed
    })
  }
  for (const mode of ["session", "immutable", "writable+validator", "writable"]) {
    const config = { ...options, immutable: mode === "immutable" }
    if (mode === "writable+validator") config.validateNode = node => node.type === "text" || node.type === "group"
    measure(shape, mode, config.validateNode ? 100 : nodes, () => {
      const session = mode === "session" ? createTreeSession(root, options) : null
      if (mode === "session") assert.equal(session.size, nodes)
      let snapshot = mode === "immutable" ? patchTree(root, [], config) : root
      return i => {
        const start = performance.now()
        snapshot = session ? session.apply(batches[i]) : patchTree(snapshot, batches[i], config)
        const elapsed = performance.now() - start
        assert.equal(at(snapshot, i).text, String(i))
        assert.equal(at(root, i).text, "original")
        return elapsed
      }
    })
  }
}
