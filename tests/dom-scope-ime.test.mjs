// What one opening of a surface leaves for the next one with the same ids, and what a composition, a hidden group or a password leaves in ./dom.
// The simulated DOM has no `moveBefore`, so a move of a control with a running composition has to wait. tests/surface-browser.mjs repeats the
// parts that need a real focus or a real composition.
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { mountSurface } from "../dist/dom.js"
import { Surface } from "../dist/react.js"
import { createSyntheticDom } from "../fixtures/dom.mjs"
import { group, list, open, stream, text } from "./surface-fixtures.mjs"

function page() {
  const { doc, root } = createSyntheticDom(), create = doc.createElement.bind(doc)
  doc.createElement = (tag) => {
    const el = create(tag)
    el.hidden = el.checked = false
    return Object.defineProperty(el, "nextSibling", { get() { const all = this.parentNode?.children ?? []; return all[all.indexOf(this) + 1] ?? null } })
  }
  return { doc, root }
}
const all = (el, want, out = []) => { if (want(el)) out.push(el); for (const child of el.children) all(child, want, out); return out }
const tag = (el, name) => all(el, (e) => e.tagName === name)[0]
const part = (el, name) => all(el, (e) => e.getAttribute("data-part") === name)[0]
/** Everything that a person can read or that a control holds. */
const seen = (el) => all(el, () => true).map((e) => `${e.textContent} ${e.value ?? ""}`).join(" ")
const ids = (el) => all(el, (e) => e.parentNode === el).map((e) => e.getAttribute("data-node-id"))

const field = (id, more = {}) => ({ id, type: "field", label: id, ...more })
const button = (id, more = {}) => ({ id, type: "button", text: id, liveAction: true, action: { name: id }, ...more })

/** A mounted surface. `again` closes it and opens it with a new run, in one task. */
function form(children, options, mount) {
  const made = open(children, options, {}, stream("s", "a")), dom = page(), errors = []
  const mounted = mountSurface(dom.root, made.session, "s", { onError: (error) => errors.push(error), ...mount })
  let run = "a", serial = 0
  const again = (next) => {
    made.session.close("s")
    run = `b${serial++}`
    assert.equal(made.session.receive(stream("s", run).start(next)).outcome, "applied")
  }
  const send = (...patch) => assert.equal(made.session.receive(stream("s", run).update(made.view.info().revision, ...patch)).outcome, "applied")
  /** The node that has the focus, by its id. Elements of the simulated DOM are too long for a failure message. */
  const at = () => { for (let el = dom.doc.activeElement; el; el = el.parentNode) { if (el === dom.root) return "root"; const id = el.getAttribute("data-node-id"); if (id) return id } return null }
  return { ...dom, at, session: made.session, calls: made.calls, errors, mounted, again, send, get view() { return made.session.surface("s") }, control: (id) => tag(mounted.element(id), "INPUT") }
}
function compose(input, value) {
  input.focus()
  input.dispatchEvent("compositionstart")
  input.value = value
  input.dispatchEvent("input", { isComposing: true })
}

// ---------------------------------------------------------------------------------------------------------------------- one opening and the next

test("a listener that opens the surface again while a control reports its value starts no action in the new one", () => {
  for (const type of ["select", "checkbox", "text"]) {
    const act = { action: { name: "go", args: {} }, liveAction: true }
    const node = type === "select" ? field("c", { options: [{ value: "x", label: "X" }], ...act }) : type === "checkbox" ? { id: "c", type: "checkbox", label: "C", ...act } : field("c", act)
    const f = form([node]), input = tag(f.mounted.element("c"), type === "select" ? "SELECT" : "INPUT")
    let once = true
    f.session.subscribe((change) => { if (change.cause === "input" && once) { once = false; f.again([node]) } })
    if (type === "checkbox") input.checked = true
    else input.value = "x"
    if (type === "text") compose(input, "x"), input.dispatchEvent("compositionend")
    input.dispatchEvent("change")
    assert.equal(once, false)
    assert.deepEqual(f.calls.map(({ epoch }) => epoch), [], `${type}: an event of the first form pressed a control of the second one`)
    assert.equal(f.view.getNode("c").input.source, "none", `${type}: a value of the first form is in the second one`)
    // The guard refuses only what is old.
    const now = tag(f.mounted.element("c"), type === "select" ? "SELECT" : "INPUT")
    assert.equal(now === input, false)
    if (type === "checkbox") now.checked = true
    else now.value = "x"
    if (type === "text") now.dispatchEvent("input")
    now.dispatchEvent("change")
    assert.deepEqual(f.calls.map(({ epoch }) => epoch), ["b0"], `${type}: a valid choice in the second form`)
  }
})

