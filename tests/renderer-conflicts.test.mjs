import test from "node:test"
import assert from "node:assert/strict"
import { createSyntheticDom } from "../fixtures/dom.mjs"
import {
  GENUI_MAX_ITEMS,
  GENUI_MAX_OPTIONS,
  GENUI_MAX_TEXT_LENGTH,
  SurfaceError,
  apply,
  classifyResyncReason,
  createDraftScope,
  createHistoryBuffer,
  createSurfaceObserver,
  disposeKeyed,
  renderKeyed,
  renderText,
  replay,
} from "../dist/index.js"

function startEvent(surfaceId, children, revision = 0) {
  return {
    type: "surface.started",
    data: { surfaceId, revision, root: { children } },
  }
}

function updateEvent(surfaceId, baseRevision, patch) {
  return {
    type: "surface.updated",
    data: { surfaceId, baseRevision, nextRevision: baseRevision + 1, patch },
  }
}

function completedEvent(surfaceId, revision) {
  return { type: "surface.completed", data: { surfaceId, revision } }
}

function failedEvent(surfaceId, revision, code = "upstream_timeout", message = "Timed out.") {
  return { type: "surface.failed", data: { surfaceId, revision, error: { code, message } } }
}

function resetStats(el) {
  el.mutationStats.textWrites = 0
  el.mutationStats.attrWrites = 0
  el.mutationStats.moves = 0
  el.mutationStats.inserts = 0
  el.mutationStats.removes = 0
}

// ---------------------------------------------------------------------------
// 1. Price + sorting/reordering + selectable options simultaneously while editing
// ---------------------------------------------------------------------------

test("simultaneous price update, sibling reordering (all directions), and option updates preserve focus, selection, draft, and 0 unrelated rerenders", () => {
  const { doc, root } = createSyntheticDom()
  const drafts = new Map()
  const observer = createSurfaceObserver()

  const initialItems = [
    { id: "title", type: "heading", text: "Checkout" },
    { id: "price", type: "text", text: "Total: $120.00" },
    { id: "static-1", type: "text", text: "Free returns within 30 days" },
    {
      id: "shipping",
      type: "field",
      label: "Shipping",
      value: "standard",
      options: [
        { value: "standard", label: "Standard ($5)" },
        { value: "express", label: "Express ($15)" },
        { value: "overnight", label: "Overnight ($30)" },
      ],
    },
    { id: "note", type: "field", label: "Delivery note", value: "", placeholder: "Instructions" },
    { id: "confirm", type: "button", text: "Place order" },
  ]

  let state = apply(undefined, startEvent("shop-1", initialItems), { observer })
  renderKeyed(root, state, { drafts, observer })

  const titleEl = root.queryByNodeId("title")
  const staticEl = root.queryByNodeId("static-1")
  const buttonEl = root.queryByNodeId("confirm")
  const noteContainer = root.queryByNodeId("note")
  const noteInput = noteContainer.children[1]
  const shippingSelect = root.queryByNodeId("shipping").children[1]

  // Verify synthetic DOM realistic selection reset on value assignment
  noteInput.focus()
  noteInput.value = "Gate code 9912"
  noteInput.dispatchEvent("input")
  noteInput.setSelectionRange(5, 9, "backward")
  assert.equal(doc.activeElement, noteInput)
  assert.equal(noteInput.selectionStart, 5)
  assert.equal(noteInput.selectionEnd, 9)
  assert.equal(noteInput.selectionDirection, "backward")

  // Reset mutation counters after initial mount
  for (const child of root.children) resetStats(child)
  resetStats(noteInput)

  // Patch 1: Move focused `note` from index 4 -> index 0 (end -> start) while updating price AND shipping options
  const reorderToStart = [
    { op: "remove", nodeId: "note" },
    { op: "insert", parentId: "shop-1", index: 0, node: initialItems[4] },
    { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "Total: $108.00" } },
    {
      op: "replace",
      nodeId: "shipping",
      node: {
        id: "shipping",
        type: "field",
        label: "Shipping",
        value: "standard",
        options: [
          { value: "standard", label: "Standard ($0 Promo)" },
          { value: "express", label: "Express ($12)" },
          { value: "pickup", label: "Pickup ($0)" },
        ],
      },
    },
  ]
  state = apply(state, updateEvent("shop-1", 0, reorderToStart), { observer })
  let lastMetrics = null
  renderKeyed(root, state, { drafts, observer, onMetrics: (m) => (lastMetrics = m) })

  assert.deepEqual(
    root.children.map((c) => c.getAttribute("data-node-id")),
    ["note", "title", "price", "static-1", "shipping", "confirm"],
  )
  // Focus, selection range, direction, element identity, and draft 100% preserved!
  assert.equal(root.children[0], noteContainer)
  assert.equal(root.children[0].children[1], noteInput)
  assert.equal(doc.activeElement, noteInput)
  assert.equal(noteInput.value, "Gate code 9912")
  assert.equal(noteInput.selectionStart, 5)
  assert.equal(noteInput.selectionEnd, 9)
  assert.equal(noteInput.selectionDirection, "backward")
  assert.equal(drafts.get("note"), "Gate code 9912")
  assert.equal(noteContainer.mutationStats.moves, 0)
  // Untouched nodes had ZERO text/attr writes and ZERO rerenders!
  assert.equal(titleEl.mutationStats.textWrites, 0)
  assert.equal(titleEl.mutationStats.attrWrites, 0)
  assert.equal(staticEl.mutationStats.textWrites, 0)
  assert.equal(staticEl.mutationStats.attrWrites, 0)
  assert.equal(buttonEl.mutationStats.textWrites, 0)
  assert.equal(buttonEl.mutationStats.attrWrites, 0)
  assert.equal(lastMetrics.rerenderedNodes, 2) // ONLY price + shipping
  assert.equal(lastMetrics.untouchedNodes, 4)
  assert.equal(lastMetrics.focusPreserved, true)
  assert.equal(lastMetrics.selectionPreserved, true)
  assert.equal(root.queryByNodeId("shipping").children[1], shippingSelect)
  assert.deepEqual(
    shippingSelect.options.map((o) => [o.value, o.textContent]),
    [
      ["standard", "Standard ($0 Promo)"],
      ["express", "Express ($12)"],
      ["pickup", "Pickup ($0)"],
    ],
  )

  // Patch 2: Move focused `note` from index 0 -> index 5 (start -> end) with forward selection
  noteInput.setSelectionRange(2, 7, "forward")
  state = apply(
    state,
    updateEvent("shop-1", 1, [
      { op: "remove", nodeId: "note" },
      { op: "insert", parentId: "shop-1", index: 5, node: initialItems[4] },
      { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "Total: $99.00" } },
    ]),
    { observer },
  )
  renderKeyed(root, state, { drafts, observer, onMetrics: (m) => (lastMetrics = m) })

  assert.deepEqual(
    root.children.map((c) => c.getAttribute("data-node-id")),
    ["title", "price", "static-1", "shipping", "confirm", "note"],
  )
  assert.equal(doc.activeElement, noteInput)
  assert.equal(noteInput.selectionStart, 2)
  assert.equal(noteInput.selectionEnd, 7)
  assert.equal(noteInput.selectionDirection, "forward")
  assert.equal(noteContainer.mutationStats.moves, 0)
  assert.equal(lastMetrics.rerenderedNodes, 1) // ONLY price
  assert.equal(lastMetrics.untouchedNodes, 5)
  assert.equal(lastMetrics.focusPreserved, true)
  assert.equal(lastMetrics.selectionPreserved, true)

  // Patch 3: Middle swap & reverse order around focused `note` (index 5 -> index 2)
  state = apply(
    state,
    updateEvent("shop-1", 2, [
      { op: "remove", nodeId: "confirm" },
      { op: "remove", nodeId: "title" },
      { op: "remove", nodeId: "note" },
      { op: "insert", parentId: "shop-1", index: 0, node: initialItems[5] },
      { op: "insert", parentId: "shop-1", index: 2, node: initialItems[4] },
      { op: "insert", parentId: "shop-1", index: 5, node: initialItems[0] },
    ]),
    { observer },
  )
  renderKeyed(root, state, { drafts, observer, onMetrics: (m) => (lastMetrics = m) })

  assert.deepEqual(
    root.children.map((c) => c.getAttribute("data-node-id")),
    ["confirm", "price", "note", "static-1", "shipping", "title"],
  )
  assert.equal(doc.activeElement, noteInput)
  assert.equal(noteInput.selectionStart, 2)
  assert.equal(noteInput.selectionEnd, 7)
  assert.equal(noteInput.selectionDirection, "forward")
  assert.equal(noteContainer.mutationStats.moves, 0)
  assert.equal(lastMetrics.rerenderedNodes, 0) // Pure reorder: 0 content rerenders!
  assert.equal(lastMetrics.untouchedNodes, 6)
  assert.equal(lastMetrics.focusPreserved, true)
  assert.equal(lastMetrics.selectionPreserved, true)
})

