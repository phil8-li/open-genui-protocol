import assert from "node:assert/strict"
import test from "node:test"
import { createTreeSession, nodeMap, patchTree } from "../dist/tree.js"

const leaf = (id, text = "") => ({ id, type: "text", text })
const group = (id, title, ...children) => ({ id, type: "group", title, children })

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makePlainListModel(root) {
  const parents = new Map()
  const children = new Map()
  const own = new Map()
  const mount = (node, parentId) => {
    if (parentId !== null) parents.set(node.id, parentId)
    const { children: kids, ...rest } = node
    own.set(node.id, rest)
    if (kids) {
      children.set(node.id, kids.map((c) => c.id))
      for (const c of kids) mount(c, node.id)
    } else {
      children.delete(node.id)
    }
  }
  mount(root, null)
  return { parents, children, own }
}

function applyChangesToModel(model, changes, snapshot) {
  const snapIndex = new Map()
  const snapParent = new Map()
  const snapNext = new Map()
  const walk = (node, parentId) => {
    snapIndex.set(node.id, node)
    if (parentId !== null) snapParent.set(node.id, parentId)
    if (node.children) {
      for (let i = 0; i < node.children.length; i++) {
        const c = node.children[i]
        snapNext.set(c.id, i + 1 < node.children.length ? node.children[i + 1].id : null)
        walk(c, node.id)
      }
    }
  }
  walk(snapshot, null)

  // Verify the contract invariant: the next sibling of an entry in `placed` is never a later entry.
  const placedSet = new Set(changes.placed)
  assert.equal(placedSet.size, changes.placed.length, "placed ids must be unique")
  const seenPlaced = new Set()
  for (let i = changes.placed.length - 1; i >= 0; i--) {
    const id = changes.placed[i]
    const nextId = snapNext.get(id)
    if (nextId !== null && nextId !== undefined) {
      assert.equal(seenPlaced.has(nextId), false, `next sibling ${nextId} of ${id} appeared later in placed`)
    }
    seenPlaced.add(id)
  }

  // 1. Remove gone nodes.
  for (const id of changes.removed) {
    const oldParent = model.parents.get(id)
    if (oldParent !== undefined) {
      const list = model.children.get(oldParent)
      if (list) {
        const idx = list.indexOf(id)
        if (idx !== -1) list.splice(idx, 1)
      }
    }
    model.parents.delete(id)
    model.children.delete(id)
    model.own.delete(id)
  }

  // 2. Mount or move placed nodes before their next sibling.
  const mountFresh = (id) => {
    const node = snapIndex.get(id)
    assert.ok(node, `placed node ${id} must exist in snapshot`)
    const { children: kids, ...rest } = node
    model.own.set(id, rest)
    if (kids) {
      const list = []
      model.children.set(id, list)
      for (const c of kids) {
        // Existing nodes moved into a fresh container will be placed in order by `placed`.
        if (!model.own.has(c.id)) {
          model.parents.set(c.id, id)
          list.push(c.id)
          mountFresh(c.id)
        }
      }
    } else {
      model.children.delete(id)
    }
  }

  for (const id of changes.placed) {
    if (model.own.has(id)) {
      // Existing node moved: detach from old parent.
      const oldParent = model.parents.get(id)
      if (oldParent !== undefined) {
        const list = model.children.get(oldParent)
        if (list) {
          const idx = list.indexOf(id)
          if (idx !== -1) list.splice(idx, 1)
        }
      }
    } else {
      mountFresh(id)
    }
    const newParent = snapParent.get(id)
    const nextId = snapNext.get(id)
    const dst = model.children.get(newParent)
    assert.ok(dst, `destination parent ${newParent} must exist in model before placing ${id}`)
    const beforeIdx = nextId === null ? dst.length : dst.indexOf(nextId)
    assert.notEqual(beforeIdx, -1, `next sibling ${nextId} must already exist in ${newParent} before placing ${id}`)
    dst.splice(beforeIdx, 0, id)
    model.parents.set(id, newParent)
  }

  // 3. Apply updated own properties.
  for (const id of changes.updated) {
    const node = snapIndex.get(id)
    assert.ok(node)
    const { children: kids, ...rest } = node
    model.own.set(id, rest)
    if (kids && !model.children.has(id)) model.children.set(id, [])
    if (!kids) model.children.delete(id)
  }

  // Rebuild JSON tree from model and compare to snapshot.
  const rebuild = (id) => {
    const rest = model.own.get(id)
    assert.ok(rest, `missing node ${id} in model`)
    const kids = model.children.get(id)
    return kids ? { ...rest, children: kids.map(rebuild) } : { ...rest }
  }
  assert.deepEqual(rebuild(snapshot.id), snapshot)
}

