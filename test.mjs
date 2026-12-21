import test from "node:test"
import assert from "node:assert/strict"
import {
  GENUI_MAX_ITEMS,
  SurfaceError,
  apply,
  createDraftScope,
  render,
  renderKeyed,
  renderText,
  replay,
} from "./dist/index.js"
import {
  GENUI_STREAM_MAX_DEPTH,
  GENUI_STREAM_MAX_EVENT_BYTES,
  GENUI_STREAM_MAX_PATCHES,
  isJsonValue,
  isNodeId,
  parseSurfaceEvent,
  parseSurfaceEventResult,
} from "./dist/events.js"
import {
  GENUI_TREE_MAX_DEPTH,
  nodeMap,
  patchTree,
} from "./dist/tree.js"
import { state, finish } from "./example.mjs"
import { checkoutEvents, checkoutFailedEvents } from "./fixtures/checkout-replay.mjs"

const update = (patch, baseRevision = 0) => ({
  type: "surface.updated",
  data: { surfaceId: "card", baseRevision, nextRevision: baseRevision + 1, patch },
})
const remove = { op: "remove", nodeId: "rain" }

/**
 * Minimal browser-accurate synthetic DOM (zero external deps).
 * Crucially blurs `doc.activeElement` whenever the focused node (or an ancestor)
 * is removed or moved via `removeChild`, `insertBefore`, or `replaceChildren`.
 */
function createSyntheticDom() {
  const doc = {
    activeElement: null,
    createElement(tagName) {
      return createElement(tagName)
    },
  }

  function contains(ancestor, descendant) {
    let cur = descendant
    while (cur) {
      if (cur === ancestor) return true
      cur = cur.parentNode
    }
    return false
  }

  function blurIfInside(node) {
    if (doc.activeElement && contains(node, doc.activeElement)) {
      doc.activeElement = null
    }
  }

  function createElement(tagName) {
    const attrs = new Map()
    const listeners = new Map()
    const el = {
      tagName: tagName.toUpperCase(),
      ownerDocument: doc,
      parentNode: null,
      children: [],
      textContent: "",
      type: "",
      value: "",
      placeholder: "",
      disabled: false,
      onclick: null,
      oninput: null,
      setAttribute(name, value) {
        attrs.set(name, String(value))
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type).add(fn)
      },
      dispatchEvent(type) {
        if (type === "input" && typeof el.oninput === "function") el.oninput({ target: el })
        const set = listeners.get(type)
        if (set) {
          for (const fn of set) fn({ target: el })
        }
      },
      focus() {
        doc.activeElement = el
      },
      blur() {
        if (doc.activeElement === el) doc.activeElement = null
      },
      appendChild(child) {
        return el.insertBefore(child, null)
      },
      removeChild(child) {
        const idx = el.children.indexOf(child)
        if (idx < 0) throw new Error("Node not found")
        blurIfInside(child)
        el.children.splice(idx, 1)
        child.parentNode = null
        return child
      },
      insertBefore(child, refNode) {
        if (child.parentNode) {
          // Moving an already-attached element in a real DOM drops focus inside it.
          blurIfInside(child)
          const oldIdx = child.parentNode.children.indexOf(child)
          if (oldIdx >= 0) child.parentNode.children.splice(oldIdx, 1)
        }
        child.parentNode = el
        if (refNode == null) {
          el.children.push(child)
        } else {
          const refIdx = el.children.indexOf(refNode)
          if (refIdx < 0) throw new Error("Reference node not found")
          el.children.splice(refIdx, 0, child)
        }
        return child
      },
      replaceChildren(...nodes) {
        for (const existing of [...el.children]) {
          el.removeChild(existing)
        }
        for (const next of nodes) {
          el.appendChild(next)
        }
      },
      queryByNodeId(id) {
        return el.children.find((child) => child.getAttribute("data-node-id") === id)
      },
      queryAlert() {
        return el.children.find((child) => child.getAttribute("role") === "alert")
      },
    }
    return el
  }

  return { doc, root: createElement("main") }
}

// ---------------------------------------------------------------------------
// Existing baseline tests (preserved for 100% backward compatibility)
// ---------------------------------------------------------------------------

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

test("nested updates commit together and never mutate the input", () => {
  const root = { id: "root", children: [{ type: "group", id: "p", children: [] }] }
  const insert = { op: "insert", parentId: "p", index: 0, node: { id: "leaf", type: "text" } }
  assert.equal(patchTree(root, [insert, insert]), null)
  assert.equal(
    patchTree(root, [insert, { op: "replace", nodeId: "leaf", node: { id: "other", type: "text" } }]),
    null,
  )
  assert.equal(patchTree(root, [insert]).children[0].children[0].id, "leaf")
  assert.equal(root.children[0].children.length, 0)
})

// ---------------------------------------------------------------------------
// P0: Atomic validation, size/depth/JSON safety, ID integrity, SurfaceError
// ---------------------------------------------------------------------------

