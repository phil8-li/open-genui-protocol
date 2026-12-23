import assert from "node:assert/strict"
import test from "node:test"
import { createTreeSession, nodeMap, patchTree } from "../dist/tree.js"
import {
  decodeSurfaceEventBatch, encodeSurfaceEventBatch, isJsonValue, parseSurfaceEventResult,
} from "../dist/events.js"

const leaf = (id, text = "") => ({ id, type: "text", text })
const group = (id, ...children) => ({ id, type: "group", children })
const replace = (node) => ({ op: "replace", nodeId: node.id, node })
const insert = (parentId, index, node) => ({ op: "insert", parentId, index, node })
const remove = (nodeId) => ({ op: "remove", nodeId })
const start = (root) => ({ type: "surface.started", data: { surfaceId: "r", revision: 0, root } })
const root = { id: "r", children: [group("g", leaf("a"), leaf("b")), leaf("c")] }

function largeTree() {
  return { id: "r", children: Array.from({ length: 100 }, (_, i) =>
    group(`g${i}`, ...Array.from({ length: 99 }, (_, j) => leaf(`${i}:${j}`)))) }
}

test("session reports each rejected batch and keeps the last committed snapshot and counts", () => {
  const session = createTreeSession(root, {
    maxNodes: 5, maxDepth: 2, maxPatches: 2,
    validateNode(node) {
      if (node.text === "throw") throw Error("schema hook")
      return node.text !== "invalid" && node.children?.[0]?.text !== "invalid parent"
    },
  })
  assert.deepEqual(session.stats(), {
    size: 4, commits: 0, rejected: 0, lastChangedEntries: 0, lastChangedNodes: 0, totalChangedNodes: 0,
    lastRejectionCategory: null, rejectionsByCategory: {}, lastResyncReason: null, subscriberCount: 0,
  })
  const snapshot = session.apply([replace(leaf("a", "accepted"))])
  const original = session.getNode("a")
  const events = []
  session.subscribe((event) => events.push(event))
  const cases = [
    ["invalid_input", "invalid_patch", null],
    ["invalid_input", "invalid_patch", [{ op: "move" }]],
    ["invalid_input", "invalid_patch", [{ ...replace(leaf("a")), transition: "bad" }]],
    ["invalid_input", "invalid_patch", [replace({ id: "a", type: "" })]],
    ["max_patches", "limit_exceeded", Array(3).fill(replace(leaf("a")))],
    ["max_nodes", "limit_exceeded", [insert("r", 0, group("d", leaf("e")))]],
    ["max_depth", "limit_exceeded", [replace(group("a", leaf("d")))]],
    ["unknown_node", "unknown_node", [replace(leaf("a", "staged")), remove("missing")]],
    ["unknown_node", "unknown_node", [insert("missing", 0, leaf("d"))]],
    ["out_of_range", "out_of_range", [insert("r", 3, leaf("d"))]],
    ["out_of_range", "out_of_range", [insert("g", 0.5, leaf("d"))]],
    ["duplicate_id", "duplicate_id", [insert("r", 0, leaf("a"))]],
    ["duplicate_id", "duplicate_id", [replace(group("g", leaf("c")))]],
    ["replacement_id_mismatch", "replacement_id_mismatch", [{ ...replace(leaf("d")), nodeId: "a" }]],
    ["validation_failed", "schema_violation", [replace(leaf("a", "invalid"))]],
    ["validation_failed", "schema_violation", [replace(leaf("a", "throw"))]],
    ["validation_failed", "schema_violation", [replace(leaf("a", "invalid parent"))]],
    ["validation_failed", "schema_violation", [remove("c"), replace(leaf("a", "invalid parent"))]],
    ["uncloneable_payload", "invalid_patch", [replace({ ...leaf("a"), fn() {} })]],
    ["uncloneable_payload", "invalid_patch", [insert("g", 0, { ...leaf("d"), date: new Date(0) })]],
  ]
  const counts = {}
  for (const [category, reason, batch] of cases) {
    assert.equal(session.apply(batch), null, category)
    assert.equal(session.snapshot(), snapshot)
    assert.equal(session.getNode("a"), original)
    assert.equal(session.getNode("c"), snapshot.children[1])
    assert.deepEqual(events.at(-1), { type: "reject", snapshot, rejectionCategory: category, resyncReason: reason })
    assert.equal(events.at(-1).snapshot, snapshot)
    counts[category] = (counts[category] ?? 0) + 1
    const stats = session.stats()
    assert.deepEqual(stats, {
      size: 4, commits: 1, rejected: events.length, lastChangedEntries: 2, lastChangedNodes: 1, totalChangedNodes: 1,
      lastRejectionCategory: category, rejectionsByCategory: counts, lastResyncReason: reason, subscriberCount: 1,
    })
    stats.rejectionsByCategory[category] = 1000 // detached diagnostic snapshot
  }
  assert.equal(events.length, cases.length)
  assert.deepEqual(session.stats().rejectionsByCategory, counts)
})

