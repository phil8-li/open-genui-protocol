// What happens to a user's value, focus and selection when the producer changes a field, a button or a text.
import test from "node:test"
import assert from "node:assert/strict"
import { createSyntheticDom } from "../fixtures/dom.mjs"
import { apply, createDraftScope, disposeKeyed, readFields, renderKeyed, renderText } from "../dist/index.js"

const pairs = (...values) => values.map((value) => (typeof value === "string" ? { value, label: value.toUpperCase() } : value))
const off = (value) => ({ value, label: value.toUpperCase(), disabled: true })
const field = (options, extra) => ({ id: "city", type: "field", label: "City", ...(options && { options: pairs(...options) }), ...extra })

/** One mounted surface with a user. */
function mount(items, options = {}, dom = createSyntheticDom(), surfaceId = "s") {
  const { doc, root } = dom
  const notices = []
  const settings = { drafts: new Map(), onDraftNotice: ({ kind, value, shown }) => notices.push([kind, value, shown]), ...options }
  let state = apply(undefined, { type: "surface.started", data: { surfaceId, revision: 0, root: { children: items } } })
  const ui = {
    doc, root, notices, settings,
    drafts: settings.drafts,
    get state() { return state },
    render(change) { renderKeyed(root, state, Object.assign(settings, change)) },
    send(...patch) {
      state = apply(state, { type: "surface.updated", data: { surfaceId, baseRevision: state.revision, nextRevision: state.revision + 1, patch } })
      ui.render()
    },
    put: (...nodes) => ui.send(...nodes.map((node) => ({ op: "replace", nodeId: node.id, node }))),
    end(type = "completed") {
      const data = { surfaceId, revision: state.revision, ...(type === "failed" && { error: { code: "x", message: "x" } }) }
      state = apply(state, { type: `surface.${type}`, data })
      ui.render()
    },
    control: (id = "city") => root.queryByNodeId(id).children[1],
    choose(value, id) {
      const control = ui.control(id)
      control.focus()
      control.value = value
      control.dispatchEvent(control.tagName === "SELECT" ? "change" : "input")
    },
    take: () => notices.splice(0),
    options: (id) => ui.control(id).children.map((option) => option.textContent),
  }
  ui.render()
  return ui
}

function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---------------------------------------------------------------------------
// G1: the user's value
// ---------------------------------------------------------------------------