// ---------------------------------------------------------------------------
// 2. Selectable options validation, in-place reconciliation, and renderText
// ---------------------------------------------------------------------------

test("FieldItem selectable options validate strictly and render cleanly in DOM and renderText", () => {
  // Valid upper limit (GENUI_MAX_OPTIONS === 128) accepted
  assert.equal(GENUI_MAX_OPTIONS, 128)
  const maxOpts = Array.from({ length: GENUI_MAX_OPTIONS }, (_, i) => ({
    value: `opt-${i}`,
    label: `Option ${i}`,
    disabled: i === 127,
  }))
  const okState = apply(
    undefined,
    startEvent("s-opts", [{ id: "sel", type: "field", label: "Pick", value: "opt-0", options: maxOpts }]),
  )
  assert.equal(okState.items[0].options.length, 128)

  // Invalid options rejected with invalid_item
  const invalidOptionCases = [
    "not-an-array",
    Array.from({ length: GENUI_MAX_OPTIONS + 1 }, (_, i) => ({ value: `v${i}`, label: `L${i}` })),
    [null],
    [{ value: "a" }], // missing label
    [{ label: "A" }], // missing value
    [{ value: "a", label: "A", extra: true }], // extra key
    [{ value: "a", label: "A", disabled: "yes" }], // non-boolean disabled
    [{ value: "a", label: "A" }, { value: "a", label: "Duplicate" }], // duplicate value
    [{ value: "x".repeat(GENUI_MAX_TEXT_LENGTH + 1), label: "Too long" }],
    [{ value: "ok", label: "x".repeat(GENUI_MAX_TEXT_LENGTH + 1) }],
  ]
  for (const badOpts of invalidOptionCases) {
    assert.throws(
      () =>
        apply(
          undefined,
          startEvent("s-bad", [{ id: "sel", type: "field", label: "Pick", options: badOpts }]),
        ),
      (err) => err instanceof SurfaceError && err.code === "invalid_item",
    )
  }

  // Live editing of <select> while options update
  const { doc, root } = createSyntheticDom()
  const drafts = new Map()
  const draftCalls = []
  const opts = { drafts, onDraft: (id, v) => draftCalls.push([id, v]) }

  let state = apply(
    undefined,
    startEvent("ship-form", [
      {
        id: "shipping",
        type: "field",
        label: "Shipping",
        value: "standard",
        options: [
          { value: "standard", label: "Standard" },
          { value: "express", label: "Express" },
          { value: "overnight", label: "Overnight" },
        ],
      },
    ]),
  )
  renderKeyed(root, state, opts)

  const wrapper = root.queryByNodeId("shipping")
  assert.equal(wrapper.getAttribute("data-field-control"), "select")
  const selectEl = wrapper.children[1]
  assert.equal(selectEl.tagName, "SELECT")
  assert.equal(selectEl.value, "standard")
  assert.equal(selectEl.listenerCount("change"), 1)
  assert.equal(selectEl.listenerCount("blur"), 1)
  assert.equal(selectEl.totalListenerCount(), 2)

  // User focuses <select> and picks "express"
  selectEl.focus()
  selectEl.value = "express"
  selectEl.dispatchEvent("change")
  assert.equal(drafts.get("shipping"), "express")
  assert.deepEqual(draftCalls, [["shipping", "express"]])

  // renderText with options + user draft
  assert.equal(
    renderText(state, { drafts }),
    "Shipping: Express [Standard, Express, Overnight]",
  )

  const optExpressBefore = selectEl.options[1]

  // Update 1: rename "express" label, add "pickup", remove unrelated "overnight"
  state = apply(
    state,
    updateEvent("ship-form", 0, [
      {
        op: "replace",
        nodeId: "shipping",
        node: {
          id: "shipping",
          type: "field",
          label: "Shipping speed",
          value: "standard",
          options: [
            { value: "standard", label: "Standard (Free)" },
            { value: "express", label: "Express (2-day)" },
            { value: "pickup", label: "Store Pickup" },
          ],
        },
      },
    ]),
  )
  renderKeyed(root, state, opts)

  assert.equal(root.queryByNodeId("shipping"), wrapper)
  assert.equal(wrapper.children[1], selectEl)
  assert.equal(doc.activeElement, selectEl) // Focus preserved!
  assert.equal(selectEl.value, "express") // User draft preserved!
  assert.equal(drafts.get("shipping"), "express")
  assert.equal(selectEl.options[1], optExpressBefore) // <option> reconciled in-place!
  assert.equal(selectEl.options[1].textContent, "Express (2-day)")
  assert.equal(
    renderText(state, { drafts }),
    "Shipping speed: Express (2-day) [Standard (Free), Express (2-day), Store Pickup]",
  )

  // Update 2: Selected option ("express") gets disabled -> reconciles cleanly to enabled serverValue
  state = apply(
    state,
    updateEvent("ship-form", 1, [
      {
        op: "replace",
        nodeId: "shipping",
        node: {
          id: "shipping",
          type: "field",
          label: "Shipping speed",
          value: "pickup",
          options: [
            { value: "standard", label: "Standard (Free)" },
            { value: "express", label: "Express (Sold out)", disabled: true },
            { value: "pickup", label: "Store Pickup" },
          ],
        },
      },
    ]),
  )
  renderKeyed(root, state, opts)

  assert.equal(doc.activeElement, selectEl) // Focus still preserved!
  assert.equal(selectEl.options[1].disabled, true)
  assert.equal(selectEl.value, "pickup") // Fell back to enabled server value!
  assert.equal(drafts.has("shipping"), false) // Stale invalid draft cleared!

  // Update 3: User picks "pickup", then server removes "pickup" -> falls back to first enabled ("standard")
  selectEl.value = "pickup"
  selectEl.dispatchEvent("change")
  assert.equal(drafts.get("shipping"), "pickup")

  state = apply(
    state,
    updateEvent("ship-form", 2, [
      {
        op: "replace",
        nodeId: "shipping",
        node: {
          id: "shipping",
          type: "field",
          label: "Shipping speed",
          value: "pickup", // also gone
          options: [{ value: "standard", label: "Standard (Free)" }],
        },
      },
    ]),
  )
  renderKeyed(root, state, opts)

  assert.equal(doc.activeElement, selectEl)
  assert.equal(selectEl.value, "standard")
  assert.equal(selectEl.options.length, 1)

  // Update 4: Switching field control kind from <select> -> text <input> disposes old listener
  state = apply(
    state,
    updateEvent("ship-form", 3, [
      {
        op: "replace",
        nodeId: "shipping",
        node: { id: "shipping", type: "field", label: "Custom courier", value: "DHL" },
      },
    ]),
  )
  renderKeyed(root, state, opts)

  assert.equal(selectEl.totalListenerCount(), 0)
  const newWrapper = root.queryByNodeId("shipping")
  assert.notEqual(newWrapper, wrapper)
  assert.equal(newWrapper.getAttribute("data-field-control"), "input")
  assert.equal(newWrapper.children[1].tagName, "INPUT")
  assert.equal(newWrapper.children[1].value, "DHL")
  assert.equal(newWrapper.children[1].totalListenerCount(), 5)

  disposeKeyed(root)
  assert.equal(newWrapper.children[1].totalListenerCount(), 0)
})

// ---------------------------------------------------------------------------
// 3. Multi-form parallel (3 concurrent forms + 1,000 isolated instances)
// ---------------------------------------------------------------------------

