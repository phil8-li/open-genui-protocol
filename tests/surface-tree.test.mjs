import assert from "node:assert/strict"
import test from "node:test"
import { group, list, open, random, stream, text } from "./surface-fixtures.mjs"

const { start, update } = stream()

// ---------------------------------------------------------------- a naive tree that shares no code with the store

const copy = (value) => JSON.parse(JSON.stringify(value))
function find(root, id) {
  const stack = [{ node: root, parent: null, at: 0 }]
  while (stack.length) {
    const place = stack.pop()
    if (place.node.id === id) return place
    place.node.children?.forEach((node, at) => stack.push({ node, parent: place.node, at }))
  }
}
const all = (node, out = []) => { for (const child of node.children ?? []) { out.push(child); all(child, out) } return out }
function naive(root, op) {
  const target = op.nodeId && find(root, op.nodeId), parent = op.parentId && find(root, op.parentId).node
  if (op.op === "insert") (parent.children ??= []).splice(op.index ?? parent.children.length, 0, copy(op.node))
  else if (op.op === "replace") target.parent.children[target.at] = copy(op.node)
  else if (op.op === "remove") target.parent.children.splice(target.at, 1)
  else if (op.op === "move") {
    target.parent.children.splice(target.at, 1)
    ;(parent.children ??= []).splice(op.index ?? parent.children.length, 0, target.node)
  } else if (op.op === "set") {
    for (const key of op.unset ?? []) delete target.node[key]
    Object.assign(target.node, op.props)
  } else target.node[op.prop ?? "text"] += op.text
}

/** What a renderer keeps: ordered child lists, changed only by what a change names. */
function follow(model, change, view) {
  const detach = (id) => {
    const parent = model.parent.get(id)
    if (parent === undefined) return
    const kids = model.kids.get(parent)
    kids.splice(kids.indexOf(id), 1)
    model.parent.delete(id)
  }
  const put = (id, parent, next) => {
    const kids = model.kids.get(parent) ?? []
    model.kids.set(parent, kids)
    const at = next === undefined ? kids.length : kids.indexOf(next)
    assert.notEqual(at, -1, `the next sibling of "${id}" is not in place`)
    kids.splice(at, 0, id)
    model.parent.set(id, parent)
  }
  for (const id of change.removed) {
    assert.ok(model.nodes.delete(id), `removed "${id}" was not known`)
    detach(id)
  }
  for (const id of change.placed) {
    detach(id)
    const known = model.nodes.has(id)
    put(id, view.getParentId(id), view.getNextId(id))
    if (!known) {
      model.nodes.set(id, view.getNode(id))
      buildKids(id)
    }
  }
  function buildKids(id) {
    for (const kid of view.getChildIds(id)) {
      if (change.placed.includes(kid)) continue
      detach(kid)
      const fresh = !model.nodes.has(kid)
      if (fresh) model.nodes.set(kid, view.getNode(kid))
      put(kid, id, undefined)
      if (fresh) buildKids(kid)
    }
  }
  for (const id of change.updated) {
    assert.ok(model.nodes.has(id), `updated "${id}" was not known`)
    assert.notEqual(model.nodes.get(id), view.getNode(id), `updated "${id}" did not change`)
    model.nodes.set(id, view.getNode(id))
  }
}
const newModel = () => ({ nodes: new Map(), kids: new Map(), parent: new Map() })
function checkModel(model, view) {
  const visit = (id) => {
    const ids = view.getChildIds(id)
    assert.deepEqual(model.kids.get(id) ?? [], [...ids])
    for (const kid of ids) {
      assert.equal(model.nodes.get(kid), view.getNode(kid), `the model missed a change of "${kid}"`)
      assert.equal(view.getParentId(kid), id)
      visit(kid)
    }
  }
  visit(view.id)
  assert.equal(model.nodes.size, view.size)
}

