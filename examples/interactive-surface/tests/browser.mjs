// Starts the example and a Chromium for the browser tests. CHROME_BIN names another browser.
import { existsSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { chromium } from "playwright-core"
import { serve } from "../server.mjs"

export function browserPath() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN
  const cache = `${homedir()}/Library/Caches/ms-playwright`
  const shell = existsSync(cache) ? readdirSync(cache).filter(name => name.startsWith("chromium_headless_shell-")).sort().at(-1) : undefined
  const local = shell && `${cache}/${shell}/chrome-headless-shell-mac-arm64/chrome-headless-shell`
  return local && existsSync(local) ? local : "/usr/bin/google-chrome"
}

/** A server that stays open after a failed test would keep Node.js running for ever. */
const running = new Set()
export const closeAll = async () => { for (const app of [...running]) await app.close() }

export async function open({ width = 1440, height = 1000, dark = false, browser, before, ...options } = {}) {
  const app = await serve({ port: 0, ...options })
  const own = browser ?? await chromium.launch({ executablePath: browserPath() })
  const context = await own.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", deviceScaleFactor: 1, reducedMotion: "reduce" })
  const page = await context.newPage(), errors = []
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()) })
  page.on("pageerror", error => errors.push(error.message))
  await before?.(page)
  await page.goto(app.url)
  const opened = {
    ...app, page, context, errors, browser: own,
    control: id => page.locator(`[data-control="${id}"]`),
    async start() {
      await page.getByRole("button", { name: "Start the agents" }).click()
      await page.locator('[data-surface="route"] h2').waitFor()
    },
    async close() { running.delete(opened); await context.close(); if (!browser) await own.close(); app.close() },
  }
  running.add(opened)
  return opened
}
