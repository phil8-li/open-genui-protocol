// Pictures of the interesting states: node tests/screenshots.mjs <folder>
import { mkdirSync } from "node:fs"
import { open } from "./browser.mjs"

const folder = process.argv[2] ?? "screenshots"
mkdirSync(folder, { recursive: true })
for (const width of [390, 1440]) for (const dark of [false, true]) {
  const app = await open({ width, height: width === 390 ? 844 : 1000, dark, unreadable: ["route"] }), { page, control, workspace } = app
  const shot = name => page.screenshot({ path: `${folder}/${width}-${dark ? "dark" : "light"}-${name}.png`, fullPage: true })
  await shot("1-empty")
  await page.getByRole("button", { name: "Start the agents" }).click()
  await control("travel/name").fill("Ana Silva")
  await control("travel/hotel").selectOption("garden-court")
  await control("travel/more").click()
  await control("travel/note").fill("Late arrival, after 22:00")
  await page.locator('[data-surface="route"] .scene').waitFor()
  await shot("2-working-and-failed-agent")
  workspace.change("travel", [{ op: "set", nodeId: "hotel", props: { value: "harbor-house" } }])
  await page.locator(".conflict").first().waitFor()
  await page.getByRole("button", { name: "Cancel: Cost watcher" }).click()
  await page.getByRole("button", { name: "Start Route guide again" }).click()
  await page.locator('[data-surface="route"] [data-degraded="map"]').waitFor()
  await shot("3-two-values-fallback-cancelled")
  // The price changes on its way to the service.
  await page.route("**/actions", async route => {
    workspace.change("travel", [{ op: "data", path: "/offer", value: { id: "offer-90", total: "$1,290" } }])
    await route.continue()
  }, { times: 1 })
  await control("travel/book").click()
  await page.locator('[data-surface="travel"] .action[data-state="rejected"]').waitFor()
  workspace.service.setMode("slow")
  await control("approval/approve").click()
  await page.locator('[data-surface="approval"] [aria-busy]').waitFor()
  await shot("4-refused-and-pending")
  await page.route("**/streams*", route => route.abort())
  app.cut()
  await page.locator('[data-connection="lost"]').waitFor()
  await shot("5-connection-lost")
  await page.unroute("**/streams*")
  await page.locator('[data-connection="open"]').waitFor()
  await page.getByText(/The offer is closed/).waitFor()
  await shot("6-settled")
  await page.evaluate(() => { document.documentElement.dir = "rtl" })
  await shot("7-right-to-left")
  await page.evaluate(() => { document.documentElement.dir = "ltr"; document.documentElement.style.setProperty("--native-text-scale", "2") })
  await shot("8-text-of-twice-the-size")
  console.log(width, dark ? "dark" : "light", "done", app.errors)
  await app.close()
}