const total = Number(process.env.SURFACE_RANDOM_OPS ?? 100_000)
test(`G7 G8: ${total} random operations equal a naive tree, untouched nodes keep identity, and a list model can follow`, () => {
  const next = random(20261223), pick = (n) => Math.floor(next() * n)
  let serial = 0, done = 0, revision = 0, rejected = 0
  const make = (id, kids) => kids ? group(id, kids, { title: `t${pick(50)}` }) : text(id, `v${pick(50)}`)
  let model = { id: "s", children: list(12, (g) => make(`g${g}`, list(12, (i) => make(`g${g}n${i}`)))) }
  const { session, view, changes } = open(copy(model.children)), followed = newModel()
  follow(followed, changes.pop(), view)
  while (done < total) {
    const draft = copy(model), patch = [], touched = new Set()
    for (let k = 1 + pick(4); k; k--) {
      const nodes = all(draft), groups = nodes.filter((node) => node.children), chosen = nodes[pick(nodes.length)], r = next()
      const parent = groups.length && next() < 0.9 ? groups[pick(groups.length)] : draft
      let op
      if (!chosen || (r < 0.25 && nodes.length < 350)) {
        const id = () => `x${serial++}`
        op = { op: "insert", parentId: parent.id, ...(next() < 0.8 ? { index: pick(parent.children.length + 1) } : {}), node: next() < 0.2 ? make(id(), list(pick(6), () => make(id()))) : make(id()) }
      } else if (r < 0.4 && (!chosen.children || nodes.length > 200)) op = { op: "remove", nodeId: chosen.id }
      else if (r < 0.6) {
        if (chosen === parent || find(chosen, parent.id)) continue
        const room = parent.children.length - (parent.children.includes(chosen) ? 1 : 0)
        op = { op: "move", nodeId: chosen.id, parentId: parent.id, ...(next() < 0.8 ? { index: pick(room + 1) } : {}) }
      } else if (r < 0.75) op = { op: "set", nodeId: chosen.id, props: { [chosen.children ? "title" : "text"]: `v${pick(50)}`, extra: pick(3) }, ...(next() < 0.3 ? { unset: ["extra"] } : {}) }
      else if (r < 0.85 && !chosen.children) op = { op: "append", nodeId: chosen.id, text: `+${pick(9)}` }
      else if (chosen.children) {
        const kids = chosen.children.map(copy).filter(() => next() < 0.95)
        for (let i = kids.length - 1; i > 0; i--) if (next() < 0.3) { const j = pick(i + 1); [kids[i], kids[j]] = [kids[j], kids[i]] }
        // Sometimes a new container takes some of the children over.
        const taken = next() < 0.3 ? kids.splice(0, pick(4)) : undefined
        op = { op: "replace", nodeId: chosen.id, node: { ...chosen, children: taken ? [make(`x${serial++}`, taken), ...kids] : kids } }
      } else op = { op: "replace", nodeId: chosen.id, node: make(chosen.id) }
      // Protocol 1 can only move and change by remove and insert, also with other children than before.
      if (op.op === "replace" && next() < 0.3) {
        const place = find(draft, op.nodeId), at = next() < 0.5 ? place.at : pick(place.parent.children.length)
        patch.push(copy({ op: "remove", nodeId: op.nodeId }))
        touched.add(op.nodeId)
        all(place.node).forEach(({ id }) => touched.add(id))
        naive(draft, { op: "remove", nodeId: op.nodeId })
        op = { op: "insert", parentId: place.parent.id, index: at, node: op.node }
      }
      patch.push(copy(op))
      for (const id of [op.nodeId, op.parentId]) if (id) touched.add(id)
      if (op.op === "replace" || op.op === "remove") all(find(draft, op.nodeId).node).forEach(({ id }) => touched.add(id))
      naive(draft, op)
      done++
    }
    if (!patch.length) continue
    if (next() < 0.05) {
      const before = view.snapshot(), result = session.receive(update(revision, ...patch, { op: "remove", nodeId: "missing" }))
      assert.equal(result.code, "unknown_node")
      assert.equal(view.snapshot(), before)
      changes.length = 0
      rejected++
      continue
    }
    const quiet = all(model).filter(({ id, children }) => !children && !touched.has(id)), witnesses = quiet.length ? list(3, () => quiet[pick(quiet.length)].id).map((id) => [id, view.getNode(id)]) : []
    const result = session.receive(update(revision, ...patch))
    assert.equal(result.outcome, "applied", result.message)
    model = draft
    revision++
    for (const [id, node] of witnesses) assert.equal(view.getNode(id), node, `untouched "${id}" changed identity`)
    const change = changes.pop()
    for (const ids of [change.placed, change.removed, change.updated]) assert.equal(new Set(ids).size, ids.length)
    follow(followed, change, view)
    if (revision % 50 === 0) {
      assert.deepEqual(view.snapshot().children, model.children)
      checkModel(followed, view)
    }
  }
  assert.deepEqual(view.snapshot().children, model.children)
  checkModel(followed, view)
  assert.ok(rejected > total / 1000)
})