test("a custom component that reports late writes only to the surface that it was drawn from", () => {
  const old = []
  const Late = (context) => {
    old.push(context)
    const element = context.document.createElement("section")
    return { element, update() {} }
  }
  const f = form([field("c"), text("go")], {}, { components: { field: Late, text: Late } })
  const [field1, text1] = old
  field1.setInput("first")
  assert.equal(f.view.getNode("c").input.value, "first")
  f.again([field("c"), button("go")])
  field1.setInput("Kyoto")
  assert.equal(f.view.getNode("c").input.source, "none")
  assert.deepEqual([text1.act().ok, text1.act().code], [false, "disposed"])
  assert.deepEqual(f.calls, [], "A component of the first form pressed the button of the second one")
  assert.equal(all(f.mounted.element("go"), (e) => e.getAttribute("role") === "status").length, 0, "It marked the button as pressed")
  old.at(-1).setInput("Oslo")
  assert.equal(f.view.getNode("c").input.value, "Oslo")
})

test("a surface that opens again has no value, error, answer, conflict or listener of the one before", () => {
  const children = [field("name", { required: true, value: "" }), field("pin", { kind: "password" }), button("go", { action: { name: "go", args: { who: { $input: "name" } } } })]
  const f = form(children, { onAction: () => ({ status: "rejected", message: "Kyoto is full." }) }), fresh = f.mounted.stats().listeners
  tag(f.mounted.element("go"), "BUTTON").dispatchEvent("click")
  assert.equal(part(f.mounted.element("name"), "error").textContent, "Required.")
  for (const [id, value] of [["name", "Kyoto"], ["pin", "hunter2"]]) { const input = f.control(id); input.value = value; input.dispatchEvent("input") }
  f.send({ op: "set", nodeId: "name", props: { value: "Osaka" } })
  assert.ok(part(f.mounted.element("name"), "conflict"))
  compose(f.control("name"), "Kyoto 東")
  const html = seen(f.root)
  assert.match(html, /Kyoto/)
  f.again(children)
  assert.doesNotMatch(seen(f.root), /Kyoto|Osaka|hunter2|full|Required/)
  assert.deepEqual([f.mounted.stats().listeners, f.mounted.stats().nodes], [fresh, 3])
  assert.equal(f.control("name").getAttribute("aria-invalid"), null)
  assert.doesNotMatch(JSON.stringify([f.view.snapshot(), f.session.checkpoint()]), /Kyoto|hunter2/)
})

test("a composition whose text makes a listener open the surface again leaves nothing behind", () => {
  const f = form([field("c")]), old = f.control("c"), fresh = f.mounted.stats().listeners
  f.session.subscribe((change) => { if (change.cause === "input" && f.view.info().epoch === "a") f.again([field("c")]) })
  compose(old, "京都")
  f.send({ op: "set", nodeId: "c", props: { kind: "multiline" } })
  old.dispatchEvent("compositionend")
  assert.equal(f.view.info().epoch, "b0")
  assert.equal(f.view.getNode("c").input.source, "none")
  assert.equal(f.mounted.stats().listeners, fresh, "The control that waited for the end of the composition was built after its surface was gone")
})