test("logical change counts exclude shifted siblings and path copies and count reused IDs once", () => {
  const session = createTreeSession(root)
  const events = []
  session.subscribe((event) => events.push(event))
  const check = (batch, changedEntries, changedNodes, total) => {
    const snapshot = session.apply(batch)
    assert.ok(snapshot)
    assert.equal(session.stats().lastChangedNodes, changedNodes)
    assert.equal(session.stats().lastChangedEntries, changedEntries)
    assert.equal(session.stats().totalChangedNodes, total)
    assert.deepEqual(events.at(-1), { type: "commit", snapshot, changedEntries, changedNodes, size: session.size })
    assert.equal(events.at(-1).snapshot, session.snapshot())
    const index = nodeMap(snapshot)
    assert.equal(index.size, session.size)
    for (const [id, node] of index) assert.equal(session.getNode(id), node)
  }
  check([insert("g", 0, leaf("d"))], 4, 1, 1)
  check([remove("d"), insert("g", 2, leaf("d")), replace(leaf("d", "new"))], 4, 1, 2)
  check([replace(group("g", leaf("b"), leaf("x")))], 5, 5, 7)
  check([remove("g")], 4, 3, 10)
  check([], 0, 0, 10)
})

test("reentrant validation is reported without exposing a staged path or rejecting the outer commit", () => {
  let nested, during
  const session = createTreeSession(root, { validateNode(node) {
    if (node.id === "g" && node.children[0].text === "new") {
      nested = session.apply([remove("b")])
      during = session.getNode("a")
    }
    return true
  } })
  const before = session.snapshot()
  const events = []
  session.subscribe((event) => events.push(event))
  const next = session.apply([replace(leaf("a", "new"))])
  assert.equal(nested, null)
  assert.equal(during, before.children[0].children[0])
  assert.deepEqual(events, [
    { type: "reject", snapshot: before, rejectionCategory: "reentrant_apply", resyncReason: "reentrant_apply" },
    { type: "commit", snapshot: next, changedEntries: 2, changedNodes: 1, size: 4 },
  ])
  assert.deepEqual(session.stats(), {
    size: 4, commits: 1, rejected: 0, lastChangedEntries: 2, lastChangedNodes: 1, totalChangedNodes: 1,
    lastRejectionCategory: "reentrant_apply", rejectionsByCategory: { reentrant_apply: 1 },
    lastResyncReason: "reentrant_apply", subscriberCount: 1,
  })
})

test("subscriptions are independent, safe to remove mid-notification and isolated from exceptions", () => {
  const session = createTreeSession(root)
  const received = []
  const once = session.subscribe(() => { once(); once(); received.push("once") })
  const throwing = session.subscribe(() => { throw Error("listener") })
  const record = (event) => received.push(event.type)
  const first = session.subscribe(record)
  const second = session.subscribe(record)
  assert.equal(session.stats().subscriberCount, 4)
  const next = session.apply([replace(leaf("a", "new"))])
  assert.equal(session.stats().subscriberCount, 3)
  first(); first()
  assert.equal(session.apply([remove("missing")]), null)
  assert.equal(session.snapshot(), next)
  assert.deepEqual(received, ["once", "commit", "commit", "reject"])
  throwing(); second()
  assert.equal(session.stats().subscriberCount, 0)
  assert.ok(session.apply([remove("a")]))
  assert.equal(received.length, 4)
})

test("1,000 independent sessions release subscriptions", () => {
  const sessions = Array.from({ length: 1000 }, () => createTreeSession(root))
  const seen = []
  const stops = sessions.map((session, index) => session.subscribe(() => seen.push(index)))
  sessions.forEach((session, i) => {
    assert.equal(session.stats().subscriberCount, 1)
    assert.ok(session.apply([replace(leaf("a", String(i)))]))
    stops[i]()
    assert.equal(session.stats().subscriberCount, 0)
    assert.equal(session.apply([remove("missing")]), null)
  })
  assert.deepEqual(seen, sessions.map((_, i) => i))
})

test("immutable rejection and throws retain the cached snapshot for the next leaf update", () => {
  const options = { immutable: true }
  const snapshot = patchTree(largeTree(), [], options)
  const update = replace(leaf("0:0", "new"))
  assert.equal(patchTree(snapshot, [update, remove("missing")], options), null)
  assert.equal(patchTree(snapshot, [{ ...update, get node() { throw Error("host") } }], options), null)
  const next = patchTree(snapshot, [update], options)
  // Re-indexing would detach every sibling. Check identity rather than wall time.
  for (let i = 1; i < 100; i++) assert.equal(next.children[i], snapshot.children[i])
  assert.equal(next.children[0].children[1], snapshot.children[0].children[1])
  assert.equal(next.children[0].children[0].text, "new")
  assert.equal(snapshot.children[0].children[0].text, "")
})