test("P0: apply rejects replacement changing node id and leaves state untouched", () => {
  const before = structuredClone(state)
  assert.throws(
    () =>
      apply(
        state,
        update([
          {
            op: "replace",
            nodeId: "rain",
            node: { id: "sun", type: "text", text: "Clear skies." },
          },
        ]),
      ),
    (err) => err instanceof SurfaceError && err instanceof Error && err.code === "replacement_id_mismatch",
  )
  assert.deepEqual(state, before)
})

test("P0: apply preserves failure error on surface.failed and disables further updates", () => {
  const failed = apply(state, {
    type: "surface.failed",
    data: {
      surfaceId: "card",
      revision: 0,
      error: { code: "upstream_timeout", message: "Weather provider timed out." },
    },
  })
  assert.equal(failed.status, "failed")
  assert.deepEqual(failed.error, {
    code: "upstream_timeout",
    message: "Weather provider timed out.",
  })
  assert.deepEqual(failed.items, state.items)

  assert.throws(
    () => apply(failed, update([remove])),
    (err) => err instanceof SurfaceError && err.code === "inactive_surface",
  )
})

test("P0: event size is checked before mutation via maxBytes, wireBytes, and patch count", () => {
  const before = structuredClone(state)

  // Oversized event exceeding default 512 KiB limit
  const hugeChildren = Array.from({ length: 140 }, (_, i) => ({
    id: `n${i}`,
    type: "text",
    text: "x".repeat(4000),
  }))
  const hugeStart = {
    type: "surface.started",
    data: { surfaceId: "big", revision: 0, root: { children: hugeChildren } },
  }
  assert.equal(parseSurfaceEvent(hugeStart), null)
  const hugeResult = parseSurfaceEventResult(hugeStart)
  assert.equal(hugeResult.ok, false)
  assert.equal(hugeResult.code, "event_too_large")
  assert.throws(
    () => apply(undefined, hugeStart),
    (err) => err instanceof SurfaceError && err.code === "event_too_large",
  )

  // wireBytes checked immediately before parsing/mutation (even if compact JSON fits)
  assert.equal(
    parseSurfaceEvent(update([remove]), { wireBytes: GENUI_STREAM_MAX_EVENT_BYTES + 1 }),
    null,
  )
  assert.equal(
    parseSurfaceEvent(update([remove]), { maxBytes: 500, wireBytes: 501 }),
    null,
  )
  assert.throws(
    () => apply(state, update([remove]), { maxBytes: 500, wireBytes: 501 }),
    (err) => err instanceof SurfaceError && err.code === "event_too_large",
  )
  assert.throws(
    () => apply(state, update([remove]), { wireBytes: GENUI_STREAM_MAX_EVENT_BYTES + 1 }),
    (err) => err instanceof SurfaceError && err.code === "event_too_large",
  )
  assert.throws(
    () => apply(state, { notEven: "valid" }, { maxBytes: 128, wireBytes: 129 }),
    (err) => err instanceof SurfaceError && err.code === "event_too_large",
  )

  // Custom maxBytes on serialized event
  assert.equal(parseSurfaceEvent(update([remove]), { maxBytes: 32 }), null)
  assert.throws(
    () => apply(state, update([remove]), { maxBytes: 32 }),
    (err) => err instanceof SurfaceError && err.code === "event_too_large",
  )

  // Exceeding 256 patches (257 ops)
  const tooManyPatches = Array.from({ length: GENUI_STREAM_MAX_PATCHES + 1 }, (_, i) => ({
    op: "replace",
    nodeId: "rain",
    node: { id: "rain", type: "text", text: `r${i}` },
  }))
  assert.equal(parseSurfaceEvent(update(tooManyPatches)), null)
  assert.throws(
    () => apply(state, update(tooManyPatches)),
    (err) => err instanceof SurfaceError && err.code === "invalid_event",
  )

  assert.deepEqual(state, before)
})

