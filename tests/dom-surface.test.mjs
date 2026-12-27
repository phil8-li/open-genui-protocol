import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { coreCatalog } from "../dist/catalog.js"
import { createStreamCompiler } from "../dist/compile.js"
import { mountSurface } from "../dist/dom.js"
import { Surface } from "../dist/react.js"
import { createSurfaceSession } from "../dist/surface.js"
import { createSyntheticDom } from "../fixtures/dom.mjs"
import { createFakeSurfaceSession } from "../fixtures/fake-surface.mjs"

function enhanceSyntheticDom() {
  const { doc, root } = createSyntheticDom()
  // Add small capabilities missing from fixtures/dom.mjs without modifying the fixture.
  doc.createTextNode = (data) => {
    const node = {
      nodeType: 3,
      data: String(data),
      parentNode: null,
      appends: 0,
      get textContent() { return this.data },
      set textContent(v) { this.data = String(v) },
      appendData(extra) {
        this.data += String(extra)
        this.appends += 1
      },
    }
    return node
  }
  const origCreate = doc.createElement.bind(doc)
  doc.createElement = (tagName) => {
    const el = origCreate(tagName)
    el.hidden = false
    el.checked = false
    el.style = {
      _map: new Map(),
      setProperty(k, v) { this._map.set(k, String(v)) },
      removeProperty(k) { this._map.delete(k) },
      getPropertyValue(k) { return this._map.get(k) ?? "" },
    }
    Object.defineProperty(el, "nextSibling", {
      configurable: true,
      get() {
        if (!this.parentNode) return null
        const i = this.parentNode.children.indexOf(this)
        return i >= 0 && i + 1 < this.parentNode.children.length ? this.parentNode.children[i + 1] : null
      },
    })
    return el
  }
  return { doc, root }
}

function findDeep(el, pred) {
  if (pred(el)) return el
  for (const ch of el.children ?? []) {
    const hit = findDeep(ch, pred)
    if (hit) return hit
  }
  return null
}

function allDeep(el, pred, out = []) {
  if (pred(el)) out.push(el)
  for (const ch of el.children ?? []) allDeep(ch, pred, out)
  return out
}

test("mount before first event, opened mounts, closed empties, second mount throws RangeError", () => {
  const { root } = enhanceSyntheticDom()
  const session = createFakeSurfaceSession()
  const mounted = mountSurface(root, session, "checkout")

  assert.throws(() => mountSurface(root, session, "checkout"), RangeError)
  assert.equal(mounted.stats().nodes, 0)
  assert.equal(root.children.length, 0)

  session.receive({
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "checkout",
      revision: 0,
      root: { children: [{ id: "h", type: "heading", text: "Order", level: 2 }] },
    },
  })
  assert.equal(mounted.stats().nodes, 1)
  assert.equal(mounted.element("h")?.tagName, "H2")
  assert.equal(mounted.element("h")?.getAttribute("data-surface-id"), "checkout")
  assert.equal(mounted.element("h")?.getAttribute("data-node-id"), "h")
  assert.equal(mounted.element("h")?.getAttribute("data-node-type"), "heading")

  session.close("checkout")
  assert.equal(mounted.stats().nodes, 0)
  assert.equal(root.children.length, 0)

  mounted.dispose()
  assert.equal(mounted.stats().listeners, 0)
  assert.equal(root.totalListenerCount(), 0)

  // Re-mounting after dispose succeeds.
  const again = mountSurface(root, session, "checkout")
  again.dispose()
})

test("all 13 core components render, update, and handle user input", () => {
  const { root } = enhanceSyntheticDom()
  const actions = []
  const session = createFakeSurfaceSession({
    onAction(req) {
      actions.push(req)
      return { status: "succeeded" }
    },
  })
  session.receive({
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "demo",
      revision: 0,
      root: {
        data: { price: "$42" },
        children: [
          {
            id: "g",
            type: "group",
            title: "Form",
            layout: "grid",
            columns: 2,
            gap: "large",
            role: "form",
            scroll: true,
            children: [
              { id: "h", type: "heading", text: "Checkout", level: 3 },
              { id: "t", type: "text", text: { $bind: "/price" }, tone: "positive" },
              { id: "n", type: "notice", text: "Saved", tone: "success" },
              { id: "ne", type: "notice", text: "Failed", tone: "error" },
              { id: "f", type: "field", label: "Name", placeholder: "Your name", description: "Full legal name", required: true },
              { id: "cb", type: "checkbox", label: "Agree", checked: false },
              { id: "d", type: "disclosure", label: "Details", open: false, children: [{ id: "dt", type: "text", text: "Inside" }] },
              { id: "p", type: "progress", label: "Upload", value: 0.5, status: "running", detail: "Halfway" },
              {
                id: "tbl",
                type: "table",
                label: "Plans",
                selectable: true,
                columns: [
                  { key: "name", label: "Plan" },
                  { key: "cost", label: "Cost", align: "end" },
                ],
                children: [
                  { id: "r1", type: "row", cells: { name: "Basic", cost: "$10" } },
                  { id: "r2", type: "row", cells: { name: "Pro", cost: "$20" } },
                ],
              },
              {
                id: "ch",
                type: "chart",
                label: "Latency",
                kind: "bar",
                points: ["Mon", "Tue"],
                series: [{ name: "p95", values: [12, 8] }],
                summary: "Down 33%",
              },
              { id: "a_none", type: "asset", label: "Receipt", uri: "https://example.com/r.pdf", mediaType: "application/pdf" },
              { id: "btn", type: "button", text: "Pay", tone: "primary", action: { name: "pay", args: { who: { $input: "f" } } } },
            ],
          },
        ],
      },
    },
  })
  session.receive({ v: 2, type: "surface.completed", data: { surfaceId: "demo", revision: 0 } })

  const mounted = mountSurface(root, session, "demo")
  assert.equal(mounted.stats().nodes, 16)

  const gEl = mounted.element("g")
  assert.equal(gEl.getAttribute("role"), "form")
  assert.equal(gEl.getAttribute("data-layout"), "grid")
  assert.equal(gEl.getAttribute("data-gap"), "large")
  assert.equal(gEl.style.getPropertyValue("--genui-columns"), "2")
  assert.ok(gEl.getAttribute("aria-labelledby"))

  assert.equal(mounted.element("h").tagName, "H3")
  assert.equal(mounted.element("n").getAttribute("role"), "status")
  assert.equal(mounted.element("ne").getAttribute("role"), "alert")

  // Field label binding and aria-describedby
  const fEl = mounted.element("f")
  const fLabel = findDeep(fEl, (e) => e.tagName === "LABEL")
  const fInput = findDeep(fEl, (e) => e.tagName === "INPUT")
  assert.equal(fLabel.getAttribute("for"), fInput.getAttribute("id"))
  assert.ok(fInput.getAttribute("aria-describedby"))
  fInput.value = "Ada"
  fInput.dispatchEvent("input")
  assert.equal(session.surface("demo").getNode("f").input.value, "Ada")

  // Disclosure toggles open state
  const dEl = mounted.element("d")
  const dBtn = findDeep(dEl, (e) => e.tagName === "BUTTON")
  const dPanel = findDeep(dEl, (e) => e.getAttribute("role") === "region")
  assert.equal(dBtn.getAttribute("aria-expanded"), "false")
  assert.equal(dPanel.hidden, true)
  dBtn.dispatchEvent("click")
  assert.equal(dBtn.getAttribute("aria-expanded"), "true")
  assert.equal(dPanel.hidden, false)

  // Table row selection
  const r2Radio = findDeep(mounted.element("r2"), (e) => e.tagName === "INPUT")
  r2Radio.checked = true
  r2Radio.dispatchEvent("change")
  assert.equal(session.surface("demo").getNode("tbl").input.value, "r2")

  // Chart SVG is aria-hidden and data table has radios
  const chEl = mounted.element("ch")
  const svg = findDeep(chEl, (e) => e.tagName === "SVG")
  assert.equal(svg.getAttribute("aria-hidden"), "true")
  const chRadios = allDeep(chEl, (e) => e.tagName === "INPUT" && e.getAttribute("type") === "radio")
  assert.equal(chRadios.length, 2)

  // Asset without resolveAsset shows label only, no <a>/<img>
  const aEl = mounted.element("a_none")
  assert.equal(findDeep(aEl, (e) => e.tagName === "A" || e.tagName === "IMG"), null)
  assert.equal(findDeep(aEl, (e) => e.tagName === "SPAN").textContent, "Receipt")

  // Button triggers action with $input resolved
  const btn = findDeep(mounted.element("btn"), (e) => e.tagName === "BUTTON")
  btn.dispatchEvent("click")
  assert.equal(actions.length, 1)
  assert.equal(actions[0].args.who, "Ada")

  mounted.dispose()
  assert.equal(mounted.stats().listeners, 0)
})

