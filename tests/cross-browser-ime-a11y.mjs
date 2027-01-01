#!/usr/bin/env node
/**
 * Cross-browser verification across Chrome, Firefox, and WebKit for:
 *  - replay.html (all 4 scenarios, live price update with Chinese & Japanese input,
 *    invalid batch rollback, reconnect verification, landmarks/ARIA/live regions)
 *  - inspector.html (built-in interfaces, valid & invalid pasted JSON, redacted export,
 *    landmarks/labels/ARIA/live regions)
 *  - ./dom Chinese & Japanese IME composition during streaming updates, sibling inserts,
 *    moves (with and without Element.prototype.moveBefore), kind swaps, and mid-composition
 *    action attempts; plus ./dom ARIA/focus/stepper/slider checks
 *  - . (renderKeyed) Chinese & Japanese IME composition during revision updates
 *
 * Usage:
 *   node tests/cross-browser-ime-a11y.mjs [--root <dir>] [--dist <dir>] [--screenshots <dir>] [--browsers chrome,firefox,webkit]
 *
 * Browser executables can be overridden via CHROME_BIN, FIREFOX_BIN, and WEBKIT_BIN.
 * WebKit tries Playwright webkit first and falls back to native WebKitGTK 4.1 via
 * tests/webkit-gtk-runner.py when Playwright WebKit cannot launch on the host.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { homedir } from "node:os"
import { delimiter, extname, join, relative, resolve } from "node:path"
import { parseArgs } from "node:util"

const { values: cli } = parseArgs({
  options: {
    root: { type: "string", default: resolve(new URL("..", import.meta.url).pathname.replaceAll("%20", " ")) },
    dist: { type: "string" },
    screenshots: { type: "string" },
    browsers: { type: "string", default: "chrome,firefox,webkit" },
    json: { type: "string" },
    "strict-dom": { type: "boolean", default: false },
  },
})

const rootDir = resolve(cli.root)
const distDir = cli.dist ? resolve(cli.dist) : join(rootDir, "dist")
const screenshotDir = cli.screenshots ? resolve(cli.screenshots) : null
const requestedBrowsers = new Set(cli.browsers.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))

assert.ok(existsSync(join(distDir, "index.js")), `Missing ${join(distDir, "index.js")}`)
assert.ok(existsSync(join(distDir, "surface.js")), `Missing ${join(distDir, "surface.js")}`)
assert.ok(existsSync(join(distDir, "dom.js")), `Missing ${join(distDir, "dom.js")}`)
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true })

function findOnPath(names) {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = join(dir, name)
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
    }
  }
  return undefined
}

function findCachedPlaywrightBinary(prefix, relParts) {
  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), ".cache", "ms-playwright"),
    join(homedir(), "Library", "Caches", "ms-playwright"),
  ].filter(Boolean)
  for (const base of cacheRoots) {
    if (!existsSync(base)) continue
    let entries = []
    try { entries = readdirSync(base).filter((d) => d.startsWith(prefix)).sort().reverse() } catch { continue }
    for (const entry of entries) {
      const candidate = join(base, entry, ...relParts)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
}

const IME_HARNESS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>GenUI Cross-Browser IME &amp; A11y Harness</title>
</head>
<body>
  <main id="mount"></main>
  <script type="module">
    import * as surface from "./dist/surface.js"
    import * as dom from "./dist/dom.js"
    import * as flat from "./dist/index.js"
    window.__genui = { surface, dom, flat }
    window.__genuiReady = true
  </script>
</body>
</html>
`

function startServer() {
  const server = createServer((req, res) => {
    const reqPath = decodeURIComponent((req.url ?? "/").split("?")[0])
    res.setHeader("Cache-Control", "no-store")
    if (reqPath === "/__ime_harness__.html") {
      res.writeHead(200, { "Content-Type": MIME[".html"] })
      res.end(IME_HARNESS_HTML)
      return
    }
    if (reqPath === "/favicon.ico" || reqPath === "/favicon.svg") {
      const siteIcon = join(rootDir, "site", reqPath.slice(1))
      if (existsSync(siteIcon)) {
        res.writeHead(200, { "Content-Type": MIME[extname(siteIcon)] })
        res.end(readFileSync(siteIcon))
        return
      }
      res.writeHead(204)
      res.end()
      return
    }
    if (reqPath.startsWith("/dist/")) {
      const rel = reqPath.slice("/dist/".length)
      const full = resolve(distDir, rel)
      const diff = relative(distDir, full)
      if (!diff.startsWith("..") && existsSync(full) && statSync(full).isFile()) {
        res.writeHead(200, { "Content-Type": MIME[extname(full)] ?? "application/octet-stream" })
        res.end(readFileSync(full))
        return
      }
    }
    const rel = reqPath.replace(/^\/+/, "") || "index.html"
    const full = resolve(rootDir, rel)
    const diff = relative(rootDir, full)
    if (diff.startsWith("..") || !existsSync(full) || !statSync(full).isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
      res.end("Not found")
      return
    }
    res.writeHead(200, { "Content-Type": MIME[extname(full)] ?? "application/octet-stream" })
    res.end(readFileSync(full))
  })
  return new Promise((ok) => {
    server.listen(0, "127.0.0.1", () => {
      ok({ server, baseUrl: `http://127.0.0.1:${server.address().port}` })
    })
  })
}

// ---------------------------------------------------------------------------
// Shared in-page test scripts (executed identically in Chrome, Firefox, WebKit)
// ---------------------------------------------------------------------------

const WAIT_CONTROLS_READY = `
const deadline = Date.now() + 10000
while (Date.now() < deadline) {
  const controls = document.querySelector(".controls")
  const surface = document.querySelector("#surface")
  if (controls && !controls.inert && surface && surface.children.length > 0) return true
  await new Promise((r) => setTimeout(r, 25))
}
throw new Error("Timed out waiting for page controls and surface to become ready")
`

const WAIT_HARNESS_READY = `
const deadline = Date.now() + 10000
while (Date.now() < deadline) {
  if (window.__genuiReady) return true
  await new Promise((r) => setTimeout(r, 25))
}
throw new Error("Timed out waiting for IME harness modules")
`

const REPLAY_SCRIPT = `
const assert = (cond, msg) => { if (!cond) throw new Error("Assertion failed: " + msg) }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const dispatchComp = (el, type, data) => {
  try { el.dispatchEvent(new CompositionEvent(type, { bubbles: true, cancelable: true, data })) }
  catch { el.dispatchEvent(new Event(type, { bubbles: true })) }
}
const dispatchInput = (el, init) => {
  try { el.dispatchEvent(new InputEvent("input", { bubbles: true, ...init })) }
  catch { el.dispatchEvent(new Event("input", { bubbles: true })) }
}

// 1. Landmarks & ARIA checks
const main = document.querySelector("main")
assert(main !== null, "replay.html must have a <main> landmark")
assert(main.contains(document.querySelector("#surface")), "<main> must wrap #surface")
assert(document.querySelectorAll("h1").length === 1, "replay.html must have exactly one <h1>")
const actionLog = document.querySelector("#action-log")
assert(actionLog.getAttribute("role") === "status", "#action-log must have role=status")
assert(actionLog.getAttribute("aria-live") === "polite", "#action-log must have aria-live=polite")

const slider = document.querySelector("#slider")
const sliderLabels = Array.from(slider.labels || []).map((l) => l.textContent.trim())
assert(sliderLabels.length === 1 && sliderLabels[0] === "Step", "slider label must be stable 'Step', got: " + JSON.stringify(sliderLabels))
const stepLabel = document.querySelector("#step-label")
assert(!slider.labels[0].contains(stepLabel), "#step-label must not be inside slider's <label>")
const initialValueText = slider.getAttribute("aria-valuetext")
assert(initialValueText && initialValueText.includes("0 /"), "slider must expose aria-valuetext, got: " + initialValueText)

// Step forward and confirm slider accessible name stays "Step" while aria-valuetext updates
document.querySelector("#next").click()
assert(Array.from(slider.labels || []).map((l) => l.textContent.trim())[0] === "Step", "slider label must not mutate after stepping")
const step1ValueText = slider.getAttribute("aria-valuetext")
assert(step1ValueText !== initialValueText && step1ValueText.includes("1 /"), "slider aria-valuetext must update on step 1, got: " + step1ValueText)
document.querySelector("#prev").click()

// 2. All 4 scenarios
const select = document.querySelector("#scenario-select")
const statusBadge = document.querySelector("#status-badge")
const scenariosChecked = []

// 2a. checkout
select.value = "checkout"
select.dispatchEvent(new Event("change", { bubbles: true }))
const maxCheckout = Number(slider.max)
assert(maxCheckout >= 3, "checkout should have >= 3 steps")
for (let s = 0; s <= maxCheckout; s++) {
  slider.value = String(s)
  slider.dispatchEvent(new Event("input", { bubbles: true }))
}
assert(statusBadge.textContent.trim() === "completed", "checkout final status must be completed")
const confirmBtn = document.querySelector("#surface button")
assert(confirmBtn && !confirmBtn.disabled, "checkout confirm button must be enabled at final step")
scenariosChecked.push("checkout")

// 2b. failed
select.value = "failed"
select.dispatchEvent(new Event("change", { bubbles: true }))
const maxFailed = Number(slider.max)
slider.value = String(maxFailed)
slider.dispatchEvent(new Event("input", { bubbles: true }))
assert(statusBadge.textContent.trim() === "failed", "failed final status must be failed")
assert(document.querySelector('#surface [role="alert"]') !== null, "failed scenario must render role=alert")
const failedBtn = document.querySelector("#surface button")
assert(failedBtn && failedBtn.disabled, "failed scenario confirm button must be disabled")
scenariosChecked.push("failed")

// 2c. reorder-options
select.value = "reorder-options"
select.dispatchEvent(new Event("change", { bubbles: true }))
const maxReorder = Number(slider.max)
for (let s = 0; s <= maxReorder; s++) {
  slider.value = String(s)
  slider.dispatchEvent(new Event("input", { bubbles: true }))
}
assert(document.querySelector("#surface select") !== null, "reorder-options should render a select control")
scenariosChecked.push("reorder-options")

// 2d. conflict-resync
select.value = "conflict-resync"
select.dispatchEvent(new Event("change", { bubbles: true }))
const maxConflict = Number(slider.max)
for (let s = 0; s <= maxConflict; s++) {
  slider.value = String(s)
  slider.dispatchEvent(new Event("input", { bubbles: true }))
}
const obs = JSON.parse(document.querySelector("#observability-output").textContent)
assert(Array.isArray(obs.conflicts) && obs.conflicts.length > 0, "conflict-resync must record conflicts in observability")
scenariosChecked.push("conflict-resync")

// 3. Delayed live price update while composing Chinese + Japanese
select.value = "checkout"
select.dispatchEvent(new Event("change", { bubbles: true }))
document.querySelector("#delayed-price").click()
const noteInput = document.querySelector('#surface input[data-field-input="delivery-note"]')
assert(noteInput !== null, "delivery-note input must exist")
assert(document.activeElement === noteInput, "delayed-price must focus delivery-note")

// Compose Chinese "你好" before timer fires
dispatchComp(noteInput, "compositionstart", "")
noteInput.value = "ni"
dispatchComp(noteInput, "compositionupdate", "ni")
dispatchInput(noteInput, { isComposing: true, data: "ni", inputType: "insertCompositionText" })
noteInput.value = "你好"
dispatchComp(noteInput, "compositionend", "你好")
dispatchInput(noteInput, { isComposing: false, data: "你好", inputType: "insertFromComposition" })

// Start Japanese composition "にほんご" across the 2s live price update!
dispatchComp(noteInput, "compositionstart", "")
noteInput.value = "你好 にほんご"
dispatchComp(noteInput, "compositionupdate", "にほんご")
dispatchInput(noteInput, { isComposing: true, data: "にほんご", inputType: "insertCompositionText" })

// Wait for 2s delayed price update to fire while Japanese composition is active
await wait(2300)
const afterPriceInput = document.querySelector('#surface input[data-field-input="delivery-note"]')
assert(afterPriceInput === noteInput, "delivery-note <input> must stay the same DOM node across delayed price update")
assert(document.activeElement === noteInput, "focus must stay on delivery-note across delayed price update")
assert(Number(slider.value) === 1, "delayed price update should advance to step 1, got: " + slider.value)
assert(noteInput.value === "你好 にほんご", "in-progress Japanese preedit must survive delayed price update, got: " + noteInput.value)

// Commit Japanese "日本語"
noteInput.value = "你好 日本語"
dispatchComp(noteInput, "compositionend", "日本語")
dispatchInput(noteInput, { isComposing: false, data: "日本語", inputType: "insertFromComposition" })
assert(noteInput.value === "你好 日本語", "committed Chinese + Japanese value must stay intact")
assert(document.querySelector("#text-fallback").textContent.includes("你好 日本語"), "renderText fallback must reflect committed Chinese + Japanese draft")

// 4. Invalid batch rollback
noteInput.focus()
document.querySelector("#try-failed-batch").click()
assert(actionLog.textContent.includes("Atomic rollback"), "invalid batch must report atomic rollback, got: " + actionLog.textContent)
assert(actionLog.textContent.includes("snapshot unchanged: true"), "snapshot must be unchanged on invalid batch")
assert(actionLog.textContent.includes("draft intact: true"), "draft must stay intact on invalid batch")
assert(noteInput.value === "你好 日本語", "delivery-note value must survive invalid batch rollback")

// 5. Reconnect verification
document.querySelector("#verify-reconnect").click()
const reconnect = JSON.parse(document.querySelector("#reconnect-output").textContent)
assert(reconnect.identicalFinalState === true, "reconnect parity must report identicalFinalState=true")

return {
  scenariosChecked,
  finalNote: noteInput.value,
  reconnectParity: reconnect.identicalFinalState,
  sliderLabel: slider.labels[0].textContent.trim(),
  sliderValueText: slider.getAttribute("aria-valuetext"),
  actionLogRole: actionLog.getAttribute("role"),
  actionLogLive: actionLog.getAttribute("aria-live"),
}
`

const INSPECTOR_SCRIPT = `
const assert = (cond, msg) => { if (!cond) throw new Error("Assertion failed: " + msg) }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

// 1. Landmarks, labels, live regions & ARIA checks
const main = document.querySelector("main")
assert(main !== null, "inspector.html must have a <main> landmark")
assert(main.contains(document.querySelector("#surface")), "<main> must wrap #surface")
assert(document.querySelectorAll("h1").length === 1, "inspector.html must have exactly one <h1>")

const recInput = document.querySelector("#recording-input")
const recLabels = Array.from(recInput.labels || []).map((l) => l.textContent.trim())
assert(recLabels.length === 1 && recLabels[0].length > 0, "#recording-input must have an associated <label>, got: " + JSON.stringify(recLabels))

const actionLog = document.querySelector("#action-log")
const recStatus = document.querySelector("#recording-status")
assert(actionLog.getAttribute("role") === "status" && actionLog.getAttribute("aria-live") === "polite", "#action-log must be polite status")
assert(recStatus.getAttribute("role") === "status" && recStatus.getAttribute("aria-live") === "polite", "#recording-status must be polite status")

const slider = document.querySelector("#slider")
const sliderLabelText = Array.from(slider.labels || []).map((l) => l.textContent.trim())[0]
assert(sliderLabelText === "Event", "inspector slider label must be 'Event', got: " + sliderLabelText)
assert(!slider.labels[0].contains(document.querySelector("#step-label")), "#step-label must not be inside slider's <label>")
const initialVT = slider.getAttribute("aria-valuetext")
assert(initialVT && initialVT.startsWith("Event "), "inspector slider must expose aria-valuetext, got: " + initialVT)

// 2. Step through built-in interfaces
const ifaceSelect = document.querySelector("#interface-select")
const optionValues = Array.from(ifaceSelect.options).map((o) => o.value)
assert(optionValues.length >= 3, "expected built-in interfaces")
const steppedInterfaces = []
for (const val of optionValues.slice(0, 4)) {
  ifaceSelect.value = val
  ifaceSelect.dispatchEvent(new Event("change", { bubbles: true }))
  const max = Number(slider.max)
  assert(max > 0, "interface " + val + " must have events")
  document.querySelector("#prev").click()
  assert(Array.from(slider.labels || [])[0].textContent.trim() === "Event", "slider label must stay 'Event' when stepping")
  assert(slider.getAttribute("aria-valuetext").includes(String(max - 1)), "aria-valuetext must update after prev")
  document.querySelector("#next").click()
  assert(document.querySelector("#outline-output").textContent.trim().length > 0, "outline must be non-empty for " + val)
  assert(document.querySelector("#trace-output").textContent.includes("Counts:"), "trace must include Counts for " + val)
  steppedInterfaces.push(val)
}

// 3. Redacted export
document.querySelector("#export-redacted").click()
await wait(100)
assert(recInput.value.includes('"open-genui-recording"'), "export-redacted must populate #recording-input with recording JSON")
const exported = JSON.parse(recInput.value)
assert(exported.format === "open-genui-recording" && exported.version === 1, "exported JSON must be open-genui-recording v1")
assert(recStatus.textContent.toLowerCase().includes("redacted"), "recording-status must announce redacted export, got: " + recStatus.textContent)

// 4. Load valid pasted recording JSON (both recording v1 and raw event array)
document.querySelector("#load-recording").click()
const parseError = document.querySelector("#parse-error")
assert(parseError.hidden === true, "loading valid exported recording must not show error")
assert(recStatus.textContent.includes("Loaded pasted recording"), "status must confirm pasted recording loaded")

const validArray = [
  {
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "pasted-demo",
      revision: 0,
      root: { children: [{ id: "h", type: "heading", text: "Pasted Surface", level: 2 }] },
    },
  },
  { v: 2, type: "surface.completed", data: { surfaceId: "pasted-demo", revision: 0 } },
]
recInput.value = JSON.stringify(validArray)
document.querySelector("#load-recording").click()
assert(parseError.hidden === true, "loading valid event array must succeed")
assert(document.querySelector("#surface").textContent.includes("Pasted Surface"), "pasted surface must render")

// 5. Load invalid JSON & invalid schema
recInput.value = "{bad json"
document.querySelector("#load-recording").click()
assert(parseError.hidden === false && parseError.textContent.trim().length > 0, "invalid JSON must display #parse-error")
assert(parseError.getAttribute("role") === "alert", "#parse-error must have role=alert")

recInput.value = JSON.stringify({ format: "wrong", version: 99 })
document.querySelector("#load-recording").click()
assert(parseError.hidden === false && parseError.textContent.includes("open-genui-recording"), "invalid schema must display descriptive #parse-error")

return {
  steppedInterfaces,
  recordingLabel: recLabels[0],
  sliderLabel: sliderLabelText,
  sliderValueText: slider.getAttribute("aria-valuetext"),
  exportStatus: recStatus.textContent,
}
`

const DOM_IME_A11Y_SCRIPT = `
const assert = (cond, msg) => { if (!cond) throw new Error("Assertion failed: " + msg) }
const { createSurfaceSession } = window.__genui.surface
const { mountSurface } = window.__genui.dom
const { apply, renderKeyed, replay } = window.__genui.flat
const mount = document.querySelector("#mount")

const dispatchComp = (el, type, data) => {
  try { el.dispatchEvent(new CompositionEvent(type, { bubbles: true, cancelable: true, data })) }
  catch { el.dispatchEvent(new Event(type, { bubbles: true })) }
}
const dispatchInput = (el, init) => {
  try { el.dispatchEvent(new InputEvent("input", { bubbles: true, ...init })) }
  catch { el.dispatchEvent(new Event("input", { bubbles: true })) }
}

const nativeMoveBefore = typeof Element.prototype.moveBefore === "function"
const origMoveBefore = Element.prototype.moveBefore

function runDomImeMatrix(disableMoveBefore) {
  if (disableMoveBefore && typeof Element.prototype.moveBefore === "function") {
    delete Element.prototype.moveBefore
  }
  const findings = []
  try {
    // --- Scenario 1: Chinese ("你好") + streaming price update + sibling insert + move ---
    mount.replaceChildren()
    const actions1 = []
    const s1 = createSurfaceSession({
      onAction: (req) => { actions1.push(req); return { status: "succeeded" } },
    })
    const m1 = mountSurface(mount, s1, "cn")
    s1.receive({
      v: 2, type: "surface.started",
      data: {
        surfaceId: "cn", revision: 0,
        root: {
          data: { price: "$40.00" },
          children: [
            { id: "g1", type: "group", children: [
              { id: "price", type: "text", text: { $bind: "/price" } },
              { id: "note", type: "field", label: "Delivery note", kind: "text" },
            ]},
            { id: "g2", type: "group", children: [
              { id: "info", type: "text", text: "Ready" },
            ]},
            { id: "pay", type: "button", text: "Pay", liveAction: true, action: { name: "pay", args: { note: { $input: "note" } } } },
          ],
        },
      },
    })
    const inp1 = mount.querySelector('[data-node-id="note"] [data-field-control]')
    inp1.focus()
    assert(document.activeElement === inp1, "CN input focused")

    // Begin Chinese composition: "ni" -> "你" -> "nihao" -> "你好"
    dispatchComp(inp1, "compositionstart", "")
    inp1.value = "ni"
    dispatchComp(inp1, "compositionupdate", "ni")
    dispatchInput(inp1, { isComposing: true, data: "ni", inputType: "insertCompositionText" })
    assert(s1.surface("cn").getNode("note").input.value === null, "CN preedit 'ni' must NOT commit to view.setInput")

    // Streaming price update + sibling insert + cross-group move mid-composition!
    s1.receive({
      v: 2, type: "surface.updated",
      data: {
        surfaceId: "cn", baseRevision: 0, nextRevision: 1,
        patch: [
          { op: "data", path: "/price", value: "$42.50" },
          { op: "insert", parentId: "g1", index: 0, node: { id: "banner", type: "notice", text: "Price updated", tone: "info" } },
          { op: "move", nodeId: "note", parentId: "g2", index: 1 },
        ],
      },
    })
    assert(mount.querySelector('[data-node-id="price"]').textContent === "$42.50", "Price updated while composing")
    assert(document.activeElement === inp1, "Focus stayed during CN composition + move (disableMoveBefore=" + disableMoveBefore + ")")
    assert(inp1.value === "ni", "CN preedit 'ni' preserved")
    assert(s1.surface("cn").getNode("note").input.value === null, "CN preedit still not committed after streaming update")

    // Continue Chinese composition
    inp1.value = "nihao"
    dispatchComp(inp1, "compositionupdate", "nihao")
    dispatchInput(inp1, { isComposing: true, data: "nihao", inputType: "insertCompositionText" })

    // Attempt action button click mid-composition (must NOT send unfinished preedit "nihao")
    mount.querySelector('[data-node-id="pay"] button').click()
    // Re-focus if button click shifted focus (or check action payload)
    assert(actions1.length === 1, "liveAction button ran")
    assert(actions1[0].args.note === null, "Action mid-CN-composition must NOT send preedit 'nihao', got: " + JSON.stringify(actions1[0].args.note))

    // Note: if clicking Pay blurred inp1, check whether composition survived or commit on focus
    inp1.focus()
    inp1.value = "你好"
    dispatchComp(inp1, "compositionend", "你好")
    dispatchInput(inp1, { isComposing: false, data: "你好", inputType: "insertFromComposition" })
    assert(inp1.value === "你好", "CN final value must be 你好")
    assert(s1.surface("cn").getNode("note").input.value === "你好", "CN committed value must reach session: got " + JSON.stringify(s1.surface("cn").getNode("note").input.value))
    assert(mount.querySelector('[data-node-id="g2"]').contains(mount.querySelector('[data-node-id="note"]')), "Deferred move must complete after compositionend")
    m1.dispose()
    s1.dispose()

    // --- Scenario 2: Japanese ("にほんご" -> "日本語") with field update, sibling move, and mid-composition action ---
    mount.replaceChildren()
    const actions2 = []
    const s2 = createSurfaceSession({
      onAction: (req) => { actions2.push(req); return { status: "succeeded" } },
    })
    const m2 = mountSurface(mount, s2, "jp")
    s2.receive({
      v: 2, type: "surface.started",
      data: {
        surfaceId: "jp", revision: 0,
        root: {
          children: [
            { id: "msg", type: "field", label: "Message", kind: "text", value: "" },
            { id: "status", type: "text", text: "Streaming" },
            { id: "send", type: "button", text: "Send", liveAction: true, action: { name: "send", args: { msg: { $input: "msg" } } } },
          ],
        },
      },
    })
    const inp2 = mount.querySelector('[data-node-id="msg"] [data-field-control]')
    inp2.focus()
    dispatchComp(inp2, "compositionstart", "")
    inp2.value = "にほん"
    dispatchComp(inp2, "compositionupdate", "にほん")
    dispatchInput(inp2, { isComposing: true, data: "にほん", inputType: "insertCompositionText" })
    assert(s2.surface("jp").getNode("msg").input.value === "", "JP preedit 'にほん' must NOT commit to session")

    // Streaming field label/placeholder/sibling reorder mid-composition
    s2.receive({
      v: 2, type: "surface.updated",
      data: {
        surfaceId: "jp", baseRevision: 0, nextRevision: 1,
        patch: [
          { op: "set", nodeId: "msg", props: { label: "Message (updated)", placeholder: "Type here" } },
          { op: "move", nodeId: "status", parentId: "jp", index: 0 },
        ],
      },
    })
    assert(document.activeElement === inp2, "Focus stayed during JP composition + field update")
    assert(inp2.value === "にほん", "JP preedit preserved across field update")

    inp2.value = "にほんご"
    dispatchComp(inp2, "compositionupdate", "にほんご")
    dispatchInput(inp2, { isComposing: true, data: "にほんご", inputType: "insertCompositionText" })
    // Programmatic action attempt (doesn't steal DOM focus, tests session state mid-composition)
    const midAct = s2.surface("jp").act("send")
    assert(midAct.ok === true, "midAct ok")
    assert(actions2[0].args.msg === "", "onAction mid-JP-composition must NOT receive preedit 'にほんご', got: " + JSON.stringify(actions2[0].args.msg))

    // Commit Japanese kanji "日本語"
    inp2.value = "日本語"
    dispatchComp(inp2, "compositionend", "日本語")
    dispatchInput(inp2, { isComposing: false, data: "日本語", inputType: "insertFromComposition" })
    assert(document.activeElement === inp2, "Focus stayed after JP commit")
    assert(inp2.value === "日本語", "JP DOM value must be 日本語")
    assert(s2.surface("jp").getNode("msg").input.value === "日本語", "JP committed value must be 日本語")
    m2.dispose()
    s2.dispose()

    // --- Scenario 3: WebKit compositionend-BEFORE-trailing-input with kind swap (text -> multiline) ---
    mount.replaceChildren()
    const s3 = createSurfaceSession()
    const m3 = mountSurface(mount, s3, "wk-swap")
    s3.receive({
      v: 2, type: "surface.started",
      data: {
        surfaceId: "wk-swap", revision: 0,
        root: { children: [{ id: "f", type: "field", label: "Note", kind: "text" }] },
      },
    })
    const inp3 = mount.querySelector('[data-node-id="f"] [data-field-control]')
    inp3.focus()
    dispatchComp(inp3, "compositionstart", "")
    inp3.value = "にほんご"
    dispatchComp(inp3, "compositionupdate", "にほんご")
    dispatchInput(inp3, { isComposing: true, data: "にほんご", inputType: "insertCompositionText" })
    // Server changes field kind to multiline mid-composition
    s3.receive({
      v: 2, type: "surface.updated",
      data: { surfaceId: "wk-swap", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "f", props: { kind: "multiline" } }] },
    })
    assert(mount.querySelector('[data-node-id="f"] [data-field-control]') === inp3, "kind swap must wait during composition")
    // WebKit fires compositionend while inp3.value still has preedit or before final insertFromComposition input!
    dispatchComp(inp3, "compositionend", "日本語")
    // Trailing input event delivers the committed text in WebKit
    inp3.value = "日本語"
    dispatchInput(inp3, { isComposing: false, data: "日本語", inputType: "insertFromComposition" })
    const swappedVal = s3.surface("wk-swap").getNode("f").input.value
    const finalCtrl = mount.querySelector('[data-node-id="f"] [data-field-control]')
    if (swappedVal !== "日本語" || finalCtrl.value !== "日本語") {
      findings.push({
        id: "webkit-compositionend-before-input-swap",
        expected: "日本語",
        sessionValue: swappedVal,
        domTag: finalCtrl?.tagName,
        domValue: finalCtrl?.value,
      })
    }
    m3.dispose()
    s3.dispose()

    // --- Scenario 4: Stepper IME + spinbutton ARIA + min/max focus retention ---
    mount.replaceChildren()
    const s4 = createSurfaceSession()
    const m4 = mountSurface(mount, s4, "step-test")
    s4.receive({
      v: 2, type: "surface.started",
      data: {
        surfaceId: "step-test", revision: 0,
        root: { children: [{ id: "qty", type: "stepper", label: "Quantity", value: 2, min: 1, max: 3, step: 1, unit: "items" }] },
      },
    })
    const stepInp = mount.querySelector('[data-node-id="qty"] input')
    const decBtn = mount.querySelector('[data-node-id="qty"] button[data-part="dec"]') || mount.querySelectorAll('[data-node-id="qty"] button')[0]
    if (stepInp) {
      if (stepInp.getAttribute("role") !== "spinbutton") {
        findings.push({ id: "stepper-missing-spinbutton-role", role: stepInp.getAttribute("role") })
      }
      stepInp.focus()
      dispatchComp(stepInp, "compositionstart", "")
      stepInp.value = "に"
      dispatchInput(stepInp, { isComposing: true, data: "に", inputType: "insertCompositionText" })
      if (s4.surface("step-test").getNode("qty").input.value === "に") {
        findings.push({ id: "stepper-commits-ime-preedit", value: s4.surface("step-test").getNode("qty").input.value })
      }
      stepInp.value = "2"
      dispatchComp(stepInp, "compositionend", "2")
      dispatchInput(stepInp, { isComposing: false, data: "2", inputType: "insertFromComposition" })
    }
    if (decBtn) {
      decBtn.focus()
      decBtn.click() // 2 -> 1 (hits min)
      if (decBtn.disabled || document.activeElement !== decBtn) {
        findings.push({
          id: "stepper-min-button-loses-focus",
          disabled: decBtn.disabled,
          ariaDisabled: decBtn.getAttribute("aria-disabled"),
          activeTag: document.activeElement?.tagName,
        })
      }
    }
    m4.dispose()
    s4.dispose()

    // --- Scenario 4b: Slider drag-out release & Tabs CSS RTL ---
    mount.replaceChildren()
    const s4b = createSurfaceSession()
    const m4b = mountSurface(mount, s4b, "prim-xb")
    s4b.receive({
      v: 2, type: "surface.started",
      data: {
        surfaceId: "prim-xb", revision: 0,
        root: {
          children: [
            { id: "vol", type: "slider", label: "Volume", min: 0, max: 100, value: 20 },
            {
              id: "tgrp", type: "tabs", label: "Sections", value: "a",
              children: [
                { id: "ta", type: "tab", label: "One", value: "a", children: [{ id: "pa", type: "text", text: "A" }] },
                { id: "tb", type: "tab", label: "Two", value: "b", children: [{ id: "pb", type: "text", text: "B" }] },
                { id: "tc", type: "tab", label: "Three", value: "c", children: [{ id: "pc", type: "text", text: "C" }] },
              ],
            },
          ],
        },
      },
    })
    const rng = mount.querySelector('[data-node-id="vol"] input[type="range"]')
    if (rng) {
      rng.dispatchEvent(new Event("mousedown", { bubbles: true }))
      document.dispatchEvent(new Event("mouseup", { bubbles: true }))
      s4b.receive({
        v: 2, type: "surface.updated",
        data: { surfaceId: "prim-xb", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "vol", props: { value: 75 } }] },
      })
      if (rng.value !== "75") {
        findings.push({ id: "slider-stuck-dragging-after-outside-release", value: rng.value })
      }
    }
    const tabsWrap = mount.querySelector('[data-node-id="tgrp"]')
    if (tabsWrap) {
      tabsWrap.style.direction = "rtl"
      const tabBtns = tabsWrap.querySelectorAll('[role="tab"]')
      if (tabBtns.length === 3) {
        tabBtns[0].focus()
        tabBtns[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }))
        if (tabBtns[1].getAttribute("aria-selected") !== "true") {
          findings.push({ id: "tabs-css-rtl-arrowleft", selected: tabBtns[1].getAttribute("aria-selected") })
        }
      }
    }
    m4b.dispose()
    s4b.dispose()

    // --- Scenario 5: ARIA & focus checks on ./dom (button focus retention, disclosure, notice) ---
    mount.replaceChildren()
    let resolveAct
    const s5 = createSurfaceSession({
      onAction: () => new Promise((r) => { resolveAct = r }),
    })
    const m5 = mountSurface(mount, s5, "a11y-dom")
    s5.receive({
      v: 2, type: "surface.started",
      data: {
        surfaceId: "a11y-dom", revision: 0,
        root: {
          children: [
            { id: "n1", type: "notice", text: "Heads up", tone: "info" },
            { id: "n2", type: "notice", text: "Failed!", tone: "error" },
            { id: "d1", type: "disclosure", label: "Details", open: false, children: [{ id: "dt", type: "text", text: "Hidden detail" }] },
            { id: "b1", type: "button", text: "Submit", liveAction: true, action: { name: "submit" } },
          ],
        },
      },
    })
    assert(mount.querySelector('[data-node-id="n1"]').getAttribute("role") === "status", "info notice must have role=status")
    assert(mount.querySelector('[data-node-id="n2"]').getAttribute("role") === "alert", "error notice must have role=alert")
    const discBtn = mount.querySelector('[data-node-id="d1"] button')
    assert(discBtn.getAttribute("aria-expanded") === "false", "disclosure starts collapsed")
    discBtn.click()
    assert(discBtn.getAttribute("aria-expanded") === "true", "disclosure expands on click")
    const subBtn = mount.querySelector('[data-node-id="b1"] button')
    subBtn.focus()
    subBtn.click()
    assert(document.activeElement === subBtn, "pending button keeps focus")
    assert(subBtn.getAttribute("aria-disabled") === "true" && subBtn.getAttribute("aria-busy") === "true", "pending button exposes aria-disabled and aria-busy")
    resolveAct({ status: "succeeded", message: "Saved." })
    m5.dispose()
    s5.dispose()

    // --- Scenario 6: Protocol 1 renderKeyed Chinese & Japanese IME ---
    mount.replaceChildren()
    const drafts = new Map()
    let st = apply(undefined, {
      type: "surface.started",
      data: {
        surfaceId: "p1-ime", revision: 0,
        root: { children: [
          { id: "p", type: "text", text: "Price: $10" },
          { id: "n", type: "field", label: "Note" },
          { id: "go", type: "button", text: "Confirm" },
        ]},
      },
    })
    renderKeyed(mount, st, { drafts })
    const p1Inp = mount.querySelector('input[data-field-input="n"]')
    p1Inp.focus()
    dispatchComp(p1Inp, "compositionstart", "")
    p1Inp.value = "にほんご"
    dispatchComp(p1Inp, "compositionupdate", "にほんご")
    dispatchInput(p1Inp, { isComposing: true, data: "にほんご", inputType: "insertCompositionText" })
    assert(!drafts.has("n"), "renderKeyed must not leak preedit into drafts")
    st = apply(st, {
      type: "surface.updated",
      data: { surfaceId: "p1-ime", baseRevision: 0, nextRevision: 1, patch: [{ op: "replace", nodeId: "p", node: { id: "p", type: "text", text: "Price: $12" } }] },
    })
    renderKeyed(mount, st, { drafts })
    assert(document.activeElement === p1Inp && p1Inp.value === "にほんご" && !drafts.has("n"), "renderKeyed preserves focus and preedit across revision update")
    // WebKit order: compositionend then trailing input
    dispatchComp(p1Inp, "compositionend", "日本語")
    p1Inp.value = "日本語"
    dispatchInput(p1Inp, { isComposing: false, data: "日本語", inputType: "insertFromComposition" })
    assert(drafts.get("n") === "日本語", "renderKeyed must capture WebKit trailing input committed text, got: " + JSON.stringify(drafts.get("n")))
  } finally {
    if (disableMoveBefore && origMoveBefore) {
      Element.prototype.moveBefore = origMoveBefore
    }
  }
  return { disableMoveBefore, findings }
}

const nativeRun = runDomImeMatrix(false)
const noMoveBeforeRun = nativeMoveBefore ? runDomImeMatrix(true) : null
return { nativeMoveBefore, nativeRun, noMoveBeforeRun }
`

// ---------------------------------------------------------------------------
// Playwright runner (Chrome, Firefox, and WebKit when supported)
// ---------------------------------------------------------------------------

async function runPlaywrightEngine(engineName, launcher, launchOpts, baseUrl) {
  const browser = await launcher.launch(launchOpts)
  const version = browser.version()
  const result = {
    engine: engineName,
    version,
    ok: true,
    replay: null,
    inspector: null,
    domIme: null,
    ariaSnapshots: {},
    cdpAxChecks: null,
    cdpRealIme: null,
    errors: [],
  }

  async function runOnPage(url, waitBody, testBody, screenshotName, extraFn) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    const pageErrors = []
    const consoleErrors = []
    const httpErrors = []
    page.on("pageerror", (err) => pageErrors.push(String(err)))
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text())
    })
    page.on("response", (res) => {
      if (res.status() >= 400) httpErrors.push(`HTTP ${res.status()} ${res.url()}`)
    })
    try {
      await page.goto(url, { waitUntil: "domcontentloaded" })
      await page.evaluate(`(async () => { ${waitBody} })()`)
      if (screenshotDir && screenshotName) {
        await page.screenshot({ path: join(screenshotDir, screenshotName), fullPage: true })
      }
      const extra = extraFn ? await extraFn(page) : null
      const value = await page.evaluate(`(async () => { ${testBody} })()`)
      return { value, extra, pageErrors, consoleErrors, httpErrors }
    } finally {
      await context.close()
    }
  }

  try {
    // 1. replay.html
    const replayRes = await runOnPage(
      `${baseUrl}/replay.html`,
      WAIT_CONTROLS_READY,
      REPLAY_SCRIPT,
      `${engineName}-replay.png`,
      async (page) => {
        const snap = await page.locator("body").ariaSnapshot()
        assert.ok(snap.includes("main:"), `${engineName} replay ariaSnapshot missing main landmark`)
        assert.ok(snap.includes('slider "Step"'), `${engineName} replay ariaSnapshot missing slider "Step"`)
        assert.ok(snap.includes("status"), `${engineName} replay ariaSnapshot missing status live region`)
        result.ariaSnapshots.replay = snap
        if (engineName === "chrome") {
          const cdp = await page.context().newCDPSession(page)
          const { nodes } = await cdp.send("Accessibility.getFullAXTree")
          const hasMain = nodes.some((n) => n.role?.value === "main")
          const sliderNode = nodes.find((n) => n.role?.value === "slider")
          const hasStatus = nodes.some((n) => n.role?.value === "status")
          assert.ok(hasMain, "CDP AXTree missing main landmark on replay.html")
          assert.equal(sliderNode?.name?.value, "Step", `CDP AXTree slider name expected "Step", got ${sliderNode?.name?.value}`)
          const valMaxProp = sliderNode?.properties?.find((p) => p.name === "valuemax")
          assert.ok(valMaxProp?.value?.value >= 3, `CDP AXTree slider missing valuemax: ${JSON.stringify(valMaxProp)}`)
          assert.ok(hasStatus, "CDP AXTree missing status role on replay.html")
          result.cdpAxChecks = {
            ...(result.cdpAxChecks ?? {}),
            replay: { hasMain, sliderName: sliderNode.name.value, sliderValuemax: valMaxProp.value.value, hasStatus },
          }
        }
        return null
      },
    )
    result.replay = replayRes.value
    result.errors.push(...replayRes.pageErrors, ...replayRes.consoleErrors, ...replayRes.httpErrors)

    // 2. inspector.html
    const inspRes = await runOnPage(
      `${baseUrl}/inspector.html`,
      WAIT_CONTROLS_READY,
      INSPECTOR_SCRIPT,
      `${engineName}-inspector.png`,
      async (page) => {
        const snap = await page.locator("body").ariaSnapshot()
        assert.ok(snap.includes("main:"), `${engineName} inspector ariaSnapshot missing main landmark`)
        assert.ok(snap.includes('slider "Event"'), `${engineName} inspector ariaSnapshot missing slider "Event"`)
        assert.ok(snap.includes('textbox "Recording JSON"'), `${engineName} inspector ariaSnapshot missing textbox "Recording JSON"`)
        assert.ok(snap.includes("status"), `${engineName} inspector ariaSnapshot missing status live region`)
        result.ariaSnapshots.inspector = snap
        if (engineName === "chrome") {
          const cdp = await page.context().newCDPSession(page)
          const { nodes } = await cdp.send("Accessibility.getFullAXTree")
          const hasMain = nodes.some((n) => n.role?.value === "main")
          const sliderNode = nodes.find((n) => n.role?.value === "slider")
          const recNode = nodes.find((n) => n.role?.value === "textbox" && n.name?.value === "Recording JSON")
          const statusCount = nodes.filter((n) => n.role?.value === "status").length
          assert.ok(hasMain, "CDP AXTree missing main landmark on inspector.html")
          assert.equal(sliderNode?.name?.value, "Event", `CDP AXTree inspector slider name expected "Event", got ${sliderNode?.name?.value}`)
          assert.ok(recNode, "CDP AXTree missing Recording JSON textbox on inspector.html")
          assert.ok(statusCount >= 2, `CDP AXTree expected >= 2 status regions on inspector.html, got ${statusCount}`)
          result.cdpAxChecks = {
            ...(result.cdpAxChecks ?? {}),
            inspector: { hasMain, sliderName: sliderNode.name.value, recordingTextbox: recNode.name.value, statusCount },
          }
        }
        return null
      },
    )
    result.inspector = inspRes.value
    result.errors.push(...inspRes.pageErrors, ...inspRes.consoleErrors, ...inspRes.httpErrors)

    // 3. ./dom & . IME + A11y matrix
    const imeRes = await runOnPage(
      `${baseUrl}/__ime_harness__.html`,
      WAIT_HARNESS_READY,
      DOM_IME_A11Y_SCRIPT,
      null,
      async (page) => {
        if (engineName !== "chrome") return null
        // Also drive REAL Chromium browser IME via CDP Input.imeSetComposition + Input.insertText on ./dom!
        const cdp = await page.context().newCDPSession(page)
        await page.evaluate(() => {
          const { createSurfaceSession } = window.__genui.surface
          const { mountSurface } = window.__genui.dom
          const mount = document.querySelector("#mount")
          mount.replaceChildren()
          window.__cdpActions = []
          window.__cdpSession = createSurfaceSession({
            onAction: (req) => { window.__cdpActions.push(req); return { status: "succeeded" } },
          })
          window.__cdpMount = mountSurface(mount, window.__cdpSession, "cdp-ime")
          window.__cdpSession.receive({
            v: 2, type: "surface.started",
            data: {
              surfaceId: "cdp-ime", revision: 0,
              root: {
                children: [
                  { id: "p", type: "text", text: "$100" },
                  { id: "f", type: "field", label: "Note", kind: "text" },
                  { id: "b", type: "button", text: "Go", liveAction: true, action: { name: "go", args: { f: { $input: "f" } } } },
                ],
              },
            },
          })
          const el = mount.querySelector('[data-node-id="f"] [data-field-control]')
          el.focus()
          window.__cdpEl = el
        })
        // Real Chrome IME: Japanese "にほんご" -> streaming update -> commit "日本語"
        await cdp.send("Input.imeSetComposition", { text: "にほんご", selectionStart: 4, selectionEnd: 4 })
        const mid = await page.evaluate(() => {
          window.__cdpSession.receive({
            v: 2, type: "surface.updated",
            data: {
              surfaceId: "cdp-ime", baseRevision: 0, nextRevision: 1,
              patch: [
                { op: "set", nodeId: "p", props: { text: "$114.50" } },
                { op: "insert", parentId: "cdp-ime", index: 0, node: { id: "new1", type: "text", text: "Live!" } },
              ],
            },
          })
          window.__cdpSession.surface("cdp-ime").act("b")
          return {
            focused: document.activeElement === window.__cdpEl,
            domValue: window.__cdpEl.value,
            sessionValue: window.__cdpSession.surface("cdp-ime").getNode("f").input.value,
            actionArg: window.__cdpActions[0]?.args?.f,
          }
        })
        assert.equal(mid.focused, true, "CDP IME focus must stay")
        assert.equal(mid.domValue, "にほんご", "CDP IME preedit must stay")
        assert.equal(mid.sessionValue, null, "CDP IME preedit must NOT leak to session")
        assert.equal(mid.actionArg, null, "CDP IME preedit must NOT be sent to onAction")

        await cdp.send("Input.insertText", { text: "日本語" })
        // Follow with Chinese composition "你好"
        await cdp.send("Input.imeSetComposition", { text: "你好", selectionStart: 2, selectionEnd: 2 })
        await cdp.send("Input.insertText", { text: "你好" })
        const done = await page.evaluate(() => {
          const out = {
            focused: document.activeElement === window.__cdpEl,
            domValue: window.__cdpEl.value,
            sessionValue: window.__cdpSession.surface("cdp-ime").getNode("f").input.value,
          }
          window.__cdpMount.dispose()
          window.__cdpSession.dispose()
          return out
        })
        assert.equal(done.focused, true)
        assert.equal(done.domValue, "日本語你好")
        assert.equal(done.sessionValue, "日本語你好")
        result.cdpRealIme = { mid, done }
        return null
      },
    )
    result.domIme = imeRes.value
    result.errors.push(...imeRes.pageErrors, ...imeRes.consoleErrors, ...imeRes.httpErrors)
  } finally {
    await browser.close()
  }

  assert.deepEqual(result.errors, [], `${engineName} had console/page/HTTP errors: ${JSON.stringify(result.errors)}`)
  return result
}

// ---------------------------------------------------------------------------
// Native WebKitGTK 4.1 fallback runner
// ---------------------------------------------------------------------------

async function runWebKitGtkFallback(baseUrl) {
  const runnerPath = resolve(new URL("./webkit-gtk-runner.py", import.meta.url).pathname.replaceAll("%20", " "))
  const spec = {
    width: 1280,
    height: 900,
    timeoutSec: 90,
    jobs: [
      {
        name: "replay",
        url: `${baseUrl}/replay.html`,
        waitScript: WAIT_CONTROLS_READY,
        screenshotPath: screenshotDir ? join(screenshotDir, "webkit-replay.png") : null,
        script: REPLAY_SCRIPT,
      },
      {
        name: "inspector",
        url: `${baseUrl}/inspector.html`,
        waitScript: WAIT_CONTROLS_READY,
        screenshotPath: screenshotDir ? join(screenshotDir, "webkit-inspector.png") : null,
        script: INSPECTOR_SCRIPT,
      },
      {
        name: "domIme",
        url: `${baseUrl}/__ime_harness__.html`,
        waitScript: WAIT_HARNESS_READY,
        screenshotPath: null,
        script: DOM_IME_A11Y_SCRIPT,
      },
    ],
  }

  const xvfb = findOnPath(["xvfb-run"])
  const py = findOnPath(["python3"])
  assert.ok(py, "python3 is required for native WebKitGTK fallback")
  const cmd = xvfb ? xvfb : py
  const args = xvfb
    ? ["-a", "-s", "-screen 0 1280x900x24", py, runnerPath]
    : [runnerPath]

  const proc = await new Promise((resolveProc, rejectProc) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk })
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk })
    child.on("error", rejectProc)
    child.on("close", (code) => resolveProc({ status: code, stdout, stderr }))
    child.stdin.end(JSON.stringify(spec))
  })
  if (proc.status !== 0 && !proc.stdout.trim()) {
    throw new Error(`WebKitGTK runner exited with ${proc.status}: ${proc.stderr}`)
  }
  const parsed = JSON.parse(proc.stdout.trim())
  if (parsed.fatal) throw new Error(`WebKitGTK fatal: ${parsed.fatal}`)

  const byName = Object.fromEntries(parsed.results.map((r) => [r.name, r]))
  const errors = []
  for (const r of parsed.results) {
    if (!r.ok) errors.push(`${r.name}: ${r.error}`)
    errors.push(...(r.pageErrors ?? []).map((e) => `${r.name} pageerror: ${e}`))
    errors.push(...(r.consoleErrors ?? []).map((e) => `${r.name} console.error: ${e}`))
    errors.push(...(r.httpErrors ?? []).map((e) => `${r.name} http: ${e}`))
    if (r.loadError) errors.push(`${r.name} load: ${r.loadError}`)
  }
  assert.deepEqual(errors, [], `webkit-gtk had errors: ${JSON.stringify(errors)}`)

  return {
    engine: "webkit-gtk",
    version: parsed.version,
    userAgent: parsed.userAgent,
    ok: true,
    replay: byName.replay.value,
    inspector: byName.inspector.value,
    domIme: byName.domIme.value,
    errors: [],
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const { server, baseUrl } = await startServer()
const summary = { distDir, browsers: {} }

try {
  const { chromium, firefox, webkit } = await import("playwright-core")

  if (requestedBrowsers.has("chrome")) {
    const chromeExe = process.env.CHROME_BIN || findOnPath(["google-chrome", "chromium", "chromium-browser"])
    const opts = chromeExe ? { executablePath: chromeExe } : {}
    summary.browsers.chrome = await runPlaywrightEngine("chrome", chromium, opts, baseUrl)
    console.log(`PASS chrome ${summary.browsers.chrome.version} (moveBefore=${summary.browsers.chrome.domIme.nativeMoveBefore}, findings=${summary.browsers.chrome.domIme.nativeRun.findings.length})`)
  }

  if (requestedBrowsers.has("firefox")) {
    const ffExe =
      process.env.FIREFOX_BIN ||
      findCachedPlaywrightBinary("firefox-", ["firefox", "firefox"]) ||
      findOnPath(["firefox"])
    const opts = ffExe ? { executablePath: ffExe } : {}
    summary.browsers.firefox = await runPlaywrightEngine("firefox", firefox, opts, baseUrl)
    console.log(`PASS firefox ${summary.browsers.firefox.version} (moveBefore=${summary.browsers.firefox.domIme.nativeMoveBefore}, findings=${summary.browsers.firefox.domIme.nativeRun.findings.length})`)
  }

  if (requestedBrowsers.has("webkit")) {
    let webkitDone = false
    const wkExe = process.env.WEBKIT_BIN
    try {
      const opts = wkExe ? { executablePath: wkExe } : {}
      summary.browsers.webkit = await runPlaywrightEngine("webkit", webkit, opts, baseUrl)
      webkitDone = true
      console.log(`PASS webkit ${summary.browsers.webkit.version} (Playwright)`)
    } catch (pwErr) {
      if (wkExe) throw pwErr
      // Fall back to native WebKitGTK 4.1 when Playwright WebKit cannot launch on this host.
      summary.browsers.webkit = await runWebKitGtkFallback(baseUrl)
      webkitDone = true
      console.log(`PASS webkit-gtk ${summary.browsers.webkit.version} (moveBefore=${summary.browsers.webkit.domIme.nativeMoveBefore}, findings=${summary.browsers.webkit.domIme.nativeRun.findings.length})`)
    }
    assert.ok(webkitDone)
  }

  if (cli["strict-dom"]) {
    for (const [name, b] of Object.entries(summary.browsers)) {
      const f1 = b.domIme?.nativeRun?.findings ?? []
      const f2 = b.domIme?.noMoveBeforeRun?.findings ?? []
      assert.deepEqual([...f1, ...f2], [], `${name} reported DOM IME/a11y findings in --strict-dom mode`)
    }
  }

  if (cli.json) {
    const { writeFileSync } = await import("node:fs")
    writeFileSync(resolve(cli.json), JSON.stringify(summary, null, 2))
  }
  console.log(JSON.stringify(summary, (k, v) => (k === "ariaSnapshots" ? "[omitted]" : v), 2))
} finally {
  server.close()
}