test("a failure at every position of a batch restores order, properties, data, positions and identity", () => {
  const children = [group("a", list(6, (i) => text(`a${i}`)), { title: "A" }), group("b", [group("c", [text("c0"), text("c1", { $bind: "/n/1" })])]), text("t", "hello"), { id: "leaf", type: "group" }]
  const { session, view, changes } = open(children, {}, { data: { n: [1, 2, 3], o: { k: "v" } } })
  const good = [
    { op: "insert", parentId: "a", index: 2, node: group("n", [text("n0")]) }, { op: "move", nodeId: "a4", parentId: "n", index: 0 }, { op: "move", nodeId: "b", parentId: "a", index: 0 },
    { op: "set", nodeId: "a0", props: { text: "changed" } }, { op: "append", nodeId: "t", text: " world" }, { op: "remove", nodeId: "c" }, { op: "data", path: "/n/1", value: 9 },
    { op: "insert", parentId: "a", node: text("c") }, { op: "replace", nodeId: "a", node: group("a", [text("a3"), text("a0"), group("n", [text("a4", "y"), text("new")])]) },
    { op: "data", path: "/n/0" }, { op: "insert", parentId: "leaf", node: text("inner") }, { op: "move", nodeId: "inner", parentId: "s", index: 0 }, { op: "remove", nodeId: "a3" },
    { op: "data", path: "/o/z", value: { deep: [1] } }, { op: "set", nodeId: "t", unset: ["text"], props: { tone: "warning" } }, { op: "data", path: "", value: null },
  ]
  const ids = all({ children }).map(({ id }) => id)
  const state = () => ({ json: JSON.stringify(view.snapshot()), nodes: ids.map((id) => view.getNode(id)), kids: ["s", ...ids].map((id) => view.getChildIds(id)), next: ids.map((id) => [view.getParentId(id), view.getNextId(id)]), size: view.size, data: view.getData() })
  const before = state()
  changes.length = 0
  const bad = [{ op: "remove", nodeId: "nobody" }, { op: "insert", parentId: "s", node: group("p", [text("q"), text("q")]) }, { op: "replace", nodeId: "t", node: group("t", [text("t2"), text("a1"), text("t2")]) },
    { op: "insert", parentId: "s", index: 99, node: text("p") }, { op: "data", path: "/none/none", value: 1 }]
  for (let at = 0; at <= good.length; at++) for (const [kind, op] of bad.entries()) {
    const patch = [...good.slice(0, at), op, ...good.slice(at)]
    assert.equal(session.receive(update(0, ...patch)).outcome, "rejected", `position ${at}, failure ${kind}`)
    const after = state()
    assert.equal(after.json, before.json)
    assert.deepEqual(after.next, before.next)
    assert.equal(after.size, before.size)
    assert.equal(after.data, before.data)
    after.nodes.forEach((node, i) => assert.equal(node, before.nodes[i]))
    after.kids.forEach((kids, i) => assert.equal(kids, before.kids[i]))
  }
  assert.ok(changes.every(({ cause }) => cause === "status"))
  assert.equal(session.receive(update(0, ...good)).outcome, "applied")
  assert.equal(view.getData(), null)
})