test("3 concurrent forms and 1,000 isolated instances keep focus, selection, drafts, and observers strictly isolated", () => {
  const scope = createDraftScope()

  // 3 concurrent live forms with simultaneous price + sort + option updates
  const forms = [0, 1, 2].map((idx) => {
    const id = `form-${idx}`
    const { doc, root } = createSyntheticDom()
    const observer = createSurfaceObserver()
    const drafts = scope.forSurface(id)
    const state = apply(
      undefined,
      startEvent(id, [
        { id: "price", type: "text", text: `$${(idx + 1) * 10}` },
        { id: "note", type: "field", label: `Note ${idx}`, value: "" },
        {
          id: "plan",
          type: "field",
          label: "Plan",
          value: "basic",
          options: [
            { value: "basic", label: "Basic" },
            { value: "pro", label: "Pro" },
          ],
        },
      ]),
      { observer },
    )
    renderKeyed(root, state, { drafts, observer })
    const noteInput = root.queryByNodeId("note").children[1]
    noteInput.focus()
    noteInput.value = `user-${idx}-draft`
    noteInput.dispatchEvent("input")
    noteInput.setSelectionRange(idx + 1, idx + 5, idx % 2 === 0 ? "forward" : "backward")
    return { idx, id, doc, root, observer, drafts, state, noteInput }
  })

  for (const f of forms) {
    const noteItem = f.state.items[1]
    f.state = apply(
      f.state,
      updateEvent(f.id, 0, [
        { op: "remove", nodeId: "note" },
        { op: "insert", parentId: f.id, index: 0, node: noteItem },
        { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: `$${(f.idx + 1) * 11}` } },
        {
          op: "replace",
          nodeId: "plan",
          node: {
            id: "plan",
            type: "field",
            label: "Plan",
            value: "pro",
            options: [
              { value: "basic", label: `Basic-${f.idx}` },
              { value: "pro", label: `Pro-${f.idx}` },
            ],
          },
        },
      ]),
      { observer: f.observer },
    )
    renderKeyed(f.root, f.state, { drafts: f.drafts, observer: f.observer })
  }

  for (const f of forms) {
    assert.equal(f.doc.activeElement, f.noteInput)
    assert.equal(f.noteInput.value, `user-${f.idx}-draft`)
    assert.equal(f.noteInput.selectionStart, f.idx + 1)
    assert.equal(f.noteInput.selectionEnd, f.idx + 5)
    assert.equal(f.noteInput.selectionDirection, f.idx % 2 === 0 ? "forward" : "backward")
    assert.equal(f.drafts.get("note"), `user-${f.idx}-draft`)
    assert.equal(f.root.queryByNodeId("price").textContent, `$${(f.idx + 1) * 11}`)
    assert.equal(f.root.queryByNodeId("plan").children[1].value, "pro")
    assert.equal(f.observer.stats().appliedEvents, 2)
    assert.equal(f.observer.stats().renderCount, 2)
    disposeKeyed(f.root)
    assert.equal(f.noteInput.totalListenerCount(), 0)
  }

  // 1,000 isolated instances
  const instances = Array.from({ length: 1000 }, (_, i) => {
    const id = `iso:${i}`
    const { doc, root } = createSyntheticDom()
    const observer = createSurfaceObserver()
    const drafts = scope.forSurface(id)
    let state = apply(
      undefined,
      startEvent(id, [
        { id: "price", type: "text", text: "$1" },
        { id: "note", type: "field", label: "Note", value: "" },
      ]),
      { observer },
    )
    renderKeyed(root, state, { drafts, observer })
    const input = root.queryByNodeId("note").children[1]
    input.focus()
    input.value = `draft-${i}`
    input.dispatchEvent("input")
    input.setSelectionRange(1, 4, "forward")
    state = apply(
      state,
      updateEvent(id, 0, [
        { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: `$${i + 2}` } },
      ]),
      { observer },
    )
    renderKeyed(root, state, { drafts, observer })
    return { i, id, doc, root, observer, drafts, input }
  })

  for (const inst of instances) {
    assert.equal(inst.doc.activeElement, inst.input)
    assert.equal(inst.input.value, `draft-${inst.i}`)
    assert.equal(inst.input.selectionStart, 1)
    assert.equal(inst.input.selectionEnd, 4)
    assert.equal(inst.drafts.get("note"), `draft-${inst.i}`)
    assert.equal(inst.root.queryByNodeId("price").textContent, `$${inst.i + 2}`)
    assert.equal(inst.observer.stats().deltaRenders, 1)
    disposeKeyed(inst.root)
    assert.equal(inst.input.totalListenerCount(), 0)
  }
})

// ---------------------------------------------------------------------------
// 4. IME composition protection (Chrome AND Firefox/WebKit event order)
// ---------------------------------------------------------------------------