test("P0: apply rejects out-of-range inserts, duplicate IDs, and batches whose last op targets a missing node", () => {
  const before = structuredClone(state)

  // Out-of-range insert index
  assert.throws(
    () =>
      apply(
        state,
        update([
          {
            op: "insert",
            parentId: "card",
            index: state.items.length + 1,
            node: { id: "extra", type: "text", text: "Out of range" },
          },
        ]),
      ),
    (err) => err instanceof SurfaceError && err.code === "out_of_range",
  )

  // Wrong parentId
  assert.throws(
    () =>
      apply(
        state,
        update([
          {
            op: "insert",
            parentId: "other-root",
            index: 0,
            node: { id: "extra", type: "text", text: "Wrong parent" },
          },
        ]),
      ),
    (err) => err instanceof SurfaceError && err.code === "out_of_range",
  )

  // Duplicate ID (with existing item and with surfaceId)
  assert.throws(
    () =>
      apply(
        state,
        update([
          {
            op: "insert",
            parentId: "card",
            index: 0,
            node: { id: "title", type: "text", text: "Duplicate" },
          },
        ]),
      ),
    (err) => err instanceof SurfaceError && err.code === "duplicate_id",
  )
  assert.throws(
    () =>
      apply(
        state,
        update([
          {
            op: "insert",
            parentId: "card",
            index: 0,
            node: { id: "card", type: "text", text: "Collides with surfaceId" },
          },
        ]),
      ),
    (err) => err instanceof SurfaceError && err.code === "duplicate_id",
  )

  // Batch whose FIRST two ops succeed and LAST op targets a missing node
  assert.throws(
    () =>
      apply(
        state,
        update([
          {
            op: "insert",
            parentId: "card",
            index: 1,
            node: { id: "wind", type: "text", text: "Light breeze." },
          },
          {
            op: "replace",
            nodeId: "rain",
            node: { id: "rain", type: "text", text: "Showers at 2pm." },
          },
          { op: "remove", nodeId: "does-not-exist" },
        ]),
      ),
    (err) => err instanceof SurfaceError && err.code === "unknown_node",
  )

  // Stale revision error code
  assert.throws(
    () => apply(state, update([remove], 1)),
    (err) => err instanceof SurfaceError && err.code === "stale_revision",
  )

  // Too many items (> 128)
  const overLimitStart = {
    type: "surface.started",
    data: {
      surfaceId: "many",
      revision: 0,
      root: {
        children: Array.from({ length: GENUI_MAX_ITEMS + 1 }, (_, i) => ({
          id: `item-${i}`,
          type: "text",
          text: `${i}`,
        })),
      },
    },
  }
  assert.throws(
    () => apply(undefined, overLimitStart),
    (err) => err instanceof SurfaceError && err.code === "too_many_items",
  )

  // Strict assertion that input state was never mutated by any failed call
  assert.deepEqual(state, before)
})

test("P0: events rejects non-JSON values, cyclic graphs, non-plain objects, and excessive nesting depth", () => {
  const wrapRoot = (extra) => ({
    type: "surface.started",
    data: { surfaceId: "s1", revision: 0, root: { children: [], ...extra } },
  })

  // Non-finite numbers
  assert.equal(isJsonValue(NaN), false)
  assert.equal(isJsonValue(Infinity), false)
  assert.equal(isJsonValue(-Infinity), false)
  assert.equal(parseSurfaceEvent(wrapRoot({ bad: NaN })), null)
  assert.equal(parseSurfaceEvent(wrapRoot({ bad: Infinity })), null)
  assert.equal(parseSurfaceEvent(wrapRoot({ bad: -Infinity })), null)

  // undefined object values, functions, symbols, non-plain objects
  assert.equal(parseSurfaceEvent(wrapRoot({ bad: undefined })), null)
  assert.equal(parseSurfaceEvent(wrapRoot({ bad: () => {} })), null)
  assert.equal(parseSurfaceEvent(wrapRoot({ bad: Symbol("x") })), null)
  assert.equal(parseSurfaceEvent(wrapRoot({ bad: new Date() })), null)
  assert.equal(parseSurfaceEvent(wrapRoot({ bad: new Map() })), null)
  assert.equal(parseSurfaceEvent(wrapRoot({ [Symbol("k")]: "v" })), null)

  // Sparse array
  const sparse = []
  sparse[2] = "x"
  assert.equal(parseSurfaceEvent(wrapRoot({ bad: sparse })), null)

  // Cyclic object
  const cyclic = { children: [] }
  cyclic.self = cyclic
  assert.equal(
    parseSurfaceEvent({
      type: "surface.started",
      data: { surfaceId: "s1", revision: 0, root: cyclic },
    }),
    null,
  )

  // Extra top-level envelope keys (oversized string or non-JSON value) are rejected
  const startWithExtraHuge = {
    type: "surface.started",
    data: { surfaceId: "s", revision: 0, root: { children: [] } },
    extra: "x".repeat(1000),
  }
  assert.equal(parseSurfaceEvent(startWithExtraHuge, { maxBytes: 110 }), null)
  assert.equal(parseSurfaceEvent(startWithExtraHuge), null)
  assert.throws(
    () => apply(undefined, startWithExtraHuge, { maxBytes: 110 }),
    (err) => err instanceof SurfaceError && err.code === "invalid_event",
  )

  const startWithExtraNaN = {
    type: "surface.started",
    data: { surfaceId: "s", revision: 0, root: { children: [] } },
    extra: NaN,
  }
  assert.equal(parseSurfaceEvent(startWithExtraNaN), null)

  // Accessor (getter/setter), non-enumerable properties, and toJSON are rejected before serialization
  let getterInvoked = false
  const withGetter = {
    type: "surface.completed",
    data: { surfaceId: "s" },
  }
  Object.defineProperty(withGetter.data, "revision", {
    enumerable: true,
    get() {
      getterInvoked = true
      return 0
    },
  })
  assert.equal(isJsonValue(withGetter), false)
  assert.equal(parseSurfaceEvent(withGetter), null)
  assert.equal(getterInvoked, false)

  const withHiddenProp = {
    type: "surface.completed",
    data: { surfaceId: "s", revision: 0 },
  }
  Object.defineProperty(withHiddenProp, "hidden", { value: "dropped-by-json", enumerable: false })
  assert.equal(isJsonValue(withHiddenProp), false)
  assert.equal(parseSurfaceEvent(withHiddenProp), null)

  const withArrayAccessor = []
  Object.defineProperty(withArrayAccessor, 0, {
    enumerable: true,
    get() {
      getterInvoked = true
      return "x"
    },
  })
  assert.equal(isJsonValue(withArrayAccessor), false)
  assert.equal(getterInvoked, false)

  const withToJson = {
    type: "surface.started",
    data: {
      surfaceId: "s",
      revision: 0,
      root: {
        children: [],
        toJSON() {
          getterInvoked = true
          return { children: [] }
        },
      },
    },
  }
  assert.equal(parseSurfaceEvent(withToJson), null)
  assert.equal(getterInvoked, false)

  // Deep nesting (> 1000 levels) must fail cleanly without stack overflow
  let deep = { leaf: true }
  for (let i = 0; i < 1200; i += 1) {
    deep = { nested: deep }
  }
  assert.equal(isJsonValue(deep, GENUI_STREAM_MAX_DEPTH), false)
  assert.equal(
    parseSurfaceEvent({
      type: "surface.started",
      data: { surfaceId: "s1", revision: 0, root: deep },
    }),
    null,
  )
  assert.throws(
    () =>
      apply(undefined, {
        type: "surface.started",
        data: { surfaceId: "s1", revision: 0, root: deep },
      }),
    (err) => err instanceof SurfaceError && err.code === "invalid_event",
  )
})

