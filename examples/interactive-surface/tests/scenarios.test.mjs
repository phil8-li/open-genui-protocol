// Each fault on its own, with the real libraries and without a browser.
import assert from "node:assert/strict"
import { test } from "node:test"
import { coreCatalog, createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"
import { serve } from "../server.mjs"
import { createWorld, turn } from "./harness.mjs"
import { runSchedule } from "./invariants.mjs"

async function begin(options, storage) {
  const world = createWorld(options), page = world.open(storage)
  await world.settle()
  await page.host.startAll()
  await world.settle()
  return { world, page, view: (surface, at = page) => at.host.session.surface(surface) }
}
const fill = view => { view.setInput("name", "Ana Silva"); view.setInput("hotel", "garden-court") }
const same = ({ world }, page, agent) => assert.deepEqual(page.host.session.surface(agent).snapshot(), world.workspace.truth(agent).snapshot())
const last = (page, surface, button) => page.host.lastAction(surface, button)

test("both pages recover a lost costs snapshot without advancing wall time", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { problems, counts } = await runSchedule(88)
  assert.equal(counts["sibling-current"], 8)
  assert.deepEqual(problems, [])
})

test("a cut at every event loses nothing and repeats nothing", async () => {
  let cuts = 0
  for (let at = 0; at < 24; at++) {
    const run = await begin({ seed: 7 }), { world, page, view } = run
    fill(view("travel"))
    for (let i = 0; i < 24; i++) {
      for (const agent of world.agentIds) world.workspace.step(agent)
      if (i === at) { for (const link of world.links) link.cutAfter = 37 * at; cuts++ }
      if (i % 5 === 0) await world.settle()
    }
    await world.settle()
    for (const agent of world.agentIds) same(run, page, agent)
    assert.equal(view("travel").getNode("name").input.value, "Ana Silva")
    assert.equal(view("travel").getNode("hotel").input.value, "garden-court")
    assert.ok(page.host.streams.stats().reconnects >= 1)
    world.dispose()
  }
  assert.equal(cuts, 24)
})

test("repeated and late events change nothing twice", async () => {
  const run = await begin({ seed: 2 }), { world, page } = run
  for (let i = 0; i < 20; i++) {
    world.workspace.fault("costs", i % 2 ? "twice" : "late")
    world.workspace.step("costs")
    world.workspace.step("costs")
  }
  await world.settle()
  same(run, page, "costs")
  world.dispose()
})

test("an agent that never stops does not hold back the others", async () => {
  const run = await begin({ seed: 3 }), { world, page, view } = run
  world.workspace.fault("costs", "flood")
  for (let i = 0; i < 100; i++) {
    world.workspace.step("costs") // 40 events
    if (i % 10 === 0) { world.workspace.step("travel"); await world.settle(); same(run, page, "travel") }
  }
  await world.settle()
  assert.ok(view("costs").info().revision >= 4_000)
  same(run, page, "costs")
  page.host.cancel("costs")
  await world.settle()
  assert.equal(world.workspace.step("costs"), false, "the agent goes on after its cancel")
  assert.deepEqual(world.agentIds.map(agent => page.host.tasks.get(agent).phase), ["streaming", "streaming", "cancelled", "streaming"])
  world.dispose()
})

test("an agent with invalid events is stopped, and its last good state stays", async () => {
  const run = await begin({ seed: 4 }), { world, page, view } = run
  world.workspace.fault("costs", "broken")
  for (let i = 0; i < 12; i++) { for (const agent of world.agentIds) world.workspace.step(agent); await world.settle(); await world.advance(1_100) }
  assert.equal(page.host.tasks.get("costs").phase, "failed")
  assert.equal(view("costs").info().status, "failed")
  assert.ok(view("costs").size > 10)
  same(run, page, "travel")
  await page.host.start("costs")
  await world.settle()
  assert.equal(page.host.tasks.get("costs").phase, "streaming")
  same(run, page, "costs")
  world.dispose()
})

test("an agent that is done stays done, however often pages ask for its state", async () => {
  const run = await begin({ seed: 17 }), { world, page } = run
  while (world.workspace.step("route"));
  for (let i = 0; i < 8; i++) world.workspace.resend("route")
  await world.settle()
  assert.equal(world.workspace.resolve("route").ended, undefined)
  assert.equal(page.host.tasks.get("route").phase, "done")
  same(run, page, "route")
  world.dispose()
})