test("G7: set changes container properties while preserving 100% child identity and detaching payloads", () => {
  const children = Array.from({ length: 1000 }, (_, i) => leaf(`n${i}`, `row ${i}`))
  const root = { id: "r", children: [group("g", "Draft", ...children), leaf("tail", "end")] }
  const session = createTreeSession(root)
  assert.equal(session.changes(), null)
  const before = new Map(children.map((c) => [c.id, session.getNode(c.id)]))
  const tailBefore = session.getNode("tail")
  const meta = { tags: ["a"] }

  const next = session.apply([{ op: "set", nodeId: "g", props: { title: "Final", meta }, unset: ["missing"] }])
  assert.ok(next)
  assert.equal(session.getNode("g").title, "Final")
  assert.equal(session.getNode("g").meta.tags[0], "a")
  meta.tags.push("mutated")
  assert.deepEqual(session.getNode("g").meta.tags, ["a"])
  assert.ok(Object.isFrozen(session.getNode("g").meta))
  for (const c of children) assert.equal(session.getNode(c.id), before.get(c.id))
  assert.equal(session.getNode("tail"), tailBefore)
  assert.deepEqual(session.changes(), { placed: [], removed: [], updated: ["g"] })

  // Unset removes properties without changing children identity.
  assert.ok(session.apply([{ op: "set", nodeId: "g", unset: ["meta"] }]))
  assert.equal("meta" in session.getNode("g"), false)
  for (const c of children) assert.equal(session.getNode(c.id), before.get(c.id))

  // Reserved properties and invalid shapes are rejected atomically.
  const snap = session.snapshot()
  for (const bad of [
    [{ op: "set", nodeId: "g", props: { id: "x" } }],
    [{ op: "set", nodeId: "g", props: { type: "text" } }],
    [{ op: "set", nodeId: "g", props: { children: [] } }],
    [{ op: "set", nodeId: "g", unset: ["id"] }],
    [{ op: "set", nodeId: "g", unset: ["type"] }],
    [{ op: "set", nodeId: "g", unset: ["children"] }],
    [{ op: "set", nodeId: "g", unset: [123] }],
    [{ op: "set", nodeId: "g", props: null }],
    [{ op: "set", nodeId: "r", props: { title: "nope" } }],
  ]) {
    assert.equal(session.apply(bad), null)
    assert.equal(session.snapshot(), snap)
  }
  assert.equal(session.apply([{ op: "set", nodeId: "g", props: { fn: () => {} } }]), null)
  assert.equal(session.stats().lastRejectionCategory, "uncloneable_payload")
})

test("G7: replace of a container reuses unchanged descendants and preserves exact counts", () => {
  const children = Array.from({ length: 1000 }, (_, i) => leaf(`n${i}`, `row ${i}`))
  const nested = group("sub", "Sub", leaf("s1", "one"), leaf("s2", "two"))
  const root = { id: "r", children: [group("g", "Draft", nested, ...children)] }
  const session = createTreeSession(root)
  const before = new Map([...children.map((c) => [c.id, session.getNode(c.id)]), ["sub", session.getNode("sub")], ["s1", session.getNode("s1")], ["s2", session.getNode("s2")]])

  const next = session.apply([{
    op: "replace",
    nodeId: "g",
    node: group("g", "Final", structuredClone(nested), ...children.map((c) => ({ ...c }))),
  }])
  assert.ok(next)
  assert.equal(session.getNode("g").title, "Final")
  for (const [id, node] of before) assert.equal(session.getNode(id), node)
  assert.equal(session.stats().lastChangedNodes, 1004)
  assert.deepEqual(session.changes(), { placed: [], removed: [], updated: ["g"] })
})

