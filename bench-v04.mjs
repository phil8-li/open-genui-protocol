// Version 0.3.0 against this checkout, in one process, in turn. CPU time of the main thread, median and p95.
// Run: node bench-v04.mjs [checkout of 0.3.0] [--json file] [--browser]. Without a checkout the built files of 0.3.0 come from Git (4c22d90).
// It fails when a primary path is below its gate, or when both sides do not end with the same result.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { cpus } from "node:os"
import { resolve } from "node:path"
import { gzipSync } from "node:zlib"

const BASE = "4c22d90", args = process.argv.slice(2), at = args.indexOf("--json"), json = at < 0 ? undefined : args[at + 1]
const checkout = args.find((arg, i) => !arg.startsWith("--") && (at < 0 || i !== at + 1))
const readOld = (name) => checkout ? readFileSync(resolve(checkout, `dist/${name}.js`), "utf8") : execFileSync("git", ["show", `${BASE}:dist/${name}.js`], { cwd: import.meta.dirname, encoding: "utf8", maxBuffer: 1 << 26 })
const readNew = (name) => readFileSync(resolve(import.meta.dirname, `dist/${name}.js`), "utf8")
const urls = new Map()
/** Both sides are loaded in the same way, so neither gets another kind of module. */
function moduleUrl(read, side, name) {
  const key = `${side} ${name}`
  if (!urls.has(key)) {
    const source = read(name).replace(/from "\.\/([\w-]+)\.js"/g, (_, next) => `from ${JSON.stringify(moduleUrl(read, side, next))}`)
    urls.set(key, `data:text/javascript;base64,${Buffer.from(`${source}\n//# sourceURL=${name}-${side}.js`).toString("base64")}`)
  }
  return urls.get(key)
}
const load = async (read, side, names) => Object.assign({}, ...await Promise.all(names.map((name) => import(moduleUrl(read, side, name)))))
const before = await load(readOld, "0.3.0", ["surface"]), after = await load(readNew, "now", ["surface", "protocol", "compile"])
const list = (n, make) => Array.from({ length: n }, (_, i) => make(i))
const cpu = () => { const { user, system } = (process.threadCpuUsage ?? process.cpuUsage).call(process); return (user + system) / 1000 }
const mid = (samples, p = 0.5) => +samples.toSorted((a, b) => a - b)[Math.ceil(p * samples.length) - 1].toFixed(4)

const results = [], failures = []
/** `make(lib)` prepares one round and returns the timed part, which returns true when its result is right. */
function compare(id, name, { gate, group, warmup = 10, rounds = 40, note }, makeOld, makeNew = makeOld) {
  const times = [[], []]
  for (let i = -warmup; i < rounds; i++) for (const side of i % 2 ? [0, 1] : [1, 0]) {
    const run = side ? makeNew(after) : makeOld(before), start = cpu()
    const right = run()
    const ms = cpu() - start
    if (!right) throw Error(`${id}: wrong result on the ${side ? "new" : "old"} side`)
    if (i >= 0) times[side].push(ms)
  }
  add({ id, name, group, gate, unit: "CPU ms", old: mid(times[0]), oldP95: mid(times[0], 0.95), now: mid(times[1]), nowP95: mid(times[1], 0.95), n: rounds, note })
}
function add(row) {
  row.speedup = +(row.old / row.now).toFixed(1)
  row.pass = row.speedup >= row.gate
  results.push(row)
  if (!row.pass) failures.push(`${row.id}: ${row.speedup}x is below ${row.gate}x`)
  console.log(`${row.pass ? "pass" : "FAIL"} ${row.id} ${row.name}\n       ${row.old} -> ${row.now} ms (p95 ${row.oldP95} -> ${row.nowP95}), ${row.speedup}x, gate ${row.gate}x, n ${row.n}${row.note ? `\n       ${row.note}` : ""}`)
}

// ---------------------------------------------------------------- builders

const leaf = (id, text = "row") => ({ id, type: "text", text })
const started = (children, data, revision = 0) => ({ v: 2, type: "surface.started", data: { surfaceId: "root", revision, root: { children, ...(data === undefined ? {} : { data }) } } })
const updated = (revision, patch) => ({ v: 2, type: "surface.updated", data: { surfaceId: "root", baseRevision: revision, nextRevision: revision + 1, patch } })
const ok = (result) => result.outcome === "applied"
const open = (lib, children, data, options) => { const session = lib.createSurfaceSession(options); assert.ok(ok(session.receive(started(children, data)))); return session }
/** What a renderer does: read each node that a change names. */
const follow = (session) => session.subscribe((change) => { const view = session.surface(change.surfaceId); for (const id of change.updated) view.getNode(id); for (const id of change.placed) view.getNode(id) })
const readOnce = (session) => { const view = session.surface("root"); for (const id of view.getChildIds("root")) view.getNode(id) }
/** The form in which `./compile` hands its events to a session in the same page. */
const own = (event) => new after.OwnedEvent(event, 256)

/** Prose, headings, numbers and buttons, as a model writes them. */
function answerText(sections) {
  return Array.from({ length: sections }, (_, i) => `## Option ${i}\n\nParagraph ${i} explains the choice in **two** short sentences. It names the trade-off and what to do next.\n\n<row>\n<metric label="Price" value="$${i}20" />\n<metric label="Rating" value="${i % 5}.4" />\n<button action="choose" args={{ option: ${i} }}>Choose</button>\n</row>\n\n`).join("")
}
/** The same words and buttons as HTML, without styles and without behavior. */
const htmlOf = (text) => text.replace(/<metric label="(.*?)" value="(.*?)" \/>/g, "<p>$1 $2</p>").replaceAll("<row>", '<div class="row">').replaceAll("</row>", "</div>").replace(/<button .*?}}>/g, "<button>").replace(/^## (.*)$/gm, "<h2>$1</h2>").replace(/^(Paragraph.*)$/gm, "<p>$1</p>")
/** What a host of 0.3.0 can do with such a text: read all of it again, and close what is open. */
function rereadAnswer(text) {
  const made = [], stack = [made]
  let n = 0
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    let m
    if ((m = /^(#{1,6}) (.*)$/.exec(line))) stack.at(-1).push({ id: `x${n++}`, type: "heading", level: m[1].length, text: m[2] })
    else if (/^<row>/.test(line)) { const node = { id: `x${n++}`, type: "group", layout: "row", children: [] }; stack.at(-1).push(node); stack.push(node.children) }
    else if (/^<\/row>/.test(line)) { if (stack.length > 1) stack.pop() }
    else if ((m = /^<metric label="([^"]*)" value="([^"]*)" \/>/.exec(line))) stack.at(-1).push({ id: `x${n++}`, type: "text", text: `${m[1]} ${m[2]}` })
    else if ((m = /^<button[^>]*>([^<]*)/.exec(line))) stack.at(-1).push({ id: `x${n++}`, type: "button", text: m[1], action: { name: "choose" } })
    else if (line[0] !== "<") stack.at(-1).push({ id: `x${n++}`, type: "text", text: line })
  }
  return made
}
/** The operations of an incremental host, with the components of 0.3.0 only: one event for each chunk that changes something. */
function simpleSteps(chunks) {
  const events = [], known = new Map()
  let text = "", revision = 0
  for (const chunk of chunks) {
    const patch = [], visit = (nodes, parentId) => nodes.forEach((node) => {
      const old = known.get(node.id), { children, ...own } = node
      if (old === undefined) patch.push({ op: "insert", parentId, node: children ? { ...own, children: [] } : own })
      else if ((node.text ?? "") !== old) patch.push(node.text.startsWith(old) ? { op: "append", nodeId: node.id, text: node.text.slice(old.length) } : { op: "set", nodeId: node.id, props: { text: node.text } })
      known.set(node.id, node.text ?? "")
      if (children) visit(children, node.id)
    })
    visit(rereadAnswer(text += chunk), "root")
    if (patch.length) events.push({ v: 2, type: "surface.updated", data: { surfaceId: "root", baseRevision: revision, nextRevision: ++revision, patch } })
  }
  return events
}

// ---------------------------------------------------------------- primary paths

console.log(`Node ${process.version}, ${cpus()[0].model}, 0.3.0 from ${checkout ?? `Git ${BASE}`}\n\nPrimary paths`)
const answer = answerText(40), chunks = list(Math.ceil(answer.length / 12), (i) => answer.slice(i * 12, (i + 1) * 12))
/** The words of each node, in order, whatever its type. */
const wordsOf = (view) => { const words = [], visit = (id) => { const { props } = view.getNode(id); words.push(props.text ?? (props.label ? `${props.label} ${props.value}` : "")); view.getChildIds(id).forEach(visit) }; view.getChildIds("root").forEach(visit); return words.join("\n") }
const expected = (() => { const session = open(before, []); session.receive(started(rereadAnswer(answer), undefined, 1)); return wordsOf(session.surface("root")) })()
compare("H1", `Stream an answer: ${chunks.length} chunks to 240 nodes, a reader for each change`, { gate: 50, group: "primary", warmup: 2, rounds: 12, note: "Comparison of workloads. 0.3.0 has no compiler, so its host reads the whole text again and sends a snapshot for each chunk. S4 has the same operations on both sides, S4b and S4c also the same input." }, (lib) => {
  const session = lib.createSurfaceSession()
  follow(session)
  let text = "", revision = 0
  return () => {
    for (const chunk of chunks) if (!ok(session.receive(started(rereadAnswer(text += chunk), undefined, revision++)))) return false
    return wordsOf(session.surface("root")) === expected
  }
}, (lib) => {
  const session = lib.createSurfaceSession(), compiler = lib.createStreamCompiler({ surfaceId: "root" })
  follow(session)
  compiler.pipe(session)
  return () => { for (const chunk of chunks) compiler.write(chunk); compiler.end(); return wordsOf(session.surface("root")) === expected }
})
const inserts = list(256, (i) => ({ op: "insert", parentId: "root", index: 0, node: leaf(`new${i}`) })), wide = JSON.stringify(updated(0, inserts)), base = list(9744, (i) => leaf(`n${i}`))
compare("H3", "256 inserts at the front of 9,744 siblings, JSON text", { gate: 10, group: "primary" }, (lib) => {
  const session = open(lib, base)
  return () => ok(session.receive(wide)) && session.surface("root").getNextId("new0") === "n0"
})
const readers = list(1000, (i) => ({ id: `n${i}`, type: "text", text: { $bind: "/total" } }))
const fan = (attach) => {
  const open1 = new Map()
  return (lib) => {
    if (!open1.has(lib)) { const session = open(lib, readers, { total: 0 }); attach(session); open1.set(lib, { session, revision: 0 }) }
    const state = open1.get(lib), event = JSON.stringify(updated(state.revision, [{ op: "data", path: "/total", value: ++state.revision }]))
    let told = 0
    const stop = state.session.subscribe((change) => { told = change.updated.length })
    return () => { const right = ok(state.session.receive(event)) && told === 1000; stop(); return right }
  }
}
compare("H4", "One data write with 1,000 readers", { gate: 10, group: "primary", warmup: 100, rounds: 200 }, fan(readOnce))
const setText = list(100, (i) => JSON.stringify(updated(i, [{ op: "set", nodeId: "t", props: { text: `v${i}` } }])))
compare("H5", `100 events beside 1,000 buttons, inputRetention: "visible"`, { gate: 50, group: "primary", warmup: 4, rounds: 20 }, (lib) => {
  const session = open(lib, [leaf("t"), ...list(1000, (i) => ({ id: `b${i}`, type: "button", text: "Go", action: { name: "go", args: { i } } }))], undefined, { onAction() {}, inputRetention: "visible" })
  readOnce(session)
  return () => setText.every((event) => ok(session.receive(event))) && session.surface("root").getNode("t").props.text === "v99"
})

// ---------------------------------------------------------------- secondary paths

console.log("\nSecondary paths")
const big = started(list(10_000, (i) => ({ id: `node-${i}`, type: "text", text: `Row ${i} of this list` }))), bigText = JSON.stringify(big)
compare("S1", "Start with 10,000 nodes, in process", { gate: 8, group: "secondary" }, (lib) => { const session = lib.createSurfaceSession(); return () => ok(session.receive(big)) },
  (lib) => { const session = lib.createSurfaceSession(), event = own(big); return () => ok(session.receive(event)) })
const sets = list(1000, (i) => updated(i, [{ op: "set", nodeId: "t", props: { text: `v${i}` } }])), setOwn = sets.map(own), setJson = sets.map((event) => JSON.stringify(event))
compare("S2", "1,000 events with one set, in process", { gate: 8, group: "secondary" }, (lib) => { const session = open(lib, [leaf("t")]); return () => sets.every((event) => ok(session.receive(event))) },
  (lib) => { const session = open(lib, [leaf("t")]); return () => setOwn.every((event) => ok(session.receive(event))) })
const appends = list(1000, (i) => updated(i, [{ op: "append", nodeId: "t", text: "eight ch" }])), appendOwn = appends.map(own)
compare("S3", "1,000 appended chunks in process, a listener reads", { gate: 5, group: "secondary" }, (lib) => { const session = open(lib, [leaf("t", "")]); follow(session); return () => appends.every((event) => ok(session.receive(event))) },
  (lib) => { const session = open(lib, [leaf("t", "")]); follow(session); return () => appendOwn.every((event) => ok(session.receive(event))) })
const steps = simpleSteps(chunks), stepsOwn = steps.map(own)
const stepsJson = steps.map((event) => JSON.stringify(event)), replaySteps = (events) => (lib) => { const session = open(lib, []); follow(session); return () => events.every((event) => ok(session.receive(event))) && session.surface("root").size === 240 }
// These runs are short. 40 rounds sometimes end before the last optimized code is there, and then the median shows the warm-up.
const many = { warmup: 40, rounds: 200 }
const sameSteps = `The same ${steps.length} events of small operations as H1 makes, a listener reads`
compare("S4", `${sameSteps}; 0.4.0 gets them in the form of ./compile`, { ...many, gate: 4.5, group: "secondary", note: "Same operations, other input: ./compile hands its events over without a copy or a check of their form. S4b and S4c have the same input on both sides." }, replaySteps(steps), replaySteps(stepsOwn))
compare("S4b", `${sameSteps}; host objects on both sides`, { ...many, gate: 1.4, group: "floor" }, replaySteps(steps))
compare("S4c", `${sameSteps}; JSON text on both sides`, { ...many, gate: 1.2, group: "floor" }, replaySteps(stepsJson))
compare("S5", "One data write, 1,000 readers, a listener reads each view", { gate: 3.5, group: "secondary", warmup: 100, rounds: 200 }, fan((session) => { readOnce(session); follow(session) }))

console.log("\nPaths with a floor below 10x")
compare("F1", "Start with 10,000 nodes from JSON text", { gate: 1.6, group: "floor" }, (lib) => { const session = lib.createSurfaceSession(); return () => ok(session.receive(bigText)) })
compare("F2", "1,000 events with one set, JSON text", { gate: 1.2, group: "floor" }, (lib) => { const session = open(lib, [leaf("t")]); return () => setJson.every((event) => ok(session.receive(event))) })
compare("F3", "1,000 events with one set as host objects", { gate: 1.2, group: "floor" }, (lib) => { const session = open(lib, [leaf("t")]); return () => sets.every((event) => ok(session.receive(event))) })
compare("F4", "100 writes to one item of an array of 10,000", { gate: 2, group: "floor", rounds: 20 }, (lib) => {
  const session = open(lib, [{ id: "t", type: "text", text: { $bind: "/a/5" } }], { a: list(10_000, (i) => i) }), events = list(100, (i) => JSON.stringify(updated(i, [{ op: "data", path: "/a/5", value: 1000 + i }])))
  return () => events.every((event) => ok(session.receive(event)))
})
compare("F5", "The first event after completed, 1,000 buttons", { gate: 2, group: "floor", rounds: 30 }, (lib) => {
  const session = open(lib, [leaf("t"), ...list(1000, (i) => ({ id: `b${i}`, type: "button", text: "Go", action: { name: "go", args: { i } } }))], undefined, { onAction() {} })
  readOnce(session)
  session.receive({ type: "surface.completed", data: { surfaceId: "root", revision: 0 } })
  return () => ok(session.receive(setText[0])) && session.surface("root").getNode("b9").action.state === "waiting"
})

// ---------------------------------------------------------------- size of the source, and what the compiler costs alone

const alone = (size) => { const text = answerText(size), parts = list(Math.ceil(text.length / 12), (i) => text.slice(i * 12, (i + 1) * 12)), times = []; for (let i = 0; i < 30; i++) { const compiler = after.createStreamCompiler(), from = cpu(); for (const part of parts) compiler.write(part); compiler.end(); times.push(cpu() - from) } return { chunks: parts.length, ms: mid(times) } }
const growth = [10, 40, 160].map(alone)
console.log(`\nThe compiler alone, without a session: ${growth.map(({ chunks, ms }) => `${chunks} chunks ${ms} ms`).join(", ")}`)
const sources = { "tags and Markdown": answer, "protocol JSON": JSON.stringify(after.compileDocument(answer).root), "bare HTML": htmlOf(answer) }
const bytes = Object.fromEntries(Object.entries(sources).map(([name, text]) => [name, { bytes: Buffer.byteLength(text), gzip: gzipSync(text).length }]))
console.log(`The same answer: ${Object.entries(bytes).map(([name, size]) => `${size.bytes} bytes as ${name} (${size.gzip} after gzip)`).join(", ")}`)

if (args.includes("--browser")) await inBrowser()
if (json) writeFileSync(json, `${JSON.stringify({ baseline: BASE, node: process.version, cpu: cpus()[0].model, takenAt: new Date().toISOString(), results, compilerAlone: growth, sourceBytes: bytes }, null, 2)}\n`)
console.log(failures.length ? `\nFAILED\n${failures.join("\n")}` : "\nEvery gate passed")
process.exitCode = failures.length ? 1 : 0

// ---------------------------------------------------------------- ./dom in Chrome

async function inBrowser() {
  const { chromium } = await import("playwright-core")
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true })
  const page = await browser.newPage()
  page.on("pageerror", (error) => { throw error })
  // A made-up origin, so no server runs. The two headers give the page a finer clock.
  await page.route("https://bench.example/**", (route) => {
    const path = new URL(route.request().url()).pathname, m = /^\/(old|new)\/([\w-]+)\.js$/.exec(path), headers = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }
    if (!m) return route.fulfill({ contentType: "text/html", headers, body: path === "/" ? "<!doctype html><title>bench</title><main></main>" : "" })
    return route.fulfill({ contentType: "text/javascript", headers, body: (m[1] === "new" ? readNew : readOld)(m[2]) })
  })
  await page.goto("https://bench.example/")
  console.log(`\nChrome ${browser.version()}, wall time with a layout after each step`)
  const rows = await page.evaluate(async ({ html, chunks, rereadCode }) => {
    const reread = (0, eval)(`(${rereadCode})`), load = async (side, names) => Object.assign({}, ...await Promise.all(names.map((name) => import(`/${side}/${name}.js`))))
    const old = await load("old", ["surface", "dom"]), now = await load("new", ["surface", "dom", "compile"]), rows = []
    const mid = (a, p = 0.5) => +a.toSorted((x, y) => x - y)[Math.ceil(p * a.length) - 1].toFixed(3), range = (n, make) => Array.from({ length: n }, (_, i) => make(i))
    const started = (children, revision = 0) => ({ v: 2, type: "surface.started", data: { surfaceId: "root", revision, root: { children } } }), ok = (result) => { if (result.outcome !== "applied") throw Error(result.message) }
    const place = () => { const main = document.querySelector("main"); main.replaceChildren(); return main.appendChild(document.createElement("div")) }
    function compare(id, name, gate, { warmup = 2, rounds = 9, note }, setupOld, setupNew) {
      const times = [[], []]
      for (let i = -warmup; i < rounds; i++) for (const side of i % 2 ? [0, 1] : [1, 0]) {
        const root = place(), { run, end } = (side ? setupNew : setupOld)(root)
        const start = performance.now(); run(); root.offsetHeight; const ms = performance.now() - start
        end?.()
        if (i >= 0) times[side].push(ms)
      }
      rows.push({ id, name, gate, group: gate >= 10 ? "primary" : "floor", unit: "wall ms", old: mid(times[0]), oldP95: mid(times[0], 0.95), now: mid(times[1]), nowP95: mid(times[1], 0.95), n: rounds, note })
    }
    const compiled = (root) => { const session = now.createSurfaceSession(), compiler = now.createStreamCompiler({ surfaceId: "root" }), mount = now.mountSurface(root, session, "root"); compiler.pipe(session); return { run() { for (const chunk of chunks) { compiler.write(chunk); root.offsetHeight } compiler.end(); if (mount.stats().nodes !== 240) throw Error(`${mount.stats().nodes} nodes`) }, end: () => mount.dispose() } }
    compare("H2", `Stream an answer to ./dom: ${chunks.length} chunks, layout after each`, 10, { note: "Comparison of workloads, as in H1." }, (root) => {
      const session = old.createSurfaceSession(), mount = old.mountSurface(root, session, "root"); let text = "", revision = 0
      return { run() { for (const chunk of chunks) { ok(session.receive(started(reread(text += chunk), revision++))); root.offsetHeight } }, end: () => mount.dispose() }
    }, compiled)
    const parts = range(Math.ceil(html.length / 12), (i) => html.slice(i * 12, (i + 1) * 12))
    compare("H2b", "The same against raw HTML that is written again for each chunk", 10, {}, (root) => { let text = ""; return { run() { for (const part of parts) { root.innerHTML = text += part; root.offsetHeight } } } }, compiled)
    const leaves = range(10_000, (i) => ({ id: `n${i}`, type: "text", text: `Row ${i}` })), mountAll = (lib) => (root) => { const session = lib.createSurfaceSession(); ok(session.receive(started(leaves))); let mount; return { run: () => { mount = lib.mountSurface(root, session, "root") }, end: () => mount.dispose() } }
    compare("F6", "Mount 10,000 text nodes", 0.9, {}, mountAll(old), mountAll(now))
    return rows
  }, { html: htmlOf(answer), chunks, rereadCode: rereadAnswer.toString() })
  rows.forEach(add)
  await browser.close()
}
