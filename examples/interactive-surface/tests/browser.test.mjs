// What only a real browser can show: focus, selection, scroll positions, a reload, the keyboard, names and announcements.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { browserPath, closeAll, open } from "./browser.mjs"

let browser
before(async () => { browser = await chromium.launch({ executablePath: browserPath() }) })
after(async () => { await closeAll(); await browser.close() })
const axe = readFileSync(fileURLToPath(import.meta.resolve("axe-core/axe.min.js")), "utf8")
const value = locator => locator.inputValue()
const until = async (what, run) => { for (let i = 0; i < 200; i++) { if (await run()) return; await new Promise(resolve => setTimeout(resolve, 50)) } assert.fail(`never: ${what}`) }
/** Every text that the page said for a screen reader, in order. */
const listen = page => page.evaluate(() => {
  window.said = []
  new MutationObserver(list => {
    for (const { target } of list) {
      const region = (target.nodeType === 3 ? target.parentElement : target)?.closest("[role=status], [role=alert]")
      if (region?.textContent && getComputedStyle(region).display !== "none") window.said.push(region.textContent)
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true })
})
const said = page => page.evaluate(() => window.said)

test("typed text, choice, focus, selection, scroll and open parts stay over updates, a cut and a reload", async () => {
  const app = await open({ browser, height: 700 }), { page, control, workspace } = app
  await app.start()
  await control("travel/hotel").selectOption("garden-court")
  await control("travel/more").click()
  await control("travel/quiet").check()
  await control("travel/date").fill("2027-04-01")
  await page.locator('[data-scroll="box"]').evaluate(part => { part.scrollTop = 90 })
  await control("travel/note").fill("Late arrival, after 22:00")
  await control("travel/note").evaluate(field => { field.setSelectionRange(5, 12); scrollTo(0, 120) })
  const state = () => page.evaluate(() => {
    const active = document.activeElement
    return { focus: active.dataset.control, selection: [active.selectionStart, active.selectionEnd], text: active.value, box: document.querySelector('[data-scroll="box"]').scrollTop, page: scrollY, open: document.querySelector('[data-control="travel/more"]').ariaExpanded,
      hotel: document.querySelector('[data-control="travel/hotel"]').value, date: document.querySelector('[data-control="travel/date"]').value, quiet: document.querySelector('[data-control="travel/quiet"]').checked }
  })
  const before = await state(), caughtUp = () => until("the page is up to date", async () => await page.locator('[data-surface="travel"] .value p').first().textContent() === workspace.truth("travel").getNode("total").props.text && await page.locator('[data-connection="open"]').count() === 1)
  assert.deepEqual([before.focus, before.selection, before.box, before.page, before.open, before.hotel, before.quiet], ["travel/note", [5, 12], 90, 120, "true", "garden-court", true])
  for (let i = 0; i < 12; i++) { workspace.step("travel"); if (i % 3 === 0) workspace.change("costs", [{ op: "data", path: "/shown/flights", value: `$${500 + i}` }]) }
  // A move of the control itself is the hardest update.
  workspace.change("travel", [{ op: "move", nodeId: "date", parentId: "stay", index: 0 }])
  await caughtUp()
  assert.deepEqual(await state(), before)
  app.cut()
  workspace.step("travel")
  await caughtUp()
  assert.deepEqual(await state(), before)
  await page.reload()
  await control("travel/note").waitFor()
  await until("the page is where it was", async () => (await state()).page === before.page)
  assert.deepEqual(await state(), before)
  assert.deepEqual(app.errors.filter(text => !text.includes("ERR_INCOMPLETE_CHUNKED_ENCODING")), [])
  await app.close()
})

test("the page shows both values, and the person decides by keyboard", async () => {
  const app = await open({ browser }), { page, control, workspace } = app
  await app.start()
  await listen(page)
  await control("travel/hotel").selectOption("garden-court")
  workspace.change("travel", [{ op: "set", nodeId: "hotel", props: { value: "harbor-house" } }])
  const both = page.getByRole("group", { name: "Two values for Hotel" })
  await both.waitFor()
  assert.equal(await value(control("travel/hotel")), "garden-court")
  assert.match(await both.textContent(), /Harbor House/)
  await both.getByRole("button", { name: "Use this for Hotel" }).press("Enter")
  assert.equal(await value(control("travel/hotel")), "harbor-house")
  assert.equal(await both.count(), 0)
  assert.equal(await page.evaluate(() => document.activeElement.dataset.control), "travel/hotel")
  assert.equal((await said(page)).filter(text => text.includes("suggests another value")).length, 1)
  await app.close()
})

test("a double click and a lost answer run once, and the result is said once", async () => {
  const app = await open({ browser }), { page, control, workspace } = app
  await app.start()
  await listen(page)
  await control("travel/book").click()
  assert.match(await page.locator('[data-surface="travel"] .action').textContent(), /Traveler: Fill in this field/)
  assert.equal(await page.evaluate(() => document.activeElement.dataset.control), "travel/name")
  await page.keyboard.type("Ana Silva")
  await control("travel/hotel").selectOption("garden-court")
  await page.evaluate(() => fetch("fault", { method: "POST", headers: { "content-type": "application/json" }, body: '{"kind":"lose-answer"}' }))
  await control("travel/book").dblclick()
  await page.getByText(/The offer is closed/).waitFor()
  await page.reload()
  await page.getByText(/The offer is closed/).waitFor()
  assert.equal(workspace.service.effects.length, 1)
  await app.close()
})

test("an answer to an old offer shows the reason and the new price", async () => {
  const app = await open({ browser }), { page, control, workspace } = app
  await app.start()
  await listen(page)
  await page.route("**/actions", async route => {
    workspace.change("approval", [{ op: "data", path: "/offer", value: { id: "offer-90", total: "$1,111" } }])
    await route.continue()
  }, { times: 1 })
  await control("approval/approve").click()
  await page.getByText(/The price is no longer \$1,240/).first().waitFor()
  assert.equal(await page.locator('[data-surface="approval"] .value p').first().textContent(), "$1,111")
  assert.equal(workspace.service.effects.length, 0)
  await until("it is said", async () => (await said(page)).some(text => text.includes("no longer $1,240")))
  assert.equal((await said(page)).filter(text => text.includes("no longer $1,240")).length, 1)
  await app.close()
})

test("cancel of one agent changes no other interface, and an unknown component shows its words", async () => {
  const app = await open({ browser }), { page, control } = app
  await app.start()
  await listen(page)
  await page.getByRole("button", { name: "Cancel: Cost watcher" }).focus()
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "Start again: Cost watcher" }).waitFor()
  assert.deepEqual(await page.locator(".agents [data-phase]").evaluateAll(list => list.map(({ dataset }) => dataset.phase === "cancelled")), [false, false, true, false])
  assert.match(await page.locator('[data-degraded="map"]').textContent(), /take the red line.*cannot show the map/)
  await control("approval/reason").fill("Fine")
  assert.equal((await said(page)).filter(text => text.includes("Cost watcher: Cancelled")).length, 1)
  await app.close()
})