test("G7: move keeps 100% identity of a 1,000-child group, updates depths, and rejects invalid moves", () => {
  const children = Array.from({ length: 1000 }, (_, i) => leaf(`n${i}`, `row ${i}`))
  const root = { id: "r", children: [group("g", "Box", ...children), group("h", "Target"), leaf("a", "leaf")] }
  const session = createTreeSession(root, { maxDepth: 4 })
  const before = new Map([["g", session.getNode("g")], ...children.map((c) => [c.id, session.getNode(c.id)])])

  // Move 1,000-child group into h (depth 1 -> 2, children 2 -> 3).
  assert.ok(session.apply([{ op: "move", nodeId: "g", parentId: "h" }]))
  for (const [id, node] of before) assert.equal(session.getNode(id), node)
  assert.deepEqual(session.changes(), { placed: ["g"], removed: [], updated: [] })
  // Depth changes below moved node do not inflate changedEntries.
  assert.equal(session.stats().lastChangedNodes, 1)
  assert.ok(session.stats().lastChangedEntries <= 5)

  // Moving deeper past maxDepth is rejected atomically.
  assert.ok(session.apply([{ op: "insert", parentId: "h", index: 1, node: group("d2", "D2", group("d3", "D3")) }]))
  const snap = session.snapshot()
  assert.equal(session.apply([{ op: "move", nodeId: "g", parentId: "d3" }]), null)
  assert.equal(session.stats().lastRejectionCategory, "max_depth")
  assert.equal(session.snapshot(), snap)

  // Invalid moves: self, own subtree, non-container destination, out-of-range, missing ids.
  for (const [bad, cat] of [
    [[{ op: "move" }], "invalid_input"],
    [[{ op: "move", nodeId: "g", parentId: "g" }], "invalid_input"],
    [[{ op: "move", nodeId: "h", parentId: "g" }], "invalid_input"],
    [[{ op: "move", nodeId: "g", parentId: "a" }], "invalid_input"],
    [[{ op: "move", nodeId: "missing", parentId: "r" }], "unknown_node"],
    [[{ op: "move", nodeId: "g", parentId: "missing" }], "unknown_node"],
    [[{ op: "move", nodeId: "g", parentId: "h", index: 2 }], "out_of_range"],
    [[{ op: "move", nodeId: "g", parentId: "h", index: -1 }], "out_of_range"],
  ]) {
    assert.equal(session.apply(bad), null)
    assert.equal(session.stats().lastRejectionCategory, cat)
    assert.equal(session.snapshot(), snap)
  }

  // Same-parent move: index counts destination without the moved node.
  const order = createTreeSession({ id: "r", children: [leaf("x0"), leaf("x1"), leaf("x2"), leaf("x3")] })
  assert.ok(order.apply([{ op: "move", nodeId: "x0", parentId: "r", index: 2 }]))
  assert.deepEqual(order.snapshot().children.map((c) => c.id), ["x1", "x2", "x0", "x3"])
  assert.ok(order.apply([{ op: "move", nodeId: "x3", parentId: "r", index: 0 }]))
  assert.deepEqual(order.snapshot().children.map((c) => c.id), ["x3", "x1", "x2", "x0"])
  assert.ok(order.apply([{ op: "move", nodeId: "x3", parentId: "r" }]))
  assert.deepEqual(order.snapshot().children.map((c) => c.id), ["x1", "x2", "x0", "x3"])
})

test("G13: append extends string properties in place and rejects non-strings or reserved keys", () => {
  const root = { id: "r", children: [group("g", "Hello", leaf("a", "foo")), { id: "n", type: "field", count: 3 }] }
  const session = createTreeSession(root)
  const aBefore = session.getNode("a")
  assert.ok(session.apply([{ op: "append", nodeId: "a", text: " bar" }]))
  assert.equal(session.getNode("a").text, "foo bar")
  assert.deepEqual(session.changes(), { placed: [], removed: [], updated: ["a"] })

  // Custom prop on a container keeps its children identical.
  const aAfter = session.getNode("a")
  assert.ok(session.apply([{ op: "append", nodeId: "g", prop: "title", text: " World" }]))
  assert.equal(session.getNode("g").title, "Hello World")
  assert.equal(session.getNode("a"), aAfter)
  assert.notEqual(aAfter, aBefore)

  // Invalid append cases.
  const snap = session.snapshot()
  for (const bad of [
    [{ op: "append", nodeId: "n", text: "x" }],
    [{ op: "append", nodeId: "n", prop: "count", text: "x" }],
    [{ op: "append", nodeId: "a", prop: "id", text: "x" }],
    [{ op: "append", nodeId: "a", prop: "type", text: "x" }],
    [{ op: "append", nodeId: "a", prop: "children", text: "x" }],
    [{ op: "append", nodeId: "a", prop: "toString", text: "x" }],
    [{ op: "append", nodeId: "a", text: 42 }],
  ]) {
    assert.equal(session.apply(bad), null)
    assert.equal(session.stats().lastRejectionCategory, "invalid_input")
    assert.equal(session.snapshot(), snap)
  }
})

