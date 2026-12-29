// Real-Chromium Day-1 A11y Feasibility Gate, 1,000,000-cell benchmark, and visual verification
// for createTableWindow + VirtualizedTable.
// Usage:
//   CHROME_BIN=/path/to/chrome node tests/virtual-table-browser.mjs [--bench <file.json>] [--screenshots <dir>]
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, extname, join, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"

const argv = process.argv.slice(2)
function flag(name, fallback = null) {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback
}

const benchOut = flag("bench", null)
const screenshotDir = flag("screenshots", null)

const rootDir = resolve(new URL("..", import.meta.url).pathname.replaceAll("%20", " "))
for (const rel of ["dist/surface.js", "dist/table-window.js", "dist/react-virtual-table.js", "dist/theme.js"]) {
  if (!existsSync(join(rootDir, rel))) {
    console.error(`Missing ${rel}. Run "npm run build" first.`)
    process.exit(2)
  }
}

const chromeBin = process.env.CHROME_BIN ?? "/usr/bin/google-chrome"
const playwrightModule = process.env.PLAYWRIGHT_MODULE
if (!existsSync(chromeBin)) {
  console.error(`No Chromium at ${chromeBin}. Set CHROME_BIN to a valid Chrome/Chromium binary.`)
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
export const { Fragment, StrictMode, createElement, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = R;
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
export const flushSync = reactDom.flushSync;
`
  }
  return null
}

const MIME = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
}

const HTML_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>VirtualizedTable 1,000,000-cell verification</title>
<script type="importmap">
{ "imports": { "react": "/__esm__/react.js", "react-dom/client": "/__esm__/react-dom-client.js" } }
</script>
<style>
  :root { color-scheme: light dark; }
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 20px;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
    background: Canvas;
    color: CanvasText;
  }
  main { max-width: 1120px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
  header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; }
  h1 { margin: 0; font-size: 1.125rem; font-weight: 600; }
  p { margin: 0; font-size: 0.875rem; opacity: 0.78; }
  .toolbar { display: flex; gap: 8px; align-items: center; }
  .toolbar button {
    padding: 6px 12px;
    border-radius: 6px;
    border: 1px solid color-mix(in srgb, CanvasText 22%, transparent);
    background: Canvas;
    color: CanvasText;
    font: inherit;
    font-size: 0.8125rem;
    cursor: pointer;
  }
</style>
</head>
<body>
  <main>
    <header>
      <h1>Bookstore Inventory</h1>
      <p id="summary">100,000 rows × 10 columns (1,000,000 logical cells)</p>
    </header>
    <div class="toolbar">
      <button id="before" type="button">Filter</button>
    </div>
    <div id="mount"></div>
    <div class="toolbar">
      <button id="after" type="button">Export</button>
    </div>
  </main>
</body>
</html>`

const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split("?")[0])
  const headers = { "Cache-Control": "no-store" }
  if (path === "/favicon.ico" || path === "/favicon.svg") {
    res.writeHead(204, headers)
    return res.end()
  }
  if (path === "/__test__") {
    res.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" })
    return res.end(HTML_PAGE)
  }
  if (path.startsWith("/__esm__/")) {
    const js = buildCjsEsm(path.slice("/__esm__/".length))
    if (!js) { res.writeHead(404); return res.end() }
    res.writeHead(200, { ...headers, "Content-Type": "text/javascript; charset=utf-8" })
    return res.end(js)
  }
  const filePath = resolve(rootDir, "." + path)
  if (!filePath.startsWith(rootDir + sep) || !existsSync(filePath)) {
    res.writeHead(404)
    return res.end()
  }
  res.writeHead(200, { ...headers, "Content-Type": MIME[extname(filePath)] ?? "application/octet-stream" })
  res.end(readFileSync(filePath))
})

function percentile(sorted, p) {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Number(sorted[idx].toFixed(3))
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const sum = sorted.reduce((a, b) => a + b, 0)
  return {
    samples: sorted.length,
    p50_ms: percentile(sorted, 50),
    p95_ms: percentile(sorted, 95),
    p99_ms: percentile(sorted, 99),
    max_ms: Number(sorted[sorted.length - 1].toFixed(3)),
    mean_ms: Number((sum / sorted.length).toFixed(3)),
  }
}