test("P0: unified isNodeId agrees cleanly between parseSurfaceEvent and apply", () => {
  // Preserves both colon-scoped IDs and legacy leading `_` / `-` IDs from 0.1.0
  const validIds = ["a", "_lead", "-lead", "_", "-", "section:price", "checkout_item-1", "A".repeat(128)]
  for (const id of validIds) {
    assert.equal(isNodeId(id), true)
    const startEv = {
      type: "surface.started",
      data: {
        surfaceId: "root:1",
        revision: 0,
        root: { children: [{ id, type: "text", text: "ok" }] },
      },
    }
    assert.ok(parseSurfaceEvent(startEv))
    const s = apply(undefined, startEv)
    assert.equal(s.items[0].id, id)
    const updated = apply(s, {
      type: "surface.updated",
      data: {
        surfaceId: "root:1",
        baseRevision: 0,
        nextRevision: 1,
        patch: [{ op: "replace", nodeId: id, node: { id, type: "text", text: "updated" } }],
      },
    })
    assert.equal(updated.items[0].text, "updated")
    const removed = apply(updated, {
      type: "surface.updated",
      data: {
        surfaceId: "root:1",
        baseRevision: 1,
        nextRevision: 2,
        patch: [{ op: "remove", nodeId: id }],
      },
    })
    assert.equal(removed.items.length, 0)
  }

  const invalidIds = ["", ":lead", "bad space", "<b>", "a".repeat(129), 42, null]
  for (const id of invalidIds) {
    assert.equal(isNodeId(id), false)
    assert.equal(
      parseSurfaceEvent({
        type: "surface.completed",
        data: { surfaceId: id, revision: 0 },
      }),
      null,
    )
    assert.throws(
      () =>
        apply(undefined, {
          type: "surface.started",
          data: {
            surfaceId: "root:1",
            revision: 0,
            root: { children: [{ id, type: "text", text: "nope" }] },
          },
        }),
      (err) => err instanceof SurfaceError && (err.code === "invalid_item" || err.code === "invalid_event"),
    )
  }
})