for (const own of [true, false]) {
  const name = own ? "with a drafts map" : "without a drafts map"
  const start = (options, extra) => mount([field(options), { id: "p", type: "text", text: "0" }], { ...(own ? {} : { drafts: undefined }), ...extra })

  test(`G1: a choice comes back when the producer streams the options again (${name})`, () => {
    const ui = start(["standard", "express"])
    ui.choose("express")
    ui.put(field(["standard"]))
    assert.equal(ui.control().value, "standard")
    if (own) assert.equal(ui.drafts.has("city"), false)
    assert.deepEqual(ui.take(), [["held", "express", "standard"]])

    ui.put({ id: "p", type: "text", text: "1" }) // one notice for each change, not for each render
    ui.render()
    ui.put(field(["standard"], { label: "Town" }))
    assert.deepEqual(ui.take(), [])

    ui.put(field(["standard", "express", "pickup"]))
    assert.equal(ui.control().value, "express")
    if (own) assert.equal(ui.drafts.get("city"), "express")
    assert.deepEqual(ui.take(), [["restored", "express", "express"]])
    ui.control().blur()
    ui.render()
    assert.equal(ui.control().value, "express")
    assert.deepEqual(ui.take(), [])
  })

  test(`G1: a disabled option gives the value back when it is enabled again (${name})`, () => {
    const ui = start(["standard", "express"])
    ui.choose("express")
    ui.put(field(["standard", off("express")]))
    assert.equal(ui.control().value, "standard")
    ui.put(field(["standard", "express"]))
    assert.equal(ui.control().value, "express")
    assert.deepEqual(ui.take().map(([kind]) => kind), ["held", "restored"])
  })

  test(`G1: a newer choice wins over a value that waits (${name})`, () => {
    const ui = start(["a", "b", "c"])
    ui.choose("c")
    ui.put(field(["a", "b"]))
    ui.choose("b")
    ui.put(field(["a", "b", "c"]))
    assert.equal(ui.control().value, "b")
    if (own) assert.equal(ui.drafts.get("city"), "b")
    assert.deepEqual(ui.take(), [["held", "c", "a"]])
  })

  test(`G1: text survives a field that gains options and loses them again (${name})`, () => {
    const ui = start()
    ui.choose("Reykjavik")
    ui.put(field(["oslo", "bergen"]))
    assert.equal(ui.control().tagName, "SELECT")
    assert.equal(ui.control().value, "oslo")
    if (own) assert.equal(ui.drafts.get("city"), "Reykjavik")
    assert.deepEqual(ui.take(), [["held", "Reykjavik", "oslo"]])
    ui.put({ id: "p", type: "text", text: "1" })
    ui.put(field(["oslo", "bergen", "turku"]))
    if (own) assert.equal(ui.drafts.get("city"), "Reykjavik") // this control never showed it, so it stays in the map
    assert.deepEqual(ui.take(), [])
    ui.put(field())
    assert.equal(ui.control().tagName, "INPUT")
    assert.equal(ui.control().value, "Reykjavik")
    assert.deepEqual(ui.take(), [["restored", "Reykjavik", "Reykjavik"]])
  })

  test(`G1: text becomes the selected option when the new options contain it (${name})`, () => {
    const ui = start()
    ui.choose("bergen")
    ui.put(field(["oslo", "bergen"]))
    assert.equal(ui.control().value, "bergen")
    assert.deepEqual(ui.take(), [])
  })

  test(`G1: offList "show" keeps the value selected in one extra last option (${name})`, () => {
    const ui = start(undefined, { offList: "show" })
    ui.choose("Reykjavik")
    ui.put(field(["oslo", "bergen"]))
    assert.deepEqual(ui.options(), ["OSLO", "BERGEN", "Reykjavik"])
    assert.equal(ui.control().children[2].getAttribute("data-off-list"), "true")
    assert.equal(ui.control().value, "Reykjavik")
    if (own) assert.equal(ui.drafts.get("city"), "Reykjavik")
    assert.deepEqual(ui.take(), [["off_list", "Reykjavik", "Reykjavik"]])

    const extra = ui.control().children[2]
    ui.put(field(["turku", "oslo", "bergen"]))
    ui.put({ id: "p", type: "text", text: "1" })
    assert.deepEqual(ui.options(), ["TURKU", "OSLO", "BERGEN", "Reykjavik"])
    assert.equal(ui.control().children[3], extra)
    assert.equal(ui.control().value, "Reykjavik")
    assert.deepEqual(ui.take(), [])

    // The producer adds it: it is an ordinary option now.
    ui.put(field(["oslo", "Reykjavik"]))
    assert.deepEqual(ui.options(), ["OSLO", "REYKJAVIK"])
    assert.equal(ui.control().value, "Reykjavik")
    assert.deepEqual(ui.take(), [["restored", "Reykjavik", "Reykjavik"]])

    // The user leaves it: it goes away.
    ui.put(field(["oslo", "bergen"]))
    assert.equal(ui.options().length, 3)
    ui.choose("bergen")
    assert.deepEqual(ui.options(), ["OSLO", "BERGEN"])
    ui.put({ id: "p", type: "text", text: "2" })
    assert.equal(ui.control().value, "bergen")
    assert.deepEqual(ui.options(), ["OSLO", "BERGEN"])
    assert.deepEqual(ui.take().map(([kind]) => kind), ["off_list"])
  })
}