test("G14: reset preserves identity of unchanged nodes, uses LIS for order changes, and notifies once", () => {
  const rows = Array.from({ length: 100 }, (_, i) => leaf(`r${i}`, `v${i}`))
  const root = { id: "root", children: [group("g", "Rows", ...rows)] }
  const session = createTreeSession(root)
  const before = new Map(rows.map((r) => [r.id, session.getNode(r.id)]))
  const events = []
  session.subscribe((ev) => events.push(ev))

  // Change 1 row out of 100 via reset.
  const updatedRows = rows.map((r, i) => i === 50 ? leaf("r50", "changed") : { ...r })
  const snap1 = session.reset({ id: "root", children: [group("g", "Rows", ...updatedRows)] })
  assert.ok(snap1)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, "commit")
  let kept = 0
  for (const r of rows) if (session.getNode(r.id) === before.get(r.id)) kept++
  assert.equal(kept, 99)
  assert.deepEqual(session.changes(), { placed: [], removed: [], updated: ["r50"] })

  // Identical reset keeps snapshot identity.
  const snap2 = session.reset(structuredClone(snap1))
  assert.equal(snap2, snap1)
  assert.deepEqual(session.changes(), { placed: [], removed: [], updated: [] })

  // Reorder with LIS: moving 1 element to front should place only that 1 element.
  const small = createTreeSession({ id: "r", children: [leaf("a"), leaf("b"), leaf("c"), leaf("d"), leaf("e")] })
  assert.ok(small.reset({ id: "r", children: [leaf("e"), leaf("a"), leaf("b"), leaf("c"), leaf("d")] }))
  assert.deepEqual(small.changes().placed, ["e"])

  // Wrong root.id is rejected atomically.
  const prev = small.snapshot()
  const prevChanges = small.changes()
  assert.equal(small.reset({ id: "other", children: [] }), null)
  assert.equal(small.stats().lastRejectionCategory, "invalid_input")
  assert.equal(small.snapshot(), prev)
  assert.equal(small.changes(), prevChanges)
})

test("G6: changes() emits placed in reverse list order, handles remove+reinsert, and omits unchanged ancestors", () => {
  const session = createTreeSession({ id: "r", children: [group("g", "G", leaf("a"), leaf("d"))] })
  assert.ok(session.apply([
    { op: "insert", parentId: "g", index: 1, node: leaf("b") },
    { op: "insert", parentId: "g", index: 2, node: leaf("c") },
  ]))
  assert.deepEqual(session.changes(), { placed: ["c", "b"], removed: [], updated: [] })

  // Remove and insert same id in one batch -> placed, not removed.
  assert.ok(session.apply([
    { op: "remove", nodeId: "a" },
    { op: "insert", parentId: "g", index: 3, node: leaf("a", "reborn") },
  ]))
  assert.deepEqual(session.changes(), { placed: ["a"], removed: [], updated: ["a"] })
})

test("G8: atomic rollback at every position of a 20-operation batch preserves snapshot, index, changes, and stats", () => {
  const root = { id: "r", children: [group("g", "G", ...Array.from({ length: 10 }, (_, i) => leaf(`n${i}`, `t${i}`))), group("h", "H")] }
  const session = createTreeSession(root, { maxNodes: 30, maxDepth: 4, validateNode: (n) => n.text !== "forbid" })
  assert.ok(session.apply([{ op: "set", nodeId: "n0", props: { text: "seed" } }]))
  const goodBatch = Array.from({ length: 20 }, (_, i) => {
    if (i % 5 === 0) return { op: "set", nodeId: `n${i % 10}`, props: { text: `s${i}` } }
    if (i % 5 === 1) return { op: "append", nodeId: `n${i % 10}`, text: "!" }
    if (i % 5 === 2) return { op: "insert", parentId: "g", index: 0, node: leaf(`add${i}`, "ok") }
    if (i % 5 === 3) return { op: "move", nodeId: `n${i % 10}`, parentId: "h" }
    return { op: "remove", nodeId: `add${i - 2}` }
  })
  const faults = [
    { op: "remove", nodeId: "missing" },
    { op: "set", nodeId: "n0", props: { id: "bad" } },
    { op: "move", nodeId: "g", parentId: "g" },
    { op: "insert", parentId: "g", index: 999, node: leaf("z") },
    { op: "set", nodeId: "n2", props: { text: "forbid" } },
    { op: "set", nodeId: "n0", props: { fn: () => {} } },
  ]
  for (let pos = 0; pos < 20; pos++) {
    const beforeSnap = session.snapshot()
    const beforeChanges = session.changes()
    const beforeStats = session.stats()
    const beforeSize = session.size
    const beforeNodes = new Map([...nodeMap(beforeSnap)].map(([id, n]) => [id, session.getNode(id)]))
    const bad = goodBatch.slice()
    bad[pos] = faults[pos % faults.length]
    assert.equal(session.apply(bad), null, `failed at position ${pos}`)
    assert.equal(session.snapshot(), beforeSnap)
    assert.equal(session.changes(), beforeChanges)
    assert.equal(session.size, beforeSize)
    assert.equal(session.stats().commits, beforeStats.commits)
    assert.equal(session.stats().lastChangedEntries, beforeStats.lastChangedEntries)
    assert.equal(session.stats().lastChangedNodes, beforeStats.lastChangedNodes)
    assert.equal(session.stats().rejected, beforeStats.rejected + 1)
    for (const [id, n] of beforeNodes) assert.equal(session.getNode(id), n)
  }
})

