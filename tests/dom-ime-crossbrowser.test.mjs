import assert from "node:assert/strict"
import test from "node:test"
import { mountSurface } from "../dist/dom.js"
import { createSyntheticDom } from "../fixtures/dom.mjs"
import { group, open } from "./surface-fixtures.mjs"

function find(el, tag) {
  if (el.tagName === tag || el.getAttribute("data-part") === tag) return el
  for (const child of el.children) {
    const match = find(child, tag)
    if (match) return match
  }
}

function form(type, props = {}, { doc, root } = createSyntheticDom()) {
  const { session, view, send, calls } = open([
    group("from", [{ id: "x", type, label: "Value", ...props }]), group("to", []),
  ])
  const mounted = mountSurface(root, session, "s")
  const control = mounted.element("x"), input = find(control, "INPUT"), writes = []
  session.subscribe(({ cause }) => { if (cause === "input") writes.push(view.getNode("x").input.value) })
  const patch = (...ops) => assert.equal(send(...ops).outcome, "applied")
  return { doc, mounted, input, control, calls, writes, view, patch,
    update: (props) => patch({ op: "set", nodeId: "x", props }),
    move: () => patch({ op: "move", nodeId: "x", parentId: "to", index: 0 }),
    parent: () => mounted.element("to").contains(control) ? "to" : "from",
  }
}

function preedit(input, text) {
  input.focus()
  input.dispatchEvent("compositionstart")
  input.value = text
  input.dispatchEvent("input", { inputType: "insertCompositionText", data: text, isComposing: true })
}

for (const [draft, final] of [["zhong", "中"], ["にほん", "日本"]]) {
  test(`compositionend before the committed input keeps the target of ${final} alive`, () => {
    const f = form("field")
    preedit(f.input, draft)
    f.update({ kind: "multiline" })
    f.move()
    f.input.dispatchEvent("compositionend", final)
    f.update({ label: "Destination" })
    assert.equal(find(f.control, "INPUT") === f.input, true)
    assert.equal(f.parent(), "from")
    assert.deepEqual(f.writes, [])
    f.input.value = final
    f.input.dispatchEvent("input", { inputType: "insertFromComposition", data: final, isComposing: false })
    const next = find(f.control, "TEXTAREA")
    assert.deepEqual([f.parent(), next.value, f.doc.activeElement === next], ["to", final, true])
    assert.deepEqual(f.writes, [final])
    f.mounted.dispose()
    assert.equal(f.mounted.stats().listeners, 0)
  })
}

test("an earlier occurrence of the committed character does not match the preedit at the caret", () => {
  const f = form("field", { value: "中" })
  preedit(f.input, "中zhong")
  f.update({ kind: "multiline" })
  f.input.dispatchEvent("compositionend", "中")
  assert.deepEqual(f.writes, [])
  f.input.value = "中"
  f.input.dispatchEvent("input", { inputType: "deleteCompositionText" })
  f.input.value = "中中"
  f.input.dispatchEvent("input", { inputType: "insertFromComposition", data: "中" })
  assert.deepEqual(f.writes, ["中中"])
  assert.equal(find(f.control, "TEXTAREA").value, "中中")
  f.mounted.dispose()
})

test("without a trailing input the visible commit wins, even when maxlength truncates it or the caret is inside", async () => {
  for (const [data, value, caret] of [["日本語", "日本", 2], ["「」", "「」", 1]]) {
    const f = form("field", { maxLength: 2 })
    preedit(f.input, "にほんご")
    f.input.value = value
    f.input.setSelectionRange(caret, caret)
    f.input.dispatchEvent("input", { inputType: "insertCompositionText", data, isComposing: true })
    f.input.dispatchEvent("compositionend", data)
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.deepEqual([f.writes, f.input.value, f.input.selectionStart], [[value], value, caret])
    f.mounted.dispose()
  }
})

test("a new composition and disposal both cancel the previous deferred read", async () => {
  const stepper = form("stepper", { value: 3 })
  preedit(stepper.input, "１２")
  stepper.input.dispatchEvent("compositionend", "12")
  preedit(stepper.input, "２３")
  const field = form("field")
  preedit(field.input, "に")
  field.input.dispatchEvent("compositionend", "日")
  field.mounted.dispose()
  field.input.value = "日"
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual([stepper.input.value, stepper.writes, field.writes], ["２３", [], []])
  stepper.input.value = "23"
  stepper.input.dispatchEvent("compositionend", "23")
  assert.deepEqual(stepper.writes, ["23"])
  stepper.mounted.dispose()
})

test("removal during a deferred move releases the parent and ignores the old control", () => {
  const f = form("field")
  preedit(f.input, "bei")
  f.move()
  f.patch({ op: "remove", nodeId: "from" })
  assert.ok(f.control.parentNode)
  f.patch({ op: "remove", nodeId: "x" })
  assert.equal(f.mounted.stats().nodes, 1)
  f.patch({ op: "insert", parentId: "to", index: 0, node: { id: "x", type: "field", label: "New" } })
  f.input.dispatchEvent("compositionend", "北")
  f.input.value = "北"
  f.input.dispatchEvent("input", { inputType: "insertFromComposition", data: "北", isComposing: false })
  assert.deepEqual([f.writes, f.view.getNode("x").input.source], [[], "none"])
  f.mounted.dispose()
})

test("a move finishes after focus has left without stealing it back or reading unfinished text", () => {
  const f = form("field"), other = f.doc.createElement("button")
  preedit(f.input, "bei")
  other.focus()
  f.move()
  assert.deepEqual([f.parent(), f.writes], ["from", []])
  f.input.value = "北"
  f.input.dispatchEvent("input", { inputType: "insertCompositionText", data: "北", isComposing: false })
  f.input.dispatchEvent("compositionend", "北")
  assert.deepEqual([f.parent(), f.writes, f.doc.activeElement === other], ["to", ["北"], true])
  f.mounted.dispose()
})