test("4,000 batches that take nodes away and bring them back elsewhere: a failure restores all of it, and success equals a naive tree", () => {
  const next = random(20261223), pick = (n) => Math.floor(next() * n), ids = list(9, (i) => `n${i}`)
  const spare = (draft) => { const used = new Set(all(draft).map(({ id }) => id)); return ids.filter((id) => !used.has(id)) }
  /** A node, sometimes with others inside that are not in the tree now. */
  const make = (id, free, depth = 0) => next() < 0.4 ? text(id, `v${pick(9)}`)
    : group(id, depth > 1 ? [] : list(pick(3), () => free.length && make(free.splice(pick(free.length), 1)[0], free, depth + 1)).filter(Boolean))
  let model = { id: "s", children: [group("n0", [text("n1"), text("n2")]), group("n3", [group("n4", [])])] }, revision = 0, returned = 0
  const { session, view, changes } = open(copy(model.children)), followed = newModel()
  follow(followed, changes.pop(), view)
  const places = () => all(model).map(({ id }) => [id, view.getNode(id), view.getParentId(id), view.getNextId(id), view.getChildIds(id)])
  for (let round = 0; round < 4000; round++) {
    const draft = copy(model), patch = [], left = new Set()
    for (let k = 2 + pick(6); k; k--) {
      const nodes = all(draft), free = spare(draft), chosen = nodes[pick(nodes.length)], groups = [draft, ...nodes.filter((node) => node.children)], parent = groups[pick(groups.length)], r = next()
      let op
      if (!chosen || (free.length && r < 0.35)) {
        const id = free.splice(pick(free.length), 1)[0]
        if (left.has(id)) returned++
        op = { op: "insert", parentId: parent.id, index: pick(parent.children.length + 1), node: make(id, free) }
      } else if (r < 0.55) op = { op: "remove", nodeId: chosen.id }
      else if (r < 0.8) {
        if (find(chosen, parent.id)) continue
        op = { op: "move", nodeId: chosen.id, parentId: parent.id, index: pick(parent.children.length + (parent.children.includes(chosen) ? 0 : 1)) }
      } else op = { op: "replace", nodeId: chosen.id, node: make(chosen.id, [...free, ...all(chosen).map(({ id }) => id)]) }
      patch.push(copy(op))
      if (op.nodeId) for (const { id } of [chosen, ...all(chosen)]) left.add(id)
      naive(draft, op)
    }
    const before = view.snapshot(), was = places()
    for (let cut = 1; cut <= patch.length; cut++) assert.equal(session.receive(update(revision, ...patch.slice(0, cut), { op: "remove", nodeId: "nobody" })).code, "unknown_node")
    assert.equal(view.snapshot(), before)
    places().forEach((place, i) => place.forEach((part, k) => assert.equal(part, was[i][k])))
    assert.equal(view.size, was.length)
    if (!patch.length) continue
    changes.length = 0
    assert.equal(session.receive(update(revision++, ...patch)).outcome, "applied")
    model = draft
    assert.deepEqual(view.snapshot().children, model.children)
    follow(followed, changes.pop(), view)
    checkModel(followed, view)
  }
  assert.ok(returned > 100)
})

test("a refused batch that moved a node into a container that then went away leaves the tree whole", () => {
  const children = [group("g", [text("a"), text("b")]), group("h", [group("m", [])])], broken = { op: "remove", nodeId: "nobody" }
  for (const patch of [
    [{ op: "move", nodeId: "a", parentId: "h", index: 0 }, { op: "remove", nodeId: "h" }, { op: "insert", parentId: "g", index: 0, node: text("a", "new") }, broken],
    [{ op: "move", nodeId: "a", parentId: "m", index: 0 }, { op: "replace", nodeId: "h", node: group("h", []) }, { op: "insert", parentId: "g", index: 0, node: text("a", "new") }, broken],
    // The new container gets a second list in the same event.
    [{ op: "insert", parentId: "s", node: group("f", []) }, { op: "move", nodeId: "a", parentId: "f" }, { op: "replace", nodeId: "f", node: group("f", []) }, broken],
  ]) {
    const { session, view } = open(children), before = view.snapshot()
    assert.equal(session.receive(update(0, ...patch)).code, "unknown_node")
    assert.equal(view.snapshot(), before)
    assert.deepEqual([view.size, view.getParentId("a"), view.getNextId("a"), view.getParentId("m"), view.getChildIds("s")], [5, "g", "b", "h", ["g", "h"]])
    assert.equal(session.receive(update(0, { op: "move", nodeId: "a", parentId: "m" }, { op: "set", nodeId: "h", props: { title: "H" } })).outcome, "applied")
    assert.deepEqual(view.snapshot().children, [group("g", [text("b")]), group("h", [group("m", [text("a")])], { title: "H" })])
  }
})