test("G12: select without choice shows placeholder or empty line, off-list shows (not offered) + aria-invalid", () => {
  const { root } = enhanceSyntheticDom()
  const session = createFakeSurfaceSession()
  session.receive({
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "s",
      revision: 0,
      root: {
        children: [
          {
            id: "plan",
            type: "field",
            label: "Plan",
            placeholder: "Choose a plan",
            options: [
              { value: "delete", label: "Delete everything" },
              { value: "keep", label: "Keep" },
            ],
          },
        ],
      },
    },
  })
  const mounted = mountSurface(root, session, "s")
  const sel = findDeep(mounted.element("plan"), (e) => e.tagName === "SELECT")
  const lbl = findDeep(mounted.element("plan"), (e) => e.tagName === "LABEL")
  assert.equal(lbl.getAttribute("for"), sel.getAttribute("id"))
  assert.equal(sel.value, "")
  assert.equal(sel.options[0].textContent, "Choose a plan")

  // User picks "keep", then producer removes "keep" from options
  sel.value = "keep"
  sel.dispatchEvent("change")
  assert.equal(session.surface("s").getNode("plan").input.value, "keep")

  session.surface("s").apply([
    { op: "set", nodeId: "plan", props: { options: [{ value: "delete", label: "Delete everything" }] } },
  ])
  assert.equal(sel.value, "keep")
  assert.equal(sel.getAttribute("aria-invalid"), "true")
  const lastOpt = sel.options[sel.options.length - 1]
  assert.equal(lastOpt.value, "keep")
  assert.match(lastOpt.textContent, /\(not offered\)/)
  mounted.dispose()
})

test("G13: growing text uses Text.appendData in place", () => {
  const { root } = enhanceSyntheticDom()
  const session = createFakeSurfaceSession()
  session.receive({
    v: 2,
    type: "surface.started",
    data: { surfaceId: "s", revision: 0, root: { children: [{ id: "t", type: "text", text: "Hello" }] } },
  })
  const mounted = mountSurface(root, session, "s")
  const p = mounted.element("t")
  const tn = p.children[0]
  assert.equal(tn.data, "Hello")

  session.surface("s").apply([{ op: "append", nodeId: "t", text: " world" }])
  assert.equal(p.children[0], tn)
  assert.equal(tn.data, "Hello world")
  assert.equal(tn.appends, 1)
  mounted.dispose()
})

test("G18: focused button keeps focus on pending and done, uses aria-disabled while focused", () => {
  const { doc, root } = enhanceSyntheticDom()
  let resolveAction
  const session = createFakeSurfaceSession({
    onAction: () => new Promise((r) => { resolveAction = r }),
  })
  session.receive({
    v: 2,
    type: "surface.started",
    data: { surfaceId: "s", revision: 0, root: { children: [{ id: "ok", type: "button", text: "Confirm", action: { name: "confirm" } }] } },
  })
  session.receive({ v: 2, type: "surface.completed", data: { surfaceId: "s", revision: 0 } })

  const mounted = mountSurface(root, session, "s")
  const btn = findDeep(mounted.element("ok"), (e) => e.tagName === "BUTTON")
  btn.focus()
  assert.equal(doc.activeElement, btn)
  btn.dispatchEvent("click")

  // Pending: focus stays, aria-disabled + aria-busy set, disabled false
  assert.equal(doc.activeElement, btn)
  assert.equal(btn.disabled, false)
  assert.equal(btn.getAttribute("aria-disabled"), "true")
  assert.equal(btn.getAttribute("aria-busy"), "true")

  // Settle to succeeded while still focused: still keeps focus with aria-disabled
  const actId = session.actions("s")[0].id
  session.settleAction(actId, { status: "succeeded" })
  assert.equal(doc.activeElement, btn)
  assert.equal(btn.disabled, false)
  assert.equal(btn.getAttribute("aria-disabled"), "true")

  // Blur applies native disabled
  btn.blur()
  assert.equal(btn.disabled, true)
  assert.equal(btn.getAttribute("aria-disabled"), null)
  mounted.dispose()
})

test("info() failed shows role=alert keeping content; missing shows fallback only", () => {
  const { root } = enhanceSyntheticDom()
  const session = createFakeSurfaceSession()
  session.receive({
    v: 2,
    type: "surface.started",
    data: { surfaceId: "s", revision: 0, root: { children: [{ id: "t", type: "text", text: "Keep me" }] } },
  })
  const mounted = mountSurface(root, session, "s")
  session.receive({
    v: 2,
    type: "surface.failed",
    data: { surfaceId: "s", revision: 0, error: { code: "http.503", message: "Upstream down" } },
  })
  assert.ok(mounted.element("t"))
  const alert = root.queryAlert()
  assert.ok(alert)
  assert.match(alert.textContent, /Upstream down/)
  mounted.dispose()

  const { root: root2 } = enhanceSyntheticDom()
  session.receive({
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "m",
      revision: 0,
      root: { requires: ["holo@2"], fallback: "Upgrade required.", children: [{ id: "x", type: "text", text: "Hidden" }] },
    },
  })
  const mounted2 = mountSurface(root2, session, "m")
  assert.equal(mounted2.stats().nodes, 0)
  assert.equal(root2.children.length, 1)
  assert.equal(root2.children[0].textContent, "Upgrade required.")
  mounted2.dispose()
})