test("a double click, a lost answer and a repeated request run once", async () => {
  const { world, page, view } = await begin({ seed: 5 })
  fill(view("travel"))
  world.net.loseAnswers = 1
  world.net.doubleRequests = 1
  assert.equal(view("travel").act("book").ok, true)
  assert.equal(view("travel").act("book").code, "pending")
  await world.advance(2_000)
  assert.equal(world.workspace.service.effects.length, 1)
  assert.equal(last(page, "travel", "book").status, "succeeded")
  assert.equal(page.spoken.filter(text => text.startsWith("Book the trip:")).length, 1)
  world.dispose()
})

test("a request that never arrived is told to the person and can be sent again", async () => {
  const { world, page, view } = await begin({ seed: 5 })
  world.net.loseRequests = 1
  view("approval").act("approve")
  await world.advance(11_000)
  assert.equal(last(page, "approval", "approve").status, "unknown")
  assert.deepEqual(page.spoken, ["Approve: no answer yet."])
  const first = last(page, "approval", "approve").id
  view("approval").act("approve")
  await world.advance(2_000)
  assert.equal(last(page, "approval", "approve").id, first)
  assert.deepEqual(world.workspace.service.effects.map(({ name }) => name), ["budget.approve"])
  world.dispose()
})

test("an answer to an old offer is refused, and the reason stays after the new offer", async () => {
  const { world, page, view } = await begin({ seed: 6 })
  view("approval").act("approve") // on its way when the price changes
  world.workspace.change("approval", [{ op: "data", path: "/offer", value: { id: "offer-9", total: "$1,111" } }])
  await world.advance(2_000)
  assert.equal(world.workspace.service.effects.length, 0)
  assert.equal(view("approval").getNode("amount").props.text, "$1,111")
  assert.match(last(page, "approval", "approve").message, /price is no longer \$1,240/)
  assert.equal(page.spoken.filter(text => text.includes("no longer $1,240")).length, 1)
  view("approval").act("approve")
  await world.advance(2_000)
  assert.equal(world.workspace.service.effects.length, 1)
  world.dispose()
})

test("a service that answers late or never leaves a state that the person can act on", async () => {
  const { world, page, view } = await begin({ seed: 8 })
  world.workspace.service.setMode("slow")
  view("approval").act("approve")
  await world.advance(3_000)
  assert.equal(last(page, "approval", "approve").status, "pending")
  await world.advance(4_000)
  assert.equal(last(page, "approval", "approve").status, "succeeded")
  world.workspace.service.setMode("silent")
  fill(view("travel"))
  view("travel").act("book")
  await world.advance(11_000)
  assert.equal(last(page, "travel", "book").status, "unknown")
  assert.equal(view("travel").act("book").ok, true) // the same id again
  await world.advance(11_000)
  assert.equal(world.workspace.service.effects.filter(({ name }) => name === "trip.book").length, 1)
  world.dispose()
})

test("a reload and a replay of the whole stream run nothing", async () => {
  const run = await begin({ seed: 9 }), { world, page, view } = run
  fill(view("travel"))
  view("travel").act("book")
  const storage = world.close(page) // before the answer
  await world.advance(2_000)
  const next = world.open(storage)
  await world.advance(100)
  assert.equal(next.host.session.surface("travel").getNode("name").input.value, "Ana Silva")
  assert.equal(last(next, "travel", "book").status, "succeeded")
  const fresh = world.open() // nothing saved: every event again
  await world.settle()
  for (const agent of world.agentIds) { same(run, next, agent); same(run, fresh, agent) }
  assert.equal(world.workspace.service.effects.length, 1)
  world.dispose()
})

test("a refusal reaches both pages, also the one whose own request got lost", async () => {
  const { world, page, view } = await begin({ seed: 15 })
  page.host.save()
  const twin = world.open(new Map(page.storage))
  await world.settle()
  world.net.loseRequests = 1
  view("approval").act("approve")
  await world.settle()
  view("approval", twin).act("approve")
  world.workspace.change("approval", [{ op: "data", path: "/offer", value: { id: "offer-9", total: "$1,111" } }])
  await world.advance(2_000)
  for (const at of [page, twin]) assert.match(last(at, "approval", "approve").message, /price is no longer \$1,240/)
  assert.equal(world.workspace.service.effects.length, 0)
  world.dispose()
})