test("D6: a closed surface leaves no status on the root", () => {
  const f = form([text("t")])
  f.session.receive(stream("s", "a").update(3, { op: "set", nodeId: "t", props: { text: "later" } }))
  assert.deepEqual([f.root.getAttribute("data-surface-status"), f.root.getAttribute("data-surface-waiting") !== null], ["streaming", true])
  f.session.close("s")
  assert.deepEqual([f.root.getAttribute("data-surface-status"), f.root.getAttribute("data-surface-waiting")], [null, null])
  f.session.receive(stream("s", "b").start([text("t")]))
  assert.deepEqual([f.root.getAttribute("data-surface-status"), f.root.getAttribute("data-surface-waiting")], ["streaming", null])
})

// ---------------------------------------------------------------------------------------------------------------------- compositions

test("D2: what waited for a composition goes on when the composing control is removed", () => {
  // A removal
  const f = form([group("g", [field("f")]), text("end")])
  compose(f.control("f"), "に")
  const box = f.mounted.element("g")
  f.send({ op: "move", nodeId: "f", parentId: "s", index: 0 }, { op: "remove", nodeId: "g" })
  assert.equal(box.parentNode === f.root, true, "The group holds the composing control, so it stays for now")
  f.send({ op: "remove", nodeId: "f" })
  assert.equal(box.parentNode === null, true, "The removed group is still on the page")
  assert.deepEqual([ids(f.root), f.mounted.stats().nodes], [["end"], 1])

  // A move
  const m = form([group("g", [field("f")]), group("h", [])])
  compose(m.control("f"), "に")
  m.send({ op: "move", nodeId: "g", parentId: "h", index: 0 })
  assert.deepEqual(ids(m.root), ["g", "h"])
  m.send({ op: "remove", nodeId: "f" })
  assert.deepEqual([ids(m.root), m.mounted.element("h").contains(m.mounted.element("g"))], [["h"], true], "The move never happened")

  // Another type
  const t = form([group("g", [field("f"), text("in")])])
  compose(t.control("f"), "に")
  t.send({ op: "replace", nodeId: "g", node: { id: "g", type: "disclosure", label: "D", open: true, children: [field("f"), text("in")] } })
  assert.equal(t.mounted.element("g").getAttribute("data-node-type"), "group")
  t.send({ op: "remove", nodeId: "f" })
  assert.equal(t.mounted.element("g").getAttribute("data-node-type"), "disclosure", "The new type never came")
  assert.ok(t.mounted.element("g").contains(t.mounted.element("in")))
})

test("a composition that goes on still holds back a move, and its end does it", () => {
  const f = form([group("g", [field("f")]), group("h", [text("a")])]), input = f.control("f"), home = input.parentNode.parentNode
  compose(input, "に")
  f.send({ op: "move", nodeId: "f", parentId: "h", index: 1 })
  f.send({ op: "set", nodeId: "a", props: { text: "other" } })
  assert.deepEqual([f.mounted.element("f").parentNode === home, f.at(), f.view.getNode("f").input.source], [true, "f", "none"], "The composition was broken off")
  input.value = "日本"
  input.dispatchEvent("compositionend")
  assert.deepEqual([f.mounted.element("h").contains(input), f.at(), f.view.getNode("f").input.value, f.control("f") === input], [true, "f", "日本", true])

  // In the same container the others can go around it.
  const around = form([field("f"), text("a"), text("b")]), stays = around.control("f")
  compose(stays, "に")
  around.send({ op: "move", nodeId: "f", parentId: "s", index: 2 })
  assert.deepEqual([ids(around.root), around.at(), around.view.getNode("f").input.source], [["a", "b", "f"], "f", "none"])
})

test("D3, a precaution for other browsers: a composition ends when its control has no focus any more, or types without one", () => {
  const f = form([group("g", [field("f")]), text("a")]), input = f.control("f")
  compose(input, "日本")
  f.doc.activeElement = null // no `blur` and no `compositionend`
  f.send({ op: "move", nodeId: "g", parentId: "s", index: 1 })
  assert.deepEqual([ids(f.root), f.view.getNode("f").input.value], [["a", "g"], "日本"])
  input.focus()
  input.value = "日本語"
  input.dispatchEvent("input")
  assert.equal(f.view.getNode("f").input.value, "日本語")

  compose(input, "日本語a")
  input.value = "Japan"
  input.dispatchEvent("input", { isComposing: false })
  assert.equal(f.view.getNode("f").input.value, "Japan")
})