test("a false composing flag and a transient blur do not publish a draft or end a move early", () => {
  const f = form("field", { liveAction: true, action: { name: "choose" } })
  assert.equal(f.view.getNode("x").action.state, "ready")
  preedit(f.input, "に")
  f.input.value = "にほ"
  f.input.dispatchEvent("input", { inputType: "insertCompositionText", data: "にほ", isComposing: false })
  f.input.blur()
  f.update({ value: "Default" })
  f.move()
  f.input.dispatchEvent("change")
  assert.deepEqual([f.input.value, f.parent(), f.writes, f.calls], ["にほ", "from", [], []])
  f.input.focus()
  f.input.value = "日本"
  f.input.dispatchEvent("input", { inputType: "insertText", data: "日本", isComposing: false })
  assert.deepEqual(f.writes, [])
  f.input.dispatchEvent("compositionend", "日本")
  assert.deepEqual([f.input.value, f.parent(), f.writes], ["日本", "to", ["日本"]])
  f.input.value += "語"
  f.input.dispatchEvent("input", { inputType: "insertText", data: "語", isComposing: false })
  assert.deepEqual(f.writes, ["日本", "日本語"])
  f.mounted.dispose()
})

test("the stepper holds preedit across moves and updates, including candidate-selection arrows", () => {
  const f = form("stepper", { value: 1, liveAction: true, action: { name: "choose" } })
  assert.equal(f.view.getNode("x").action.state, "ready")
  const { input } = f
  for (const key of ["ArrowUp", "ArrowDown"]) input.dispatchEvent("keydown", { key, isComposing: true, preventDefault: assert.fail })
  preedit(input, "１２")
  f.move()
  f.update({ value: 3, label: "Count" })
  input.dispatchEvent("keydown", { key: "ArrowDown", preventDefault: assert.fail })
  input.dispatchEvent("change")
  assert.deepEqual([input.value, f.parent(), f.writes, f.calls], ["１２", "from", [], []])
  input.dispatchEvent("compositionend", "12")
  assert.deepEqual(f.writes, [])
  input.value = "12"
  input.dispatchEvent("input", { inputType: "insertFromComposition", data: "12" })
  assert.deepEqual([input.value, f.parent(), f.writes], ["12", "to", ["12"]])
  input.dispatchEvent("change")
  assert.deepEqual(f.calls.map(({ name }) => name), ["choose"])
  f.mounted.dispose()
})

test("spinbutton exposes current bounds, units and description; its limit button retains focus until blur", () => {
  for (const [part, limit] of [["inc", "2"], ["dec", "0"]]) {
    const f = form("stepper", { value: 1, min: 0, max: 2, unit: "kg", description: "Weight" })
    const { input, control } = f, button = find(control, part)
    const attr = (name) => input.getAttribute(name)
    assert.deepEqual(["role", "aria-valuemin", "aria-valuemax", "aria-valuenow"].map(attr), ["spinbutton", "0", "2", "1"])
    const desc = find(control, "description").getAttribute("id")
    assert.deepEqual(attr("aria-describedby").split(" ").sort(), [find(control, "unit").getAttribute("id"), desc].sort())
    button.focus()
    button.dispatchEvent("click")
    assert.deepEqual([attr("aria-valuenow"), f.doc.activeElement === button, button.disabled, button.getAttribute("aria-disabled")], [limit, true, false, "true"])
    button.dispatchEvent("click")
    assert.deepEqual(f.writes, [limit])
    button.blur()
    assert.deepEqual([button.disabled, button.getAttribute("aria-disabled")], [true, null])
    f.update({ min: -1, max: 3, unit: "" })
    assert.deepEqual([attr("aria-valuemin"), attr("aria-valuemax"), attr("aria-describedby"), button.disabled], ["-1", "3", desc, false])
    f.mounted.dispose()
  }
})

test("a release outside the slider resumes updates and removes all temporary listeners", () => {
  for (const [start, end] of [["pointerdown", "pointerup"], ["mousedown", "mouseup"], ["touchstart", "touchend"], ["touchstart", "touchcancel"]]) {
    const dom = createSyntheticDom(), outside = dom.doc.createElement("div")
    if (start === "mousedown") {
      dom.doc.addEventListener = outside.addEventListener.bind(outside)
      dom.doc.removeEventListener = outside.removeEventListener.bind(outside)
    } else dom.doc.defaultView = outside
    const f = form("slider", { value: 2 }, dom)
    f.input.dispatchEvent(start)
    f.update({ value: 4 })
    assert.equal(f.input.value, "2")
    assert.equal(outside.listenerCount(end), 1)
    outside.dispatchEvent(end)
    assert.equal(f.input.value, "4")
    assert.equal(outside.totalListenerCount(), 0)
    f.update({ value: 6 })
    assert.equal(f.input.value, "6")
    f.input.dispatchEvent(start)
    f.mounted.dispose()
    assert.equal(outside.totalListenerCount(), 0)
  }
})

test("tab arrows follow inherited direction even without a dir attribute", () => {
  const f = form("tabs", { children: ["a", "b", "c"].map((id) => ({ id, type: "tab", label: id })) })
  const list = f.control.children[0]
  f.doc.defaultView = { getComputedStyle: () => ({ direction: "rtl" }) }
  list.dispatchEvent("keydown", { key: "ArrowRight", target: list.children[0] })
  assert.equal(f.doc.activeElement === list.children[2], true)
  assert.deepEqual(f.writes, ["c"])
  f.mounted.dispose()
})
