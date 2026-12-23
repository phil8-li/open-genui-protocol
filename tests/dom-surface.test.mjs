import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { mountSurface } from "../dist/dom.js"
import { Surface } from "../dist/react.js"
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
