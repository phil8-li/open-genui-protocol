// Real-browser verification for mountSurface (./dom) and Surface (./react).
// Usage:
//   CHROME_BIN=... PLAYWRIGHT_MODULE=... node tests/surface-browser.mjs --session fake|real [--screenshots <dir>]
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { extname, join, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"

const argv = process.argv.slice(2)
function flag(name, fallback = null) {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback
}

const sessionMode = flag("session", "real")
const screenshotDir = flag("screenshots", null)
if (sessionMode !== "fake" && sessionMode !== "real") {
  console.error(`Invalid --session "${sessionMode}". Expected "fake" or "real".`)
  process.exit(2)
}

const rootDir = resolve(new URL("..", import.meta.url).pathname.replaceAll("%20", " "))
const sessionModUrl = sessionMode === "fake" ? "/fixtures/fake-surface.mjs" : "/dist/surface.js"
if (sessionMode === "real" && !existsSync(join(rootDir, "dist/surface.js"))) {
  console.error("Missing dist/surface.js for --session real. Build the surface module or run with --session fake.")
  process.exit(2)
}

const chromeBin = process.env.CHROME_BIN
const playwrightModule = process.env.PLAYWRIGHT_MODULE
if (!chromeBin || !existsSync(chromeBin)) {
  console.error("Missing CHROME_BIN pointing to a Chromium binary. Example:\n  export CHROME_BIN=/path/to/chrome-headless-shell")
  process.exit(2)
}
if (!playwrightModule || !existsSync(playwrightModule)) {
  console.error("Missing PLAYWRIGHT_MODULE pointing to playwright-core/index.mjs. Example:\n  export PLAYWRIGHT_MODULE=/path/to/playwright-core/index.mjs")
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
export const { Fragment, createElement, memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } = R;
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

const EXAMPLE_CSS = `
:root { --bg: #fafafc; --surface: #ffffff; --text: #111318; --text-2: #525866; --accent: #5b21b6; --accent-on: #ffffff; --alert: #ac2337; --line: rgba(17, 19, 24, 0.16); }
* { box-sizing: border-box; }
body { margin: 0; padding: 20px; background: var(--bg); color: var(--text); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
main { max-width: 960px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
[data-node-type="group"] > [data-part="title"] { font-weight: 600; margin-bottom: 8px; }
[data-node-type="group"] > [data-slot] { display: flex; flex-direction: column; gap: 12px; }
[data-node-type="group"][data-layout="row"] > [data-slot] { flex-direction: row; flex-wrap: wrap; align-items: flex-end; }
[data-node-type="group"][data-layout="grid"] > [data-slot] { display: grid; grid-template-columns: repeat(var(--genui-columns, 2), minmax(0, 1fr)); }
[data-node-type="group"][data-gap="small"] > [data-slot] { gap: 6px; }
[data-node-type="group"][data-gap="large"] > [data-slot] { gap: 20px; }
[data-node-type="group"][data-scroll="true"] { overflow: auto; max-height: 160px; border: 1px solid var(--line); border-radius: 10px; padding: 12px; background: var(--surface); }
[data-node-type="field"], [data-node-type="checkbox"], [data-node-type="progress"] { display: flex; flex-direction: column; gap: 4px; }
[data-node-type="checkbox"] > [data-part="row"] { display: flex; align-items: center; gap: 8px; }
input:not([type="checkbox"]):not([type="radio"]), select, textarea { font: inherit; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--text); width: 100%; }
[aria-invalid="true"] { border-color: var(--alert); }
button { font: inherit; padding: 8px 14px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface); color: var(--text); cursor: pointer; }
button[data-tone="primary"] { background: var(--accent); border-color: var(--accent); color: var(--accent-on); }
button[data-tone="danger"] { background: var(--alert); border-color: var(--alert); color: #fff; }
button[disabled], button[aria-disabled="true"] { opacity: 0.55; cursor: not-allowed; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
[data-node-type="notice"], [data-surface-alert] { padding: 10px 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface); }
[data-node-type="notice"][data-tone="success"] { border-left: 3px solid #00685c; }
[data-node-type="notice"][data-tone="error"], [data-surface-alert] { border-color: var(--alert); color: var(--alert); }
[data-part="error"] { color: var(--alert); font-size: 13px; margin: 0; }
[data-part="description"], [data-part="summary"], [data-part="detail"], [data-part="message"] { color: var(--text-2); font-size: 13px; margin: 0; }
[data-part="conflict"] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px; border: 1px solid var(--accent); border-radius: 8px; font-size: 13px; }
table { width: 100%; border-collapse: collapse; background: var(--surface); border: 1px solid var(--line); }
caption { text-align: left; font-weight: 600; margin-bottom: 6px; }
th, td { padding: 8px 10px; border-bottom: 1px solid var(--line); text-align: left; }
[data-align="end"] { text-align: right; font-variant-numeric: tabular-nums; }
[data-node-type="chart"] { margin: 0; padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
[data-node-type="chart"] svg { width: 100%; max-width: 520px; height: auto; display: block; margin: 8px 0; }
[data-node-type="chart"] svg text { fill: var(--text-2); }
[data-node-type="chart"] rect, [data-node-type="chart"] circle { fill: var(--accent); cursor: pointer; }
[data-node-type="chart"] polyline { stroke: var(--accent); stroke-width: 2; }
[data-node-type="chart"] [data-part="axis"] { stroke: var(--line); }
[data-node-type="chart"] [data-selected="true"] { fill: var(--alert); }
[data-node-type="disclosure"] > [data-slot] { padding: 10px 12px; border-left: 2px solid var(--line); margin-top: 6px; }
[data-node-type="asset"] img { max-width: 100%; height: auto; border-radius: 8px; }
@media (max-width: 600px) { [data-node-type="group"][data-layout="grid"] > [data-slot] { grid-template-columns: 1fr; } }
`

const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split("?")[0])
  const headers = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cache-Control": "no-store",
  }
  if (path === "/__test__") {
    res.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" })
    return res.end(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>surface-browser</title>
<script type="importmap">
{ "imports": { "react": "/__esm__/react.js", "react-dom/client": "/__esm__/react-dom-client.js" } }
</script>
<style>${EXAMPLE_CSS}</style>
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
  if (path === "/__sample__.svg") {
    res.writeHead(200, { ...headers, "Content-Type": "image/svg+xml" })
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120"><rect width="320" height="120" rx="10" fill="#ede9fe"/><circle cx="64" cy="60" r="28" fill="#5b21b6"/><text x="112" y="66" font-family="system-ui,sans-serif" font-size="18" fill="#111318">Sample Asset</text></svg>')
  }
  const file = resolve(rootDir, "." + path)
  if (!file.startsWith(rootDir + sep) || !existsSync(file)) { res.writeHead(404); return res.end() }
  const ext = extname(file)
  const ct = /m?js$/.test(ext) ? "text/javascript; charset=utf-8" : ext === ".css" ? "text/css" : "text/plain"
  res.writeHead(200, { ...headers, "Content-Type": ct })
  res.end(readFileSync(file))
})