test("all tree modes preserve the prior snapshot across budget and depth failures", () => {
  const limits = { maxNodes: 4, maxDepth: 2, maxPatches: 2 }
  const session = createTreeSession(root, limits)
  for (const mode of ["writable", "immutable", "session"]) {
    const options = { ...limits, immutable: mode === "immutable" }
    const snapshot = mode === "session" ? session.snapshot() : patchTree(root, [], options)
    const apply = (batch) => mode === "session" ? session.apply(batch) : patchTree(snapshot, batch, options)
    const op = replace(leaf("a", "staged"))
    assert.equal(apply([op, insert("r", 1, leaf("d"))]), null)
    assert.equal(apply([remove("c"), replace(group("a", leaf("d")))]), null)
    assert.equal(apply([op, op, op]), null)
    if (mode === "session") assert.equal(session.snapshot(), snapshot)
    assert.deepEqual(snapshot, root)
    const valid = apply([op])
    assert.equal(valid.children[0].children[0].text, "staged")
    assert.equal(snapshot.children[0].children[0].text, "")
  }
})

test("single-leaf fast path detaches empty child lists and payloads and never reads patch data twice", () => {
  const session = createTreeSession(root)
  const node = { ...leaf("a"), children: [], metadata: { v: 1 } }
  let reads = 0
  const next = session.apply([{ op: "replace", nodeId: "a", get node() { reads++; return node } }])
  assert.equal(reads, 1)
  node.children.push(leaf("extra"))
  node.metadata.v = 2
  const saved = next.children[0].children[0]
  assert.deepEqual(saved.children, [])
  assert.equal(saved.metadata.v, 1)
  assert.ok(Object.isFrozen(saved.children))
  assert.ok(Object.isFrozen(saved.metadata))
})

test("single-leaf admission and final schema checks precede every index write", () => {
  const seen = []
  const session = createTreeSession(root, { validateNode(node) {
    if (node.text === "new" || node.children?.[0].text === "new") {
      seen.push([node.id, Object.isFrozen(node), session.getNode("a").text])
      if (node.id === "g") throw Error("reject ancestor")
    }
    return true
  } })
  const before = session.snapshot()
  assert.equal(session.apply([replace(leaf("a", "new"))]), null)
  assert.deepEqual(seen, [["a", true, ""], ["a", true, ""], ["g", true, ""]])
  assert.equal(session.snapshot(), before)
  assert.equal(session.getNode("g"), before.children[0])
  assert.equal(session.getNode("a"), before.children[0].children[0])
  assert.equal(session.stats().lastRejectionCategory, "validation_failed")
})

test("array length must be a valid data descriptor consistent with the observed length", () => {
  for (const array of [
    new Proxy([1], { get(target, key) { return key === "length" ? 0 : target[key] } }),
    new Proxy([1], { get() { throw Error("unreadable length") } }),
    new Proxy([1], { getOwnPropertyDescriptor(target, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key)
      return key === "length" ? { ...descriptor, value: 0.5 } : descriptor
    } }),
  ]) {
    assert.equal(isJsonValue(array), false)
    assert.equal(parseSurfaceEventResult(start({ array })).code, "invalid_event")
  }
  assert.ok(isJsonValue(Object.freeze([1, 2])))
})

test("deep cycle tracking preserves JSON byte, alias and compact codec parity", () => {
  const shared = JSON.parse('{"__proto__":{"ok":true}}')
  let nested = [shared, shared, "\ud800\n\"🐦", -0, false, null]
  for (let i = 0; i < 12; i++) nested = { nested }
  const event = start({ nested, sibling: nested })
  const json = JSON.stringify(event)
  const bytes = Buffer.byteLength(json)
  const parsed = parseSurfaceEventResult(event, { maxBytes: bytes })
  assert.equal(parsed.byteLength, bytes)
  assert.deepEqual(parsed.event, JSON.parse(json))
  assert.notEqual(parsed.event.data.root.nested, parsed.event.data.root.sibling)
  assert.equal(parseSurfaceEventResult(event, { maxBytes: bytes - 1 }).code, "event_too_large")
  assert.deepEqual(decodeSurfaceEventBatch(encodeSurfaceEventBatch([event])), [parsed.event])
  shared.loop = nested
  assert.equal(isJsonValue(event), false)
  assert.equal(parseSurfaceEventResult(event).code, "invalid_event")
})