test("a cancel works while the page loads a snapshot, and after the end it changes nothing", async () => {
  const { world, page, view } = await begin({ seed: 16 }), { workspace } = world
  const storage = world.close(page)
  workspace.fault("costs", "flood")
  for (let i = 0; i < 40; i++) workspace.step("costs")
  const next = world.open(storage)
  while (!next.host.streams.stats().reconnects && next.host.tasks.get("costs")?.phase !== "streaming") await new Promise(resolve => setImmediate(resolve))
  next.host.cancel("costs")
  await world.settle()
  assert.equal(workspace.resolve("costs").ended, "cancelled")
  assert.equal(next.host.tasks.get("costs").phase, "cancelled")
  world.net.offline = true
  for (const link of world.links) link.cut()
  await world.settle()
  for (let i = 0; i < 4; i++) workspace.step("route") // done while the page is away
  next.host.cancel("route")
  world.net.offline = false
  await world.settle()
  assert.equal(view("route", next).info().status, "completed")
  assert.equal(next.host.tasks.get("route").phase, "done")
  world.dispose()
})

test("two pages with one session run one request, and both show the result", async () => {
  const { world, page, view } = await begin({ seed: 10 })
  fill(view("travel"))
  page.host.save()
  const twin = world.open(new Map(page.storage))
  await world.settle()
  assert.equal(view("travel").act("book").action.id, view("travel", twin).act("book").action.id)
  await world.advance(2_000)
  assert.equal(world.workspace.service.effects.length, 1)
  for (const at of [page, twin]) {
    assert.equal(last(at, "travel", "book").status, "succeeded")
    assert.match(view("travel", at).getNode("settled").props.text, /The offer is closed/)
  }
  world.dispose()
})

test("a page that is too far behind continues from a snapshot", async () => {
  const run = await begin({ seed: 11 }), { world, page, view } = run
  view("approval").setInput("reason", "Looks good")
  const storage = world.close(page)
  world.workspace.fault("costs", "flood")
  for (let i = 0; i < 40; i++) world.workspace.step("costs") // more than the log keeps
  assert.ok(world.workspace.resolve("costs").stats().totalEvicted > 0)
  const next = world.open(storage)
  await world.settle()
  same(run, next, "costs")
  assert.equal(next.host.session.surface("approval").getNode("reason").input.value, "Looks good")
  world.dispose()
})

test("a server that started again gives new runs, and the person's values stay", async () => {
  const old = await begin({ seed: 12 })
  fill(old.view("travel"))
  const storage = old.world.close(old.page)
  old.world.dispose()
  const { world, page, view } = await begin({ seed: 13 }, storage)
  assert.equal(view("travel").info().epoch, world.workspace.truth("travel").info().epoch)
  assert.equal(view("travel").getNode("name").input.value, "Ana Silva")
  same({ world }, page, "travel")
  world.dispose()
})

test("the service checks the name, the values and the surface", async () => {
  const { world, view } = await begin({ seed: 14 }), { service } = world.workspace
  fill(view("travel"))
  const { epoch, revision } = view("travel").info(), offer = view("travel").getData("/offer")
  const good = { surfaceId: "travel", epoch, revision, nodeId: "book", attempt: 1, name: "trip.book", args: { offer: offer.id, total: offer.total, traveler: "Ana Silva", hotel: "garden-court", date: "2027-03-08", quiet: false, note: "" } }
  const bad = [
    { name: "trip.refund" }, { name: "__proto__" }, { surfaceId: "approval" }, { epoch: "other" }, { args: {} },
    { args: { ...good.args, traveler: "" } }, { args: { ...good.args, traveler: "x".repeat(81) } }, { args: { ...good.args, date: "soon" } },
    { args: { ...good.args, total: "$1" } }, { args: { ...good.args, quiet: "yes" } },
  ]
  for (const [i, change] of bad.entries()) {
    service.act({ ...good, id: `bad-${i}`, ...change })
    assert.equal(service.outcome(`bad-${i}`).status, "rejected", JSON.stringify(change))
  }
  assert.equal(service.effects.length, 0)
  service.act({ ...good, id: "good" })
  assert.equal(service.effects.length, 1)
  world.dispose()
})

test("a damaged saved page starts again and keeps the bytes", async () => {
  const world = createWorld(), storage = new Map([["interactive-surface", "{broken"]]), page = world.open(storage)
  await world.settle()
  assert.equal(storage.get("interactive-surface-unreadable"), "{broken")
  await page.host.startAll()
  await world.settle()
  assert.equal(page.host.session.surfaceIds().length, 4)
  world.dispose()
})