await new Promise((ok) => server.listen(0, "127.0.0.1", ok))
const baseUrl = `http://127.0.0.1:${server.address().port}`
const { chromium } = await import(pathToFileURL(playwrightModule).href)
const browser = await chromium.launch({ executablePath: chromeBin })

const errors = []
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on("pageerror", (e) => errors.push(String(e)))
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()) })
  const cdp = await page.context().newCDPSession(page)

  // ------------------------------------------------------------------ 1. Input retention matrix (with AND without moveBefore)
  async function runMatrix(disableMoveBefore) {
    await page.goto(`${baseUrl}/__test__`)
    if (disableMoveBefore) {
      await page.evaluate(() => { delete Element.prototype.moveBefore })
    }
    const hasMoveBefore = await page.evaluate(() => typeof Element.prototype.moveBefore === "function")
    assert.equal(hasMoveBefore, !disableMoveBefore)

    const eventsList = [
      "prop",
      "insertAbove",
      "moveSameParent",
      "moveOtherParent",
      "kindChange",
      "optionsChange",
      "conflict",
      "removeReturn",
      "snapshot",
      "failure",
      "completion",
    ]
    const controls = ["text", "multiline", "number", "select", "checkbox", "disclosure", "table", "scroll"]
    const failures = []
    let checks = 0

    for (const ctrl of controls) {
      for (const evKind of eventsList) {
        if (evKind === "kindChange" && ctrl !== "text") continue
        if (evKind === "optionsChange" && ctrl !== "select") continue
        if (evKind === "conflict" && (ctrl === "scroll" || ctrl === "disclosure" || ctrl === "table")) continue

        await page.evaluate(async ({ sessionModUrl, ctrl }) => {
          const { createSurfaceSession } = await import(sessionModUrl)
          const { mountSurface } = await import("/dist/dom.js")
          const root = document.querySelector("#root")
          window.__mounted?.dispose()
          root.replaceChildren()
          const session = createSurfaceSession({ onAction: () => ({ status: "succeeded" }) })
          const makeCtrl = () => {
            if (ctrl === "text") return { id: "target", type: "field", label: "Name", kind: "text", value: "" }
            if (ctrl === "multiline") return { id: "target", type: "field", label: "Bio", kind: "multiline", value: "" }
            if (ctrl === "number") return { id: "target", type: "field", label: "Qty", kind: "number", value: "" }
            if (ctrl === "select") return {
              id: "target", type: "field", label: "Plan", placeholder: "Pick one",
              options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }, { value: "c", label: "Gamma" }],
            }
            if (ctrl === "checkbox") return { id: "target", type: "checkbox", label: "Accept", checked: false }
            if (ctrl === "disclosure") return { id: "target", type: "disclosure", label: "More", open: false, children: [{ id: "dc", type: "text", text: "Inside" }] }
            if (ctrl === "table") return {
              id: "target", type: "table", label: "Rows", selectable: true,
              columns: [{ key: "k", label: "Item" }],
              children: [{ id: "r1", type: "row", cells: { k: "One" } }, { id: "r2", type: "row", cells: { k: "Two" } }],
            }
            return {
              id: "target", type: "group", title: "Log", scroll: true,
              children: Array.from({ length: 16 }, (_, i) => ({ id: `l${i}`, type: "text", text: `Line ${i}` })),
            }
          }
          const initial = {
            v: 2, type: "surface.started",
            data: {
              surfaceId: "m", revision: 0,
              root: {
                children: [
                  { id: "g1", type: "group", title: "G1", children: [{ id: "sib", type: "text", text: "hello" }, makeCtrl()] },
                  { id: "g2", type: "group", title: "G2", children: [{ id: "other", type: "text", text: "other" }] },
                ],
              },
            },
          }
          session.receive(initial)
          const mounted = mountSurface(root, session, "m")
          window.__session = session
          window.__mounted = mounted
          window.__initial = initial
          window.__rev = 0
          window.__blurs = 0

          const el = mounted.element("target")
          const focusable = ctrl === "scroll" ? null : el.querySelector("input,textarea,select,button")
          if (focusable) {
            focusable.addEventListener("blur", () => { window.__blurs += 1 })
            focusable.focus()
          }
          if (ctrl === "select") {
            focusable.value = "b"
            focusable.dispatchEvent(new Event("change", { bubbles: true }))
          } else if (ctrl === "checkbox") {
            focusable.click()
          } else if (ctrl === "disclosure") {
            focusable.click()
          } else if (ctrl === "table") {
            const r2 = el.querySelector('input[value="r2"]')
            r2.focus()
            r2.addEventListener("blur", () => { window.__blurs += 1 })
            r2.click()
          } else if (ctrl === "scroll") {
            el.scrollTop = 60
          }
        }, { sessionModUrl, ctrl })

        if (ctrl === "text") {
          await page.keyboard.type("Hello world")
          await page.evaluate(() => document.activeElement.setSelectionRange(2, 7))
        } else if (ctrl === "multiline") {
          await page.keyboard.type("Line 1\nLine 2")
          await page.evaluate(() => document.activeElement.setSelectionRange(3, 8))
        } else if (ctrl === "number") {
          await page.keyboard.type("42")
        }

        // Apply the producer event
        await page.evaluate(({ evKind, ctrl }) => {
          const s = window.__session
          const sendPatch = (patch) => {
            s.receive({ v: 2, type: "surface.updated", data: { surfaceId: "m", baseRevision: window.__rev, nextRevision: ++window.__rev, patch } })
          }
          if (evKind === "prop") sendPatch([{ op: "set", nodeId: "sib", props: { text: "updated" } }])
          else if (evKind === "insertAbove") sendPatch([{ op: "insert", parentId: "g1", index: 0, node: { id: "ins", type: "text", text: "above" } }])
          else if (evKind === "moveSameParent") sendPatch([{ op: "move", nodeId: "target", parentId: "g1", index: 0 }])
          else if (evKind === "moveOtherParent") sendPatch([{ op: "move", nodeId: "target", parentId: "g2", index: 0 }])
          else if (evKind === "kindChange") sendPatch([{ op: "set", nodeId: "target", props: { kind: "multiline" } }])
          else if (evKind === "optionsChange") {
            // Re-stream options: drop "b" (becomes off-list), then restore "b"
            sendPatch([{ op: "set", nodeId: "target", props: { options: [{ value: "a", label: "Alpha" }] } }])
            const sel = document.querySelector("#root select")
            window.__offListInvalid = sel.getAttribute("aria-invalid") === "true" && sel.value === "b"
            sendPatch([{ op: "set", nodeId: "target", props: { options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta 2" }, { value: "c", label: "Gamma" }] } }])
          } else if (evKind === "conflict") {
            const prop = ctrl === "checkbox" ? { checked: false } : { value: ctrl === "number" ? "99" : "server" }
            sendPatch([{ op: "set", nodeId: "target", props: prop }])
          } else if (evKind === "removeReturn") {
            const snap = s.surface("m").snapshot()
            const targetWire = snap.children[0].children[1]
            sendPatch([{ op: "remove", nodeId: "target" }])
            sendPatch([{ op: "insert", parentId: "g1", index: 1, node: targetWire }])
          } else if (evKind === "snapshot") {
            const fresh = structuredClone(window.__initial)
            fresh.data.revision = window.__rev + 5
            window.__rev += 5
            s.receive(fresh)
          } else if (evKind === "failure") {
            s.receive({ v: 2, type: "surface.failed", data: { surfaceId: "m", revision: window.__rev, error: { code: "e.1", message: "boom" } } })
          } else if (evKind === "completion") {
            s.receive({ v: 2, type: "surface.completed", data: { surfaceId: "m", revision: window.__rev } })
          }
        }, { evKind, ctrl })

        const res = await page.evaluate(({ ctrl, evKind }) => {
          const el = window.__mounted.element("target")
          const a = document.activeElement
          if (ctrl === "text" || ctrl === "multiline") {
            const inp = el.querySelector("input,textarea")
            const want = ctrl === "text" ? "Hello world" : "Line 1\nLine 2"
            const wantSel = ctrl === "text" ? "2,7" : "3,8"
            const keepFocus = evKind !== "removeReturn"
            const keepSel = evKind !== "removeReturn" && evKind !== "kindChange"
            return {
              ok: inp.value === want && (!keepFocus || a === inp) && (!keepSel || `${inp.selectionStart},${inp.selectionEnd}` === wantSel),
              detail: { val: inp.value, focused: a === inp, sel: `${inp.selectionStart},${inp.selectionEnd}`, blurs: window.__blurs },
            }
          }
          if (ctrl === "number") {
            const inp = el.querySelector("input")
            const keepFocus = evKind !== "removeReturn"
            return { ok: inp.value === "42" && (!keepFocus || a === inp), detail: { val: inp.value, focused: a === inp } }
          }
          if (ctrl === "select") {
            const sel = el.querySelector("select")
            const keepFocus = evKind !== "removeReturn"
            const offOk = evKind !== "optionsChange" || window.__offListInvalid === true
            return { ok: sel.value === "b" && (!keepFocus || a === sel) && offOk, detail: { val: sel.value, focused: a === sel, offOk } }
          }
          if (ctrl === "checkbox") {
            const inp = el.querySelector("input")
            const keepFocus = evKind !== "removeReturn"
            return { ok: inp.checked === true && (!keepFocus || a === inp), detail: { checked: inp.checked, focused: a === inp } }
          }
          if (ctrl === "disclosure") {
            const btn = el.querySelector("button")
            const panel = el.querySelector('[role="region"]')
            const keepFocus = evKind !== "removeReturn"
            return {
              ok: btn.getAttribute("aria-expanded") === "true" && panel.hidden === false && (!keepFocus || a === btn),
              detail: { expanded: btn.getAttribute("aria-expanded"), hidden: panel.hidden, focused: a === btn },
            }
          }
          if (ctrl === "table") {
            const r2 = el.querySelector('input[value="r2"]')
            const keepFocus = evKind !== "removeReturn"
            return { ok: r2.checked === true && (!keepFocus || a === r2), detail: { checked: r2.checked, focused: a === r2 } }
          }
          // scroll
          const keepScroll = evKind !== "removeReturn"
          return { ok: !keepScroll || el.scrollTop === 60, detail: { scrollTop: el.scrollTop } }
        }, { ctrl, evKind })

        checks += 1
        if (!res.ok) failures.push(`${ctrl}/${evKind}: ${JSON.stringify(res.detail)}`)
      }
    }

    // Real CDP IME composition scenarios (sibling change, same-parent move, cross-parent move, kind change)
    for (const imeCase of ["prop", "moveSame", "moveOther", "kindChange"]) {
      await page.evaluate(async ({ sessionModUrl }) => {
        const { createSurfaceSession } = await import(sessionModUrl)
        const { mountSurface } = await import("/dist/dom.js")
        const root = document.querySelector("#root")
        window.__mounted?.dispose()
        root.replaceChildren()
        const session = createSurfaceSession()
        session.receive({
          v: 2, type: "surface.started",
          data: {
            surfaceId: "ime", revision: 0,
            root: {
              children: [
                { id: "g1", type: "group", children: [{ id: "sib", type: "text", text: "a" }, { id: "f", type: "field", label: "Text", value: "" }] },
                { id: "g2", type: "group", children: [{ id: "b", type: "text", text: "b" }] },
              ],
            },
          },
        })
        window.__session = session
        window.__mounted = mountSurface(root, session, "ime")
        window.__ends = 0
        const inp = root.querySelector("input")
        inp.addEventListener("compositionend", () => { window.__ends += 1 })
        inp.focus()
      }, { sessionModUrl })

      await cdp.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 })
      await page.evaluate((imeCase) => {
        const patch =
          imeCase === "prop" ? [{ op: "set", nodeId: "sib", props: { text: "new" } }]
          : imeCase === "moveSame" ? [{ op: "move", nodeId: "f", parentId: "g1", index: 0 }]
          : imeCase === "moveOther" ? [{ op: "move", nodeId: "f", parentId: "g2", index: 0 }]
          : [{ op: "set", nodeId: "f", props: { kind: "multiline" } }]
        window.__session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "ime", baseRevision: 0, nextRevision: 1, patch } })
      }, imeCase)

      const midEnds = await page.evaluate(() => window.__ends)
      await cdp.send("Input.insertText", { text: "日本" })
      const after = await page.evaluate((imeCase) => {
        const el = window.__mounted.element("f")
        const ctrl = el.querySelector("input,textarea")
        const parentId = el.parentNode.parentNode.getAttribute("data-node-id")
        return {
          val: ctrl.value,
          sessionVal: window.__session.surface("ime").getNode("f").input.value,
          focused: document.activeElement === ctrl,
          tag: ctrl.tagName,
          parentId,
          ok: ctrl.value === "日本" &&
            window.__session.surface("ime").getNode("f").input.value === "日本" &&
            (imeCase === "kindChange" ? ctrl.tagName === "TEXTAREA" : true) &&
            (imeCase === "moveOther" ? parentId === "g2" : true),
        }
      }, imeCase)
      checks += 1
      if (midEnds !== 0 || !after.ok) failures.push(`IME/${imeCase}: midEnds=${midEnds} ${JSON.stringify(after)}`)
    }

    assert.equal(failures.length, 0, `Matrix failures (moveBefore=${!disableMoveBefore}):\n${failures.join("\n")}`)
    console.log(`Matrix (moveBefore=${!disableMoveBefore}): ${checks}/${checks} passed`)
  }

  await runMatrix(false)
  await runMatrix(true)

  // ------------------------------------------------------------------ 2. Parity: 5,000 random changes, seed 20261223
  await page.goto(`${baseUrl}/__test__`)
  const parityMismatches = await page.evaluate(async ({ sessionModUrl }) => {
    const { createSurfaceSession } = await import(sessionModUrl)
    const { mountSurface } = await import("/dist/dom.js")
    let seed = 20261223
    const next = () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const pick = (n) => Math.floor(next() * n)
    let serial = 0
    const makeNode = (id = `n${serial++}`, allowGroup = true) => {
      const k = pick(allowGroup ? 9 : 8)
      if (k === 0) return { id, type: "text", text: `t${pick(50)}`, tone: ["neutral", "positive", "negative"][pick(3)] }
      if (k === 1) return { id, type: "heading", text: `h${pick(50)}`, level: 2 + pick(3) }
      if (k === 2) return { id, type: "notice", text: `msg${pick(20)}`, tone: ["info", "warning", "error"][pick(3)] }
      if (k === 3) return { id, type: "button", text: `b${pick(20)}`, action: { name: "go" } }
      if (k === 4) return { id, type: "field", label: `L${pick(9)}`, kind: ["text", "multiline", "number"][pick(3)], value: `v${pick(9)}` }
      if (k === 5) return {
        id, type: "field", label: `S${pick(9)}`, placeholder: "Pick",
        options: ["a", "b", "c"].slice(0, 1 + pick(3)).map((v) => ({ value: v, label: `${v}${pick(5)}` })),
      }
      if (k === 6) return { id, type: "checkbox", label: `C${pick(9)}`, checked: pick(2) === 1 }
      if (k === 7) return { id, type: "progress", label: `P${pick(9)}`, value: Number((pick(10) / 10).toFixed(1)) }
      return { id, type: "group", title: `G${pick(9)}`, children: [makeNode(`n${serial++}`, false)] }
    }

    const session = createSurfaceSession({ onAction: () => ({ status: "succeeded" }) })
    session.receive({
      v: 2, type: "surface.started",
      data: { surfaceId: "p", revision: 0, root: { children: Array.from({ length: 16 }, () => makeNode()) } },
    })
    const live = document.querySelector("#root")
    live.replaceChildren()
    const mLive = mountSurface(live, session, "p")

    const norm = (el) => {
      const html = el.innerHTML.replace(/genui-\d+-/g, "genui-N-")
      const vals = [...el.querySelectorAll("input,select,textarea")].map((c) => c.type === "checkbox" || c.type === "radio" ? String(c.checked) : c.value).join("|")
      return html + "::" + vals
    }

    let bad = 0
    for (let i = 0; i < 5000; i++) {
      const view = session.surface("p")
      const rootKids = [...view.getChildIds("p")]
      const patch = []
      const r = next()
      if ((r < 0.25 && rootKids.length < 40) || rootKids.length === 0) {
        patch.push({ op: "insert", parentId: "p", index: pick(rootKids.length + 1), node: makeNode() })
      } else if (r < 0.45) {
        patch.push({ op: "remove", nodeId: rootKids[pick(rootKids.length)] })
      } else if (r < 0.65 && rootKids.length > 1) {
        const id = rootKids[pick(rootKids.length)]
        patch.push({ op: "move", nodeId: id, parentId: "p", index: pick(rootKids.length) })
      } else if (r < 0.85) {
        const id = rootKids[pick(rootKids.length)]
        const node = view.getNode(id)
        if (node.type === "text") patch.push({ op: "append", nodeId: id, text: "+" })
        else if (node.type === "field") patch.push({ op: "set", nodeId: id, props: { label: `L${pick(99)}` } })
        else patch.push({ op: "replace", nodeId: id, node: makeNode(id, false) })
      } else {
        const id = rootKids[pick(rootKids.length)]
        const node = view.getNode(id)
        if (node.type === "field" && !node.props.options) view.setInput(id, `u${pick(99)}`)
        else if (node.type === "checkbox") view.setInput(id, pick(2) === 1)
        else patch.push({ op: "replace", nodeId: id, node: makeNode(id, false) })
      }
      if (patch.length) {
        session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "p", baseRevision: view.info().revision, nextRevision: view.info().revision + 1, patch } })
      }
      if (i % 50 === 49 || i === 4999) {
        const fresh = document.createElement("main")
        const mFresh = mountSurface(fresh, session, "p")
        if (norm(live) !== norm(fresh)) bad += 1
        mFresh.dispose()
      }
    }
    mLive.dispose()
    return bad
  }, { sessionModUrl })
  assert.equal(parityMismatches, 0, `Expected 0 parity mismatches, got ${parityMismatches}`)
  console.log("Parity (5,000 random changes, seed 20261223): 0 mismatches")

  // ------------------------------------------------------------------ 3. Named G12, G13, G18, focus recovery, security, listener leaks
  const named = await page.evaluate(async ({ sessionModUrl }) => {
    const { createSurfaceSession } = await import(sessionModUrl)
    const { mountSurface } = await import("/dist/dom.js")
    const root = document.querySelector("#root")
    root.replaceChildren()

    // G13: reader prose selection survives append
    const s13 = createSurfaceSession()
    s13.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "p", type: "text", text: "Hello" }] } } })
    const m13 = mountSurface(root, s13, "s")
    const tn = m13.element("p").firstChild
    getSelection().setBaseAndExtent(tn, 0, tn, 5)
    s13.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "append", nodeId: "p", text: " world" }] } })
    const g13Ok = String(getSelection()) === "Hello" && m13.element("p").textContent === "Hello world"
    m13.dispose()

    // G18: focused button keeps focus through pending -> done
    let finish
    const s18 = createSurfaceSession({ onAction: () => new Promise((r) => { finish = r }) })
    s18.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "b", type: "button", text: "Run", action: { name: "run" } }] } } })
    s18.receive({ v: 2, type: "surface.completed", data: { surfaceId: "s", revision: 0 } })
    const m18 = mountSurface(root, s18, "s")
    const btn = m18.element("b").querySelector("button")
    btn.focus()
    btn.click()
    const pendingFocused = document.activeElement === btn && btn.getAttribute("aria-disabled") === "true" && btn.getAttribute("aria-busy") === "true"
    finish({ status: "succeeded" })
    await new Promise((r) => setTimeout(r, 10))
    const doneFocused = document.activeElement === btn && btn.getAttribute("aria-disabled") === "true" && !btn.disabled
    btn.blur()
    const blurredDisabled = btn.disabled === true
    m18.dispose()

    // Focus recovery on removal
    const sf = createSurfaceSession()
    sf.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "a", type: "field", label: "A" }, { id: "b", type: "field", label: "B" }] } } })
    const mf = mountSurface(root, sf, "s")
    const ia = mf.element("a").querySelector("input")
    const ib = mf.element("b").querySelector("input")
    ia.focus()
    sf.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "remove", nodeId: "a" }] } })
    const movedToNext = document.activeElement === ib
    sf.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 1, nextRevision: 2, patch: [{ op: "remove", nodeId: "b" }] } })
    const movedToRoot = document.activeElement === root && root.getAttribute("tabindex") === "-1"
    mf.dispose()

    // 1,000 mounts and disposals
    const sl = createSurfaceSession()
    sl.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "f", type: "field", label: "F" }, { id: "b", type: "button", text: "B", action: { name: "x" } }] } } })
    let leaks = 0
    for (let i = 0; i < 1000; i++) {
      const ml = mountSurface(root, sl, "s")
      ml.dispose()
      if (ml.stats().listeners !== 0) leaks += 1
    }

    return { g13Ok, pendingFocused, doneFocused, blurredDisabled, movedToNext, movedToRoot, leaks }
  }, { sessionModUrl })
  assert.deepEqual(named, {
    g13Ok: true,
    pendingFocused: true,
    doneFocused: true,
    blurredDisabled: true,
    movedToNext: true,
    movedToRoot: true,
    leaks: 0,
  })
  console.log("Named G13, G18, focus recovery, and 1,000 mount/dispose checks passed")

  // ------------------------------------------------------------------ 4. Accessibility + all 13 components + optional screenshots
  await page.goto(`${baseUrl}/__test__`)
  await page.evaluate(async ({ sessionModUrl }) => {
    const { createSurfaceSession } = await import(sessionModUrl)
    const { mountSurface } = await import("/dist/dom.js")
    const root = document.querySelector("#root")
    root.replaceChildren()
    const session = createSurfaceSession({ onAction: () => ({ status: "succeeded" }) })
    session.receive({
      v: 2, type: "surface.started",
      data: {
        surfaceId: "showcase", revision: 0,
        root: {
          children: [
            { id: "h1", type: "heading", text: "Deployment review", level: 1 },
            { id: "intro", type: "text", text: "Review parameters before approving the rollout." },
            { id: "n1", type: "notice", text: "All preflight checks passed.", tone: "success" },
            {
              id: "g_form", type: "group", title: "Release configuration", layout: "grid", columns: 2, role: "form",
              children: [
                { id: "f_name", type: "field", label: "Release tag", placeholder: "v0.2.0", description: "Semantic version tag", required: true },
                { id: "f_env", type: "field", label: "Target cluster", placeholder: "Choose a cluster", options: [{ value: "stg", label: "Staging" }, { value: "prod", label: "Production" }] },
                { id: "f_notes", type: "field", label: "Change notes", kind: "multiline", placeholder: "Summary of changes" },
                { id: "cb_ok", type: "checkbox", label: "Confirm backup snapshot exists", required: true },
              ],
            },
            { id: "prog", type: "progress", label: "Artifact verification", value: 0.75, status: "running", detail: "3 of 4 shards verified" },
            {
              id: "tbl", type: "table", label: "Regional targets", selectable: true, selected: "r_us",
              columns: [{ key: "region", label: "Region" }, { key: "nodes", label: "Nodes", align: "end" }],
              children: [
                { id: "r_us", type: "row", cells: { region: "us-west", nodes: 12 } },
                { id: "r_eu", type: "row", cells: { region: "eu-central", nodes: 8 } },
              ],
            },
            {
              id: "ch", type: "chart", label: "Canary p95 latency (ms)", kind: "bar",
              points: ["00:00", "00:05", "00:10", "00:15"],
              series: [{ name: "p95", values: [4.2, 3.8, 3.5, 3.1] }],
              summary: "Latency improved from 4.2 ms to 3.1 ms.",
              selected: "3",
            },
            {
              id: "disc", type: "disclosure", label: "Advanced rollback policy", open: true,
              children: [{ id: "disc_t", type: "text", text: "Automatic rollback triggers above 1% error rate." }],
            },
            {
              id: "g_assets", type: "group", title: "Attached artifacts", layout: "row",
              children: [
                { id: "a_img", type: "asset", label: "Build graph preview", uri: "/__sample__.svg", mediaType: "image/svg+xml" },
                { id: "a_link", type: "asset", label: "Release manifest (JSON)", uri: "https://example.com/manifest.json", mediaType: "application/json" },
              ],
            },
            {
              id: "g_actions", type: "group", layout: "row",
              children: [
                { id: "b_ok", type: "button", text: "Approve rollout", tone: "primary", action: { name: "approve" } },
                { id: "b_cancel", type: "button", text: "Cancel", tone: "danger", action: { name: "cancel" } },
              ],
            },
          ],
        },
      },
    })
    session.receive({ v: 2, type: "surface.completed", data: { surfaceId: "showcase", revision: 0 } })
    window.__showcase = mountSurface(root, session, "showcase", { resolveAsset: (a) => a.uri })
  }, { sessionModUrl })

  const a11y = await page.evaluate(() => {
    const root = document.querySelector("#root")
    const controls = [...root.querySelectorAll("input,select,textarea,button,a[href],summary")]
    const missingNames = []
    const brokenDescribedBy = []
    for (const c of controls) {
      let name = c.getAttribute("aria-label") || ""
      if (!name && c.id) {
        const lbl = root.querySelector(`label[for="${CSS.escape(c.id)}"]`)
        if (lbl) name = lbl.textContent.trim()
      }
      if (!name) name = c.textContent.trim()
      if (!name) missingNames.push(c.outerHTML.slice(0, 80))

      const desc = c.getAttribute("aria-describedby")
      if (desc) {
        for (const id of desc.split(/\s+/)) {
          if (!document.getElementById(id)) brokenDescribedBy.push(`${c.tagName}#${c.id} -> ${id}`)
        }
      }
    }
    const svgFocusable = root.querySelectorAll('svg[aria-hidden="true"] [tabindex]').length
    return { controlCount: controls.length, missingNames, brokenDescribedBy, svgFocusable }
  })
  assert.deepEqual(a11y.missingNames, [], `Controls missing accessible names: ${a11y.missingNames}`)
  assert.deepEqual(a11y.brokenDescribedBy, [], `Broken aria-describedby: ${a11y.brokenDescribedBy}`)
  assert.equal(a11y.svgFocusable, 0, "SVG inside aria-hidden must have no focusable descendants")

  // Keyboard Tab walk: reaches each tabbable control once (radios share a group stop)
  const visited = []
  await page.evaluate(() => document.body.focus())
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab")
    const cur = await page.evaluate(() => {
      const a = document.activeElement
      if (!a || a === document.body) return null
      return `${a.tagName}:${a.id || a.getAttribute("name") || a.textContent.trim()}`
    })
    if (!cur || visited.includes(cur)) break
    visited.push(cur)
  }
  assert.ok(visited.length >= 9, `Expected >= 9 tab stops across showcase controls, got ${visited.length}: ${visited.join(", ")}`)
  console.log(`Accessibility checks passed (${a11y.controlCount} controls named, 0 broken aria-describedby, ${visited.length} keyboard tab stops; no screen reader was used)`)

  if (screenshotDir) {
    mkdirSync(screenshotDir, { recursive: true })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.screenshot({ path: join(screenshotDir, "components-1440.png"), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: join(screenshotDir, "components-390.png"), fullPage: true })
    console.log(`Saved screenshots to ${screenshotDir}`)
  }

  // ------------------------------------------------------------------ 5. React in Chromium (1,000 leaves + controlled input caret)
  await page.goto(`${baseUrl}/__test__`)
  const reactRes = await page.evaluate(async ({ sessionModUrl }) => {
    const React = await import("react")
    const { createRoot } = await import("react-dom/client")
    const { Surface } = await import("/dist/react.js")
    const { createSurfaceSession } = await import(sessionModUrl)

    const rootEl = document.querySelector("#root")
    rootEl.replaceChildren()
    const session = createSurfaceSession()
    const groups = Array.from({ length: 10 }, (_, g) => ({
      id: `g${g}`, type: "group",
      children: Array.from({ length: 100 }, (_, i) =>
        g === 0 && i === 0
          ? { id: "inp", type: "field", label: "Note", value: "" }
          : { id: `n${g * 100 + i}`, type: "text", text: "v0" },
      ),
    }))
    session.receive({ v: 2, type: "surface.started", data: { surfaceId: "r", revision: 0, root: { children: groups } } })

    let renders = 0
    let inpRenders = 0
    const components = {
      group: ({ children }) => { renders += 1; return React.createElement("section", null, children) },
      text: ({ node }) => { renders += 1; return React.createElement("p", { "data-id": node.id }, String(node.props.text)) },
      field: ({ node, view }) => {
        renders += 1
        inpRenders += 1
        return React.createElement("input", {
          id: "react-inp",
          value: String(node.input?.value ?? ""),
          onChange: (e) => view.setInput(node.id, e.target.value),
        })
      },
    }

    const rRoot = createRoot(rootEl)
    rRoot.render(React.createElement(Surface, { session, surfaceId: "r", components }))
    await new Promise((r) => setTimeout(r, 50))

    // Focus controlled input, type via user-like change, set caret (2, 5)
    const inp = document.querySelector("#react-inp")
    inp.focus()
    session.surface("r").setInput("inp", "Hello world")
    await new Promise((r) => setTimeout(r, 30))
    inp.setSelectionRange(2, 5)

    const beforeTotal = renders
    const beforeInp = inpRenders
    session.receive({
      v: 2, type: "surface.updated",
      data: { surfaceId: "r", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "n555", props: { text: "v1" } }] },
    })
    await new Promise((r) => setTimeout(r, 30))

    const deltaTotal = renders - beforeTotal
    const deltaInp = inpRenders - beforeInp
    const kept = inp.value === "Hello world" && document.activeElement === inp && inp.selectionStart === 2 && inp.selectionEnd === 5
    const updatedText = document.querySelector('[data-id="n555"]').textContent
    rRoot.unmount()
    return { deltaTotal, deltaInp, kept, updatedText }
  }, { sessionModUrl })

  assert.equal(reactRes.deltaTotal, 1, `Expected 1 React component rendered on leaf update, got ${reactRes.deltaTotal}`)
  assert.equal(reactRes.deltaInp, 0, `Expected 0 re-renders on unrelated input, got ${reactRes.deltaInp}`)
  assert.equal(reactRes.kept, true, "Expected controlled React input value, focus, and caret (2, 5) to survive")
  assert.equal(reactRes.updatedText, "v1")
  console.log(`React in Chromium passed: ${reactRes.deltaTotal} component rendered per leaf update (1,000 leaves), controlled input caret kept`)

  assert.deepEqual(errors, [], `Browser errors: ${errors.join("\n")}`)
  console.log(`surface-browser (${sessionMode}) passed cleanly.`)
} finally {
  await browser.close()
  await new Promise((ok) => server.close(ok))
}
