// Real-browser verification for ComparableTableCard (./react).
// Usage:
//   CHROME_BIN=/path/to/chrome node tests/comparable-table-browser.mjs [--screenshots <dir>]
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { extname, join, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { inflateSync } from "node:zlib"

const argv = process.argv.slice(2)
function flag(name, fallback = null) {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback
}

const screenshotDir = flag("screenshots", null)
const rootDir = resolve(new URL("..", import.meta.url).pathname.replaceAll("%20", " "))
if (!existsSync(join(rootDir, "dist/react-comparable-table.js"))) {
  console.error("Missing dist/react-comparable-table.js. Run `npm run build` first.")
  process.exit(2)
}

const chromeBin = process.env.CHROME_BIN ?? "/usr/bin/google-chrome"
const playwrightModule = process.env.PLAYWRIGHT_MODULE
if (!existsSync(chromeBin)) {
  console.error(`No Chromium at ${chromeBin}. Example:\n  export CHROME_BIN=/path/to/chrome`)
  process.exit(2)
}

function buildCjsEsm(name) {
  const read = (rel) => readFileSync(join(rootDir, "node_modules", rel), "utf8")
  if (name === "react.js") {
    const code = read("react/cjs/react.production.js")
    return `
const process = { env: { NODE_ENV: "production" } };
const module = { exports: {} }, exports = module.exports;
(function(exports, require, module, process) {
${code}
})(exports, () => { throw new Error("unexpected require"); }, module, process);
const R = module.exports;
export default R;
export const { Fragment, StrictMode, createElement, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = R;
`
  }
  if (name === "react-dom-client.js") {
    const sched = read("scheduler/cjs/scheduler.production.js")
    const rdom = read("react-dom/cjs/react-dom.production.js")
    const client = read("react-dom/cjs/react-dom-client.production.js")
    return `
import React from "/__esm__/react.js";
const process = { env: { NODE_ENV: "production" } };
function load(fn, req) { const m = { exports: {} }; fn(m.exports, req, m, process); return m.exports; }
const scheduler = load(function(exports, require, module, process) { ${sched} }, () => { throw new Error("unexpected"); });
const reactDom = load(function(exports, require, module, process) { ${rdom} }, (id) => id === "react" ? React : (() => { throw new Error(id); })());
const reactDomClient = load(function(exports, require, module, process) { ${client} }, (id) => {
  if (id === "react") return React;
  if (id === "react-dom") return reactDom;
  if (id === "scheduler") return scheduler;
  throw new Error("unexpected require: " + id);
});
export default reactDomClient;
export const { createRoot, hydrateRoot } = reactDomClient;
`
  }
  return null
}

// Minimal PNG decoder (RGBA / RGB, 8-bit non-interlaced) to inspect real rendered pixels in forced-colors mode.
function decodePng(buf) {
  assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "Expected PNG signature")
  let width = 0
  let height = 0
  let colorType = 6
  const idat = []
  let offset = 8
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii")
    const data = buf.subarray(offset + 8, offset + 8 + len)
    if (type === "IHDR") {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      colorType = data[9]
    } else if (type === "IDAT") {
      idat.push(data)
    } else if (type === "IEND") {
      break
    }
    offset += 12 + len
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * bpp
  const out = Buffer.alloc(height * stride)
  const paeth = (a, b, c) => {
    const p = a + b - c
    const pa = Math.abs(p - a)
    const pb = Math.abs(p - b)
    const pc = Math.abs(p - c)
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
  }
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const rowStart = y * (stride + 1) + 1
    const outStart = y * stride
    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + x]
      const a = x >= bpp ? out[outStart + x - bpp] : 0
      const b = y > 0 ? out[outStart - stride + x] : 0
      const c = x >= bpp && y > 0 ? out[outStart - stride + x - bpp] : 0
      let recon = val
      if (filter === 1) recon = (val + a) & 0xff
      else if (filter === 2) recon = (val + b) & 0xff
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff
      else if (filter === 4) recon = (val + paeth(a, b, c)) & 0xff
      out[outStart + x] = recon
    }
  }
  return {
    width,
    height,
    pixel(x, y) {
      const px = Math.max(0, Math.min(width - 1, Math.round(x)))
      const py = Math.max(0, Math.min(height - 1, Math.round(y)))
      const idx = (py * width + px) * bpp
      return [out[idx], out[idx + 1], out[idx + 2]]
    },
  }
}

function parseRgb(str) {
  const text = String(str)
  const rgb = text.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/)
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
  const srgb = text.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/)
  if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255]
  return null
}

function relLuminance([r, g, b]) {
  const lin = [r, g, b].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

function blendRgb(fg, bg, alpha) {
  const a = Math.max(0, Math.min(1, alpha))
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
  ]
}