for (const [width, dark] of [[390, false], [390, true], [1440, false], [1440, true]]) {
  test(`names, contrast, keyboard and width at ${width} px, ${dark ? "dark" : "light"}`, async () => {
    const app = await open({ browser, width, dark, unreadable: ["route"] }), { page, control, workspace } = app
    const problems = []
    async function look(state) {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${state} is wider than the screen`)
      const result = await page.evaluate(source => { if (!window.axe) (0, eval)(source); return window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa", "best-practice"] }) }, axe)
      for (const { id, nodes } of result.violations) problems.push(`${state}: ${id} ${nodes.map(node => node.target).join(" ")}`)
    }
    await look("empty")
    await page.getByRole("button", { name: "Start the agents" }).press("Enter")
    await page.locator('[data-surface="route"] .scene').waitFor()
    await control("travel/hotel").selectOption("garden-court")
    await control("travel/more").press("Enter")
    workspace.change("travel", [{ op: "set", nodeId: "hotel", props: { value: "harbor-house" } }])
    await page.locator(".conflict").waitFor()
    await control("travel/book").press("Enter")
    await look("working")
    // Every control can be reached with Tab, in the order of the page.
    const wanted = await page.locator("main").locator("button, input, select, textarea, [tabindex='0']").evaluateAll(list => list.filter(part => !part.disabled && part.checkVisibility()).length)
    await page.evaluate(() => { document.activeElement.blur(); getSelection().removeAllRanges(); scrollTo(0, 0) })
    const seen = await page.evaluateHandle(() => new Set())
    for (let i = 0; i < wanted + 8; i++) { await page.keyboard.press("Tab"); await seen.evaluate(set => { if (document.activeElement.closest("main")) set.add(document.activeElement) }) }
    assert.ok(await seen.evaluate(set => set.size) >= wanted, "a control cannot be reached with Tab")
    assert.deepEqual(problems, [])
    assert.deepEqual(app.errors, [])
    await app.close()
  })
}

const LONG = "Donaudampfschifffahrtsgesellschaftskapitaen".repeat(3)
for (const [what, css] of [["text of twice the size", ":root { --native-text-scale: 2 }"], ["a browser with twice the text size", "html { font-size: 200% }"], ["very long words", ""]]) for (const width of [390, 1440]) {
  test(`nothing leaves its card or loses a part of a button at ${width} px with ${what}`, async () => {
    const app = await open({ browser, width }), { page, control, workspace } = app
    if (css) await page.addStyleTag({ content: css })
    await app.start()
    await control("travel/hotel").selectOption("garden-court")
    workspace.change("travel", [{ op: "set", nodeId: "hotel", props: { value: "harbor-house" } }])
    if (!css) {
      await control("travel/name").fill(LONG)
      const set = (agent, words) => workspace.change(agent, Object.entries(words).map(([nodeId, props]) => ({ op: "set", nodeId, props })))
      set("travel", { advice: { text: LONG }, name: { label: LONG }, more: { label: LONG }, total: { description: LONG }, book: { text: LONG } })
      set("approval", { amount: { text: LONG }, approve: { text: LONG }, reason: { label: LONG } })
      set("costs", { "row-flights": { cells: { item: LONG, cost: "$420" } }, chart: { label: LONG, points: [LONG, "Hotel", "Trains", "Meals", "Room"] } })
      set("route", { title: { text: LONG }, map: { fallback: LONG } })
      await page.locator('[data-surface="route"]').getByText(LONG).first().waitFor()
    }
    await page.locator(".conflict").waitFor()
    await page.getByRole("button", { name: "Test a failure" }).click()
    await page.getByRole("button", { name: "Cancel: Cost watcher" }).click()
    await page.getByRole("button", { name: "Start again: Cost watcher" }).waitFor()
    const { over, cut, bars, wide } = await page.evaluate(() => {
      const box = part => part.getBoundingClientRect(), text = part => `${part.tagName} ${part.textContent.slice(0, 40)}`
      const over = [...document.querySelectorAll("main *")].filter(part => {
        const a = box(part), b = box(part.closest(".card, .agent") ?? document.querySelector("main"))
        return a.width > 0 && !part.closest(".sr-only") && (a.right > b.right + 1 || a.left < b.left - 1)
      })
      // The letters themselves, because the line around them may be higher than the button.
      const cut = [...document.querySelectorAll("main button")].filter(part => { const range = document.createRange(); range.selectNodeContents(part); const a = range.getBoundingClientRect(), b = box(part); return a.right > b.right || a.left < b.left || parseFloat(getComputedStyle(part).fontSize) > b.height })
      return { over: over.map(text), cut: cut.map(text), bars: [...document.querySelectorAll(".bar")].map(part => box(part).width), wide: document.documentElement.scrollWidth - innerWidth }
    })
    assert.deepEqual([over, cut, wide], [[], [], 0])
    assert.ok(bars.length === 5 && bars.every(size => size > 40), `the bars are ${bars} px wide`)
    await app.close()
  })
}

test("a closed part points to the side where its text begins, also from right to left", async () => {
  const app = await open({ browser }), { page, control } = app
  await app.start()
  const turned = () => control("travel/more").locator(".icon").evaluate(icon => { const { a, b } = new DOMMatrix(getComputedStyle(icon).transform); return [Math.round(a), Math.round(b)] })
  assert.deepEqual(await turned(), [1, 0])
  await page.evaluate(() => { document.documentElement.dir = "rtl" })
  assert.deepEqual(await turned(), [-1, 0])
  await control("travel/more").click()
  assert.deepEqual(await turned(), [0, 1]) // down
  await app.close()
})

test("a browser that blocks the storage shows the page and says that nothing is saved", async () => {
  const app = await open({ browser, before: page => page.addInitScript(() => Object.defineProperty(window, "sessionStorage", { get() { throw new DOMException("blocked", "SecurityError") } })) }), { page, control } = app
  await page.getByText(/Your input cannot be saved in this browser/).waitFor()
  await app.start()
  await control("travel/name").fill("Ana Silva")
  assert.deepEqual(app.errors, [])
  await app.close()
})

test("a frame of a flood ends one wait once", async () => {
  // The page asks for a frame, and for a timer of 100 ms in case there is none. Only one of the two may go on.
  const app = await open({ browser, before: page => page.addInitScript(() => {
    const frame = window.requestAnimationFrame.bind(window), later = window.setTimeout.bind(window)
    let last
    window.waits = window.twice = 0
    const count = wait => { if (++wait.runs === 2) window.twice++ }
    window.requestAnimationFrame = run => { const wait = last = { runs: 0 }; later(() => { if (last === wait) last = undefined }, 0); return frame(time => { count(wait); run(time) }) }
    window.setTimeout = (run, ms, ...more) => {
      const wait = ms === 100 ? last : undefined
      if (wait) window.waits++
      return later(wait ? () => { count(wait); run() } : run, ms, ...more)
    }
  }) }), { page, workspace } = app
  await app.start()
  workspace.fault("costs", "flood")
  await until("the page waited for some frames", () => page.evaluate(() => window.waits > 10))
  await page.waitForTimeout(300)
  assert.equal(await page.evaluate(() => window.twice), 0)
  await app.close()
})
