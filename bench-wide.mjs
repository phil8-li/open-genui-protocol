// Main-thread CPU time of updates in a list with 10,000 siblings, at the default limits. Run: node bench-wide.mjs [checkout]
// Give another built checkout to compare, for example one of version 0.1.0. A path that it does not have is left out.
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const checkout = resolve(process.argv[2] ?? import.meta.dirname)
const load = (name) => import(pathToFileURL(join(checkout, "dist", `${name}.js`)).href)
const { createTreeSession } = await load("tree")
const surface = existsSync(join(checkout, "dist/surface.js")) ? await load("surface") : undefined

const WIDTH = 10_000, OPS = 256
const leaf = (id, text = "row") => ({ id, type: "text", text })
const list = (count, make) => Array.from({ length: count }, (_, i) => make(i))
const inserts = list(OPS, (i) => ({ op: "insert", parentId: "root", index: 0, node: leaf(`new${i}`) }))
// The clock of the main thread leaves out other processes. Node.js 22 has only the clock of the whole process.
const cpu = () => { const { user, system } = (process.threadCpuUsage ?? process.cpuUsage).call(process); return (user + system) / 1000 }

function measure(name, warmup, rounds, setup) {
  const samples = []
  for (let i = -warmup; i < rounds; i++) {
    const run = setup(i + warmup), start = cpu()
    if (!run()) throw Error(`${name}: refused`)
    if (i >= 0) samples.push(cpu() - start)
  }
  const at = (p) => samples[Math.ceil(p * samples.length) - 1].toFixed(3)
  samples.sort((a, b) => a - b)
  console.log(`${name}: p50 ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${at(1)} ms, n ${rounds}`)
}

console.log(`Node ${process.version}, ${checkout}`)
measure(`./tree, one batch of ${OPS} inserts at the front`, 3, 30, () => {
  const session = createTreeSession({ id: "root", children: list(WIDTH - OPS, (i) => leaf(`n${i}`)) })
  return () => session.apply(inserts)
})
if (surface) {
  const open = (count) => {
    const session = surface.createSurfaceSession()
    session.receive({ v: 2, type: "surface.started", data: { surfaceId: "root", revision: 0, root: { children: list(count, (i) => leaf(`n${i}`)) } } })
    return session
  }
  const update = (revision, patch) => JSON.stringify({ v: 2, type: "surface.updated", data: { surfaceId: "root", baseRevision: revision, nextRevision: revision + 1, patch } })
  const applied = (session, event) => () => session.receive(event).outcome === "applied"
  measure(`./surface, one event with ${OPS} inserts at the front`, 3, 30, () => applied(open(WIDTH - OPS), update(0, inserts)))
  const session = open(WIDTH)
  // One event is close to the step of the clock, so a sample is 100 events.
  measure("./surface, 100 events that each change one text", 10, 50, (round) => {
    const events = list(100, (i) => update(round * 100 + i, [{ op: "set", nodeId: `n${(round * 7919 + i * 101) % WIDTH}`, props: { text: `v${round}` } }]))
    return () => events.every((event) => session.receive(event).outcome === "applied")
  })
}
