import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import ts from "typescript"
import * as full from "@phil8-li/open-genui-protocol/dom"
import * as core from "@phil8-li/open-genui-protocol/dom-core"
import { coreCatalog } from "../dist/catalog.js"
import { createSyntheticDom } from "../fixtures/dom.mjs"
import { open, text } from "./surface-fixtures.mjs"

const table = { id: "table", type: "table", label: "Trains", columns: [{ key: "time", label: "Time" }],
  children: [{ id: "row", type: "row", cells: { time: "12:45" } }] }
const button = (id) => ({ id, type: "button", text: id, action: { name: id }, liveAction: true })
const contents = (el) => [el.tagName, el.textContent, ...el.children.map(contents)]

test("the smaller entry draws the same answer and sends the same actions", () => {
  function draw({ mountSurface }) {
    const { root } = createSyntheticDom()
    const { session, send, calls } = open([text("text", "Next train"), table, button("book"), button("later")])
    const mounted = mountSurface(root, session, "s")
    assert.throws(() => full.mountSurface(root, session, "s"), RangeError)
    assert.match(JSON.stringify(contents(root)), /12:45/)
    assert.equal(send({ op: "set", nodeId: "text", props: { text: "Last train" } }).outcome, "applied")
    for (const id of ["book", "later"]) mounted.element(id).children[0].dispatchEvent("click")
    assert.deepEqual(calls.map(({ name }) => name), ["book", "later"])
    const result = [contents(root), mounted.stats()]
    assert.match(JSON.stringify(result), /Last train/)
    mounted.dispose()
    assert.equal(mounted.stats().listeners, 0)
    return result
  }
  assert.deepEqual(draw(core), draw(full))
})

const component = (type, props = {}) => ({ id: type, type, label: type, ...props })
const additional = [
  component("card"), component("metric", { value: 42 }), component("badge", { text: "New" }),
  component("tabs", { children: [component("tab")] }), component("slider"), component("stepper"),
  component("diff", { before: "a", after: "b" }), component("timeline", { items: [] }),
  component("markdown", { text: "**bold**" }), component("diagram", { kind: "bar" }),
  component("sandbox", { html: "<b>private</b>", fallback: "Preview unavailable" }),
]

test("extended controls are inert text without their renderer; a host can supply one", () => {
  const { root } = createSyntheticDom(), { session, calls, send } = open(additional)
  const mounted = core.mountSurface(root, session, "s", { allowSandbox: true })
  for (const { id } of [...additional, ...additional.find((n) => n.id === "tabs").children]) {
    const el = mounted.element(id)
    assert.equal(el.getAttribute("data-fallback"), "true", id)
    if (!["card", "tabs", "tab"].includes(id)) assert.equal(el.children.length, 0)
    el.dispatchEvent("click")
  }
  assert.equal(mounted.element("sandbox").textContent, "Preview unavailable")
  assert.deepEqual(calls, [])
  mounted.dispose()
  const custom = core.mountSurface(root, session, "s", { components: {
    badge({ document, node }) {
      const element = document.createElement("strong")
      function update(next) { element.textContent = next.props.text }
      update(node)
      return { element, update }
    },
  } })
  assert.deepEqual(contents(custom.element("badge")), ["STRONG", "New"])
  assert.equal(send({ op: "set", nodeId: "badge", props: { text: "Sold" } }).outcome, "applied")
  assert.equal(custom.element("badge").textContent, "Sold")
  custom.dispose()
})

test("fallback containers keep panels, required fields, actions and later inserts reachable", () => {
  const { root } = createSyntheticDom(), { session, calls, send } = open([
    component("card", { children: [text("price", "Fare: 10"), button("details"), component("tabs", { children: [
      component("tab", { children: [component("field", { required: true })] }),
      component("tab", { id: "other", children: [] }),
    ] })] }),
    { ...button("book"), action: { name: "book", args: { who: { $input: "field" } } } },
  ])
  const mounted = core.mountSurface(root, session, "s")
  assert.equal(send({ op: "insert", parentId: "other", index: 0, node: text("later", "More times") }).outcome, "applied")
  for (const id of ["price", "details", "field", "later"]) assert.ok(mounted.element("card").contains(mounted.element(id)), id)
  assert.equal(mounted.element("later").textContent, "More times")
  const input = mounted.element("field").children.find((el) => el.tagName === "INPUT")
  input.value = "Ada"
  input.dispatchEvent("input")
  mounted.element("book").children[0].dispatchEvent("click")
  assert.equal(calls[0].args.who, "Ada")
  mounted.dispose()
})

test("the full entry still renders all 25 components without a fallback", () => {
  const { root } = createSyntheticDom(), { session } = open([
    component("group"), component("heading", { text: "Trains" }), text("text"), component("notice", { text: "Late" }),
    button("button"), component("field"), component("checkbox"), component("disclosure"), component("progress"), table,
    component("chart", { series: [] }), component("asset", { uri: "receipt", mediaType: "image/png" }), ...additional,
  ])
  const mounted = full.mountSurface(root, session, "s")
  assert.equal(mounted.stats().nodes, 25)
  for (const type of Object.keys(coreCatalog.components)) {
    const el = mounted.element(type)
    assert.equal(el.getAttribute("data-node-type"), type)
    assert.equal(el.getAttribute("data-fallback"), null, type)
  }
  mounted.dispose()
})

test("both entries expose the same function and seven shared types", () => {
  for (const entry of [core, full]) assert.deepEqual(Object.keys(entry), ["mountSurface"])
  const files = ["dom", "dom-core"].map((entry) => new URL(`../dist/${entry}.d.ts`, import.meta.url).pathname)
  const program = ts.createProgram(files, { module: ts.ModuleKind.NodeNext, skipLibCheck: true })
  const checker = program.getTypeChecker()
  const [a, b] = files.map((file) => new Map(checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(file))).map((sym) => [sym.name, sym])))
  const names = ["AssetRef", "DomComponent", "DomContext", "DomInstance", "MountOptions", "MountStats", "MountedSurface", "mountSurface"]
  for (const entry of [a, b]) assert.deepEqual([...entry.keys()].sort(), names)
  for (const name of names.slice(0, -1)) assert.equal(checker.getAliasedSymbol(a.get(name)) === checker.getAliasedSymbol(b.get(name)), true, name)
  const signature = (entry) => checker.typeToString(checker.getTypeOfSymbol(entry.get("mountSurface")))
  assert.equal(signature(a), signature(b))
  for (const file of ["dom-core", "dom-engine"]) {
    assert.doesNotMatch(readFileSync(new URL(`../dist/${file}.js`, import.meta.url), "utf8"), /dom-primitives|sandbox-css/)
  }
})