test("G1: offList \"show\" selects the extra option, not the disabled one with the same value", () => {
  const ui = mount([field(["a", "b"])], { offList: "show" })
  ui.choose("b")
  ui.put(field(["a", { value: "b", label: "B (sold out)", disabled: true }]))
  assert.deepEqual(ui.options(), ["A", "B (sold out)", "B (sold out)"])
  assert.equal(ui.control().selectedIndex, 2)
  assert.equal(renderText(ui.state, ui.settings), "City: B (sold out) [A, B (sold out)]")
  ui.put(field(["a", "b"]))
  assert.equal(ui.control().selectedIndex, 1)
  assert.equal(ui.control().children.length, 2)
})

test("G1: a change of offList moves a waiting value onto the screen and back", () => {
  const ui = mount([field(["a", "b"])])
  ui.choose("b")
  ui.put(field(["a"]))
  ui.render({ offList: "show" })
  assert.equal(ui.control().value, "b")
  assert.equal(ui.drafts.get("city"), "b")
  ui.render({ offList: "hold" })
  assert.equal(ui.control().value, "a")
  assert.equal(ui.drafts.has("city"), false)
  assert.deepEqual(ui.options(), ["A"])
  assert.deepEqual(ui.take(), [["held", "b", "a"], ["off_list", "b", "b"], ["held", "b", "a"]])
})

test("G1: a value from the host replaces the one that waits, and a removed draft does not come back", () => {
  const ui = mount([field(["a", "b", "c"])])
  ui.choose("c")
  ui.put(field(["a", "b"]))
  ui.drafts.set("city", "b")
  ui.render()
  ui.drafts.delete("city")
  ui.put(field(["a", "b", "c"]))
  ui.control().blur()
  ui.render()
  assert.equal(ui.control().value, "a")

  // Also when the value of the host is no option either.
  const other = mount([field(["a", "b"])])
  other.choose("b")
  other.control().blur()
  other.put(field(["a"]))
  other.drafts.set("city", "typed")
  other.render()
  other.render()
  other.drafts.delete("city")
  other.put(field(["a", "b"]))
  assert.equal(other.control().value, "a")
  assert.deepEqual(other.take(), [["held", "b", "a"], ["held", "typed", "a"]])

  // Text that a select does not show stays in the map until the host takes it away.
  const typed = mount([field()])
  typed.choose("Reykjavik")
  typed.put(field(["oslo"]))
  typed.drafts.clear()
  typed.put(field(["oslo", "Reykjavik"]))
  assert.equal(typed.control().value, "oslo")
  assert.deepEqual(typed.take(), [["held", "Reykjavik", "oslo"]])
})

test("G1: a value from the host replaces the one that waits, whichever node the update touches", () => {
  const p = (value) => ({ id: "p", type: "text", text: value })
  const extra = { op: "insert", parentId: "s", index: 0, node: { id: "x", type: "text", text: "x" } }
  // The field is a text field or a select, with or without focus, when the host sets the value.
  for (const asText of [true, false]) for (const focused of [true, false]) for (const other of ["typed", "c", "b"]) {
    const results = [true, false].map((delta) => {
      const metrics = []
      const ui = mount([field(["a", "b", "c"]), p("0")], { onMetrics: (m) => metrics.push(m.mode) })
      ui.choose("b")
      ui.control().blur()
      ui.put(field(["a", "c"])) // "b" waits
      if (asText) ui.put(field(undefined, { value: "server" }))
      if (focused) ui.control().focus()
      ui.drafts.set("city", other)
      metrics.length = 0
      if (delta) ui.put(p("1"))
      else ui.send({ op: "replace", nodeId: "p", node: p("1") }, extra)
      assert.deepEqual(metrics, [delta ? "delta" : "full"])
      const shown = ui.control().value
      ui.control().blur()
      ui.drafts.delete("city")
      ui.put(field(["a", "b", "c"]))
      assert.equal(ui.control().value, "a", JSON.stringify({ asText, focused, other, delta }))
      const [{ value, source, held }] = readFields(ui.state, ui.settings)
      assert.deepEqual({ value, source, held }, { value: "a", source: "default", held: undefined })
      return { shown, notices: ui.take(), drafts: [...ui.drafts] }
    })
    assert.deepEqual(results[0], results[1], JSON.stringify({ asText, focused, other }))
  }
})