test("G7: a title, a move and a resent container keep every child", () => {
  const { session, view, changes } = open([group("g", list(1000, (i) => text(`n${i}`)), { title: "Old" }), group("h", [])])
  const kids = list(1000, (i) => view.getNode(`n${i}`)), order = view.getChildIds("g")
  const same = () => kids.every((node, i) => view.getNode(`n${i}`) === node)
  session.receive(update(0, { op: "set", nodeId: "g", props: { title: "New" } }))
  assert.deepEqual([changes.at(-1).placed, changes.at(-1).removed, changes.at(-1).updated], [[], [], ["g"]])
  assert.ok(same() && view.getChildIds("g") === order)
  session.receive(update(1, { op: "move", nodeId: "g", parentId: "h" }))
  assert.deepEqual([changes.at(-1).placed, changes.at(-1).removed, changes.at(-1).updated], [["g"], [], []])
  assert.ok(same() && view.getChildIds("g") === order)
  session.receive(update(2, { op: "replace", nodeId: "g", node: group("g", list(1000, (i) => text(`n${i}`)), { title: "Newer" }) }))
  assert.deepEqual([changes.at(-1).placed, changes.at(-1).removed, changes.at(-1).updated], [[], [], ["g"]])
  assert.ok(same() && view.getChildIds("g") === order)
})

test("G14: a snapshot changes only what differs, and places only nodes outside the longest ordered run", () => {
  const rows = list(500, (i) => text(`n${i}`))
  const { session, view, changes } = open([group("g", rows)])
  const nodes = rows.map(({ id }) => view.getNode(id)), snapshot = view.snapshot()
  const again = (children) => session.receive({ type: "surface.started", data: { surfaceId: "s", revision: view.info().revision + 1, root: { children } } })
  again([group("g", rows)])
  assert.equal(view.snapshot(), snapshot)
  assert.deepEqual([changes.at(-1).cause, changes.at(-1).placed, changes.at(-1).updated], ["snapshot", [], []])
  const moved = [rows[499], ...rows.slice(0, 200), ...rows.slice(201, 499), text("extra")]
  moved[5] = text("n4", "changed")
  again([group("g", moved)])
  const change = changes.at(-1)
  assert.deepEqual([change.placed, change.removed, change.updated], [["extra", "n499"], ["n200"], ["n4"]])
  nodes.forEach((node, i) => { if (i !== 4 && i !== 200) assert.equal(view.getNode(`n${i}`), node) })
})

test("a container that leaves and returns in one event with other children can be followed", () => {
  const { session, view, changes } = open([group("g", [text("a"), text("b"), text("c")])]), model = newModel(), a = view.getNode("a")
  follow(model, changes.at(-1), view)
  for (const node of [group("g", [text("c"), text("a"), text("new")]), group("g", [group("in", [text("c"), text("a")]), text("new")]), group("g", [])]) {
    session.receive(update(view.info().revision, { op: "remove", nodeId: "g" }, { op: "insert", parentId: "s", index: 0, node }))
    follow(model, changes.at(-1), view)
    checkModel(model, view)
    assert.deepEqual(view.snapshot().children, [node])
    if (node.children.length) assert.equal(view.getNode("a"), a)
  }
  assert.deepEqual([...changes.at(-1).removed].sort(), ["a", "c", "in", "new"])
})

test("protocol 1 moves a node by remove and insert, and it stays the same node", () => {
  const { session, view, changes } = open([text("a"), text("b"), group("g", [])])
  const node = view.getNode("a")
  session.receive(update(0, { op: "remove", nodeId: "a" }, { op: "insert", parentId: "g", index: 0, node: text("a") }))
  assert.equal(view.getNode("a"), node)
  assert.deepEqual([changes.at(-1).placed, changes.at(-1).removed, changes.at(-1).updated], [["a"], [], []])
  session.receive(update(1, { op: "remove", nodeId: "a" }, { op: "insert", parentId: "s", index: 0, node: text("a", "new") }))
  assert.deepEqual([changes.at(-1).placed, changes.at(-1).removed, changes.at(-1).updated], [["a"], [], ["a"]])
  session.receive(update(2, { op: "insert", parentId: "s", node: text("z") }, { op: "remove", nodeId: "z" }))
  assert.deepEqual([changes.at(-1).placed, changes.at(-1).removed, changes.at(-1).updated], [[], [], []])
})

test("an unchanged branch of a snapshot is the same object", () => {
  const { session, view } = open([group("a", [text("a0")]), group("b", [text("b0"), text("b1")])])
  const before = view.snapshot()
  session.receive(update(0, { op: "set", nodeId: "b1", props: { text: "y" } }))
  const after = view.snapshot()
  assert.notEqual(after, before)
  assert.equal(after.children[0], before.children[0])
  assert.equal(after.children[1].children[0], before.children[1].children[0])
  assert.equal(after.children[1].children[1].text, "y")
  assert.ok(Object.isFrozen(after) && Object.isFrozen(after.children[1].children))
})