test("focus recovery moves focus to next focusable node or root tabindex=-1", () => {
  const { doc, root } = enhanceSyntheticDom()
  const session = createFakeSurfaceSession()
  session.receive({
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "s",
      revision: 0,
      root: {
        children: [
          { id: "f1", type: "field", label: "First" },
          { id: "f2", type: "field", label: "Second" },
        ],
      },
    },
  })
  const mounted = mountSurface(root, session, "s")
  const i1 = findDeep(mounted.element("f1"), (e) => e.tagName === "INPUT")
  const i2 = findDeep(mounted.element("f2"), (e) => e.tagName === "INPUT")
  i1.focus()
  assert.equal(doc.activeElement, i1)

  session.surface("s").apply([{ op: "remove", nodeId: "f1" }])
  assert.equal(doc.activeElement, i2)

  session.surface("s").apply([{ op: "remove", nodeId: "f2" }])
  assert.equal(doc.activeElement, root)
  assert.equal(root.getAttribute("tabindex"), "-1")
  mounted.dispose()
})

test("custom component error boundary isolates throws, security blocks javascript: URLs and __proto__", () => {
  const { root } = enhanceSyntheticDom()
  const errors = []
  const session = createFakeSurfaceSession()
  session.receive({
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "sec",
      revision: 0,
      root: {
        children: [
          { id: "bad", type: "boom", text: "Safe fallback" },
          { id: "xss", type: "text", text: "<img src=x onerror=alert(1)>" },
          { id: "proto", type: "__proto__", text: "Proto text" },
          { id: "ctor", type: "constructor", text: "Ctor text" },
          { id: "jsurl", type: "asset", label: "Click", uri: "javascript:alert(1)", mediaType: "text/html" },
          { id: "okurl", type: "asset", label: "Doc", uri: "https://example.com/a.pdf", mediaType: "application/pdf" },
        ],
      },
    },
  })
  const mounted = mountSurface(root, session, "sec", {
    components: {
      boom() { throw new Error("kaboom") },
    },
    resolveAsset: (a) => a.uri,
    onError: (err, nodeId) => errors.push({ err, nodeId }),
  })

  assert.equal(errors.length, 1)
  assert.equal(errors[0].nodeId, "bad")
  assert.equal(mounted.element("bad").getAttribute("data-fallback"), "true")
  assert.equal(mounted.element("bad").children[0].data, "Safe fallback")

  // Markup stays plain text
  assert.equal(mounted.element("xss").children[0].data, "<img src=x onerror=alert(1)>")

  // __proto__ and constructor degrade safely
  assert.equal(mounted.element("proto").getAttribute("data-fallback"), "true")
  assert.equal(mounted.element("ctor").getAttribute("data-fallback"), "true")

  // javascript: URL rejected -> no <a>
  assert.equal(findDeep(mounted.element("jsurl"), (e) => e.tagName === "A"), null)

  // https: URL accepted with rel="noopener noreferrer"
  const link = findDeep(mounted.element("okurl"), (e) => e.tagName === "A")
  assert.equal(link.getAttribute("href"), "https://example.com/a.pdf")
  assert.equal(link.getAttribute("rel"), "noopener noreferrer")

  mounted.dispose()
})

test("1,000 mounts and disposals leave zero listeners and repeated placed id is harmless", () => {
  const { root } = enhanceSyntheticDom()
  const session = createFakeSurfaceSession()
  session.receive({
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "s",
      revision: 0,
      root: {
        children: [
          { id: "a", type: "field", label: "A" },
          { id: "b", type: "button", text: "B", action: { name: "go" } },
          { id: "c", type: "disclosure", label: "C" },
        ],
      },
    },
  })

  for (let i = 0; i < 1000; i++) {
    const m = mountSurface(root, session, "s")
    m.dispose()
    assert.equal(m.stats().listeners, 0)
  }
  assert.equal(root.totalListenerCount(), 0)

  // Repeated placed id in a raw SurfaceChange is harmless.
  let listener
  const fakeSess = {
    ...session,
    subscribe(fn) {
      listener = fn
      return () => { listener = null }
    },
  }
  const m = mountSurface(root, fakeSess, "s")
  const before = m.stats()
  listener({ surfaceId: "s", revision: 1, cause: "event", placed: ["a", "a", "b"], removed: [], updated: [], info: false })
  const after = m.stats()
  assert.equal(after.created, before.created)
  assert.equal(after.moved, before.moved)
  m.dispose()
})

test("React Surface renders SSR markup via renderToStaticMarkup", () => {
  const session = createFakeSurfaceSession()
  session.receive({
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "ssr",
      revision: 0,
      root: {
        children: [
          {
            id: "g",
            type: "group",
            children: [{ id: "t", type: "text", text: "Hello SSR" }],
          },
        ],
      },
    },
  })
  const html = renderToStaticMarkup(
    createElement(Surface, {
      session,
      surfaceId: "ssr",
      components: {
        group: ({ children }) => createElement("section", null, children),
        text: ({ node }) => createElement("p", null, String(node.props.text)),
      },
    }),
  )
  assert.equal(html, "<section><p>Hello SSR</p></section>")
})

test("unmet requirements remount full content when met, and text becoming group renders children", () => {
  const { root } = enhanceSyntheticDom()
  const session = createFakeSurfaceSession()
  const children = [{ id: "a", type: "text", text: "one" }, { id: "b", type: "text", text: "two" }]
  session.receive({
    v: 2, type: "surface.started",
    data: { surfaceId: "s", revision: 0, root: { requires: ["hologram@1"], fallback: "Upgrade", children } },
  })
  const mounted = mountSurface(root, session, "s")
  assert.equal(mounted.stats().nodes, 0)

  // Unmet -> met with identical nodes
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 1, root: { children } } })
  assert.equal(mounted.stats().nodes, 2)
  assert.ok(mounted.element("a"))
  assert.ok(mounted.element("b"))

  // Met -> unmet -> met again
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 2, root: { requires: ["hologram@1"], fallback: "Upgrade", children } } })
  assert.equal(mounted.stats().nodes, 0)
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 3, root: { children } } })
  assert.equal(mounted.stats().nodes, 2)

  // Text node replaced by group with children
  session.surface("s").apply([
    { op: "replace", nodeId: "a", node: { id: "a", type: "group", title: "Ready", children: [{ id: "k1", type: "text", text: "x" }, { id: "k2", type: "field", label: "y" }] } },
  ])
  assert.equal(mounted.stats().nodes, 4)
  assert.ok(mounted.element("k1"))
  assert.ok(mounted.element("k2"))
  mounted.dispose()
})

test("chart selection uses point index only, negative bars draw from zero line, and series key avoids collisions", () => {
  const { root } = enhanceSyntheticDom()
  const session = createFakeSurfaceSession()
  session.receive({
    v: 2, type: "surface.started",
    data: {
      surfaceId: "s", revision: 0,
      root: {
        children: [
          { id: "c1", type: "chart", label: "Idx", points: ["2", "1", "0"], series: [{ name: "s", values: [5, 6, 7] }], selected: "0" },
          { id: "c2", type: "chart", label: "Neg", points: ["a", "b", "c"], series: [{ name: "s", values: [-10, 0, 10] }] },
          { id: "c3", type: "chart", label: "Key", series: [{ name: "a:1;b", values: [2] }] },
        ],
      },
    },
  })
  const mounted = mountSurface(root, session, "s")

  // Labels that look like indexes do not match other points
  const rects1 = allDeep(mounted.element("c1"), (e) => e.tagName === "RECT")
  assert.deepEqual(rects1.filter((r) => r.getAttribute("data-selected") === "true").map((r) => r.getAttribute("data-point")), ["0"])
  const radios1 = allDeep(mounted.element("c1"), (e) => e.tagName === "INPUT")
  assert.deepEqual(radios1.map((r) => Boolean(r.checked)), [true, false, false])

  // Negative bar chart: zero axis at y=84, -10 and +10 bars equal height (70), 0 bar height 0
  const axis = findDeep(mounted.element("c2"), (e) => e.getAttribute("data-part") === "axis")
  assert.equal(axis.getAttribute("y1"), "84.0")
  const heights = allDeep(mounted.element("c2"), (e) => e.tagName === "RECT").map((r) => Number(r.getAttribute("height")))
  assert.equal(heights[0], 70)
  assert.equal(heights[1], 0)
  assert.equal(heights[2], 70)

  // Series key collision check
  session.surface("s").apply([
    { op: "set", nodeId: "c3", props: { series: [{ name: "a", values: [1] }, { name: "b", values: [2] }] } },
  ])
  const ths = allDeep(mounted.element("c3"), (e) => e.tagName === "TH" && e.getAttribute("scope") === "col").map((e) => e.textContent)
  assert.deepEqual(ths, ["Select", "Point", "a", "b"])
  mounted.dispose()
})