test("D4: the late cleanup of a removed node leaves the new node with its id alone", () => {
  const f = form([group("t", [field("f")])]), input = f.control("f")
  compose(input, "に")
  f.send({ op: "move", nodeId: "f", parentId: "s", index: 0 }, { op: "remove", nodeId: "t" })
  // 250 columns and 201 rows are too many cells. The renderer has to remember that to draw the table when rows go.
  const columns = list(250, (i) => ({ key: `k${i}`, label: `${i}` }))
  f.send({ op: "insert", parentId: "s", index: 1, node: { id: "t", type: "table", label: "T", columns, children: list(201, (i) => ({ id: `r${i}`, type: "row", cells: { k0: i } })) } })
  const table = f.mounted.element("t")
  assert.equal(table.getAttribute("data-limit-exceeded"), "true")
  input.dispatchEvent("compositionend")
  assert.equal(f.mounted.element("t") === table, true)
  f.send(...list(2, (i) => ({ op: "remove", nodeId: `r${i}` })))
  assert.equal(table.getAttribute("data-limit-exceeded"), null, "The cleanup of the old node made the renderer forget the table")
  assert.equal(tag(f.mounted.element("r5"), "TD").textContent, "5")
})

test("D4: a table that takes the place of another component with its id is still watched for its size", () => {
  const rows = list(201, (i) => ({ id: `r${i}`, type: "row", cells: { k0: i } }))
  const f = form([group("t", rows)])
  f.send({ op: "replace", nodeId: "t", node: { id: "t", type: "table", label: "T", columns: list(250, (i) => ({ key: `k${i}`, label: `${i}` })), children: rows } })
  assert.equal(f.mounted.element("t").getAttribute("data-limit-exceeded"), "true")
  f.send(...list(2, (i) => ({ op: "remove", nodeId: `r${i}` })))
  assert.equal(f.mounted.element("t").getAttribute("data-limit-exceeded"), null)
})

test("D4: a close during a composition also takes a new node whose id was in a removed container", () => {
  const f = form([group("outer", [group("inner", [field("f")])])])
  compose(f.control("f"), "に")
  f.send({ op: "move", nodeId: "f", parentId: "s", index: 0 }, { op: "remove", nodeId: "outer" })
  f.send({ op: "insert", parentId: "s", index: 1, node: group("inner", [text("note", "Kyoto")]) })
  assert.match(seen(f.root), /Kyoto/)
  f.session.close("s")
  assert.deepEqual([ids(f.root), f.mounted.stats().nodes, seen(f.root).includes("Kyoto")], [[], 0, false], "Content of the closed surface is still on the page")
  f.mounted.dispose()
  assert.equal(f.mounted.stats().listeners, 0)
})

test("a control that is removed during a composition and comes back takes the next text, not the broken one", () => {
  const f = form([field("a"), field("f"), text("t")]), first = f.control("f")
  first.focus(); first.value = "上海"; first.dispatchEvent("input")
  compose(first, "上海bei")
  f.send({ op: "remove", nodeId: "f" })
  f.send({ op: "insert", parentId: "s", index: 0, node: field("f") }, { op: "move", nodeId: "a", parentId: "s", index: 2 })
  first.dispatchEvent("compositionend")
  const next = f.control("f")
  assert.equal(next === first, false)
  assert.deepEqual([next.value, f.view.getNode("f").input.value, ids(f.root)], ["上海", "上海", ["f", "t", "a"]])
  compose(next, "北京")
  next.dispatchEvent("compositionend")
  assert.equal(f.view.getNode("f").input.value, "北京")
})

// ---------------------------------------------------------------------------------------------------------------------- focus