test("G1: a render that starts as a delta and needs a full pass still counts every changed node", () => {
  const metrics = []
  const ui = mount([{ ...field(["a", "b"]), id: "first" }, field(), { id: "p", type: "text", text: "0" }], { onMetrics: (m) => metrics.push(m) })
  const input = ui.control()
  input.focus()
  input.dispatchEvent("compositionstart")
  ui.put(field(["x", "y"]))
  input.value = "日本"
  input.dispatchEvent("compositionend")
  input.blur()
  ui.drafts.set("first", "b")
  ui.put({ id: "p", type: "text", text: "1" })
  const { mode, createdNodes, updatedNodes, untouchedNodes } = metrics.at(-1)
  assert.deepEqual({ mode, createdNodes, updatedNodes, untouchedNodes }, { mode: "full", createdNodes: 1, updatedNodes: 2, untouchedNodes: 0 })
  assert.equal(ui.control("first").value, "b")
})

test("G1: a waiting value survives removal of its field and a new mount", () => {
  const ui = mount([field(["a", "b"])])
  ui.choose("b")
  ui.put(field(["a"]))
  ui.send({ op: "remove", nodeId: "city" })
  ui.send({ op: "insert", parentId: "s", index: 0, node: field(["a"]) })
  assert.equal(ui.control().value, "a")
  disposeKeyed(ui.root)
  const again = mount([field(["a", "b"])], { drafts: ui.drafts })
  assert.equal(again.control().value, "b")
  assert.deepEqual([...ui.take(), ...again.take()], [["held", "b", "a"], ["restored", "b", "b"]])

  // A cleared draft scope forgets it.
  const scope = createDraftScope(), drafts = scope.forSurface("s")
  const scoped = mount([field(["a", "b"])], { drafts })
  scoped.choose("b")
  scoped.put(field(["a"]))
  scope.clear("s")
  scoped.put(field(["a", "b"]))
  assert.equal(scoped.control().value, "a")
})

test("G1: a waiting choice does not enter a text field", () => {
  const ui = mount([field(["a", "b"])])
  ui.choose("b")
  ui.put(field(["a"]))
  ui.put(field(undefined, { value: "DHL" }))
  assert.equal(ui.control().value, "DHL")
  ui.put(field(["a", "b"]))
  assert.equal(ui.control().value, "b") // nothing newer was typed
  ui.put(field(["a"]))
  ui.put(field())
  ui.choose("typed")
  ui.put(field(["a", "b"]))
  assert.equal(ui.control().value, "a")
  assert.equal(ui.drafts.get("city"), "typed")
})

test("G1: a field keeps its input while the user composes, and changes after it", () => {
  for (const sameField of [false, true]) {
    const ui = mount([field(), { id: "p", type: "text", text: "0" }])
    const input = ui.control()
    input.focus()
    input.dispatchEvent("compositionstart")
    input.value = "にほ"
    ui.put(field(["x", "y"], { label: "Town", placeholder: "Search" }))
    assert.equal(ui.control(), input)
    assert.equal(input.value, "にほ")
    assert.equal(input.placeholder, "Search")
    assert.equal(ui.root.queryByNodeId("city").children[0].textContent, "Town")
    ui.put({ id: "p", type: "text", text: "1" }) // a delta render while composing
    assert.equal(ui.control(), input)
    input.value = "日本"
    input.dispatchEvent("compositionend")
    assert.equal(ui.drafts.get("city"), "日本")
    // The next render changes the control, even when it touches another node or the options only.
    if (sameField) ui.put(field(["x"]))
    else ui.put({ id: "p", type: "text", text: "2" })
    assert.equal(ui.control().tagName, "SELECT")
    assert.equal(input.totalListenerCount(), 0)
    assert.equal(ui.drafts.get("city"), "日本")
    assert.deepEqual(ui.take(), [["held", "日本", "x"]])
  }
})