test("select with offered empty value, table own-property cells, aria-live removal, and description before error", () => {
  const { root } = enhanceSyntheticDom()
  const session = createFakeSurfaceSession()
  session.receive({
    v: 2, type: "surface.started",
    data: {
      surfaceId: "s", revision: 0,
      root: {
        children: [
          { id: "sel", type: "field", label: "Filter", value: "", options: [{ value: "", label: "Any" }, { value: "a", label: "A" }] },
          { id: "tbl", type: "table", label: "T", columns: [{ key: "constructor", label: "C" }], children: [{ id: "r", type: "row", cells: { x: 1 } }] },
          { id: "live", type: "text", text: "Hi", live: "assertive" },
          { id: "fld", type: "field", label: "F", error: "Bad" },
        ],
      },
    },
  })
  const mounted = mountSurface(root, session, "s")

  const selEl = findDeep(mounted.element("sel"), (e) => e.tagName === "SELECT")
  assert.equal(selEl.options.length, 2)
  assert.equal(selEl.options[0].textContent, "Any")
  assert.equal(selEl.value, "")

  // Absent column named constructor renders empty text, not Object.constructor
  const td = findDeep(mounted.element("r"), (e) => e.tagName === "TD")
  assert.equal(td.textContent, "")

  // Unsetting live removes aria-live
  assert.equal(mounted.element("live").getAttribute("aria-live"), "assertive")
  session.surface("s").apply([{ op: "set", nodeId: "live", unset: ["live"] }])
  assert.equal(mounted.element("live").getAttribute("aria-live"), null)

  // Description added after error inserts before error
  session.surface("s").apply([{ op: "set", nodeId: "fld", props: { description: "Help" } }])
  const parts = mounted.element("fld").children.map((c) => c.getAttribute("data-part")).filter(Boolean)
  assert.deepEqual(parts, ["description", "error"])
  mounted.dispose()
})

test("bounded listeners across repeated conflicts and table selectable toggles, plus refused setInput rollback", () => {
  const { root } = enhanceSyntheticDom()
  const session = createFakeSurfaceSession({ limits: { maxInputs: 1 } })
  session.receive({
    v: 2, type: "surface.started",
    data: {
      surfaceId: "s", revision: 0,
      root: {
        children: [
          { id: "f", type: "field", label: "F", value: "0" },
          { id: "cb", type: "checkbox", label: "C", checked: false },
          { id: "t", type: "table", label: "T", columns: [{ key: "a", label: "A" }], children: Array.from({ length: 10 }, (_, i) => ({ id: "r" + i, type: "row", cells: { a: i } })) },
        ],
      },
    },
  })
  const mounted = mountSurface(root, session, "s")
  const before = mounted.stats().listeners

  // 200 conflict cycles leave listener count bounded
  for (let i = 1; i <= 200; i++) {
    assert.equal(session.surface("s").setInput("f", "mine" + i), true)
    session.surface("s").apply([{ op: "set", nodeId: "f", props: { value: "srv" + i } }])
    assert.equal(session.surface("s").resolveConflict("f", "mine"), true)
  }
  assert.ok(mounted.stats().listeners - before <= 2, `Conflict listener leak: ${before} -> ${mounted.stats().listeners}`)

  // Refused input on checkbox reverts checked back to false (maxInputs=1 already used by "f")
  const cbInp = findDeep(mounted.element("cb"), (e) => e.tagName === "INPUT")
  cbInp.checked = true
  cbInp.dispatchEvent("change")
  assert.equal(cbInp.checked, false)

  // 200 selectable toggles on 10 rows leave listener count bounded
  const beforeTbl = mounted.stats().listeners
  for (let i = 0; i < 200; i++) {
    session.surface("s").apply([{ op: "set", nodeId: "t", props: { selectable: i % 2 === 0 } }])
  }
  assert.ok(mounted.stats().listeners - beforeTbl <= 10, `Row radio listener leak: ${beforeTbl} -> ${mounted.stats().listeners}`)
  mounted.dispose()
  assert.equal(mounted.stats().listeners, 0)
})

test("fault isolation: onError dispose, undefined return, initial mount throw, reentrant setInput, container fallback, resolveAsset error", () => {
  const catalog = {
    id: "x", version: 1,
    components: {
      ...coreCatalog.components,
      widget: { owns: "value", props: { value: { type: "string" } } },
      box: { children: true, props: { n: { type: "number" } } },
    },
  }

  // 1. dispose() called from onError mid-event leaves 0 nodes and 0 listeners
  const { root: r1 } = enhanceSyntheticDom()
  const s1 = createFakeSurfaceSession({ catalog })
  s1.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [] } } })
  let m1
  m1 = mountSurface(r1, s1, "s", { components: { widget: () => { throw new Error("boom") } }, onError: () => m1.dispose() })
  s1.surface("s").apply([
    { op: "insert", parentId: "s", node: { id: "ok", type: "field", label: "Ok" } },
    { op: "insert", parentId: "s", node: { id: "w", type: "widget" } },
  ])
  assert.equal(m1.stats().nodes, 0)
  assert.equal(m1.stats().listeners, 0)
  assert.equal(r1.children.length, 0)

  // 2. Custom component returning undefined falls back and does not lock root; throwing session.surface cleans up root
  const { root: r2 } = enhanceSyntheticDom()
  const errs2 = []
  const s2 = createFakeSurfaceSession({ catalog })
  s2.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "w", type: "widget", text: "fb" }] } } })
  const m2 = mountSurface(r2, s2, "s", { components: { widget: () => undefined }, onError: (e, id) => errs2.push(id) })
  assert.deepEqual(errs2, ["w"])
  assert.equal(m2.element("w").getAttribute("data-fallback"), "true")
  m2.dispose()

  let unsubCalled = false
  const brokenSession = {
    ...s2,
    subscribe() { return () => { unsubCalled = true } },
    surface() { throw new Error("broken") },
  }
  assert.throws(() => mountSurface(r2, brokenSession, "s"), /broken/)
  assert.equal(unsubCalled, true)
  const recovered = mountSurface(r2, s2, "s")
  recovered.dispose()

  // 3. Reentrant setInput during custom component creation shows new value
  const { root: r3 } = enhanceSyntheticDom()
  const s3 = createFakeSurfaceSession({ catalog })
  s3.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "w", type: "widget" }] } } })
  const m3 = mountSurface(r3, s3, "s", {
    components: {
      widget: (c) => {
        const el = c.document.createElement("b")
        const update = (n) => { el.textContent = String(n.input?.value ?? "none") }
        update(c.node)
        if (c.node.input.value === null) c.setInput("ready")
        return { element: el, update }
      },
    },
  })
  assert.equal(m3.element("w").textContent, "ready")
  m3.dispose()

  // 4. Container custom component throwing on update preserves built-in children
  const { root: r4 } = enhanceSyntheticDom()
  const s4 = createFakeSurfaceSession({ catalog })
  s4.receive({
    v: 2, type: "surface.started",
    data: { surfaceId: "s", revision: 0, root: { children: [{ id: "b", type: "box", n: 1, children: [{ id: "f", type: "field", label: "F" }] }] } },
  })
  const m4 = mountSurface(r4, s4, "s", {
    components: {
      box: (c) => {
        const el = c.document.createElement("div")
        return { element: el, slot: el, update() { throw new Error("fail") } }
      },
    },
  })
  s4.surface("s").apply([{ op: "set", nodeId: "b", props: { n: 2 } }])
  assert.ok(m4.element("f"))
  assert.ok(findDeep(m4.element("b"), (e) => e.getAttribute?.("data-node-id") === "f"))
  m4.dispose()

  // 5. resolveAsset errors are forwarded to onError
  const { root: r5 } = enhanceSyntheticDom()
  const errs5 = []
  const s5 = createFakeSurfaceSession()
  s5.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "a", type: "asset", label: "A", uri: "/x", mediaType: "image/png" }] } } })
  const m5 = mountSurface(r5, s5, "s", {
    resolveAsset() { throw new Error("signer down") },
    onError: (_, id) => errs5.push(id),
  })
  assert.deepEqual(errs5, ["a"])
  m5.dispose()
})