test("validators run at most depth x 2 times on set of a 1,000-child group and read old tree during batch", () => {
  const kids = Array.from({ length: 1000 }, (_, i) => leaf(`k${i}`, "x"))
  const root = { id: "r", children: [group("g1", "L1", group("g2", "L2", group("g3", "L3", ...kids)))] }
  let calls = 0
  let observedOldTitle = null
  let session
  session = createTreeSession(root, {
    validateNode(node) {
      calls++
      if (node.id === "g3" && node.title === "Updated") {
        observedOldTitle = session.getNode("g3").title
        assert.equal(session.snapshot().children[0].children[0].children[0].title, "L3")
      }
      return true
    },
  })
  calls = 0
  assert.ok(session.apply([{ op: "set", nodeId: "g3", props: { title: "Updated" } }]))
  assert.equal(observedOldTitle, "L3")
  assert.ok(calls <= 3 * 2, `expected <= 6 validator calls at depth 3, got ${calls}`)
})

test("patchTree supports set, move, and append in both writable and immutable modes", () => {
  const root = { id: "r", children: [group("g", "T", leaf("a", "hi")), group("h", "H")] }
  const ops = [
    { op: "set", nodeId: "g", props: { title: "New" } },
    { op: "append", nodeId: "a", text: "!" },
    { op: "move", nodeId: "a", parentId: "h", index: 0 },
  ]
  const writable = patchTree(root, ops)
  const immutable = patchTree(root, ops, { immutable: true })
  assert.deepEqual(writable, immutable)
  assert.equal(Object.isFrozen(writable), false)
  assert.equal(Object.isFrozen(immutable), true)
  assert.equal(writable.children[0].title, "New")
  assert.equal(writable.children[1].children[0].text, "hi!")
})

