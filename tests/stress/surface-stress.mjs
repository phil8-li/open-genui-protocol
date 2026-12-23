// A real-time soak of the headless session: a bad connection, a busy user and a reload each minute.
// node tests/stress/surface-stress.mjs [--seconds 30] [--rate 200] [--restore 60]
// The last line of the output is the result as JSON. Exit code 1 when a state, a user value or an action is wrong, or the heap grows by more than 2 MB.
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { createSurfaceSession } from "../../dist/surface.js"
import { group, list, random, stream, text } from "../surface-fixtures.mjs"

const option = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? fallback : Number(process.argv[at + 1]) }
const seconds = option("seconds", 30), rate = option("rate", 200), restoreEvery = option("restore", 60)
const next = random(20261223), pick = (n) => Math.floor(next() * n), SURFACES = ["planner", "search", "writer"]
const count = { events: 0, lost: 0, repeated: 0, late: 0, overflow: 0, snapshots: 0, runs: 0, restores: 0, checks: 0, inputs: 0, actions: 0, results: 0 }
let mismatches = 0
const wrong = (what) => { mismatches++; console.error(`MISMATCH ${what}`) }

// ---------------------------------------------------------------- the producer: plain nested arrays, no code of the package

const wire = [] // { at, event }: the transport delivers by time
function transmit(event) {
  count.events++
  if (next() < 0.01) return void count.lost++
  const late = next() < 0.1 ? pick(80) : 0
  if (late) count.late++
  wire.push({ at: performance.now() + late, event: JSON.stringify(event) })
  if (next() < 0.05) {
    count.repeated++
    wire.push({ at: performance.now() + pick(400), event: JSON.stringify(event) })
  }
}
const fields = (id) => list(4, (i) => ({ id: `${id}-f${i}`, type: "field", label: `Field ${i}`, value: "" }))
class Producer {
  constructor(id) {
    this.id = id
    this.run = 0
    this.begin()
  }
  begin() {
    this.run++
    this.revision = 0
    this.serial = 0
    this.groups = list(5, (g) => group(`${this.id}-g${g}`, list(20, () => this.row())))
    this.root = [...this.groups, ...fields(this.id), { id: `${this.id}-go`, type: "button", text: "Go", liveAction: true, action: { name: "go", args: { a: { $input: `${this.id}-f0` }, n: { $bind: "/n" } } } }]
    this.data = { n: 0 }
    this.stream = stream(this.id, `run-${this.run}`)
    transmit(this.start())
  }
  row() { return text(`${this.id}-${this.run}-${this.serial++}`, "row") }
  start() { return this.stream.start(this.root, { data: this.data }, this.revision) }
  step() {
    const from = this.groups[pick(5)], to = this.groups[pick(5)], r = next(), row = from.children[pick(from.children.length)]
    let op
    if (!row || (r < 0.2 && from.children.length < 60)) {
      const node = this.row(), index = pick(from.children.length + 1)
      from.children.splice(index, 0, node)
      op = { op: "insert", parentId: from.id, index, node: { ...node } }
    } else if (r < 0.4) {
      from.children.splice(from.children.indexOf(row), 1)
      op = { op: "remove", nodeId: row.id }
    } else if (r < 0.5) {
      from.children.splice(from.children.indexOf(row), 1)
      const index = pick(to.children.length + 1)
      to.children.splice(index, 0, row)
      op = { op: "move", nodeId: row.id, parentId: to.id, index }
    } else if (r < 0.7 && row.text.length < 200) {
      row.text += " more"
      op = { op: "append", nodeId: row.id, text: " more" }
    } else if (r < 0.75) {
      const field = this.root[5 + pick(4)]
      field.value = `from the producer ${pick(1000)}`
      op = { op: "set", nodeId: field.id, props: { value: field.value } }
    } else if (r < 0.8) {
      this.data = { n: pick(1000) }
      op = { op: "data", path: "/n", value: this.data.n }
    } else {
      row.text = `row ${pick(1e6)}`
      op = { op: "set", nodeId: row.id, props: { text: row.text } }
    }
    transmit(this.stream.update(this.revision++, op))
  }
}

// ---------------------------------------------------------------- the consumer

