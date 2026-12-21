import { apply, render } from "./dist/index.js"
import { state, finish } from "./example.mjs"
import test from "node:test"
import assert from "node:assert/strict"
const update = (patch) => ({
  type: "surface.updated",
  data: { surfaceId: "card", baseRevision: 0, nextRevision: 1, patch },
})
const remove = { op: "remove", nodeId: "rain" }
test("patches are atomic and revisions cannot replay", () => {
  assert.throws(() => apply(state, update([remove, remove])))
  const next = apply(state, update([remove]))
  assert.equal(next.items.length, 2)
  assert.equal(state.items.length, 3)
  assert.throws(() => apply(next, finish))
  assert.throws(() => apply(next, update([remove])))
})
test("no raw HTML or duplicate ids", () => {
  for (const node of [{ type: "html", id: "bad", text: "bad" }, state.items[0]])
    assert.throws(() => apply(state, update([{ op: "insert", parentId: "card", index: 1, node }])))
})
test("buttons become actionable only after completion", () => {
  const root = {
    ownerDocument: { createElement: () => ({}) },
    replaceChildren(...items) {
      this.items = items
    },
  }
  let selected
  render(root, state, () => {})
  assert.equal(root.items[2].disabled, true)
  render(root, apply(state, finish), (id) => {
    selected = id
  })
  root.items[2].onclick()
  assert.equal(selected, "more")
  assert.throws(() => apply(apply(state, finish), finish))
})

import {patchTree} from "./dist/tree.js"
test("nested updates commit together and never mutate the input",()=>{
  const root={id:"root",children:[{type:"group",id:"p",children:[]}]}
  const insert={op:"insert",parentId:"p",index:0,node:{id:"leaf",type:"text"}}
  assert.equal(patchTree(root,[insert,insert]),null)
  assert.equal(patchTree(root,[insert,{op:"replace",nodeId:"leaf",node:{id:"other",type:"text"}}]),null)
  assert.equal(patchTree(root,[insert]).children[0].children[0].id,"leaf")
  assert.equal(root.children[0].children.length,0)
})