test("P0: tree hardens nodeMap and patchTree against deep nesting, invalid roots, uncloneables, and failed batches", () => {
  // Invalid root without children — even when patches is empty!
  assert.equal(nodeMap({ id: "r" }), null)
  assert.equal(patchTree({ id: "r" }, []), null)
  assert.equal(patchTree({ id: "", children: [] }, []), null)
  assert.equal(nodeMap({ id: "r", children: [{ id: "", type: "text" }] }), null)

  // Uncloneable values return null instead of throwing DataCloneError
  const uncloneableRoot = {
    id: "r",
    children: [{ id: "a", type: "text", handler: () => {} }],
  }
  assert.equal(patchTree(uncloneableRoot, []), null)

  const cleanRoot = { id: "root", children: [{ id: "group", type: "group", children: [] }] }
  const cleanBefore = structuredClone(cleanRoot)
  assert.equal(
    patchTree(cleanRoot, [
      { op: "insert", parentId: "group", index: 0, node: { id: "fn", type: "text", fn: () => {} } },
    ]),
    null,
  )

  // Deep nesting (> 1500 levels) must return null without stack overflow
  let deepNode = { id: "d1500", type: "text" }
  for (let i = 1499; i >= 1; i -= 1) {
    deepNode = { id: `d${i}`, type: "group", children: [deepNode] }
  }
  const deepRoot = { id: "root", children: [deepNode] }
  assert.equal(nodeMap(deepRoot), null)
  assert.equal(patchTree(deepRoot, []), null)
  assert.equal(
    patchTree(cleanRoot, [{ op: "insert", parentId: "group", index: 0, node: deepNode }]),
    null,
  )

  // Depth boundary respected (default 64, custom maxDepth)
  let depth3 = { id: "n3", type: "text" }
  depth3 = { id: "n2", type: "group", children: [depth3] }
  depth3 = { id: "n1", type: "group", children: [depth3] }
  const depthRoot = { id: "root", children: [depth3] }
  assert.ok(nodeMap(depthRoot, { maxDepth: 3 }))
  assert.equal(nodeMap(depthRoot, { maxDepth: 2 }), null)
  assert.equal(GENUI_TREE_MAX_DEPTH, 64)

  // Out-of-range inserts and last-op-missing-node batch leave original root untouched
  assert.equal(
    patchTree(cleanRoot, [
      { op: "insert", parentId: "group", index: -1, node: { id: "x", type: "text" } },
    ]),
    null,
  )
  assert.equal(
    patchTree(cleanRoot, [
      { op: "insert", parentId: "group", index: 1, node: { id: "x", type: "text" } },
    ]),
    null,
  )
  assert.equal(
    patchTree(cleanRoot, [
      { op: "insert", parentId: "group", index: 0, node: { id: "x", type: "text" } },
      { op: "replace", nodeId: "x", node: { id: "x", type: "text" } },
      { op: "remove", nodeId: "missing-last-op" },
    ]),
    null,
  )

  // Patch count limit (> 256 default) and custom maxPatches / maxNodes / validateNode
  const overPatches = Array.from({ length: GENUI_STREAM_MAX_PATCHES + 1 }, (_, i) => ({
    op: "replace",
    nodeId: "group",
    node: { id: "group", type: "group", children: [], rev: i },
  }))
  assert.equal(patchTree(cleanRoot, overPatches), null)
  assert.equal(
    patchTree(
      cleanRoot,
      [{ op: "insert", parentId: "group", index: 0, node: { id: "x", type: "text" } }],
      { maxNodes: 1 },
    ),
    null,
  )
  assert.equal(
    patchTree(
      cleanRoot,
      [{ op: "insert", parentId: "group", index: 0, node: { id: "x", type: "html" } }],
      { validateNode: (node) => node.type !== "html" },
    ),
    null,
  )
  assert.equal(
    patchTree(cleanRoot, [], {
      validateNode: () => {
        throw new Error("boom")
      },
    }),
    null,
  )

  // Post-patch schema validation revalidates mutated parents on both insert and remove
  const emptyGroupRoot = { id: "root", children: [{ id: "g", type: "group", children: [] }] }
  const emptyGroupBefore = structuredClone(emptyGroupRoot)
  assert.equal(
    patchTree(
      emptyGroupRoot,
      [{ op: "insert", parentId: "g", index: 0, node: { id: "leaf", type: "text" } }],
      { validateNode: (node) => !node.children?.length },
    ),
    null,
  )
  assert.deepEqual(emptyGroupRoot, emptyGroupBefore)

  const nonEmptyGroupRoot = {
    id: "root",
    children: [{ id: "g", type: "group", children: [{ id: "only", type: "text" }] }],
  }
  const nonEmptyGroupBefore = structuredClone(nonEmptyGroupRoot)
  const requireNonEmptyGroup = (node) => node.type !== "group" || (node.children?.length ?? 0) > 0
  // Removing the only child violates parent invariant -> rejected, root untouched
  assert.equal(
    patchTree(nonEmptyGroupRoot, [{ op: "remove", nodeId: "only" }], {
      validateNode: requireNonEmptyGroup,
    }),
    null,
  )
  assert.deepEqual(nonEmptyGroupRoot, nonEmptyGroupBefore)
  // Atomic remove + insert in the same batch restores parent invariant -> succeeds and nodeMap agrees
  const swapped = patchTree(
    nonEmptyGroupRoot,
    [
      { op: "remove", nodeId: "only" },
      { op: "insert", parentId: "g", index: 0, node: { id: "replacement", type: "text" } },
    ],
    { validateNode: requireNonEmptyGroup },
  )
  assert.ok(swapped)
  assert.ok(nodeMap(swapped, { validateNode: requireNonEmptyGroup }))
  assert.equal(swapped.children[0].children[0].id, "replacement")
  assert.deepEqual(nonEmptyGroupRoot, nonEmptyGroupBefore)

  // Replacing a subtree may keep its own descendant IDs, while colliding outside fails
  const nestedRoot = {
    id: "root",
    children: [
      { id: "a", type: "group", children: [{ id: "a1", type: "text" }] },
      { id: "b", type: "text" },
    ],
  }
  const replacedOk = patchTree(nestedRoot, [
    {
      op: "replace",
      nodeId: "a",
      node: { id: "a", type: "group", children: [{ id: "a1", type: "text" }, { id: "a2", type: "text" }] },
    },
  ])
  assert.ok(replacedOk)
  assert.equal(replacedOk.children[0].children.length, 2)
  assert.equal(
    patchTree(nestedRoot, [
      {
        op: "replace",
        nodeId: "a",
        node: { id: "a", type: "group", children: [{ id: "b", type: "text" }] },
      },
    ]),
    null,
  )

  // Multi-op sequence: insert shifts sibling indices, remove shifted sibling, replace subtree, insert into replaced subtree
  const multi = patchTree(nestedRoot, [
    { op: "insert", parentId: "root", index: 0, node: { id: "first", type: "text" } },
    { op: "remove", nodeId: "b" },
    {
      op: "replace",
      nodeId: "a",
      node: { id: "a", type: "group", children: [{ id: "a1", type: "text" }] },
    },
    { op: "insert", parentId: "a", index: 1, node: { id: "b", type: "text" } },
  ])
  assert.ok(multi)
  assert.deepEqual(
    multi.children.map((n) => n.id),
    ["first", "a"],
  )
  assert.deepEqual(
    multi.children[1].children.map((n) => n.id),
    ["a1", "b"],
  )

  // Original input tree untouched after all failed and successful operations
  assert.deepEqual(cleanRoot, cleanBefore)
  assert.equal(nestedRoot.children[0].children.length, 1)
})