test("G1: two surfaces share one map through draftKey", () => {
  const drafts = new Map(), draftKey = (surfaceId, nodeId) => `${surfaceId}/${nodeId}`
  const one = mount([field(["a", "b"])], { drafts, draftKey }, undefined, "one")
  const two = mount([field(["a", "b"])], { drafts, draftKey }, undefined, "two")
  one.choose("b")
  two.choose("b")
  one.put(field(["a"]))
  assert.deepEqual([...drafts], [["two/city", "b"]])
  two.render()
  assert.equal(two.control().value, "b")
  one.put(field(["a", "b"]))
  assert.equal(drafts.get("one/city"), "b")
  assert.deepEqual([one.take().length, two.take().length], [2, 0])
})

test("G1: at most 1,000 values wait for one map, and the oldest goes first", () => {
  const drafts = new Map(), draftKey = (surfaceId, nodeId) => `${surfaceId}/${nodeId}`
  const uis = Array.from({ length: 11 }, (_, s) => {
    const items = Array.from({ length: 100 }, (_, i) => ({ ...field(["a", "b"]), id: `f${i}` }))
    const ui = mount(items, { drafts, draftKey }, undefined, `s${s}`)
    for (const { id } of items) ui.choose("b", id)
    ui.put(...items.map((item) => ({ ...item, options: pairs("a") })))
    return { ui, items }
  })
  const back = uis.map(({ ui, items }) => {
    ui.put(...items)
    return items.filter(({ id }) => ui.control(id).value === "b").length
  })
  assert.deepEqual(back, [0, ...Array(10).fill(100)])
})

test("G1: handlers run after the DOM is complete, may render again, and may throw", () => {
  const items = [field(["a", "b"]), { ...field(["a", "b"]), id: "two" }, { id: "p", type: "text", text: "0" }]
  const seen = []
  const ui = mount(items)
  ui.choose("b")
  ui.choose("b", "two")
  ui.settings.onDraftNotice = ({ nodeId, kind }) => {
    seen.push([nodeId, kind, ui.root.queryByNodeId("p").textContent])
    ui.render()
    throw new Error(`handler of ${nodeId}`)
  }
  assert.throws(() => ui.put(field(["a"]), { ...field(["a"]), id: "two" }, { id: "p", type: "text", text: "done" }), /handler of city/)
  assert.deepEqual(seen, [["city", "held", "done"], ["two", "held", "done"]])
})

// ---------------------------------------------------------------------------
// G12: the host sees what the user sees
// ---------------------------------------------------------------------------

test("G12: readFields tells a choice from a default", () => {
  const ui = mount([
    field(["delete", "keep"], { placeholder: "Choose a plan" }),
    { id: "note", type: "field", label: "Note", value: "from server" },
    { id: "empty", type: "field", label: "Empty" },
    { id: "gone", type: "field", label: "Gone", options: [off("x")] },
    { id: "t", type: "text", text: "not a field" },
  ])
  const read = (options) => Object.fromEntries(readFields(ui.state, options ?? ui.settings).map(({ id, label, ...rest }) => [id, rest]))
  assert.deepEqual(read(), {
    city: { value: "delete", source: "default" },
    note: { value: "from server", source: "server" },
    empty: { value: undefined, source: "none" },
    gone: { value: undefined, source: "none" },
  })
  ui.choose("typed", "note")
  ui.choose("keep")
  assert.deepEqual(read().note, { value: "typed", source: "draft" })
  assert.deepEqual(read().city, { value: "keep", source: "draft" })
  ui.put(field(["delete"]))
  assert.deepEqual(read().city, { value: "delete", source: "default", held: "keep" })
  assert.deepEqual(read({ drafts: ui.drafts, offList: "show" }).city, { value: "keep", source: "draft" })
  assert.deepEqual(readFields(ui.state)[0], { id: "city", label: "City", value: "delete", source: "default" })
})

