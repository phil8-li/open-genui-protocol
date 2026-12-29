// Real-browser verification for mountSurface (./dom) and Surface (./react).
// Usage:
//   CHROME_BIN=/path/to/chrome node tests/surface-browser.mjs [--session fake|real] [--screenshots <dir>]
// CHROME_BIN defaults to /usr/bin/google-chrome. PLAYWRIGHT_MODULE replaces the pinned playwright-core.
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

const chromeBin = process.env.CHROME_BIN ?? "/usr/bin/google-chrome"
const playwrightModule = process.env.PLAYWRIGHT_MODULE
if (!existsSync(chromeBin)) {
  console.error(`No Chromium at ${chromeBin}. Example:\n  export CHROME_BIN=/path/to/chrome-headless-shell`)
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
`
  }
  return null
}

const docsMd = readFileSync(join(rootDir, "docs/RENDERERS.md"), "utf8")
const docsCssMatch = docsMd.match(/```css\n([\s\S]*?)```/)
assert.ok(docsCssMatch, "Expected an example CSS block in docs/RENDERERS.md")
const quickstart = readFileSync(join(rootDir, "README.md"), "utf8").match(/```html\n([\s\S]*?)```/)?.[1]
assert.ok(quickstart, "Expected the quick start page in README.md")
const INSTALLED = "/quickstart/node_modules/@phil8-li/open-genui-protocol/"
const EXAMPLE_CSS = `${docsCssMatch[1]}\nbody { margin: 0; padding: 20px; background: var(--bg); }\nmain { max-width: 960px; margin: 0 auto; }\n`

const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split("?")[0])
  const headers = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cache-Control": "no-store",
  }
  if (path === "/favicon.ico" || path === "/favicon.svg") { res.writeHead(204, headers); return res.end() } // full Chrome asks for them, the headless shell does not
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
  if (path === "/quickstart/") {
    res.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" })
    return res.end(quickstart)
  }
  // The quick start page finds this checkout where npm would install the package.
  const file = resolve(rootDir, "." + (path.startsWith(INSTALLED) ? `/${path.slice(INSTALLED.length)}` : path))
  if (!file.startsWith(rootDir + sep) || !existsSync(file)) { res.writeHead(404); return res.end() }
  const ext = extname(file)
  const ct = /m?js$/.test(ext) ? "text/javascript; charset=utf-8" : ext === ".css" ? "text/css" : ext === ".html" ? "text/html; charset=utf-8" : "text/plain"
  res.writeHead(200, { ...headers, "Content-Type": ct })
  res.end(readFileSync(file))
})

await new Promise((ok) => server.listen(0, "127.0.0.1", ok))
const baseUrl = `http://127.0.0.1:${server.address().port}`
const { chromium } = await import(playwrightModule ? pathToFileURL(playwrightModule).href : "playwright-core")
const browser = await chromium.launch({ executablePath: chromeBin })

const errors = []
let allowSandboxBlocks = false
const sandboxBlocks = []
const isExpectedSandboxBlock = (msg) =>
  /Blocked script execution in 'about:srcdoc'|Refused to execute the redirect.*sandboxed|violates the following Content Security Policy directive: "img-src data:"/.test(msg)
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on("pageerror", (e) => errors.push(String(e)))
  page.on("console", (m) => {
    if (m.type() !== "error") return
    const txt = m.text()
    if (allowSandboxBlocks && isExpectedSandboxBlock(txt)) sandboxBlocks.push(txt)
    else errors.push(txt)
  })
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
    const controls = ["text", "multiline", "number", "badNumber", "badDate", "select", "checkbox", "disclosure", "table", "scroll"]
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
            if (ctrl === "badNumber") return { id: "target", type: "field", label: "Qty", kind: "number", value: "" }
            if (ctrl === "badDate") return { id: "target", type: "field", label: "Day", kind: "date", value: "" }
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
        } else if (ctrl === "badNumber") {
          await page.keyboard.type("4-2")
        } else if (ctrl === "badDate") {
          await page.keyboard.type("3") // only a part, which the browser gives as ""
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
            const prop = ctrl === "checkbox" ? { checked: false } : { value: ctrl === "number" || ctrl === "badNumber" ? "99" : ctrl === "badDate" ? "2026-01-02" : "server" }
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
            const keepSel = evKind !== "removeReturn"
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
          if (ctrl === "badNumber" || ctrl === "badDate") {
            // Text that is no number or no date stays, is marked as wrong, and never counts as empty.
            const inp = el.querySelector("input"), { problem } = window.__session.surface("m").getNode("target").input
            const back = evKind === "removeReturn", kept = ctrl === "badNumber" ? inp.value === "4-2" : back || inp.validity.badInput
            return {
              ok: kept && problem === (ctrl === "badNumber" ? "bad_number" : "bad_format") && inp.getAttribute("aria-invalid") === "true" && (back || a === inp),
              detail: { val: inp.value, bad: inp.validity.badInput, problem, focused: a === inp },
            }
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

  // ------------------------------------------------------------------ 2. Parity: 5,000 random nested changes across all 13 components, compared every event
  await page.goto(`${baseUrl}/__test__`)
  const parityRes = await page.evaluate(async ({ sessionModUrl }) => {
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
    const one = (...a) => a[pick(a.length)]
    const maybe = (o) => (next() < 0.4 ? o : {})
    let serial = 0
    const leaf = {
      heading: () => ({ text: `h${pick(20)}`, level: 1 + pick(6) }),
      text: () => ({ text: `t${pick(20)}`, ...maybe({ tone: one("neutral", "positive", "warning", "negative") }), ...maybe({ live: "polite" }) }),
      notice: () => ({ text: `n${pick(20)}`, tone: one("info", "success", "warning", "error") }),
      button: () => ({ text: `b${pick(20)}`, ...maybe({ action: { name: "go" } }), ...maybe({ disabled: true }) }),
      field: () => ({
        label: `L${pick(9)}`, ...maybe({ value: `v${pick(4)}` }), kind: one("text", "multiline", "email"),
        ...maybe({ options: [{ value: "", label: "Any" }, { value: "v1", label: "V1" }, { value: "v2", label: "V2", disabled: true }] }),
        ...maybe({ description: "d" }), ...maybe({ error: "e" }), ...maybe({ required: true }), ...maybe({ placeholder: "p" }),
      }),
      checkbox: () => ({ label: `C${pick(9)}`, ...maybe({ checked: true }), ...maybe({ error: "x" }) }),
      progress: () => ({ label: `P${pick(9)}`, ...maybe({ value: Number((pick(10) / 10).toFixed(1)) }), ...maybe({ detail: "d" }) }),
      chart: () => ({ label: "Ch", kind: one("bar", "line"), points: ["a", "b", "c"], series: [{ name: "s", values: [pick(9) - 4, pick(9) - 4, pick(9) - 4] }], ...maybe({ selected: String(pick(3)) }), ...maybe({ summary: "s" }) }),
      asset: () => ({ label: "A", uri: "/__sample__.svg", mediaType: one("image/svg+xml", "audio/mpeg", "text/plain") }),
      row: () => ({ cells: { a: pick(9), b: "x" } }),
    }
    const box = {
      group: () => ({ ...maybe({ title: `G${pick(9)}` }), ...maybe({ layout: "grid", columns: 1 + pick(3) }), ...maybe({ hidden: true }), ...maybe({ scroll: true }) }),
      disclosure: () => ({ label: `D${pick(9)}`, ...maybe({ open: true }) }),
      table: () => ({ label: "T", columns: [{ key: "a", label: "A" }, ...(next() < 0.5 ? [{ key: "b", label: "B", align: "end" }] : [])], ...maybe({ selectable: true }) }),
    }
    const makeNode = (depth = 0, id = `n${serial++}`, inTable = false) => {
      if (inTable) return { id, type: "row", ...leaf.row() }
      const type = depth < 2 && next() < 0.35
        ? one("group", "disclosure", "table")
        : one("heading", "text", "notice", "button", "field", "checkbox", "progress", "chart", "asset")
      return box[type]
        ? { id, type, ...box[type](), children: Array.from({ length: pick(3) }, () => makeNode(depth + 1, undefined, type === "table")) }
        : { id, type, ...leaf[type]() }
    }

    const mountOptions = { resolveAsset: (a) => (a.mediaType.startsWith("audio/") ? null : a.uri) }
    const session = createSurfaceSession({ onAction: () => ({ status: "succeeded" }) })
    session.receive({
      v: 2, type: "surface.started",
      data: { surfaceId: "p", revision: 0, root: { children: Array.from({ length: 6 }, () => makeNode()) } },
    })
    const live = document.querySelector("#root")
    live.replaceChildren()
    const mLive = mountSurface(live, session, "p", mountOptions)

    const shot = (el) => {
      const line = (n) => {
        if (n.nodeType !== 1) return n.data
        const g18 = n === document.activeElement && n.tagName === "BUTTON" && n.getAttribute("aria-disabled") === "true" && n.getAttribute("data-action-state") !== "pending"
        const attrs = [...n.attributes]
          .filter((a) => (a.value || a.name !== "style") && !(g18 && a.name === "aria-disabled"))
          .map((a) => `${a.name}="${a.value}"`)
        if (g18) attrs.push('disabled=""')
        return `<${n.tagName} ${attrs.sort().join(" ")}>${[...n.childNodes].map(line).join("")}</>`
      }
      return [...el.childNodes].map(line).join("").replace(/genui-\d+-/g, "genui-N-") + "::" +
        [...el.querySelectorAll("input,select,textarea,button")].map((c) => c.type === "checkbox" || c.type === "radio" ? String(c.checked) : c.value).join("|")
    }
    const allIds = (view) => {
      const out = []
      const walk = (p) => { for (const c of view.getChildIds(p)) { out.push(c); walk(c) } }
      walk("p")
      return out
    }
    const inside = (view, id, anc) => {
      for (let p = id; p && p !== "p"; p = view.getParentId(p)) if (p === anc) return true
      return false
    }

    let bad = 0
    let focusLost = 0
    let compared = 0
    for (let i = 0; i < 5000; i++) {
      const view = session.surface("p")
      const ids = allIds(view)
      const id = ids[pick(ids.length)]
      const node = id && view.getNode(id)
      const containers = ["p", ...ids.filter((x) => ["group", "disclosure"].includes(view.getNode(x).type))]
      const tables = ids.filter((x) => view.getNode(x).type === "table")
      const focusables = [...live.querySelectorAll("input,select,textarea,button")].filter((e) => !e.disabled && e.getClientRects().length)
      if (next() < 0.25 && focusables.length) focusables[pick(focusables.length)].focus()
      const a = document.activeElement
      const owner = a && a !== document.body && a.closest?.("[data-node-id]")?.getAttribute("data-node-id")
      const ownerType = owner && view.getNode(owner)?.type

      const r = next()
      const patch = []
      if ((r < 0.22 && ids.length < 36) || ids.length === 0) {
        const p = one(...containers, ...tables)
        const isTbl = p !== "p" && view.getNode(p).type === "table"
        patch.push({ op: "insert", parentId: p, index: pick(view.getChildIds(p).length + 1), node: makeNode(1, undefined, isTbl) })
      } else if (r < 0.34 && node) {
        patch.push({ op: "remove", nodeId: id })
      } else if (r < 0.54 && node) {
        const parentOk = (p) => (node.type === "row") === (p !== "p" && view.getNode(p).type === "table")
        const ps = ["p", ...ids].filter((p) => !inside(view, p, id) && (p === "p" || box[view.getNode(p).type]) && parentOk(p))
        if (ps.length) {
          const p = one(...ps)
          patch.push({ op: "move", nodeId: id, parentId: p, index: pick(view.getChildIds(p).filter((x) => x !== id).length + 1) })
        }
      } else if (r < 0.68 && node) {
        if (node.type === "text" && next() < 0.4) {
          patch.push({ op: "append", nodeId: id, text: "+" })
        } else {
          const nextProps = (leaf[node.type] ?? box[node.type])()
          const gone = Object.keys(node.props).filter((k) => !(k in nextProps) && k !== "action")
          patch.push({ op: "set", nodeId: id, props: nextProps, unset: gone })
        }
      } else if (r < 0.78 && node && node.type !== "row") {
        patch.push({ op: "replace", nodeId: id, node: makeNode(1, id, false) })
      } else if (r < 0.90 && node) {
        const t = node.type
        if (t === "field") view.setInput(id, `v${pick(4)}`)
        else if (t === "checkbox" || t === "disclosure") view.setInput(id, next() < 0.5)
        else if (t === "table") { const k = view.getChildIds(id); if (k.length) view.setInput(id, one(...k)) }
        else if (t === "chart") view.setInput(id, String(pick(3)))
      } else if (r < 0.95) {
        for (const x of ids) if (view.getNode(x).input?.conflict) view.resolveConflict(x, one("mine", "theirs"))
      } else {
        // Multi-op unwrap or snapshot
        const grp = ids.find((x) => view.getNode(x).type === "group" && view.getChildIds(x).length > 0 && view.getParentId(x) === "p")
        if (grp && next() < 0.5) {
          for (const ch of view.getChildIds(grp)) patch.push({ op: "move", nodeId: ch, parentId: "p", index: 0 })
          patch.push({ op: "remove", nodeId: grp })
        } else {
          const snap = structuredClone(view.snapshot())
          const kids = [...snap.children]
          for (let k = kids.length - 1; k > 0; k--) { const j = pick(k + 1); [kids[k], kids[j]] = [kids[j], kids[k]] }
          session.receive({ v: 2, type: "surface.started", data: { surfaceId: "p", revision: view.info().revision + 1, root: { children: kids } } })
        }
      }

      if (patch.length) {
        session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "p", baseRevision: view.info().revision, nextRevision: view.info().revision + 1, patch } })
      }
      compared += 1
      const fresh = document.createElement("main")
      const mFresh = mountSurface(fresh, session, "p", mountOptions)
      if (shot(live) !== shot(fresh)) bad += 1
      mFresh.dispose()
      if (owner && session.surface("p").getNode(owner)?.type === ownerType && document.activeElement !== a && a.isConnected && !a.disabled && a.getClientRects().length) {
        focusLost += 1
      }
    }
    mLive.dispose()
    return { bad, focusLost, compared }
  }, { sessionModUrl })
  assert.equal(parityRes.bad, 0, `Expected 0 parity mismatches across ${parityRes.compared} events, got ${parityRes.bad}`)
  assert.equal(parityRes.focusLost, 0, `Expected 0 focus losses across ${parityRes.compared} events, got ${parityRes.focusLost}`)
  console.log(`Parity (${parityRes.compared} random nested events, all 13 components, compared every event, seed 20261223): 0 mismatches, 0 focus losses`)

  // ------------------------------------------------------------------ 3. Named G12, G13, G18, focus recovery, security, listener leaks
  const named = await page.evaluate(async ({ sessionModUrl }) => {
    const { createSurfaceSession } = await import(sessionModUrl)
    const { mountSurface } = await import("/dist/dom.js")
    const root = document.querySelector("#root")
    root.replaceChildren()

    // G12 in browser: unset select shows placeholder, offered "" selects its option, off-list shows (not offered) + aria-invalid
    const s12 = createSurfaceSession()
    s12.receive({
      v: 2, type: "surface.started",
      data: {
        surfaceId: "s", revision: 0,
        root: {
          children: [
            { id: "p1", type: "field", label: "Plan", placeholder: "Pick plan", options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }] },
            { id: "p2", type: "field", label: "Filter", value: "", options: [{ value: "", label: "Any" }, { value: "x", label: "X" }] },
          ],
        },
      },
    })
    const m12 = mountSurface(root, s12, "s")
    const sel1 = m12.element("p1").querySelector("select")
    const sel2 = m12.element("p2").querySelector("select")
    const g12Placeholder = sel1.value === "" && sel1.selectedOptions[0].textContent === "Pick plan"
    const g12EmptyOffered = sel2.value === "" && sel2.selectedOptions[0].textContent === "Any"
    sel1.value = "b"
    sel1.dispatchEvent(new Event("change", { bubbles: true }))
    s12.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "p1", props: { options: [{ value: "a", label: "Alpha" }] } }] } })
    const g12OffList = sel1.value === "b" && sel1.getAttribute("aria-invalid") === "true" && /\(not offered\)/.test(sel1.selectedOptions[0].textContent)
    m12.dispose()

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

    // Focus recovery on removal and updates (chart value update, Keep mine conflict, field -> text)
    const sf = createSurfaceSession()
    sf.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "a", type: "field", label: "A", value: "v0" }, { id: "c", type: "chart", label: "C", points: ["x", "y"], series: [{ name: "s", values: [1, 2] }] }, { id: "b", type: "field", label: "B" }] } } })
    const mf = mountSurface(root, sf, "s")
    mf.element("c").querySelector("details").open = true
    const chartRadio = mf.element("c").querySelectorAll("input")[1]
    chartRadio.focus()
    sf.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "c", props: { series: [{ name: "s", values: [1, 4] }] } }] } })
    const chartRadioKept = document.activeElement === chartRadio

    sf.surface("s").setInput("a", "mine")
    sf.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 1, nextRevision: 2, patch: [{ op: "set", nodeId: "a", props: { value: "theirs" } }] } })
    const keepBtn = mf.element("a").querySelector('[data-conflict-action="mine"]')
    keepBtn.focus()
    keepBtn.click()
    const conflictRecovered = document.activeElement !== document.body && root.contains(document.activeElement)

    const ia = mf.element("a").querySelector("input")
    ia.focus()
    sf.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 2, nextRevision: 3, patch: [{ op: "replace", nodeId: "a", node: { id: "a", type: "text", text: "Sent" } }] } })
    const typeChangeRecovered = document.activeElement !== document.body && root.contains(document.activeElement)

    sf.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 3, nextRevision: 4, patch: [{ op: "remove", nodeId: "c" }] } })
    const ib = mf.element("b").querySelector("input")
    ib.focus()
    sf.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 4, nextRevision: 5, patch: [{ op: "remove", nodeId: "b" }] } })
    const movedToRoot = document.activeElement === root && root.getAttribute("tabindex") === "-1"
    mf.dispose()

    // Moving a selected row into another selectable table keeps destination selection checked
    const st = createSurfaceSession()
    const mkTbl = (id, rows, selected) => ({ id, type: "table", label: id, selectable: true, selected, columns: [{ key: "a", label: "A" }], children: rows.map((r) => ({ id: r, type: "row", cells: { a: r } })) })
    st.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [mkTbl("t1", ["r1", "r2"], "r1"), mkTbl("t2", ["r8", "r9"], "r9")] } } })
    const mt = mountSurface(root, st, "s")
    st.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "move", nodeId: "r1", parentId: "t2", index: 0 }] } })
    const rowMoveRadioKept = mt.element("r9").querySelector("input").checked === true
    mt.dispose()

    // 1,000 mounts and disposals
    const sl = createSurfaceSession()
    sl.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "f", type: "field", label: "F" }, { id: "b", type: "button", text: "B", action: { name: "x" } }] } } })
    let leaks = 0
    for (let i = 0; i < 1000; i++) {
      const ml = mountSurface(root, sl, "s")
      ml.dispose()
      if (ml.stats().listeners !== 0) leaks += 1
    }

    return { g12Placeholder, g12EmptyOffered, g12OffList, g13Ok, pendingFocused, doneFocused, blurredDisabled, chartRadioKept, conflictRecovered, typeChangeRecovered, movedToRoot, rowMoveRadioKept, leaks }
  }, { sessionModUrl })
  assert.deepEqual(named, {
    g12Placeholder: true,
    g12EmptyOffered: true,
    g12OffList: true,
    g13Ok: true,
    pendingFocused: true,
    doneFocused: true,
    blurredDisabled: true,
    chartRadioKept: true,
    conflictRecovered: true,
    typeChangeRecovered: true,
    movedToRoot: true,
    rowMoveRadioKept: true,
    leaks: 0,
  })

  // Unwrap, container type change, and deferred sibling order (with and without moveBefore, including CDP IME)
  for (const disableMB of [false, true]) {
    await page.goto(`${baseUrl}/__test__`)
    if (disableMB) await page.evaluate(() => { delete Element.prototype.moveBefore })

    // Unwrap with focus, selection, scroll, and IME
    await page.evaluate(async ({ sessionModUrl }) => {
      const { createSurfaceSession } = await import(sessionModUrl)
      const { mountSurface } = await import("/dist/dom.js")
      const root = document.querySelector("#root")
      root.replaceChildren()
      const s = createSurfaceSession()
      s.receive({
        v: 2, type: "surface.started",
        data: {
          surfaceId: "u", revision: 0,
          root: {
            children: [
              { id: "box", type: "group", children: [{ id: "f", type: "field", label: "Name", value: "" }, { id: "log", type: "field", label: "Log", kind: "multiline", value: Array(40).fill("line").join("\n") }] },
              { id: "z", type: "field", label: "Other", value: "" },
            ],
          },
        },
      })
      window.__s = s
      window.__m = mountSurface(root, s, "u")
      window.__ends = 0
      const i = window.__m.element("f").querySelector("input")
      i.addEventListener("compositionend", () => { window.__ends += 1 })
      i.focus()
      window.__m.element("log").querySelector("textarea").scrollTop = 50
    }, { sessionModUrl })
    await cdp.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 })
    await page.evaluate(() => {
      window.__s.receive({
        v: 2, type: "surface.updated",
        data: {
          surfaceId: "u", baseRevision: 0, nextRevision: 1,
          patch: [{ op: "move", nodeId: "f", parentId: "u", index: 0 }, { op: "move", nodeId: "log", parentId: "u", index: 1 }, { op: "remove", nodeId: "box" }],
        },
      })
    })
    const unwrapMidEnds = await page.evaluate(() => window.__ends)
    await cdp.send("Input.insertText", { text: "日本" })
    const unwrapRes = await page.evaluate(() => ({
      connected: window.__m.element("f").isConnected,
      val: window.__s.surface("u").getNode("f").input.value,
      scroll: window.__m.element("log").querySelector("textarea").scrollTop,
    }))
    assert.equal(unwrapMidEnds, 0, `Unwrap broke composition early (moveBefore=${!disableMB})`)
    assert.deepEqual(unwrapRes, { connected: true, val: "日本", scroll: 50 })

    // Container type change (group -> open disclosure) with focus, scroll, and IME
    await page.evaluate(async ({ sessionModUrl }) => {
      const { createSurfaceSession } = await import(sessionModUrl)
      const { mountSurface } = await import("/dist/dom.js")
      const root = document.querySelector("#root")
      window.__m?.dispose()
      root.replaceChildren()
      const kids = [{ id: "f", type: "field", label: "Name", value: "" }, { id: "log", type: "field", label: "Log", kind: "multiline", value: Array(40).fill("line").join("\n") }]
      const s = createSurfaceSession()
      s.receive({ v: 2, type: "surface.started", data: { surfaceId: "c", revision: 0, root: { children: [{ id: "box", type: "group", title: "A", children: kids }] } } })
      window.__s = s
      window.__kids = kids
      window.__m = mountSurface(root, s, "c")
      window.__m.element("f").querySelector("input").focus()
      window.__m.element("log").querySelector("textarea").scrollTop = 50
    }, { sessionModUrl })
    await cdp.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 })
    await page.evaluate(() => {
      window.__s.receive({
        v: 2, type: "surface.updated",
        data: { surfaceId: "c", baseRevision: 0, nextRevision: 1, patch: [{ op: "replace", nodeId: "box", node: { id: "box", type: "disclosure", label: "A", open: true, children: window.__kids } }] },
      })
    })
    await cdp.send("Input.insertText", { text: "日本" })
    const ctRes = await page.evaluate(() => ({
      type: window.__m.element("box").getAttribute("data-node-type"),
      focused: document.activeElement === window.__m.element("f").querySelector("input"),
      val: window.__s.surface("c").getNode("f").input.value,
      scroll: window.__m.element("log").querySelector("textarea").scrollTop,
    }))
    assert.deepEqual(ctRes, { type: "disclosure", focused: true, val: "日本", scroll: 50 })

    // Deferred sibling order without moveBefore
    if (disableMB) {
      await page.evaluate(async ({ sessionModUrl }) => {
        const { createSurfaceSession } = await import(sessionModUrl)
        const { mountSurface } = await import("/dist/dom.js")
        const root = document.querySelector("#root")
        window.__m?.dispose()
        root.replaceChildren()
        const s = createSurfaceSession()
        s.receive({ v: 2, type: "surface.started", data: { surfaceId: "d", revision: 0, root: { children: [{ id: "a", type: "text", text: "a" }, { id: "b", type: "text", text: "b" }, { id: "x", type: "field", label: "X", value: "" }] } } })
        window.__s = s
        window.__m = mountSurface(root, s, "d")
        window.__m.element("x").querySelector("input").focus()
      }, { sessionModUrl })
      await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 })
      await page.evaluate(() => {
        window.__s.receive({
          v: 2, type: "surface.updated",
          data: { surfaceId: "d", baseRevision: 0, nextRevision: 1, patch: [{ op: "move", nodeId: "x", parentId: "d", index: 0 }, { op: "insert", parentId: "d", index: 0, node: { id: "n", type: "text", text: "n" } }] },
        })
      })
      await cdp.send("Input.insertText", { text: "日" })
      const ord = await page.evaluate(() => ({
        dom: [...document.querySelector("#root").children].map((e) => e.getAttribute("data-node-id")).join(","),
        want: window.__s.surface("d").getChildIds("d").join(","),
      }))
      assert.equal(ord.dom, ord.want, `Deferred move sibling order mismatch: ${ord.dom} vs ${ord.want}`)
    }
  }
  console.log("Named G12, G13, G18, focus recovery, unwrap, container type change, deferred order, and 1,000 mount/dispose checks passed")

  // ------------------------------------------------------------------ 3b. What an action sends is what the user sees, with real keys
  async function openForm(on, children) {
    await on.goto(`${baseUrl}/__test__`)
    await on.evaluate(async ({ sessionModUrl, children }) => {
      const { createSurfaceSession } = await import(sessionModUrl)
      const { mountSurface } = await import("/dist/dom.js")
      let revision = 0
      window.sent = []
      window.session = createSurfaceSession({ onAction: (action) => { sent.push(action.args); return { status: "succeeded" } } })
      window.send = (...patch) => session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "t", baseRevision: revision, nextRevision: ++revision, patch } }).outcome
      session.receive({ v: 2, type: "surface.started", data: { surfaceId: "t", revision: 0, root: { children } } })
      window.mounted = mountSurface(document.querySelector("#root"), session, "t")
      window.look = (id) => {
        const el = mounted.element(id), control = el.querySelector("input,select,textarea") ?? el
        const { value, problem } = session.surface("t").getNode(id).input
        return { shown: control.value, bad: control.validity?.badInput, invalid: control.getAttribute("aria-invalid"), error: el.querySelector('[data-part="error"]')?.textContent, value, problem }
      }
    }, { sessionModUrl, children })
  }
  const go = (args) => ({ id: "go", type: "button", text: "Go", liveAction: true, action: { name: "go", args, repeat: true } })
  const press = (on) => on.click('[data-node-id="go"] button'), sent = (on) => on.evaluate(() => sent)

  await openForm(page, [{ id: "n", type: "field", kind: "number", label: "Quantity", value: 5 }, go({ n: { $input: "n" } })])
  await page.click('[data-node-id="n"] input', { clickCount: 3 })
  await page.keyboard.type("1-2")
  await press(page)
  assert.deepEqual(await page.evaluate(() => look("n")), { shown: "1-2", bad: false, invalid: "true", error: "Invalid number.", value: "1-2", problem: "bad_number" })
  assert.deepEqual(await sent(page), [], "A number that nobody can read was sent")
  await page.click('[data-node-id="n"] input', { clickCount: 3 })
  await page.keyboard.type("-7.5")
  await press(page)
  assert.deepEqual(await sent(page), [{ n: -7.5 }])
  await page.click('[data-node-id="n"] input', { clickCount: 3 })
  await page.keyboard.type("1,5")
  await press(page)
  assert.deepEqual([(await page.evaluate(() => look("n"))).problem, (await sent(page)).length], ["bad_number", 1])

  // Where the comma separates the decimals, the field shows and sends the point.
  const german = await browser.newPage({ locale: "de-DE" })
  await openForm(german, [{ id: "n", type: "field", kind: "number", label: "Menge" }, go({ n: { $input: "n" } })])
  await german.click('[data-node-id="n"] input')
  await german.keyboard.type("12,5")
  await press(german)
  assert.deepEqual([(await german.evaluate(() => look("n"))).shown, await sent(german)], ["12.5", [{ n: 12.5 }]])
  await german.click('[data-node-id="n"] input', { clickCount: 3 })
  await german.keyboard.type("1.234,5")
  await press(german)
  assert.deepEqual([(await german.evaluate(() => look("n"))).problem, (await sent(german)).length], ["bad_number", 1])
  // A former password is no number that the user can see, so it goes out as it was typed.
  await openForm(german, [{ id: "pw", type: "field", kind: "password", label: "Code" }, go({ pw: { $input: "pw" } })])
  await german.click('[data-node-id="pw"] input')
  await german.keyboard.type("ab")
  assert.equal(await german.evaluate(() => send({ op: "set", nodeId: "pw", props: { kind: "number" } })), "applied")
  await german.keyboard.type(",cd")
  assert.deepEqual(await german.evaluate(() => { const { type, value } = document.querySelector('[data-node-id="pw"] input'); return [type, value, session.surface("t").getNode("pw").input.value] }), ["password", "ab,cd", "ab,cd"])
  await german.close()

  // A date with a part that is missing: Chromium gives "" and, when it was empty before, no input event.
  for (const start of ["2026-01-02", undefined]) {
    await openForm(page, [{ id: "d", type: "field", kind: "date", label: "Date", ...(start ? { value: start } : {}) }, go({ d: { $input: "d" } })])
    await page.click('[data-node-id="d"] input', { position: { x: 14, y: 18 } })
    await page.keyboard.press(start ? "Backspace" : "3")
    assert.equal(await page.evaluate(() => look("d").bad), true, "The test did not make a partial date")
    assert.deepEqual(await page.evaluate(() => [send({ op: "set", nodeId: "d", props: { description: "Day of travel" } }), look("d")]),
      ["applied", { shown: "", bad: true, invalid: "true", error: "Invalid format.", value: "unreadable", problem: "bad_format" }], `date from ${start}`)
    await press(page)
    assert.deepEqual(await sent(page), [], "A date that nobody can read was sent")
    if (start) {
      await page.click('[data-node-id="d"] input', { position: { x: 14, y: 18 } })
      await page.keyboard.type("03")
      await press(page)
      assert.deepEqual([(await page.evaluate(() => look("d"))).invalid, await sent(page)], [null, [{ d: "2026-03-02" }]])
    } else {
      // Giving the control back empties it.
      assert.deepEqual(await page.evaluate(() => { session.surface("t").clearInput("d"); return look("d") }), { shown: "", bad: false, invalid: null, error: undefined, value: null, problem: undefined })
    }
  }

  // A choice that is gone is not sent, and the user sees why.
  await openForm(page, [
    { id: "tbl", type: "table", label: "Invoices", selectable: true, columns: [{ key: "n", label: "No." }], children: [{ id: "r1", type: "row", cells: { n: "A" } }, { id: "r2", type: "row", cells: { n: "B" } }] },
    { id: "ch", type: "chart", label: "Months", points: ["Jan", "Feb"], series: [{ name: "x", values: [1, 2] }] }, go({ row: { $input: "tbl" }, point: { $input: "ch" } }),
  ])
  await page.click('[data-node-id="r2"] input')
  await page.click('[data-node-id="ch"] rect[data-point="1"]')
  await press(page)
  assert.deepEqual(await sent(page), [{ row: "r2", point: "1" }])
  const goneOf = (id) => page.evaluate((id) => { const el = mounted.element(id); return [el.querySelector('[data-part="error"]')?.textContent, el.getAttribute("aria-describedby") === el.querySelector('[data-part="error"]')?.id] }, id)
  assert.equal(await page.evaluate(() => send({ op: "remove", nodeId: "r2" }, { op: "set", nodeId: "ch", props: { points: ["Jan"], series: [{ name: "x", values: [1] }] } })), "applied")
  assert.deepEqual([await goneOf("tbl"), await goneOf("ch")], [["Not offered. Choose again.", true], ["Not offered. Choose again.", true]])
  await press(page)
  assert.equal((await sent(page)).length, 1, "A row that is gone was sent")
  await page.click('[data-node-id="r1"] input')
  await page.click('[data-node-id="ch"] rect[data-point="0"]')
  await press(page)
  assert.deepEqual([(await sent(page))[1], (await goneOf("tbl"))[0]], [{ row: "r1", point: "0" }, undefined])
  // The chosen row is still there, but this app cannot show it any more: its radio is off and an action does not send it.
  assert.equal(await page.evaluate(() => send({ op: "set", nodeId: "r1", props: { requires: ["row@9"], fallback: { type: "row", cells: { n: "Old" } } } })), "applied")
  assert.deepEqual([await page.evaluate(() => mounted.element("r1").querySelector("input").disabled), await goneOf("tbl")], [true, ["Not offered. Choose again.", true]])
  await press(page)
  assert.equal((await sent(page)).length, 2, "A row that cannot be shown was sent")
  assert.equal(await page.evaluate(() => send({ op: "set", nodeId: "r1", unset: ["requires", "fallback"] })), "applied")
  assert.deepEqual([await page.evaluate(() => { const { disabled, checked } = mounted.element("r1").querySelector("input"); return [disabled, checked] }), (await goneOf("tbl"))[0]], [[false, true], undefined])

  // A degraded node offers nothing that works. An untouched required field is not wrong, and a refused action shows what is missing.
  const later = (id, fallback, more = {}) => ({ id, type: "later", fallback, ...more })
  await openForm(page, [
    later("b", { type: "button", text: "Run", action: { name: "run" } }), later("f", { type: "field", label: "F" }), later("n", { type: "field", kind: "number", label: "N" }), later("s", { type: "field", label: "S", options: [{ value: "a", label: "A" }] }),
    later("c", { type: "checkbox", label: "C" }), later("d", { type: "disclosure", label: "D" }, { children: [{ id: "inside", type: "text", text: "Inside" }] }), { id: "odd", type: "button", text: "Odd", action: 123 },
    later("tb", { type: "table", label: "T", selectable: true, columns: [{ key: "a", label: "A" }] }, { children: [{ id: "tr", type: "row", cells: { a: 1 } }] }), later("cs", { type: "chart", label: "Ch", series: [{ name: "x", values: [1] }] }),
    { id: "must", type: "field", label: "Name", required: true }, { id: "agree", type: "checkbox", label: "I agree", required: true }, go({ who: { $input: "must" }, yes: { $input: "agree" } }),
  ])
  assert.deepEqual(await page.evaluate(() => ["b", "f", "n", "s", "c", "d", "odd", "tb", "cs"].filter((id) => [...mounted.element(id).querySelectorAll("input,select,textarea,button")].some((el) => !el.disabled))), [], "A degraded node has a control that works")
  assert.equal(await page.evaluate(() => mounted.element("inside").getClientRects().length > 0), true, "A disclosure that nobody can open hides its children")
  const wrong = () => page.evaluate(() => ["must", "agree"].map((id) => [mounted.element(id).querySelector("input").getAttribute("aria-invalid"), session.surface("t").getNode(id).input.problem]))
  assert.deepEqual(await wrong(), [[null, "required"], [null, "required"]])
  await press(page)
  assert.deepEqual([await wrong(), await sent(page)], [[["true", "required"], ["true", "required"]], []])
  await page.click('[data-node-id="must"] input')
  await page.keyboard.type("Ada")
  await page.click('[data-node-id="agree"] input')
  await press(page)
  assert.deepEqual([await wrong(), await sent(page)], [[[null, undefined], [null, undefined]], [{ who: "Ada", yes: true }]])
  // The producer clears the form that was sent: it starts again without an error.
  await page.evaluate(() => send({ op: "set", nodeId: "must", props: { value: "" } }))
  assert.deepEqual((await wrong())[0], [null, "required"])
  console.log("What the user sees is what an action sends: unreadable numbers and dates, decimal comma, rows and points that are gone, degraded controls, required fields")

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
            { id: "hidden_note", type: "text", text: "Should stay hidden", hidden: true },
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
    const rowYs = [...window.__showcase.element("r_us").children].map((e) => Math.round(e.getBoundingClientRect().top))
    const hiddenRects = window.__showcase.element("hidden_note").getClientRects().length
    return { controlCount: controls.length, missingNames, brokenDescribedBy, svgFocusable, rowSameLine: new Set(rowYs).size === 1, hiddenRects }
  })
  assert.deepEqual(a11y.missingNames, [], `Controls missing accessible names: ${a11y.missingNames}`)
  assert.deepEqual(a11y.brokenDescribedBy, [], `Broken aria-describedby: ${a11y.brokenDescribedBy}`)
  assert.equal(a11y.svgFocusable, 0, "SVG inside aria-hidden must have no focusable descendants")
  assert.equal(a11y.rowSameLine, true, "Documented stylesheet must keep table cells on a single row")
  assert.equal(a11y.hiddenRects, 0, "Documented stylesheet must hide hidden:true nodes")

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

  // ------------------------------------------------------------------ 5b. The answer to a request: next to its button, for a screen reader, one time
  if (sessionMode === "real") {
    for (const adapter of ["dom", "react"]) for (const answerFirst of [true, false]) {
      const name = `${adapter}, ${answerFirst ? "answer, then offer" : "offer, then answer"}`
      await page.goto(`${baseUrl}/__test__`)
      await page.evaluate(async ({ adapter, sessionModUrl }) => {
        const { createSurfaceSession } = await import(sessionModUrl), root = document.querySelector("#root")
        const session = window.__s = createSurfaceSession({ onAction() {} })
        let revision = 0
        window.__offer = (value) => session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: revision, nextRevision: ++revision, patch: [{ op: "data", path: "/total", value }] } })
        session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { data: { total: 20 }, children: [
          { id: "pay", type: "button", text: "Pay", liveAction: true, action: { name: "pay", args: { total: { $bind: "/total" } } } }] } } })
        if (adapter === "dom") (await import("/dist/dom.js")).mountSurface(root, session, "s")
        else {
          const { createElement: el, Fragment } = await import("react"), { createRoot } = await import("react-dom/client"), { Surface } = await import("/dist/react.js")
          // The button of docs/RENDERERS.md.
          const button = ({ node: { id, props, action }, view }) => el(Fragment, null,
            el("button", { disabled: !["ready", "failed"].includes(action?.state ?? "off"), "aria-describedby": `${id}-answer`, onClick: () => view.act(id) }, props.text),
            el("span", { id: `${id}-answer`, role: "status" }, action?.message ?? action?.last?.message ?? ""))
          createRoot(root).render(el(Surface, { session, surfaceId: "s", components: { button } }))
        }
      }, { adapter, sessionModUrl })
      await page.getByRole("button", { name: "Pay" }).click()
      await page.getByRole("status").waitFor({ state: "attached" })
      // What a live region tells: each text that comes into it after the press.
      const told = await page.evaluate(async ({ answerFirst }) => {
        const status = document.querySelector('[role="status"]'), told = [], pause = () => new Promise((done) => setTimeout(done, 30))
        new MutationObserver(() => told.push(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true })
        const s = window.__s, answer = () => s.settleAction(s.actions()[0].id, { status: "rejected", message: "The price changed." }), offer = () => window.__offer(21)
        for (const step of answerFirst ? [answer, offer] : [offer, answer]) { step(); await pause() }
        window.__offer(22)
        await pause()
        return { told, same: document.querySelector('[role="status"]') === status, count: document.querySelectorAll('[role="status"], [role="alert"]').length }
      }, { answerFirst })
      assert.deepEqual(told, { told: ["The price changed."], same: true, count: 1 }, name)
      const cdp = await page.context().newCDPSession(page), { nodes } = await cdp.send("Accessibility.getFullAXTree")
      const button = nodes.find(({ role, name }) => role?.value === "button" && name?.value === "Pay"), status = nodes.find(({ role }) => role?.value === "status")
      assert.equal(button?.description?.value, "The price changed.", `${name}: the description of the button`)
      assert.equal(status?.properties.find(({ name }) => name === "live")?.value.value, "polite", `${name}: the live region`)
      assert.equal(await page.getByRole("button", { name: "Pay" }).isEnabled(), true)
      await cdp.detach()
    }
    // Every control of ./dom that can send a request, also a repeated one, which has no `pending` in its view.
    const controls = [
      [{ type: "button", text: "Add" }, (el) => el.getByRole("button").click(), "button"],
      [{ type: "field", label: "Note" }, async (el) => { await el.getByRole("textbox").fill("a"); await el.getByRole("textbox").blur() }, "textbox"],
      [{ type: "checkbox", label: "Agree" }, (el) => el.getByRole("checkbox").click(), "checkbox"],
      [{ type: "table", label: "Rooms", selectable: true, columns: [{ key: "n", label: "N" }], children: [{ id: "r", type: "row", cells: { n: 1 } }] }, (el) => el.getByRole("radio").click(), "table"],
      [{ type: "chart", label: "Latency", points: ["Mon"], series: [{ name: "p95", values: [12] }] }, (el) => el.locator("rect[data-point]").click(), "figure"],
    ]
    for (const [node, press, role] of controls) {
      await page.goto(`${baseUrl}/__test__`)
      await page.evaluate(async ({ node, sessionModUrl }) => {
        const { createSurfaceSession } = await import(sessionModUrl), { mountSurface } = await import("/dist/dom.js"), session = window.__s = createSurfaceSession({ onAction() {} })
        session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "c", liveAction: true, action: { name: "go", repeat: true }, ...node }] } } })
        session.receive({ type: "surface.completed", data: { surfaceId: "s", revision: 0 } })
        mountSurface(document.querySelector("#root"), session, "s")
      }, { node, sessionModUrl })
      await press(page.locator("#root"))
      const told = await page.evaluate(async () => {
        const status = document.querySelector('[role="status"]'), told = []
        new MutationObserver(() => told.push(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true })
        window.__s.settleAction(window.__s.actions()[0].id, { status: "rejected", message: "Not today." })
        await new Promise((done) => setTimeout(done, 30))
        return [told, document.querySelectorAll('[role="status"], [role="alert"]').length]
      })
      assert.deepEqual(told, [["Not today."], 1], node.type)
      const cdp = await page.context().newCDPSession(page), { nodes } = await cdp.send("Accessibility.getFullAXTree")
      assert.equal(nodes.find((other) => other.role?.value === role)?.description?.value, "Not today.", `${node.type}: the description`)
      await cdp.detach()
    }
    console.log("Answers passed: ./dom and ./react show a refusal next to its button before and after the new offer, ./dom also at each other control, and a live region gets it one time (no screen reader was used)")
  }

  // ------------------------------------------------------------------ 5c. Two trips with the same ids: nothing of one opening gets into the next one
  if (sessionMode === "real") {
    const failures = [], done = []
    const check = async (name, run) => { try { await run(); done.push(name) } catch (error) { failures.push(`${name}: ${error.message}`) } }
    const setup = async (children, { moveBefore = true, adapter = "dom", strictMode = false } = {}) => {
      await page.goto(`${baseUrl}/__test__`)
      await page.evaluate(async ({ children, moveBefore, adapter, strictMode, sessionModUrl }) => {
        if (!moveBefore) delete Element.prototype.moveBefore
        const { createSurfaceSession } = await import(sessionModUrl), root = document.querySelector("#root")
        const runs = new WeakMap()
        window.calls = []
        window.makeSession = () => {
          const session = createSurfaceSession({ onAction: (request) => { calls.push(request); return new Promise(() => {}) } })
          runs.set(session, 0)
          return session
        }
        // Each start is a new run. `trip` says how a producer would start it, `close` comes from the host.
        window.trip = (children, { on = session, id = "trip" } = {}) => { runs.set(on, runs.get(on) + 1); return on.receive({ v: 2, type: "surface.started", data: { surfaceId: id, epoch: `run-${runs.get(on)}`, revision: 0, root: { children } } }).outcome }
        window.send = (...patch) => { const { epoch, revision } = view().info(); return session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "trip", epoch, baseRevision: revision, nextRevision: revision + 1, patch } }).outcome }
        window.view = () => session.surface("trip")
        window.session = makeSession()
        trip(children)
        window.el = (id) => root.querySelector(`[data-node-id="${id}"]`)
        window.box = (id) => el(id).querySelector("input,textarea,select")
        window.value = (id) => [box(id).value, view().getNode(id).input.value]
        window.order = () => [...root.children].map((e) => e.getAttribute("data-node-id")).join()
        // All places where a value of the first trip could turn up.
        window.places = () => [root.textContent, ...[...root.querySelectorAll("input,textarea")].map((e) => e.value), JSON.stringify(view().snapshot()), JSON.stringify(session.checkpoint()), JSON.stringify(calls.at(-1)?.args ?? null)].join("\n")
        window.at = () => { const a = document.activeElement; return a === document.body ? "body" : a === root ? "root" : a.closest("[data-node-id]")?.getAttribute("data-node-id") }
        window.frame = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)))
        window.until = async (pred, ms = 2000) => {
          const end = Date.now() + ms
          while (!pred()) {
            if (Date.now() > end) return false
            await frame()
          }
          return true
        }
        if (adapter === "dom") window.mounted = (await import("/dist/dom.js")).mountSurface(root, session, "trip")
        else {
          const { createElement: h, useState, useEffect, StrictMode } = await import("react"), { createRoot } = await import("react-dom/client"), { Surface } = await import("/dist/react.js")
          window.mounts = 0
          const components = {
            group: ({ node, children }) => h("section", { "data-node-id": node.id }, children),
            text: ({ node }) => h("p", { "data-node-id": node.id }, String(node.props.text)),
            // A draft and an error that only the component knows, a controlled and an uncontrolled control.
            field: ({ node, view }) => {
              const [error, setError] = useState("")
              useEffect(() => { mounts += 1 }, [])
              return h("div", { "data-node-id": node.id, "data-label": String(node.props.label) },
                h("input", { value: String(node.input?.value ?? ""), onChange: (e) => { view.setInput(node.id, e.target.value); setError(`${e.target.value} is sold out`) } }),
                h("textarea", {}), h("em", null, error))
            },
            button: ({ node, view }) => h("div", { "data-node-id": node.id }, h("button", { onClick: () => view.act(node.id) }, String(node.props.text))),
          }
          const drawn = createRoot(root)
          window.draw = (props) => { const surface = h(Surface, { session, surfaceId: "trip", components, ...props }); drawn.render(strictMode ? h(StrictMode, null, surface) : surface) }
          draw({})
          await until(() => mounts > 0 && el("city"))
        }
      }, { children, moveBefore, adapter, strictMode, sessionModUrl })
    }
    const compose = (text) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length })
    const commit = (text) => cdp.send("Input.insertText", { text })
    const run = (fn, arg) => page.evaluate(fn, arg)
    const city = { id: "city", type: "field", label: "City" }, note = { id: "note", type: "field", label: "Note" }, end = { id: "end", type: "text", text: "End" }
    const go = { id: "go", type: "button", text: "Go", liveAction: true, action: { name: "book", args: { city: { $input: "city" } } } }
    const formOf = [city, note, go]

    for (const moveBefore of [true, false]) {
      const dom = (name, run) => check(`dom, moveBefore ${moveBefore}: ${name}`, run)
      await dom("a Chinese composition goes on while its fields change places", async () => {
        await setup(formOf, { moveBefore })
        await run(() => { window.ends = 0; box("city").addEventListener("compositionend", () => { ends += 1 }); box("city").focus() })
        await compose("ni")
        assert.equal(await run(() => send({ op: "move", nodeId: "city", parentId: "trip", index: 2 }, { op: "move", nodeId: "go", parentId: "trip", index: 0 })), "applied")
        await compose("nihao")
        assert.equal(await run(() => ends), 0, "The composition was broken off")
        await commit("你好")
        assert.deepEqual(await run(() => [value("city"), order(), at()]), [["你好", "你好"], "go,note,city", "city"])
        await page.getByRole("button", { name: "Go" }).click()
        assert.deepEqual(await run(() => calls.map((c) => c.args)), [{ city: "你好" }])
      })
      await dom("a removed control that comes back has the last text that was finished", async () => {
        await setup(formOf, { moveBefore })
        await run(() => box("city").focus())
        await compose("shanghai"); await commit("上海")
        await compose("bei")
        await run((city) => { send({ op: "remove", nodeId: "city" }); send({ op: "insert", parentId: "trip", index: 1, node: city }) }, city)
        assert.deepEqual(await run(() => [value("note"), order(), at()]), [["", null], "note,city,go", "note"], "The next control has the focus, and not the broken text")
        const [shown, kept] = await run(() => value("city"))
        assert.equal(shown, kept)
        assert.ok(kept.startsWith("上海"), kept)
        await run(() => { box("city").focus(); box("city").select() })
        await compose("bei"); await commit("北京")
        assert.deepEqual(await run(() => value("city")), ["北京", "北京"])
      })
      await dom("a surface that opens again during a composition starts empty", async () => {
        for (const how of ["host", "listener"]) {
          await setup(formOf, { moveBefore })
          await run(() => box("city").focus())
          await compose("shanghai"); await commit("上海")
          await compose("jingdu")
          await run(async ({ how, formOf }) => {
            const again = () => { session.close("trip"); return trip(formOf) }
            if (how === "host") return again()
            // The renderer hears of the end of the first trip when the second one is there already.
            const stop = session.subscribe((change) => { if (change.cause === "event") { stop(); again() } })
            send({ op: "set", nodeId: "note", props: { label: "Remark" } })
          }, { how, formOf })
          await commit("京都")
          await run(() => frame())
          assert.deepEqual(await run(() => [value("city"), value("note"), view().info().epoch, at()]), [["", null], ["", null], "run-2", "body"], how)
          assert.doesNotMatch(await run(() => places()), /上海|京都|jingdu/, how)
          await run(() => box("city").focus())
          await compose("dongjing"); await commit("东京")
          await page.getByRole("button", { name: "Go" }).click()
          assert.deepEqual(await run(() => calls.map(({ epoch, args }) => [epoch, args])), [["run-2", { city: "东京" }]], `${how}: valid input of the second trip`)
        }
      })
      await dom("D2: a removed group leaves the page when its composing control is removed too", async () => {
        await setup([{ id: "group", type: "group", title: "Kyoto", children: [city] }, note, end], { moveBefore })
        await run(() => { window.kept = el("group"); box("city").focus() })
        await compose("jing")
        await run(() => send({ op: "move", nodeId: "city", parentId: "trip", index: 1 }, { op: "remove", nodeId: "group" }))
        // Without `moveBefore` the group has to wait. If this fails, the check below shows nothing.
        assert.equal(await run(() => kept.isConnected), !moveBefore)
        await run(() => send({ op: "remove", nodeId: "city" }))
        assert.deepEqual(await run(() => [kept.isConnected, order(), at()]), [false, "note,end", "note"])
      })
      await dom("D4: a close during a composition leaves no content on the page", async () => {
        await setup([{ id: "outer", type: "group", children: [{ id: "inner", type: "group", children: [city] }] }], { moveBefore })
        await run(() => box("city").focus())
        await compose("jing")
        await run(() => {
          send({ op: "move", nodeId: "city", parentId: "trip", index: 0 }, { op: "remove", nodeId: "outer" })
          send({ op: "insert", parentId: "trip", index: 1, node: { id: "inner", type: "group", children: [{ id: "t", type: "text", text: "Kyoto" }] } })
          session.close("trip")
        })
        assert.deepEqual(await run(() => { const root = document.querySelector("#root"); return [root.innerHTML, root.getAttribute("data-surface-status"), mounted.stats().nodes] }), ["", null, 0])
      })
    }

    await check("dom, D1: a click whose value makes the host open the surface again presses nothing in the next one", async () => {
      const agree = { id: "agree", type: "checkbox", label: "Agree", liveAction: true, action: { name: "agree" } }
      await setup([agree])
      await run((agree) => { const stop = session.subscribe((change) => { if (change.cause === "input") { stop(); session.close("trip"); trip([agree]) } }) }, agree)
      await page.getByRole("checkbox").click()
      assert.deepEqual(await run(() => [view().info().epoch, box("agree").checked, calls.length]), ["run-2", false, 0])
      await page.getByRole("checkbox").click()
      assert.deepEqual(await run(() => [box("agree").checked, calls.map(({ epoch }) => epoch)]), [true, ["run-2"]])
    })
    await check("dom, D5: the focus leaves a group that is hidden", async () => {
      await setup([{ id: "group", type: "group", children: [{ id: "in", type: "group", children: [city, note] }] }, { id: "off", type: "group", hidden: true, children: [{ id: "no", type: "field", label: "No" }] }, go])
      await run(() => { box("city").focus(); send({ op: "set", nodeId: "group", props: { hidden: true } }); return until(() => at() === "go") })
      assert.equal(await run(() => at()), "go")
      await setup([{ id: "group", type: "group", children: [city, note] }, go])
      await run(() => { box("city").focus(); send({ op: "set", nodeId: "group", props: { hidden: true } }, { op: "remove", nodeId: "city" }); return until(() => at() === "go") })
      assert.equal(await run(() => at()), "go", "Hiding the group while removing the focused control still lands on the next visible sibling")
      await setup([{ id: "group", type: "group", children: [city] }, end])
      await run(() => { box("city").focus(); send({ op: "set", nodeId: "group", props: { hidden: true } }); return until(() => at() === "root") })
      assert.equal(await run(() => at()), "root", "Nothing after the group takes the focus")
      // Also in the middle of a composition: its text counts, the control was there when the user typed.
      await setup([{ id: "group", type: "group", children: [city] }, note])
      await run(() => box("city").focus())
      await compose("京都")
      await run(() => { send({ op: "set", nodeId: "group", props: { hidden: true } }); return until(() => at() === "note") })
      assert.deepEqual(await run(() => [at(), view().getNode("city").input.value, value("note")]), ["note", "京都", ["", null]])
      await page.keyboard.type("x")
      assert.deepEqual(await run(() => value("note")), ["x", "x"])
    })
    await check("dom, S5: a password that changed is not on the page", async () => {
      await setup([{ ...city, kind: "password" }, note])
      for (const id of ["city", "note"]) { await run((id) => box(id).focus(), id); await page.keyboard.type("mine") }
      await run(() => send({ op: "set", nodeId: "note", props: { value: "theirs" } }, { op: "set", nodeId: "city", props: { value: "hunter2" } }))
      const texts = await run(() => ["note", "city"].map((id) => el(id).querySelector('[data-part="conflict"]').innerText.replace(/\s+/g, " ")))
      assert.deepEqual(texts, ["Updated: theirs Keep mine Use updated", "Updated. Keep mine Use updated"])
      assert.doesNotMatch(await page.content(), /hunter2/)
      const { nodes } = await cdp.send("Accessibility.getFullAXTree")
      assert.doesNotMatch(JSON.stringify(nodes), /hunter2/)
      await page.locator('[data-node-id="city"]').getByRole("button", { name: "Use updated" }).click()
      assert.deepEqual(await run(() => [value("city"), box("city").type]), [["hunter2", "hunter2"], "password"])
    })
    await check("dom: a double click sends one request, and two when the action may repeat", async () => {
      for (const repeat of [false, true]) {
        await setup([{ ...go, action: { name: "book", ...(repeat ? { repeat } : {}) } }])
        await page.getByRole("button", { name: "Go" }).dblclick()
        assert.equal(await run(() => calls.length), repeat ? 2 : 1)
      }
    })

    // React keeps a component whose key and type stay. So the first trip has to end for React too.
    const fill = async () => {
      await run(() => { box("city").focus(); box("city").select() })
      await compose("jingdu"); await commit("京都")
      await run(() => until(() => el("city")?.querySelector("em")?.textContent === "京都 is sold out" && box("city").value === "京都"))
      await run(() => { el("city").querySelector("textarea").value = "draft of Kyoto"; window.first = box("city"); window.began = mounts })
      assert.match(await run(() => el("city").textContent), /京都 is sold out/, "The test did not make an error in the component")
      assert.deepEqual(await run(() => value("city")), ["京都", "京都"])
    }
    const startsAgain = async (name) => {
      await run(() => until(() => first !== box("city") && mounts > began))
      assert.deepEqual(await run(() => [first === box("city"), box("city").value, el("city").querySelector("textarea").value, el("city").querySelector("em").textContent, at(), mounts > began]), [false, "", "", "", "body", true], name)
      assert.doesNotMatch(await run(() => document.querySelector("#root").textContent), /京都/, name)
    }
    for (const strictMode of [false, true]) await check(`react${strictMode ? ", StrictMode" : ""}: components start again with a surface that opens again, in one task`, async () => {
      await setup(formOf, { adapter: "react", strictMode })
      await fill()
      await run((formOf) => { session.close("trip"); trip(formOf) }, formOf)
      await startsAgain("close and start")
      assert.doesNotMatch(await run(() => places()), /京都/)
      await run(() => box("city").focus())
      await compose("dongjing"); await commit("东京")
      await run(() => until(() => value("city")[0] === "东京" && value("city")[1] === "东京"))
      await page.getByRole("button", { name: "Go" }).click()
      assert.deepEqual(await run(() => calls.map(({ epoch, args }) => [epoch, args])), [["run-2", { city: "东京" }]], "Valid input of the second trip")

      // In the middle of a composition
      await run((formOf) => { const n = mounts; session.close("trip"); trip(formOf); return until(() => mounts > n && box("city").value === "") }, formOf)
      await fill()
      await compose("nailiang")
      await run((formOf) => { session.close("trip"); trip(formOf) }, formOf)
      await commit("奈良")
      await startsAgain("close and start during a composition")
      assert.doesNotMatch(await run(() => places()), /京都|奈良|nailiang/)
    })
    await check("react: components start again with another surfaceId and with another session", async () => {
      await setup(formOf, { adapter: "react" })
      await run((formOf) => { trip(formOf, { id: "trip-2" }) }, formOf)
      await fill()
      await run(() => draw({ surfaceId: "trip-2" }))
      await startsAgain("surfaceId")
      // Back: the session still has the value of the open first trip, the component has nothing.
      await run(() => { const n = mounts; draw({}); return until(() => mounts > n && value("city")[0] === "京都") })
      assert.deepEqual(await run(() => [value("city"), el("city").querySelector("em").textContent]), [["京都", "京都"], ""])
      await fill()
      await run((formOf) => { const other = makeSession(); trip(formOf, { on: other }); draw({ session: other }) }, formOf)
      await startsAgain("session")
    })
    await check("react: an update, a snapshot and a new run of an open surface keep the component, its state, the focus and the caret", async () => {
      await setup(formOf, { adapter: "react" })
      await fill()
      const steps = [
        ["update", () => { send({ op: "set", nodeId: "city", props: { label: "Town" } }); return until(() => el("city").getAttribute("data-label") === "Town") }],
        ["reorder", () => { send({ op: "move", nodeId: "go", parentId: "trip", index: 0 }); return until(() => order() === "go,city,note") }],
        ["snapshot", (formOf) => { const { epoch, revision } = view().info(); session.receive({ v: 2, type: "surface.started", data: { surfaceId: "trip", epoch, revision: revision + 1, root: { children: [{ ...formOf[0], label: "Town snap" }, ...formOf.slice(1)] } } }); return until(() => el("city").getAttribute("data-label") === "Town snap") }],
        ["new run", (formOf) => { trip([{ ...formOf[0], label: "Town run 2" }, ...formOf.slice(1)]); return until(() => el("city").getAttribute("data-label") === "Town run 2") }],
      ]
      await run(() => box("city").setSelectionRange(1, 1))
      for (const [name, step] of steps) {
        assert.equal(await run(step, formOf), true, `${name}: expected React commit`)
        assert.deepEqual(await run(() => [first === box("city"), value("city"), el("city").querySelector("textarea").value, el("city").querySelector("em").textContent, at(), box("city").selectionStart, mounts === began]),
          [true, ["京都", "京都"], "draft of Kyoto", "京都 is sold out", "city", 1, true], name)
      }
      assert.equal(await run(() => view().info().epoch), "run-2")
      await page.keyboard.type("a")
      assert.deepEqual(await run(() => [value("city"), box("city").selectionStart]), [["京a都", "京a都"], 2])
    })

    // Stage 3 mandatory dual-itinerary Chinese IME challenge with real setScope, inputRetention, checkpoint/restore, delayed action, and onTrace
    for (const moveBefore of [true, false]) {
      await check(`dom, moveBefore ${moveBefore}: Stage 3 dual-itinerary Chinese IME (trip-kyoto <-> trip-osaka, setScope, checkpoint/restore, delayed action, onTrace)`, async () => {
        await page.goto(`${baseUrl}/__test__`)
        await page.evaluate(async ({ moveBefore, sessionModUrl }) => {
          if (!moveBefore) delete Element.prototype.moveBefore
          const { createSurfaceSession } = await import(sessionModUrl)
          const { mountSurface } = await import("/dist/dom.js")
          const { createInspector, createRecorder } = await import("/dist/inspect.js")
          const root = document.querySelector("#root")
          root.replaceChildren()
          window.__traces = []
          window.__inspector = createInspector({ limit: 500 })
          window.__recorder = createRecorder()
          window.__calls = []
          window.__deferred = new Map()
          const session = window.__s = createSurfaceSession({
            scope: "trip-kyoto",
            onTrace(entry) {
              window.__traces.push(entry)
              window.__inspector.onTrace(entry)
            },
            onAction(request, { signal }) {
              window.__calls.push({ request, signal })
              if (request.scope === "trip-kyoto") {
                return new Promise((resolve) => { window.__deferred.set(request.id, { resolve, signal }) })
              }
              return { status: "succeeded", message: "Booked Osaka" }
            },
          })
          window.__recv = (ev) => { window.__recorder.record(ev); return session.receive(ev) }
          window.__nodes = (extraHidden = false) => [
            { id: "dest", type: "field", label: "Destination" },
            { id: "notes", type: "field", label: "Notes" },
            { id: "pin", type: "field", label: "PIN", kind: "password" },
            { id: "extra", type: "field", label: "Extra", ...(extraHidden ? { hidden: true } : {}) },
            {
              id: "confirm", type: "button", text: "Confirm", liveAction: true,
              action: {
                name: "confirm", key: "itinerary-book",
                args: { dest: { $input: "dest" }, notes: { $input: "notes" }, pin: { $input: "pin" }, extra: { $input: "extra" } },
              },
            },
          ]
          window.__mounted = mountSurface(root, session, "itinerary")
          window.__el = (id) => root.querySelector(`[data-node-id="${id}"]`)
          window.__inp = (id) => window.__el(id).querySelector("input,textarea,select")
          window.__order = () => [...root.children].map((e) => e.getAttribute("data-node-id")).join(",")
          window.__at = () => { const a = document.activeElement; return a === document.body ? "body" : a === root ? "root" : a.closest("[data-node-id]")?.getAttribute("data-node-id") }
          window.__frame = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)))

          // Start trip-kyoto with untrusted wire `scope` spoofing attempt
          const startK1 = {
            v: 2, type: "surface.started", scope: "wire-spoof",
            meta: { source: "itinerary-ui", scope: "wire-spoof" },
            data: { surfaceId: "itinerary", epoch: "kyoto-1", revision: 0, scope: "wire-spoof", root: { scope: "wire-spoof", children: window.__nodes(false) } },
          }
          const r0 = window.__recv(startK1)
          if (r0.outcome !== "applied") throw new Error(`startK1 failed: ${JSON.stringify(r0)}`)
          window.__ends = 0
          window.__inp("dest").addEventListener("compositionend", () => { window.__ends += 1 })
          window.__inp("dest").focus()
        }, { moveBefore, sessionModUrl })

        // (a) Reorder fields while typing Chinese in IME composition
        await compose("jingdu")
        assert.equal(await run(() => window.__recv({
          v: 2, type: "surface.updated",
          data: {
            surfaceId: "itinerary", epoch: "kyoto-1", baseRevision: 0, nextRevision: 1,
            patch: [
              { op: "move", nodeId: "confirm", parentId: "itinerary", index: 0 },
              { op: "move", nodeId: "dest", parentId: "itinerary", index: 4 },
            ],
          },
        }).outcome), "applied")
        assert.equal(await run(() => window.__ends), 0, "Reorder broke Chinese IME composition")
        await commit("京都")
        assert.deepEqual(
          await run(() => [window.__inp("dest").value, window.__s.surface("itinerary").getNode("dest").input.value, window.__order(), window.__at(), window.__s.surface("itinerary").info().scope]),
          ["京都", "京都", "confirm,notes,pin,extra,dest", "dest", "trip-kyoto"],
        )

        // Fill notes (Chinese IME), secret pin, and extra; then hide extra & add conflict on notes
        await run(() => window.__inp("notes").focus())
        await compose("fengye"); await commit("岚山红叶")
        await run(() => window.__inp("pin").focus())
        await page.keyboard.type("KyotoSecret88")
        await run(() => window.__inp("extra").focus())
        await page.keyboard.type("KyotoHidden99")
        assert.equal(await run(() => window.__recv({
          v: 2, type: "surface.updated",
          data: {
            surfaceId: "itinerary", epoch: "kyoto-1", baseRevision: 1, nextRevision: 2,
            patch: [
              { op: "set", nodeId: "extra", props: { hidden: true } },
              { op: "set", nodeId: "notes", props: { value: "ServerKyotoNote" } },
            ],
          },
        }).outcome), "applied")

        // (b) Delete & re-add `dest` with same ID while composing -> preserves committed text & accepts next edit
        await run(() => window.__inp("dest").focus())
        await compose("shiyuan")
        assert.equal(await run(() => {
          const r1 = window.__recv({ v: 2, type: "surface.updated", data: { surfaceId: "itinerary", epoch: "kyoto-1", baseRevision: 2, nextRevision: 3, patch: [{ op: "remove", nodeId: "dest" }] } })
          const r2 = window.__recv({ v: 2, type: "surface.updated", data: { surfaceId: "itinerary", epoch: "kyoto-1", baseRevision: 3, nextRevision: 4, patch: [{ op: "insert", parentId: "itinerary", index: 0, node: { id: "dest", type: "field", label: "Destination" } }] } })
          return r1.outcome === "applied" && r2.outcome === "applied"
        }), true)
        const afterReadd = await run(() => [window.__inp("dest").value, window.__s.surface("itinerary").getNode("dest").input.value])
        assert.equal(afterReadd[0], afterReadd[1])
        assert.ok(afterReadd[0].startsWith("京都"), `Expected 京都 prefix after re-add, got ${afterReadd[0]}`)
        await run(() => { window.__inp("dest").focus(); window.__inp("dest").select() })
        await compose("jingdufu"); await commit("京都府")
        assert.equal(await run(() => window.__s.surface("itinerary").getNode("dest").input.value), "京都府")

        // (c) Reopen in SAME scope (`trip-kyoto`, new epoch `kyoto-2`) -> retains multi-step input!
        assert.equal(await run(() => window.__recv({
          v: 2, type: "surface.started",
          data: { surfaceId: "itinerary", epoch: "kyoto-2", revision: 0, root: { children: window.__nodes(true) } },
        }).outcome), "applied")
        assert.deepEqual(
          await run(() => {
            const v = window.__s.surface("itinerary")
            return [v.info().scope, v.getNode("dest").input.value, v.getNode("notes").input.value, v.getNode("extra").input.value, window.__inp("dest").value]
          }),
          ["trip-kyoto", "京都府", "岚山红叶", "KyotoHidden99", "京都府"],
        )

        // Fire delayed Kyoto confirm action & save cpKyoto
        await page.getByRole("button", { name: "Confirm" }).click()
        const kyotoState = await run(() => {
          window.__cpKyoto = window.__s.checkpoint()
          const call = window.__calls[0].request
          return {
            actionId: call.id, scope: call.scope, args: call.args,
            cpScope: window.__cpKyoto.surfaces[0].scope,
            cpHasSecret: JSON.stringify(window.__cpKyoto).includes("KyotoSecret88"),
            cpActionArgs: window.__cpKyoto.actions[0].args,
          }
        })
        assert.equal(kyotoState.scope, "trip-kyoto")
        assert.deepEqual(kyotoState.args, { dest: "京都府", notes: "岚山红叶", pin: "KyotoSecret88", extra: "KyotoHidden99" })
        assert.equal(kyotoState.cpScope, "trip-kyoto")
        assert.equal(kyotoState.cpHasSecret, false)
        assert.equal(kyotoState.cpActionArgs, null)

        // (d) Start IME composition, switch to DIFFERENT scope (`trip-osaka`), reopen with identical IDs & key
        await run(() => window.__inp("dest").focus())
        await compose("yuliu")
        assert.equal(await run(() => {
          const switched = window.__s.setScope("itinerary", "trip-osaka")
          const started = window.__recv({
            v: 2, type: "surface.started", scope: "trip-kyoto",
            data: { surfaceId: "itinerary", epoch: "osaka-1", revision: 0, scope: "trip-kyoto", root: { children: window.__nodes(false) } },
          })
          return switched && started.outcome === "applied"
        }), true)
        await commit("残留")
        await run(() => window.__frame())

        // (e part 1) Attempt restoring Kyoto checkpoint in Osaka -> scope_mismatch
        // (f) Delay Kyoto action so its Promise settles during Osaka, plus late wire/API settlement attempts
        const duringOsaka = await run(async () => {
          const kId = window.__calls[0].request.id
          const def = window.__deferred.get(kId)
          const aborted = def.signal.aborted
          const badRestore = window.__s.restore(window.__cpKyoto)
          def.resolve({ status: "succeeded", message: "Booked Kyoto Late" })
          await window.__frame()
          const lateWire = window.__recv({ v: 2, type: "surface.action", data: { surfaceId: "itinerary", actionId: kId, status: "succeeded", message: "Wire Kyoto Late" } })
          const lateSettle = window.__s.settleAction(kId, { status: "succeeded", message: "Settle Kyoto Late" })
          const lateRetry = window.__s.retryAction(kId)
          const root = document.querySelector("#root")
          const v = window.__s.surface("itinerary")
          return {
            aborted, scope: v.info().scope, at: window.__at(),
            badRestoreCode: badRestore.code,
            lateWireCode: lateWire.code, lateSettle, lateRetryCode: lateRetry.code,
            vals: ["dest", "notes", "pin", "extra"].map((id) => [window.__inp(id).value, v.getNode(id).input.value]),
            conflicts: [...root.querySelectorAll('[data-part="conflict"]')].length,
            errors: [...root.querySelectorAll('[data-part="error"]')].length,
            last: v.getNode("confirm").action.last ?? null,
            domDump: [root.textContent, ...[...root.querySelectorAll("input,textarea")].map((e) => e.value), JSON.stringify(v.snapshot()), JSON.stringify(window.__s.checkpoint())].join("\n"),
          }
        })
        assert.equal(duringOsaka.aborted, true)
        assert.equal(duringOsaka.scope, "trip-osaka")
        assert.equal(duringOsaka.at, "body")
        assert.equal(duringOsaka.badRestoreCode, "scope_mismatch")
        assert.equal(duringOsaka.lateWireCode, "unknown_action")
        assert.equal(duringOsaka.lateSettle, false)
        assert.equal(duringOsaka.lateRetryCode, "no_action")
        assert.deepEqual(duringOsaka.vals, [["", null], ["", null], ["", null], ["", null]])
        assert.equal(duringOsaka.conflicts, 0)
        assert.equal(duringOsaka.errors, 0)
        assert.equal(duringOsaka.last, null)
        assert.doesNotMatch(duringOsaka.domDump, /京都|岚山红叶|KyotoSecret88|KyotoHidden99|ServerKyotoNote|yuliu|残留|Booked Kyoto Late|Wire Kyoto Late/)

        // Fill Osaka itinerary with Chinese IME and click Confirm
        await run(() => window.__inp("dest").focus())
        await compose("daban"); await commit("大阪")
        await run(() => window.__inp("notes").focus())
        await compose("meishi"); await commit("心斋桥美食")
        await run(() => window.__inp("pin").focus())
        await page.keyboard.type("OsakaSecret77")
        await run(() => window.__inp("extra").focus())
        await page.keyboard.type("OsakaExtra66")
        await page.getByRole("button", { name: "Confirm" }).click()
        await run(() => window.__frame())

        // (g) Verify DOM, snapshot/checkpoint, onAction args, and onTrace/inspector/recorder diagnostics
        const osakaDone = await run(() => {
          const callK = window.__calls[0].request, callO = window.__calls[1].request
          const diagBlob = JSON.stringify({
            traces: window.__traces,
            entries: window.__inspector.entries(),
            counts: window.__inspector.counts(),
            recording: window.__recorder.recording(),
          })
          return {
            distinctId: callO.id !== callK.id,
            scope: callO.scope,
            args: callO.args,
            statusText: window.__el("confirm").querySelector('[role="status"]')?.textContent ?? "",
            snapAndCp: JSON.stringify([window.__s.surface("itinerary").snapshot(), window.__s.checkpoint()]),
            diagBlob,
          }
        })
        assert.equal(osakaDone.distinctId, true)
        assert.equal(osakaDone.scope, "trip-osaka")
        assert.deepEqual(osakaDone.args, { dest: "大阪", notes: "心斋桥美食", pin: "OsakaSecret77", extra: "OsakaExtra66" })
        assert.equal(osakaDone.statusText, "Booked Osaka")
        assert.doesNotMatch(osakaDone.snapAndCp, /京都|岚山红叶|KyotoSecret88|KyotoHidden99|OsakaSecret77|Booked Kyoto Late/)
        assert.doesNotMatch(osakaDone.diagBlob, /京都|岚山红叶|KyotoSecret88|KyotoHidden99|大阪|心斋桥美食|OsakaSecret77|OsakaExtra66|trip-kyoto|trip-osaka|wire-spoof|Booked Kyoto Late/)

        // (e part 2) Switch back to trip-kyoto & restore cpKyoto -> ok: true, late osaka-1 rejected as retired_epoch
        const backToKyoto = await run(() => {
          const switched = window.__s.setScope("itinerary", "trip-kyoto")
          const restored = window.__s.restore(window.__cpKyoto)
          const lateOsaka = window.__recv({
            v: 2, type: "surface.started",
            data: { surfaceId: "itinerary", epoch: "osaka-1", revision: 0, root: { children: window.__nodes(false) } },
          })
          const root = document.querySelector("#root")
          return {
            switched, restored, lateOsakaCode: lateOsaka.code,
            dest: window.__inp("dest").value,
            notes: window.__inp("notes").value,
            pin: window.__inp("pin").value,
            domDump: [root.textContent, ...[...root.querySelectorAll("input,textarea")].map((e) => e.value)].join("\n"),
          }
        })
        assert.equal(backToKyoto.switched, true)
        assert.deepEqual(backToKyoto.restored, { ok: true, surfaceIds: ["itinerary"] })
        assert.equal(backToKyoto.lateOsakaCode, "retired_epoch")
        assert.equal(backToKyoto.dest, "京都府")
        assert.equal(backToKyoto.notes, "岚山红叶")
        assert.equal(backToKyoto.pin, "")
        assert.doesNotMatch(backToKyoto.domDump, /大阪|心斋桥美食|OsakaSecret77|OsakaExtra66|KyotoSecret88|Booked Osaka/)
      })
    }

    await check("dom: Stage 3 inputRetention 'visible', password-to-text downgrade, degraded/fallback controls, and rapid double-click across scopes", async () => {
      await page.goto(`${baseUrl}/__test__`)
      await page.evaluate(async ({ sessionModUrl }) => {
        const { createSurfaceSession } = await import(sessionModUrl)
        const { mountSurface } = await import("/dist/dom.js")
        const root = document.querySelector("#root")
        root.replaceChildren()
        window.__calls = []
        window.__traces = []
        window.__resolvers = []
        window.__s = createSurfaceSession({
          scope: "vis-a",
          inputRetention: "visible",
          onTrace: (e) => window.__traces.push(e),
          onAction(req) {
            window.__calls.push(req)
            return new Promise((r) => window.__resolvers.push(r))
          },
        })
        window.__mounted = mountSurface(root, window.__s, "itinerary")
        window.__s.receive({
          v: 2, type: "surface.started",
          data: {
            surfaceId: "itinerary", epoch: "v1", revision: 0,
            root: {
              children: [
                { id: "pin", type: "field", label: "PIN", kind: "password" },
                { id: "extra", type: "field", label: "Extra" },
                { id: "unk", type: "future_widget", label: "Future", fallback: "Not supported" },
                { id: "confirm", type: "button", text: "Confirm", liveAction: true, action: { name: "confirm", key: "k", args: { pin: { $input: "pin" }, extra: { $input: "extra" } } } },
                { id: "rep", type: "button", text: "Repeat", liveAction: true, action: { name: "rep", repeat: true } },
              ],
            },
          },
        })
      }, { sessionModUrl })

      // Type secret in password field and plain text in extra
      await page.locator('[data-node-id="pin"] input').click()
      await page.keyboard.type("BrowserSecret123")
      await page.locator('[data-node-id="extra"] input').click()
      await page.keyboard.type("VisibleExtra456")

      // Change password field to kind: "text" with conflict AND hide `extra` AND degrade `unk` check
      const afterPatch = await run(() => {
        const s = window.__s
        s.receive({
          v: 2, type: "surface.updated",
          data: {
            surfaceId: "itinerary", epoch: "v1", baseRevision: 0, nextRevision: 1,
            patch: [
              { op: "set", nodeId: "pin", props: { kind: "text", value: "ServerLeak456" } },
              { op: "set", nodeId: "extra", props: { hidden: true } },
            ],
          },
        })
        const pinEl = document.querySelector('[data-node-id="pin"]')
        const pinInp = pinEl.querySelector("input")
        const actHidden = s.surface("itinerary").act("confirm")
        return {
          pinType: pinInp.type,
          pinSecret: s.surface("itinerary").getNode("pin").input.secret,
          conflictText: pinEl.querySelector('[data-part="conflict"]')?.innerText.replace(/\s+/g, " ") ?? "",
          actHiddenCode: actHidden.code,
          cp: JSON.stringify(s.checkpoint()),
          snap: JSON.stringify(s.surface("itinerary").snapshot()),
          traces: JSON.stringify(window.__traces),
          unkDegraded: document.querySelector('[data-node-id="unk"]').getAttribute("data-degraded") !== null,
        }
      })
      assert.equal(afterPatch.pinType, "password")
      assert.equal(afterPatch.pinSecret, true)
      assert.equal(afterPatch.conflictText, "Updated. Keep mine Use updated")
      assert.equal(afterPatch.actHiddenCode, "invalid_input")
      assert.equal(afterPatch.unkDegraded, true)
      assert.doesNotMatch(afterPatch.cp, /BrowserSecret123|VisibleExtra456/)
      assert.doesNotMatch(afterPatch.traces, /BrowserSecret123|ServerLeak456|VisibleExtra456|vis-a/)
      assert.doesNotMatch(await page.content(), /BrowserSecret123|ServerLeak456/)
      const { nodes: axNodes } = await cdp.send("Accessibility.getFullAXTree")
      assert.doesNotMatch(JSON.stringify(axNodes), /BrowserSecret123|ServerLeak456/)

      // Verify restoring a checkpoint containing a hidden input into inputRetention: "visible" prunes it in browser
      const prunedInBrowser = await run(async ({ sessionModUrl }) => {
        const { createSurfaceSession } = await import(sessionModUrl)
        const src = createSurfaceSession({ scope: "vis-prune" })
        src.receive({ v: 2, type: "surface.started", data: { surfaceId: "p", epoch: "p1", revision: 0, root: { children: [{ id: "h", type: "field", label: "H" }] } } })
        src.surface("p").setInput("h", "HiddenCpVal")
        src.receive({ v: 2, type: "surface.updated", data: { surfaceId: "p", epoch: "p1", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "h", props: { hidden: true } }] } })
        const saved = src.checkpoint()
        const dst = createSurfaceSession({ scope: "vis-prune", inputRetention: "visible" })
        const res = dst.restore(saved)
        return { savedInputs: saved.surfaces[0].inputs.length, restoredOk: res.ok, prunedInputs: dst.checkpoint().surfaces[0].inputs.length }
      }, { sessionModUrl })
      assert.deepEqual(prunedInBrowser, { savedInputs: 1, restoredOk: true, prunedInputs: 0 })

      // Degrade `pin` via requires -> disabled control, no leaked user secret
      assert.equal(await run(() => window.__s.receive({
        v: 2, type: "surface.updated",
        data: { surfaceId: "itinerary", epoch: "v1", baseRevision: 1, nextRevision: 2, patch: [{ op: "set", nodeId: "pin", props: { requires: ["field@9"], fallback: "Upgrade app" } }] },
      }).outcome), "applied")
      assert.deepEqual(
        await run(() => [
          document.querySelector('[data-node-id="pin"]').getAttribute("data-degraded") !== null,
          [...document.querySelector('[data-node-id="pin"]').querySelectorAll("input,button,select,textarea")].every((e) => e.disabled),
          document.querySelector('[data-node-id="pin"]').textContent.includes("BrowserSecret123"),
        ]),
        [true, true, false],
      )

      // Rapid double-click: non-repeat sends 1, repeat sends 2 distinct IDs, zero cross-scope click bleed
      await run(() => {
        window.__s.receive({
          v: 2, type: "surface.started",
          data: {
            surfaceId: "itinerary", epoch: "v2", revision: 0,
            root: {
              children: [
                { id: "once", type: "button", text: "Once", liveAction: true, action: { name: "once", key: "once-k" } },
                { id: "rep", type: "button", text: "Repeat", liveAction: true, action: { name: "rep", repeat: true } },
              ],
            },
          },
        })
      })
      await page.getByRole("button", { name: "Once" }).dblclick()
      await page.getByRole("button", { name: "Repeat" }).dblclick()
      const clickStatsA = await run(() => ({
        onceCount: window.__calls.filter((c) => c.name === "once").length,
        repCount: window.__calls.filter((c) => c.name === "rep").length,
        uniqueIds: new Set(window.__calls.map((c) => c.id)).size,
        total: window.__calls.length,
      }))
      assert.deepEqual(clickStatsA, { onceCount: 1, repCount: 2, uniqueIds: 3, total: 3 })

      // Switch scope mid-flight, settle old pending calls, click in new scope -> zero cross-scope bleed!
      await run(async () => {
        window.__s.setScope("itinerary", "vis-b")
        window.__s.receive({
          v: 2, type: "surface.started",
          data: {
            surfaceId: "itinerary", epoch: "v3", revision: 0,
            root: { children: [{ id: "once", type: "button", text: "Once", liveAction: true, action: { name: "once", key: "once-k" } }] },
          },
        })
        for (const r of window.__resolvers) r({ status: "succeeded", message: "OldScopeDone" })
        await new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)))
      })
      assert.doesNotMatch(await page.textContent("#root"), /OldScopeDone/)
      await page.getByRole("button", { name: "Once" }).click()
      const clickStatsB = await run(() => ({
        total: window.__calls.length,
        lastScope: window.__calls.at(-1).scope,
        uniqueIds: new Set(window.__calls.map((c) => c.id)).size,
      }))
      assert.deepEqual(clickStatsB, { total: 4, lastScope: "vis-b", uniqueIds: 4 })
    })

    await check("react: Stage 3 setScope dual-itinerary Chinese IME isolation (trip-kyoto -> trip-osaka -> trip-kyoto restore)", async () => {
      await page.goto(`${baseUrl}/__test__`)
      await page.evaluate(async ({ sessionModUrl }) => {
        const { createElement: h, useState, useEffect } = await import("react")
        const { createRoot } = await import("react-dom/client")
        const { Surface } = await import("/dist/react.js")
        const { createSurfaceSession } = await import(sessionModUrl)
        const root = document.querySelector("#root")
        root.replaceChildren()
        window.__calls = []
        window.__traces = []
        window.__mounts = 0
        window.__resolveKyoto = null
        const session = window.__s = createSurfaceSession({
          scope: "trip-kyoto",
          onTrace: (e) => window.__traces.push(e),
          onAction(req) {
            window.__calls.push(req)
            if (req.scope === "trip-kyoto") return new Promise((r) => { window.__resolveKyoto = r })
            return { status: "succeeded", message: "React Osaka OK" }
          },
        })
        window.__nodes = () => [
          { id: "dest", type: "field", label: "Destination" },
          { id: "pin", type: "field", label: "PIN", kind: "password" },
          { id: "confirm", type: "button", text: "Confirm", liveAction: true, action: { name: "confirm", key: "rk", args: { dest: { $input: "dest" }, pin: { $input: "pin" } } } },
        ]
        session.receive({ v: 2, type: "surface.started", data: { surfaceId: "itinerary", epoch: "rk1", revision: 0, root: { children: window.__nodes() } } })
        const components = {
          field: ({ node, view }) => {
            const [localErr, setLocalErr] = useState("")
            useEffect(() => { window.__mounts += 1 }, [])
            return h("div", { "data-node-id": node.id },
              h("input", {
                type: node.input?.secret || node.props.kind === "password" ? "password" : "text",
                value: String(node.input?.value ?? ""),
                onChange: (e) => { view.setInput(node.id, e.target.value); setLocalErr(`err:${e.target.value}`) },
              }),
              h("em", null, node.input?.secret ? "" : localErr))
          },
          button: ({ node, view }) => h("div", { "data-node-id": node.id },
            h("button", { onClick: () => view.act(node.id) }, String(node.props.text)),
            h("span", { role: "status" }, String(node.action?.message ?? node.action?.last?.message ?? ""))),
        }
        createRoot(root).render(h(Surface, { session, surfaceId: "itinerary", components }))
        window.__frame = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)))
        window.__until = async (pred, ms = 2000) => { const end = Date.now() + ms; while (!pred()) { if (Date.now() > end) return false; await window.__frame() } return true }
        await window.__until(() => window.__mounts >= 2 && document.querySelector('[data-node-id="dest"] input'))
      }, { sessionModUrl })

      await run(() => document.querySelector('[data-node-id="dest"] input').focus())
      await compose("jingdu"); await commit("京都")
      await run(() => window.__until(() => document.querySelector('[data-node-id="dest"] input').value === "京都"))
      await page.locator('[data-node-id="pin"] input').click()
      await page.keyboard.type("ReactKyotoPin1")
      await page.getByRole("button", { name: "Confirm" }).click()
      await run(() => {
        window.__cpKyoto = window.__s.checkpoint()
        window.__firstInput = document.querySelector('[data-node-id="dest"] input')
        window.__mountsBefore = window.__mounts
        document.querySelector('[data-node-id="dest"] input').focus()
      })
      await compose("yuliu")
      await run(() => {
        window.__s.setScope("itinerary", "trip-osaka")
        window.__s.receive({ v: 2, type: "surface.started", data: { surfaceId: "itinerary", epoch: "ro1", revision: 0, root: { children: window.__nodes() } } })
      })
      await commit("残留")
      const osakaReact = await run(async () => {
        await window.__until(() => document.querySelector('[data-node-id="dest"] input') !== window.__firstInput && window.__mounts > window.__mountsBefore)
        const badRestore = window.__s.restore(window.__cpKyoto)
        window.__resolveKyoto({ status: "succeeded", message: "Late Kyoto React" })
        await window.__frame()
        const destInp = document.querySelector('[data-node-id="dest"] input')
        return {
          remounted: destInp !== window.__firstInput,
          destVal: destInp.value,
          localErr: document.querySelector('[data-node-id="dest"] em').textContent,
          badRestoreCode: badRestore.code,
          status: document.querySelector('[data-node-id="confirm"] [role="status"]').textContent,
        }
      })
      assert.deepEqual(osakaReact, { remounted: true, destVal: "", localErr: "", badRestoreCode: "scope_mismatch", status: "" })

      await run(() => document.querySelector('[data-node-id="dest"] input').focus())
      await compose("daban"); await commit("大阪")
      await run(() => window.__until(() => document.querySelector('[data-node-id="dest"] input').value === "大阪"))
      await page.locator('[data-node-id="pin"] input').click()
      await page.keyboard.type("ReactOsakaPin2")
      await page.getByRole("button", { name: "Confirm" }).click()
      const osakaSubmitted = await run(async () => {
        await window.__until(() => document.querySelector('[data-node-id="confirm"] [role="status"]').textContent === "React Osaka OK")
        return {
          distinctIds: window.__calls[0].id !== window.__calls[1].id,
          scope: window.__calls[1].scope,
          args: window.__calls[1].args,
          traces: JSON.stringify(window.__traces),
        }
      })
      assert.equal(osakaSubmitted.distinctIds, true)
      assert.equal(osakaSubmitted.scope, "trip-osaka")
      assert.deepEqual(osakaSubmitted.args, { dest: "大阪", pin: "ReactOsakaPin2" })
      assert.doesNotMatch(osakaSubmitted.traces, /京都|大阪|ReactKyotoPin1|ReactOsakaPin2|trip-kyoto|trip-osaka/)

      // Switch back to trip-kyoto and restore cpKyoto in React
      const restoredReact = await run(async () => {
        window.__s.setScope("itinerary", "trip-kyoto")
        const res = window.__s.restore(window.__cpKyoto)
        await window.__until(() => document.querySelector('[data-node-id="dest"] input')?.value === "京都")
        return {
          res,
          dest: document.querySelector('[data-node-id="dest"] input').value,
          pin: document.querySelector('[data-node-id="pin"] input').value,
        }
      })
      assert.deepEqual(restoredReact, { res: { ok: true, surfaceIds: ["itinerary"] }, dest: "京都", pin: "" })
    })

    assert.deepEqual(failures, [], `${failures.length} of ${failures.length + done.length} isolation checks failed`)
    console.log(`Isolation passed: ${done.length} checks of ./dom and ./react with a Chinese composition (through the debugging protocol, no system input method), reopened surfaces, hidden groups, passwords and double clicks`)
  }

  // ------------------------------------------------------------------ 6. inspector.html: every interface at every step, no other host
  if (sessionMode === "real") {
    const { interfaces } = await import("../fixtures/interfaces.mjs")
    const outside = []
    page.on("request", (request) => { if (!request.url().startsWith(baseUrl)) outside.push(request.url()) })
    await page.goto(`${baseUrl}/inspector.html`)
    await page.waitForFunction(() => document.querySelector("#outline-output").textContent.length > 0)
    for (const item of interfaces) {
      await page.selectOption("#interface-select", item.id)
      await page.waitForFunction((want) => document.querySelector("#outline-output").textContent === want, item.outline, { timeout: 5_000 })
        .catch(async () => assert.equal(await page.textContent("#outline-output"), item.outline, `${item.id}: outline in the inspector`))
      for (let k = 0; k <= item.events.length; k++) await page.evaluate((v) => { const s = document.querySelector("#slider"); s.value = v; s.dispatchEvent(new Event("input")) }, k)
      assert.ok(await page.evaluate(() => document.querySelector("#surface").querySelectorAll("[data-node-id]").length > 0), `${item.id}: nothing is drawn`)
    }
    assert.deepEqual(outside, [], "The inspector asked another host")
    console.log(`inspector.html passed: ${interfaces.length} interfaces at every step, no request to another host`)
  }

  // ------------------------------------------------------------------ 7. The quick start of the README, as printed
  await page.clock.install()
  await page.goto(`${baseUrl}/quickstart/`)
  await page.getByLabel("Name").click()
  await page.keyboard.type("Ada")
  await page.evaluate(() => document.activeElement.setSelectionRange(1, 2))
  const total = page.locator('[data-node-id="sum"]'), book = page.getByRole("button", { name: "Book" })
  assert.equal(await total.textContent(), "$120")
  assert.equal(await book.isDisabled(), true)
  await page.clock.runFor(4_000)
  assert.equal(await total.textContent(), "$118")
  assert.deepEqual(await page.evaluate(() => { const { value, selectionStart, selectionEnd } = document.activeElement; return [value, selectionStart, selectionEnd] }), ["Ada", 1, 2])
  await page.clock.runFor(4_000)
  await book.click()
  await page.getByText("Booked for Ada at $118").waitFor()
  console.log("Quick start of the README passed: text and selection stay, the button works after the end")

  // ------------------------------------------------------------------ 8. v0.4 primitives, theme, RT-16, RT-20 in real Chrome
  if (sessionMode === "real") {
    await page.goto(`${baseUrl}/__test__`)
    const outsideV04 = []
    const onReq = (request) => { if (!request.url().startsWith(baseUrl) && !request.url().startsWith("about:") && !request.url().startsWith("data:")) outsideV04.push(request.url()) }
    page.on("request", onReq)
    allowSandboxBlocks = true
    let v04Res
    try {
      v04Res = await page.evaluate(async () => {
      const { createSurfaceSession } = await import("/dist/surface.js")
      const { createStreamCompiler } = await import("/dist/compile.js")
      const { mountSurface } = await import("/dist/dom.js")
      const { installGenUITheme } = await import("/dist/theme.js")

      const uninstallTheme = installGenUITheme(document)
      const root = document.querySelector("#root")
      root.innerHTML = ""
      const session = createSurfaceSession({ onAction() {} })
      const compiler = createStreamCompiler({ surfaceId: "v04-chrome" })
      compiler.pipe(session)
      const mounted = mountSurface(root, session, "v04-chrome", { allowSandbox: true })

      window.__sandboxPwned = false
      const hostileHtml = [
        "<script>window.__sandboxPwned=true;parent.__sandboxPwned=true;top.location='https://example.invalid/';window.open('https://example.invalid/');</script>",
        '<meta http-equiv="refresh" content="0;url=https://example.invalid/">',
        '<img src="https://example.invalid/leak.png" onerror="parent.__sandboxPwned=true">',
        '<form action="https://example.invalid/exfil"><button type="submit">Send</button></form>',
        "<p id=\"safe-p\">Sandboxed body</p>",
      ].join("")

      compiler.write(`<state servings={4} tab="a" />
<card id="card1" title="Recipe">
  <row>
    <metric id="met1" label="Flour" value={servings * 125} unit="g" delta="+125g" tone="positive" />
    <badge id="bdg1" text="Ready" tone="info" />
  </row>
  <slider id="sld1" label="Servings" bind="servings" min={1} max={12} step={1} />
  <stepper id="stp1" label="Step servings" bind="servings" min={1} max={12} step={1} />
  <tabs id="tabs1" label="Sections" bind="tab">
    <tab id="tabA" label="Ingredients" value="a"><text id="txtA">Flour and water</text></tab>
    <tab id="tabB" label="Steps" value="b"><text id="txtB">Mix and bake</text></tab>
  </tabs>
  <diff id="dif1" label="Change" before="bake 15 min" after="bake 20 min" kind="words" />
  <timeline id="tml1" label="Schedule" items={[{ label: "Mix", status: "done" }, { label: "Bake", status: "running" }]} />
  <markdown id="md1">Use **warm** water. [Click](javascript:window.__sandboxPwned=true)</markdown>
  <diagram id="dgm1" label="Ratios" kind="bar" values={{ flour: servings * 125, water: servings * 80 }} width={320} height={160} />
  <sandbox id="sbx1" label="Isolated Preview" height={140}>${hostileHtml}</sandbox>
</card>`)

      // Focus and move slider while stream is still open (RT-16)
      const range = root.querySelector('[data-node-id="sld1"] input[type="range"]')
      range.focus()
      range.value = "8"
      range.dispatchEvent(new Event("input", { bubbles: true }))
      const metricAfterDrag = root.querySelector('[data-node-id="met1"]').textContent

      // Late chunk tries to reset default; user value, element identity, and focus must hold
      compiler.write("\n<state servings={2} />\n<text id=\"after\">Stream finished.</text>")
      compiler.end()
      await new Promise((r) => setTimeout(r, 150))

      const sameSliderEl = root.querySelector('[data-node-id="sld1"] input[type="range"]') === range
      const keptFocus = document.activeElement === range
      const keptValue = range.value === "8" && session.getState("v04-chrome").servings === 8

      // Check tabs keyboard navigation (ArrowRight moves to second tab)
      const firstTab = root.querySelector('[data-node-id="tabs1"] [role="tab"]')
      firstTab.focus()
      firstTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
      const tabAfterKey = session.getState("v04-chrome").tab

      // Check sandbox iframe attributes (RT-20)
      const iframe = root.querySelector('[data-node-id="sbx1"] iframe')
      const sandboxAttr = iframe?.getAttribute("sandbox")
      const isInert = iframe?.hasAttribute("inert") === true
      const hasCsp = (iframe?.getAttribute("srcdoc") ?? "").includes("default-src 'none'")
      const stillHere = location.pathname === "/__test__"

      // Check all 12 primitive types rendered without fallback
      const ids = ["card1", "met1", "bdg1", "sld1", "stp1", "tabs1", "tabA", "tabB", "dif1", "tml1", "md1", "dgm1", "sbx1"]
      const fallbacks = ids.filter((id) => !root.querySelector(`[data-node-id="${id}"]`) || root.querySelector(`[data-node-id="${id}"]`).hasAttribute("data-fallback"))

      // Check theme stylesheet installed and clean removal
      const themeInstalled = Boolean(document.querySelector('style[data-genui-theme="true"]'))
      mounted.dispose()
      compiler.dispose()
      uninstallTheme()
      const themeRemoved = !document.querySelector('style[data-genui-theme="true"]')

      return {
        fallbacks,
        metricAfterDrag: metricAfterDrag.includes("1000"),
        sameSliderEl,
        keptFocus,
        keptValue,
        tabAfterKey,
        sandboxAttr,
        isInert,
        hasCsp,
        stillHere,
        pwned: window.__sandboxPwned,
        themeInstalled,
        themeRemoved,
      }
      })
    } finally {
      allowSandboxBlocks = false
      page.off("request", onReq)
    }
    assert.deepEqual(outsideV04, [], `Sandbox or markup made external request: ${outsideV04.join(", ")}`)
    assert.ok(sandboxBlocks.length >= 3, `Expected Chrome to actively block script, meta refresh, and CSP image; saw ${sandboxBlocks.length}`)
    assert.deepEqual(v04Res, {
      fallbacks: [],
      metricAfterDrag: true,
      sameSliderEl: true,
      keptFocus: true,
      keptValue: true,
      tabAfterKey: "b",
      sandboxAttr: "",
      isInert: true,
      hasCsp: true,
      stillHere: true,
      pwned: false,
      themeInstalled: true,
      themeRemoved: true,
    })
    console.log("v0.4 Chrome checks passed: all 12 primitives, ./theme, RT-16 late-chunk focus/value preservation, RT-20 sandbox isolation")

    // ---------------------------------------------------------------- 9. How it looks: the theme reaches a frame and an SVG, and new text moves nothing
    await page.goto(`${baseUrl}/__test__`)
    await page.emulateMedia({ colorScheme: "dark" })
    await page.setViewportSize({ width: 320, height: 800 })
    allowSandboxBlocks = true // the test tool tries its own script in each frame, and the frame refuses it
    const look = await page.evaluate(async () => {
      const [{ createSurfaceSession }, { createStreamCompiler }, { mountSurface }, { installGenUITheme, themeTokens }] = await Promise.all(["surface", "compile", "dom", "theme"].map((name) => import(`/dist/${name}.js`)))
      const uninstall = installGenUITheme(document), root = document.querySelector("#root"), wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), out = {}
      document.body.style.padding = "0"
      const show = (id, source, target = root) => {
        const session = createSurfaceSession(), compiler = createStreamCompiler({ surfaceId: id }), mount = mountSurface(target, session, id, { allowSandbox: true })
        compiler.pipe(session)
        compiler.write(source)
        return { compiler, mount, at: (node) => mount.element(node), end() { compiler.dispose(); mount.dispose(); target.replaceChildren() } }
      }
      const TOKENS = ["--genui-surface", "--genui-ink", "--genui-accent"], frameOf = (element) => element.querySelector("iframe")
      const inside = (element) => TOKENS.map((name) => new RegExp(`${name}:([^;]+);`).exec(frameOf(element).srcdoc)?.[1]), tokens = (mode) => TOKENS.map((name) => themeTokens[mode][name])
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

      // One write draws the whole frame. It has the colors of its page, and follows them.
      const box = `<sandbox id="s" label="Box" height={100}><p>Inside</p></sandbox>`
      let run = show("frame", box)
      await wait(0)
      out.dark = same(inside(run.at("s")), tokens("dark"))
      root.setAttribute("data-theme", "light")
      await wait(0)
      out.light = same(inside(run.at("s")), tokens("light"))
      root.removeAttribute("data-theme")
      const brand = document.head.appendChild(document.createElement("style"))
      brand.textContent = "[data-brand] [data-surface-id] { --genui-accent: #123456 }"
      document.documentElement.setAttribute("data-brand", "")
      await wait(0)
      out.accent = inside(run.at("s"))[2]
      document.documentElement.removeAttribute("data-brand")
      brand.remove()
      out.padding = frameOf(run.at("s")).srcdoc.match(/padding/g).length
      run.end()

      // A host can draw first and put the root into the page later.
      const later = document.createElement("div")
      run = show("later", box, later)
      await wait(0)
      document.body.append(later)
      await wait(100)
      out.later = same(inside(run.at("s")), tokens("dark"))
      run.end()
      later.remove()

      // 200 chunks do not load the frame 200 times, and the last one is there.
      run = show("many", `<sandbox id="s" label="Box">`)
      await wait(0)
      let writes = 0
      const watch = new MutationObserver((records) => { writes += records.length })
      watch.observe(frameOf(run.at("s")), { attributeFilter: ["srcdoc"] })
      for (let i = 0; i < 200; i++) { run.compiler.write(`<i>${i}</i>`); if (i % 20 === 0) await wait(5) }
      run.compiler.write("</sandbox>")
      await wait(250)
      watch.disconnect()
      out.writes = writes <= 4
      out.last = frameOf(run.at("s")).srcdoc.includes("<i>199</i>")
      run.end()

      // Every text of a drawing, in both themes.
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })
      const color = (css) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = css; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data] }
      const light = (rgb) => { const [r, g, b] = rgb.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
      const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05) }
      const ground = (element) => { for (let up = element; up; up = up.parentElement) { const [r, g, b, a] = color(getComputedStyle(up).backgroundColor); if (a === 255) return [r, g, b] } return [255, 255, 255] }
      run = show("drawings", `<diagram label="Shapes" kind="shapes" width={300} height={120}><label x={4} y={12} text="No tone" />${["neutral", "accent", "positive", "negative", "warning", "info"].map((tone, i) => `<label x={4} y={${26 + i * 14}} text="${tone}" tone="${tone}" />`).join("")}</diagram>
<diagram label="Bars" kind="bar" values={{ a: 1, b: 2 }} /><diagram label="Rhythm" kind="rhythm" values={{ a: 3, b: 2 }} /><diagram label="Horizon" kind="horizon" values={{ azimuth: 200, altitude: 20 }} /><diagram label="Arcs" kind="arc" values={{ sweep: 20, count: 4 }} unit="°" />
<chart label="Chart" series={[{ name: "a", values: [1, 2] }]} />
<progress id="p" label="Half" value={0.5} />`)
      out.faint = []
      for (const theme of ["dark", "light"]) {
        root.setAttribute("data-theme", theme)
        const texts = [...root.querySelectorAll("svg text")]
        out.texts = texts.length
        for (const text of texts) { const ratio = contrast(color(getComputedStyle(text).fill).slice(0, 3), ground(text.closest("svg"))); if (ratio < 4.5) out.faint.push(`${theme} ${text.textContent} ${ratio.toFixed(2)}`) }
      }
      out.bar = getComputedStyle(run.at("p").querySelector("progress")).appearance
      root.removeAttribute("data-theme")
      run.end()

      // A link that has the focus stays while the text around it grows, and so does a selection.
      run = show("words", `<markdown id="m">See [the guide](https://example.com/a) for more`)
      const link = run.at("m").querySelector("a"), words = run.at("m").querySelector("p").firstChild
      link.focus()
      getSelection().setBaseAndExtent(words, 0, words, 3)
      for (const chunk of [" about", " this.\n\n- one", "\n- **two**\n\n", "Then [", "more](https://example.com/b).", "\n\n#tag **[x _y_](https://exa", "mple.com/c)** AT&am", "p;T", "</markdown>"]) run.compiler.write(chunk)
      out.link = [document.activeElement === link, link.isConnected, String(getSelection()), run.at("m").textContent.replace(/\s+/g, " "), [...run.at("m").querySelectorAll("a")].map((a) => a.getAttribute("href")), run.at("m").querySelectorAll("li").length]
      run.end()

      // At 320 px a wide table scrolls in its own place. A stepper stands on the line of the buttons beside it.
      run = show("narrow", `| A long heading | Another heading | One more heading | Unbreakable |\n| --- | --- | --- | --- |\n| Somethinglong | Somethinglonger | Somethingevenlonger | Averyveryverylongword |\n\n<card title="Card"><table label="In a card" rows={[{ first: "Somethinglong", second: "Somethinglonger", third: "Somethingevenlonger", fourth: "Averyverylongword" }]} /></card>\n<row><stepper id="n" label="Count" value={1} /><button id="b">Go</button></row>`)
      out.page = document.documentElement.scrollWidth <= document.documentElement.clientWidth
      root.style.width = "600px"
      const controls = run.at("n").querySelector('[data-part="controls"]').getBoundingClientRect(), button = run.at("b").querySelector("button").getBoundingClientRect()
      out.level = Math.abs(controls.bottom - button.bottom) <= 1
      root.removeAttribute("style")
      run.end()
      run = show("system", box)
      await wait(0)
      window.__frame = () => inside(run.at("s"))
      window.__done = () => { run.end(); uninstall() }
      return out
    })
    // The system changes its mode while the page is open.
    const ink = async () => (await page.evaluate(() => window.__frame()))[1]
    const inks = [await ink()]
    await page.emulateMedia({ colorScheme: "light" })
    await page.waitForTimeout(100) // the browser tells a listener of a media query with the next frame
    inks.push(await ink())
    await page.evaluate(() => window.__done())
    allowSandboxBlocks = false
    assert.deepEqual(inks, ["#f2f3f7", "#111318"])
    await page.emulateMedia({ colorScheme: null })
    await page.setViewportSize({ width: 1440, height: 900 })
    assert.deepEqual(look, {
      dark: true, light: true, accent: "#123456", padding: 1, later: true, writes: true, last: true, faint: [], texts: 13, bar: "none",
      link: [true, true, "See", "See the guide for more about this.onetwoThen more.#tag x y AT&T", ["https://example.com/a", "https://example.com/b", "https://example.com/c"], 2], page: true, level: true,
    })
    console.log("v0.4 look passed: a sandbox has the tokens of its page in both modes, SVG text has 4.5:1, a focused link stays in growing Markdown, no sideways scroll at 320 px")
  }

  assert.deepEqual(errors, [], `Browser errors: ${errors.join("\n")}`)
  console.log(`surface-browser (${sessionMode}) passed cleanly.`)
} finally {
  await browser.close()
  await new Promise((ok) => server.close(ok))
}