const typed = new Map(), accepted = new Set(), executed = new Map()
let session
function connect(saved) {
  session = createSurfaceSession({
    gapTimeoutMs: 200, actionTimeoutMs: 1000, limits: { maxActions: 64 },
    onSnapshotNeeded: ({ surfaceId }) => {
      count.snapshots++
      transmit(producers.get(surfaceId).start())
    },
    // The service: one execution for each id. It answers through the stream, and an answer can get lost.
    onAction: (request) => {
      count.actions++
      if (executed.has(request.id) && request.attempt === 1) wrong(`action ${request.id} was sent twice`)
      executed.set(request.id, request)
      if (executed.size > 500) executed.delete(executed.keys().next().value)
      transmit(stream(request.surfaceId).result(request.id, "succeeded"))
    },
  })
  session.subscribe(({ surfaceId, cause }) => {
    if (cause !== "action") return
    count.results++
    // A delivered value may be replaced by the producer. The test stops watching it.
    for (const { status, nodeId } of session.actions(surfaceId)) if (status === "succeeded") accepted.add(nodeId.replace(/go$/, "f0"))
  })
  if (saved) {
    const result = session.restore(JSON.parse(saved))
    if (!result.ok) wrong(`restore: ${result.message}`)
  }
}
const producers = new Map()
connect()
for (const id of SURFACES) producers.set(id, new Producer(id))

function deliver() {
  const now = performance.now(), due = wire.filter(({ at }) => at <= now).sort((a, b) => a.at - b.at)
  if (!due.length) return
  wire.splice(0, wire.length, ...wire.filter(({ at }) => at > now))
  for (const { event } of due) {
    const { outcome, code, message } = session.receive(event)
    // A full buffer is a stated answer: the snapshot replaces what it could not hold.
    if (code === "max_held") count.overflow++
    else if (outcome === "rejected") wrong(`rejected: ${message}`)
  }
}
function user() {
  const view = session.surface(SURFACES[pick(3)])
  if (!view) return
  const id = `${view.id}-f${pick(4)}`
  if (next() < 0.8) {
    const value = `typed ${pick(1e6)}`
    if (!view.setInput(id, value)) return
    typed.set(id, value)
    accepted.delete(id)
    count.inputs++
  } else view.act(`${view.id}-go`)
}
/** Compares every surface that is at the producer's revision. */
function check() {
  let compared = 0
  for (const [id, producer] of producers) {
    const view = session.surface(id), info = view?.info()
    if (!info || info.waiting !== "no" || info.epoch !== `run-${producer.run}` || info.revision !== producer.revision) continue
    compared++
    if (JSON.stringify(view.snapshot().children) !== JSON.stringify(producer.root) || JSON.stringify(view.getData()) !== JSON.stringify(producer.data)) wrong(`${id} at revision ${info.revision}`)
  }
  count.checks += compared
  for (const [id, value] of typed) {
    const view = session.surface(id.replace(/-f\d$/, ""))
    if (!accepted.has(id) && view?.getNode(id)?.input.value !== value) wrong(`the user's value of ${id}`)
  }
  return compared
}
setFlagsFromString("--expose-gc")
const collect = globalThis.gc ?? runInNewContext("gc")
const heap = () => { for (let i = 0; i < 4; i++) collect(); return process.memoryUsage().heapUsed }

// ---------------------------------------------------------------- real time

const began = performance.now(), elapsed = () => (performance.now() - began) / 1000, warmup = Math.min(20, seconds / 3)
let sent = 0, base, lastCheck = 0, lastUser = 0, lastRestore = 0, lastRun = 0, lastReport = 0
while (elapsed() < seconds) {
  await new Promise((resolve) => setTimeout(resolve, 5))
  const now = elapsed()
  for (; sent < now * rate; sent++) producers.get(SURFACES[pick(3)]).step()
  deliver()
  if (now - lastUser > 0.25) { lastUser = now; user() }
  if (now - lastRun > 45) { lastRun = now; count.runs++; producers.get(SURFACES[pick(3)]).begin() }
  if (now - lastRestore > restoreEvery) {
    lastRestore = now
    const saved = JSON.stringify(session.checkpoint())
    session.dispose()
    connect(saved)
    count.restores++
  }
  if (now - lastCheck > 1) { lastCheck = now; check() }
  if (base === undefined && now > warmup) base = heap()
  if (now - lastReport > 60) { lastReport = now; console.log(`${now.toFixed(0)} s  ${JSON.stringify(count)}  mismatches ${mismatches}`) }
}
const ran = elapsed()
// The producer stops. Within a few timeouts every surface must reach its state.
for (let i = 0; i < 100 && (i < 20 || check() < 3); i++) {
  await new Promise((resolve) => setTimeout(resolve, 50))
  deliver()
  // A lost last event leaves no trace in the stream, so a producer repeats the end.
  if (i % 20 === 19) for (const producer of producers.values()) transmit(producer.stream.complete(producer.revision))
}
if (check() < 3) wrong("a surface did not reach the state of its producer")
const heapGrowthMB = Number(((heap() - base) / 2 ** 20).toFixed(3))
console.log(JSON.stringify({ seconds: Math.round(ran), mismatches, heapGrowthMB, node: process.version, ...count,
  input: `${rate} events each second to 3 surfaces in one session; 1% lost, 5% repeated, 10% late; a user every 0.25 s; restore every ${restoreEvery} s; seed 20261223` }))
session.dispose()
process.exitCode = mismatches || heapGrowthMB > 2 ? 1 : 0