test("G12: emptySelect \"placeholder\" shows the placeholder and has no value", () => {
  const ui = mount([field(["", "keep"], { placeholder: "Choose a plan" })], { emptySelect: "placeholder" })
  const select = ui.control()
  assert.deepEqual(ui.options(), ["Choose a plan", "", "KEEP"])
  const [placeholder, none] = select.children
  assert.equal(placeholder.getAttribute("data-placeholder"), "true")
  assert.equal(placeholder.disabled && placeholder.hidden, true)
  assert.equal(select.selectedIndex, 0)
  assert.deepEqual(readFields(ui.state, ui.settings)[0], { id: "city", label: "City", value: undefined, source: "none" })
  assert.equal(renderText(ui.state, ui.settings), "City: (Choose a plan) [, KEEP]")

  // An option with the value "" is a real choice.
  select.focus()
  none.selected = true
  select.dispatchEvent("change")
  assert.equal(ui.drafts.get("city"), "")
  ui.put(field(["", "keep", "more"], { placeholder: "Choose a plan" }))
  assert.equal(select.selectedIndex, 1)
  assert.equal(readFields(ui.state, ui.settings)[0].source, "draft")

  ui.drafts.clear()
  select.blur()
  assert.equal(select.selectedIndex, 0)
  ui.put(field(["", "keep"], { value: "keep" }))
  assert.equal(select.value, "keep")
  assert.equal(select.children[0], placeholder)
  assert.equal(placeholder.textContent, "")
  ui.render({ emptySelect: "first" })
  assert.deepEqual(ui.options(), ["", "KEEP"])
  assert.equal(select.value, "keep")
})

test("G12: readFields, renderText and the DOM agree for 2,000 random fields in every mode", () => {
  const next = random(20261223), pick = (n) => Math.floor(next() * n), one = (list) => list[pick(list.length)]
  const words = ["", "a", "b", "c", "typed"]
  const make = (id) => {
    const options = next() < 0.25 ? undefined : ["", "a", "b", "c"].filter(() => next() < 0.6)
      .map((value) => ({ value, label: next() < 0.2 ? "" : `label ${value}${pick(3)}`, ...(next() < 0.3 && { disabled: true }) }))
    return {
      id, type: "field", label: `L${pick(3)}`,
      ...(options && { options }), ...(next() < 0.5 && { value: one(words) }), ...(next() < 0.5 && { placeholder: "pick one" }),
    }
  }
  const seen = {}
  for (let round = 0; round < 200; round += 1) {
    const ids = Array.from({ length: 10 }, (_, i) => `f${i}`), offList = one(["hold", "show"]), emptySelect = one(["first", "placeholder"])
    const drafts = new Map(ids.filter(() => next() < 0.4).map((id) => [id, one(words)]))
    const ui = mount(ids.map(make), { drafts, offList, emptySelect })
    const check = (before) => {
      const readings = readFields(ui.state, ui.settings), lines = renderText(ui.state, ui.settings).split("\n")
      // Reading before the render already tells what the render will show.
      if (before) assert.deepEqual(readings, before)
      readings.forEach(({ id, label, value, source, held }, i) => {
        const control = ui.control(id), item = ui.state.items[i]
        const shown = item.options ? control.children[control.selectedIndex] : undefined
        const nothing = item.options ? !shown || shown.getAttribute("data-placeholder") === "true" : false
        assert.equal(nothing ? undefined : control.value, value ?? (item.options ? undefined : ""), JSON.stringify({ item, offList, emptySelect, value }))
        const face = (nothing ? "" : item.options ? shown.textContent || control.value : control.value) || (item.placeholder ? `(${item.placeholder})` : "")
        const list = item.options?.length ? ` [${item.options.map((o) => o.label).join(", ")}]` : ""
        assert.equal(lines[i], `${label}:${face && ` ${face}`}${list}`)
        assert.equal(source === "draft", drafts.has(id) && held === undefined)
        const name = `${source}${held === undefined ? "" : "+held"}`
        seen[name] = (seen[name] ?? 0) + 1
      })
      return readings
    }
    check()
    for (let k = 0; k < 6; k += 1) {
      const id = one(ids)
      if (next() < 0.4) {
        const control = ui.control(id)
        const enabled = control.tagName === "SELECT" ? control.children.filter((o) => !o.disabled).map((o) => o.value) : words
        if (enabled.length) { ui.choose(one(enabled), id); control.blur() }
        check()
      }
      const node = make(one(ids))
      const patch = { type: "surface.updated", data: { surfaceId: "s", baseRevision: ui.state.revision, nextRevision: ui.state.revision + 1, patch: [{ op: "replace", nodeId: node.id, node }] } }
      const before = readFields(apply(ui.state, patch), ui.settings)
      ui.put(node)
      check(before)
    }
  }
  assert.deepEqual(Object.keys(seen).sort(), ["default", "default+held", "draft", "none", "none+held", "server", "server+held"])
})

