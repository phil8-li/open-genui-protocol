#!/usr/bin/env node
/**
 * Real Google Chrome headless CDP verification & frame-timing harness (zero npm deps).
 * Uses Node built-ins (http, child_process, fetch, WebSocket) to drive real Chrome.
 *
 * Usage:
 *   node tests/browser-cdp.mjs \
 *     [--root <dir>] [--mode baseline|candidate] [--json <output-path>] \
 *     [--frames 120] [--warmup 30] [--chrome /usr/bin/google-chrome]
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, extname, join, relative, resolve } from "node:path"
import { parseArgs } from "node:util"

const { values: cli } = parseArgs({
  options: {
    root: { type: "string", default: "." },
    mode: { type: "string", default: "candidate" },
    json: { type: "string" },
    frames: { type: "string", default: "120" },
    warmup: { type: "string", default: "30" },
    chrome: { type: "string", default: process.env.CHROME_BIN ?? "/usr/bin/google-chrome" },
  },
})

const rootDir = resolve(cli.root)
const mode = cli.mode
const frames = Number.parseInt(cli.frames, 10)
const warmup = Number.parseInt(cli.warmup, 10)
const chromeBin = cli.chrome

assert(mode === "baseline" || mode === "candidate", `Invalid --mode: ${mode} (expected baseline|candidate)`)
assert(Number.isSafeInteger(frames) && frames >= 1, `Invalid --frames: ${cli.frames}`)
assert(Number.isSafeInteger(warmup) && warmup >= 0, `Invalid --warmup: ${cli.warmup}`)
assert(existsSync(resolve(rootDir, "dist/index.js")), `Missing ${resolve(rootDir, "dist/index.js")}`)

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
}

const HARNESS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>GenUI CDP Harness</title>
</head>
<body>
  <main id="mount"></main>
  <script type="module">
    import * as genui from "./dist/index.js"
    window.__genui = genui
    window.__genuiReady = true
  </script>
</body>
</html>
`

function roundNum(val, digits = 3) {
  return Number(val.toFixed(digits))
}

function summarize(samples, unit) {
  const sorted = [...samples].sort((a, b) => a - b)
  const n = sorted.length
  const pct = (q) => {
    if (!n) return 0
    if (q === 0.5) {
      const mid = n >> 1
      return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
    }
    const idx = Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))
    return sorted[idx]
  }
  const mean = n ? sorted.reduce((acc, v) => acc + v, 0) / n : 0
  return {
    unit,
    sampleCount: n,
    min: roundNum(sorted[0] ?? 0, 4),
    median: roundNum(pct(0.5), 4),
    p95: roundNum(pct(0.95), 4),
    p99: roundNum(pct(0.99), 4),
    max: roundNum(sorted[n - 1] ?? 0, 4),
    mean: roundNum(mean, 4),
  }
}

function startStaticServer(dir) {
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    // Enable cross-origin isolation so Chrome unlocks 5us high-res performance.now().
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin")
    res.setHeader("Cross-Origin-Embedder-Policy", "require-corp")
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
    const reqPath = decodeURIComponent((req.url ?? "/").split("?")[0])
    if (reqPath === "/__cdp_harness__.html") {
      const body = Buffer.from(HARNESS_HTML, "utf8")
      res.writeHead(200, { "Content-Type": MIME[".html"], "Content-Length": body.length })
      res.end(body)
      return
    }
    const rel = reqPath.replace(/^\/+/, "") || "index.html"
    const full = resolve(dir, rel)
    const diff = relative(dir, full)
    if (diff.startsWith("..") || diff.includes("..\\") || !existsSync(full) || !statSync(full).isFile()) {
      res.writeHead(404)
      res.end("Not found")
      return
    }
    const body = readFileSync(full)
    const contentType = MIME[extname(full)] ?? "application/octet-stream"
    res.writeHead(200, { "Content-Type": contentType, "Content-Length": body.length })
    res.end(body)
  })
  return new Promise((res, rej) => {
    server.once("error", rej)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      res({ server, baseUrl: `http://127.0.0.1:${addr.port}` })
    })
  })
}

async function launchChrome(binary) {
  const profileDir = mkdtempSync(join(tmpdir(), "ogp-cdp-profile-"))
  const proc = spawn(
    binary,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  )

  const exitPromise = new Promise((res) => proc.once("exit", res))
  let stderrLog = ""
  const browserWsUrl = await new Promise((res, rej) => {
    const timer = setTimeout(() => {
      rej(new Error(`Timed out waiting for Chrome DevTools port. stderr:\n${stderrLog}`))
    }, 15_000)
    proc.stderr.on("data", (chunk) => {
      stderrLog += chunk.toString("utf8")
      const match = stderrLog.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (match) {
        clearTimeout(timer)
        res(match[1])
      }
    })
    proc.once("exit", (code) => {
      clearTimeout(timer)
      rej(new Error(`Chrome exited prematurely (${code}). stderr:\n${stderrLog}`))
    })
  })

  const debugPort = new URL(browserWsUrl).port
  const versionInfo = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
  const pageTarget = targets.find((t) => t.type === "page")
  assert(pageTarget?.webSocketDebuggerUrl, "No inspectable Chrome page target found")

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise((res, rej) => {
    ws.onopen = res
    ws.onerror = (err) => rej(new Error(`CDP WebSocket error: ${err?.message ?? "connection failed"}`))
  })

  let nextId = 0
  const pending = new Map()
  const listeners = new Map()

  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve: res, reject: rej, timer } = pending.get(msg.id)
      pending.delete(msg.id)
      clearTimeout(timer)
      if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`))
      else res(msg.result)
      return
    }
    if (msg.method && listeners.has(msg.method)) {
      for (const fn of [...listeners.get(msg.method)]) fn(msg.params)
    }
  }

  function send(method, params = {}, timeoutMs = 30_000) {
    return new Promise((res, rej) => {
      const id = ++nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        rej(new Error(`CDP command timed out: ${method}`))
      }, timeoutMs)
      pending.set(id, { resolve: res, reject: rej, timer })
      ws.send(JSON.stringify({ id, method, params }))
    })
  }

  function on(method, fn) {
    if (!listeners.has(method)) listeners.set(method, new Set())
    listeners.get(method).add(fn)
    return () => listeners.get(method)?.delete(fn)
  }

  function once(method, timeoutMs = 15_000) {
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        off()
        rej(new Error(`Timed out waiting for CDP event: ${method}`))
      }, timeoutMs)
      const off = on(method, (params) => {
        clearTimeout(timer)
        off()
        res(params)
      })
    })
  }

  async function evaluate(expression, { awaitPromise = true } = {}) {
    const res = await send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      const detail = res.exceptionDetails
      const msg = detail.exception?.description ?? detail.text ?? "Runtime evaluation failed"
      throw new Error(`Browser exception: ${msg}`)
    }
    return res.result?.value
  }

  async function navigate(url) {
    const loadDone = once("Page.loadEventFired", 20_000)
    await send("Page.navigate", { url })
    await loadDone
  }

  async function close() {
    try {
      await send("Browser.close", {}, 3_000)
    } catch {
      // Ignore if already disconnecting
    }
    try {
      ws.close()
    } catch {
      // Ignore
    }
    if (proc.exitCode === null) {
      proc.kill("SIGTERM")
      const exited = await Promise.race([
        exitPromise.then(() => true),
        new Promise((res) => setTimeout(() => res(false), 2_000)),
      ])
      if (!exited && proc.exitCode === null) {
        proc.kill("SIGKILL")
        await exitPromise
      }
    }
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // Best effort temp dir cleanup
    }
  }

  await send("Page.enable")
  await send("Runtime.enable")

  return { send, on, once, evaluate, navigate, close, browserVersion: versionInfo.Browser ?? "unknown" }
}

async function waitForHarness(cdp, baseUrl) {
  await cdp.navigate(`${baseUrl}/__cdp_harness__.html`)
  await cdp.evaluate(`(async () => {
    const deadline = performance.now() + 10000
    while (!window.__genuiReady) {
      if (performance.now() > deadline) throw new Error("Timed out waiting for __genuiReady")
      await new Promise((r) => setTimeout(r, 10))
    }
    return true
  })()`)
}

const { server, baseUrl } = await startStaticServer(rootDir)
let cdp
try {
  cdp = await launchChrome(chromeBin)
  const consoleErrors = []
  const pageExceptions = []
  cdp.on("Runtime.exceptionThrown", (params) => {
    pageExceptions.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? "exception")
  })
  cdp.on("Runtime.consoleAPICalled", (params) => {
    if (params.type === "error") {
      consoleErrors.push((params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" "))
    }
  })

  // ==================== Scenario 1: Real browser frame times ====================
  await waitForHarness(cdp, baseUrl)
  const s1Raw = await cdp.evaluate(`(async () => {
    const { apply, renderKeyed, disposeKeyed } = window.__genui
    const mount = document.getElementById("mount")
    mount.replaceChildren()
    const totalFrames = ${frames}
    const warmupFrames = ${warmup}
    const totalUpdates = warmupFrames + totalFrames

    const startEvent = {
      type: "surface.started",
      data: {
        surfaceId: "cdp:perf",
        revision: 0,
        root: {
          children: [
            { id: "title", type: "heading", text: "Real Browser 128-Item Benchmark" },
            { id: "note", type: "field", label: "Delivery note", value: "", placeholder: "Gate code" },
            ...Array.from({ length: 124 }, (_, i) => ({
              id: "item-" + i,
              type: "text",
              text: "Line item " + i,
            })),
            { id: "confirm", type: "button", text: "Confirm order" },
            { id: "price", type: "text", text: "$128.00" },
          ],
        },
      },
    }
    const updateEvents = Array.from({ length: totalUpdates }, (_, i) => ({
      type: "surface.updated",
      data: {
        surfaceId: "cdp:perf",
        baseRevision: i,
        nextRevision: i + 1,
        patch: [
          {
            op: "replace",
            nodeId: "price",
            node: { id: "price", type: "text", text: "$" + (128 - (i % 40) * 0.25).toFixed(2) + " (#" + (i + 1) + ")" },
          },
        ],
      },
    }))

    const drafts = new Map()
    const opts = { drafts }
    let state = apply(undefined, startEvent)
    renderKeyed(mount, state, opts)

    const originalInput = mount.querySelector('input[data-field-input="note"]')
    originalInput.focus()
    originalInput.value = "Gate 4291"
    originalInput.dispatchEvent(new Event("input", { bubbles: true }))
    originalInput.setSelectionRange(2, 6)

    let priceMutations = 0
    let unrelatedMutations = 0
    const unrelatedSamples = []

    function nodeIdOf(node) {
      const el = node.nodeType === 1 ? node : node.parentElement
      const tagged = el?.closest?.("[data-node-id]")
      return tagged ? tagged.getAttribute("data-node-id") : null
    }

    function classify(records) {
      for (const rec of records) {
        if (rec.target === mount) {
          const touched = [...rec.addedNodes, ...rec.removedNodes]
          for (const n of touched) {
            const id = nodeIdOf(n)
            if (id === "price") priceMutations++
            else {
              unrelatedMutations++
              if (unrelatedSamples.length < 5) unrelatedSamples.push({ type: rec.type, id })
            }
          }
          continue
        }
        const id = nodeIdOf(rec.target)
        if (id === "price") priceMutations++
        else {
          unrelatedMutations++
          if (unrelatedSamples.length < 5) unrelatedSamples.push({ type: rec.type, id, attr: rec.attributeName })
        }
      }
    }

    const observer = new MutationObserver(() => {})
    observer.observe(mount, { childList: true, subtree: true, attributes: true, characterData: true })

    const jsUpdateMs = []
    const rafFrameMs = []
    let idx = 0
    let prevTs = null

    await new Promise((resolve) => {
      function tick(ts) {
        if (idx < warmupFrames) {
          state = apply(state, updateEvents[idx])
          renderKeyed(mount, state, opts)
          idx++
          if (idx === warmupFrames) {
            observer.takeRecords()
            prevTs = ts
          }
          requestAnimationFrame(tick)
          return
        }
        if (prevTs !== null) rafFrameMs.push(ts - prevTs)
        prevTs = ts
        const t0 = performance.now()
        state = apply(state, updateEvents[idx])
        renderKeyed(mount, state, opts)
        jsUpdateMs.push(performance.now() - t0)
        classify(observer.takeRecords())
        idx++
        if (idx < totalUpdates) requestAnimationFrame(tick)
        else resolve()
      }
      requestAnimationFrame(tick)
    })

    classify(observer.takeRecords())
    observer.disconnect()

    const currentInput = mount.querySelector('input[data-field-input="note"]')
    const priceEl = mount.querySelector('[data-node-id="price"]')
    const expectedPrice = updateEvents[totalUpdates - 1].data.patch[0].node.text
    const result = {
      crossOriginIsolated: Boolean(window.crossOriginIsolated),
      itemCount: state.items.length,
      warmupFrames,
      measuredFrames: totalFrames,
      jsUpdateMs,
      rafFrameMs,
      priceMutations,
      unrelatedMutations,
      unrelatedSamples,
      sameInputElement: currentInput === originalInput,
      focusPreserved: document.activeElement === originalInput,
      selectionStart: originalInput.selectionStart,
      selectionEnd: originalInput.selectionEnd,
      selectionPreserved: originalInput.selectionStart === 2 && originalInput.selectionEnd === 6,
      draftPreserved: originalInput.value === "Gate 4291" && drafts.get("note") === "Gate 4291",
      finalPriceMatches: priceEl?.textContent === expectedPrice,
    }
    disposeKeyed(mount)
    return result
  })()`)

  assert.equal(s1Raw.itemCount, 128)
  assert.equal(s1Raw.unrelatedMutations, 0, `Expected 0 unrelated mutations, got ${s1Raw.unrelatedMutations}: ${JSON.stringify(s1Raw.unrelatedSamples)}`)
  assert(s1Raw.priceMutations >= frames, `Expected >= ${frames} price mutations, got ${s1Raw.priceMutations}`)
  assert.equal(s1Raw.sameInputElement, true)
  assert.equal(s1Raw.focusPreserved, true)
  assert.equal(s1Raw.selectionPreserved, true, `Selection lost: (${s1Raw.selectionStart}, ${s1Raw.selectionEnd})`)
  assert.equal(s1Raw.draftPreserved, true)
  assert.equal(s1Raw.finalPriceMatches, true)

  const scenario1 = {
    passed: true,
    crossOriginIsolated: s1Raw.crossOriginIsolated,
    itemCount: s1Raw.itemCount,
    warmupFrames: s1Raw.warmupFrames,
    measuredFrames: s1Raw.measuredFrames,
    jsUpdateMs: summarize(s1Raw.jsUpdateMs, "ms"),
    rafFrameMs: summarize(s1Raw.rafFrameMs, "ms"),
    priceMutations: s1Raw.priceMutations,
    unrelatedMutations: s1Raw.unrelatedMutations,
    sameInputElement: s1Raw.sameInputElement,
    focusPreserved: s1Raw.focusPreserved,
    selectionPreserved: s1Raw.selectionPreserved,
    draftPreserved: s1Raw.draftPreserved,
    finalPriceMatches: s1Raw.finalPriceMatches,
  }

  // ==================== Scenario 2: Sorting / Reordering while editing ====================
  await waitForHarness(cdp, baseUrl)
  const scenario2 = await cdp.evaluate(`(() => {
    const { apply, renderKeyed, disposeKeyed } = window.__genui
    const mount = document.getElementById("mount")
    mount.replaceChildren()
    const drafts = new Map()
    const opts = { drafts }

    const start = {
      type: "surface.started",
      data: {
        surfaceId: "cdp:reorder",
        revision: 0,
        root: {
          children: [
            { id: "title", type: "heading", text: "Reorder Test" },
            { id: "price", type: "text", text: "$128.00" },
            { id: "note", type: "field", label: "Delivery note", value: "" },
            { id: "eta", type: "text", text: "Arrives Thu" },
            { id: "confirm", type: "button", text: "Confirm" },
          ],
        },
      },
    }
    let state = apply(undefined, start)
    renderKeyed(mount, state, opts)

    const input = mount.querySelector('input[data-field-input="note"]')
    input.focus()
    input.value = "Keep cursor"
    input.dispatchEvent(new Event("input", { bubbles: true }))
    input.setSelectionRange(2, 5)

    // Move focused field from index 2 -> index 0 in an atomic batch
    state = apply(state, {
      type: "surface.updated",
      data: {
        surfaceId: "cdp:reorder",
        baseRevision: 0,
        nextRevision: 1,
        patch: [
          { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$119.00" } },
          { op: "remove", nodeId: "note" },
          { op: "insert", parentId: "cdp:reorder", index: 0, node: { id: "note", type: "field", label: "Delivery note", value: "" } },
        ],
      },
    })
    renderKeyed(mount, state, opts)

    const move2to0 = {
      domIndex: [...mount.children].findIndex((el) => el.getAttribute("data-node-id") === "note"),
      sameElement: mount.querySelector('input[data-field-input="note"]') === input,
      focusPreserved: document.activeElement === input,
      activeElementTag: document.activeElement?.tagName ?? null,
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd,
      selectionPreserved: document.activeElement === input && input.selectionStart === 2 && input.selectionEnd === 5,
      valuePreserved: input.value === "Keep cursor" && drafts.get("note") === "Keep cursor",
    }

    // Move focused field back from index 0 -> index 3 in an atomic batch
    state = apply(state, {
      type: "surface.updated",
      data: {
        surfaceId: "cdp:reorder",
        baseRevision: 1,
        nextRevision: 2,
        patch: [
          { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$114.50" } },
          { op: "remove", nodeId: "note" },
          { op: "insert", parentId: "cdp:reorder", index: 3, node: { id: "note", type: "field", label: "Delivery note", value: "" } },
        ],
      },
    })
    renderKeyed(mount, state, opts)

    const move0to3 = {
      domIndex: [...mount.children].findIndex((el) => el.getAttribute("data-node-id") === "note"),
      sameElement: mount.querySelector('input[data-field-input="note"]') === input,
      focusPreserved: document.activeElement === input,
      activeElementTag: document.activeElement?.tagName ?? null,
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd,
      selectionPreserved: document.activeElement === input && input.selectionStart === 2 && input.selectionEnd === 5,
      valuePreserved: input.value === "Keep cursor" && drafts.get("note") === "Keep cursor",
    }

    disposeKeyed(mount)
    return { move2to0, move0to3 }
  })()`)

  assert.equal(scenario2.move2to0.domIndex, 0)
  assert.equal(scenario2.move2to0.sameElement, true)
  assert.equal(scenario2.move2to0.valuePreserved, true)
  assert.equal(scenario2.move0to3.domIndex, 3)
  assert.equal(scenario2.move0to3.sameElement, true)
  assert.equal(scenario2.move0to3.valuePreserved, true)
  if (mode === "candidate") {
    assert.equal(scenario2.move2to0.focusPreserved, true, "Candidate lost focus on reorder 2 -> 0")
    assert.equal(scenario2.move2to0.selectionPreserved, true, "Candidate lost selection on reorder 2 -> 0")
    assert.equal(scenario2.move0to3.focusPreserved, true, "Candidate lost focus on reorder 0 -> 3")
    assert.equal(scenario2.move0to3.selectionPreserved, true, "Candidate lost selection on reorder 0 -> 3")
  }
  scenario2.mode = mode
  scenario2.passed =
    mode === "baseline"
      ? true
      : scenario2.move2to0.focusPreserved &&
        scenario2.move2to0.selectionPreserved &&
        scenario2.move0to3.focusPreserved &&
        scenario2.move0to3.selectionPreserved

  // ==================== Scenario 3: Real Chrome IME composition ====================
  await waitForHarness(cdp, baseUrl)
  await cdp.evaluate(`(() => {
    const { apply, renderKeyed } = window.__genui
    const mount = document.getElementById("mount")
    mount.replaceChildren()
    const drafts = new Map()
    const opts = { drafts }
    const start = {
      type: "surface.started",
      data: {
        surfaceId: "cdp:ime",
        revision: 0,
        root: {
          children: [
            { id: "title", type: "heading", text: "IME Composition Test" },
            { id: "price", type: "text", text: "$128.00" },
            { id: "note", type: "field", label: "Delivery note", value: "" },
            { id: "confirm", type: "button", text: "Confirm" },
          ],
        },
      },
    }
    const state = apply(undefined, start)
    renderKeyed(mount, state, opts)
    const input = mount.querySelector('input[data-field-input="note"]')
    const log = []
    for (const evType of ["compositionstart", "compositionupdate", "compositionend", "input"]) {
      input.addEventListener(evType, (e) => {
        log.push({ type: evType, data: e.data ?? null, isComposing: Boolean(e.isComposing), value: input.value })
      })
    }
    input.focus()
    window.__imeCtx = { state, drafts, opts, input, log }
    return document.activeElement === input
  })()`)

  // Step 3a: Start real Chrome IME composition with preedit "nihao"
  await cdp.send("Input.imeSetComposition", { text: "nihao", selectionStart: 5, selectionEnd: 5 })

  // Step 3b: Mid-composition price update + sibling reorder patch
  const imeMid = await cdp.evaluate(`(() => {
    const { apply, renderKeyed } = window.__genui
    const mount = document.getElementById("mount")
    const ctx = window.__imeCtx
    const prePatchValue = ctx.input.value
    const prePatchDraft = ctx.drafts.get("note") ?? null
    const compositionStarted = ctx.log.some((e) => e.type === "compositionstart")

    ctx.state = apply(ctx.state, {
      type: "surface.updated",
      data: {
        surfaceId: "cdp:ime",
        baseRevision: 0,
        nextRevision: 1,
        patch: [
          { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$115.00" } },
          { op: "remove", nodeId: "note" },
          { op: "insert", parentId: "cdp:ime", index: 0, node: { id: "note", type: "field", label: "Delivery note", value: "server-override" } },
        ],
      },
    })
    renderKeyed(mount, ctx.state, ctx.opts)

    return {
      compositionStarted,
      prePatchValue,
      prePatchDraft,
      afterPatchValue: ctx.input.value,
      afterPatchDraft: ctx.drafts.get("note") ?? null,
      domIndexAfterReorder: [...mount.children].findIndex((el) => el.getAttribute("data-node-id") === "note"),
      sameElement: mount.querySelector('input[data-field-input="note"]') === ctx.input,
      focusPreserved: document.activeElement === ctx.input,
      compositionEndedEarly: ctx.log.some((e) => e.type === "compositionend"),
      priceText: mount.querySelector('[data-node-id="price"]')?.textContent ?? null,
    }
  })()`)

  // Step 3c: Commit CJK text via CDP Input.insertText
  await cdp.send("Input.insertText", { text: "你好" })

  const imeEnd = await cdp.evaluate(`(() => {
    const { disposeKeyed } = window.__genui
    const mount = document.getElementById("mount")
    const ctx = window.__imeCtx
    const out = {
      finalInputValue: ctx.input.value,
      finalDraft: ctx.drafts.get("note") ?? null,
      sameElement: mount.querySelector('input[data-field-input="note"]') === ctx.input,
      focusPreserved: document.activeElement === ctx.input,
      compositionEnded: ctx.log.some((e) => e.type === "compositionend"),
      eventCount: ctx.log.length,
      events: ctx.log,
    }
    disposeKeyed(mount)
    delete window.__imeCtx
    return out
  })()`)

  assert.equal(imeMid.compositionStarted, true, "Real Chrome did not fire compositionstart")
  assert.equal(imeMid.domIndexAfterReorder, 0)
  assert.equal(imeMid.priceText, "$115.00")
  if (mode === "candidate") {
    assert.equal(imeMid.focusPreserved, true, "Candidate lost focus during mid-composition reorder")
    assert.equal(imeMid.sameElement, true)
    assert.equal(imeMid.compositionEndedEarly, false, "Composition ended prematurely during mid-composition patch")
    assert.equal(imeMid.afterPatchValue, "nihao", `Preedit clobbered mid-composition: ${imeMid.afterPatchValue}`)
    assert.equal(imeMid.prePatchDraft, null, `Preedit leaked into drafts before commit: ${imeMid.prePatchDraft}`)
    assert.equal(imeEnd.finalInputValue, "你好", `Expected committed CJK text, got ${imeEnd.finalInputValue}`)
    assert.equal(imeEnd.finalDraft, "你好", `Expected committed draft, got ${imeEnd.finalDraft}`)
    assert.equal(imeEnd.focusPreserved, true)
    assert.equal(imeEnd.sameElement, true)
    assert.equal(imeEnd.compositionEnded, true)
  }

  const scenario3 = {
    mode,
    passed:
      mode === "baseline"
        ? true
        : imeMid.focusPreserved &&
          !imeMid.compositionEndedEarly &&
          imeMid.afterPatchValue === "nihao" &&
          imeEnd.finalInputValue === "你好" &&
          imeEnd.finalDraft === "你好" &&
          imeEnd.focusPreserved,
    midComposition: imeMid,
    afterCommit: imeEnd,
  }

  // ==================== Scenario 4: Selectable options update ====================
  await waitForHarness(cdp, baseUrl)
  const scenario4 = await cdp.evaluate(`(() => {
    const { apply, renderKeyed, disposeKeyed } = window.__genui
    const mount = document.getElementById("mount")
    mount.replaceChildren()
    const drafts = new Map()
    const opts = { drafts }

    const start = {
      type: "surface.started",
      data: {
        surfaceId: "cdp:options",
        revision: 0,
        root: {
          children: [
            { id: "price", type: "text", text: "$128.00" },
            {
              id: "shipping",
              type: "field",
              label: "Shipping speed",
              value: "std",
              options: [
                { value: "std", label: "Standard ($0)" },
                { value: "exp", label: "Express ($12)" },
                { value: "ovn", label: "Overnight ($24)" },
              ],
            },
            { id: "confirm", type: "button", text: "Confirm" },
          ],
        },
      },
    }

    let state
    try {
      state = apply(undefined, start)
    } catch (err) {
      return { supported: false, errorCode: err?.code ?? "unknown_error" }
    }

    renderKeyed(mount, state, opts)
    const select = mount.querySelector('[data-node-id="shipping"] select')
    if (!select) {
      disposeKeyed(mount)
      return { supported: false, errorCode: "missing_select_element" }
    }

    select.focus()
    select.value = "exp"
    select.dispatchEvent(new Event("change", { bubbles: true }))
    const draftAfterSelect = drafts.get("shipping")

    state = apply(state, {
      type: "surface.updated",
      data: {
        surfaceId: "cdp:options",
        baseRevision: 0,
        nextRevision: 1,
        patch: [
          { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$118.00" } },
          {
            op: "replace",
            nodeId: "shipping",
            node: {
              id: "shipping",
              type: "field",
              label: "Shipping speed",
              value: "std",
              options: [
                { value: "std", label: "Standard ($0)" },
                { value: "exp", label: "Express ($10 — Promo)" },
                { value: "ovn", label: "Overnight ($24)", disabled: true },
                { value: "pickup", label: "Store Pickup ($0)" },
              ],
            },
          },
        ],
      },
    })
    renderKeyed(mount, state, opts)

    const selectAfter = mount.querySelector('[data-node-id="shipping"] select')
    const optionEls = [...selectAfter.options]
    const expOption = optionEls.find((o) => o.value === "exp")
    const ovnOption = optionEls.find((o) => o.value === "ovn")

    const result = {
      supported: true,
      sameSelectElement: selectAfter === select,
      focusPreserved: document.activeElement === select,
      draftAfterSelect,
      selectedValueAfter: selectAfter.value,
      draftAfterUpdate: drafts.get("shipping"),
      optionCount: optionEls.length,
      updatedExpressLabel: expOption?.textContent ?? null,
      overnightDisabled: Boolean(ovnOption?.disabled),
      priceText: mount.querySelector('[data-node-id="price"]')?.textContent ?? null,
    }
    disposeKeyed(mount)
    return result
  })()`)

  if (mode === "candidate") {
    assert.equal(scenario4.supported, true, `Candidate must support FieldItem.options: ${JSON.stringify(scenario4)}`)
    assert.equal(scenario4.sameSelectElement, true)
    assert.equal(scenario4.focusPreserved, true)
    assert.equal(scenario4.selectedValueAfter, "exp")
    assert.equal(scenario4.draftAfterUpdate, "exp")
    assert.equal(scenario4.optionCount, 4)
    assert.equal(scenario4.updatedExpressLabel, "Express ($10 — Promo)")
    assert.equal(scenario4.overnightDisabled, true)
  }
  scenario4.mode = mode
  scenario4.passed =
    mode === "baseline"
      ? true
      : Boolean(
          scenario4.supported &&
            scenario4.sameSelectElement &&
            scenario4.focusPreserved &&
            scenario4.selectedValueAfter === "exp" &&
            scenario4.draftAfterUpdate === "exp",
        )

  // ==================== Scenario 5: Atomic failed batch rollback ====================
  await waitForHarness(cdp, baseUrl)
  const scenario5 = await cdp.evaluate(`(() => {
    const { apply, renderKeyed, disposeKeyed, SurfaceError } = window.__genui
    const mount = document.getElementById("mount")
    mount.replaceChildren()
    const drafts = new Map()
    const opts = { drafts }

    const start = {
      type: "surface.started",
      data: {
        surfaceId: "cdp:rollback",
        revision: 0,
        root: {
          children: [
            { id: "heading", type: "heading", text: "Checkout" },
            { id: "price", type: "text", text: "Total: $128.00" },
            { id: "delivery-note", type: "field", label: "Delivery note", value: "" },
            { id: "confirm", type: "button", text: "Confirm" },
          ],
        },
      },
    }
    const state = apply(undefined, start)
    renderKeyed(mount, state, opts)

    const input = mount.querySelector('input[data-field-input="delivery-note"]')
    input.focus()
    input.value = "Gate 4291"
    input.dispatchEvent(new Event("input", { bubbles: true }))
    input.setSelectionRange(2, 6)

    const beforeStateJson = JSON.stringify(state)
    const observer = new MutationObserver(() => {})
    observer.observe(mount, { childList: true, subtree: true, attributes: true, characterData: true })

    let errorCode = null
    let isSurfaceError = false
    try {
      apply(state, {
        type: "surface.updated",
        data: {
          surfaceId: "cdp:rollback",
          baseRevision: 0,
          nextRevision: 1,
          patch: [
            { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "Total: $99.00" } },
            { op: "insert", parentId: "cdp:rollback", index: 2, node: { id: "promo", type: "text", text: "Promo" } },
            { op: "remove", nodeId: "missing-promo" },
          ],
        },
      })
    } catch (err) {
      errorCode = err?.code ?? null
      isSurfaceError = err instanceof SurfaceError
    }

    const mutationCount = observer.takeRecords().length
    observer.disconnect()

    const result = {
      isSurfaceError,
      errorCode,
      snapshotUnchanged: JSON.stringify(state) === beforeStateJson,
      mutationCount,
      focusPreserved: document.activeElement === input,
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd,
      selectionPreserved: input.selectionStart === 2 && input.selectionEnd === 6,
      draftPreserved: input.value === "Gate 4291" && drafts.get("delivery-note") === "Gate 4291",
      priceText: mount.querySelector('[data-node-id="price"]')?.textContent ?? null,
    }
    disposeKeyed(mount)
    return result
  })()`)

  assert.equal(scenario5.isSurfaceError, true)
  assert.equal(scenario5.errorCode, "unknown_node")
  assert.equal(scenario5.snapshotUnchanged, true)
  assert.equal(scenario5.mutationCount, 0)
  assert.equal(scenario5.focusPreserved, true)
  assert.equal(scenario5.selectionPreserved, true)
  assert.equal(scenario5.draftPreserved, true)
  assert.equal(scenario5.priceText, "Total: $128.00")
  scenario5.passed = true

  // ==================== Scenario 6: XSS / Script non-execution ====================
  await waitForHarness(cdp, baseUrl)
  const scenario6 = await cdp.evaluate(`(async () => {
    const { renderKeyed, disposeKeyed } = window.__genui
    const mount = document.getElementById("mount")
    mount.replaceChildren()
    delete window.__xss

    const scriptPayload = '<script>window.__xss=1<\\/script>'
    const imgPayload = '<img src=x onerror="window.__xss=1">'
    const combinedPayload = scriptPayload + imgPayload

    const state = {
      id: "cdp:xss",
      revision: 0,
      status: "streaming",
      items: [
        { id: "xss-text", type: "text", text: scriptPayload },
        { id: "xss-field", type: "field", label: imgPayload, value: combinedPayload },
        { id: "xss-unknown", type: "untrusted_widget", text: combinedPayload },
      ],
    }

    renderKeyed(mount, state, { drafts: new Map() })
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

    const unknownEl = mount.querySelector('[data-node-id="xss-unknown"]')
    const textEl = mount.querySelector('[data-node-id="xss-text"]')
    const dangerousElements = mount.querySelectorAll("script, img, iframe, svg").length

    const result = {
      xssExecuted: window.__xss !== undefined,
      dangerousElements,
      textRenderedLiterally: textEl?.textContent === scriptPayload,
      unknownRenderedLiterally: unknownEl?.textContent === combinedPayload,
      unknownNodeTypeAttr: unknownEl?.getAttribute("data-node-type") ?? null,
    }
    disposeKeyed(mount)
    return result
  })()`)

  assert.equal(scenario6.xssExecuted, false)
  assert.equal(scenario6.dangerousElements, 0)
  assert.equal(scenario6.textRenderedLiterally, true)
  assert.equal(scenario6.unknownRenderedLiterally, true)
  assert.equal(scenario6.unknownNodeTypeAttr, "fallback")
  scenario6.passed = true

  // ==================== Scenario 7: Real Chrome replay.html smoke test ====================
  const errorsBeforeReplay = consoleErrors.length + pageExceptions.length
  await cdp.navigate(`${baseUrl}/replay.html`)
  const scenario7 = await cdp.evaluate(`(async () => {
    const deadline = performance.now() + 10000
    while (document.querySelector(".controls")?.inert) {
      if (performance.now() > deadline) throw new Error("Timed out waiting for replay.html to initialize")
      await new Promise((r) => setTimeout(r, 15))
    }

    const unavailableVisible = !document.querySelector("#unavailable").hidden
    document.querySelector("#verify-reconnect").click()
    const reconnect = JSON.parse(document.querySelector("#reconnect-output").textContent)

    let failedBatchResult = null
    let terminalDisableCheck = null
    let failedStep0Check = null
    let conflictStep2Reconnect = null
    let staleResetCheck = null

    const failedBtn = document.querySelector("#try-failed-batch")
    const select = document.querySelector("#scenario-select")
    const nextBtn = document.querySelector("#next")
    const sliderEl = document.querySelector("#slider")
    const obsEl = document.querySelector("#observability-output")
    const reconnectEl = document.querySelector("#reconnect-output")
    const actionLogEl = document.querySelector("#action-log")

    function setStep(targetStep) {
      sliderEl.value = String(targetStep)
      sliderEl.dispatchEvent(new Event("input", { bubbles: true }))
    }

    if (failedBtn) {
      const enabledOnStreaming = !failedBtn.disabled
      const input = document.querySelector('#surface input[data-field-input="delivery-note"]')
      input.focus()
      input.value = "Suite 9B"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      failedBtn.click()
      const logText = actionLogEl.textContent
      const obsAfterFail = obsEl ? JSON.parse(obsEl.textContent) : null
      failedBatchResult = {
        enabledOnStreaming,
        logText,
        hasUnknownNode: logText.includes("unknown_node"),
        snapshotUnchanged: logText.includes("snapshot unchanged: true"),
        draftIntact: logText.includes("draft intact: true"),
        focusIntact: logText.includes("focus intact: true"),
        observability: obsAfterFail,
      }

      // Navigating steps must clear stale reconnect output and transient manual rejection.
      nextBtn.click()
      const obsAfterNav = obsEl ? JSON.parse(obsEl.textContent) : null
      staleResetCheck = {
        reconnectResetOnStepNav: !reconnectEl.textContent.trim().startsWith("{"),
        rejectionClearedOnStepNav: obsAfterNav?.rejectionCategory === null,
      }

      // Step to terminal completed state -> #try-failed-batch must be disabled.
      setStep(Number(sliderEl.max))
      const completedStatus = document.querySelector("#status-badge").textContent
      const disabledOnCompleted = failedBtn.disabled

      terminalDisableCheck = { completedStatus, disabledOnCompleted, failedStatus: null, disabledOnFailed: null }
    }

    let scenariosTested = []
    if (select) {
      // Check "failed" scenario: step 0 must NOT leak future surface_failed, and terminal step disables #try-failed-batch.
      select.value = "failed"
      select.dispatchEvent(new Event("change", { bubbles: true }))
      const actionLogClearedOnSwitch = actionLogEl.textContent === ""
      const reconnectResetOnSwitch = !reconnectEl.textContent.trim().startsWith("{")
      const failedStep0Obs = obsEl ? JSON.parse(obsEl.textContent) : null
      const failedStep0Enabled = failedBtn ? !failedBtn.disabled : null
      setStep(Number(sliderEl.max))
      const failedTerminalStatus = document.querySelector("#status-badge").textContent
      const failedTerminalObs = obsEl ? JSON.parse(obsEl.textContent) : null
      const disabledOnFailed = failedBtn ? failedBtn.disabled : null
      if (terminalDisableCheck) {
        terminalDisableCheck.failedStatus = failedTerminalStatus
        terminalDisableCheck.disabledOnFailed = disabledOnFailed
      }
      failedStep0Check = {
        actionLogClearedOnSwitch,
        reconnectResetOnSwitch,
        step0Status: failedStep0Obs?.status ?? null,
        step0ResyncReason: failedStep0Obs?.resyncReason ?? null,
        step0FailedBatchEnabled: failedStep0Enabled,
        terminalResyncReason: failedTerminalObs?.resyncReason ?? null,
      }

      // Check "conflict-resync" scenario: reconnect from step 2 (resynced snapshot) must yield identicalFinalState === true!
      select.value = "conflict-resync"
      select.dispatchEvent(new Event("change", { bubbles: true }))
      const conflictReconnects = []
      const maxStep = Number(sliderEl.max)
      for (let s = 0; s <= maxStep; s++) {
        setStep(s)
        document.querySelector("#verify-reconnect").click()
        conflictReconnects.push(JSON.parse(reconnectEl.textContent))
      }
      conflictStep2Reconnect = {
        stepCount: maxStep + 1,
        step2: conflictReconnects[2] ?? null,
        allIdentical: conflictReconnects.every((r) => r.identicalFinalState === true),
      }

      for (const value of ["reorder-options", "conflict-resync", "failed", "checkout"]) {
        select.value = value
        select.dispatchEvent(new Event("change", { bubbles: true }))
        scenariosTested.push({
          scenario: value,
          status: document.querySelector("#status-badge").textContent,
          stepLabel: document.querySelector("#step-label").textContent,
          hasSelectControl: Boolean(document.querySelector("#surface select")),
        })
      }
    }

    return {
      unavailableVisible,
      identicalFinalState: reconnect.identicalFinalState,
      reconnect,
      failedBatchResult,
      staleResetCheck,
      terminalDisableCheck,
      failedStep0Check,
      conflictStep2Reconnect,
      scenariosTested,
    }
  })()`)

  const replayErrors = consoleErrors.length + pageExceptions.length - errorsBeforeReplay
  assert.equal(scenario7.unavailableVisible, false)
  assert.equal(scenario7.identicalFinalState, true)
  assert.equal(replayErrors, 0, `replay.html produced errors: ${JSON.stringify({ consoleErrors, pageExceptions })}`)
  if (scenario7.failedBatchResult) {
    assert.equal(scenario7.failedBatchResult.enabledOnStreaming, true)
    assert.equal(scenario7.failedBatchResult.hasUnknownNode, true)
    assert.equal(scenario7.failedBatchResult.snapshotUnchanged, true)
    assert.equal(scenario7.failedBatchResult.draftIntact, true)
    assert.equal(scenario7.failedBatchResult.focusIntact, true)
    assert.equal(scenario7.failedBatchResult.observability?.rejectionCategory, "unknown_node")
  }
  if (scenario7.staleResetCheck) {
    assert.equal(scenario7.staleResetCheck.reconnectResetOnStepNav, true)
    assert.equal(scenario7.staleResetCheck.rejectionClearedOnStepNav, true)
  }
  if (scenario7.terminalDisableCheck) {
    assert.equal(scenario7.terminalDisableCheck.completedStatus, "completed")
    assert.equal(scenario7.terminalDisableCheck.disabledOnCompleted, true)
    assert.equal(scenario7.terminalDisableCheck.failedStatus, "failed")
    assert.equal(scenario7.terminalDisableCheck.disabledOnFailed, true)
  }
  if (scenario7.failedStep0Check) {
    assert.equal(scenario7.failedStep0Check.actionLogClearedOnSwitch, true)
    assert.equal(scenario7.failedStep0Check.reconnectResetOnSwitch, true)
    assert.equal(scenario7.failedStep0Check.step0Status, "streaming")
    assert.equal(scenario7.failedStep0Check.step0ResyncReason, null, "Step 0 of failed scenario leaked future surface_failed")
    assert.equal(scenario7.failedStep0Check.step0FailedBatchEnabled, true)
    assert.equal(scenario7.failedStep0Check.terminalResyncReason, "surface_failed")
  }
  if (scenario7.conflictStep2Reconnect) {
    assert.equal(scenario7.conflictStep2Reconnect.step2?.reconnectedFromStep, 2)
    assert.equal(scenario7.conflictStep2Reconnect.step2?.identicalFinalState, true)
    assert.equal(scenario7.conflictStep2Reconnect.allIdentical, true)
  }
  if (mode === "candidate" && scenario7.scenariosTested.length) {
    const reorder = scenario7.scenariosTested.find((s) => s.scenario === "reorder-options")
    assert.equal(reorder?.hasSelectControl, true, "Expected <select> control in reorder-options scenario")
  }
  scenario7.consoleErrors = consoleErrors.length
  scenario7.pageExceptions = pageExceptions.length
  scenario7.passed = true

  assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${JSON.stringify(consoleErrors)}`)
  assert.equal(pageExceptions.length, 0, `Unexpected page exceptions: ${JSON.stringify(pageExceptions)}`)

  const report = {
    meta: {
      nodeVersion: process.version,
      browserVersion: cdp.browserVersion,
      rootDir,
      mode,
      frames,
      warmup,
      timestamp: new Date().toISOString(),
    },
    scenarios: {
      s1_frameTimes128Items: scenario1,
      s2_reorderWhileEditing: scenario2,
      s3_imeComposition: scenario3,
      s4_selectableOptions: scenario4,
      s5_atomicFailedBatchRollback: scenario5,
      s6_xssNonExecution: scenario6,
      s7_replayHtmlSmoke: scenario7,
    },
  }

  console.log(`=== Real Chrome CDP Verification (${mode}) ===`)
  console.log(`Chrome: ${report.meta.browserVersion} | Root: ${rootDir}`)
  console.log(
    `1. 128-item rAF (${frames} frames, ${warmup} warmup): ` +
      `JS P50=${scenario1.jsUpdateMs.median}ms P95=${scenario1.jsUpdateMs.p95}ms | ` +
      `rAF P50=${scenario1.rafFrameMs.median}ms P95=${scenario1.rafFrameMs.p95}ms | ` +
      `unrelatedMutations=${scenario1.unrelatedMutations}, focus=${scenario1.focusPreserved}, sel=(2,6):${scenario1.selectionPreserved}`,
  )
  console.log(
    `2. Reorder while editing: ` +
      `2->0 focus=${scenario2.move2to0.focusPreserved} sel=(${scenario2.move2to0.selectionStart},${scenario2.move2to0.selectionEnd}) | ` +
      `0->3 focus=${scenario2.move0to3.focusPreserved} sel=(${scenario2.move0to3.selectionStart},${scenario2.move0to3.selectionEnd})`,
  )
  console.log(
    `3. Real Chrome IME: ` +
      `midFocus=${scenario3.midComposition.focusPreserved} preedit=${JSON.stringify(scenario3.midComposition.afterPatchValue)} ` +
      `endedEarly=${scenario3.midComposition.compositionEndedEarly} | ` +
      `finalVal=${JSON.stringify(scenario3.afterCommit.finalInputValue)} finalDraft=${JSON.stringify(scenario3.afterCommit.finalDraft)}`,
  )
  console.log(
    `4. Selectable options: supported=${scenario4.supported}` +
      (scenario4.supported
        ? ` focus=${scenario4.focusPreserved} val=${scenario4.selectedValueAfter} options=${scenario4.optionCount}`
        : ` (${scenario4.errorCode})`),
  )
  console.log(
    `5. Atomic failed batch rollback: code=${scenario5.errorCode} mutations=${scenario5.mutationCount} ` +
      `focus=${scenario5.focusPreserved} sel=(2,6):${scenario5.selectionPreserved}`,
  )
  console.log(
    `6. XSS non-execution: xssExecuted=${scenario6.xssExecuted} dangerousElements=${scenario6.dangerousElements} ` +
      `unknownFallback=${scenario6.unknownRenderedLiterally}`,
  )
  console.log(
    `7. replay.html smoke: identicalFinalState=${scenario7.identicalFinalState} ` +
      `consoleErrors=${scenario7.consoleErrors} pageExceptions=${scenario7.pageExceptions}`,
  )

  if (cli.json) {
    const outPath = resolve(cli.json)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8")
    console.log(`JSON report written to ${outPath}`)
  }
} finally {
  if (cdp) await cdp.close()
  await new Promise((res) => server.close(res))
}