// ---------------------------------------------------------------------------
// P1: Keyed renderer, field draft & focus retention, action gating, text fallback
// ---------------------------------------------------------------------------

test("P1 acceptance: price update while user edits a field preserves local draft, DOM element, and activeElement focus", () => {
  const { doc, root } = createSyntheticDom()
  const scopes = createDraftScope()
  let selectedId = null
  const draftEvents = []

  // Step 0: surface.started (streaming)
  const s0 = apply(undefined, checkoutEvents[0])
  const drafts = scopes.forSurface(s0.id)
  const opts = {
    drafts,
    onDraft: (id, value) => draftEvents.push([id, value]),
    onSelect: (id) => {
      selectedId = id
    },
  }
  renderKeyed(root, s0, opts)

  const fieldWrapper = root.queryByNodeId("delivery-note")
  const inputEl = fieldWrapper.children[1]
  const priceEl = root.queryByNodeId("price")
  const buttonEl = root.queryByNodeId("confirm")

  assert.equal(priceEl.textContent, "Total: $128.00")
  assert.equal(buttonEl.disabled, true)
  assert.equal(buttonEl.onclick, null)

  // User focuses the delivery-note field and types a local draft
  inputEl.focus()
  assert.equal(doc.activeElement, inputEl)
  inputEl.value = "Leave at side gate #42"
  inputEl.dispatchEvent("input")
  assert.equal(drafts.get("delivery-note"), "Leave at side gate #42")
  assert.deepEqual(draftEvents, [["delivery-note", "Leave at side gate #42"]])

  // Step 1: price updates via surface.updated while user keeps typing
  const s1 = apply(s0, checkoutEvents[1])
  renderKeyed(root, s1, opts)

  assert.equal(root.queryByNodeId("price"), priceEl)
  assert.equal(priceEl.textContent, "Total: $114.50 (seasonal discount applied)")
  assert.equal(root.queryByNodeId("delivery-note"), fieldWrapper)
  assert.equal(root.queryByNodeId("delivery-note").children[1], inputEl)
  assert.equal(doc.activeElement, inputEl)
  assert.equal(inputEl.value, "Leave at side gate #42")
  assert.equal(buttonEl.disabled, true)

  // Step 2: new node inserted BEFORE delivery-note (index 2) — focus & draft still preserved!
  const s2 = apply(s1, checkoutEvents[2])
  renderKeyed(root, s2, opts)

  assert.equal(root.queryByNodeId("eta").textContent, "Estimated arrival: Thursday")
  assert.equal(root.queryByNodeId("delivery-note"), fieldWrapper)
  assert.equal(doc.activeElement, inputEl)
  assert.equal(inputEl.value, "Leave at side gate #42")
  assert.equal(buttonEl.disabled, true)

  // Step 3: surface.completed — action button becomes enabled, focus & draft still preserved
  const s3 = apply(s2, checkoutEvents[3])
  renderKeyed(root, s3, opts)

  assert.equal(doc.activeElement, inputEl)
  assert.equal(inputEl.value, "Leave at side gate #42")
  assert.equal(root.queryByNodeId("confirm"), buttonEl)
  assert.equal(buttonEl.disabled, false)
  buttonEl.onclick()
  assert.equal(selectedId, "confirm")
})