test("G6/G7/G14: 10,000 random operations of all six kinds and reset match naive tree and plain list model", () => {
  const next = rng(20261223)
  const pick = (n) => Math.floor(next() * n)
  let serial = 0
  const makeLeaf = (id) => ({ id, type: "text", text: `t${pick(1000)}` })
  const makeGroup = (id, kids) => ({ id, type: "group", title: `G${pick(100)}`, children: kids })

  const initial = { id: "r", children: Array.from({ length: 6 }, (_, g) => makeGroup(`g${g}`, Array.from({ length: 6 }, (_, i) => makeLeaf(`g${g}n${i}`)))) }
  let oracle = structuredClone(initial)
  const session = createTreeSession(initial, { maxNodes: 500, maxDepth: 16 })
  const listModel = makePlainListModel(session.snapshot())

  const find = (tree, id) => {
    const stack = [[tree, null, 0, 0]]
    while (stack.length) {
      const [node, parent, index, depth] = stack.pop()
      if (node.id === id) return { node, parent, index, depth }
      if (node.children) for (let i = 0; i < node.children.length; i++) stack.push([node.children[i], node, i, depth + 1])
    }
    return null
  }
  const collect = (node, out = []) => {
    for (const c of node.children ?? []) { out.push(c); collect(c, out) }
    return out
  }
  const subtreeHeight = (node) => {
    let max = 0
    const st = [[node, 0]]
    while (st.length) {
      const [n, d] = st.pop()
      if (d > max) max = d
      if (n.children) for (const c of n.children) st.push([c, d + 1])
    }
    return max
  }
  const contains = (rootNode, targetId) => {
    const st = [rootNode]
    while (st.length) {
      const n = st.pop()
      if (n.id === targetId) return true
      if (n.children) for (const c of n.children) st.push(c)
    }
    return false
  }

  let opsDone = 0
  let commits = 0
  while (opsDone < 10_000) {
    if (next() < 0.04) {
      // Full reset with random shuffle, edits, drops, and inserts.
      const draft = structuredClone(oracle)
      const nodes = collect(draft)
      for (const n of nodes) {
        if (n.children && n.children.length > 1 && next() < 0.5) {
          for (let i = n.children.length - 1; i > 0; i--) {
            const j = pick(i + 1)
            ;[n.children[i], n.children[j]] = [n.children[j], n.children[i]]
          }
        }
        if (!n.children && next() < 0.15) n.text = `r${pick(1000)}`
      }
      if (draft.children.length > 2 && next() < 0.3) draft.children.pop()
      if (collect(draft).length < 150) draft.children.splice(pick(draft.children.length + 1), 0, makeLeaf(`rs${serial++}`))
      const snap = session.reset(draft)
      assert.ok(snap)
      oracle = draft
      assert.equal(JSON.stringify(snap), JSON.stringify(oracle))
      applyChangesToModel(listModel, session.changes(), snap)
      opsDone++
      commits++
      continue
    }

    const batch = []
    const draft = structuredClone(oracle)
    const k = 1 + pick(4)
    for (let step = 0; step < k && opsDone < 10_000; step++) {
      const nodes = collect(draft)
      const groups = nodes.filter((n) => n.children)
      const containers = [draft, ...groups]
      const r = next()
      let op
      if (r < 0.2 && nodes.length) {
        const chosen = nodes[pick(nodes.length)]
        if (chosen.children) {
          op = { op: "set", nodeId: chosen.id, props: { title: `S${pick(1000)}` }, unset: next() < 0.3 ? ["extra"] : undefined }
          chosen.title = op.props.title
          if (op.unset) delete chosen.extra
        } else {
          op = { op: "set", nodeId: chosen.id, props: { text: `s${pick(1000)}`, ...(next() < 0.3 ? { extra: pick(10) } : {}) } }
          Object.assign(chosen, op.props)
        }
      } else if (r < 0.35 && nodes.length) {
        const leaves = nodes.filter((n) => !n.children)
        if (!leaves.length) continue
        const chosen = leaves[pick(leaves.length)]
        const chunk = `_${pick(100)}`
        op = { op: "append", nodeId: chosen.id, text: chunk }
        chosen.text += chunk
      } else if (r < 0.55 && nodes.length) {
        const chosen = nodes[pick(nodes.length)]
        const info = find(draft, chosen.id)
        const h = subtreeHeight(chosen)
        const validDests = containers.filter((c) => {
          if (c.id === chosen.id || contains(chosen, c.id)) return false
          const dInfo = find(draft, c.id)
          return dInfo.depth + 1 + h <= 16
        })
        if (!validDests.length) continue
        const dest = validDests[pick(validDests.length)]
        const same = dest.id === info.parent.id
        const limit = same ? dest.children.length - 1 : dest.children.length
        const idx = next() < 0.2 ? undefined : pick(limit + 1)
        op = idx === undefined ? { op: "move", nodeId: chosen.id, parentId: dest.id } : { op: "move", nodeId: chosen.id, parentId: dest.id, index: idx }
        const [moved] = info.parent.children.splice(info.index, 1)
        dest.children.splice(idx ?? dest.children.length, 0, moved)
      } else if (r < 0.72 && nodes.length < 180) {
        const validDests = containers.filter((c) => find(draft, c.id).depth < 14)
        const dest = validDests[pick(validDests.length)]
        const node = next() < 0.25 ? makeGroup(`x${serial++}`, Array.from({ length: pick(4) }, () => makeLeaf(`x${serial++}`))) : makeLeaf(`x${serial++}`)
        const idx = pick(dest.children.length + 1)
        op = { op: "insert", parentId: dest.id, index: idx, node: structuredClone(node) }
        dest.children.splice(idx, 0, node)
      } else if (r < 0.88 && nodes.length > 10) {
        const chosen = nodes[pick(nodes.length)]
        const info = find(draft, chosen.id)
        op = { op: "remove", nodeId: chosen.id }
        info.parent.children.splice(info.index, 1)
      } else if (nodes.length) {
        const chosen = nodes[pick(nodes.length)]
        const info = find(draft, chosen.id)
        let replacement
        if (chosen.children) {
          replacement = makeGroup(chosen.id, chosen.children.slice(0, Math.min(chosen.children.length, 6)).map((c) => structuredClone(c)))
          const nestedBoxes = [replacement, ...collect(replacement).filter((n) => n.children)]
          const box = nestedBoxes[pick(nestedBoxes.length)]
          if (next() < 0.5 && box.children.length > 1) box.children.reverse()
          else if (collect(draft).length < 180 && find(draft, chosen.id).depth + subtreeHeight(replacement) < 13) {
            box.children.splice(pick(box.children.length + 1), 0, makeLeaf(`nr${serial++}`))
          }
        } else {
          replacement = makeLeaf(chosen.id)
        }
        op = { op: "replace", nodeId: chosen.id, node: structuredClone(replacement) }
        info.parent.children[info.index] = replacement
      } else continue
      batch.push(op)
      opsDone++
    }
    if (!batch.length) continue
    const snap = session.apply(batch)
    assert.ok(snap, `batch failed at op ${opsDone}: ${JSON.stringify(batch)}`)
    oracle = draft
    commits++
    assert.equal(session.size, collect(oracle).length)
    assert.equal(JSON.stringify(snap), JSON.stringify(oracle))
    applyChangesToModel(listModel, session.changes(), snap)
  }
  assert.ok(opsDone >= 10_000)
  assert.ok(commits > 2000)
})