test("operations refuse a wrong target and name the reason", () => {
  const { session, view } = open([group("g", [group("h", [text("t")])]), text("u"), { id: "n", type: "text", text: "1", level: 3 }, text("empty", "x", { children: [] })])
  const cases = [
    [{ op: "move", nodeId: "g", parentId: "h" }, "invalid_move"], [{ op: "move", nodeId: "g", parentId: "g" }, "invalid_move"], [{ op: "move", nodeId: "u", parentId: "t" }, "invalid_target"],
    [{ op: "insert", parentId: "u", node: text("x") }, "invalid_target"], [{ op: "insert", parentId: "empty", node: text("x") }, "invalid_target"], [{ op: "move", nodeId: "u", parentId: "empty" }, "invalid_target"], [{ op: "insert", parentId: "g", index: 2, node: text("x") }, "out_of_range"], [{ op: "move", nodeId: "u", parentId: "s", index: 4 }, "out_of_range"],
    [{ op: "insert", parentId: "g", node: text("u") }, "duplicate_id"], [{ op: "insert", parentId: "g", node: text("s") }, "duplicate_id"], [{ op: "replace", nodeId: "u", node: text("v") }, "replacement_id_mismatch"],
    [{ op: "append", nodeId: "n", prop: "level", text: "x" }, "invalid_target"], [{ op: "append", nodeId: "g", text: "x" }, "invalid_target"], [{ op: "append", nodeId: "g", prop: "__proto__", text: "x" }, "invalid_target"],
    [{ op: "remove", nodeId: "s" }, "invalid_target"], [{ op: "set", nodeId: "s", props: {} }, "invalid_target"], [{ op: "set", nodeId: "none", props: {} }, "unknown_node"],
    [{ op: "data", path: "total", value: 1 }, "invalid_path"], [{ op: "data", path: "/a~2", value: 1 }, "invalid_path"], [{ op: "data", path: "/a/b", value: 1 }, "invalid_path"],
  ]
  for (const [op, code] of cases) {
    const result = session.receive(update(0, op))
    assert.equal(result.code, code, JSON.stringify(op))
    assert.match(result.message, /operation 0.*Send a new surface\.started for "s" at revision 0 or later\.$/i)
  }
  assert.equal(view.info().revision, 0)
})

test("limits count during the event, and the last good state stays", () => {
  const limits = { maxNodes: 4, maxDepth: 2, maxTextLength: 10, maxDataBytes: 40, maxOps: 3 }
  const { session, view } = open([group("g", [text("a")])], { limits }, { data: { t: "x" } })
  const code = (...patch) => session.receive(update(view.info().revision, ...patch)).code
  assert.equal(code({ op: "insert", parentId: "g", node: text("b") }, { op: "insert", parentId: "g", node: text("c") }, { op: "insert", parentId: "g", node: text("d") }), "max_nodes")
  assert.equal(code({ op: "insert", parentId: "g", node: group("h", [text("i")]) }), "max_depth")
  assert.equal(code({ op: "insert", parentId: "s", node: group("p", []) }, { op: "move", nodeId: "g", parentId: "p" }), "max_depth")
  assert.equal(code({ op: "set", nodeId: "a", props: { text: "12345678901" } }), "max_text")
  assert.equal(code({ op: "append", nodeId: "a", text: "1234567890" }), "max_text")
  assert.equal(code({ op: "data", path: "/t", value: "x".repeat(60) }), "max_data")
  assert.equal(code(...list(4, () => ({ op: "set", nodeId: "a", props: {} }))), "invalid_event")
  assert.equal(code({ op: "append", nodeId: "a", text: "123456789" }), undefined)
  assert.equal(session.receive({ type: "surface.started", data: { surfaceId: "wide", revision: 0, root: { children: list(5, (i) => text(`n${i}`)) } } }).code, "max_nodes")
  assert.equal(session.surface("wide"), undefined)
})

