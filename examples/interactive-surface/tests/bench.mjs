// Times in a real browser over HTTP: node tests/bench.mjs [--rounds 200] [--out file.json]
// Event to paint: from the moment an agent makes the change until the frame that shows it was painted.
import { writeFileSync } from "node:fs"
import { gzipSync } from "node:zlib"
import { open } from "./browser.mjs"

const option = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? fallback : process.argv[at + 1] }
const rounds = Number(option("rounds", 200)), wait = ms => new Promise(resolve => setTimeout(resolve, ms)), clock = () => performance.timeOrigin + performance.now()

/** Notes when a text of the form "mark-<n>" was painted: after the frame, a task runs. */
const watch = page => page.evaluate(() => {
  window.painted = {}
  new MutationObserver(list => {
    for (const { target } of list) {
      const mark = /mark-\d+/.exec(target.textContent)?.[0]
      if (mark && !(mark in window.painted)) {
        window.painted[mark] = 0
        requestAnimationFrame(() => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => { window.painted[mark] = performance.timeOrigin + performance.now() }; port2.postMessage(0) })
      }
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true })
})
async function measure({ page, workspace }, agent, op, from) {
  const sent = {}
  for (let i = 0; i < rounds; i++) {
    const mark = `mark-${from + i}`
    sent[mark] = clock()
    workspace.change(agent, [op(mark)])
    await wait(25 + i % 16) // not in step with the frames
  }
  await page.waitForFunction(mark => window.painted[mark] > 0, `mark-${from + rounds - 1}`)
  const painted = await page.evaluate(() => window.painted)
  return Object.entries(sent).filter(([mark]) => painted[mark] > 0).map(([mark, at]) => painted[mark] - at)
}

const app = await open({ rows: 995 }), { page, workspace } = app, loaded = {}
// The first load is over before the measured one, because a body is gone after a reload.
await page.locator(".scene").waitFor()
await wait(500)
page.on("response", async response => {
  const file = new URL(response.url()).pathname.split("/").at(-1) || "index.html"
  if (/\.(html|js|css|svg|webp)$/.test(file)) loaded[file] = await response.body().then(body => ({ bytes: body.length, gzip: gzipSync(body).length }))
})
await page.reload()
await page.locator(".scene").waitFor()
await wait(500)
const firstLoad = { ...loaded }
await app.start()
await wait(1_000)
await watch(page)
// Only the measured changes: the other agents are cancelled, except the one that shares the connection.
for (const agent of ["approval", "route"]) workspace.cancel(agent)
const nodes = workspace.truth("costs").size
const frame = await measure(app, "costs", mark => ({ op: "data", path: "/shown/line-1", value: mark }), 0)
const note = mark => ({ op: "set", nodeId: "total", props: { description: mark } })
const calm = await measure(app, "travel", note, 10_000)
workspace.fault("costs", "flood")
await wait(500)
const before = workspace.truth("costs").info().revision, began = clock()
const flooded = await measure(app, "travel", note, 20_000)
const rate = Math.round((workspace.truth("costs").info().revision - before) / (clock() - began) * 1_000)
const result = { rounds, nodes, rate, frame, calm, flooded, firstLoad }
await app.close()

const rank = (list, q) => [...list].sort((a, b) => a - b)[Math.ceil(list.length * q) - 1].toFixed(1)
const line = (name, list) => console.log(`${name}: median ${rank(list, 0.5)} ms, p95 ${rank(list, 0.95)} ms, ${list.length} of ${rounds} changes seen`)
line(`Event to paint, ${nodes} nodes`, frame)
line("Change of the form, calm", calm)
line(`Change of the form beside a flood of ${rate} events per second`, flooded)
for (const [file, { bytes, gzip }] of Object.entries(firstLoad)) console.log(`First load, ${file}: ${bytes} B, ${gzip} B gzip`)
if (option("out")) writeFileSync(option("out"), JSON.stringify(result))