test("G6: changes() reports nested inserts, reorders, and reparented subtrees below replaced or inserted containers", () => {
  const base = () => ({ id: "r", children: [group("page", "P", group("list", "L", leaf("a"), leaf("b")))] })
  for (const ops of [
    [{ op: "replace", nodeId: "page", node: group("page", "P", group("list", "L", leaf("a"), leaf("b"), leaf("new"))) }],
    [{ op: "replace", nodeId: "page", node: group("page", "P", group("list", "L", leaf("b"), leaf("a"))) }],
    [{ op: "remove", nodeId: "list" }, { op: "insert", parentId: "page", index: 0, node: group("box", "B", group("list", "L", leaf("b"), leaf("a"), leaf("new"))) }],
    [{ op: "remove", nodeId: "page" }, { op: "insert", parentId: "r", index: 0, node: group("page", "P", group("list", "L", leaf("a"), leaf("b"), leaf("new"))) }],
  ]) {
    const s = createTreeSession(base())
    const model = makePlainListModel(s.snapshot())
    const snap = s.apply(ops)
    assert.ok(snap)
    applyChangesToModel(model, s.changes(), snap)
  }
})

test("deepEqual handles shared DAG payloads linearly, distinguishes sparse array holes, and ignores key order", () => {
  // 24-level shared DAG completes in well under 1 s instead of exponential time.
  const makeDag = () => {
    let meta = { v: 1 }
    for (let i = 0; i < 24; i++) meta = { left: meta, right: meta }
    return { id: "a", type: "chart", meta }
  }
  const dagSession = createTreeSession({ id: "r", children: [makeDag()] })
  const t0 = performance.now()
  assert.ok(dagSession.apply([{ op: "replace", nodeId: "a", node: makeDag() }]))
  assert.ok(performance.now() - t0 < 500, "shared DAG replace took too long")

  // Sparse arrays are not equal to dense arrays of the same length.
  for (const mode of ["replace", "reset"]) {
    const s = createTreeSession({ id: "r", children: [group("g", "G", { id: "t", type: "table", rows: new Array(3) })] })
    const next = group("g", "G", { id: "t", type: "table", rows: [1, 2, 3] })
    assert.ok(mode === "reset" ? s.reset({ id: "r", children: [next] }) : s.apply([{ op: "replace", nodeId: "g", node: next }]))
    assert.deepEqual(s.getNode("t").rows, [1, 2, 3])
  }

  // Key-order-independent reset, no-op set/append, and equal empty-group replace keep object identity and empty updated.
  const eq = createTreeSession({ id: "r", children: [group("g", "T", leaf("a", "x"))] })
  assert.ok(eq.apply([{ op: "set", nodeId: "a", props: { tone: "info" } }, { op: "set", nodeId: "g", props: { layout: "row" } }]))
  const aBefore = eq.getNode("a"), gBefore = eq.getNode("g")
  assert.ok(eq.reset({ id: "r", children: [{ id: "g", type: "group", title: "T", layout: "row", children: [{ id: "a", type: "text", tone: "info", text: "x" }] }] }))
  assert.equal(eq.getNode("a"), aBefore)
  assert.equal(eq.getNode("g"), gBefore)
  assert.deepEqual(eq.changes().updated, [])

  assert.ok(eq.apply([{ op: "set", nodeId: "a", props: { text: "x" } }]))
  assert.equal(eq.getNode("a"), aBefore)
  assert.deepEqual(eq.changes().updated, [])

  assert.ok(eq.apply([{ op: "append", nodeId: "a", text: "" }]))
  assert.equal(eq.getNode("a"), aBefore)
  assert.deepEqual(eq.changes().updated, [])

  const empty = createTreeSession({ id: "r", children: [{ id: "g", type: "group", children: [] }] })
  const emptyBefore = empty.getNode("g")
  assert.ok(empty.apply([{ op: "replace", nodeId: "g", node: { id: "g", type: "group", children: [] } }]))
  assert.equal(empty.getNode("g"), emptyBefore)
  assert.deepEqual(empty.changes().updated, [])
})