test("D5: when the group of the focused control is hidden, the focus goes to the next control that shows", () => {
  const f = form([group("g", [group("in", [field("f"), field("beside")])]), group("off", [field("no")], { hidden: true }), field("next")])
  f.control("f").focus()
  f.send({ op: "set", nodeId: "g", props: { hidden: true } })
  assert.equal(f.at(), "next")

  // None after it: the root, as for a removal
  const last = form([field("before"), { id: "d", type: "disclosure", label: "D", open: true, children: [field("f")] }])
  last.control("f").focus()
  last.send({ op: "set", nodeId: "d", props: { open: false, hidden: true } })
  assert.equal(last.at(), "root")

  // A control beside a removed one is still the first choice, and a focus that shows never moves.
  const kept = form([group("g", [field("f"), field("beside")]), field("next")])
  kept.control("f").focus()
  kept.send({ op: "set", nodeId: "g", props: { title: "Trip" } })
  assert.equal(kept.at(), "f")
  kept.send({ op: "remove", nodeId: "f" })
  assert.equal(kept.at(), "beside")

  // Hiding the group and removing the focused child in one patch: the sibling beside it is now hidden too, so focus climbs out to the visible sibling after the group.
  const both = form([group("g", [field("a"), field("b")]), group("off", [field("no")], { hidden: true }), field("c")])
  both.control("a").focus()
  both.send({ op: "set", nodeId: "g", props: { hidden: true } }, { op: "remove", nodeId: "a" })
  assert.equal(both.at(), "c")

  // Nested hidden container + removed focused child with nothing visible after it: falls back to root.
  const bothEnd = form([group("g", [group("in", [field("a"), field("b")])])])
  bothEnd.control("a").focus()
  bothEnd.send({ op: "set", nodeId: "g", props: { hidden: true } }, { op: "remove", nodeId: "a" })
  assert.equal(bothEnd.at(), "root")
})

// ---------------------------------------------------------------------------------------------------------------------- passwords, fallbacks, two clicks

test("S5: a conflict of a password field does not show the producer's value, also after the field became plain text", () => {
  const f = form([field("pw", { kind: "password" }), field("plain")])
  for (const id of ["pw", "plain"]) { const input = f.control(id); input.value = "mine"; input.dispatchEvent("input") }
  f.send({ op: "set", nodeId: "plain", props: { value: "theirs" } }, { op: "set", nodeId: "pw", props: { value: "hunter2" } })
  assert.equal(tag(part(f.mounted.element("plain"), "conflict"), "SPAN").textContent, "Updated: theirs")
  const look = () => { const el = part(f.mounted.element("pw"), "conflict"); return [tag(el, "SPAN").textContent, all(el, (e) => e.tagName === "BUTTON").map((e) => e.textContent), f.control("pw").type] }
  assert.deepEqual(look(), ["Updated.", ["Keep mine", "Use updated"], "password"])
  // The field is no password field any more, but what the user typed into it stays one.
  for (const props of [{ kind: "text", value: "hunter3" }, { kind: "number" }, { kind: "text", options: [{ value: "hunter3", label: "H" }] }]) {
    f.send({ op: "set", nodeId: "pw", props })
    assert.deepEqual(look(), ["Updated.", ["Keep mine", "Use updated"], "password"], JSON.stringify(props))
  }
  assert.doesNotMatch(all(f.root, () => true).map((e) => e.textContent).join(" "), /hunter|mine\b(?<!Keep mine)/)
  all(part(f.mounted.element("pw"), "conflict"), (e) => e.getAttribute("data-conflict-action") === "theirs")[0].dispatchEvent("click")
  assert.equal(f.view.getNode("pw").input.value, "hunter3")
  assert.equal(part(f.mounted.element("pw"), "conflict"), undefined)
})