test("a saved page with a damaged place in a stream starts again too", async () => {
  for (const damage of [null, { stream: "travel" }, { stream: "travel", afterSequence: "x" }]) {
    const { world, page } = await begin({ seed: 25 }), storage = world.close(page), state = JSON.parse(storage.get("interactive-surface"))
    storage.set("interactive-surface", JSON.stringify({ ...state, cursors: { ...state.cursors, travel: damage } }))
    const next = world.open(storage)
    world.workspace.step("travel")
    await world.settle()
    same({ world }, next, "travel")
    assert.equal(next.host.tasks.get("travel").phase, "streaming")
    assert.equal(JSON.parse(storage.get("interactive-surface-unreadable")).cursors.travel?.epoch, undefined)
    world.dispose()
  }
})

test("a tab that crashes keeps what was typed before the last pause", async () => {
  const { world, page, view } = await begin({ seed: 18 })
  view("travel").setInput("name", "Ana Silva")
  await new Promise(resolve => setTimeout(resolve, 20))
  const next = world.open(world.close(page, { save: false }))
  assert.equal(next.host.session.surface("travel").getNode("name").input.value, "Ana Silva")
  world.dispose()
})

test("a browser that blocks or fills its storage still gets a working page, and says so", async () => {
  const blocked = () => { throw new Error("blocked") }
  for (const [storage, said] of [
    [{ getItem: blocked, setItem: blocked }, undefined],
    [{ getItem: () => "{broken", setItem: blocked }, "The saved page could not be read. It starts again, and there was no room to keep a copy."],
  ]) {
    const world = createWorld({ seed: 19 }), page = world.open(undefined, { storage })
    await world.settle()
    await page.host.startAll()
    await world.settle()
    assert.equal(page.host.session.surfaceIds().length, 4)
    page.host.save()
    assert.equal(page.host.status().saved, false)
    if (said) assert.equal(page.host.status().message.text, said)
    world.dispose()
  }
})

test("an agent that failed without a readable word is failed, also when the person cancelled it meanwhile", async () => {
  const world = createWorld({ seed: 20, unreadable: ["route"] }), { workspace, net } = world, page = world.open()
  await world.settle()
  workspace.start("route", false)
  while (!page.host.tasks.get("route")) await turn()
  net.offline = true
  for (const link of world.links) link.cut()
  while (workspace.resolve("route").ended === undefined) workspace.resend("route")
  page.host.cancel("route")
  assert.equal(page.host.tasks.get("route").phase, "cancelled")
  net.offline = false
  await world.settle()
  assert.equal(workspace.resolve("route").ended, "failed")
  assert.equal(page.host.tasks.get("route").phase, "failed")
  assert.match(page.host.tasks.get("route").error.message, /cannot read/)
  world.dispose()
})

test("a cancel without a connection still reaches the server after a reload", async () => {
  const { world, page } = await begin({ seed: 26 })
  world.net.offline = true
  for (const link of world.links) link.cut()
  await world.settle()
  page.host.cancel("costs")
  const next = world.open(world.close(page))
  assert.equal(next.host.tasks.get("costs").phase, "cancelled")
  world.net.offline = false
  await world.settle()
  assert.equal(world.workspace.resolve("costs").ended, "cancelled")
  assert.equal(next.host.tasks.get("costs").phase, "cancelled")
  next.host.save()
  assert.deepEqual(JSON.parse(next.storage.get("interactive-surface")).cancelled, [])
  await next.host.start("costs")
  await world.settle()
  assert.equal(world.open(world.close(next)).host.tasks.get("costs").phase, "streaming")
  world.dispose()
})

test("a page that slept while the service said a lot asks for its answer, and for the end of what it cancelled", async () => {
  let asleep = false
  const wake = []
  const world = createWorld({ seed: 21 }), { service } = world.workspace
  const page = world.open(undefined, { pace: () => asleep ? new Promise(resolve => { wake.push(resolve) }) : undefined })
  await world.settle()
  await page.host.startAll()
  await world.settle()
  asleep = true
  let noise = 0
  const talk = events => { for (let i = 0; i < events; i++) service.act({ id: `noise-${noise++}`, surfaceId: "travel", name: "none", args: {} }) }
  talk(600) // more than the page takes before it reads on
  while (!wake.length) await turn()
  await world.settle()
  page.host.session.surface("approval").act("approve")
  await world.settle()
  page.host.cancel("costs")
  while (world.workspace.step("route"));
  page.host.cancel("route") // done on the server already
  await world.settle()
  await world.advance(600) // the answer
  talk(1_500)
  assert.ok(world.workspace.resolve("service").stats().totalEvicted > 0)
  asleep = false
  for (const go of wake) go()
  await world.settle()
  assert.equal(page.host.streams.stats().reconnects, 0)
  assert.equal(last(page, "approval", "approve").status, "succeeded")
  assert.equal(page.host.tasks.get("costs").phase, "cancelled")
  assert.equal(page.host.tasks.get("route").phase, "done")
  world.dispose()
})