test("P1: surface.failed disables actions, renders role=alert, and preserves field draft & focus", () => {
  const { doc, root } = createSyntheticDom()
  const drafts = new Map()
  let selected = null

  const { snapshots } = replay(checkoutFailedEvents)
  renderKeyed(root, snapshots[0], { drafts, onSelect: (id) => (selected = id) })

  const inputEl = root.queryByNodeId("delivery-note").children[1]
  inputEl.focus()
  inputEl.value = "Call on arrival"
  inputEl.dispatchEvent("input")

  // Render failed terminal state
  const failedState = snapshots[snapshots.length - 1]
  renderKeyed(root, failedState, { drafts, onSelect: (id) => (selected = id) })

  const buttonEl = root.queryByNodeId("confirm")
  assert.equal(buttonEl.disabled, true)
  assert.equal(buttonEl.onclick, null)
  assert.equal(selected, null)

  const alertEl = root.queryAlert()
  assert.ok(alertEl)
  assert.equal(alertEl.getAttribute("role"), "alert")
  assert.match(alertEl.textContent, /Live inventory check timed out/)
  assert.match(alertEl.textContent, /pricing_unavailable/)

  // Draft and focus survived failure transition
  assert.equal(doc.activeElement, inputEl)
  assert.equal(inputEl.value, "Call on arrival")

  // Scrubbing back to streaming removes the role=alert element while keeping focus & draft
  renderKeyed(root, snapshots[1], { drafts, onSelect: (id) => (selected = id) })
  assert.equal(root.queryAlert(), undefined)
  assert.equal(doc.activeElement, inputEl)
  assert.equal(inputEl.value, "Call on arrival")
})

test("P1: field updates label/server value cleanly before edit and keeps draft when edited", () => {
  const { doc, root } = createSyntheticDom()
  const drafts = new Map()

  const s0 = apply(undefined, {
    type: "surface.started",
    data: {
      surfaceId: "form-1",
      revision: 0,
      root: {
        children: [
          { id: "qty", type: "field", label: "Quantity", value: "1", placeholder: "Qty" },
        ],
      },
    },
  })
  renderKeyed(root, s0, { drafts })
  const input = root.queryByNodeId("qty").children[1]
  assert.equal(input.value, "1")

  // Before user edits or focuses, server value update flows into the input
  const s1 = apply(s0, {
    type: "surface.updated",
    data: {
      surfaceId: "form-1",
      baseRevision: 0,
      nextRevision: 1,
      patch: [
        {
          op: "replace",
          nodeId: "qty",
          node: { id: "qty", type: "field", label: "Item count", value: "2", placeholder: "Count" },
        },
      ],
    },
  })
  renderKeyed(root, s1, { drafts })
  assert.equal(root.queryByNodeId("qty").children[0].textContent, "Item count")
  assert.equal(input.value, "2")
  assert.equal(input.placeholder, "Count")

  // Once user focuses and types a draft, a server replace on the same field updates label but keeps draft + focus
  input.focus()
  input.value = "5"
  input.dispatchEvent("input")
  const s2 = apply(s1, {
    type: "surface.updated",
    data: {
      surfaceId: "form-1",
      baseRevision: 1,
      nextRevision: 2,
      patch: [
        {
          op: "replace",
          nodeId: "qty",
          node: { id: "qty", type: "field", label: "Final count", value: "9", placeholder: "Count" },
        },
      ],
    },
  })
  renderKeyed(root, s2, { drafts })
  assert.equal(root.queryByNodeId("qty").children[0].textContent, "Final count")
  assert.equal(doc.activeElement, input)
  assert.equal(input.value, "5")
  assert.equal(drafts.get("qty"), "5")
})

test("P1: keyed render scopes drafts per surfaceId and preserves drafts without an explicit Map", () => {
  const { doc, root } = createSyntheticDom()
  const scopes = createDraftScope()

  const surfaceA = apply(undefined, {
    type: "surface.started",
    data: {
      surfaceId: "surface-a",
      revision: 0,
      root: {
        children: [{ id: "note", type: "field", label: "Note A", value: "initial-a" }],
      },
    },
  })
  const surfaceB = apply(undefined, {
    type: "surface.started",
    data: {
      surfaceId: "surface-b",
      revision: 0,
      root: {
        children: [{ id: "note", type: "field", label: "Note B", value: "initial-b" }],
      },
    },
  })

  renderKeyed(root, surfaceA, { drafts: scopes.forSurface(surfaceA.id) })
  const inputA = root.queryByNodeId("note").children[1]
  inputA.value = "user-draft-a"
  inputA.dispatchEvent("input")

  // Switching to surfaceB must NOT leak surfaceA's draft
  renderKeyed(root, surfaceB, { drafts: scopes.forSurface(surfaceB.id) })
  const inputB = root.queryByNodeId("note").children[1]
  assert.notEqual(inputB, inputA)
  assert.equal(inputB.value, "initial-b")

  // Switching back to surfaceA restores its scoped draft
  renderKeyed(root, surfaceA, { drafts: scopes.forSurface(surfaceA.id) })
  assert.equal(root.queryByNodeId("note").children[1].value, "user-draft-a")

  // Host clearing drafts resets unfocused field cleanly
  scopes.clear(surfaceA.id)
  renderKeyed(root, surfaceA, { drafts: scopes.forSurface(surfaceA.id) })
  assert.equal(root.queryByNodeId("note").children[1].value, "initial-a")

  // Without passing drafts Map at all, dirty local edits still survive re-renders
  const { root: root2 } = createSyntheticDom()
  renderKeyed(root2, surfaceA, {})
  const soloInput = root2.queryByNodeId("note").children[1]
  soloInput.value = "unsaved-local"
  soloInput.dispatchEvent("input")
  soloInput.blur()
  const surfaceAUpdated = apply(surfaceA, {
    type: "surface.updated",
    data: {
      surfaceId: "surface-a",
      baseRevision: 0,
      nextRevision: 1,
      patch: [{ op: "insert", parentId: "surface-a", index: 0, node: { id: "h", type: "heading", text: "Hi" } }],
    },
  })
  renderKeyed(root2, surfaceAUpdated, {})
  assert.equal(root2.queryByNodeId("note").children[1].value, "unsaved-local")
  assert.equal(doc.activeElement, null)
})