async function main() {
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`

  const pw = playwrightModule
    ? await import(pathToFileURL(resolve(playwrightModule)).href)
    : await import("playwright-core")

  const browser = await pw.chromium.launch({
    executablePath: chromeBin,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  })

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })
    const page = await context.newPage()

    const pageErrors = []
    page.on("pageerror", (err) => pageErrors.push(String(err)))
    page.on("console", (msg) => {
      if (msg.type() === "error") pageErrors.push(msg.text())
    })

    await page.goto(`${baseUrl}/__test__`, { waitUntil: "domcontentloaded" })

    // Boot 100,000 x 10 grid in real Chromium via bounded 256-row Protocol 2 batches
    const boot = await page.evaluate(async () => {
      const React = await import("react")
      const { createRoot, flushSync } = await import("react-dom/client")
      const { DEFAULT_LIMITS, createSurfaceSession } = await import("/dist/surface.js")
      const { createTableWindow } = await import("/dist/table-window.js")
      const { VirtualizedTable } = await import("/dist/react-virtual-table.js")
      const { installGenUITheme } = await import("/dist/theme.js")

      const uninstallTheme = installGenUITheme()

      const COLUMNS = [
        { key: "c1", label: "Catalog ID", width: 124 },
        { key: "c2", label: "Title", width: 220 },
        { key: "c3", label: "Author", width: 160 },
        { key: "c4", label: "Section", width: 120 },
        { key: "c5", label: "Edition", width: 96 },
        { key: "c6", label: "Pages", align: "end", width: 96 },
        { key: "c7", label: "Price", align: "end", width: 104 },
        { key: "c8", label: "In Stock", align: "end", width: 100 },
        { key: "c9", label: "Shelf", width: 104 },
        { key: "c10", label: "Status", width: 120 },
      ]
      const SECTIONS = ["Fiction", "History", "Science", "Poetry", "Travel", "Essays"]
      const STATUSES = ["Available", "Reserved", "Restocking", "Display"]
      const TOTAL_ROWS = 100_000
      const BATCH_SIZE = 256

      let loadedCount = 0
      let tick = 0
      const rowOverrides = new Map()

      function readBookRow(i) {
        const rev = rowOverrides.get(i) ?? 0
        return [
          `BK-${String(i + 1).padStart(6, "0")}`,
          `Reading Notes Vol. ${i + 1}`,
          `Author ${(i % 500) + 1}`,
          SECTIONS[i % SECTIONS.length],
          `Ed. ${(i % 5) + 1}`,
          120 + (i % 480),
          `$${(9.5 + ((i + rev) % 40) * 0.75).toFixed(2)}`,
          (i + rev) % 95,
          `A${(i % 12) + 1}-${(i % 30) + 1}`,
          STATUSES[(i + rev) % STATUSES.length],
        ]
      }

      const session = createSurfaceSession()
      const stats = {
        events: 0,
        maxPatchOps: 0,
        maxSurfaceNodes: 0,
        rejections: 0,
        limits: session.hello().limits,
      }
      const origReceive = session.receive.bind(session)
      session.receive = (raw) => {
        stats.events += 1
        if (raw && typeof raw === "object" && raw.type === "surface.updated") {
          const len = raw.data?.patch?.length ?? 0
          if (len > stats.maxPatchOps) stats.maxPatchOps = len
        }
        const res = origReceive(raw)
        if (res.outcome === "rejected") stats.rejections += 1
        if (res.surfaceId) {
          const v = session.surface(res.surfaceId)
          if (v && v.size > stats.maxSurfaceNodes) stats.maxSurfaceNodes = v.size
        }
        return res
      }

      const win = createTableWindow({
        session,
        surfaceId: "inventory",
        epoch: "run-1",
        label: "Bookstore Inventory",
        columns: COLUMNS,
        rowCount: 0,
        readRows(start, end) {
          const out = new Array(end - start)
          for (let i = start; i < end; i++) {
            out[i - start] = i < loadedCount ? readBookRow(i) : undefined
          }
          return out
        },
      })

      const mount = document.getElementById("mount")
      let maxMountedCells = 0
      const sampleMounted = () => {
        const count = mount.querySelectorAll('[role="gridcell"], [role="columnheader"]').length
        if (count > maxMountedCells) maxMountedCells = count
        return count
      }
      const observer = new MutationObserver(() => { sampleMounted() })
      observer.observe(mount, { childList: true, subtree: true })

      let bodyFocusIns = 0
      let trackingBodyFocus = false
      document.addEventListener("focusin", (e) => {
        if (trackingBodyFocus && e.target === document.body) bodyFocusIns += 1
      })

      const root = createRoot(mount)
      flushSync(() => {
        root.render(React.createElement(VirtualizedTable, { window: win, height: 480, rowHeight: 36 }))
      })

      // Stream 100,000 rows in bounded 256-row batches (391 batches)
      let batches = 0
      while (loadedCount < TOTAL_ROWS) {
        loadedCount = Math.min(TOTAL_ROWS, loadedCount + BATCH_SIZE)
        batches += 1
        const ok = win.setRowCount(loadedCount)
        if (!ok) throw new Error(`setRowCount failed at batch ${batches}`)
      }
      // Wait for React effects to flush
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const mountedAtStart = sampleMounted()

      window.__VT__ = {
        React,
        flushSync,
        DEFAULT_LIMITS,
        session,
        win,
        stats,
        rowOverrides,
        uninstallTheme,
        get tick() { return tick },
        set tick(v) { tick = v },
        sampleMounted,
        getMaxMountedCells: () => maxMountedCells,
        setTrackBodyFocus: (on) => { trackingBodyFocus = on },
        getBodyFocusIns: () => bodyFocusIns,
        resetBodyFocusIns: () => { bodyFocusIns = 0 },
      }

      return {
        batches,
        rowCount: win.rowCount,
        colCount: win.columns.length,
        logicalCells: win.rowCount * win.columns.length,
        mountedAtStart,
        maxMountedCells,
        stats,
      }
    })

    // ---------------------------------------------------------------- Day-1 A11y Feasibility Gate
    assert.equal(boot.rowCount, 100_000)
    assert.equal(boot.colCount, 10)
    assert.equal(boot.logicalCells, 1_000_000)
    assert.equal(boot.stats.rejections, 0)
    assert.equal(boot.stats.limits.maxNodes, 10_000)
    assert.equal(boot.stats.limits.maxOps, 256)
    assert.ok(boot.stats.maxPatchOps <= 245, `maxPatchOps=${boot.stats.maxPatchOps}`)
    assert.ok(boot.stats.maxSurfaceNodes <= 123, `maxSurfaceNodes=${boot.stats.maxSurfaceNodes}`)
    assert.ok(boot.mountedAtStart > 0 && boot.mountedAtStart <= 2000, `mountedAtStart=${boot.mountedAtStart}`)

    // 1. Check DOM ARIA semantics
    const ariaCheck = await page.evaluate(() => {
      const grid = document.querySelector('[role="grid"]')
      const status = document.querySelector('[role="status"]')
      const headerRow = grid?.querySelector(':scope > [role="row"]')
      const headers = [...(headerRow?.querySelectorAll('[role="columnheader"]') ?? [])]
      const rowgroup = grid?.querySelector('[role="rowgroup"]')
      const dataRows = [...(rowgroup?.querySelectorAll('[role="row"]') ?? [])]
      const tabZeroCells = [...(grid?.querySelectorAll('[role="gridcell"][tabindex="0"]') ?? [])]
      const tabNegCells = [...(grid?.querySelectorAll('[role="gridcell"][tabindex="-1"]') ?? [])]
      return {
        hasGrid: Boolean(grid),
        label: grid?.getAttribute("aria-label"),
        rowCount: grid?.getAttribute("aria-rowcount"),
        colCount: grid?.getAttribute("aria-colcount"),
        headerHasRowIndex: headerRow?.hasAttribute("aria-rowindex") ?? true,
        headerCount: headers.length,
        headerColIndices: headers.map((h) => h.getAttribute("aria-colindex")),
        headerHasTabIndex: headers.some((h) => h.hasAttribute("tabindex")),
        dataRowCount: dataRows.length,
        firstRowIndex: dataRows[0]?.getAttribute("aria-rowindex"),
        tabZeroCount: tabZeroCells.length,
        tabNegCount: tabNegCells.length,
        statusExists: Boolean(status),
        statusLive: status?.getAttribute("aria-live"),
        statusInsideGrid: Boolean(grid && status && grid.contains(status)),
      }
    })

    assert.equal(ariaCheck.hasGrid, true)
    assert.equal(ariaCheck.label, "Bookstore Inventory")
    assert.equal(ariaCheck.rowCount, "100000")
    assert.equal(ariaCheck.colCount, "10")
    assert.equal(ariaCheck.headerHasRowIndex, false, "Header row must omit aria-rowindex so aria-rowcount=100000 matches data rows 1..100000")
    assert.equal(ariaCheck.headerCount, 10)
    assert.deepEqual(ariaCheck.headerColIndices, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"])
    assert.equal(ariaCheck.headerHasTabIndex, false)
    assert.equal(ariaCheck.firstRowIndex, "1")
    assert.equal(ariaCheck.tabZeroCount, 1, "Exactly one roving tabindex=0 cell")
    assert.ok(ariaCheck.tabNegCount >= 90)
    assert.equal(ariaCheck.statusExists, true)
    assert.equal(ariaCheck.statusLive, "polite")
    assert.equal(ariaCheck.statusInsideGrid, false, "Live status region must sit outside the grid")

    // 2. Verify Chromium Accessibility Tree via CDP Accessibility.getFullAXTree
    const cdp = await context.newCDPSession(page)
    const { nodes: axNodes } = await cdp.send("Accessibility.getFullAXTree")
    const axGrid = axNodes.find((n) => n.role?.value === "grid" && n.name?.value === "Bookstore Inventory")
    assert.ok(axGrid, "CDP AXTree must expose role=grid with accessible name")
    const axColHeaders = axNodes.filter((n) => n.role?.value === "columnheader")
    const axGridCells = axNodes.filter((n) => n.role?.value === "gridcell")
    const axStatus = axNodes.find((n) => n.role?.value === "status")
    assert.equal(axColHeaders.length, 10, `AXTree columnheader count=${axColHeaders.length}`)
    assert.ok(axGridCells.length >= 100 && axGridCells.length <= 1990, `AXTree gridcell count=${axGridCells.length}`)
    assert.ok(axStatus, "CDP AXTree must expose role=status live region")

    // 3. Real keyboard navigation & single tab stop
    let focusLosses = 0
    const getActiveCell = () => page.evaluate(() => {
      const el = document.activeElement
      if (!el) return null
      const grid = document.querySelector('[role="grid"]')
      const header = grid?.querySelector(':scope > [role="row"]')
      const cellRect = el.getBoundingClientRect()
      const headerRect = header?.getBoundingClientRect()
      const gridRect = grid?.getBoundingClientRect()
      return {
        id: el.id || null,
        role: el.getAttribute("role"),
        row: el.hasAttribute("data-row") ? Number(el.getAttribute("data-row")) : null,
        col: el.hasAttribute("data-col") ? Number(el.getAttribute("data-col")) : null,
        ariaRowIndex: el.parentElement?.getAttribute("aria-rowindex") ?? null,
        ariaColIndex: el.getAttribute("aria-colindex"),
        tabIndex: el.getAttribute("tabindex"),
        insideGrid: Boolean(grid && grid.contains(el)),
        clearOfHeader: headerRect ? cellRect.top >= headerRect.bottom - 1 : true,
        insideGridBottom: gridRect && grid ? cellRect.bottom <= gridRect.top + grid.clientTop + grid.clientHeight + 1 : true,
      }
    })

    const expectedPageStep = await page.evaluate(() => {
      const grid = document.querySelector('[role="grid"]')
      const visible = Math.max(1, Math.floor((grid.clientHeight - 36) / 36))
      return Math.max(1, visible - 1)
    })

    // Tab into grid from #before, Tab out to #after, Shift+Tab back in
    await page.focus("#before")
    await page.keyboard.press("Tab")
    let cur = await getActiveCell()
    assert.equal(cur.role, "gridcell")
    assert.equal(cur.row, 0)
    assert.equal(cur.col, 0)
    assert.equal(cur.tabIndex, "0")

    await page.keyboard.press("Tab")
    cur = await getActiveCell()
    assert.equal(cur.id, "after", "Tab must leave the grid in one stop")

    await page.keyboard.press("Shift+Tab")
    cur = await getActiveCell()
    assert.equal(cur.role, "gridcell")
    assert.equal(cur.row, 0)
    assert.equal(cur.col, 0)

    await page.evaluate(() => { window.__VT__.resetBodyFocusIns(); window.__VT__.setTrackBodyFocus(true) })

    // Arrows + edge clamping + Home/End + PageDown/PageUp + Control+End + Control+Home
    const keySteps = [
      ["ArrowRight", 0, 1],
      ["ArrowDown", 1, 1],
      ["ArrowLeft", 1, 0],
      ["ArrowUp", 0, 0],
      ["ArrowUp", 0, 0], // top edge clamp
      ["ArrowLeft", 0, 0], // left edge clamp
      ["End", 0, 9],
      ["ArrowRight", 0, 9], // right edge clamp
      ["Home", 0, 0],
      ["PageDown", expectedPageStep, 0],
      ["PageDown", expectedPageStep * 2, 0],
      ["PageUp", expectedPageStep, 0],
      ["PageUp", 0, 0],
      ["Control+End", 99_999, 9],
      ["ArrowDown", 99_999, 9], // bottom edge clamp
      ["Control+Home", 0, 0],
    ]

    for (const [key, expRow, expCol] of keySteps) {
      await page.keyboard.press(key)
      await page.waitForTimeout(16)
      cur = await getActiveCell()
      if (!cur || !cur.insideGrid || cur.role !== "gridcell") focusLosses += 1
      assert.equal(cur.role, "gridcell", `After ${key}: expected gridcell, got ${JSON.stringify(cur)}`)
      assert.equal(cur.row, expRow, `After ${key}: expected row ${expRow}, got ${cur.row}`)
      assert.equal(cur.col, expCol, `After ${key}: expected col ${expCol}, got ${cur.col}`)
      assert.equal(cur.ariaRowIndex, String(expRow + 1), `After ${key}: aria-rowindex mismatch`)
      assert.equal(cur.ariaColIndex, String(expCol + 1), `After ${key}: aria-colindex mismatch`)
      assert.equal(cur.tabIndex, "0", `After ${key}: roving tabindex must be 0`)
      assert.equal(cur.clearOfHeader, true, `After ${key}: focused cell covered by sticky header!`)
      assert.equal(cur.insideGridBottom, true, `After ${key}: focused cell clipped below grid bottom!`)
    }

    // 4. 200 rapid live streaming refresh() calls while focused on a cell -> 0 focus losses!
    await page.keyboard.press("ArrowDown") // (1, 0)
    await page.keyboard.press("ArrowDown") // (2, 0)
    await page.keyboard.press("ArrowRight") // (2, 1)
    await page.keyboard.press("ArrowRight") // (2, 2)
    await page.keyboard.press("ArrowRight") // (2, 3)

    const streamingCheck = await page.evaluate(() => {
      const vt = window.__VT__
      let losses = 0
      const targetRow = 2
      const targetCol = 3
      const beforeEl = document.activeElement
      for (let i = 1; i <= 200; i++) {
        vt.rowOverrides.set(targetRow, i)
        vt.rowOverrides.set(targetRow + 1, i)
        vt.win.refresh(targetRow, targetRow + 2)
        const curEl = document.activeElement
        if (
          curEl !== beforeEl ||
          curEl?.getAttribute("data-row") !== String(targetRow) ||
          curEl?.getAttribute("data-col") !== String(targetCol)
        ) {
          losses += 1
        }
      }
      return {
        losses,
        sameElement: document.activeElement === beforeEl,
        updatedStock: vt.session.surface("inventory").getNode("r2").props.cells.c8,
      }
    })
    focusLosses += streamingCheck.losses
    assert.equal(streamingCheck.losses, 0, "Zero focus losses across 200 live streaming updates")
    assert.equal(streamingCheck.sameElement, true, "Focused DOM node must stay mounted in place")
    assert.equal(streamingCheck.updatedStock, (2 + 200) % 95)

    // 5. Programmatic scroll to mid (row 50,000) & bottom (row 99,999) while cell (2, 3) stays focused!
    const scrollFocusCheck = await page.evaluate(async () => {
      const vt = window.__VT__
      const grid = document.querySelector('[role="grid"]')
      let losses = 0
      const checkActive = () => {
        const el = document.activeElement
        if (!el || el.getAttribute("data-row") !== "2" || el.getAttribute("data-col") !== "3") losses += 1
      }

      grid.scrollTop = 50_000 * 36
      grid.dispatchEvent(new Event("scroll"))
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const mountedMid = vt.sampleMounted()
      checkActive()

      grid.scrollTop = 99_999 * 36
      grid.dispatchEvent(new Event("scroll"))
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const mountedBottom = vt.sampleMounted()
      checkActive()

      // Wait for 500ms debounced scroll announcement
      await new Promise((r) => setTimeout(r, 600))
      const liveText = document.querySelector('[role="status"]')?.textContent ?? ""

      grid.scrollTop = 0
      grid.dispatchEvent(new Event("scroll"))
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      checkActive()

      return { losses, mountedMid, mountedBottom, liveText }
    })
    focusLosses += scrollFocusCheck.losses
    assert.equal(scrollFocusCheck.losses, 0, "Zero focus losses across programmatic mid & bottom scroll")
    assert.ok(scrollFocusCheck.mountedMid <= 2000, `mountedMid=${scrollFocusCheck.mountedMid}`)
    assert.ok(scrollFocusCheck.mountedBottom <= 2000, `mountedBottom=${scrollFocusCheck.mountedBottom}`)
    assert.match(scrollFocusCheck.liveText, /of 100,000$/, `Expected scroll status announcement, got "${scrollFocusCheck.liveText}"`)

    // 6. List shrink below active row recovers focus to new last row in same commit,
    //    AND shrink to 0 rows keeps focus on the grid (never document.body) and restores cell focus when rows return (Opus M4).
    const shrinkCheck = await page.evaluate(async () => {
      const vt = window.__VT__
      const grid = document.querySelector('[role="grid"]')
      // Click cell (10, 2)
      const c10 = grid.querySelector('[data-row="10"][data-col="2"]')
      c10.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      await new Promise((r) => requestAnimationFrame(r))
      const beforeRow = document.activeElement?.getAttribute("data-row")

      // Shrink list to 6 rows (0..5) -> active cell must clamp to (5, 2) and keep focus!
      vt.flushSync(() => { vt.win.setRowCount(6) })
      await new Promise((r) => requestAnimationFrame(r))
      const afterEl = document.activeElement
      const afterRow = afterEl?.getAttribute("data-row")
      const afterCol = afterEl?.getAttribute("data-col")

      // Shrink list to 0 rows -> focus moves to grid (NEVER document.body!)
      vt.flushSync(() => { vt.win.setRowCount(0) })
      await new Promise((r) => requestAnimationFrame(r))
      const atZeroIsBody = document.activeElement === document.body
      const atZeroIsGrid = document.activeElement === grid
      const atZeroStatus = document.querySelector('[role="status"]')?.textContent ?? ""

      // Restore 1,000 rows -> focus restores to active cell (5, 2)!
      vt.flushSync(() => { vt.win.setRowCount(1000) })
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const afterReturnEl = document.activeElement
      const afterReturnIsBody = afterReturnEl === document.body
      const afterReturnRole = afterReturnEl?.getAttribute("role")
      const afterReturnRow = afterReturnEl?.getAttribute("data-row")
      const afterReturnCol = afterReturnEl?.getAttribute("data-col")

      // Neon F2: rapid streaming growth across separate renders (100 -> 256 -> 512 -> 100,000)
      // must announce final total "100,000" after the 2s growth throttle settles!
      vt.flushSync(() => { vt.win.setRowCount(100) })
      vt.flushSync(() => { vt.win.setRowCount(256) })
      vt.flushSync(() => { vt.win.setRowCount(512) })
      vt.flushSync(() => { vt.win.setRowCount(100_000) })
      await new Promise((r) => setTimeout(r, 2150))
      const afterRapidGrowthStatus = document.querySelector('[role="status"]')?.textContent ?? ""
      const ariaRowCountAfterGrowth = grid.getAttribute("aria-rowcount")

      return {
        beforeRow,
        afterRow,
        afterCol,
        atZeroIsBody,
        atZeroIsGrid,
        atZeroStatus,
        afterReturnIsBody,
        afterReturnRole,
        afterReturnRow,
        afterReturnCol,
        afterRapidGrowthStatus,
        ariaRowCountAfterGrowth,
      }
    })
    assert.equal(shrinkCheck.beforeRow, "10")
    assert.equal(shrinkCheck.afterRow, "5", "Focus must recover to new last row on shrink")
    assert.equal(shrinkCheck.afterCol, "2")
    assert.equal(shrinkCheck.atZeroIsBody, false, "setRowCount(0) must never drop focus to document.body")
    assert.equal(shrinkCheck.atZeroIsGrid, true, "setRowCount(0) must move focus to role=grid container")
    assert.equal(shrinkCheck.atZeroStatus, "No rows")
    assert.equal(shrinkCheck.afterReturnIsBody, false, "setRowCount(1000) must never drop focus to document.body")
    assert.equal(shrinkCheck.afterReturnRole, "gridcell", "Focus must return to active gridcell when rows return")
    assert.equal(shrinkCheck.afterReturnRow, "5")
    assert.equal(shrinkCheck.afterReturnCol, "2")
    assert.equal(shrinkCheck.ariaRowCountAfterGrowth, "100000")
    assert.match(
      shrinkCheck.afterRapidGrowthStatus,
      /100,?000/,
      `Rapid growth live status must announce final row count 100,000, got "${shrinkCheck.afterRapidGrowthStatus}"`,
    )

    const bodyFocusIns = await page.evaluate(() => window.__VT__.getBodyFocusIns())
    assert.equal(bodyFocusIns, 0, `Expected 0 focusin events on document.body, got ${bodyFocusIns}`)
    assert.equal(focusLosses, 0, `Expected 0 focus losses in Day-1 gate, got ${focusLosses}`)

    const day1A11yGatePassed = true
    console.log("Day-1 A11y Feasibility Gate: PASSED (100,000x10 AXTree, all keys, 0 focus losses)")

    // ---------------------------------------------------------------- Full Chromium Benchmark (100,000 x 10)
    const benchRaw = await page.evaluate(async () => {
      const vt = window.__VT__
      const grid = document.querySelector('[role="grid"]')
      const rowHeight = 36
      const WARMUP = 50
      const SAMPLES = 500
      let benchFocusLosses = 0

      // Focus cell (0, 0) cleanly before benchmarking
      grid.scrollTop = 0
      grid.dispatchEvent(new Event("scroll"))
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const firstCell = grid.querySelector('[data-row="0"][data-col="0"]')
      firstCell.focus()
      await new Promise((r) => requestAnimationFrame(r))

      function measureSync(fn) {
        const t0 = performance.now()
        vt.flushSync(fn)
        // Force style & layout to capture real paint-ready browser frame cost
        void grid.offsetHeight
        return performance.now() - t0
      }

      // 1) Incremental wheel scroll (3 rows per step)
      const wheelSamples = []
      let scrollRow = 0
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        scrollRow = (scrollRow + 3) % 99_900
        const dt = measureSync(() => {
          grid.scrollTop = scrollRow * rowHeight
          grid.dispatchEvent(new Event("scroll"))
        })
        if (!grid.contains(document.activeElement)) benchFocusLosses += 1
        if (i >= WARMUP) wheelSamples.push(dt)
      }

      // 2) Long jumps across 100,000 rows
      const jumpTargets = [0, 50_000, 99_950, 25_000, 75_000, 12_345, 88_888]
      const jumpSamples = []
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const target = jumpTargets[i % jumpTargets.length]
        const dt = measureSync(() => {
          grid.scrollTop = target * rowHeight
          grid.dispatchEvent(new Event("scroll"))
        })
        if (!grid.contains(document.activeElement)) benchFocusLosses += 1
        if (i >= WARMUP) jumpSamples.push(dt)
      }

      // 3) Keyboard PageDown / PageUp navigation
      grid.scrollTop = 0
      grid.dispatchEvent(new Event("scroll"))
      await new Promise((r) => requestAnimationFrame(r))
      const keySamples = []
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const key = i % 2 === 0 ? "PageDown" : "PageUp"
        const dt = measureSync(() => {
          document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
        })
        if (!grid.contains(document.activeElement)) benchFocusLosses += 1
        if (i >= WARMUP) keySamples.push(dt)
      }

      // 4) Live streaming refresh of ALL currently shown rows (~29 rows x 10 cells)
      const refreshSamples = []
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const lo = vt.win.start
        const hi = vt.win.end
        for (let r = lo; r < hi; r++) vt.rowOverrides.set(r, i + 1000)
        const dt = measureSync(() => {
          vt.win.refresh(lo, hi)
        })
        if (!grid.contains(document.activeElement)) benchFocusLosses += 1
        if (i >= WARMUP) refreshSamples.push(dt)
      }

      // 5) setRowCount streaming growth / updates
      const rowCountSamples = []
      for (let i = 0; i < WARMUP + SAMPLES; i++) {
        const nextCount = i % 2 === 0 ? 100_001 : 100_000
        const dt = measureSync(() => {
          vt.win.setRowCount(nextCount)
        })
        if (!grid.contains(document.activeElement)) benchFocusLosses += 1
        if (i >= WARMUP) rowCountSamples.push(dt)
      }
      if (vt.win.rowCount !== 100_000) vt.win.setRowCount(100_000)

      return {
        wheelSamples,
        jumpSamples,
        keySamples,
        refreshSamples,
        rowCountSamples,
        benchFocusLosses,
        bodyFocusIns: vt.getBodyFocusIns(),
        maxMountedCells: vt.getMaxMountedCells(),
        stats: vt.stats,
      }
    })

    const wheel = summarize(benchRaw.wheelSamples)
    const jump = summarize(benchRaw.jumpSamples)
    const keyPage = summarize(benchRaw.keySamples)
    const liveRefresh = summarize(benchRaw.refreshSamples)
    const rowCountBench = summarize(benchRaw.rowCountSamples)
    const combined = summarize([
      ...benchRaw.wheelSamples,
      ...benchRaw.jumpSamples,
      ...benchRaw.keySamples,
      ...benchRaw.refreshSamples,
      ...benchRaw.rowCountSamples,
    ])

    focusLosses += benchRaw.benchFocusLosses
    assert.equal(focusLosses, 0, `Expected 0 total focus losses, got ${focusLosses}`)
    assert.equal(benchRaw.bodyFocusIns, 0, `Expected 0 focusin on body, got ${benchRaw.bodyFocusIns}`)
    assert.ok(benchRaw.maxMountedCells <= 2000, `maxMountedCells=${benchRaw.maxMountedCells} exceeded 2000`)
    assert.equal(benchRaw.stats.rejections, 0, "Zero protocol rejections across entire run")
    assert.ok(benchRaw.stats.maxPatchOps <= 245, `maxPatchOps=${benchRaw.stats.maxPatchOps}`)
    assert.ok(benchRaw.stats.maxSurfaceNodes <= 123, `maxSurfaceNodes=${benchRaw.stats.maxSurfaceNodes}`)

    for (const [name, s] of [
      ["wheel_scroll", wheel],
      ["jump_scroll", jump],
      ["key_page", keyPage],
      ["live_refresh", liveRefresh],
      ["set_row_count", rowCountBench],
    ]) {
      assert.ok(s.p95_ms <= 16, `${name} p95=${s.p95_ms}ms exceeded 16ms budget`)
    }

    // ---------------------------------------------------------------- Visual Captures & Theme/Viewport Checks
    const screenshots = []
    if (screenshotDir) {
      mkdirSync(screenshotDir, { recursive: true })
    }

    // Position grid nicely at mid-scroll (row 50,000) with focused cell (50002, 1) for screenshots
    await page.evaluate(async () => {
      const grid = document.querySelector('[role="grid"]')
      grid.scrollTop = 50_000 * 36
      grid.scrollLeft = 0
      grid.dispatchEvent(new Event("scroll"))
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const target = grid.querySelector('[data-row="50002"][data-col="1"]')
      if (target) {
        target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
        target.focus({ preventScroll: true })
      }
      await new Promise((r) => requestAnimationFrame(r))
    })

    // Light 1280
    await page.emulateMedia({ colorScheme: "light", forcedColors: "none" })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.waitForTimeout(50)
    if (screenshotDir) {
      const p = join(screenshotDir, "light-1280.png")
      await page.screenshot({ path: p })
      screenshots.push(p)
    }

    // Dark 1280
    await page.emulateMedia({ colorScheme: "dark", forcedColors: "none" })
    await page.waitForTimeout(50)
    if (screenshotDir) {
      const p = join(screenshotDir, "dark-1280.png")
      await page.screenshot({ path: p })
      screenshots.push(p)
    }

    // Forced-colors 1280
    await page.emulateMedia({ colorScheme: "light", forcedColors: "active" })
    await page.waitForTimeout(50)
    const forcedCheck = await page.evaluate(() => {
      const grid = document.querySelector('[role="grid"]')
      const cs = getComputedStyle(grid)
      return {
        borderTopWidth: parseFloat(cs.borderTopWidth),
        color: cs.color,
        backgroundColor: cs.backgroundColor,
      }
    })
    assert.ok(forcedCheck.borderTopWidth >= 1, "Grid border must stay visible in forced-colors mode")
    if (screenshotDir) {
      const p = join(screenshotDir, "forced-colors-1280.png")
      await page.screenshot({ path: p })
      screenshots.push(p)
    }

    // Mobile 390px (light) — assert zero horizontal page overflow!
    await page.emulateMedia({ colorScheme: "light", forcedColors: "none" })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(50)
    const mobileOverflow = await page.evaluate(() => ({
      docScrollWidth: document.documentElement.scrollWidth,
      docClientWidth: document.documentElement.clientWidth,
      gridScrollWidth: document.querySelector('[role="grid"]').scrollWidth,
      gridClientWidth: document.querySelector('[role="grid"]').clientWidth,
    }))
    assert.ok(
      mobileOverflow.docScrollWidth <= mobileOverflow.docClientWidth,
      `Mobile page overflowed horizontally: scrollWidth=${mobileOverflow.docScrollWidth} > clientWidth=${mobileOverflow.docClientWidth}`,
    )
    assert.ok(
      mobileOverflow.gridScrollWidth > mobileOverflow.gridClientWidth,
      "Grid container should scroll horizontally internally on 390px viewport",
    )
    if (screenshotDir) {
      const p = join(screenshotDir, "mobile-390.png")
      await page.screenshot({ path: p })
      screenshots.push(p)
    }

    // Verify clean render WITHOUT ./theme installed as well
    await page.evaluate(() => { window.__VT__.uninstallTheme() })
    await page.emulateMedia({ colorScheme: "dark", forcedColors: "none" })
    await page.waitForTimeout(30)
    const noThemeCheck = await page.evaluate(() => {
      const grid = document.querySelector('[role="grid"]')
      const cs = getComputedStyle(grid)
      return { color: cs.color, backgroundColor: cs.backgroundColor }
    })
    assert.notEqual(noThemeCheck.color, noThemeCheck.backgroundColor, "Fallback system colors must maintain distinct ink and surface without ./theme")

    assert.equal(pageErrors.length, 0, `Unexpected browser console/page errors: ${pageErrors.join("; ")}`)

    const report = {
      day1_a11y_gate_passed: day1A11yGatePassed,
      logical_cells: boot.logicalCells,
      rows: boot.rowCount,
      columns: boot.colCount,
      batches: boot.batches,
      max_mounted_cells: benchRaw.maxMountedCells,
      mounted_at_start: boot.mountedAtStart,
      mounted_at_mid: scrollFocusCheck.mountedMid,
      mounted_at_bottom: scrollFocusCheck.mountedBottom,
      max_surface_nodes: benchRaw.stats.maxSurfaceNodes,
      max_patch_ops: benchRaw.stats.maxPatchOps,
      protocol_rejections: benchRaw.stats.rejections,
      focus_losses: focusLosses,
      body_focus_ins: benchRaw.bodyFocusIns,
      update_p50_ms: combined.p50_ms,
      update_p95_ms: combined.p95_ms,
      benchmarks: {
        combined,
        wheel_scroll: wheel,
        jump_scroll: jump,
        key_page: keyPage,
        live_refresh: liveRefresh,
        set_row_count: rowCountBench,
      },
      mobile_overflow: mobileOverflow,
      screenshots,
    }

    if (benchOut) {
      mkdirSync(dirname(resolve(benchOut)), { recursive: true })
      writeFileSync(resolve(benchOut), JSON.stringify(report, null, 2) + "\n", "utf8")
    }

    console.log(JSON.stringify(report, null, 2))
  } finally {
    await browser.close()
    server.close()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