test("display limits bound huge tables and charts and recover when reduced", () => {
  const { root } = enhanceSyntheticDom()
  const session = createFakeSurfaceSession()
  session.receive({
    v: 2, type: "surface.started",
    data: {
      surfaceId: "s", revision: 0,
      root: {
        children: [
          {
            id: "t", type: "table", label: "Huge",
            columns: Array.from({ length: 300 }, (_, i) => ({ key: "k" + i, label: "C" + i })),
            children: [{ id: "r1", type: "row", cells: { k0: "v" } }],
          },
          { id: "c", type: "chart", label: "Many", series: Array.from({ length: 150_000 }, () => ({ name: "", values: [] })) },
          { id: "ok", type: "text", text: "old" },
        ],
      },
    },
  })
  const mounted = mountSurface(root, session, "s")
  assert.equal(mounted.element("t").getAttribute("data-limit-exceeded"), "true")
  assert.equal(mounted.element("c").getAttribute("data-limit-exceeded"), "true")
  assert.equal(allDeep(mounted.element("r1"), (e) => e.tagName === "TD").length, 0)

  // Sibling updates still apply cleanly and table/chart recover when reduced within bounds
  session.surface("s").apply([
    { op: "set", nodeId: "ok", props: { text: "new" } },
    { op: "set", nodeId: "t", props: { columns: [{ key: "k0", label: "C0" }] } },
    { op: "set", nodeId: "c", props: { points: ["a"], series: [{ name: "s", values: [5] }] } },
  ])
  assert.equal(mounted.element("ok").children[0].data, "new")
  assert.equal(mounted.element("t").getAttribute("data-limit-exceeded"), null)
  assert.equal(allDeep(mounted.element("r1"), (e) => e.tagName === "TD").length, 1)
  assert.equal(mounted.element("c").getAttribute("data-limit-exceeded"), null)
  mounted.dispose()
})

test("fake session emits info:true on revision updates and package-lock.json uses public npm registry only", () => {
  const session = createFakeSurfaceSession()
  const changes = []
  session.subscribe((c) => changes.push(c))
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "a", type: "text", text: "0" }] } } })
  session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "a", props: { text: "1" } }] } })
  assert.equal(changes.at(-1).info, true)

  const pkgRoot = resolve(new URL("..", import.meta.url).pathname.replaceAll("%20", " "))
  const lock = JSON.parse(readFileSync(join(pkgRoot, "package-lock.json"), "utf8"))
  for (const [name, entry] of Object.entries(lock.packages ?? {})) {
    if (entry.resolved) {
      assert.equal(new URL(entry.resolved).origin, "https://registry.npmjs.org", `Non-public lockfile entry ${name}`)
    }
  }
})

test("a control without an input or an action is off: degraded nodes and a button with a malformed action", () => {
  const { root } = enhanceSyntheticDom(), session = createSurfaceSession({ onAction: () => assert.fail("a degraded node ran an action") })
  const later = (id, fallback, more = {}) => ({ id, type: "later", fallback, ...more })
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [
    later("b", { type: "button", text: "Run", action: { name: "run" } }), { id: "odd", type: "button", text: "Odd", action: 123 },
    later("f", { type: "field", label: "F" }), later("sel", { type: "field", label: "S", options: [{ value: "a", label: "A" }] }), later("c", { type: "checkbox", label: "C" }),
    later("d", { type: "disclosure", label: "D" }, { children: [{ id: "in", type: "text", text: "Inside" }] }),
    later("t", { type: "table", label: "T", selectable: true, columns: [{ key: "a", label: "A" }] }, { children: [{ id: "r", type: "row", cells: { a: 1 } }] }),
    later("ch", { type: "chart", label: "Ch", series: [{ name: "x", values: [1, 2] }] }), { id: "ok", type: "field", label: "Works" },
  ] } } })
  session.receive({ type: "surface.completed", data: { surfaceId: "s", revision: 0 } })
  const mounted = mountSurface(root, session, "s"), controls = (id) => allDeep(mounted.element(id), (el) => /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(el.tagName))
  for (const id of ["b", "odd", "f", "sel", "c", "d", "t", "ch"]) {
    assert.deepEqual(controls(id).filter((el) => !el.disabled).length, 0, id)
    for (const el of controls(id)) { el.dispatchEvent("click"); el.dispatchEvent("input"); el.dispatchEvent("change") }
  }
  for (const id of ["b", "odd"]) assert.equal(controls(id)[0].getAttribute("data-action-state"), "off", id)
  assert.equal(findDeep(mounted.element("d"), (el) => el.getAttribute("role") === "region").hidden, false)
  assert.equal(controls("ok")[0].disabled, false)
  mounted.dispose()
})

test("a component that ends the mount inside its dispose is disposed once and leaves nothing", () => {
  const catalog = { ...coreCatalog, components: { ...coreCatalog.components, killer: { children: true, props: { n: { type: "number" } } } } }
  const button = { id: "k", type: "button", text: "New", action: { name: "go" } }, inner = { id: "in", type: "field", label: "Inside" }
  const cases = {
    "another type": [{ op: "replace", nodeId: "k", node: button }],
    "another container": [{ op: "replace", nodeId: "k", node: { id: "k", type: "group", children: [inner] } }],
    "removed": [{ op: "remove", nodeId: "k" }],
    "an update that fails": [{ op: "set", nodeId: "k", props: { n: 2 } }],
  }
  for (const [name, patch] of Object.entries(cases)) {
    const { root } = enhanceSyntheticDom(), session = createSurfaceSession({ catalog, onAction() {} })
    session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "f", type: "field", label: "Other" }, { id: "k", type: "killer", n: 1, children: [inner] }] } } })
    let disposed = 0
    const mounted = mountSurface(root, session, "s", { components: { killer: ({ document }) => {
      const element = document.createElement("section")
      return { element, slot: element, update() { throw new Error("no") }, dispose() { disposed += 1; mounted.dispose() } }
    } } })
    assert.equal(session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch } }).outcome, "applied")
    assert.deepEqual([disposed, root.children.length, root.totalListenerCount(), mounted.stats().nodes, mounted.stats().listeners], [1, 0, 0, 0, 0], name)
  }
})