test("P1: unknown node types render safely as plain text fallback without throwing", () => {
  const { root } = createSyntheticDom()
  const extendedState = {
    id: "future-surface",
    revision: 0,
    status: "completed",
    items: [
      { id: "c1", type: "chart", text: "Revenue: <script>alert(1)</script>" },
      { id: "c2", type: "badge", label: "Plan", value: "Pro" },
      { id: "c3", type: "mystery_widget" },
    ],
  }

  renderKeyed(root, extendedState, {})
  assert.equal(root.children.length, 3)
  assert.equal(root.children[0].tagName, "P")
  assert.equal(root.children[0].textContent, "Revenue: <script>alert(1)</script>")
  assert.equal(root.children[1].textContent, "Plan: Pro")
  assert.equal(root.children[2].textContent, "[mystery_widget]")

  // Upgraded `render` also uses keyed reconciliation on capable DOMs without throwing
  const firstEl = root.children[0]
  render(root, extendedState, () => {})
  assert.equal(root.children[0], firstEl)

  const text = renderText(extendedState)
  assert.equal(
    text,
    ["Revenue: <script>alert(1)</script>", "Plan: Pro", "[mystery_widget]"].join("\n"),
  )
})

test("P1: renderText outputs plain-text fallback for streaming, drafted, completed, and failed states", () => {
  const { snapshots } = replay(checkoutEvents)
  const drafts = new Map([["delivery-note", "Ring bell twice"]])

  const streamingText = renderText(snapshots[0])
  assert.equal(
    streamingText,
    [
      "# Trail Jacket Checkout",
      "Total: $128.00",
      "Delivery note: (Gate code or drop-off instructions)",
      "[Confirm order] (disabled)",
    ].join("\n"),
  )

  const completedWithDraft = renderText(snapshots[snapshots.length - 1], { drafts })
  assert.equal(
    completedWithDraft,
    [
      "# Trail Jacket Checkout",
      "Total: $114.50 (seasonal discount applied)",
      "Estimated arrival: Thursday",
      "Delivery note: Ring bell twice",
      "[Confirm order]",
    ].join("\n"),
  )

  const failedFinal = replay(checkoutFailedEvents).final
  const failedText = renderText(failedFinal, { drafts })
  assert.match(failedText, /\[Confirm order\] \(disabled\)/)
  assert.match(failedText, /Error: Live inventory check timed out; retry checkout\. \(pricing_unavailable\)/)
})

// ---------------------------------------------------------------------------
// P2: Replay & reconnect parity
// ---------------------------------------------------------------------------

test("P2: replay captures snapshots per revision and reconnect from any snapshot k yields identical final state", () => {
  for (const sequence of [checkoutEvents, checkoutFailedEvents]) {
    const full = replay(sequence)
    assert.equal(full.snapshots.length, sequence.length)
    assert.deepEqual(full.final, full.snapshots[full.snapshots.length - 1])

    // Verify reconnect from EVERY snapshot k in [0 .. snapshots.length - 1]
    for (let k = 0; k < full.snapshots.length; k += 1) {
      const snapshot = structuredClone(full.snapshots[k])
      const remaining = sequence.slice(k + 1)
      const resumed = replay(remaining, { initialState: snapshot })
      assert.deepEqual(resumed.final, full.final)
      assert.equal(resumed.snapshots.length, remaining.length)
      // Ensure original snapshot was never mutated during reconnect replay
      assert.deepEqual(snapshot, full.snapshots[k])
    }
  }

  // Replaying an already-applied event after reconnect throws stale_revision
  const full = replay(checkoutEvents)
  assert.throws(
    () => replay([checkoutEvents[1]], { initialState: full.snapshots[1] }),
    (err) => err instanceof SurfaceError && err.code === "stale_revision",
  )

  // Empty replay without initialState throws invalid_start
  assert.throws(
    () => replay([]),
    (err) => err instanceof SurfaceError && err.code === "invalid_start",
  )
})