test("IME composition protects preedit across mid-composition updates, reorders, and draft clears for BOTH Chrome and Firefox/WebKit event orders", () => {
  for (const browserOrder of ["chrome", "firefox-webkit"]) {
    const { doc, root } = createSyntheticDom()
    const drafts = new Map([["note", "Hello "]])
    const draftEvents = []
    const compEvents = []
    const observer = createSurfaceObserver()
    const opts = {
      drafts,
      observer,
      onDraft: (id, val) => draftEvents.push([id, val]),
      onComposition: (id, phase, data) => compEvents.push([id, phase, data]),
    }

    let state = apply(
      undefined,
      startEvent("ime-surf", [
        { id: "price", type: "text", text: "$50" },
        { id: "note", type: "field", label: "Note", value: "server-default" },
      ]),
    )
    renderKeyed(root, state, opts)

    const container = root.queryByNodeId("note")
    const input = container.children[1]
    assert.equal(input.value, "Hello ")
    assert.equal(input.listenerCount("input"), 1)
    assert.equal(input.listenerCount("compositionstart"), 1)
    assert.equal(input.listenerCount("compositionupdate"), 1)
    assert.equal(input.listenerCount("compositionend"), 1)
    assert.equal(input.listenerCount("blur"), 1)
    assert.equal(input.totalListenerCount(), 5)

    input.focus()
    resetStats(container)

    // Start CJK IME composition
    input.dispatchEvent("compositionstart", { data: "" })
    input.value = "Hello ni"
    input.dispatchEvent("compositionupdate", { data: "ni" })
    input.dispatchEvent("input")
    input.value = "Hello nihao"
    input.dispatchEvent("compositionupdate", { data: "nihao" })
    input.dispatchEvent("input")

    // During preedit: drafts retains last accepted draft, onDraft NOT called for preedit
    assert.equal(drafts.get("note"), "Hello ")
    assert.deepEqual(draftEvents, [])

    // MID-COMPOSITION: host clears drafts, server updates price (delta) AND updates note server value + reorders note to index 0!
    drafts.clear()
    state = apply(
      state,
      updateEvent("ime-surf", 0, [
        { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$45" } },
      ]),
    )
    let deltaMetrics = null
    renderKeyed(root, state, { ...opts, onMetrics: (m) => (deltaMetrics = m) })
    assert.equal(deltaMetrics.mode, "delta")
    assert.equal(deltaMetrics.composingPreserved, true)
    assert.equal(input.value, "Hello nihao") // Preedit NEVER clobbered on delta!

    // Full reconcile with reorder + server value change while STILL composing
    state = apply(
      state,
      updateEvent("ime-surf", 1, [
        { op: "remove", nodeId: "note" },
        {
          op: "insert",
          parentId: "ime-surf",
          index: 0,
          node: { id: "note", type: "field", label: "Updated Note", value: "server-overwrite" },
        },
      ]),
    )
    let fullMetrics = null
    renderKeyed(root, state, { ...opts, onMetrics: (m) => (fullMetrics = m) })
    assert.equal(fullMetrics.mode, "full")
    assert.equal(fullMetrics.focusPreserved, true)
    assert.equal(fullMetrics.composingPreserved, true)
    assert.equal(root.children[0], container)
    assert.equal(container.children[0].textContent, "Updated Note")
    assert.equal(container.mutationStats.moves, 0) // Composing container NEVER moved!
    assert.equal(doc.activeElement, input)
    assert.equal(input.value, "Hello nihao") // Preedit STILL untouched!

    // Commit IME text
    if (browserOrder === "chrome") {
      // Chrome: input (preedit/committed) -> compositionend
      input.value = "Hello 你好"
      input.dispatchEvent("input")
      assert.deepEqual(draftEvents, []) // Still deferred until compositionend
      input.dispatchEvent("compositionend", { data: "你好" })
    } else {
      // Firefox/WebKit: compositionend -> trailing input with identical value
      input.value = "Hello 你好"
      input.dispatchEvent("compositionend", { data: "你好" })
      input.dispatchEvent("input")
    }

    // Committed exactly ONCE for BOTH browser orders!
    assert.equal(drafts.get("note"), "Hello 你好")
    assert.deepEqual(draftEvents, [["note", "Hello 你好"]])
    assert.deepEqual(compEvents, [
      ["note", "start", ""],
      ["note", "update", "ni"],
      ["note", "update", "nihao"],
      ["note", "end", "你好"],
    ])

    // Subsequent normal input works immediately (including typing then reverting to same value)
    input.value = "Hello 你好!"
    input.dispatchEvent("input")
    input.value = "Hello 你好"
    input.dispatchEvent("input")
    assert.deepEqual(draftEvents, [
      ["note", "Hello 你好"],
      ["note", "Hello 你好!"],
      ["note", "Hello 你好"],
    ])

    disposeKeyed(root)
    assert.equal(input.totalListenerCount(), 0)
  }
})

// ---------------------------------------------------------------------------
// 5. Field delete & recreate (cross-revision AND same-batch)
// ---------------------------------------------------------------------------

test("field delete & recreate handles cross-revision removal/re-insertion and same-batch reorder vs type changes", () => {
  const { doc, root } = createSyntheticDom()
  const drafts = new Map()
  const draftCalls = []
  const opts = { drafts, onDraft: (id, v) => draftCalls.push([id, v]) }

  // (a) Cross-revision remove -> render -> re-insert -> render
  let state = apply(
    undefined,
    startEvent("del-recreate", [
      { id: "h", type: "heading", text: "Form" },
      { id: "note", type: "field", label: "Note", value: "initial" },
    ]),
  )
  renderKeyed(root, state, opts)
  const oldInput = root.queryByNodeId("note").children[1]
  oldInput.focus()
  oldInput.value = "saved-draft"
  oldInput.dispatchEvent("input")
  oldInput.setSelectionRange(2, 6, "forward")

  // Remove field across revision
  state = apply(state, updateEvent("del-recreate", 0, [{ op: "remove", nodeId: "note" }]))
  renderKeyed(root, state, opts)

  assert.equal(root.queryByNodeId("note"), undefined)
  assert.equal(doc.activeElement, null)
  assert.equal(oldInput.selectionStart, 0)
  assert.equal(oldInput.selectionEnd, 0)
  assert.equal(oldInput.totalListenerCount(), 0)

  // Detached input events are completely ignored
  oldInput.value = "ghost-input"
  oldInput.dispatchEvent("input")
  oldInput.dispatchEvent("compositionend", { data: "ghost" })
  assert.equal(drafts.get("note"), "saved-draft")
  assert.equal(draftCalls.length, 1)

  // Re-insert same ID -> new DOM element, fresh listeners, retained draft restored
  state = apply(
    state,
    updateEvent("del-recreate", 1, [
      {
        op: "insert",
        parentId: "del-recreate",
        index: 1,
        node: { id: "note", type: "field", label: "Note", value: "server-v2" },
      },
    ]),
  )
  renderKeyed(root, state, opts)
  const newInput = root.queryByNodeId("note").children[1]
  assert.notEqual(newInput, oldInput)
  assert.equal(newInput.totalListenerCount(), 5)
  assert.equal(newInput.value, "saved-draft")

  // Clear drafts, remove & re-insert -> server value used
  drafts.clear()
  state = apply(state, updateEvent("del-recreate", 2, [{ op: "remove", nodeId: "note" }]))
  renderKeyed(root, state, opts)
  assert.equal(newInput.totalListenerCount(), 0)
  state = apply(
    state,
    updateEvent("del-recreate", 3, [
      {
        op: "insert",
        parentId: "del-recreate",
        index: 1,
        node: { id: "note", type: "field", label: "Note", value: "server-v3" },
      },
    ]),
  )
  renderKeyed(root, state, opts)
  const freshInput = root.queryByNodeId("note").children[1]
  assert.equal(freshInput.value, "server-v3")

  // (b) Same-batch remove + insert: reorder preserves element/focus; type changes cleanly dispose & remount
  freshInput.focus()
  freshInput.value = "edited-v3"
  freshInput.dispatchEvent("input")
  freshInput.setSelectionRange(1, 5, "forward")

  // Same-batch reorder (field stays field/input)
  state = apply(
    state,
    updateEvent("del-recreate", 4, [
      { op: "remove", nodeId: "note" },
      {
        op: "insert",
        parentId: "del-recreate",
        index: 0,
        node: { id: "note", type: "field", label: "Note", value: "server-v3" },
      },
    ]),
  )
  renderKeyed(root, state, opts)
  assert.equal(root.children[0].children[1], freshInput)
  assert.equal(doc.activeElement, freshInput)
  assert.equal(freshInput.selectionStart, 1)
  assert.equal(freshInput.selectionEnd, 5)

  // Same-batch type change: field (input) -> field (select)
  state = apply(
    state,
    updateEvent("del-recreate", 5, [
      { op: "remove", nodeId: "note" },
      {
        op: "insert",
        parentId: "del-recreate",
        index: 0,
        node: {
          id: "note",
          type: "field",
          label: "Preset note",
          value: "gate",
          options: [
            { value: "gate", label: "Leave at gate" },
            { value: "door", label: "Leave at door" },
          ],
        },
      },
    ]),
  )
  renderKeyed(root, state, opts)
  assert.equal(freshInput.totalListenerCount(), 0)
  const selectEl = root.children[0].children[1]
  assert.equal(selectEl.tagName, "SELECT")
  assert.equal(selectEl.value, "gate")
  assert.equal(selectEl.totalListenerCount(), 2)

  // Same-batch type change: field (select) -> text
  state = apply(
    state,
    updateEvent("del-recreate", 6, [
      { op: "remove", nodeId: "note" },
      { op: "insert", parentId: "del-recreate", index: 0, node: { id: "note", type: "text", text: "Locked note" } },
    ]),
  )
  renderKeyed(root, state, opts)
  assert.equal(selectEl.totalListenerCount(), 0)
  assert.equal(root.children[0].tagName, "P")
  assert.equal(root.children[0].textContent, "Locked note")

  // Same-batch type change: text -> field (input)
  state = apply(
    state,
    updateEvent("del-recreate", 7, [
      { op: "remove", nodeId: "note" },
      { op: "insert", parentId: "del-recreate", index: 0, node: { id: "note", type: "field", label: "Reopened", value: "ok" } },
    ]),
  )
  renderKeyed(root, state, opts)
  assert.equal(root.children[0].getAttribute("data-node-type"), "field")
  assert.equal(root.children[0].children[1].tagName, "INPUT")
  assert.equal(root.children[0].children[1].totalListenerCount(), 5)
  disposeKeyed(root)
  assert.equal(root.children[0].children[1].totalListenerCount(), 0)
})

// ---------------------------------------------------------------------------
// 6. Revision conflict replay policies ("strict", "drop-stale", "resync")
// ---------------------------------------------------------------------------

test("replay conflict policies: strict throws, drop-stale drops duplicates and throws gaps, resync holds snapshot and recovers on fresh start", () => {
  // classifyResyncReason unit checks
  assert.equal(classifyResyncReason("stale_revision", { baseRevision: 5, currentRevision: 2 }), "revision_gap")
  assert.equal(classifyResyncReason("stale_revision", { baseRevision: 1, currentRevision: 2 }), "stale_revision")
  assert.equal(classifyResyncReason("stale_revision", { baseRevision: 5, currentRevision: 2, terminal: true }), "terminal_mismatch")
  assert.equal(classifyResyncReason("unknown_node"), "unknown_node")
  assert.equal(classifyResyncReason("event_too_large"), "event_too_large")
  assert.equal(classifyResyncReason("too_many_items"), "too_many_items")

  const ev0 = startEvent("order", [{ id: "price", type: "text", text: "$10" }], 0)
  const ev1 = updateEvent("order", 0, [{ op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$11" } }])
  const ev2 = updateEvent("order", 1, [{ op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$12" } }])
  const evGap = updateEvent("order", 4, [{ op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$15" } }])
  const evAfterGap = updateEvent("order", 5, [{ op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$16" } }])
  const evBadBatch = updateEvent("order", 6, [
    { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$99" } },
    { op: "remove", nodeId: "missing-node" },
  ])
  const evResyncSnap = startEvent("order", [{ id: "price", type: "text", text: "$20 (resynced)" }], 6)
  const evResyncSnapZero = startEvent("order", [{ id: "price", type: "text", text: "$25 (reset-0)" }], 0)
  const evAfterReset = updateEvent("order", 0, [{ op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$26" } }])

  // (a) "strict": throws on duplicate stale AND on forward gap
  {
    const observer = createSurfaceObserver()
    const conflicts = []
    assert.throws(
      () => replay([ev0, ev1, ev1], { conflictPolicy: "strict", observer, onConflict: (d) => conflicts.push(d) }),
      (err) => err instanceof SurfaceError && err.code === "stale_revision",
    )
    assert.equal(conflicts.length, 1)
    assert.equal(conflicts[0].outcome, "rejected")
    assert.equal(conflicts[0].rejectionCategory, "stale_revision")
    assert.equal(conflicts[0].resyncReason, "stale_revision")
    assert.equal(observer.stats().rejectedEvents, 1)

    const gapConflicts = []
    assert.throws(
      () => replay([ev0, ev1, evGap], { conflictPolicy: "strict", onConflict: (d) => gapConflicts.push(d) }),
      (err) => err instanceof SurfaceError && err.code === "stale_revision",
    )
    assert.equal(gapConflicts[0].resyncReason, "revision_gap")
  }

  // (b) "drop-stale": drops duplicate updates, duplicate start, stale terminals, and duplicate close; throws on forward gap
  {
    const observer = createSurfaceObserver()
    const conflicts = []
    const res = replay(
      [
        ev0,
        ev0, // duplicate start -> drop
        ev1,
        ev1, // duplicate update -> drop
        ev2,
        ev1, // past update -> drop
        completedEvent("order", 1), // stale terminal (< 2) -> drop
        completedEvent("order", 2), // valid terminal -> apply
        completedEvent("order", 2), // duplicate terminal on closed surface -> drop
        ev2, // stale update after close -> drop
      ],
      { conflictPolicy: "drop-stale", observer, onConflict: (d) => conflicts.push(d) },
    )
    assert.equal(res.final.revision, 2)
    assert.equal(res.final.status, "completed")
    assert.equal(res.final.items[0].text, "$12")
    assert.equal(res.snapshots.length, 4) // rev 0, rev 1, rev 2, completed rev 2
    assert.equal(conflicts.length, 6)
    assert.ok(conflicts.every((c) => c.outcome === "dropped"))
    assert.equal(observer.stats().droppedEvents, 6)
    assert.equal(observer.stats().appliedEvents, 4)

    // Forward gap MUST throw under drop-stale
    assert.throws(
      () => replay([ev0, ev1, evGap], { conflictPolicy: "drop-stale" }),
      (err) => err instanceof SurfaceError && err.code === "stale_revision",
    )
    // Forward terminal mismatch MUST throw under drop-stale
    const termConflicts = []
    assert.throws(
      () => replay([ev0, ev1, completedEvent("order", 5)], { conflictPolicy: "drop-stale", onConflict: (d) => termConflicts.push(d) }),
      (err) => err instanceof SurfaceError && err.code === "stale_revision",
    )
    assert.equal(termConflicts[0].resyncReason, "terminal_mismatch")
  }

  // (c) "resync": drops stale, holds last valid snapshot across gap / failed batch / over-budget, recovers on fresh start
  {
    const observer = createSurfaceObserver()
    const conflicts = []
    const overBudget = updateEvent("order", 6, [
      { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "x".repeat(4000) } },
    ])
    const res = replay(
      [
        ev0,
        ev1,
        ev1, // stale duplicate -> dropped without resync
        evGap, // forward gap -> resync_required (last valid snapshot remains rev 1!)
        evAfterGap, // ignored while resyncRequired
        evResyncSnap, // fresh snapshot at rev 6 -> resynced!
        evBadBatch, // failed batch (unknown_node) -> resync_required (last valid snapshot remains rev 6!)
        completedEvent("order", 6), // ignored while resyncRequired
        evResyncSnapZero, // fresh snapshot resetting revision to 0 -> resynced (even with maxSnapshots!)
        evAfterReset, // rev 1 applied cleanly!
        failedEvent("order", 1, "provider_down", "Upstream down"), // records surface_failed
        startEvent("order", [{ id: "price", type: "text", text: "$30 (recovered from failure)" }], 2), // resync from failed!
        overBudget, // event_too_large with maxBytes: 512 -> resync_required
        startEvent("order", [{ id: "price", type: "text", text: "$35 (final)" }], 3),
        completedEvent("order", 3),
      ],
      {
        conflictPolicy: "resync",
        maxBytes: 512,
        maxSnapshots: 4,
        observer,
        onConflict: (d) => conflicts.push(d),
      },
    )

    assert.equal(res.final.revision, 3)
    assert.equal(res.final.status, "completed")
    assert.equal(res.final.items[0].text, "$35 (final)")
    assert.ok(res.snapshots.length <= 4)

    const stats = observer.stats()
    assert.equal(stats.resyncRequests, 3) // gap, bad batch, over-budget
    assert.equal(stats.resyncCompletions, 4) // rev 6, reset-0, recover-from-failed, rev 3
    assert.equal(stats.rejectionsByCategory.stale_revision, 2) // 1 stale drop + 1 gap
    assert.equal(stats.rejectionsByCategory.unknown_node, 1)
    assert.equal(stats.rejectionsByCategory.event_too_large, 1)

    const outcomes = conflicts.map((c) => [c.outcome, c.resyncReason])
    assert.deepEqual(outcomes, [
      ["dropped", "stale_revision"],
      ["resync_required", "revision_gap"],
      ["dropped", null],
      ["resynced", "snapshot_reset"],
      ["resync_required", "unknown_node"],
      ["dropped", null],
      ["resynced", "snapshot_reset"],
      ["resynced", "snapshot_reset"],
      ["resync_required", "event_too_large"],
      ["resynced", "snapshot_reset"],
    ])
  }

  // Verify surface.failed directly records resyncReason: "surface_failed" in observer
  {
    const observer = createSurfaceObserver()
    let s = apply(undefined, ev0, { observer })
    s = apply(s, failedEvent("order", 0), { observer })
    assert.equal(s.status, "failed")
    assert.equal(observer.stats().lastResyncReason, "surface_failed")
  }
})

// ---------------------------------------------------------------------------
// 7. Observability, 128-item delta fast path (writable + immutable), subscribe/unsubscribe
// ---------------------------------------------------------------------------

test("SurfaceObserver tracks exact 128-item delta metrics (1 rerendered / 127 untouched), immutable freezing, and clean subscriptions", () => {
  for (const immutable of [false, true]) {
    const { doc, root } = createSyntheticDom()
    const drafts = new Map()
    const observer = createSurfaceObserver()
    const seenEvents = []

    const unsub1 = observer.subscribe((ev) => seenEvents.push(ev.type))
    const unsubSelf = observer.subscribe(() => {
      unsubSelf()
    })
    const unsubThrow = observer.subscribe(() => {
      throw new Error("subscriber failure must be isolated")
    })
    assert.equal(observer.stats().subscriberCount, 3)

    const children = [
      { id: "note", type: "field", label: "Note", value: "" },
      ...Array.from({ length: 126 }, (_, i) => ({ id: `t${i}`, type: "text", text: `Row ${i}` })),
      { id: "price", type: "text", text: "$100" },
    ]
    assert.equal(children.length, GENUI_MAX_ITEMS)

    let state = apply(undefined, startEvent("obs-128", children), { immutable, observer })
    if (immutable) {
      assert.equal(Object.isFrozen(state), true)
      assert.equal(Object.isFrozen(state.items), true)
      assert.equal(Object.isFrozen(state.items[0]), true)
      assert.throws(() => {
        state.items[127].text = "mutated"
      }, TypeError)
    }

    renderKeyed(root, state, { drafts, observer })
    assert.equal(observer.stats().subscriberCount, 2) // unsubSelf removed itself safely

    const input = root.children[0].children[1]
    input.focus()
    input.value = "Keep me"
    input.dispatchEvent("input")
    input.setSelectionRange(2, 5, "forward")

    for (const child of root.children) resetStats(child)

    // Single price replacement in 128 items -> delta fast path!
    state = apply(
      state,
      updateEvent("obs-128", 0, [
        { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$95" } },
      ]),
      { immutable, observer },
    )
    let deltaMetrics = null
    renderKeyed(root, state, { drafts, observer, onMetrics: (m) => (deltaMetrics = m) })

    assert.equal(deltaMetrics.mode, "delta")
    assert.equal(deltaMetrics.changedNodes, 1)
    assert.equal(deltaMetrics.rerenderedNodes, 1)
    assert.equal(deltaMetrics.untouchedNodes, 127)
    assert.equal(deltaMetrics.createdNodes, 0)
    assert.equal(deltaMetrics.updatedNodes, 1)
    assert.equal(deltaMetrics.removedNodes, 0)
    assert.equal(deltaMetrics.movedNodes, 0)
    assert.equal(deltaMetrics.focusPreserved, true)
    assert.equal(deltaMetrics.selectionPreserved, true)
    assert.equal(deltaMetrics.composingPreserved, true)
    assert.equal(deltaMetrics.activeListeners, 5)

    // Verify 0 DOM writes on all 127 untouched nodes
    for (let i = 0; i < 127; i += 1) {
      assert.equal(root.children[i].mutationStats.textWrites, 0)
      assert.equal(root.children[i].mutationStats.attrWrites, 0)
    }
    assert.equal(root.children[127].mutationStats.textWrites, 1)
    assert.equal(root.children[127].mutationStats.attrWrites, 0)
    assert.equal(doc.activeElement, input)
    assert.equal(input.selectionStart, 2)
    assert.equal(input.selectionEnd, 5)

    const stats = observer.stats()
    assert.equal(stats.applyCount, 2)
    assert.equal(stats.appliedEvents, 2)
    assert.equal(stats.lastChangedNodes, 1)
    assert.equal(stats.totalChangedNodes, 129)
    assert.equal(stats.renderCount, 2)
    assert.equal(stats.fullRenders, 1)
    assert.equal(stats.deltaRenders, 1)
    assert.equal(stats.lastRerenderedNodes, 1)
    assert.equal(stats.lastUntouchedNodes, 127)
    assert.deepEqual(seenEvents, ["apply", "render", "apply", "render"])

    // Idempotent unsubscribe brings subscriberCount to 0
    unsub1()
    unsub1()
    unsubThrow()
    assert.equal(observer.stats().subscriberCount, 0)

    observer.reset()
    assert.equal(observer.stats().applyCount, 0)
    assert.equal(observer.stats().renderCount, 0)
    assert.equal(observer.stats().lastRenderMetrics, null)
    disposeKeyed(root)
  }
})

// ---------------------------------------------------------------------------
// 8. Unknown node fallback, XSS/script non-execution, and action gating
// ---------------------------------------------------------------------------

test("unknown nodes and XSS/script/proto payloads render safely as plain text and actions require completed status + host onSelect", () => {
  const { root } = createSyntheticDom()
  const xssPayloads = [
    "<script>alert(1)</script>",
    "javascript:alert(1)",
    '<img src=x onerror="alert(1)">',
  ]

  // Prototype pollution and function values rejected at protocol boundary without mutating state
  const base = apply(
    undefined,
    startEvent("sec", [
      { id: "h", type: "heading", text: xssPayloads[0] },
      { id: "t", type: "text", text: xssPayloads[1] },
      {
        id: "f",
        type: "field",
        label: xssPayloads[2],
        value: xssPayloads[0],
        options: [
          { value: xssPayloads[0], label: xssPayloads[2] },
          { value: xssPayloads[1], label: "Safe option" },
        ],
      },
      { id: "act", type: "button", text: "Approve" },
    ]),
  )

  const before = structuredClone(base)
  assert.throws(
    () =>
      apply(
        base,
        updateEvent("sec", 0, [
          { op: "replace", nodeId: "t", node: { id: "t", type: "text", text: "ok", fn: () => {} } },
        ]),
      ),
    (err) => err instanceof SurfaceError && err.code === "invalid_event",
  )
  assert.throws(
    () =>
      apply(
        base,
        updateEvent("sec", 0, [
          {
            op: "replace",
            nodeId: "t",
            node: JSON.parse('{"id":"t","type":"text","text":"ok","__proto__":{"polluted":true}}'),
          },
        ]),
      ),
    (err) => err instanceof SurfaceError && err.code === "invalid_item",
  )
  assert.equal(({}).polluted, undefined)
  assert.deepEqual(base, before)

  // Streaming: action button is disabled and non-executable even with onSelect provided
  let selected = null
  renderKeyed(root, base, { onSelect: (id) => (selected = id) })
  assert.equal(root.queryByNodeId("h").textContent, xssPayloads[0])
  assert.equal(root.queryByNodeId("t").textContent, xssPayloads[1])
  assert.equal(root.queryByNodeId("f").children[0].textContent, xssPayloads[2])
  assert.equal(root.queryByNodeId("f").children[1].options[0].textContent, xssPayloads[2])
  const btn = root.queryByNodeId("act")
  assert.equal(btn.disabled, true)
  assert.equal(btn.onclick, null)

  // Completed WITHOUT host onSelect -> still no onclick handler
  const completed = apply(base, completedEvent("sec", 0))
  renderKeyed(root, completed, {})
  assert.equal(btn.disabled, false)
  assert.equal(btn.onclick, null)

  // Completed WITH explicit host onSelect -> authorized!
  renderKeyed(root, completed, { onSelect: (id) => (selected = id) })
  assert.equal(typeof btn.onclick, "function")
  btn.onclick()
  assert.equal(selected, "act")

  // Unknown node types with XSS payloads render safely via textContent fallback
  const unknownState = {
    id: "unk",
    revision: 0,
    status: "completed",
    items: [
      { id: "u1", type: "script", text: xssPayloads[0] },
      { id: "u2", type: "iframe", label: xssPayloads[1], value: xssPayloads[2] },
      { id: "u3", type: "custom_widget" },
    ],
  }
  renderKeyed(root, unknownState, {})
  assert.equal(root.children[0].tagName, "P")
  assert.equal(root.children[0].textContent, xssPayloads[0])
  assert.equal(root.children[1].textContent, `${xssPayloads[1]}: ${xssPayloads[2]}`)
  assert.equal(root.children[2].textContent, "[custom_widget]")
  assert.equal(
    renderText(unknownState),
    [xssPayloads[0], `${xssPayloads[1]}: ${xssPayloads[2]}`, "[custom_widget]"].join("\n"),
  )
  disposeKeyed(root)
})

// ---------------------------------------------------------------------------
// 9. 100,000 mount/unmount cycles with text field + select field + IME + button
// ---------------------------------------------------------------------------

test("100,000 mount/unmount cycles with text fields, select fields, IME listeners, and buttons return totalListenerCount to 0", () => {
  const { doc, root } = createSyntheticDom()
  const drafts = new Map()
  const opts = {
    drafts,
    onSelect: () => {},
    onDraft: () => {},
    onComposition: () => {},
  }

  const s0 = apply(
    undefined,
    startEvent("stress", [
      { id: "price", type: "text", text: "$10" },
      { id: "note", type: "field", label: "Note", value: "" },
      {
        id: "ship",
        type: "field",
        label: "Ship",
        value: "std",
        options: [
          { value: "std", label: "Standard" },
          { value: "exp", label: "Express" },
        ],
      },
      { id: "go", type: "button", text: "Go" },
    ]),
  )
  const s1 = apply(s0, completedEvent("stress", 0))
  const empty = { ...s1, items: [] }

  for (let i = 0; i < 100_000; i += 1) {
    renderKeyed(root, s0, opts)
    const input = root.children[1].children[1]
    const select = root.children[2].children[1]
    assert.equal(input.listenerCount("blur"), 1)
    assert.equal(select.listenerCount("blur"), 1)
    assert.equal(input.totalListenerCount(), 5)
    assert.equal(select.totalListenerCount(), 2)

    input.focus()
    input.dispatchEvent("compositionstart", { data: "" })
    input.value = "a"
    input.dispatchEvent("compositionend", { data: "a" })
    select.value = "exp"
    select.dispatchEvent("change")

    renderKeyed(root, s1, opts)
    const btn = root.children[3]
    assert.equal(doc.activeElement, input)
    assert.equal(typeof btn.onclick, "function")

    if (i % 2 === 0) disposeKeyed(root)
    renderKeyed(root, empty, opts)

    assert.equal(input.listenerCount("blur"), 0)
    assert.equal(select.listenerCount("blur"), 0)
    assert.equal(input.totalListenerCount(), 0)
    assert.equal(select.totalListenerCount(), 0)
    assert.equal(btn.onclick, null)
  }
})

// ---------------------------------------------------------------------------
// 10. Regression tests for external core review findings (1 through 9)
// ---------------------------------------------------------------------------

test("review #1 & #2: immutability-mode transitions never crash and writable-to-immutable never leaves stale DOM", () => {
  // (a) Immutable -> writable transition must fall back to full reconcile (no TypeError on frozen mount.rendered)
  {
    const { root } = createSyntheticDom()
    const modes = []
    const s0 = apply(
      undefined,
      startEvent("imm-switch", [
        { id: "a", type: "text", text: "alpha" },
        { id: "b", type: "text", text: "beta" },
      ]),
      { immutable: true },
    )
    renderKeyed(root, s0, { onMetrics: (m) => modes.push(m.mode) })
    const s1 = apply(
      s0,
      updateEvent("imm-switch", 0, [{ op: "replace", nodeId: "b", node: { id: "b", type: "text", text: "beta-writable" } }]),
    )
    assert.equal(Object.isFrozen(s1), false)
    renderKeyed(root, s1, { onMetrics: (m) => modes.push(m.mode) })
    assert.equal(root.queryByNodeId("b").textContent, "beta-writable")
    assert.deepEqual(modes, ["full", "full"])

    // Subsequent writable update uses delta normally
    const s2 = apply(
      s1,
      updateEvent("imm-switch", 1, [{ op: "replace", nodeId: "b", node: { id: "b", type: "text", text: "beta-delta" } }]),
    )
    renderKeyed(root, s2, { onMetrics: (m) => modes.push(m.mode) })
    assert.equal(root.queryByNodeId("b").textContent, "beta-delta")
    assert.deepEqual(modes, ["full", "full", "delta"])
  }

  // (b) Writable -> immutable after in-place mutation of an untouched item must NOT leave stale DOM
  {
    const { root } = createSyntheticDom()
    const modes = []
    const s0 = apply(
      undefined,
      startEvent("writ-to-imm", [
        { id: "a", type: "text", text: "initial-a" },
        { id: "b", type: "text", text: "initial-b" },
      ]),
    )
    renderKeyed(root, s0, { onMetrics: (m) => modes.push(m.mode) })
    assert.equal(root.queryByNodeId("a").textContent, "initial-a")

    // Legacy caller mutates untouched item `a` in-place on writable state before switching to immutable
    s0.items[0].text = "mutated-a"

    const s1 = apply(
      s0,
      updateEvent("writ-to-imm", 0, [{ op: "replace", nodeId: "b", node: { id: "b", type: "text", text: "next-b" } }]),
      { immutable: true },
    )
    // s1 is frozen while s0 remains writable
    assert.equal(Object.isFrozen(s1), true)
    assert.equal(Object.isFrozen(s1.items), true)
    assert.equal(Object.isFrozen(s1.items[0]), true)
    assert.equal(Object.isFrozen(s0), false)
    assert.equal(Object.isFrozen(s0.items[0]), false)

    renderKeyed(root, s1, { onMetrics: (m) => modes.push(m.mode) })
    assert.equal(root.queryByNodeId("a").textContent, "mutated-a")
    assert.equal(root.queryByNodeId("b").textContent, "next-b")
    assert.deepEqual(modes, ["full", "full"])

    // Next immutable -> immutable update takes delta fast path
    const s2 = apply(
      s1,
      updateEvent("writ-to-imm", 1, [{ op: "replace", nodeId: "b", node: { id: "b", type: "text", text: "next-b-2" } }]),
      { immutable: true },
    )
    renderKeyed(root, s2, { onMetrics: (m) => modes.push(m.mode) })
    assert.equal(root.queryByNodeId("b").textContent, "next-b-2")
    assert.deepEqual(modes, ["full", "full", "delta"])
  }
})

test("review #3 & #4: replay persists resync checkpoint across reconnects, emits exact eventIndex, and retains bounded snapshots across reset", () => {
  const ev0 = startEvent("rec", [{ id: "p", type: "text", text: "e1-r0" }], 0)
  const ev1 = updateEvent("rec", 0, [{ op: "replace", nodeId: "p", node: { id: "p", type: "text", text: "e1-r1" } }])
  const ev2StaleBranch = updateEvent("rec", 1, [{ op: "replace", nodeId: "p", node: { id: "p", type: "text", text: "stale-branch-r2" } }])
  const evGap = updateEvent("rec", 4, [{ op: "replace", nodeId: "p", node: { id: "p", type: "text", text: "gap-r5" } }])
  const evReset = startEvent("rec", [{ id: "p", type: "text", text: "e2-r0" }], 0)
  const evReset1 = updateEvent("rec", 0, [{ op: "replace", nodeId: "p", node: { id: "p", type: "text", text: "e2-r1" } }])

  // Part 1 hits revision gap and returns pending resync checkpoint + exact 0-based eventIndex
  const diags1 = []
  const obs1 = createSurfaceObserver()
  obs1.subscribe((e) => {
    if (e.type === "apply") diags1.push(e.diagnostic)
  })
  const part1 = replay([ev0, ev1, evGap], { conflictPolicy: "resync", observer: obs1 })
  assert.equal(part1.final.revision, 1)
  assert.deepEqual(part1.checkpoint, { resyncRequired: true, resyncReason: "revision_gap" })
  assert.deepEqual(
    diags1.map((d) => [d.eventIndex, d.outcome, d.resyncReason]),
    [
      [0, "applied", null],
      [1, "applied", null],
      [2, "resync_required", "revision_gap"],
    ],
  )

  // Part 2 reconnects WITH checkpoint: stray patch matching initialState.revision (1->2) MUST be dropped until fresh start!
  const diags2 = []
  const obs2 = createSurfaceObserver()
  obs2.subscribe((e) => {
    if (e.type === "apply") diags2.push(e.diagnostic)
  })
  const part2 = replay([ev2StaleBranch, evReset, evReset1], {
    initialState: part1.final,
    conflictPolicy: "resync",
    checkpoint: part1.checkpoint,
    observer: obs2,
  })
  assert.equal(part2.final.revision, 1)
  assert.equal(part2.final.items[0].text, "e2-r1")
  assert.deepEqual(part2.checkpoint, { resyncRequired: false, resyncReason: null })
  assert.deepEqual(
    diags2.map((d) => [d.eventIndex, d.outcome, d.resyncReason]),
    [
      [0, "dropped", null],
      [1, "resynced", "snapshot_reset"],
      [2, "applied", null],
    ],
  )

  // Non-resync replay omits checkpoint while still populating eventIndex
  const strictDiags = []
  const obsStrict = createSurfaceObserver()
  obsStrict.subscribe((e) => {
    if (e.type === "apply") strictDiags.push(e.diagnostic)
  })
  const strictRes = replay([ev0, ev1], { observer: obsStrict })
  assert.equal("checkpoint" in strictRes, false)
  assert.deepEqual(strictDiags.map((d) => d.eventIndex), [0, 1])

  // #4: Bounded maxSnapshots retains pre-reset snapshots in chronological order across lower-revision resync reset
  const ev2 = updateEvent("rec", 1, [{ op: "replace", nodeId: "p", node: { id: "p", type: "text", text: "e1-r2" } }])
  const bounded = replay([ev0, ev1, ev2, evGap, evReset, evReset1], {
    conflictPolicy: "resync",
    maxSnapshots: 4,
  })
  assert.equal(bounded.snapshots.length, 4)
  assert.deepEqual(
    bounded.snapshots.map((s) => `${s.revision}:${s.items[0].text}`),
    ["1:e1-r1", "2:e1-r2", "0:e2-r0", "1:e2-r1"],
  )

  // createHistoryBuffer itself remains strictly monotonic
  const hist = createHistoryBuffer({ maxSnapshots: 4 })
  hist.push(bounded.snapshots[1]) // rev 2
  assert.throws(() => hist.push(bounded.snapshots[2]), RangeError) // rev 0 < rev 2
})

test("review #5: narrow try/catch lets host observer and onConflict exceptions propagate instead of misattributing them", () => {
  const ev0 = startEvent("cb", [{ id: "p", type: "text", text: "v0" }], 0)
  const ev1 = updateEvent("cb", 0, [{ op: "replace", nodeId: "p", node: { id: "p", type: "text", text: "v1" } }])
  const evGap = updateEvent("cb", 5, [{ op: "replace", nodeId: "p", node: { id: "p", type: "text", text: "v6" } }])
  const evReset = startEvent("cb", [{ id: "p", type: "text", text: "reset" }], 0)

  // Custom observer throwing SurfaceError on recordApply must propagate from apply() and replay()
  const badObserver = {
    stats: () => createSurfaceObserver().stats(),
    recordRender() {},
    subscribe: () => () => {},
    reset() {},
    recordApply() {
      throw new SurfaceError("invalid_event", "host observer crash")
    },
  }
  assert.throws(() => apply(undefined, ev0, { observer: badObserver }), /host observer crash/)
  assert.throws(
    () => replay([ev0, ev1], { conflictPolicy: "resync", observer: badObserver }),
    /host observer crash/,
  )

  // onConflict throwing SurfaceError on resynced recovery must propagate (NOT re-enter resync_required!)
  assert.throws(
    () =>
      replay([ev0, evGap, evReset], {
        conflictPolicy: "resync",
        onConflict(diag) {
          if (diag.outcome === "resynced") {
            throw new SurfaceError("invalid_start", "host onConflict boom")
          }
        },
      }),
    /host onConflict boom/,
  )

  // onConflict throwing Error on resync_required must propagate
  assert.throws(
    () =>
      replay([ev0, evGap], {
        conflictPolicy: "resync",
        onConflict() {
          throw new Error("conflict callback failed")
        },
      }),
    /conflict callback failed/,
  )
})

test("review #6: deferred server value syncs immediately on blur for unedited text and select fields without clobbering edits or IME", () => {
  // (a) Unedited text input (with and without drafts Map)
  for (const useDrafts of [true, false]) {
    const { root } = createSyntheticDom()
    const opts = useDrafts ? { drafts: new Map() } : {}
    let state = apply(
      undefined,
      startEvent("blur-inp", [{ id: "qty", type: "field", label: "Qty", value: "1" }]),
    )
    renderKeyed(root, state, opts)
    const input = root.queryByNodeId("qty").children[1]
    assert.equal(input.value, "1")

    // Focus without editing
    input.focus()
    state = apply(
      state,
      updateEvent("blur-inp", 0, [
        { op: "replace", nodeId: "qty", node: { id: "qty", type: "field", label: "Qty", value: "4" } },
      ]),
    )
    renderKeyed(root, state, opts)
    assert.equal(input.value, "1") // Deferred while focused!

    // Blurring syncs immediately WITHOUT needing another renderKeyed call!
    input.blur()
    assert.equal(input.value, "4")

    // Now edit while focused -> blur must NOT overwrite the user's edit!
    input.focus()
    input.value = "99"
    input.dispatchEvent("input")
    state = apply(
      state,
      updateEvent("blur-inp", 1, [
        { op: "replace", nodeId: "qty", node: { id: "qty", type: "field", label: "Qty", value: "5" } },
      ]),
    )
    renderKeyed(root, state, opts)
    input.blur()
    assert.equal(input.value, "99")

    // If host clears drafts while focused, blur syncs latest server value immediately
    if (useDrafts) {
      input.focus()
      opts.drafts.clear()
      input.blur()
      assert.equal(input.value, "5")
    }

    // Blur while actively composing IME must NOT clobber preedit
    input.focus()
    input.dispatchEvent("compositionstart", { data: "" })
    input.value = "preedit-text"
    input.dispatchEvent("input")
    input.blur()
    assert.equal(input.value, "preedit-text")

    disposeKeyed(root)
    assert.equal(input.listenerCount("blur"), 0)
    assert.equal(input.totalListenerCount(), 0)
  }

  // (b) Unedited <select> syncs latest server value/options on blur
  {
    const { root } = createSyntheticDom()
    const drafts = new Map()
    let state = apply(
      undefined,
      startEvent("blur-sel", [
        {
          id: "ship",
          type: "field",
          label: "Ship",
          value: "std",
          options: [
            { value: "std", label: "Standard" },
            { value: "exp", label: "Express" },
          ],
        },
      ]),
    )
    renderKeyed(root, state, { drafts })
    const select = root.queryByNodeId("ship").children[1]
    assert.equal(select.value, "std")

    // Focus without changing selection
    select.focus()
    state = apply(
      state,
      updateEvent("blur-sel", 0, [
        {
          op: "replace",
          nodeId: "ship",
          node: {
            id: "ship",
            type: "field",
            label: "Ship",
            value: "exp",
            options: [
              { value: "std", label: "Standard" },
              { value: "exp", label: "Express" },
            ],
          },
        },
      ]),
    )
    renderKeyed(root, state, { drafts })
    assert.equal(select.value, "std") // Deferred while focused!

    // Blurring syncs immediately to server value!
    select.blur()
    assert.equal(select.value, "exp")

    disposeKeyed(root)
    assert.equal(select.listenerCount("blur"), 0)
    assert.equal(select.totalListenerCount(), 0)
  }
})

test("review #7 & #8: shared resolveSelectValue keeps renderText and renderKeyed in lockstep and handles empty-string option values cleanly", () => {
  const { root } = createSyntheticDom()
  const drafts = new Map()

  // Empty-string "" option value as explicit server value
  let state = apply(
    undefined,
    startEvent("empty-opt", [
      {
        id: "choice",
        type: "field",
        label: "Choice",
        value: "",
        options: [
          { value: "", label: "None" },
          { value: "alpha", label: "Alpha" },
        ],
      },
    ]),
  )
  renderKeyed(root, state, { drafts })
  const select = root.queryByNodeId("choice").children[1]
  assert.equal(select.selectedIndex, 0)
  assert.equal(select.value, "")
  assert.equal(renderText(state, { drafts }), "Choice: None [None, Alpha]")

  // Unset server value (`value: undefined`) picks FIRST enabled ("alpha"), NOT empty-string option "" at index 1!
  state = apply(
    state,
    updateEvent("empty-opt", 0, [
      {
        op: "replace",
        nodeId: "choice",
        node: {
          id: "choice",
          type: "field",
          label: "Choice",
          options: [
            { value: "alpha", label: "Alpha" },
            { value: "", label: "None" },
          ],
        },
      },
    ]),
  )
  renderKeyed(root, state, { drafts })
  assert.equal(select.selectedIndex, 0)
  assert.equal(select.value, "alpha")
  assert.equal(renderText(state, { drafts }), "Choice: Alpha [Alpha, None]")

  // User explicitly selects empty-string "" option -> draft "" preserved in BOTH DOM and renderText!
  select.focus()
  select.value = ""
  select.dispatchEvent("change")
  assert.equal(drafts.get("choice"), "")
  assert.equal(select.selectedIndex, 1)
  assert.equal(renderText(state, { drafts }), "Choice: None [Alpha, None]")

  // Transition to all options disabled -> clears selection to selectedIndex === -1 (and renderText agrees!)
  state = apply(
    state,
    updateEvent("empty-opt", 1, [
      {
        op: "replace",
        nodeId: "choice",
        node: {
          id: "choice",
          type: "field",
          label: "Choice",
          placeholder: "Unavailable",
          options: [
            { value: "alpha", label: "Alpha", disabled: true },
            { value: "", label: "None", disabled: true },
          ],
        },
      },
    ]),
  )
  // Check parity BEFORE renderKeyed mutates drafts (disabled draft "" must NOT show "None" in renderText!)
  assert.equal(renderText(state, { drafts }), "Choice: (Unavailable) [Alpha, None]")
  renderKeyed(root, state, { drafts })
  assert.equal(select.selectedIndex, -1)
  assert.equal(drafts.has("choice"), false)

  // Transition FROM selectedIndex === -1 back to enabled { value: "", label: "None" } -> MUST select index 0!
  state = apply(
    state,
    updateEvent("empty-opt", 2, [
      {
        op: "replace",
        nodeId: "choice",
        node: {
          id: "choice",
          type: "field",
          label: "Choice",
          value: "",
          options: [
            { value: "", label: "None" },
            { value: "alpha", label: "Alpha" },
          ],
        },
      },
    ]),
  )
  renderKeyed(root, state, { drafts })
  assert.equal(select.selectedIndex, 0)
  assert.equal(select.value, "")
  assert.equal(renderText(state, { drafts }), "Choice: None [None, Alpha]")

  // Invalid/removed draft in renderText falls back to enabled serverValue identically to renderKeyed
  const staleDrafts = new Map([["choice", "nonexistent"]])
  assert.equal(renderText(state, { drafts: staleDrafts }), "Choice: None [None, Alpha]")
  disposeKeyed(root)
})

test("review #9: Shadow DOM focus detection uses root.getRootNode().activeElement across delta, full reconcile, reordering, and metrics", () => {
  const { doc, root } = createSyntheticDom()
  const shadowHost = doc.createElement("div")
  const shadowRoot = { activeElement: null }
  root.getRootNode = () => shadowRoot
  const drafts = new Map()

  const items = [
    { id: "price", type: "text", text: "$100" },
    { id: "note", type: "field", label: "Note", value: "server-val" },
    { id: "extra", type: "text", text: "Info" },
  ]
  let state = apply(undefined, startEvent("shadow-surf", items))
  renderKeyed(root, state, { drafts })

  const noteContainer = root.queryByNodeId("note")
  const input = noteContainer.children[1]

  // Simulate real Shadow DOM: document.activeElement points to the shadow host,
  // while shadowRoot.activeElement points to the focused <input> inside the shadow tree!
  doc.activeElement = shadowHost
  shadowRoot.activeElement = input
  input.value = "shadow-draft"
  input.dispatchEvent("input")
  input.setSelectionRange(2, 6, "forward")
  resetStats(noteContainer)

  // Clear drafts while focused inside ShadowRoot -> delta render must NOT overwrite input.value!
  drafts.clear()
  state = apply(
    state,
    updateEvent("shadow-surf", 0, [
      { op: "replace", nodeId: "price", node: { id: "price", type: "text", text: "$90" } },
    ]),
  )
  let deltaMetrics = null
  renderKeyed(root, state, { drafts, onMetrics: (m) => (deltaMetrics = m) })
  assert.equal(deltaMetrics.mode, "delta")
  assert.equal(deltaMetrics.focusPreserved, true)
  assert.equal(deltaMetrics.selectionPreserved, true)
  assert.equal(input.value, "shadow-draft")
  assert.equal(input.selectionStart, 2)
  assert.equal(input.selectionEnd, 6)

  // Full reconcile with sibling reorder -> shadow-focused container is anchored (0 moves) & value/selection preserved!
  state = apply(
    state,
    updateEvent("shadow-surf", 1, [
      { op: "remove", nodeId: "note" },
      { op: "insert", parentId: "shadow-surf", index: 0, node: { id: "note", type: "field", label: "Note", value: "overwrite-attempt" } },
    ]),
  )
  let fullMetrics = null
  renderKeyed(root, state, { drafts, onMetrics: (m) => (fullMetrics = m) })
  assert.equal(fullMetrics.mode, "full")
  assert.equal(fullMetrics.focusPreserved, true)
  assert.equal(fullMetrics.selectionPreserved, true)
  assert.equal(root.children[0], noteContainer)
  assert.equal(noteContainer.mutationStats.moves, 0)
  assert.equal(input.value, "shadow-draft")
  assert.equal(input.selectionStart, 2)
  assert.equal(input.selectionEnd, 6)
  assert.equal(input.selectionDirection, "forward")

  disposeKeyed(root)
})