test("S5: a conflict on a text field is masked immediately when kind becomes password mid-composition", () => {
  const f = form([field("f")]), input = f.control("f")
  input.value = "mine"; input.dispatchEvent("input")
  f.send({ op: "set", nodeId: "f", props: { value: "theirs" } })
  assert.equal(tag(part(f.mounted.element("f"), "conflict"), "SPAN").textContent, "Updated: theirs")
  compose(input, "mine")
  f.send({ op: "set", nodeId: "f", props: { kind: "password" } })
  // Even before compositionend, the conflict text must be masked and both buttons must stay.
  const conf = part(f.mounted.element("f"), "conflict")
  assert.ok(conf)
  assert.equal(tag(conf, "SPAN").textContent, "Updated.")
  assert.deepEqual(all(conf, (e) => e.tagName === "BUTTON").map((e) => e.textContent), ["Keep mine", "Use updated"])
  assert.doesNotMatch(seen(f.root), /theirs/)
  // Also if the producer sends a new conflicting value while still composing.
  f.send({ op: "set", nodeId: "f", props: { value: "hunter2" } })
  assert.equal(tag(part(f.mounted.element("f"), "conflict"), "SPAN").textContent, "Updated.")
  assert.doesNotMatch(seen(f.root), /hunter2/)
  // Finishing composition transitions the input to password and keeps conflict controls working.
  input.dispatchEvent("compositionend")
  assert.equal(f.control("f").type, "password")
  const afterConf = part(f.mounted.element("f"), "conflict")
  assert.ok(afterConf)
  assert.equal(tag(afterConf, "SPAN").textContent, "Updated.")
  assert.deepEqual(all(afterConf, (e) => e.tagName === "BUTTON").map((e) => e.textContent), ["Keep mine", "Use updated"])
  all(afterConf, (e) => e.getAttribute("data-conflict-action") === "theirs")[0].dispatchEvent("click")
  assert.equal(f.view.getNode("f").input.value, "hunter2")
  assert.equal(part(f.mounted.element("f"), "conflict"), undefined)

  // Clicking "Keep mine" after a mid-composition secret transition also keeps user value and password masking.
  const k = form([field("f")]), kInput = k.control("f")
  kInput.value = "mine"; kInput.dispatchEvent("input")
  k.send({ op: "set", nodeId: "f", props: { value: "theirs" } })
  compose(kInput, "mine")
  k.send({ op: "set", nodeId: "f", props: { kind: "password" } })
  assert.equal(tag(part(k.mounted.element("f"), "conflict"), "SPAN").textContent, "Updated.")
  kInput.dispatchEvent("compositionend")
  all(part(k.mounted.element("f"), "conflict"), (e) => e.getAttribute("data-conflict-action") === "mine")[0].dispatchEvent("click")
  assert.deepEqual([k.control("f").type, k.view.getNode("f").input.value, part(k.mounted.element("f"), "conflict")], ["password", "mine", undefined])
})

test("a text field that becomes a password field during a composition takes the end of the text as a password", () => {
  const f = form([field("f")]), input = f.control("f")
  compose(input, "mi")
  f.send({ op: "set", nodeId: "f", props: { kind: "password" } })
  input.value = "密"
  input.dispatchEvent("compositionend")
  assert.deepEqual([f.control("f").type, f.control("f").value, f.view.getNode("f").input.secret], ["password", "密", true])
  assert.doesNotMatch(JSON.stringify(f.session.checkpoint()), /密/)
})

test("a fallback shows no value of the user, and the next surface with the same ids is whole again", () => {
  const bad = (context) => {
    const element = context.document.createElement("section")
    return { element, slot: element, update(node) { if (node.props.title === "boom") throw new Error("boom") } }
  }
  const f = form([group("g", [field("pw", { kind: "password" })])], {}, { components: { group: bad } }), input = f.control("pw")
  input.value = "hunter2"; input.dispatchEvent("input")
  f.send({ op: "set", nodeId: "g", props: { title: "boom" } })
  assert.equal(f.errors.length, 1)
  assert.equal(f.mounted.element("g").getAttribute("data-fallback"), "true")
  assert.deepEqual([f.control("pw") === input, input.value], [true, "hunter2"], "The controls in it stay")
  f.send({ op: "set", nodeId: "pw", props: { requires: ["field@9"], fallback: "Update the app." } })
  assert.equal(f.mounted.element("pw").getAttribute("data-degraded") !== null, true)
  assert.doesNotMatch(seen(f.root), /hunter2/)
  f.again([group("g", [field("pw", { kind: "password" })])])
  assert.deepEqual([f.mounted.element("g").getAttribute("data-fallback"), f.mounted.element("pw").getAttribute("data-degraded"), f.control("pw").value], [null, null, ""])
})