function contrastRatio(c1, c2) {
  const l1 = relLuminance(c1)
  const l2 = relLuminance(c2)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split("?")[0])
  const headers = { "Cache-Control": "no-store" }
  if (path === "/favicon.ico" || path === "/favicon.svg") {
    res.writeHead(204, headers)
    return res.end()
  }
  if (path === "/__page__") {
    res.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" })
    return res.end(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>comparable-table-browser</title>
<script type="importmap">
{ "imports": { "react": "/__esm__/react.js", "react-dom/client": "/__esm__/react-dom-client.js" } }
</script>
<style>
  html, body { margin: 0; padding: 0; }
  body {
    padding: 20px;
    background: Canvas;
    color: CanvasText;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  body[data-theme="light"] { color-scheme: light; background: #f8f9fb; color: #111318; }
  body[data-theme="dark"] { color-scheme: dark; background: #0f1117; color: #f2f3f7; }
  @media (prefers-color-scheme: dark) {
    body:not([data-theme="light"]) { background: #0f1117; color: #f2f3f7; }
  }
  main { max-width: 780px; margin: 0 auto; }
</style>
</head>
<body><main id="root"></main></body>
</html>`)
  }
  if (path.startsWith("/__esm__/")) {
    const js = buildCjsEsm(path.slice("/__esm__/".length))
    if (!js) { res.writeHead(404); return res.end() }
    res.writeHead(200, { ...headers, "Content-Type": "text/javascript; charset=utf-8" })
    return res.end(js)
  }
  const file = resolve(rootDir, "." + path)
  if (!file.startsWith(rootDir + sep) || !existsSync(file)) {
    res.writeHead(404, headers)
    return res.end()
  }
  const ext = extname(file)
  const ct = /m?js$/.test(ext) ? "text/javascript; charset=utf-8" : ext === ".css" ? "text/css" : "text/plain"
  res.writeHead(200, { ...headers, "Content-Type": ct })
  res.end(readFileSync(file))
})

await new Promise((ok) => server.listen(0, "127.0.0.1", ok))
const baseUrl = `http://127.0.0.1:${server.address().port}`
const { chromium } = await import(playwrightModule ? pathToFileURL(playwrightModule).href : "playwright-core")
const browser = await chromium.launch({ executablePath: chromeBin })

const errors = []
let checks = 0

try {
  if (screenshotDir) mkdirSync(screenshotDir, { recursive: true })

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.on("pageerror", (e) => errors.push(`pageerror: ${String(e)}`))
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`)
  })

  await page.goto(`${baseUrl}/__page__`)

  // Mount harness helpers inside the page.
  await page.evaluate(async () => {
    const React = await import("react")
    const ReactDOMClient = await import("react-dom/client")
    const { ComparableTableCard } = await import("/dist/react-comparable-table.js")
    const { createSurfaceSession } = await import("/dist/surface.js")
    const { Surface } = await import("/dist/react.js")
    const { installGenUITheme } = await import("/dist/theme.js")

    window.__kit = { React, ReactDOMClient, ComparableTableCard, createSurfaceSession, Surface, installGenUITheme }
    window.__root = ReactDOMClient.createRoot(document.querySelector("#root"))
    window.__unmountTheme = null
  })

  // ------------------------------------------------------------------ 1. Sort cycle, ties, missing values, keyboard, immutability, zero-based bars
  const sortResult = await page.evaluate(async () => {
    const { React, ComparableTableCard } = window.__kit
    const deepFreeze = (obj) => {
      if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
        Object.freeze(obj)
        for (const k of Object.keys(obj)) deepFreeze(obj[k])
      }
      return obj
    }
    const model = deepFreeze({
      surfaceId: "transit",
      epoch: "t-sort-1",
      label: "Ways to the museum",
      columns: [
        { key: "c1", label: "Route", align: "start" },
        { key: "c2", label: "Time", align: "end", unit: "min" },
        { key: "c3", label: "Fare", align: "end", unit: "USD" },
      ],
      rows: [
        { id: "r1", cells: { c1: "Tram 4", c2: "24 min", c3: "$2.50" }, values: { c2: 24, c3: 2.5 } },
        { id: "r2", cells: { c1: "Bus 9", c2: "30 min", c3: "$2.00" }, values: { c2: 30, c3: 2 } },
        { id: "r3", cells: { c1: "Bike path", c2: "24 min", c3: "$0.00" }, values: { c2: 24, c3: 0 } },
        { id: "r4", cells: { c1: "Ferry", c2: "15 min", c3: "$5.00" }, values: { c2: 15, c3: 5 } },
        { id: "r5", cells: { c1: "Shuttle", c2: "—", c3: "" }, values: {} },
      ],
    })
    window.__modelBefore = JSON.stringify(model)
    window.__model = model

    const announcements = []
    window.__announcements = announcements
    window.__root.render(
      React.createElement(ComparableTableCard, {
        table: model,
        announce: (col, dir) => {
          const msg = `${col}:${dir}`
          announcements.push(msg)
          return msg
        },
      }),
    )
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

    const readState = () => {
      const ths = [...document.querySelectorAll("thead th")]
      const rows = [...document.querySelectorAll("tbody tr")].map((tr) => tr.dataset.rowId)
      const status = document.querySelector('[role="status"]')?.textContent ?? ""
      return {
        cardCount: document.querySelectorAll("[data-comparable-table]").length,
        cardAliasCount: document.querySelectorAll("[data-comparable-card]").length,
        headers: ths.map((th) => ({
          scope: th.getAttribute("scope"),
          ariaSort: th.getAttribute("aria-sort"),
          hasButton: Boolean(th.querySelector("button")),
          text: th.textContent,
        })),
        rows,
        status,
      }
    }

    const initial = readState()

    // Measure zero-based bar ratios for Fare (max = 5) and Time (max = 30).
    const measureBars = (colIndex) => {
      const cells = [...document.querySelectorAll(`tbody tr`)].map((tr) => tr.children[colIndex])
      return cells.map((cell) => {
        const bar = cell.querySelector("[data-bar]")
        return {
          value: cell.getAttribute("data-value"),
          barWidth: bar ? bar.getBoundingClientRect().width : null,
          barHeight: bar ? bar.getBoundingClientRect().height : null,
        }
      })
    }
    const timeBars = measureBars(1)
    const fareBars = measureBars(2)

    // Measure button bounding boxes.
    const buttons = [...document.querySelectorAll("thead th button")]
    const buttonBoxes = buttons.map((b) => {
      const r = b.getBoundingClientRect()
      return { width: r.width, height: r.height }
    })

    return { initial, timeBars, fareBars, buttonBoxes }
  })

  assert.equal(sortResult.initial.cardCount, 1)
  assert.equal(sortResult.initial.cardAliasCount, 1)
  assert.equal(sortResult.initial.headers[0].scope, "col")
  assert.equal(sortResult.initial.headers[0].ariaSort, null)
  assert.equal(sortResult.initial.headers[0].hasButton, false)
  assert.equal(sortResult.initial.headers[1].ariaSort, "none")
  assert.equal(sortResult.initial.headers[1].hasButton, true)
  assert.equal(sortResult.initial.headers[2].ariaSort, "none")
  assert.equal(sortResult.initial.headers[2].hasButton, true)
  assert.deepEqual(sortResult.initial.rows, ["r1", "r2", "r3", "r4", "r5"])
  assert.equal(sortResult.initial.status, "")

  // Hit target >= 44x44px.
  for (const box of sortResult.buttonBoxes) {
    assert.ok(box.width >= 44, `Expected button width >= 44, got ${box.width}`)
    assert.ok(box.height >= 44, `Expected button height >= 44, got ${box.height}`)
  }

  // Zero-based bar width ratios exact.
  const maxTimeBar = sortResult.timeBars[1].barWidth // 30 min
  assert.ok(maxTimeBar > 20, `Expected visible max bar width, got ${maxTimeBar}`)
  assert.ok(Math.abs(sortResult.timeBars[0].barWidth / maxTimeBar - 24 / 30) < 0.02)
  assert.ok(Math.abs(sortResult.timeBars[3].barWidth / maxTimeBar - 15 / 30) < 0.02)
  assert.equal(sortResult.timeBars[4].barWidth, null) // missing value -> no bar

  const maxFareBar = sortResult.fareBars[3].barWidth // $5.00
  assert.ok(maxFareBar > 20)
  assert.ok(Math.abs(sortResult.fareBars[0].barWidth / maxFareBar - 2.5 / 5) < 0.02)
  assert.ok(Math.abs(sortResult.fareBars[1].barWidth / maxFareBar - 2 / 5) < 0.02)
  assert.equal(sortResult.fareBars[2].barWidth, 0) // $0.00 -> 0px bar (anchored at 0!)
  assert.equal(sortResult.fareBars[4].barWidth, null) // missing value -> no bar
  checks += 1

  // Click Fare header button 3 times: ascending -> descending -> original.
  const fareBtn = page.locator("thead th:nth-child(3) button")
  const timeBtn = page.locator("thead th:nth-child(2) button")

  const readSortView = () =>
    page.evaluate(() => ({
      timeSort: document.querySelector("thead th:nth-child(2)")?.getAttribute("aria-sort"),
      fareSort: document.querySelector("thead th:nth-child(3)")?.getAttribute("aria-sort"),
      rows: [...document.querySelectorAll("tbody tr")].map((tr) => tr.dataset.rowId),
      status: document.querySelector('[role="status"]')?.textContent ?? "",
      modelUnchanged: JSON.stringify(window.__model) === window.__modelBefore,
    }))

  await fareBtn.click()
  let state = await readSortView()
  assert.equal(state.fareSort, "ascending")
  assert.equal(state.timeSort, "none")
  assert.deepEqual(state.rows, ["r3", "r2", "r1", "r4", "r5"]) // missing r5 stays LAST
  assert.equal(state.status, "Fare:ascending")
  assert.equal(state.modelUnchanged, true)

  await fareBtn.click()
  state = await readSortView()
  assert.equal(state.fareSort, "descending")
  assert.equal(state.timeSort, "none")
  assert.deepEqual(state.rows, ["r4", "r1", "r2", "r3", "r5"]) // missing r5 stays LAST
  assert.equal(state.status, "Fare:descending")
  assert.equal(state.modelUnchanged, true)

  await fareBtn.click()
  state = await readSortView()
  assert.equal(state.fareSort, "none")
  assert.deepEqual(state.rows, ["r1", "r2", "r3", "r4", "r5"]) // exact original order
  assert.equal(state.status, "Fare:none")
  assert.equal(state.modelUnchanged, true)

  // Stable tie ordering on Time (r1 and r3 both 24 min: r1 must stay before r3 in both directions!).
  await timeBtn.click()
  state = await readSortView()
  assert.equal(state.timeSort, "ascending")
  assert.deepEqual(state.rows, ["r4", "r1", "r3", "r2", "r5"])

  await timeBtn.click()
  state = await readSortView()
  assert.equal(state.timeSort, "descending")
  assert.deepEqual(state.rows, ["r2", "r1", "r3", "r4", "r5"])

  await timeBtn.click()
  state = await readSortView()
  assert.equal(state.timeSort, "none")
  assert.deepEqual(state.rows, ["r1", "r2", "r3", "r4", "r5"])
  checks += 1

  // Keyboard navigation: Tab -> visible focus ring -> Enter cycles -> Space cycles.
  await page.locator("caption").click()
  await page.keyboard.press("Tab")
  const focusInfo = await page.evaluate(() => {
    const active = document.activeElement
    const cs = active ? getComputedStyle(active) : null
    return {
      tag: active?.tagName,
      text: active?.textContent,
      outlineStyle: cs?.outlineStyle,
      outlineWidth: parseFloat(cs?.outlineWidth ?? "0"),
      outlineOffset: cs?.outlineOffset,
    }
  })
  assert.equal(focusInfo.tag, "BUTTON")
  assert.match(focusInfo.text, /Time/)
  assert.notEqual(focusInfo.outlineStyle, "none", "Expected visible focus-visible ring")
  assert.ok(focusInfo.outlineWidth > 0, `Expected outlineWidth > 0, got ${focusInfo.outlineWidth}`)
  assert.equal(focusInfo.outlineOffset, "-2px")

  // Press Enter 3 times on focused Time button.
  await page.keyboard.press("Enter")
  assert.equal((await readSortView()).timeSort, "ascending")
  await page.keyboard.press("Enter")
  assert.equal((await readSortView()).timeSort, "descending")
  await page.keyboard.press("Enter")
  assert.equal((await readSortView()).timeSort, "none")

  // Tab to Fare button and press Space 3 times.
  await page.keyboard.press("Tab")
  const secondFocused = await page.evaluate(() => document.activeElement?.textContent ?? "")
  assert.match(secondFocused, /Fare/)
  await page.keyboard.press("Space")
  assert.equal((await readSortView()).fareSort, "ascending")
  await page.keyboard.press("Space")
  assert.equal((await readSortView()).fareSort, "descending")
  await page.keyboard.press("Space")
  assert.equal((await readSortView()).fareSort, "none")
  checks += 1

  // ------------------------------------------------------------------ 2. Non-comparable table has no card border, no buttons, no bars
  const plainCheck = await page.evaluate(async () => {
    const { React, ComparableTableCard } = window.__kit
    window.__root.render(
      React.createElement(ComparableTableCard, {
        table: {
          surfaceId: "plain",
          epoch: "t-plain",
          label: "Reading notes",
          columns: [
            { key: "c1", label: "Title", align: "start" },
            { key: "c2", label: "Category", align: "start" },
          ],
          rows: [
            { id: "r1", cells: { c1: "Harbor Guide", c2: "Travel" }, values: {} },
            { id: "r2", cells: { c1: "Cloud Atlas Notes", c2: "Reading" }, values: {} },
          ],
        },
      }),
    )
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    return {
      cards: document.querySelectorAll("[data-comparable-table]").length,
      cardAliases: document.querySelectorAll("[data-comparable-card]").length,
      tables: document.querySelectorAll("table").length,
      buttons: document.querySelectorAll("button").length,
      bars: document.querySelectorAll("[data-bar]").length,
      ariaSorts: document.querySelectorAll("[aria-sort]").length,
    }
  })
  assert.deepEqual(plainCheck, { cards: 0, cardAliases: 0, tables: 1, buttons: 0, bars: 0, ariaSorts: 0 })
  checks += 1

  // ------------------------------------------------------------------ 3. Streaming + mid-stream disconnect & replay + new session + Surface integration
  const streamReport = await page.evaluate(async () => {
    const { React, ComparableTableCard, createSurfaceSession, Surface } = window.__kit
    const session = createSurfaceSession()
    const events = [
      {
        v: 2,
        type: "surface.started",
        data: {
          surfaceId: "table",
          epoch: "t-stream-1",
          revision: 0,
          root: {
            children: [
              {
                id: "t",
                type: "table",
                label: "Ways to the museum",
                columns: [
                  { key: "c1", label: "Route" },
                  { key: "c2", label: "Time", align: "end", unit: "min" },
                  { key: "c3", label: "Fare", align: "end", unit: "USD" },
                ],
                children: [],
              },
            ],
          },
        },
      },
      {
        v: 2,
        type: "surface.updated",
        data: {
          surfaceId: "table",
          epoch: "t-stream-1",
          baseRevision: 0,
          nextRevision: 1,
          patch: [
            { op: "insert", parentId: "t", node: { id: "r1", type: "row", cells: { c1: "Tram 4", c2: "24 min", c3: "$2.50" }, values: { c2: 24, c3: 2.5 } } },
            { op: "insert", parentId: "t", node: { id: "r2", type: "row", cells: { c1: "Bus 9", c2: "31 min", c3: "$2.00" }, values: { c2: 31, c3: 2 } } },
          ],
        },
      },
      {
        v: 2,
        type: "surface.updated",
        data: {
          surfaceId: "table",
          epoch: "t-stream-1",
          baseRevision: 1,
          nextRevision: 2,
          patch: [
            { op: "insert", parentId: "t", node: { id: "r3", type: "row", cells: { c1: "Walk", c2: "45 min", c3: "$0.00" }, values: { c2: 45, c3: 0 } } },
            { op: "insert", parentId: "t", node: { id: "r4", type: "row", cells: { c1: "Ferry", c2: "18 min", c3: "$6.25" }, values: { c2: 18, c3: 6.25 } } },
          ],
        },
      },
      {
        v: 2,
        type: "surface.completed",
        data: { surfaceId: "table", epoch: "t-stream-1", revision: 2 },
      },
    ]

    const waitFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const snapshotDom = () => ({
      cards: document.querySelectorAll("[data-comparable-table]").length,
      cardAliases: document.querySelectorAll("[data-comparable-card]").length,
      busy: document.querySelector("table")?.getAttribute("aria-busy") ?? null,
      rows: [...document.querySelectorAll("tbody tr")].map((tr) => tr.dataset.rowId),
      fareSort: document.querySelector("thead th:nth-child(3)")?.getAttribute("aria-sort") ?? null,
    })

    window.__root.render(React.createElement(ComparableTableCard, { session, surfaceId: "table" }))
    await waitFrame()
    const beforeStart = snapshotDom()

    session.receive(events[0])
    await waitFrame()
    const afterStart = snapshotDom()

    session.receive(events[1])
    await waitFrame()
    const afterChunk1 = snapshotDom()

    // User clicks Fare to sort ascending mid-stream.
    const checkpointBeforeSort = JSON.stringify(session.checkpoint())
    document.querySelector("thead th:nth-child(3) button").click()
    await waitFrame()
    const afterMidStreamSort = snapshotDom()
    const checkpointAfterSort = JSON.stringify(session.checkpoint())

    // Disconnect & full replay from event 0 into the same session.
    const replay0 = session.receive(events[0]).outcome
    const replay1 = session.receive(events[1]).outcome
    await waitFrame()
    const afterReplay = snapshotDom()

    // Remaining chunk arrives: new rows land in their sorted position!
    session.receive(events[2])
    await waitFrame()
    const afterChunk2 = snapshotDom()

    // Complete event clears aria-busy.
    session.receive(events[3])
    await waitFrame()
    const afterComplete = snapshotDom()

    // Reconnect with a brand-new session replaying all events.
    const session2 = createSurfaceSession()
    for (const ev of events) session2.receive(ev)
    window.__root.render(React.createElement(ComparableTableCard, { session: session2, surfaceId: "table" }))
    await waitFrame()
    const afterNewSession = snapshotDom()

    // Removing unit from the sorted column resets sort to original order.
    session2.receive({
      v: 2,
      type: "surface.updated",
      data: {
        surfaceId: "table",
        epoch: "t-stream-1",
        baseRevision: 2,
        nextRevision: 3,
        patch: [
          {
            op: "set",
            nodeId: "t",
            props: {
              columns: [
                { key: "c1", label: "Route" },
                { key: "c2", label: "Time", align: "end", unit: "min" },
                { key: "c3", label: "Fare", align: "end" },
              ],
            },
          },
        ],
      },
    })
    await waitFrame()
    const afterUnitRemoved = snapshotDom()

    // Also verify usage inside <Surface components={{ table: ... }}>.
    const session3 = createSurfaceSession()
    for (const ev of events) session3.receive(ev)
    window.__root.render(
      React.createElement(Surface, {
        session: session3,
        surfaceId: "table",
        components: {
          table: ({ node, view }) =>
            React.createElement(ComparableTableCard, { session: session3, surfaceId: view.id, nodeId: node.id }),
        },
      }),
    )
    await waitFrame()
    const insideSurface = {
      cards: document.querySelectorAll("[data-comparable-table]").length,
      fallbacks: document.querySelectorAll("[data-fallback]").length,
      rows: document.querySelectorAll("tbody tr").length,
    }

    session.dispose()
    session2.dispose()
    session3.dispose()

    return {
      beforeStart,
      afterStart,
      afterChunk1,
      afterMidStreamSort,
      checkpointUnchanged: checkpointBeforeSort === checkpointAfterSort,
      replay0,
      replay1,
      afterReplay,
      afterChunk2,
      afterComplete,
      afterNewSession,
      afterUnitRemoved,
      insideSurface,
    }
  })

  assert.equal(streamReport.beforeStart.cards, 0)
  assert.equal(streamReport.afterStart.cards, 1)
  assert.equal(streamReport.afterStart.cardAliases, 1)
  assert.equal(streamReport.afterStart.busy, "true")
  assert.equal(streamReport.afterChunk1.cards, 1)
  assert.equal(streamReport.afterChunk1.busy, "true")
  assert.deepEqual(streamReport.afterChunk1.rows, ["r1", "r2"])
  assert.equal(streamReport.afterMidStreamSort.fareSort, "ascending")
  assert.deepEqual(streamReport.afterMidStreamSort.rows, ["r2", "r1"])
  assert.equal(streamReport.checkpointUnchanged, true)
  assert.equal(streamReport.replay0, "stale")
  assert.equal(streamReport.replay1, "stale")
  assert.equal(streamReport.afterReplay.cards, 1)
  assert.equal(streamReport.afterReplay.cardAliases, 1)
  assert.deepEqual(streamReport.afterReplay.rows, ["r2", "r1"])
  assert.equal(streamReport.afterChunk2.cards, 1)
  assert.deepEqual(streamReport.afterChunk2.rows, ["r3", "r2", "r1", "r4"]) // $0, $2, $2.50, $6.25
  assert.equal(streamReport.afterComplete.cards, 1)
  assert.equal(streamReport.afterComplete.busy, null)
  assert.equal(streamReport.afterNewSession.cards, 1)
  assert.equal(streamReport.afterNewSession.cardAliases, 1)
  assert.equal(streamReport.afterNewSession.rows.length, 4)
  assert.equal(streamReport.afterUnitRemoved.fareSort, null)
  assert.deepEqual(streamReport.afterUnitRemoved.rows, ["r1", "r2", "r3", "r4"]) // reset to original
  assert.deepEqual(streamReport.insideSurface, { cards: 1, fallbacks: 0, rows: 4 })
  checks += 1

  // ------------------------------------------------------------------ 3b. Failed stream alert (Opus M3), table identity sort reset (Neon F3), and keyboard scroll region (Neon F4)
  const extraChecks = await page.evaluate(async () => {
    const { React, ComparableTableCard, createSurfaceSession } = window.__kit
    const waitFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

    // Opus M3: surface.failed renders role="alert" with error code & message (and default fallback + custom renderAlert)
    const failSession = createSurfaceSession()
    failSession.receive({
      v: 2,
      type: "surface.started",
      data: {
        surfaceId: "fail-1",
        epoch: "ef-1",
        revision: 0,
        root: {
          children: [
            {
              id: "t",
              type: "table",
              label: "Routes",
              columns: [
                { key: "c1", label: "Route" },
                { key: "c2", label: "Time", align: "end", unit: "min" },
              ],
              children: [
                { id: "r1", type: "row", cells: { c1: "Tram", c2: "12 min" }, values: { c2: 12 } },
                { id: "r2", type: "row", cells: { c1: "Bus", c2: "25 min" }, values: { c2: 25 } },
              ],
            },
          ],
        },
      },
    })
    failSession.receive({
      v: 2,
      type: "surface.failed",
      data: {
        surfaceId: "fail-1",
        epoch: "ef-1",
        revision: 0,
        error: { code: "timeout", message: "It took too long." },
      },
    })
    window.__root.render(React.createElement(ComparableTableCard, { session: failSession, surfaceId: "fail-1" }))
    await waitFrame()
    const alertEl = document.querySelector('[role="alert"][data-comparable-alert="true"]')
    const failedAlertText = alertEl?.textContent ?? null
    const failedBusy = document.querySelector("table")?.getAttribute("aria-busy") ?? null
    const failedRowCount = document.querySelectorAll("tbody tr").length

    // Custom renderAlert override
    window.__root.render(
      React.createElement(ComparableTableCard, {
        session: failSession,
        surfaceId: "fail-1",
        renderAlert: (info) =>
          React.createElement("div", { role: "alert", "data-custom-alert": "true" }, `Custom:${info.error?.code}`),
      }),
    )
    await waitFrame()
    const customAlertText = document.querySelector('[role="alert"][data-custom-alert="true"]')?.textContent ?? null

    // Neon F3: sorting table A then switching to table B resets aria-sort and [role="status"]
    const sA = createSurfaceSession()
    sA.receive({
      v: 2,
      type: "surface.started",
      data: {
        surfaceId: "card",
        epoch: "epoch-a",
        revision: 0,
        root: {
          children: [
            {
              id: "t",
              type: "table",
              label: "Transit",
              columns: [
                { key: "c1", label: "Route" },
                { key: "c2", label: "Time", align: "end", unit: "min" },
              ],
              children: [
                { id: "r1", type: "row", cells: { c1: "Bus", c2: "30 min" }, values: { c2: 30 } },
                { id: "r2", type: "row", cells: { c1: "Tram", c2: "15 min" }, values: { c2: 15 } },
              ],
            },
          ],
        },
      },
    })
    const sB = createSurfaceSession()
    sB.receive({
      v: 2,
      type: "surface.started",
      data: {
        surfaceId: "card",
        epoch: "epoch-b",
        revision: 0,
        root: {
          children: [
            {
              id: "t",
              type: "table",
              label: "Books",
              columns: [
                { key: "c1", label: "Title" },
                { key: "c2", label: "Pages", align: "end", unit: "pages" },
              ],
              children: [
                { id: "r1", type: "row", cells: { c1: "Atlas", c2: "420 pages" }, values: { c2: 420 } },
                { id: "r2", type: "row", cells: { c1: "Notes", c2: "180 pages" }, values: { c2: 180 } },
              ],
            },
          ],
        },
      },
    })

    window.__root.render(React.createElement(ComparableTableCard, { session: sA, surfaceId: "card" }))
    await waitFrame()
    document.querySelector("thead th:nth-child(2) button").click()
    await waitFrame()
    const beforeSwitch = {
      ariaSort: document.querySelector("thead th:nth-child(2)")?.getAttribute("aria-sort"),
      status: document.querySelector('[role="status"]')?.textContent ?? "",
      rows: [...document.querySelectorAll("tbody tr")].map((tr) => tr.dataset.rowId),
    }

    // Streaming update on the SAME surface+epoch preserves sort!
    sA.receive({
      v: 2,
      type: "surface.updated",
      data: {
        surfaceId: "card",
        epoch: "epoch-a",
        baseRevision: 0,
        nextRevision: 1,
        patch: [
          { op: "insert", parentId: "t", node: { id: "r3", type: "row", cells: { c1: "Ferry", c2: "10 min" }, values: { c2: 10 } } },
        ],
      },
    })
    await waitFrame()
    const afterSameSurfaceUpdate = {
      ariaSort: document.querySelector("thead th:nth-child(2)")?.getAttribute("aria-sort"),
      rows: [...document.querySelectorAll("tbody tr")].map((tr) => tr.dataset.rowId),
    }

    // Switching to session B resets sort and status cleanly!
    window.__root.render(React.createElement(ComparableTableCard, { session: sB, surfaceId: "card" }))
    await waitFrame()
    const afterSessionSwitch = {
      ariaSort: document.querySelector("thead th:nth-child(2)")?.getAttribute("aria-sort"),
      status: document.querySelector('[role="status"]')?.textContent ?? "",
      rows: [...document.querySelectorAll("tbody tr")].map((tr) => tr.dataset.rowId),
    }

    // Direct model identity switch resets sort and status too!
    const directA = {
      surfaceId: "d1",
      epoch: "e1",
      label: "Direct A",
      columns: [
        { key: "c1", label: "Item", align: "start" },
        { key: "c2", label: "Cost", align: "end", unit: "USD" },
      ],
      rows: [
        { id: "r1", cells: { c1: "Big", c2: "$20" }, values: { c2: 20 } },
        { id: "r2", cells: { c1: "Small", c2: "$5" }, values: { c2: 5 } },
      ],
    }
    const directB = {
      surfaceId: "d2",
      epoch: "e2",
      label: "Direct B",
      columns: [
        { key: "c1", label: "Item", align: "start" },
        { key: "c2", label: "Weight", align: "end", unit: "kg" },
      ],
      rows: [
        { id: "r1", cells: { c1: "Heavy", c2: "10 kg" }, values: { c2: 10 } },
        { id: "r2", cells: { c1: "Light", c2: "2 kg" }, values: { c2: 2 } },
      ],
    }
    window.__root.render(React.createElement(ComparableTableCard, { table: directA }))
    await waitFrame()
    document.querySelector("thead th:nth-child(2) button").click()
    await waitFrame()
    window.__root.render(React.createElement(ComparableTableCard, { table: directB }))
    await waitFrame()
    const afterDirectSwitch = {
      ariaSort: document.querySelector("thead th:nth-child(2)")?.getAttribute("aria-sort"),
      status: document.querySelector('[role="status"]')?.textContent ?? "",
      rows: [...document.querySelectorAll("tbody tr")].map((tr) => tr.dataset.rowId),
    }

    // Neon F4: single keyboard-focusable scroll region (outer section has no aria-label)
    const section = document.querySelector("section[data-comparable-table]")
    const scrollRegion = section?.querySelector(':scope > div[role="region"][tabindex="0"]')
    scrollRegion?.focus()
    const regionCheck = {
      outerHasAriaLabel: section?.hasAttribute("aria-label") ?? true,
      hasScrollRegion: Boolean(scrollRegion),
      regionLabel: scrollRegion?.getAttribute("aria-label"),
      regionFocused: document.activeElement === scrollRegion,
    }
    scrollRegion?.blur()

    failSession.dispose()
    sA.dispose()
    sB.dispose()

    return {
      failedAlertText,
      failedBusy,
      failedRowCount,
      customAlertText,
      beforeSwitch,
      afterSameSurfaceUpdate,
      afterSessionSwitch,
      afterDirectSwitch,
      regionCheck,
    }
  })

  assert.equal(extraChecks.failedAlertText, "timeout: It took too long.")
  assert.equal(extraChecks.failedBusy, null)
  assert.equal(extraChecks.failedRowCount, 2)
  assert.equal(extraChecks.customAlertText, "Custom:timeout")
  assert.equal(extraChecks.beforeSwitch.ariaSort, "ascending")
  assert.deepEqual(extraChecks.beforeSwitch.rows, ["r2", "r1"])
  assert.match(extraChecks.beforeSwitch.status, /Sorted by Time, ascending/)
  assert.equal(extraChecks.afterSameSurfaceUpdate.ariaSort, "ascending")
  assert.deepEqual(extraChecks.afterSameSurfaceUpdate.rows, ["r3", "r2", "r1"])
  assert.equal(extraChecks.afterSessionSwitch.ariaSort, "none")
  assert.equal(extraChecks.afterSessionSwitch.status, "")
  assert.deepEqual(extraChecks.afterSessionSwitch.rows, ["r1", "r2"])
  assert.equal(extraChecks.afterDirectSwitch.ariaSort, "none")
  assert.equal(extraChecks.afterDirectSwitch.status, "")
  assert.deepEqual(extraChecks.afterDirectSwitch.rows, ["r1", "r2"])
  assert.deepEqual(extraChecks.regionCheck, {
    outerHasAriaLabel: false,
    hasScrollRegion: true,
    regionLabel: "Direct B",
    regionFocused: true,
  })
  checks += 1

  // ------------------------------------------------------------------ 4. Visual, responsive, theme, reduced-motion, and forced-colors matrix
  const mountShowcase = async (useTheme, dataTheme) => {
    await page.evaluate(async ({ useTheme, dataTheme }) => {
      const { React, ComparableTableCard, installGenUITheme } = window.__kit
      if (window.__unmountTheme) {
        window.__unmountTheme()
        window.__unmountTheme = null
      }
      if (useTheme) {
        window.__unmountTheme = installGenUITheme(document)
      }
      if (dataTheme) document.body.setAttribute("data-theme", dataTheme)
      else document.body.removeAttribute("data-theme")

      const showcaseModel = {
        surfaceId: "transit-showcase",
        epoch: "t-show",
        label: "Ways to the museum",
        columns: [
          { key: "c1", label: "Route", align: "start" },
          { key: "c2", label: "Service", align: "start" },
          { key: "c3", label: "Time", align: "end", unit: "min" },
          { key: "c4", label: "Distance", align: "end", unit: "km" },
          { key: "c5", label: "Fare", align: "end", unit: "USD" },
        ],
        rows: [
          { id: "r1", cells: { c1: "Tram 4", c2: "Every 6 min", c3: "24 min", c4: "5.4 km", c5: "$2.50" }, values: { c3: 24, c4: 5.4, c5: 2.5 } },
          { id: "r2", cells: { c1: "Bus 9", c2: "Every 10 min", c3: "31 min", c4: "6.2 km", c5: "$2.00" }, values: { c3: 31, c4: 6.2, c5: 2 } },
          { id: "r3", cells: { c1: "Ferry", c2: "Every 20 min", c3: "18 min", c4: "4.1 km", c5: "$6.25" }, values: { c3: 18, c4: 4.1, c5: 6.25 } },
          { id: "r4", cells: { c1: "Bike path", c2: "Anytime", c3: "22 min", c4: "4.8 km", c5: "$0.00" }, values: { c3: 22, c4: 4.8, c5: 0 } },
        ],
      }
      window.__root.render(React.createElement(ComparableTableCard, { table: showcaseModel }))
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    }, { useTheme, dataTheme })
  }

  const scenarios = [
    { name: "light-1280", width: 1280, colorScheme: "light", forcedColors: "none", dataTheme: null, useTheme: true, shot: "light-1280.png" },
    { name: "light-1280-notheme", width: 1280, colorScheme: "light", forcedColors: "none", dataTheme: null, useTheme: false, shot: null },
    { name: "dark-1280-media", width: 1280, colorScheme: "dark", forcedColors: "none", dataTheme: null, useTheme: true, shot: "dark-1280.png" },
    { name: "dark-1280-attr", width: 1280, colorScheme: "light", forcedColors: "none", dataTheme: "dark", useTheme: true, shot: null },
    { name: "dark-1280-notheme", width: 1280, colorScheme: "dark", forcedColors: "none", dataTheme: null, useTheme: false, shot: null },
    { name: "light-390", width: 390, colorScheme: "light", forcedColors: "none", dataTheme: null, useTheme: true, shot: "light-390.png" },
    { name: "dark-390", width: 390, colorScheme: "dark", forcedColors: "none", dataTheme: "dark", useTheme: true, shot: "dark-390.png" },
    { name: "light-390-notheme", width: 390, colorScheme: "light", forcedColors: "none", dataTheme: null, useTheme: false, shot: null },
    { name: "forced-colors-1280", width: 1280, colorScheme: "light", forcedColors: "active", dataTheme: null, useTheme: true, shot: "forced-colors-1280.png" },
    { name: "forced-colors-1280-notheme", width: 1280, colorScheme: "light", forcedColors: "active", dataTheme: null, useTheme: false, shot: null },
    { name: "forced-colors-390", width: 390, colorScheme: "dark", forcedColors: "active", dataTheme: null, useTheme: false, shot: null },
  ]

  for (const sc of scenarios) {
    await page.setViewportSize({ width: sc.width, height: 844 })
    await page.emulateMedia({
      colorScheme: sc.colorScheme,
      forcedColors: sc.forcedColors,
      reducedMotion: sc.name === "light-1280" ? "reduce" : "no-preference",
    })
    await mountShowcase(sc.useTheme, sc.dataTheme)

    const metrics = await page.evaluate(() => {
      const docOverflow = document.documentElement.scrollWidth - window.innerWidth
      const card = document.querySelector("[data-comparable-table]")
      const caption = card.querySelector("caption")
      const rowCell = card.querySelector("tbody th")
      const headerBtn = card.querySelector("thead th button")
      const sortIcon = headerBtn.querySelector('span[aria-hidden="true"]')
      const bars = [...card.querySelectorAll("[data-bar]")]
      const maxBar = bars.find((b) => b.style.inlineSize === "100%")
      const maxBarRect = maxBar.getBoundingClientRect()
      const maxBarCellRect = maxBar.closest("td").getBoundingClientRect()
      const cardBg = getComputedStyle(card).backgroundColor
      const textFg = getComputedStyle(rowCell).color
      const headerFg = getComputedStyle(headerBtn).color
      const iconStyle = getComputedStyle(sortIcon)
      const iconFg = iconStyle.color
      const iconOpacity = parseFloat(iconStyle.opacity)
      const btnBoxes = [...card.querySelectorAll("thead th button")].map((b) => {
        const r = b.getBoundingClientRect()
        return { width: r.width, height: r.height }
      })
      const barStyle = getComputedStyle(maxBar)
      return {
        docOverflow,
        cardBg,
        textFg,
        headerFg,
        iconFg,
        iconOpacity,
        hasCaption: Boolean(caption),
        btnBoxes,
        maxBarRect: { x: maxBarRect.x, y: maxBarRect.y, width: maxBarRect.width, height: maxBarRect.height },
        maxBarCellRect: { x: maxBarCellRect.x, y: maxBarCellRect.y, width: maxBarCellRect.width, height: maxBarCellRect.height },
        borderTopWidth: parseFloat(barStyle.borderTopWidth),
        transitionDuration: barStyle.transitionDuration,
      }
    })

    // Zero horizontal page overflow at both 390px and 1280px.
    assert.ok(metrics.docOverflow <= 0, `${sc.name}: page overflowed horizontally by ${metrics.docOverflow}px`)

    // Hit targets >= 44x44px at every width.
    for (const box of metrics.btnBoxes) {
      assert.ok(box.width >= 44, `${sc.name}: button width ${box.width} < 44`)
      assert.ok(box.height >= 44, `${sc.name}: button height ${box.height} < 44`)
    }

    // Contrast >= 4.5:1 for primary text, sortable headers, and unsorted sort indicator (Neon F1, WCAG 1.4.11 >= 3.0 & 1.4.3 >= 4.5).
    if (sc.forcedColors !== "active") {
      const bg = parseRgb(metrics.cardBg)
      const fg = parseRgb(metrics.textFg)
      const hfg = parseRgb(metrics.headerFg)
      const ifg = parseRgb(metrics.iconFg)
      assert.ok(bg && fg && hfg && ifg, `${sc.name}: expected parsable rgb colors`)
      const bodyRatio = contrastRatio(fg, bg)
      const headerRatio = contrastRatio(hfg, bg)
      const iconRatio = contrastRatio(blendRgb(ifg, bg, metrics.iconOpacity), bg)
      assert.ok(bodyRatio >= 4.5, `${sc.name}: body text contrast ${bodyRatio.toFixed(2)} < 4.5`)
      assert.ok(headerRatio >= 4.5, `${sc.name}: header text contrast ${headerRatio.toFixed(2)} < 4.5`)
      assert.ok(iconRatio >= 3.0, `${sc.name}: sort icon contrast ${iconRatio.toFixed(2)} < 3.0`)
      assert.ok(iconRatio >= 4.5, `${sc.name}: sort icon contrast ${iconRatio.toFixed(2)} < 4.5`)
      if (sc.name === "light-1280" || sc.name === "light-1280-notheme") {
        console.log(`comparable-table-browser: ${sc.name} sort icon contrast = ${iconRatio.toFixed(2)}:1`)
      }
    }

    // Reduced motion check: no active transition duration.
    if (sc.name === "light-1280") {
      assert.equal(metrics.transitionDuration, "0s")
    }

    // Bar must have visible geometry (height >= 4px, borderTopWidth >= 4px).
    assert.ok(metrics.maxBarRect.height >= 4, `${sc.name}: bar height ${metrics.maxBarRect.height} < 4`)
    assert.ok(metrics.borderTopWidth >= 4, `${sc.name}: bar borderTopWidth ${metrics.borderTopWidth} < 4`)

    // Capture screenshot if requested OR if forced-colors (so we verify real pixels!).
    const needsShot = Boolean((screenshotDir && sc.shot) || sc.forcedColors === "active")
    if (needsShot) {
      const pngBuf = await page.screenshot({ fullPage: false })
      if (screenshotDir && sc.shot) {
        writeFileSync(join(screenshotDir, sc.shot), pngBuf)
      }
      if (sc.forcedColors === "active") {
        const png = decodePng(pngBuf)
        const scaleX = png.width / sc.width
        const scaleY = png.height / 844
        const barX = (metrics.maxBarRect.x + metrics.maxBarRect.width / 2) * scaleX
        const barY = (metrics.maxBarRect.y + metrics.maxBarRect.height / 2) * scaleY
        const bgX = (metrics.maxBarCellRect.x + 6) * scaleX
        const bgY = (metrics.maxBarCellRect.y + 6) * scaleY
        const barRgb = png.pixel(barX, barY)
        const bgRgb = png.pixel(bgX, bgY)
        const diff = Math.abs(barRgb[0] - bgRgb[0]) + Math.abs(barRgb[1] - bgRgb[1]) + Math.abs(barRgb[2] - bgRgb[2])
        assert.ok(
          diff >= 80,
          `${sc.name}: forced-colors bar pixels ${JSON.stringify(barRgb)} must differ clearly from background ${JSON.stringify(bgRgb)}`,
        )
      }
    }
    checks += 1
  }

  assert.deepEqual(errors, [], `Unexpected browser errors:\n${errors.join("\n")}`)
  console.log(`comparable-table-browser: ${checks} checks passed, 0 console/page errors`)
} finally {
  await browser.close()
  server.close()
}