test("G12: each label names its control, also when two roots show one surface", () => {
  const ui = mount([field(), { ...field(["a"]), id: "two" }])
  const [text, select] = ui.root.children
  assert.equal(text.children[0].getAttribute("for"), text.children[1].getAttribute("id"))
  assert.notEqual(text.children[1].getAttribute("id"), select.children[1].getAttribute("id"))
  assert.equal(text.children[1].getAttribute("aria-label"), "City")
  // Surface and node names cannot run into each other.
  const names = [["a-b", "c"], ["a", "b-c"]].map(([surfaceId, id]) => mount([{ ...field(), id }], {}, undefined, surfaceId).control(id).getAttribute("id"))
  assert.notEqual(names[0], names[1])

  const page = new Map([[text.children[1].getAttribute("id"), text.children[1]]])
  const dom = createSyntheticDom()
  dom.root.getRootNode = () => ({ activeElement: null, getElementById: (id) => page.get(id) ?? null })
  const second = mount([field()], {}, dom).root.children[0]
  assert.match(second.children[1].getAttribute("id"), /^genui-field-1-s-city\.\d+$/)
  assert.equal(second.children[0].getAttribute("for"), second.children[1].getAttribute("id"))
  assert.notEqual(second.children[1].getAttribute("id"), text.children[1].getAttribute("id"))
})

test("G12: ids stay unique when a node of the page is named like an id with a counter", () => {
  const page = [], doms = Array.from({ length: 3 }, () => createSyntheticDom())
  const find = (el, id) => (el.getAttribute("id") === id ? el : el.children.map((child) => find(child, id)).find(Boolean))
  const scope = { activeElement: null, getElementById: (id) => page.map((root) => find(root, id)).find(Boolean) ?? null }
  for (const { root } of doms) { root.getRootNode = () => scope; page.push(root) }
  // The host already uses the next ids with a counter, as a second copy of this package would.
  const host = createSyntheticDom()
  page.push(host.root)
  const probe = mount([field()], {}, doms[0]).control().getAttribute("id")
  mount([field()], {}, doms[1])
  const [base, n] = doms[1].root.queryByNodeId("city").children[1].getAttribute("id").split(".")
  assert.equal(base, probe)
  for (let i = 1; i <= 3; i += 1) {
    const taken = host.doc.createElement("i")
    taken.setAttribute("id", `${base}.${Number(n) + i}`)
    host.root.appendChild(taken)
  }
  // Every field name that the counter could make with a dash, in the root that needs the counter and in another one.
  const numbered = Array.from({ length: 12 }, (_, i) => ({ ...field(), id: `city-${i}` }))
  const last = mount([field(), ...numbered], {}, doms[2])
  mount([{ ...field(), id: "x" }, ...numbered], {}, doms[1])
  assert.equal(last.control().getAttribute("id"), `${base}.${Number(n) + 4}`)
  const ids = page.flatMap((root) => root.children.map((el) => el.children[1]?.getAttribute("id") ?? el.getAttribute("id")))
  assert.equal(new Set(ids).size, ids.length, ids.join(" "))
  for (const { root } of doms) for (const { children: [label, control] } of root.children) assert.equal(label.getAttribute("for"), control.getAttribute("id"))
})