test("two fast clicks send one request, and two when the action may repeat", async () => {
  for (const repeat of [false, true]) {
    let finish
    const f = form([button("go", { action: { name: "go", ...(repeat ? { repeat } : {}) } })], { onAction: () => new Promise((done) => { finish = done }) }), el = tag(f.mounted.element("go"), "BUTTON")
    el.dispatchEvent("click")
    el.dispatchEvent("click")
    assert.equal(f.calls.length, repeat ? 2 : 1)
    assert.equal(new Set(f.calls.map(({ id }) => id)).size, f.calls.length)
    // A late answer to the first form changes nothing in the second one.
    f.again([button("go", { action: { name: "go" } })])
    finish({ status: "succeeded", message: "Booked for Kyoto" })
    await new Promise(setImmediate)
    assert.doesNotMatch(seen(f.root), /Kyoto/)
    assert.equal(tag(f.mounted.element("go"), "BUTTON").getAttribute("data-action-state"), "ready")
  }
})

// ---------------------------------------------------------------------------------------------------------------------- ./react

/** What `Surface` returns, and its HTML. React keeps the state of the components as long as the key stays. */
function drawn(session, surfaceId = "s") {
  let result
  const components = { field: ({ node }) => createElement("input", { readOnly: true, value: String(node.input?.value ?? "") }) }
  const Probe = () => { result = Surface({ session, surfaceId, components }); return result }
  const html = renderToStaticMarkup(createElement(Probe))
  return { key: result?.key ?? null, html }
}

test("React: a surface has one key from its start to its close, through updates, snapshots and new runs", () => {
  const a = stream("s", "a"), { session } = open([field("f")], {}, {}, a), first = drawn(session)
  assert.notEqual(first.key, null)
  assert.equal(first.html, '<input readOnly="" value=""/>', "The key adds no element")
  session.surface("s").setInput("f", "Kyoto")
  for (const event of [a.update(0, { op: "set", nodeId: "f", props: { label: "City" } }), a.start([field("f")], {}, 5), a.complete(5), stream("s", "b").start([field("f")])]) {
    assert.equal(session.receive(event).outcome, "applied")
    assert.deepEqual(drawn(session), { key: first.key, html: '<input readOnly="" value="Kyoto"/>' }, event.type)
  }
})

test("React: a surface that opens again, another surface and another session have another key", () => {
  const { session } = open([field("f")], {}, {}, stream("s", "a")), keys = [drawn(session).key]
  session.surface("s").setInput("f", "Kyoto")
  for (const epoch of ["b", "c"]) {
    session.close("s")
    assert.deepEqual(drawn(session), { key: null, html: "" })
    session.receive(stream("s", epoch).start([field("f")]))
    assert.equal(drawn(session).html, '<input readOnly="" value=""/>')
    keys.push(drawn(session).key)
  }
  session.receive(stream("other", "a").start([field("f")]))
  keys.push(drawn(session, "other").key, drawn(open([field("f")], {}, {}, stream("s", "a")).session).key)
  assert.equal(new Set(keys).size, 5)
})

test("./dom and ./react show the same values before and after a surface opens again", () => {
  const f = form([field("f"), field("g")]), values = () => [...drawn(f.session).html.matchAll(/value="([^"]*)"/g)].map(([, value]) => value)
  const both = (want) => assert.deepEqual([values(), ["f", "g"].map((id) => f.control(id).value)], [want, want])
  both(["", ""])
  const input = f.control("f"); input.value = "Kyoto"; input.dispatchEvent("input")
  both(["Kyoto", ""])
  f.again([field("f"), field("g")])
  both(["", ""])
})