test("a component that ends the mount while it is made is disposed too", () => {
  const { root } = enhanceSyntheticDom(), catalog = { ...coreCatalog, components: { ...coreCatalog.components, early: { props: {} } } }, session = createSurfaceSession({ catalog })
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [] } } })
  let disposed = 0
  const mounted = mountSurface(root, session, "s", { components: { early: ({ document }) => { mounted.dispose(); return { element: document.createElement("b"), update() {}, dispose() { disposed += 1 } } } } })
  session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "insert", parentId: "s", node: { id: "e", type: "early" } }] } })
  assert.deepEqual([disposed, root.children.length, mounted.stats().listeners], [1, 0, 0])
})

test("a former password stays a password field", () => {
  const { root } = enhanceSyntheticDom(), session = createSurfaceSession()
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "pw", type: "field", label: "Password", kind: "password" }] } } })
  const mounted = mountSurface(root, session, "s"), control = () => findDeep(mounted.element("pw"), (el) => /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName))
  session.surface("s").setInput("pw", "hunter2")
  for (const [i, props] of [{ kind: "text" }, { kind: "multiline" }, { options: [{ value: "a", label: "A" }] }].entries()) {
    session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: i, nextRevision: i + 1, patch: [{ op: "set", nodeId: "pw", props }] } })
    assert.deepEqual([control().tagName, control().type, control().value], ["INPUT", "password", "hunter2"], JSON.stringify(props))
  }
  session.surface("s").clearInput("pw")
  assert.equal(control().tagName, "SELECT")
  mounted.dispose()
})

test("a comma is read as the point only in a number that the user can see", () => {
  const { root } = enhanceSyntheticDom(), session = createSurfaceSession(), native = Number.prototype.toLocaleString
  const options = [{ value: "1,5", label: "One and a half" }]
  Number.prototype.toLocaleString = function (_locale, ...rest) { return native.call(this, "de-DE", ...rest) }
  try {
    session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "pw", type: "field", label: "Password", kind: "password" }, { id: "n", type: "field", label: "N", kind: "number" }, { id: "o", type: "field", label: "O", kind: "number", options }] } } })
    const mounted = mountSurface(root, session, "s"), view = session.surface("s"), control = (id) => findDeep(mounted.element(id), (el) => /^(INPUT|SELECT)$/.test(el.tagName))
    const type = (id, value, event = "input") => { control(id).value = value; control(id).dispatchEvent(event); return view.getNode(id).input.value }
    assert.equal(type("n", "1,5"), "1.5", "The test did not make a language with a decimal comma")
    assert.equal(type("o", "1,5", "change"), "1,5")
    assert.equal(type("pw", "ab"), "ab")
    session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "pw", props: { kind: "number", min: 0 } }] } })
    assert.deepEqual([control("pw").type, control("pw").getAttribute("inputmode"), type("pw", "ab,cd"), control("pw").value], ["password", null, "ab,cd", "ab,cd"])
    view.clearInput("pw")
    assert.deepEqual([control("pw").type, type("pw", "2,5")], ["text", "2.5"])
    mounted.dispose()
  } finally { Number.prototype.toLocaleString = native }
})

test("a table offers only the rows that can be chosen", () => {
  const { root } = enhanceSyntheticDom(), session = createSurfaceSession(), row = (id, more) => ({ id, type: "row", cells: { a: id }, ...more })
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "t", type: "table", label: "T", selectable: true, columns: [{ key: "a", label: "A" }], children: [
    row("r1"), { id: "note", type: "text", text: "Note" }, { id: "bad", type: "row" }, { id: "later", type: "row_v9", fallback: { type: "row", cells: { a: 1 } } }] }] } } })
  const mounted = mountSurface(root, session, "s"), view = session.surface("s")
  const usable = () => ["r1", "note", "bad", "later"].filter((id) => allDeep(mounted.element(id), (el) => el.tagName === "INPUT").some((el) => !el.disabled))
  const allowed = () => ["r1", "note", "bad", "later"].filter((id) => view.setInput("t", id) && !view.getNode("t").input.problem)
  assert.deepEqual([usable(), allowed()], [["r1"], ["r1"]])
  session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "replace", nodeId: "later", node: row("later") }, { op: "set", nodeId: "r1", props: { requires: ["row@9"] } }] } })
  assert.deepEqual([usable(), allowed()], [["later"], ["later"]])
  mounted.dispose()
})

test("React shows a known component that the host does not draw, a failure, and an unmet requirement", () => {
  const session = createSurfaceSession({ onAction() {} }), draw = (surfaceId, more = {}) => renderToStaticMarkup(createElement(Surface, { session, surfaceId, components: { text: ({ node }) => createElement("p", null, node.props.text) }, ...more }))
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [
    { id: "t", type: "text", text: "Pay $40" }, { id: "warn", type: "notice", text: "This cannot be undone" }, { id: "g", type: "group", title: "More", children: [{ id: "in", type: "text", text: "Inside" }] },
    { id: "tb", type: "table", label: "Rows", columns: [], children: [{ id: "r", type: "row", cells: { a: "One", b: 2 } }] }, { id: "p", type: "button", text: "Pay" }, { id: "h", type: "heading", text: "Not now", hidden: true },
  ] } } })
  const html = draw("s")
  for (const words of ["Pay $40", "This cannot be undone", "More", "Inside", "Rows", "One, 2", "<p>Pay</p>"]) assert.ok(html.includes(words), words)
  assert.ok(!html.includes("<button") && /hidden=""><p>Not now/.test(html), html)
  assert.ok(!draw("s", { fallback: () => null }).includes("This cannot be undone"))
  session.receive({ type: "surface.failed", data: { surfaceId: "s", revision: 0, error: { code: "http.503", message: "The service is down." } } })
  assert.match(draw("s"), /<p role="alert" data-surface-alert="true">http\.503: The service is down\.<\/p>$/)
  // A page with its own message leaves the alert out, or draws it.
  assert.equal(draw("s", { renderAlert: () => null }), html)
  assert.equal(draw("s", { renderAlert: ({ error }) => createElement("em", null, error.code) }), `${html}<em>http.503</em>`)
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "m", revision: 0, root: { requires: ["map"], children: [{ id: "x", type: "text", text: "Hidden" }] } } })
  assert.equal(draw("m"), '<p data-surface-fallback="true">Unsupported surface requirements.</p>')
})