test("10,000-node JSON and compact batches produce identical writable, immutable and session trees", () => {
  const tree = largeTree()
  const events = [start(tree), ...Array.from({ length: 12 }, (_, i) => ({
    type: "surface.updated", data: {
      surfaceId: "r", baseRevision: i, nextRevision: i + 1,
      patch: [{ ...replace(leaf(`${i}:${i}`, String(i))), transition: "fade" }],
    },
  }))]
  const decoded = decodeSurfaceEventBatch(encodeSurfaceEventBatch(events))
  assert.deepEqual(decoded, JSON.parse(JSON.stringify(events)))
  const session = createTreeSession(decoded[0].data.root)
  let writable = tree, immutable = tree
  for (const event of decoded.slice(1)) {
    writable = patchTree(writable, event.data.patch)
    immutable = patchTree(immutable, event.data.patch, { immutable: true })
    assert.ok(session.apply(event.data.patch))
    assert.equal(session.stats().lastChangedNodes, 1)
    assert.equal(session.stats().lastChangedEntries, 2)
  }
  assert.equal(session.size, 10_000)
  assert.equal(session.stats().totalChangedNodes, 12)
  assert.deepEqual(session.snapshot(), writable)
  assert.deepEqual(immutable, writable)
  assert.equal(tree.children[0].children[0].text, "")
})

test("tree indexing and admission require bounded dense plain arrays without custom iterators", () => {
  let calls = 0
  function* unexpected() { calls++; yield leaf("x"); yield leaf("y") }
  class CustomList extends Array { [Symbol.iterator]() { return unexpected() } }
  const ownIterator = [leaf("a")]
  ownIterator[Symbol.iterator] = unexpected
  const sparse = new Array(1)
  const spoofed = new Proxy([leaf("a")], {
    get(target, key) { return key === "length" ? 0 : target[key] },
  })
  const invalid = [new CustomList(leaf("a")), ownIterator, sparse, spoofed]
  for (const children of invalid) {
    const tree = { id: "r", children }
    assert.equal(nodeMap(tree, { maxNodes: 1 }), null)
    assert.equal(nodeMap({ id: "r", children: [{ ...group("g"), children }] }), null)
    assert.equal(patchTree(tree, []), null)
    assert.equal(createTreeSession(tree), null)
    const session = createTreeSession(root)
    const before = session.snapshot()
    assert.equal(session.apply([replace({ ...leaf("a"), children })]), null)
    assert.equal(session.snapshot(), before)
    assert.equal(session.stats().lastRejectionCategory, "invalid_input")
  }
  assert.equal(calls, 0)
  const accepted = { id: "r", children: Object.freeze([group("g")]) }
  assert.equal(nodeMap(accepted, { maxDepth: 1, maxNodes: 1 }).size, 1)
})

test("tree payloads never retain shared backing storage, including views inside cyclic collections", {
  skip: typeof SharedArrayBuffer === "undefined",
}, () => {
  const buffer = new SharedArrayBuffer(16)
  const view = new Uint16Array(buffer)
  const map = new Map()
  map.set("self", map)
  map.set("views", new Set([view]))
  const session = createTreeSession(root)
  const before = session.snapshot()
  for (const payload of [buffer, view, new DataView(buffer), { list: [map] }, new Map([[buffer, "key"]]),
    new Error("wrapped", { cause: buffer })]) {
    const tree = { id: "r", children: [{ ...leaf("a"), payload }] }
    assert.equal(patchTree(tree, []), null)
    assert.equal(createTreeSession(tree), null)
    const batch = [replace(tree.children[0])]
    assert.equal(patchTree(root, batch), null)
    assert.equal(patchTree(root, batch, { immutable: true }), null)
    assert.equal(session.apply(batch), null)
    assert.equal(session.snapshot(), before)
    assert.equal(session.stats().lastRejectionCategory, "uncloneable_payload")
  }
  const bytes = new Uint8Array([1, 2])
  const safe = new Map([["bytes", bytes]])
  safe.set("self", safe)
  const detached = patchTree(root, [replace({ ...leaf("a"), safe })]).children[0].children[0].safe
  bytes[0] = 9
  assert.equal(detached.get("self"), detached)
  assert.equal(detached.get("bytes")[0], 1)
  assert.notEqual(detached.get("bytes").buffer, bytes.buffer)
})

test("validation memoizes primitive-only aliases without skipping stricter depths or expanded bytes", () => {
  let reads = 0
  const shared = new Proxy({ text: "x".repeat(100) }, {
    getOwnPropertyDescriptor(target, key) {
      if (key === "text") reads++
      return Reflect.getOwnPropertyDescriptor(target, key)
    },
  })
  const aliases = Array(1000).fill(shared)
  assert.equal(isJsonValue(aliases), true)
  assert.equal(reads, 1)
  // Validation visits siblings in reverse order, so the shallow visit comes first.
  assert.equal(isJsonValue([[shared], shared], 2), false)
  assert.equal(parseSurfaceEventResult(start({ aliases }), { maxBytes: 4096 }).code, "event_too_large")
})
