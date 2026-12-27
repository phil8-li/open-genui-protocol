import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createSyntheticDom } from "../fixtures/dom.mjs"
import {
  GENUI_THEME_CSS,
  GENUI_THEME_TOKENS,
  createThemeCss,
  getSandboxThemeCss,
  installGenUITheme,
  themeTokens,
} from "../dist/theme.js"
import {
  PRIMITIVE_TYPES,
  disposePrimitive,
  isPrimitiveType,
  pressPrimitive,
  renderPrimitive,
  revealPrimitive,
  syncPrimitive,
  updatePrimitive,
} from "../dist/dom-primitives.js"
import { SANDBOX_TOKENS } from "../dist/sandbox-css.js"
import { createNativeAdapter, describeSurface } from "../dist/native-adapter.js"
import { createSurfaceSession } from "../dist/surface.js"

// ---------------------------------------------------------------- helpers

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.722 * 0 + 0.0722 * b
}

function calcContrast(fg, bg) {
  const l1 = luminance(fg)
  const l2 = luminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function collectText(el) {
  if (!el) return ""
  let out = el.textContent || ""
  if (el.children && el.children.length > 0) {
    out = ""
    for (const ch of el.children) out += collectText(ch)
    if (!out) out = el.textContent || ""
  }
  return out
}

function findAll(el, pred, out = []) {
  if (!el) return out
  if (pred(el)) out.push(el)
  for (const ch of el.children ?? []) findAll(ch, pred, out)
  return out
}

function makeFakeView(nodes, tree = {}, infoOverrides = {}) {
  const nodeMap = new Map(Object.entries(nodes))
  const parentMap = new Map()
  for (const [pid, kids] of Object.entries(tree)) {
    for (const cid of kids) parentMap.set(cid, pid)
  }
  const view = {
    id: "surf",
    get size() { return nodeMap.size },
    info: () => ({
      id: "surf",
      epoch: null,
      revision: 1,
      status: "completed",
      waiting: "no",
      missing: [],
      ...infoOverrides,
    }),
    getNode: (id) => nodeMap.get(id),
    getChildIds: (id) => tree[id] ?? [],
    getParentId: (id) => parentMap.get(id),
    getNextId: (id) => {
      const pid = parentMap.get(id)
      const kids = pid ? tree[pid] ?? [] : []
      const idx = kids.indexOf(id)
      return idx >= 0 && idx + 1 < kids.length ? kids[idx + 1] : undefined
    },
    getData: () => undefined,
    snapshot: () => ({ children: [] }),
    inputs: () => [],
    setInput: () => true,
    clearInput: () => true,
    resolveConflict: () => true,
    act: () => ({ ok: false, code: "no_action", message: "none" }),
  }
  return { view, nodeMap, parentMap }
}

function makeTools(doc, view, nodeId, overrides = {}) {
  const inputs = []
  let acts = 0
  const refreshed = []
  const listeners = []
  const descCalls = { sync: 0, reveal: 0, press: 0, dispose: 0 }
  const tools = {
    document: doc,
    view,
    id: (part) => `test-${nodeId}-${part}`,
    setInput: (value) => {
      inputs.push(value)
      return overrides.setInput ? overrides.setInput(value) : true
    },
    act: () => {
      acts += 1
      return overrides.act ? overrides.act() : { ok: true, action: { id: "a1", name: "local", status: "succeeded", attempt: 1, surfaceId: "surf", epoch: null, nodeId, args: {}, revision: 1, createdAt: 0 } }
    },
    listen: (target, type, run) => {
      target.addEventListener(type, run)
      listeners.push([target, type, run])
    },
    described: () => ({
      sync: () => { descCalls.sync += 1 },
      reveal: () => { descCalls.reveal += 1 },
      press: () => { descCalls.press += 1 },
      dispose: () => { descCalls.dispose += 1 },
    }),
    refresh: (id) => {
      refreshed.push(id)
      overrides.onRefresh?.(id)
    },
    allowSandbox: overrides.allowSandbox === true,
  }
  const cleanup = () => {
    for (const [t, type, fn] of listeners) t.removeEventListener(type, fn)
    listeners.length = 0
  }
  return { tools, inputs, getActs: () => acts, refreshed, descCalls, cleanup }
}

// ---------------------------------------------------------------- 1. Theme & WCAG AA

test("themeTokens meet WCAG AA contrast across light and dark modes", () => {
  assert.equal(themeTokens, GENUI_THEME_TOKENS)
  assert.ok(Object.isFrozen(themeTokens))
  assert.ok(Object.isFrozen(themeTokens.light))
  assert.ok(Object.isFrozen(themeTokens.dark))
  assert.ok(Object.isFrozen(themeTokens.shared))

  for (const mode of ["light", "dark"]) {
    const t = themeTokens[mode]
    for (const bg of ["--genui-surface", "--genui-sunken"]) {
      for (const fg of [
        "--genui-ink",
        "--genui-ink-soft",
        "--genui-accent",
        "--genui-positive",
        "--genui-negative",
        "--genui-warning",
        "--genui-info",
      ]) {
        const ratio = calcContrast(t[fg], t[bg])
        assert.ok(ratio >= 4.5, `${mode} ${fg} on ${bg} expected >= 4.5, got ${ratio.toFixed(2)}`)
      }
      const ctrl = calcContrast(t["--genui-control"], t[bg])
      assert.ok(ctrl >= 3.0, `${mode} --genui-control on ${bg} expected >= 3.0, got ${ctrl.toFixed(2)}`)
    }
    assert.ok(calcContrast(t["--genui-on-accent"], t["--genui-accent"]) >= 4.5)
    assert.ok(calcContrast(t["--genui-accent"], t["--genui-accent-soft"]) >= 4.5)
    assert.ok(calcContrast(t["--genui-positive"], t["--genui-positive-soft"]) >= 4.5)
    assert.ok(calcContrast(t["--genui-negative"], t["--genui-negative-soft"]) >= 4.5)
    assert.ok(calcContrast(t["--genui-warning"], t["--genui-warning-soft"]) >= 4.5)
    assert.ok(calcContrast(t["--genui-info"], t["--genui-info-soft"]) >= 4.5)
  }
})

test("GENUI_THEME_CSS enforces zero specificity, cascade order, and banned patterns", () => {
  const css = GENUI_THEME_CSS
  assert.ok(!css.includes("!important"), "must not use !important")
  assert.ok(!/transition\s*:\s*all\b/i.test(css), "must not use transition: all")
  assert.ok(!/\b100v[hw]\b/i.test(css), "must not use 100vh or 100vw")
  assert.ok(!/url\s*\(/i.test(css), "must not include url()")
  assert.ok(!/@font-face/i.test(css), "must not load web fonts")

  // Cascade order: base light -> prefers-color-scheme:dark -> data-theme="light" -> data-theme="dark"/.dark
  const iBase = css.indexOf(":where([data-surface-id]){")
  const iMediaDark = css.indexOf("@media (prefers-color-scheme:dark)")
  const iThemeLight = css.indexOf('[data-theme="light"]')
  const iThemeDark = css.indexOf('[data-theme="dark"]')
  assert.ok(iBase >= 0 && iMediaDark > iBase && iThemeLight > iMediaDark && iThemeDark > iThemeLight)

  // Every selector line starts with :where([data-surface-id]) or :where([data-node-type= or @media/@container
  for (const line of css.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    assert.ok(
      trimmed.startsWith(":where([data-surface-id]") ||
        trimmed.startsWith(':where([data-node-type="') ||
        trimmed.startsWith("@media ") ||
        trimmed.startsWith("@container "),
      `Unexpected CSS rule start: ${trimmed.slice(0, 60)}`,
    )
  }

  // All 25 components styled
  const all25 = [
    "group", "heading", "text", "notice", "button", "field", "checkbox", "disclosure", "progress",
    "table", "row", "chart", "asset", ...PRIMITIVE_TYPES,
  ]
  for (const name of all25) {
    assert.ok(css.includes(`[data-node-type="${name}"]`), `Missing theme rules for ${name}`)
  }

  // Reduced motion, fine-pointer hover, forced-colors, container query
  assert.ok(css.includes("@media (prefers-reduced-motion:reduce)"))
  assert.ok(css.includes("@media (hover:hover) and (pointer:fine)"))
  assert.ok(css.includes("@media (forced-colors:active)"))
  assert.ok(css.includes("@container (max-width:440px)"))
})

test("createThemeCss and getSandboxThemeCss sanitize overrides (RT-21)", () => {
  const custom = createThemeCss({
    light: {
      "--genui-accent": "#1d4ed8",
      "--genui-ink": "red}</style><script>alert(1)</script>",
    },
  })
  assert.ok(custom.includes("--genui-accent:#1d4ed8;"))
  assert.ok(!custom.includes("<script>"))
  assert.ok(custom.includes(`--genui-ink:${themeTokens.light["--genui-ink"]};`))

  // RT-21: unsafe token value and unknown token name are omitted from sandbox CSS
  const sandboxCss = getSandboxThemeCss({
    "--genui-accent": "red}</style><script>alert(1)</script>",
    "--genui-surface": "#fafafa",
    "--evil-token": "blue",
  })
  assert.ok(sandboxCss.includes("--genui-surface:#fafafa;"))
  assert.ok(!sandboxCss.includes("<script>"))
  assert.ok(!sandboxCss.includes("--genui-accent:"))
  assert.ok(!sandboxCss.includes("--evil-token"))
  // The space around the content stands on one element only, or it counts twice.
  assert.equal(sandboxCss.match(/padding/g).length, 1)
  assert.match(sandboxCss, /}body\{margin:0;padding:/)
})

test("the fallbacks of a sandbox are the light tokens of the theme", () => {
  const known = { ...themeTokens.shared, ...themeTokens.light }
  for (const [name, value] of SANDBOX_TOKENS) assert.equal(value, known[name], name)
})

test("installGenUITheme is ref-counted, sets nonce, and cleans up idempotently", () => {
  const { doc, root } = createSyntheticDom()
  doc.head = root

  const off1 = installGenUITheme(doc, { nonce: "sec-123" })
  assert.equal(root.children.length, 1)
  const styleEl = root.children[0]
  assert.equal(styleEl.tagName, "STYLE")
  assert.equal(styleEl.getAttribute("nonce"), "sec-123")
  assert.equal(styleEl.getAttribute("data-genui-theme"), "true")
  assert.equal(styleEl.textContent, GENUI_THEME_CSS)

  // Second install increments count without adding duplicate <style>
  const off2 = installGenUITheme(doc)
  assert.equal(root.children.length, 1)

  // Calling off1 twice only decrements once
  off1()
  off1()
  assert.equal(root.children.length, 1)

  off2()
  assert.equal(root.children.length, 0)
})

// ---------------------------------------------------------------- 2. Hygiene & zero innerHTML

test("source files have zero innerHTML, zero eval, and zero forbidden terms", () => {
  const forbidden = [
    "phils-" + "design-skills", "phils-" + "video-skills", "jet" + "ski", "cloud" + "code",
    "design" + " layer", "as" + "tra", "mid" + "day", "g" + "m-", "google" + "3", "/" + "home/", "/" + "users/",
  ]
  for (const rel of ["src/sandbox-css.ts", "src/theme.ts", "src/dom-primitives.ts", "src/native-adapter.ts"]) {
    const body = readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")
    assert.ok(!/\binnerHTML\b/.test(body), `${rel}: innerHTML found`)
    assert.ok(!/\beval\s*\(/.test(body), `${rel}: eval() found`)
    assert.ok(!/\bnew\s+Function\b/.test(body), `${rel}: new Function found`)
    const lower = body.toLowerCase()
    for (const term of forbidden) {
      assert.ok(!lower.includes(term), `${rel}: forbidden term ${term}`)
    }
  }
})

// ---------------------------------------------------------------- 3. Primitives

test("card, metric, and badge render cleanly with zero props and escape markup (RT-03)", () => {
  const { doc } = createSyntheticDom()
  const { view } = makeFakeView({})

  assert.equal(isPrimitiveType("card"), true)
  assert.equal(isPrimitiveType("field"), false)
  assert.equal(renderPrimitive({ id: "x", type: "unknown", props: {} }, makeTools(doc, view, "x").tools), null)

  // card: zero props, then updated with title/subtitle/footer/tone keeping same element & slot
  const cardNode = { id: "c1", type: "card", props: {} }
  const cardInst = renderPrimitive(cardNode, makeTools(doc, view, "c1").tools)
  assert.ok(cardInst && cardInst.slot)
  assert.equal(cardInst.element.getAttribute("data-tone"), "neutral")
  assert.equal(cardInst.element.getAttribute("aria-labelledby"), null)
  const origEl = cardInst.element
  const origSlot = cardInst.slot

  updatePrimitive(cardInst, {
    id: "c1",
    type: "card",
    props: { title: "<b>Plan</b>", subtitle: "Updated", footer: "Footnote", tone: "positive" },
  })
  assert.equal(cardInst.element, origEl)
  assert.equal(cardInst.slot, origSlot)
  assert.equal(cardInst.element.getAttribute("data-tone"), "positive")
  assert.equal(cardInst.element.getAttribute("aria-labelledby"), "test-c1-title")
  assert.ok(collectText(cardInst.element).includes("<b>Plan</b>"))

  // metric (RT-03)
  const metricInst = renderPrimitive(
    { id: "m1", type: "metric", props: { label: "<img onerror=1>", value: 42.5, unit: "USD", delta: "+12%", tone: "positive" } },
    makeTools(doc, view, "m1").tools,
  )
  assert.equal(metricInst.element.getAttribute("data-tone"), "positive")
  assert.equal(findAll(metricInst.element, (e) => e.tagName === "IMG").length, 0)
  assert.ok(collectText(metricInst.element).includes("<img onerror=1>"))
  assert.ok(collectText(metricInst.element).includes("42.5"))
  assert.ok(collectText(metricInst.element).includes("+12%"))

  // badge (RT-03)
  const badgeInst = renderPrimitive(
    { id: "b1", type: "badge", props: { text: "<script>x</script>", tone: "info" } },
    makeTools(doc, view, "b1").tools,
  )
  assert.equal(badgeInst.element.getAttribute("data-tone"), "info")
  assert.equal(badgeInst.element.textContent, "<script>x</script>")
  assert.equal(badgeInst.element.children.length, 0)
})

test("tabs and tab support keyboard navigation, RTL, hidden inner panels, and focus preservation", () => {
  const { doc, root } = createSyntheticDom()
  const nodes = {
    t0: { id: "t0", type: "tabs", props: { label: "Drafts", selected: "missing" }, input: { value: "missing", source: "server" } },
    a: { id: "a", type: "tab", props: { label: "Original", value: "orig" } },
    b: { id: "b", type: "tab", props: { label: "<b>Revised</b>", value: "rev" } },
  }
  const tree = { surf: ["t0"], t0: ["a", "b"] }
  const { view, nodeMap } = makeFakeView(nodes, tree)
  const instances = new Map()
  const refresh = (id) => {
    const inst = instances.get(id)
    const n = view.getNode(id)
    if (inst && n) updatePrimitive(inst, n)
  }

  const tabsTools = makeTools(doc, view, "t0", {
    onRefresh: refresh,
    setInput: (val) => {
      nodeMap.set("t0", { ...nodeMap.get("t0"), input: { value: val, source: "user" } })
      updatePrimitive(instances.get("t0"), nodeMap.get("t0"))
      return true
    },
  })
  const tabsInst = renderPrimitive(nodes.t0, tabsTools.tools)
  instances.set("t0", tabsInst)
  root.appendChild(tabsInst.element)

  const tabA = renderPrimitive(nodes.a, makeTools(doc, view, "a", { onRefresh: refresh }).tools)
  const tabB = renderPrimitive(nodes.b, makeTools(doc, view, "b", { onRefresh: refresh }).tools)
  instances.set("a", tabA)
  instances.set("b", tabB)
  tabsInst.slot.appendChild(tabA.element)
  tabsInst.slot.appendChild(tabB.element)
  syncPrimitive(tabA)
  syncPrimitive(tabB)

  // Missing selection falls back to first tab
  const btns = findAll(tabsInst.element, (e) => e.getAttribute("role") === "tab")
  assert.equal(btns.length, 2)
  assert.equal(btns[0].getAttribute("aria-selected"), "true")
  assert.equal(btns[0].getAttribute("tabindex"), "0")
  assert.equal(btns[1].getAttribute("aria-selected"), "false")
  assert.equal(btns[1].getAttribute("tabindex"), "-1")
  assert.equal(btns[1].textContent, "<b>Revised</b>") // RT-03

  // Inner slot hides inactive tab while outer element stays untouched
  assert.equal(tabA.element.getAttribute("hidden"), null)
  assert.equal(tabA.slot.getAttribute("hidden"), null)
  assert.equal(tabB.element.getAttribute("hidden"), null)
  assert.equal(tabB.slot.getAttribute("hidden"), "")
  assert.equal(btns[0].getAttribute("aria-controls"), tabA.slot.getAttribute("id"))
  assert.equal(tabA.slot.getAttribute("aria-labelledby"), btns[0].getAttribute("id"))

  // ArrowRight selects tab B and moves focus
  btns[0].focus()
  const tablist = findAll(tabsInst.element, (e) => e.getAttribute("role") === "tablist")[0]
  tablist.dispatchEvent("keydown", { key: "ArrowRight", target: btns[0], preventDefault() {} })
  assert.deepEqual(tabsTools.inputs, ["rev"])
  assert.equal(doc.activeElement, btns[1])
  assert.equal(tabA.slot.getAttribute("hidden"), "")
  assert.equal(tabB.slot.getAttribute("hidden"), null)

  // Streaming label update reuses exact button element and preserves focus!
  nodeMap.set("b", { id: "b", type: "tab", props: { label: "Revised v2", value: "rev" } })
  updatePrimitive(tabB, nodeMap.get("b"))
  const btnsAfter = findAll(tabsInst.element, (e) => e.getAttribute("role") === "tab")
  assert.equal(btnsAfter[1], btns[1])
  assert.equal(doc.activeElement, btns[1])
  assert.equal(btns[1].textContent, "Revised v2")

  // Removing tab B calls refresh on parent tabs
  tree.t0 = ["a"]
  nodeMap.delete("b")
  disposePrimitive(tabB)
  assert.equal(findAll(tabsInst.element, (e) => e.getAttribute("role") === "tab").length, 1)
  tabsTools.cleanup()
})

test("slider defers producer updates during active drag and acts on change", () => {
  const { doc, root } = createSyntheticDom()
  const initNode = {
    id: "s1",
    type: "slider",
    props: { label: "Exposure", value: 20, min: 0, max: 120, step: 5, unit: "min" },
    input: { value: "20", source: "server" },
    action: { name: "local", state: "ready" },
  }
  const { view, nodeMap } = makeFakeView({ s1: initNode })
  const t = makeTools(doc, view, "s1")
  const inst = renderPrimitive(initNode, t.tools)
  root.appendChild(inst.element)

  const inp = findAll(inst.element, (e) => e.tagName === "INPUT")[0]
  const out = findAll(inst.element, (e) => e.tagName === "OUTPUT")[0]
  assert.equal(inp.value, "20")
  assert.equal(out.textContent, "20 min")
  assert.equal(inp.getAttribute("aria-valuetext"), "20 min")

  // Start dragging
  inp.dispatchEvent("pointerdown")
  inp.value = "45"
  inp.dispatchEvent("input")
  assert.deepEqual(t.inputs, ["45"])
  assert.equal(t.getActs(), 0)
  assert.equal(out.textContent, "45 min")

  // Producer sends a late streaming update while pointer is down -> MUST NOT overwrite!
  const lateNode = { ...initNode, props: { ...initNode.props, max: 180 }, input: { value: "10", source: "server" } }
  nodeMap.set("s1", lateNode)
  updatePrimitive(inst, lateNode)
  assert.equal(inp.value, "45")
  assert.equal(inp.getAttribute("max"), "120")

  // On release / change, deferred update flushes and act() fires
  nodeMap.set("s1", { ...lateNode, input: { value: "45", source: "user" } })
  inp.dispatchEvent("change")
  assert.equal(t.getActs(), 1)
  assert.equal(inp.getAttribute("max"), "180")
  assert.equal(inp.value, "45")

  // Degraded slider without input is disabled
  updatePrimitive(inst, { id: "s1", type: "slider", props: { label: "Exposure", value: 10 } })
  assert.equal(inp.disabled, true)
  revealPrimitive(inst)
  pressPrimitive(inst)
  disposePrimitive(inst)
  assert.equal(t.descCalls.reveal, 1)
  assert.equal(t.descCalls.press, 1)
  assert.equal(t.descCalls.dispose, 1)
  t.cleanup()
})

test("stepper handles bounds, decimal precision, keyboard arrows, and focus preservation", () => {
  const { doc, root } = createSyntheticDom()
  const node = {
    id: "st1",
    type: "stepper",
    props: { label: "Batch", value: 0.1, min: 0, max: 0.3, step: 0.1, unit: "kg" },
    input: { value: "0.1", source: "server" },
  }
  const { view } = makeFakeView({ st1: node })
  const t = makeTools(doc, view, "st1")
  const inst = renderPrimitive(node, t.tools)
  root.appendChild(inst.element)

  const dec = findAll(inst.element, (e) => e.getAttribute("data-part") === "dec")[0]
  const inc = findAll(inst.element, (e) => e.getAttribute("data-part") === "inc")[0]
  const inp = findAll(inst.element, (e) => e.tagName === "INPUT")[0]

  assert.equal(dec.getAttribute("aria-label"), "Decrease Batch")
  assert.equal(inc.getAttribute("aria-label"), "Increase Batch")
  assert.equal(dec.disabled, false)
  assert.equal(inc.disabled, false)

  // 0.1 + 0.1 -> "0.2", then at 0.2 + 0.1 -> "0.3" (no 0.30000000000000004!)
  inc.dispatchEvent("click")
  assert.equal(t.inputs[0], "0.2")
  updatePrimitive(inst, { ...node, input: { value: "0.2", source: "user" } })
  inc.dispatchEvent("click")
  assert.equal(t.inputs[1], "0.3")
  updatePrimitive(inst, { ...node, input: { value: "0.3", source: "user" } })
  assert.equal(inc.disabled, true)

  // Focus + ArrowDown decrements and keeps focus
  inp.focus()
  inp.setSelectionRange(1, 2)
  inp.dispatchEvent("keydown", { key: "ArrowDown", preventDefault() {} })
  assert.equal(t.inputs[2], "0.2")
  assert.equal(doc.activeElement, inp)
  t.cleanup()
})

test("diff computes word/line runs safely and finishes 200KB disjoint texts under 50ms (RT-03, RT-23)", () => {
  const { doc } = createSyntheticDom()
  const { view } = makeFakeView({})
  const inst = renderPrimitive(
    {
      id: "d1",
      type: "diff",
      props: {
        label: "Draft",
        before: "Ship the <b>old</b> copy today.",
        after: "Ship the new copy tomorrow.",
        beforeLabel: "Before",
        afterLabel: "After",
      },
    },
    makeTools(doc, view, "d1").tools,
  )

  const dels = findAll(inst.element, (e) => e.tagName === "DEL")
  const ins = findAll(inst.element, (e) => e.tagName === "INS")
  assert.ok(dels.some((el) => el.textContent.includes("<b>old</b>")))
  assert.ok(ins.some((el) => el.textContent.includes("new")))
  assert.equal(findAll(inst.element, (e) => e.tagName === "B").length, 0) // RT-03

  // RT-23: two 200 KB texts sharing nothing
  const bigA = "alpha ".repeat(35_000)
  const bigB = "omega ".repeat(35_000)
  const t0 = performance.now()
  updatePrimitive(inst, { id: "d1", type: "diff", props: { before: bigA, after: bigB, kind: "words" } })
  const elapsed = performance.now() - t0
  assert.ok(elapsed < 50, `Expected RT-23 diff under 50ms, took ${elapsed.toFixed(2)}ms`)
  const bigDels = findAll(inst.element, (e) => e.tagName === "DEL")
  const bigIns = findAll(inst.element, (e) => e.tagName === "INS")
  assert.equal(bigDels.length, 1)
  assert.equal(bigIns.length, 1)
  assert.equal(bigDels[0].textContent.length, bigA.length)
  assert.equal(bigIns[0].textContent.length, bigB.length)
})

test("timeline renders statuses with text cues, reuses items, and enforces limit", () => {
  const { doc } = createSyntheticDom()
  const { view } = makeFakeView({})
  const inst = renderPrimitive(
    {
      id: "tl1",
      type: "timeline",
      props: {
        label: "Deploy",
        items: [
          { label: "Build", time: "09:00", status: "done" },
          { label: "Verify", time: "09:02", status: "running", detail: "Running browser suite" },
        ],
      },
    },
    makeTools(doc, view, "tl1").tools,
  )

  const items = findAll(inst.element, (e) => e.tagName === "LI")
  assert.equal(items.length, 2)
  assert.equal(items[0].getAttribute("data-status"), "done")
  assert.ok(collectText(items[0]).includes("Done"))
  assert.ok(collectText(items[1]).includes("Running"))

  // Surgical reuse of first <li>
  const firstLi = items[0]
  updatePrimitive(inst, {
    id: "tl1",
    type: "timeline",
    props: { label: "Deploy", items: [{ label: "Build complete", time: "09:01", status: "done" }] },
  })
  const itemsAfter = findAll(inst.element, (e) => e.tagName === "LI")
  assert.equal(itemsAfter.length, 1)
  assert.equal(itemsAfter[0], firstLi)

  // Over limit
  const huge = Array.from({ length: 501 }, (_, i) => ({ label: `Step ${i}` }))
  updatePrimitive(inst, { id: "tl1", type: "timeline", props: { label: "Deploy", items: huge } })
  assert.equal(inst.element.getAttribute("data-limit-exceeded"), "true")
})

test("markdown blocks unsafe links (RT-02), handles partial streaming syntax, and stays linear (RT-10)", () => {
  const { doc } = createSyntheticDom()
  const { view } = makeFakeView({})
  const md = [
    "## Summary",
    "",
    "Read [docs](https://example.com/docs) and [mail](mailto:team@example.com).",
    "Bad: [js](javascript:alert(1)) [data](data:text/html,hi) [proto](//evil.example) [ctrl](https://ok.example\u0000x).",
    "",
    "- **Streaming bold",
    "- `inline code` and *italic*",
    "",
    "```",
    "const x = 1",
  ].join("\n")

  const inst = renderPrimitive({ id: "md1", type: "markdown", props: { text: md } }, makeTools(doc, view, "md1").tools)
  const links = findAll(inst.element, (e) => e.tagName === "A")
  assert.equal(links.length, 2)
  assert.equal(links[0].getAttribute("href"), "https://example.com/docs")
  assert.equal(links[0].getAttribute("rel"), "noopener noreferrer")
  assert.equal(links[1].getAttribute("href"), "mailto:team@example.com")

  // Unsafe links rendered as plain text with zero href
  const text = collectText(inst.element)
  assert.ok(text.includes("js"))
  assert.ok(text.includes("data"))
  assert.ok(!links.some((a) => /javascript:|data:|evil/i.test(a.getAttribute("href") || "")))

  // Unclosed bold and unclosed code fence rendered cleanly
  assert.ok(findAll(inst.element, (e) => e.tagName === "STRONG").some((e) => collectText(e) === "Streaming bold"))
  assert.ok(findAll(inst.element, (e) => e.tagName === "PRE").length === 1)

  // RT-10: adversarial pathological characters stay linear
  const t0 = performance.now()
  updatePrimitive(inst, { id: "md1", type: "markdown", props: { text: "*".repeat(50_000) + "[".repeat(50_000) } })
  const elapsed = performance.now() - t0
  assert.ok(elapsed < 100, `Expected linear markdown parse, took ${elapsed.toFixed(2)}ms`)
})

/** The drawing of one text, as HTML without the attributes that are always the same. */
function drawn(text) {
  const { doc } = createSyntheticDom(), inst = renderPrimitive({ id: "m", type: "markdown", props: { text } }, makeTools(doc, makeFakeView({}).view, "m").tools)
  const html = (el) => {
    const inside = el.children.length ? el.children.map(html).join("") : el.textContent, tag = el.tagName.toLowerCase()
    if (tag === "span" || tag === "#text") return inside
    const more = tag === "a" ? ` ${el.getAttribute("href")}` : el.getAttribute("start") ? ` ${el.getAttribute("start")}` : ""
    return `<${tag}${more}>${inside}</${tag}>`
  }
  return inst.element.children.map(html).join("")
}

test("markdown: marks inside each other, links, entities and backslashes", () => {
  const cases = {
    "**[Docs](https://a.example/x)** now": "<strong><a https://a.example/x>Docs</a></strong> now",
    "[**Docs** and `code`](https://a.example)": "<a https://a.example><strong>Docs</strong> and <code>code</code></a>",
    "AT&amp;T &lt;b&gt; &quot;x&quot; &#39;y&#39; &unknown; & &amp;lt;": `AT&T <b> "x" 'y' &unknown; & &lt;`,
    "_a_ __b__ *c* **d** ~~e~~ ***f***": "<em>a</em> <strong>b</strong> <em>c</em> <strong>d</strong> <del>e</del> <strong><em>f</em></strong>",
    "snake_case_name, 2 * 3 * 4, a ~ b, ~5": "snake_case_name, 2 * 3 * 4, a ~ b, ~5",
    "**bold _and italic_ here**": "<strong>bold <em>and italic</em> here</strong>",
    "\\*not italic\\* \\[no](https://a.example) \\_x\\_ C:\\dir \\\\ \\&amp;": "*not italic* [no](https://a.example) _x_ C:\\dir \\ &amp;",
    "`**a** &amp; \\*`": "<code>**a** &amp; \\*</code>",
    "*Note: *this* one": "*Note: <em>this</em> one",
    "*a **b* c": "<em>a **b</em> c",
    "Total** and 2**3": "Total** and 2**3",
    "** a ** b": "<strong> a </strong> b",
    "[1] and [Docs](https://a.example)": "[1] and <a https://a.example>Docs</a>",
    "[a [b]](https://a.example)": "<a https://a.example>a [b]</a>",
    "[w](https://a.example/F_(b)_c?x=1&amp;y=2 \"Title\")": "<a https://a.example/F_(b)_c?x=1&y=2>w</a>",
    "a\\\\![Chart](https://a.example/x.png) b\\![c](https://a.example)": "a\\<a https://a.example/x.png>Chart</a> b!<a https://a.example>c</a>",
    "![Chart](https://a.example/x.png) and Hi! [x](https://a.example)": "<a https://a.example/x.png>Chart</a> and Hi! <a https://a.example>x</a>",
    "**[bad](javascript:alert(1))** [spaces](https://a b)": "<strong>bad</strong> spaces",
    "[in [side](https://b.example)](https://a.example)": "[in <a https://b.example>side</a>](https://a.example)",
    "open **bold and [half](https://a.exa": "open <strong>bold and [half](https://a.exa</strong>",
    "one  \ntwo\nthree": "one<br></br>two three",
  }
  for (const [text, html] of Object.entries(cases)) assert.equal(drawn(text), `<p>${html}</p>`, text)
  assert.equal(drawn("1. a\n\ntext\n\n2. b\n3) c"), "<ol><li>a</li></ol><p>text</p><ol 2><li>b</li><li>c</li></ol>")
  assert.equal(drawn("#tag and ####### x\n>quote"), "<p>#tag and ####### x</p><blockquote><p>quote</p></blockquote>")
  assert.equal(drawn("````md\n```js\nx\n```\n````\nafter\n~~~\n**a**"), "<pre><code>```js\nx\n```</code></pre><p>after</p><pre><code>**a**</code></pre>")
  // Marks without an end make neither a deep tree nor much work.
  for (const piece of ["*a ", "**a ", "_a *b ", "**a *b _c ~~d ", "[", "[a](", "[a](b", "![", "a*", "***", "&", "\\", "`", "~~", "[a](https://a.example/(", "*a **b* c** "]) {
    let best = Infinity
    for (let i = 0; i < 5 && best > 40; i++) { const from = performance.now(); drawn(piece.repeat(Math.ceil(90_000 / piece.length))); best = Math.min(best, performance.now() - from) }
    assert.ok(best < 200, `${piece}: ${best.toFixed(0)} ms`)
  }
  const { doc } = createSyntheticDom(), deep = renderPrimitive({ id: "m", type: "markdown", props: { text: "*a **b _c ~~d __e ".repeat(3000) + "*".repeat(99) } }, makeTools(doc, makeFakeView({}).view, "m").tools)
  const depth = (el) => 1 + Math.max(0, ...el.children.map(depth))
  assert.ok(depth(deep.element) < 12)
})

test("metric: no gap before a degree or a percent sign", () => {
  const { doc } = createSyntheticDom(), tight = (unit) => findAll(renderPrimitive({ id: "m", type: "metric", props: { label: "x", value: 6, ...(unit ? { unit } : {}) } }, makeTools(doc, makeFakeView({}).view, "m").tools).element, (e) => e.getAttribute("data-part") === "value-row")[0].getAttribute("data-tight")
  assert.deepEqual(["°", "%", "km", undefined].map(tight), ["true", "true", null, null])
  assert.match(GENUI_THEME_CSS, /data-tight="true"\]\)\{gap:0;\}/)
})

test("diagram renders all 5 kinds and enforces finite clamping & 200-shape limit (RT-22)", () => {
  const { doc } = createSyntheticDom()
  const { view } = makeFakeView({})
  const t = makeTools(doc, view, "dg1")

  for (const [kind, props] of [
    ["bar", { label: "Pace", kind: "bar", values: { "Run 1": 24, "Run 2": 22.5 }, unit: "min" }],
    ["arc", { label: "Star trails", kind: "arc", values: { sweep: 45, count: 6, start: -90 } }],
    ["horizon", { label: "Sunset", kind: "horizon", values: { azimuth: 285, altitude: 6, from: 220, to: 320 } }],
    ["rhythm", { label: "3 against 2", kind: "rhythm", values: { a: 3, b: 2, step: 2 } }],
    [
      "shapes",
      {
        label: "Case",
        kind: "shapes",
        shapes: [
          { shape: "circle", x: 160, y: 90, r: 40, tone: "accent" },
          { shape: "line", x: 120, y: 90, x2: 200, y2: 90, tone: "neutral" },
          { shape: "label", x: 160, y: 30, text: "<svg onload=1>", tone: "info" },
        ],
      },
    ],
  ]) {
    const inst = renderPrimitive({ id: "dg1", type: "diagram", props }, t.tools)
    const svg = findAll(inst.element, (e) => e.tagName === "SVG")[0]
    assert.ok(svg.children.length > 0, `${kind} should render SVG geometry`)
    assert.equal(inst.element.getAttribute("data-limit-exceeded"), null)
  }

  // RT-22: NaN, 1e308, and 1,000,000 shapes
  const badInst = renderPrimitive(
    {
      id: "dg2",
      type: "diagram",
      props: {
        label: "Extreme",
        kind: "arc",
        width: NaN,
        height: 1e308,
        values: { sweep: 1e308, count: NaN, start: -1e308 },
      },
    },
    makeTools(doc, view, "dg2").tools,
  )
  const badSvg = findAll(badInst.element, (e) => e.tagName === "SVG")[0]
  for (const ch of badSvg.children) {
    for (const val of ch._attrs.values()) {
      assert.ok(!/NaN|Infinity/.test(val), `Non-finite SVG attr: ${val}`)
    }
  }

  const million = new Array(1_000_000)
  const t0 = performance.now()
  updatePrimitive(badInst, { id: "dg2", type: "diagram", props: { label: "Huge", kind: "shapes", shapes: million } })
  const elapsed = performance.now() - t0
  assert.ok(elapsed < 10, `Expected 1M shape rejection under 10ms, took ${elapsed.toFixed(2)}ms`)
  assert.equal(badInst.element.getAttribute("data-limit-exceeded"), "true")
  assert.ok(collectText(badInst.element).includes("200 shapes"))
})

test("sandbox degrades when disabled and isolates CSP + sanitizes host tokens when enabled (RT-20, RT-21)", () => {
  const { doc } = createSyntheticDom()
  const { view } = makeFakeView({})
  const node = { id: "sb1", type: "sandbox", props: { label: "Preview", html: "<p>Hello</p><script>x=1</script>", height: 300 } }

  // Default: allowSandbox === false -> ZERO iframe
  const offInst = renderPrimitive(node, makeTools(doc, view, "sb1", { allowSandbox: false }).tools)
  assert.equal(offInst.element.getAttribute("data-sandbox"), "disabled")
  assert.equal(findAll(offInst.element, (e) => e.tagName === "IFRAME").length, 0)
  assert.ok(collectText(offInst.element).includes("Preview"))

  // Enabled: allowSandbox === true + malicious host computed style (RT-21)
  doc.defaultView = {
    getComputedStyle: () => ({
      getPropertyValue: (name) =>
        name === "--genui-accent"
          ? "red}</style><script>alert(1)</script>"
          : name === "--genui-surface"
            ? "#fefefe"
            : "",
    }),
  }
  const onInst = renderPrimitive(node, makeTools(doc, view, "sb1", { allowSandbox: true }).tools)
  assert.equal(onInst.element.getAttribute("data-sandbox"), "enabled")
  const frames = findAll(onInst.element, (e) => e.tagName === "IFRAME")
  assert.equal(frames.length, 1)
  const frame = frames[0]
  assert.equal(frame.getAttribute("sandbox"), "")
  assert.equal(frame.getAttribute("inert"), "")
  assert.equal(frame.getAttribute("referrerpolicy"), "no-referrer")
  assert.equal(frame.getAttribute("height"), "300")
  const srcdoc = frame.getAttribute("srcdoc")
  assert.ok(srcdoc.includes("default-src 'none'; style-src 'unsafe-inline'; img-src data:;"))
  assert.ok(srcdoc.includes("--genui-surface:#fefefe;"))
  assert.ok(!srcdoc.includes("red}</style>"), "RT-21: unsafe token must be left out")
})

// ---------------------------------------------------------------- 4. Native Adapter

test("describeSurface maps all components accurately and never leaks secret values", () => {
  const nodes = {
    c1: { id: "c1", type: "card", props: { title: "Account" } },
    h1: { id: "h1", type: "heading", props: { text: "Sign in", level: 2 } },
    pw: {
      id: "pw",
      type: "field",
      props: { label: "Password", kind: "password", description: "Required" },
      input: { value: "top-secret-pass", source: "user", secret: true, conflict: { value: "server-secret", revision: 2 } },
    },
    sl: {
      id: "sl",
      type: "slider",
      props: { label: "Volume", min: 0, max: 100, step: 5, unit: "%" },
      input: { value: "40", source: "user" },
    },
    m1: { id: "m1", type: "metric", props: { label: "Total", value: 120, unit: "USD", delta: "+8%" } },
    hid: { id: "hid", type: "text", props: { text: "Invisible", hidden: true } },
    ts: { id: "ts", type: "tabs", props: { label: "Views", selected: "b" }, input: { value: "b", source: "user" } },
    ta: { id: "ta", type: "tab", props: { label: "Tab A", value: "a" } },
    taChild: { id: "taChild", type: "text", props: { text: "Hidden panel body" } },
    tb: { id: "tb", type: "tab", props: { label: "Tab B", value: "b" } },
    tbChild: { id: "tbChild", type: "text", props: { text: "Visible panel body" } },
  }
  const tree = { surf: ["c1", "hid", "ts"], c1: ["h1", "pw", "sl", "m1"], ts: ["ta", "tb"], ta: ["taChild"], tb: ["tbChild"] }
  const { view } = makeFakeView(nodes, tree)

  const described = describeSurface(view)
  assert.ok(Object.isFrozen(described))
  assert.equal(described.length, 2) // hidden node omitted

  const card = described[0]
  assert.equal(card.role, "card")
  assert.equal(card.label, "Account")
  assert.equal(card.children.length, 4)

  const [heading, pw, slider, metric] = card.children
  assert.deepEqual(heading.traits, ["header"])
  assert.equal(pw.role, "secureField")
  assert.ok(pw.traits.includes("secure"))
  assert.equal(pw.value, undefined)
  assert.ok(!JSON.stringify(described).includes("top-secret-pass"))
  assert.ok(!JSON.stringify(described).includes("server-secret"))

  assert.equal(slider.role, "slider")
  assert.ok(slider.traits.includes("adjustable"))
  assert.equal(slider.value, "40%")
  assert.deepEqual(slider.range, { min: 0, max: 100, step: 5, now: 40 })

  assert.equal(metric.role, "metric")
  assert.equal(metric.value, "120 USD")
  assert.equal(metric.hint, "+8%")

  // Tabs: only active tab panel's children are included
  const tabsDesc = described[1]
  assert.equal(tabsDesc.role, "tablist")
  assert.equal(tabsDesc.children[0].children.length, 0)
  assert.equal(tabsDesc.children[1].traits.includes("selected"), true)
  assert.equal(tabsDesc.children[1].children.length, 1)
  assert.equal(tabsDesc.children[1].children[0].label, "Visible panel body")
})

test("createNativeAdapter emits reset, incremental updates, and close over real SurfaceSession", () => {
  const session = createSurfaceSession()
  const adapter = createNativeAdapter(session, "s1")
  const log = []
  const unsub = adapter.subscribe((instructions, descriptor) => {
    log.push({ instructions, descriptor })
  })

  session.receive({
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "s1",
      revision: 0,
      root: { children: [{ id: "t1", type: "text", text: "Hello" }] },
    },
  })
  assert.equal(log.length, 1)
  assert.equal(log[0].instructions[0].op, "reset")
  assert.equal(adapter.snapshot().nodes[0].label, "Hello")

  session.receive({
    v: 2,
    type: "surface.updated",
    data: {
      surfaceId: "s1",
      baseRevision: 0,
      nextRevision: 1,
      patch: [{ op: "append", nodeId: "t1", text: " world" }],
    },
  })
  assert.equal(log.length, 2)
  assert.equal(log[1].instructions[0].op, "update")
  assert.equal(log[1].instructions[0].node.label, "Hello world")

  session.close("s1")
  assert.equal(adapter.snapshot(), null)
  unsub()
  adapter.dispose()
})