// ---------------------------------------------------------------------------
// G13 and G18: the reader's selection and the keyboard focus
// ---------------------------------------------------------------------------

test("G13: text that grows keeps its text node", () => {
  const ui = mount([{ id: "p", type: "text", text: "Hello" }, { id: "h", type: "heading", text: "One" }])
  for (const id of ["p", "h"]) {
    const el = ui.root.queryByNodeId(id), appended = []
    const node = { nodeType: 3, appendData(data) { appended.push(data); el._textContent += data } }
    el.firstChild = el.lastChild = node
    const was = el.textContent
    const type = id === "p" ? "text" : "heading"
    ui.put({ id, type, text: `${was} world` }) // delta render
    ui.send({ op: "replace", nodeId: id, node: { id, type, text: `${was} world!` } }, { op: "insert", parentId: "s", index: 0, node: { id: `x${id}`, type: "text", text: "x" } }) // full render
    assert.deepEqual(appended, [" world", "!"])
    assert.equal(el.mutationStats.textWrites, 1) // only the first mount
    ui.put({ id, type, text: "Other" })
    assert.equal(el.textContent, "Other")
    assert.equal(appended.length, 2)
  }
})

test("G18: a claimed button keeps focus until the user leaves it", () => {
  const calls = [], actionKeys = new Set()
  const ui = mount([{ id: "go", type: "button", text: "Go" }], { actionKeys, onSelect: (id) => calls.push(id) })
  ui.end()
  const button = ui.root.queryByNodeId("go")
  const isParked = () => [button.disabled, button.getAttribute("aria-disabled"), button.onclick, button.listenerCount("blur")]
  button.focus()
  button.onclick()
  assert.deepEqual(isParked(), [false, "true", null, 1])
  ui.render()
  ui.render()
  assert.deepEqual(isParked(), [false, "true", null, 1])
  // A window that loses focus sends blur too, but the button stays the active element.
  button.dispatchEvent("blur")
  assert.deepEqual(isParked(), [false, "true", null, 1])
  button.blur()
  assert.deepEqual(isParked(), [true, null, null, 0])
  button.focus()
  ui.render()
  assert.equal(button.disabled, true)
  assert.deepEqual(calls, ["go"])

  // The host releases the key after a failed send.
  button.blur()
  actionKeys.clear()
  ui.render()
  button.focus()
  button.onclick()
  actionKeys.clear()
  ui.render()
  assert.deepEqual(isParked().slice(0, 2), [false, null])
  assert.equal(button.listenerCount("blur"), 0)
  button.onclick()
  assert.equal(calls.length, 3)

  // Disposal releases the blur listener; a new mount starts clean.
  assert.equal(button.listenerCount("blur"), 1)
  disposeKeyed(ui.root)
  assert.equal(button.listenerCount("blur"), 0)
  button.blur()
  ui.render()
  assert.deepEqual(isParked(), [true, null, null, 0])
})

test("G18: a claimed button without focus is disabled at once", () => {
  const ui = mount([{ id: "go", type: "button", text: "Go" }], { actionKeys: new Set(), onSelect() {} })
  ui.end()
  const button = ui.root.queryByNodeId("go")
  button.onclick()
  assert.equal(button.disabled, true)
  assert.equal(button.getAttribute("aria-disabled"), null)
})