test("data: pointers, arrays, removal and hostile keys", () => {
  const { session, view } = open([text("t", { $bind: "/rows/1/name" })], {}, { data: { rows: [{ name: "a" }, { name: "b" }], "a/b": { "~": 1 } } })
  const send = (...patch) => session.receive(update(view.info().revision, ...patch))
  const rows = view.getData("/rows/0")
  send({ op: "data", path: "/rows/1/name", value: "c" })
  assert.equal(view.getNode("t").props.text, "c")
  assert.equal(view.getData("/rows/0"), rows)
  send({ op: "data", path: "/rows/-", value: { name: "d" } })
  assert.equal(view.getData("/rows").length, 3)
  send({ op: "data", path: "/rows/0" })
  assert.equal(view.getNode("t").props.text, "d")
  assert.equal(send({ op: "data", path: "/rows/2", value: 1 }).code, "invalid_path")
  assert.equal(send({ op: "data", path: "/rows/01", value: 1 }).code, "invalid_path")
  send({ op: "data", path: "/a~1b/~0", value: 2 })
  assert.equal(view.getData("/a~1b/~0"), 2)
  assert.equal(session.receive(`{"type":"surface.updated","data":{"surfaceId":"s","baseRevision":${view.info().revision},"nextRevision":${view.info().revision + 1},"patch":[{"op":"data","path":"/__proto__","value":{"polluted":true}},{"op":"data","path":"/constructor","value":1},{"op":"set","nodeId":"t","props":{"__proto__":{"x":1}}}]}}`).outcome, "applied")
  assert.equal({}.polluted, undefined)
  assert.equal(view.getData("/__proto__/polluted"), true)
  assert.equal(view.getData("/constructor"), 1)
  assert.equal(view.getData("/toString"), undefined)
  assert.ok(Object.hasOwn(view.getNode("t").props, "__proto__"))
  assert.equal(Object.getPrototypeOf(view.getNode("t").props), Object.prototype)
  send({ op: "data", path: "" })
  assert.equal(view.getData(), undefined)
  assert.equal("data" in view.snapshot(), false)
  // To remove what is not there changes nothing, and gives nobody an object that is not frozen.
  assert.equal(send({ op: "data", path: "/none" }).outcome, "applied")
  assert.equal(view.getData(), undefined)
  assert.equal(send({ op: "data", path: "/none/deeper" }).code, "invalid_path")
  send({ op: "data", path: "/fresh", value: true })
  assert.deepEqual(view.getData(), { fresh: true })
  const same = view.getData()
  send({ op: "data", path: "/none" })
  assert.equal(view.getData(), same)
  send({ op: "data", path: "/fresh" })
  assert.deepEqual(view.getData(), {})
  assert.ok(Object.isFrozen(view.getData()))
})

test("an object with $bind and other keys is a binding only when $bind is a pointer", () => {
  const { view } = open([{ id: "own", type: "row", cells: { $bind: "yes", name: "Ada" } }, { id: "empty", type: "row", cells: { $bind: "", name: "Ada" } },
    text("newer", { $bind: "/total", format: "money" }), text("wrong", { $bind: "total" })], {}, { data: { total: 5 } })
  assert.deepEqual([view.getNode("own").props.cells, view.getNode("empty").props.cells], [{ $bind: "yes", name: "Ada" }, { $bind: "", name: "Ada" }])
  // A later version can add keys to a binding, and this one still shows the value.
  assert.deepEqual([view.getNode("newer").props.text, view.getNode("wrong").props.text], ["5", undefined])
})

test("a data change finds the nodes bound above, at and below its path, and no other", () => {
  const { session, view, changes } = open([text("whole", { $bind: "/a/b/c" }), { id: "row", type: "row", cells: { x: { $bind: "/a/b" }, y: 1 } }, text("other", { $bind: "/a/z" }),
    { id: "deep", type: "row", cells: { list: [{ $bind: "/a/b/c" }] } }], {}, { data: { a: { b: { c: "1" }, z: "z" } } })
  const updated = (path, value) => {
    session.receive(update(view.info().revision, { op: "data", path, ...(value === undefined ? {} : { value }) }))
    return [...changes.at(-1).updated].sort()
  }
  assert.deepEqual(updated("/a/b/c", "2"), ["row", "whole"])
  assert.deepEqual(updated("/a/b/c", "2"), [])
  assert.deepEqual(updated("/a", { b: { c: "3" }, z: "z" }), ["row", "whole"])
  assert.deepEqual(updated("/a/z", "y"), ["other"])
  assert.deepEqual(updated("", {}), ["other", "row", "whole"])
  assert.deepEqual(view.getNode("deep").props.cells.list, [{ $bind: "/a/b/c" }])
  assert.equal("x" in view.getNode("row").props.cells, false)
})
