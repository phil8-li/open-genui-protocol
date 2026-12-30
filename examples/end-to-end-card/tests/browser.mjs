// Real Chromium verification of the end-to-end-card example.
// Run: node tests/browser.mjs with CHROME_BIN set
import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { chromium } from "playwright-core"
import { makeOversizeMarkdown } from "../src/answers.mjs"
import { serve } from "../server.mjs"

const executablePath = process.env.CHROME_BIN || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
const screenshotArgIndex = process.argv.indexOf("--screenshot")
const screenshotPath =
  (screenshotArgIndex >= 0 ? process.argv[screenshotArgIndex + 1] : undefined) ||
  process.env.E2E_SCREENSHOT ||
  ""
const darkScreenshotArgIndex = process.argv.indexOf("--dark-screenshot")
const darkScreenshotPath =
  (darkScreenshotArgIndex >= 0 ? process.argv[darkScreenshotArgIndex + 1] : undefined) ||
  process.env.E2E_DARK_SCREENSHOT ||
  ""

function relLuminance([r, g, b]) {
  const lin = [r, g, b].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

const { url, close } = await serve({ port: 0 })
const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : {}),
  headless: true,
})

const pageErrors = []
const consoleErrors = []

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, colorScheme: "light" })
  const page = await context.newPage()
  page.on("pageerror", (err) => pageErrors.push(String(err)))
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text())
  })

  await page.goto(url, { waitUntil: "networkidle" })

  // 1. Markdown + mid-stream disconnect & reconnect replay renders strictly ONE ComparableTableCard
  await page.waitForSelector("[data-comparable-table]")
  assert.equal(await page.locator("[data-comparable-table]").count(), 1, "Must render strictly one card after disconnect & replay")
  assert.equal(await page.locator("[data-comparable-table] tbody tr").count(), 4, "Transit table must have 4 rows")
  const replayText = await page.getByTestId("replay-counts").textContent()
  assert.match(replayText ?? "", /Applied events: 3/, "3 events must be applied")
  assert.match(replayText ?? "", /Stale replays ignored: 4/, "Replayed events must be ignored as stale")

  // Verify sorting cycles ascending -> descending -> none without duplicating cards
  const fareBtn = page.locator("[data-comparable-table] thead th button", { hasText: "Fare" })
  await fareBtn.click()
  assert.equal(await page.locator("[data-comparable-table] thead th", { hasText: "Fare" }).getAttribute("aria-sort"), "ascending")
  assert.equal(await page.locator("[data-comparable-table]").count(), 1)
  await fareBtn.click()
  assert.equal(await page.locator("[data-comparable-table] thead th", { hasText: "Fare" }).getAttribute("aria-sort"), "descending")
  await fareBtn.click()
  assert.equal(await page.locator("[data-comparable-table] thead th", { hasText: "Fare" }).getAttribute("aria-sort"), "none")

  // Verify sorting Transit then switching to JSON Reading List resets aria-sort and status
  await page.locator("[data-comparable-table] thead th button", { hasText: "Time" }).click()
  assert.equal(await page.locator("[data-comparable-table] thead th", { hasText: "Time" }).getAttribute("aria-sort"), "ascending")

  // 2. JSON array -> ComparableTableCard
  await page.getByTestId("scenario-json-table").click()
  assert.equal(await page.locator("[data-comparable-table]").count(), 1)
  assert.equal(await page.locator("[data-comparable-table] tbody tr").count(), 4)
  assert.equal(await page.locator("[data-comparable-table] thead th", { hasText: "Pages" }).getAttribute("aria-sort"), "none")
  assert.equal(await page.locator('[data-comparable-table] [role="status"]').textContent(), "")
  assert.match((await page.locator("[data-comparable-table]").textContent()) ?? "", /Trail Notes 01/)

  // 3. Oversize payload -> plain text fallback
  await page.getByTestId("scenario-oversize").click()
  assert.equal(await page.locator("[data-comparable-table]").count(), 0, "Oversize payload must not render a card")
  assert.match((await page.getByTestId("fallback-reason").textContent()) ?? "", /too_large/)
  assert.equal(await page.getByTestId("plain-text-fallback").locator("pre").count(), 1)

  assert.equal(await page.getByTestId("plain-text-fallback").locator("pre").textContent(), makeOversizeMarkdown())

  // 4. Malformed JSON -> plain text fallback
  await page.getByTestId("scenario-malformed-json").click()
  assert.equal(await page.locator("[data-comparable-table]").count(), 0, "Malformed JSON must not render a card")
  assert.match((await page.getByTestId("fallback-reason").textContent()) ?? "", /malformed_json/)
  assert.equal(await page.getByTestId("plain-text-fallback").locator("pre").count(), 1)

  // Return to Markdown + disconnect/replay card for screenshot & ProposalBlock verification
  await page.getByTestId("scenario-markdown-replay").click()
  await page.waitForSelector("[data-comparable-table]")

  // 5. Real Open Design System ProposalBlock + DocumentLink rendered
  assert.ok((await page.locator('[data-proposal-surface="plan"]').count()) === 1, "Proposal surface must render")
  assert.ok((await page.locator('a[href="#reading-list"]').count()) >= 1, "DocumentLink must render")

  // Rapid double-click executes underlying action ONLY ONCE
  await page.getByTestId("trigger-double-click").click()
  const clickReport = (await page.getByTestId("double-click-report").textContent()) ?? ""
  assert.match(clickReport, /Click 1: accepted \(a_/)
  assert.match(clickReport, /Click 2 in same task: pending/)
  // Wait for action settlement (80ms timer in page.tsx)
  await page.waitForTimeout(200)
  assert.match((await page.getByTestId("service-calls").textContent()) ?? "", /Service executions:\s*1/)
  assert.match((await page.locator('[data-proposal-surface="plan"]').textContent()) ?? "", /Added 4 books to Reading list\./)

  // Late stale update (revision 1) + late stale failure must NOT overwrite newer state (revision 3, done)
  await page.getByTestId("inject-stale").click()
  const staleReport = (await page.getByTestId("stale-report").textContent()) ?? ""
  assert.match(staleReport, /Revision 1 update: stale/)
  assert.match(staleReport, /late action failure: stale/)
  assert.match(staleReport, /live revision: 3/)
  assert.equal(await page.getByTestId("plan-summary").textContent(), "Reading list synced (revision 3)")
  assert.doesNotMatch((await page.locator('[data-proposal-surface="plan"]').textContent()) ?? "", /STALE/)

  if (screenshotPath) {
    mkdirSync(dirname(screenshotPath), { recursive: true })
    await page.screenshot({ path: screenshotPath, fullPage: true })
  }

  // 6. Cohesive dark mode at 1280px and 390px: page, panel, buttons, card, and ProposalBlock all follow dark theme
  await page.emulateMedia({ colorScheme: "dark" })
  await page.waitForTimeout(80)
  const dark1280 = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 1
    canvas.height = 1
    const ctx = canvas.getContext("2d")
    const toRgb = (cssColor) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = cssColor
      ctx.fillRect(0, 0, 1, 1)
      const d = ctx.getImageData(0, 0, 1, 1).data
      return [d[0], d[1], d[2]]
    }
    const bodyBg = getComputedStyle(document.body).backgroundColor
    const panelBg = getComputedStyle(document.querySelector(".panel")).backgroundColor
    const cardBg = getComputedStyle(document.querySelector("[data-comparable-table]")).backgroundColor
    const buttonBg = getComputedStyle(document.querySelector(".controls button:not([aria-pressed='true'])")).backgroundColor
    const proposalEl = document.querySelector('[data-proposal-surface="plan"] article, [data-proposal-surface="plan"] section, [data-proposal-surface="plan"] > div:last-child')
    const proposalBg = proposalEl ? getComputedStyle(proposalEl).backgroundColor : panelBg
    return {
      hasDarkClass: document.documentElement.classList.contains("dark"),
      surfaces: [
        ["bodyBg", bodyBg, toRgb(bodyBg)],
        ["panelBg", panelBg, toRgb(panelBg)],
        ["cardBg", cardBg, toRgb(cardBg)],
        ["buttonBg", buttonBg, toRgb(buttonBg)],
        ["proposalBg", proposalBg, toRgb(proposalBg)],
      ],
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    }
  })
  assert.equal(dark1280.hasDarkClass, true, "html.dark must be active in dark mode")
  assert.ok(dark1280.docOverflow <= 0, `Dark 1280px overflowed by ${dark1280.docOverflow}px`)
  for (const [name, color, rgb] of dark1280.surfaces) {
    assert.ok(relLuminance(rgb) < 0.2, `Expected dark surface for ${name} (${color} -> ${rgb}), got luminance ${relLuminance(rgb).toFixed(3)}`)
  }

  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(80)
  const dark390Overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  assert.ok(dark390Overflow <= 0, `Dark 390px overflowed horizontally by ${dark390Overflow}px`)

  if (darkScreenshotPath) {
    mkdirSync(dirname(darkScreenshotPath), { recursive: true })
    await page.screenshot({ path: darkScreenshotPath, fullPage: true })
  }

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`)
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join("; ")}`)
  console.log("end-to-end-card browser verification passed (0 console errors, 0 page errors)")
} finally {
  await browser.close()
  close()
}