test("a button shows the answer to its last request in one status element that is there before the answer", () => {
  const pay = { id: "pay", type: "button", text: "Pay", liveAction: true, action: { name: "pay", args: { total: { $bind: "/total" } } } }
  for (const answerFirst of [true, false]) {
    const { root } = enhanceSyntheticDom(), session = createSurfaceSession({ onAction() {} })
    session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { data: { total: 0 }, children: [pay] } } })
    const mounted = mountSurface(root, session, "s"), view = session.surface("s"), btn = findDeep(mounted.element("pay"), (e) => e.tagName === "BUTTON")
    const status = () => findDeep(mounted.element("pay"), (e) => e.getAttribute("data-part") === "message"), seen = () => [status().textContent, btn.getAttribute("aria-describedby"), btn.getAttribute("data-action-state")]
    let revision = 0
    const offer = (value) => session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: revision, nextRevision: ++revision, patch: [{ op: "data", path: "/total", value }] } })
    assert.equal(status(), null)
    btn.dispatchEvent("click")
    const el = status(), { id } = session.actions()[0], described = el.id || el.getAttribute("id")
    assert.deepEqual([el.getAttribute("role"), ...seen()], ["status", "", null, "pending"])
    if (!answerFirst) offer(1)
    session.settleAction(id, { status: "rejected", message: "The price changed." })
    if (answerFirst) offer(1)
    assert.deepEqual([status() === el, ...seen()], [true, "The price changed.", described, "ready"])
    // A new press takes it away. A late answer to the first request says that it is an older one.
    btn.dispatchEvent("click")
    assert.deepEqual([status() === el, ...seen()], [true, "", null, "pending"])
    session.settleAction(id, { status: "succeeded", message: "Paid" })
    assert.deepEqual(seen(), ["Earlier request: Paid", described, "pending"])
    session.settleAction(session.actions()[1].id, { status: "rejected" })
    assert.deepEqual(seen(), ["Failed.", described, "failed"])
    offer(2)
    assert.deepEqual([status() === el, ...seen()], [true, "Failed.", described, "ready"])
    mounted.dispose()
  }
})

test("every control with an action shows its answer in a status element that is there from the press on, also when it may repeat", () => {
  const action = { name: "go", repeat: true }, control = (tag) => (el) => findDeep(el, (e) => e.tagName === tag), radio = (el) => findDeep(el, (e) => e.getAttribute("type") === "radio")
  const points = { points: ["Mon"], series: [{ name: "p95", values: [12] }] }, choose = (el) => { const input = radio(el); input.checked = true; return input }
  const cases = [
    [{ type: "button", text: "Add" }, (el) => control("BUTTON")(el).dispatchEvent("click"), control("BUTTON")],
    [{ type: "field", label: "Note", description: "Short", error: "Check it" }, (el) => { const input = control("INPUT")(el); input.value += "a"; input.dispatchEvent("input"); input.dispatchEvent("change") }, control("INPUT")],
    [{ type: "field", label: "Plan", options: [{ value: "a", label: "A" }] }, (el) => { const input = control("SELECT")(el); input.value = "a"; input.dispatchEvent("change") }, control("SELECT")],
    [{ type: "checkbox", label: "Agree" }, (el) => { const input = control("INPUT")(el); input.checked = !input.checked; input.dispatchEvent("change") }, control("INPUT")],
    [{ type: "table", label: "Rooms", selectable: true, columns: [{ key: "n", label: "N" }], children: [{ id: "r", type: "row", cells: { n: 1 } }] }, (el) => choose(el).dispatchEvent("change"), (el) => el],
    [{ type: "chart", label: "Latency", ...points }, (el) => { const input = choose(el); findDeep(el, (e) => e.tagName === "TBODY").dispatchEvent("change", { target: input }) }, (el) => el],
  ]
  for (const [node, press, owner] of cases) for (const atOnce of [false, true]) {
    const name = `${node.type}${node.options ? " with options" : ""}, ${atOnce ? "at once" : "later"}`, answers = []
    const { root } = enhanceSyntheticDom(), session = createSurfaceSession({ onAction: () => atOnce ? answers.shift() : undefined })
    session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "c", liveAction: true, action, ...node }] } } })
    session.receive({ type: "surface.completed", data: { surfaceId: "s", revision: 0 } })
    const mounted = mountSurface(root, session, "s"), el = mounted.element("c"), statuses = () => allDeep(el, (e) => e.getAttribute("role") === "status"), text = () => statuses().map((e) => e.textContent)
    const described = () => (owner(el).getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => findDeep(el, (e) => e.getAttribute("id") === id)?.textContent), before = described()
    const go = (outcome) => { answers.push(outcome); press(el); if (atOnce) return; const { id } = session.actions().at(-1); assert.deepEqual([text(), described()], [[""], before], name); session.settleAction(id, outcome) }
    assert.deepEqual(text(), [], name)
    go({ status: "rejected", message: "Out of stock." })
    assert.deepEqual([text(), described()], [["Out of stock."], [...before, "Out of stock."]], name)
    const [status] = statuses()
    // The next request has its own answer, in the same element.
    go({ status: "failed" })
    assert.deepEqual([text(), described(), statuses()[0] === status], [["Failed."], [...before, "Failed."], true], name)
    go({ status: "succeeded" })
    assert.deepEqual([text(), described()], [[""], before], name)
    mounted.dispose()
  }
  // A control without an action sends nothing, so it has no status.
  const { root } = enhanceSyntheticDom(), session = createSurfaceSession({ onAction() {} })
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "c", type: "checkbox", label: "Agree" }] } } })
  const mounted = mountSurface(root, session, "s"), input = findDeep(mounted.element("c"), (e) => e.tagName === "INPUT")
  input.checked = true
  input.dispatchEvent("change")
  assert.deepEqual([session.surface("s").getNode("c").input.value, findDeep(root, (e) => e.getAttribute("role") === "status")], [true, null])
  mounted.dispose()
})