test("one offer gets one answer, and the other button says why not", async () => {
  const { world, page, view } = await begin({ seed: 22 })
  view("approval").act("approve")
  view("approval").act("decline")
  await world.advance(2_000)
  assert.deepEqual(world.workspace.service.effects.map(({ name }) => name), ["budget.approve"])
  assert.match(last(page, "approval", "decline").message, /already settled: Approved/)
  world.dispose()
})

test("a service with a full ledger refuses with a reason, and still knows the old answers", async () => {
  const { world, page, view } = await begin({ seed: 23 }), { service } = world.workspace
  view("approval").act("approve")
  await world.advance(2_000)
  const { id } = last(page, "approval", "approve")
  for (let i = 0; i < 5_000; i++) service.act({ id: `full-${i}`, surfaceId: "travel", name: "none", args: {} })
  fill(view("travel"))
  view("travel").act("book")
  await world.settle()
  assert.deepEqual([last(page, "travel", "book").status, last(page, "travel", "book").message], ["rejected", "The service takes no new requests now. Nothing was done."])
  assert.equal(service.outcome(id).status, "succeeded")
  assert.equal(service.effects.length, 1)
  world.dispose()
})

test("a suggestion for a control in a closed part is visible from outside", async () => {
  const { render } = await import("../dist/markup.mjs"), { world, page, view } = await begin({ seed: 24 })
  view("travel").setInput("quiet", true)
  view("travel").setInput("quiet", false)
  assert.doesNotMatch(render(page.host, "travel"), /Open this part/)
  world.workspace.change("travel", [{ op: "set", nodeId: "quiet", props: { checked: true } }])
  await world.settle()
  assert.match(render(page.host, "travel"), /Open this part: another value is suggested/)
  view("travel").setInput("more", true)
  assert.doesNotMatch(render(page.host, "travel"), /Open this part/)
  assert.match(render(page.host, "travel"), /Two values for Ask for a quiet room/)
  world.dispose()
})

test("every component draws with only what the protocol requires, and with empty lists", async () => {
  const { render } = await import("../dist/markup.mjs"), session = createSurfaceSession({ onAction() {} })
  const empty = { string: "", array: [], object: {}, number: 0, boolean: false, any: null }
  const children = Object.entries(coreCatalog.components).flatMap(([type, { props }]) => [false, true].map(all => ({ id: `${type}-${all}`, type,
    ...Object.fromEntries(Object.entries(props).filter(([name, rule]) => (all && name !== "action") || rule.required).map(([name, rule]) => [name, rule.enum?.[0] ?? (rule.required && rule.type === "string" ? "x" : Math.max(rule.min ?? 0, empty[rule.type]) || empty[rule.type])])) })))
  for (const node of children) {
    const surfaceId = `only-${node.id}`, { outcome, message } = session.receive({ v: 2, type: "surface.started", data: { surfaceId, epoch: "1", revision: 0, root: { children: [node] } } })
    assert.equal(outcome, "applied", `${surfaceId}: ${message}`)
    assert.ok(render({ session, lastAction: () => undefined }, surfaceId).length > 0, surfaceId)
  }
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "bare", epoch: "1", revision: 0, root: { children: [{ id: "c", type: "chart", label: "Cost", series: [] }] } } })
  assert.match(render({ session, lastAction: () => undefined }, "bare"), /No values yet/)
})

test("the server takes JSON with a character set, and no form of another site", async () => {
  const app = await serve({ port: 0 })
  const send = type => fetch(`${app.url}outcome`, { method: "POST", headers: { "content-type": type }, body: '{"id":"x"}' }).then(({ status }) => status)
  assert.deepEqual(await Promise.all(["application/json", "application/json; charset=utf-8", "Application/JSON;charset=utf-8", "text/plain", "text/plain; application/json", "application/jsonx"].map(send)), [200, 200, 200, 415, 415, 415])
  app.close()
})