test("G8: 256 depth-changing moves of a wide group stay fast and maintain exact descendant depths", () => {
  const rows = Array.from({ length: 2000 }, (_, i) => leaf(`n${i}`, "t"))
  const s = createTreeSession({
    id: "r",
    children: [group("big", "Big", ...rows), group("x", "X", group("y", "Y"))],
  }, { maxDepth: 4 })
  const ops = Array.from({ length: 256 }, (_, i) => ({ op: "move", nodeId: "big", parentId: i % 2 ? "r" : "y" }))
  const t0 = performance.now()
  assert.ok(s.apply(ops))
  assert.ok(performance.now() - t0 < 200, "256 wide moves should not walk the subtree per op")

  // Move big to y (depth 3, children at depth 4) and verify depth limit still rejects depth 5 insert inside moved subtree.
  assert.ok(s.apply([
    { op: "move", nodeId: "big", parentId: "y" },
    { op: "insert", parentId: "big", index: 0, node: group("sub", "S") },
  ]))
  assert.equal(s.apply([{ op: "insert", parentId: "sub", index: 0, node: leaf("too-deep") }]), null)
  assert.equal(s.stats().lastRejectionCategory, "max_depth")

  // Move big to y, insert child, then move big back to r in one batch: inserted child must end at depth 2 (not 4).
  assert.ok(s.apply([{ op: "move", nodeId: "big", parentId: "r" }]))
  assert.ok(s.apply([
    { op: "move", nodeId: "big", parentId: "y" },
    { op: "insert", parentId: "big", index: 0, node: group("sub2", "S2") },
    { op: "move", nodeId: "big", parentId: "r" },
  ]))
  assert.ok(s.apply([{ op: "insert", parentId: "sub2", index: 0, node: group("sub3", "S3", leaf("ok-depth4")) }]))
})

test("reentrant getter touching another session does not corrupt leaf fast-path tracking", () => {
  const other = createTreeSession({ id: "o", children: [leaf("k", "v")] })
  const s = createTreeSession({ id: "r", children: [group("g", "T", leaf("a", "t"))] })
  const node = {
    id: "a", type: "text", tone: "danger",
    get text() { other.apply([{ op: "replace", nodeId: "k", node: leaf("k", "q") }]); return "x" },
  }
  assert.ok(s.apply([{ op: "replace", nodeId: "a", node }]))
  assert.equal(s.getNode("a").tone, "danger")
  assert.ok(s.reset({ id: "r", children: [group("g", "T", leaf("a", "x"))] }))
  assert.equal("tone" in s.getNode("a"), false)
})

test("an operation that changes nothing asks validateNode, like a replacement by an equal node", () => {
  const root = () => ({ id: "r", children: [group("g", "T", leaf("a", "t")), leaf("b", "u")] }), equal = {
    "replace": [{ op: "replace", nodeId: "a", node: leaf("a", "t") }], "set": [{ op: "set", nodeId: "a", props: { text: "t" } }], "append": [{ op: "append", nodeId: "a", text: "" }],
    "move": [{ op: "move", nodeId: "a", parentId: "g", index: 0 }], "move without an index": [{ op: "move", nodeId: "a", parentId: "g" }],
    "set beside a change": [{ op: "set", nodeId: "a", props: { text: "t" } }, { op: "set", nodeId: "b", props: { text: "new" } }], "set of a group": [{ op: "set", nodeId: "g", props: { title: "T" } }],
  }
  for (const [name, patch] of Object.entries(equal)) for (const refused of ["a", "g"]) {
    let allowed = true
    const session = createTreeSession(root(), { validateNode: (node) => allowed || node.id !== refused }), before = session.snapshot()
    assert.ok(session.apply(patch), name)
    const now = session.snapshot()
    allowed = false
    if (name === "set of a group" && refused === "a") continue // only the node and what is above it
    assert.equal(session.apply(patch), null, `${name}, ${refused}`)
    assert.deepEqual([session.stats().lastRejectionCategory, session.snapshot() === now], ["validation_failed", true])
    if (name !== "set beside a change") assert.equal(now, before)
    assert.equal(patchTree(root(), patch, { validateNode: (node) => node.id !== refused }), null)
  }
})