test("all 12 new primitives render, update in place, preserve user state (RT-16), and gate sandbox via ./dom", () => {
  const { root } = enhanceSyntheticDom()
  const session = createSurfaceSession({ onAction() {} })
  const compiler = createStreamCompiler({ surfaceId: "v04" })
  compiler.pipe(session)
  const mounted = mountSurface(root, session, "v04")

  compiler.write(`<state count={3} tab="a" />
<card id="card1" title="Overview" tone="positive">
  <row>
    <metric id="met1" label="Total" value={count * 2} unit="USD" delta="+2" tone="positive" />
    <badge id="bdg1" text="Live" tone="info" />
  </row>
  <slider id="sld1" label="Count" bind="count" min={1} max={10} step={1} unit="items" />
  <stepper id="stp1" label="Step count" bind="count" min={1} max={10} step={1} />
  <tabs id="tabs1" label="Views" bind="tab">
    <tab id="tabA" label="First" value="a"><text id="tA">Panel A</text></tab>
    <tab id="tabB" label="Second" value="b"><text id="tB">Panel B</text></tab>
  </tabs>
  <diff id="dif1" label="Draft" before="old copy" after="new copy" kind="words" />
  <timeline id="tml1" label="Steps" items={[{ label: "Build", detail: "OK", time: "10:00", status: "done" }, { label: "Ship", status: "waiting" }]} />
  <markdown id="md1">Hello **world** and [safe](https://example.com) and [bad](javascript:alert(1)).</markdown>
  <diagram id="dgm1" label="Bars" kind="bar" values={{ alpha: count, beta: 5 }} width={320} height={180} />
  <sandbox id="sbx1" label="Preview" html="<p>Isolated</p>" height={160} />
</card>`)

  for (const id of ["card1", "met1", "bdg1", "sld1", "stp1", "tabs1", "tabA", "tabB", "dif1", "tml1", "md1", "dgm1", "sbx1"]) {
    assert.ok(mounted.element(id), `Expected mounted element for ${id}`)
    assert.equal(mounted.element(id).getAttribute("data-fallback"), null, `${id} should not render as fallback`)
  }
  const metricVal = () => findDeep(mounted.element("met1"), (e) => e.getAttribute?.("data-part") === "value").textContent
  assert.ok(metricVal().includes("6"), "metric shows derived count * 2")
  assert.equal(findDeep(mounted.element("sbx1"), (e) => e.tagName === "IFRAME"), null, "sandbox disabled by default")
  assert.equal(findDeep(mounted.element("md1"), (e) => e.tagName === "A" && e.getAttribute?.("href") === "javascript:alert(1)"), null)

  // Move slider while stream is open; verify same element identity and derived metric update
  const sliderEl = mounted.element("sld1")
  const rangeInput = findDeep(sliderEl, (e) => e.tagName === "INPUT" && e.getAttribute?.("type") === "range")
  rangeInput.value = "7"
  rangeInput.dispatchEvent("input")
  assert.equal(session.getState("v04").count, 7)
  assert.ok(metricVal().includes("14"))

  // RT-16: late streamed chunk tries to re-declare default; user choice and element identity stay
  compiler.write("\n<state count={1} />\n<text id=\"late\">More prose</text>")
  compiler.end()
  assert.equal(session.getState("v04").count, 7)
  assert.equal(mounted.element("sld1"), sliderEl)
  assert.equal(findDeep(mounted.element("sld1"), (e) => e.tagName === "INPUT" && e.getAttribute?.("type") === "range"), rangeInput)

  // Switch tab via delegated tablist click
  const tablist = findDeep(mounted.element("tabs1"), (e) => e.getAttribute?.("role") === "tablist")
  const secondTabBtn = allDeep(tablist, (e) => e.getAttribute?.("role") === "tab")[1]
  tablist.dispatchEvent("click", { target: secondTabBtn })
  assert.equal(session.getState("v04").tab, "b")
  assert.equal(findDeep(mounted.element("tabA"), (e) => e.getAttribute?.("role") === "tabpanel").hidden, true)
  assert.equal(findDeep(mounted.element("tabB"), (e) => e.getAttribute?.("role") === "tabpanel").hidden, false)

  mounted.dispose()

  // Explicit allowSandbox opt-in renders isolated iframe with sandbox="" and CSP
  const { root: root2 } = enhanceSyntheticDom()
  const mounted2 = mountSurface(root2, session, "v04", { allowSandbox: true })
  const iframe = findDeep(mounted2.element("sbx1"), (e) => e.tagName === "IFRAME")
  assert.ok(iframe, "sandbox iframe rendered when allowSandbox: true")
  assert.equal(iframe.getAttribute("sandbox"), "")
  assert.ok((iframe.getAttribute("srcdoc") ?? "").includes("default-src 'none'"))
  mounted2.dispose()
  compiler.dispose()
})

test("React Surface SSR renders all 12 new primitives cleanly with host components and default fallback", () => {
  const session = createSurfaceSession({ onAction() {} })
  const compiler = createStreamCompiler({ surfaceId: "ssr" })
  compiler.pipe(session)
  compiler.write(`<state n={4} tab="one" />
<card id="c" title="Card Title">
  <metric id="m" label="Metric Label" value={n * 3} unit="kg" />
  <badge id="b" text="Badge Text" tone="positive" />
  <slider id="sl" label="Slider Label" bind="n" min={0} max={10} />
  <stepper id="st" label="Stepper Label" bind="n" />
  <tabs id="ts" label="Tabs Label" bind="tab">
    <tab id="t1" label="Tab One" value="one"><text id="x1">Inside One</text></tab>
  </tabs>
  <diff id="df" label="Diff Label" before="a" after="b" />
  <timeline id="tl" label="Timeline Label" items={[{ label: "Done step", status: "done" }]} />
  <markdown id="md">Markdown body</markdown>
  <diagram id="dg" label="Diagram Label" kind="bar" values={{ a: 1, b: 2 }} />
  <sandbox id="sb" label="Sandbox Label" html="<p>Hi</p>" />
</card>`)
  compiler.end()

  // Default fallback SSR (zero host components) renders safe readable text without crashing
  const fallbackHtml = renderToStaticMarkup(createElement(Surface, { session, surfaceId: "ssr", components: {} }))
  for (const label of ["Card Title", "Metric Label", "Badge Text", "Slider Label", "Stepper Label", "Tabs Label", "Tab One", "Inside One", "Diff Label", "Timeline Label", "Markdown body", "Diagram Label", "Sandbox Label"]) {
    assert.ok(fallbackHtml.includes(label), `Missing fallback SSR text: ${label}`)
  }
  assert.ok(!fallbackHtml.includes("<iframe"), "fallback SSR never emits raw iframe")

  // Host-supplied React components render all 12 new primitives cleanly in SSR
  const hostComponents = {
    card: ({ node, children }) => createElement("section", { "data-card": node.props.title }, children),
    metric: ({ node }) => createElement("dl", null, createElement("dt", null, node.props.label), createElement("dd", null, `${node.props.value} ${node.props.unit}`)),
    badge: ({ node }) => createElement("span", { "data-badge": node.props.tone }, node.props.text),
    slider: ({ node }) => createElement("input", { type: "range", "aria-label": node.props.label, defaultValue: String(node.input?.value ?? 0) }),
    stepper: ({ node }) => createElement("input", { type: "number", "aria-label": node.props.label, defaultValue: String(node.input?.value ?? 0) }),
    tabs: ({ node, children }) => createElement("div", { "data-tabs": node.props.label }, children),
    tab: ({ node, children }) => createElement("div", { "data-tab": node.props.label }, children),
    diff: ({ node }) => createElement("div", { "data-diff": node.props.label }, `${node.props.before}->${node.props.after}`),
    timeline: ({ node }) => createElement("ol", { "aria-label": node.props.label }, (node.props.items ?? []).map((it, i) => createElement("li", { key: i }, it.label))),
    markdown: ({ node }) => createElement("div", { "data-md": "true" }, node.props.text),
    diagram: ({ node }) => createElement("figure", { "data-diagram": node.props.kind }, node.props.label),
    sandbox: ({ node }) => createElement("div", { "data-sandbox": node.props.label }, node.props.label),
    text: ({ node }) => createElement("p", null, node.props.text),
  }
  const ssrHtml = renderToStaticMarkup(createElement(Surface, { session, surfaceId: "ssr", components: hostComponents }))
  assert.ok(ssrHtml.includes("<dd>12 kg</dd>"))
  assert.ok(ssrHtml.includes('data-badge="positive">Badge Text'))
  assert.ok(ssrHtml.includes('type="range" aria-label="Slider Label" value="4"'))
  assert.ok(ssrHtml.includes('data-diff="Diff Label">a-&gt;b'))
  assert.ok(ssrHtml.includes('<li>Done step</li>'))
  assert.ok(ssrHtml.includes('data-diagram="bar">Diagram Label'))
  compiler.dispose()
})
