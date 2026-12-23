import { createSyntheticDom } from "./fixtures/dom.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import {
  GENUI_MAX_ITEMS,
  SurfaceError,
  apply,
  createDraftScope,
  announce,
  createHistoryBuffer,
  createSelector,
  createTreeSession,
  decodeSurfaceEventBatch,
  disposeKeyed,
  encodeSurfaceEventBatch,
  render,
  renderKeyed,
  renderText,
  replay,
} from "./dist/index.js"
import {
  GENUI_BATCH_MAX_BYTES,
  GENUI_BATCH_MAX_EVENTS,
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
  GENUI_TREE_MAX_NODES,
  nodeMap,
  patchTree,
} from "./dist/tree.js"
import { state, start, finish } from "./example.mjs"
import { checkoutEvents, checkoutFailedEvents } from "./fixtures/checkout-replay.mjs"

const update = (patch, baseRevision = 0) => ({
  type: "surface.updated",
  data: { surfaceId: "card", baseRevision, nextRevision: baseRevision + 1, patch },
})
const remove = { op: "remove", nodeId: "rain" }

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

test("session action keys gate reentry, remount and replay, not other surfaces or legacy clients", () => {
  const { root } = createSyntheticDom()
  const actionKeys = new Set()
  const done = apply(state, finish)
  const selected = []
  const button = () => root.queryByNodeId("more")
  const options = { actionKeys, onSelect(id) {
    selected.push(id)
    if (selected.length === 1) button().onclick?.()
  } }
  renderKeyed(root, state, options)
  assert.equal(button().onclick, null)
  renderKeyed(root, done, options)
  const click = button().onclick
  click()
  click()
  assert.deepEqual(selected, ["more"])
  assert.equal(button().disabled, true)
  disposeKeyed(root)
  renderKeyed(root, replay([start, finish]).final, options)
  assert.equal(button().disabled, true)
  assert.equal(button().onclick, null)
  renderKeyed(root, { ...done, id: "other" }, options)
  button().onclick()
  assert.equal(selected.length, 2)
  renderKeyed(root, done, { ...options, actionKeys: new Set() })
  button().onclick()
  assert.equal(selected.length, 3)
  render(root, done, options.onSelect)
  button().onclick()
  button().onclick()
  assert.equal(selected.length, 5)
})

test("a shared action key is claimed before calling a throwing handler across two mounts", () => {
  const roots = [createSyntheticDom().root, createSyntheticDom().root]
  const actionKeys = new Set()
  let calls = 0
  const options = { actionKeys, onSelect() { calls++; throw Error("host") } }
  const done = apply(state, finish)
  for (const root of roots) renderKeyed(root, done, options)
  assert.throws(() => roots[0].queryByNodeId("more").onclick(), /host/)
  roots[1].queryByNodeId("more").onclick?.()
  assert.equal(calls, 1)
  assert.equal(actionKeys.size, 1)
  const other = { ...done, id: "other" }
  renderKeyed(roots[0], other, options)
  const stale = roots[0].queryByNodeId("more").onclick
  renderKeyed(roots[0], state, options)
  stale()
  assert.equal(calls, 1)
  assert.equal(actionKeys.size, 1)
  renderKeyed(roots[0], other, options)
  assert.equal(roots[0].queryByNodeId("more").disabled, false)
  stale()
  assert.equal(calls, 1)
  assert.equal(actionKeys.size, 1)
})

test("duplicate streaming snapshots do not evict history or drop a terminal event after undo", () => {
  for (const events of [checkoutEvents, checkoutFailedEvents]) {
    const { snapshots, final } = replay(events)
    const ring = createHistoryBuffer({ maxSnapshots: 3 })
    const streaming = snapshots.at(-2)
    ring.push(snapshots.at(-3))
    ring.push(streaming)
    ring.push(structuredClone(streaming))
    assert.equal(ring.size, 2)
    assert.equal(ring.current(), streaming)
    ring.push(final)
    assert.equal(ring.back(), streaming)
    ring.push(streaming)
    assert.equal(ring.forward(), final)
    assert.equal(ring.jumpToRevision(streaming.revision), final)
    assert.deepEqual(ring.snapshots(), snapshots.slice(-3))
  }
  const history = createHistoryBuffer()
  history.push(state)
  const edit = structuredClone(state)
  edit.items[0].text = "different"
  history.push(edit)
  assert.equal(history.current(), edit)
  assert.equal(history.back(), state)
  const withOptions = {
    id: "opts", revision: 0, status: "streaming",
    items: [{ id: "ship", type: "field", label: "Shipping", options: [{ value: "std", label: "Standard" }] }],
  }
  const optHistory = createHistoryBuffer()
  optHistory.push(withOptions)
  optHistory.push(structuredClone(withOptions))
  assert.equal(optHistory.size, 1)
  const changedOptions = {
    ...withOptions,
    items: [{ id: "ship", type: "field", label: "Shipping", options: [{ value: "std", label: "Standard" }, { value: "exp", label: "Express" }] }],
  }
  optHistory.push(changedOptions)
  assert.equal(optHistory.size, 2)
})

// Indexed tree snapshots and atomic rollback.
const leaf = (id, text = "") => ({ type: "text", id, text })
const replace = (node) => ({ op: "replace", nodeId: node.id, node })
const group = (id, ...children) => ({ type: "group", id, children })

test("path copying shares only immutable snapshots; host roots and patch payloads remain isolated", () => {
  const root = { id: "r", children: [group("g", leaf("a")), { ...leaf("b"), metadata: { tags: [1] } }] }
  const first = patchTree(root, [], { immutable: true })
  const inserted = { ...leaf("a", "new"), nested: { list: ["value"] } }
  const next = patchTree(first, [replace(inserted)], { immutable: true })
  assert.notEqual(next, first)
  assert.notEqual(next.children[0], first.children[0])
  assert.equal(next.children[1], first.children[1])
  root.children[1].metadata.tags.push(2)
  inserted.nested.list.length = 0
  assert.deepEqual(next.children[1].metadata.tags, [1])
  assert.deepEqual(next.children[0].children[0].nested.list, ["value"])
  assert.throws(() => next.children[1].metadata.tags.push(3), TypeError)
  assert.equal(first.children[0].children[0].text, "")
  const branch = patchTree(first, [{ op: "remove", nodeId: "a" }], { immutable: true })
  assert.equal(branch.children[0].children.length, 0)
  assert.equal(next.children[0].children.length, 1)
  assert.equal(patchTree(next, [], { maxNodes: 2, immutable: true }), null)
  assert.equal(patchTree(next, [], { maxDepth: 1, immutable: true }), null)
  assert.equal(patchTree(next, [], { validateNode: (node) => node.id !== "b" }), null)
  assert.equal(patchTree(next, [{ op: "remove", nodeId: "x" }]), null)
  assert.deepEqual(patchTree(next, []), next)
})

test("session rolls back multi-op overlays, shifted siblings, validators, and reentrant attempts", () => {
  const root = { id: "r", children: [group("g", leaf("a"), leaf("b")), leaf("c")] }
  let session
  const options = { maxNodes: 6, validateNode(node) {
    if (node.text === "throw") throw Error("stop")
    if (node.text === "reenter") {
      assert.equal(session.apply([{ op: "remove", nodeId: "c" }]), null)
      assert.equal(session.getNode("a").text, "")
    }
    return node.type !== "group" || node.children.length > 0
  } }
  session = createTreeSession(root, options)
  const original = session.snapshot()
  const before = structuredClone(root)
  const changed = [
    { op: "insert", parentId: "g", index: 0, node: leaf("z") },
    { op: "remove", nodeId: "b" },
    replace(group("a", leaf("b"))),
    replace(leaf("b", "now nested")),
  ]
  for (const tail of [
    { op: "remove", nodeId: "missing" },
    { op: "replace", nodeId: "a", node: leaf("other") },
    replace(group("a", leaf("c"))),
    replace(leaf("c", "throw")),
    replace(group("c", leaf("d"), leaf("e"))),
    { op: "remove", nodeId: "b" },
    replace({ ...leaf("c"), fn: () => {} }),
  ]) {
    assert.equal(session.apply([...changed, tail]), null)
    assert.equal(session.snapshot(), original)
    assert.deepEqual(session.snapshot(), before)
    assert.equal(session.getNode("b"), original.children[0].children[1])
    assert.equal(session.getNode("z"), undefined)
    assert.equal(session.size, 4)
    assert.deepEqual(root, before)
  }
  const next = session.apply([...changed, replace(leaf("c", "reenter"))])
  assert.equal(session.getNode("b").text, "now nested")
  assert.equal(session.size, 5)
  assert.equal(session.stats().commits, 1)
  assert.equal(session.stats().rejected, 7)
  for (const [id, node] of nodeMap(next, { maxNodes: 6 })) assert.equal(session.getNode(id), node)
  assert.deepEqual(root, before)
  assert.deepEqual(original, before)
})

test("10k, 50k and 100k nodes: one leaf replacement touches two index entries", () => {
  for (const count of [10_000, 50_000, 100_000]) {
    const root = { id: "r", children: Array.from({ length: count / 100 }, (_, i) =>
      group(`g${i}`, ...Array.from({ length: 99 }, (_, j) => leaf(`${i}:${j}`)))) }
    let calls = 0
    const session = createTreeSession(root, { maxNodes: count, validateNode() { calls++; return true } })
    assert.equal(session.size, count)
    assert.equal(calls, count)
    const untouched = session.getNode("g1")
    for (let i = 0; i < 200; i++) {
      assert.ok(session.apply([replace(leaf("0:0", `${i}`))]))
      assert.equal(session.getNode("g1"), untouched)
      assert.equal(session.stats().lastChangedEntries, 2)
    }
    assert.ok(calls <= count + 600)
    assert.equal(session.getNode("0:0").text, "199")
    assert.equal(root.children[0].children[0].text, "")
  }
})

test("iterative 50k-deep admission and updates avoid recursion", () => {
  const n = 50_000
  let child = leaf("end")
  for (let i = 1; i < n; i++) child = group(`g${i}`, child)
  const root = { id: "root", children: [child] }
  assert.equal(createTreeSession(root), null)
  const options = { maxNodes: n, maxDepth: n }
  const session = createTreeSession(root, options)
  assert.equal(session.size, n)
  const next = session.apply([replace(leaf("end", "new"))])
  assert.equal(session.stats().lastChangedEntries, n)
  assert.equal(nodeMap(next, options).get("end").text, "new")
  assert.equal(nodeMap(root, options).get("end").text, "")
  const writable = patchTree(root, [replace(leaf("end", "new"))], { ...options, validateNode: () => true })
  assert.equal(nodeMap(writable, options).get("end").text, "new")
  assert.equal(Object.isFrozen(writable.children[0]), false)
})

test("JSON byte counts match UTF-8 JSON, including escaping, aliases, lone surrogates and __proto__", () => {
  const shared = JSON.parse('{"__proto__":{"safe":true}}')
  const text = '"\\\n\v🦊\ud800a\udc00' + Array.from({ length: 65536 }, (_, i) => String.fromCharCode(i)).join("")
  const event = { type: "surface.started", data: { surfaceId: "s", revision: -0,
    root: { ["\n鍵"]: text, extra: [shared, shared, true, false, null, -0, 1e-9, 5e25, [], {}] } } }
  const wire = JSON.stringify(event)
  const bytes = Buffer.byteLength(wire)
  const parsed = parseSurfaceEventResult(event, { maxBytes: bytes })
  assert.equal(parsed.byteLength, bytes)
  assert.deepEqual(parsed.event, JSON.parse(wire))
  assert.notEqual(parsed.event.data.root.extra[0], parsed.event.data.root.extra[1])
  assert.equal(parseSurfaceEvent(event, { maxBytes: bytes - 1 }), null)
  assert.equal(isNodeId("a".repeat(1_000_000)), false)
  assert.equal(isNodeId("a\n"), false)
  const { proxy, revoke } = Proxy.revocable({}, {})
  revoke()
  assert.equal(parseSurfaceEvent(proxy), null)
  assert.equal(isJsonValue(proxy), false)
})

test("compact codec round trips tags, transitions and surface switches; rejects malformed frames", () => {
  const ops = [{ ...remove, transition: "none" }, { ...replace(leaf("x")), transition: "slide" },
    { op: "insert", parentId: "card", index: 0, node: leaf("y"), transition: "morph" }]
  const events = [...checkoutEvents, update(ops), ...checkoutFailedEvents]
  const wire = encodeSurfaceEventBatch(events)
  assert.ok(wire.length < JSON.stringify(events).length)
  assert.deepEqual(decodeSurfaceEventBatch(wire), events)
  assert.deepEqual(decodeSurfaceEventBatch(encodeSurfaceEventBatch([])), [])
  assert.equal(encodeSurfaceEventBatch([update([{ ...remove, transition: "bad" }])]), null)
  assert.equal(encodeSurfaceEventBatch(Array(4097).fill(finish)), null)
  for (const bad of ["x", "{}", "[2]", "[1,[2,null,0]]", '[1,[2,"s",0,1]]',
    '[1,[1,"s",0,[[2,"a","bad"]]]]', '[1,[1,"s",0,[[0,"x"]]]]',
    '[1,[2,"s",0],[1,null,0,[[3,"x"]]]]', '[1,[3,"s",0,{}]]', '[1,[0,"s",0,null]]']) {
    assert.equal(decodeSurfaceEventBatch(bad), null)
  }
})

test("ring history wraps, jumps to latest terminal revision and truncates discarded branches", () => {
  const { snapshots } = replay(checkoutEvents)
  const history = createHistoryBuffer({ maxSnapshots: 3 })
  assert.equal(history.current(), undefined)
  for (const state of snapshots) history.push(state)
  assert.equal(history.size, 3)
  assert.deepEqual(history.snapshots(), snapshots.slice(1))
  assert.equal(history.jumpToRevision(0), undefined)
  assert.equal(history.back(), snapshots[2])
  assert.equal(history.back(), snapshots[1])
  assert.equal(history.back(), undefined)
  assert.equal(history.forward(), snapshots[2])
  assert.equal(history.jumpToRevision(2), snapshots[3])
  history.back()
  const alternate = { ...snapshots[2], revision: 3 }
  history.push(alternate)
  assert.equal(history.forward(), undefined)
  assert.equal(history.jumpToRevision(2), snapshots[2])
  assert.equal(history.forward(), alternate)
  assert.equal(replay(checkoutEvents, { maxSnapshots: 1 }).snapshots.length, 1)
  assert.throws(() => replay(checkoutEvents, { maxSnapshots: 0 }), RangeError)
  const ring = createHistoryBuffer({ maxSnapshots: 10 })
  for (let i = 0; i < 100_000; i++) ring.push({ ...snapshots[0], revision: i })
  assert.equal(ring.size, 10)
  assert.equal(ring.jumpToRevision(99_989), undefined)
  assert.equal(ring.jumpToRevision(99_990).revision, 99_990)
})

test("selector only recomputes on declared item or status changes", () => {
  const { snapshots } = replay(checkoutEvents)
  let calls = 0
  const price = createSelector((s) => { calls++; return s.items[1].text }, ["price"])
  assert.notEqual(price(snapshots[0]), price(snapshots[1]))
  price(snapshots[1]); price(snapshots[2])
  assert.equal(calls, 2)
  price(snapshots[3])
  assert.equal(calls, 3)
  const revision = createSelector((s) => s.revision)
  assert.equal(revision(snapshots[1]), 1)
  assert.equal(revision(snapshots[2]), 2)
})

test("transition hints, polite announcements, draft clears and skipped keyed revisions", () => {
  const { root, doc } = createSyntheticDom()
  const region = doc.createElement("div")
  announce(region, "<b>Price changed</b>")
  assert.equal(region.getAttribute("aria-live"), "polite")
  assert.equal(region.textContent, "<b>Price changed</b>")
  const drafts = new Map([["delivery-note", "private"]])
  const start = apply(undefined, checkoutEvents[0])
  renderKeyed(root, start, { drafts })
  const first = root.children[0]
  first.setAttribute = () => { throw Error("unchanged heading was rewritten") }
  const input = root.queryByNodeId("delivery-note").children[1]
  input.focus()
  drafts.clear()
  const event = structuredClone(checkoutEvents[1])
  event.data.patch[0].transition = "fade"
  event.data.patch[0].node.transition = "slide"
  const next = apply(start, event)
  renderKeyed(root, next, { drafts })
  assert.equal(root.children[1].getAttribute("data-transition"), "fade")
  assert.equal(input.value, "private")
  input.blur()
  const noHint = structuredClone(checkoutEvents[1])
  Object.assign(noHint.data, { baseRevision: 1, nextRevision: 2 })
  renderKeyed(root, apply(next, noHint), { drafts })
  assert.equal(input.value, "")
  assert.equal(root.children[1].getAttribute("data-transition"), null)
  event.data.patch[0].node.transition = "unsafe"
  assert.throws(() => apply(start, event), { code: "invalid_item" })
  const other = createSyntheticDom().root
  renderKeyed(other, start)
  renderKeyed(other, apply(next, noHint))
  assert.equal(other.children[1].textContent, next.items[1].text)
})

test("100,000 focused mount/unmount cycles release every input and button handler", () => {
  const { root, doc } = createSyntheticDom()
  const { snapshots, final } = replay(checkoutEvents)
  const opts = { onSelect: () => {}, onDraft: () => {}, drafts: new Map() }
  const empty = { ...final, items: [] }
  for (let i = 0; i < 100_000; i++) {
    renderKeyed(root, snapshots[0], opts)
    const input = root.children[2].children[1]
    assert.equal(input.listenerCount("input"), 1)
    input.focus()
    input.value = "edited"
    input.dispatchEvent("input")
    renderKeyed(root, snapshots[1], opts)
    assert.equal(doc.activeElement, input)
    assert.equal(input.value, "edited")
    renderKeyed(root, final, opts)
    const button = root.children.at(-1)
    assert.equal(typeof button.onclick, "function")
    if (i % 2 === 0) disposeKeyed(root)
    renderKeyed(root, empty)
    assert.equal(input.listenerCount("input"), 0)
    assert.equal(button.onclick, null)
    input.value = "stale"
    input.dispatchEvent("input")
    assert.equal(opts.drafts.get("delivery-note"), "edited")
  }
})

test("1,000 simultaneous surfaces never share drafts or sessions", () => {
  const scope = createDraftScope()
  const sessions = Array.from({ length: 1000 }, (_, i) => {
    const id = `surface:${i}`
    scope.forSurface(id).set("note", String(i))
    return createTreeSession({ id, children: [leaf("price")] })
  })
  for (let i = 0; i < sessions.length; i++) {
    const session = sessions[i]
    const id = session.snapshot().id
    assert.equal(scope.forSurface(id).get("note"), String(i))
    assert.ok(session.apply([replace(leaf("price", `${i}`))]))
    scope.clear(id)
    assert.equal(scope.forSurface(id).size, 0)
  }
  sessions.forEach((session, i) => assert.equal(session.getNode("price").text, `${i}`))
})

test("admission bounds alias expansion and protects the index before invoking validators", () => {
  let shared = { ok: true }
  for (let i = 0; i < 45; i++) shared = [shared, shared]
  assert.ok(isJsonValue(shared))
  const ev = { type: "surface.started", data: { surfaceId: "s", revision: 0, root: { shared } } }
  assert.equal(parseSurfaceEventResult(ev, { maxBytes: 2048 }).code, "event_too_large")
  const root = { id: "r", children: [group("g", leaf("a"))] }
  const session = createTreeSession(root, { validateNode(node) {
    if (node.children) assert.throws(() => { node.children[0].id = "renamed" }, TypeError)
    return true
  } })
  let reads = 0
  assert.equal(session.apply([{ op: "replace", get nodeId() { return reads++ ? "b" : "a" }, node: leaf("b") }]), null)
  assert.deepEqual(session.snapshot(), root)
  assert.equal(session.getNode("a").id, "a")
  assert.equal(session.getNode("b"), undefined)
  assert.equal(session.apply([replace(group("g", leaf("c")))]).children[0].children[0].id, "c")
})

test("external removal and fallback re-render detach stale handlers", () => {
  const { root, doc } = createSyntheticDom()
  const { snapshots, final } = replay(checkoutEvents)
  renderKeyed(root, snapshots[0])
  const input = root.children[2].children[1]
  root.replaceChildren(...root.children.map(() => doc.createElement("p")))
  renderKeyed(root, snapshots[1])
  assert.equal(input.listenerCount("input"), 0)
  const fallback = { ownerDocument: doc, replaceChildren(...nodes) { this.nodes = nodes } }
  renderKeyed(fallback, final, { onSelect() {} })
  const old = fallback.nodes
  renderKeyed(fallback, snapshots[0])
  assert.equal(old.at(-1).onclick, null)
  assert.equal(old[3].children[1].listenerCount("input"), 0)
  disposeKeyed(fallback)
  assert.equal(fallback.nodes[2].children[1].listenerCount("input"), 0)
})

test("default patchTree retains writable, detached legacy output, including when fed an immutable snapshot", () => {
  const root = { id: "root", children: [group("g", { ...leaf("a", "hi"), meta: { tags: ["tag"] } })] }
  const frozen = patchTree(root, [], { immutable: true })
  for (const input of [root, frozen]) {
    const copy = patchTree(input, [])
    copy.children[0].children[0].text = "edited"
    copy.children[0].children[0].meta.tags.push("two")
    copy.children[0].children.push(leaf("b"))
    copy.children[0].type = "section"
    copy.id = "changed"
    const node = { ...leaf("c"), meta: [1] }
    const inserted = patchTree(input, [{ op: "insert", parentId: "g", index: 0, node }])
    inserted.children[0].children[0].meta.push(2)
    inserted.children[0].children.length = 0
    inserted.children.pop()
    assert.deepEqual(node.meta, [1])
    assert.equal(input.children[0].children[0].text, "hi")
    assert.deepEqual(input.children[0].children[0].meta.tags, ["tag"])
    assert.deepEqual(root, frozen)
  }
})

test("writable item edits cannot leave stale IDs, duplicates, content or button gating in a cached layout", () => {
  const { root } = createSyntheticDom()
  const make = () => apply(undefined, { type: "surface.started", data: {
    surfaceId: "card", revision: 0, root: { children: [leaf("a"), leaf("b")] },
  } })
  const first = make()
  renderKeyed(root, first)
  first.items[0].id = "c"
  assert.throws(() => apply(first, update([replace(leaf("a"))])), { code: "unknown_node" })
  const second = apply(first, update([replace(leaf("c", "second"))]))
  renderKeyed(root, second)
  assert.equal(root.queryByNodeId("a"), undefined)
  assert.equal(root.queryByNodeId("c").textContent, "second")
  second.items[0].id = "b"
  assert.throws(() => apply(second, update([replace(leaf("b"))], 1)), { code: "duplicate_id" })
  const original = make()
  renderKeyed(root, original)
  original.items[0].text = "local edit"
  const next = apply(original, update([replace(leaf("b", "remote"))]))
  renderKeyed(root, next)
  assert.equal(root.children[0].textContent, "local edit")
  const last = apply(next, update([replace(leaf("b", "remote2"))], 1))
  last.items[0].type = "button"
  renderKeyed(root, last)
  assert.equal(root.children[0].tagName, "BUTTON")
  assert.equal(root.children[0].disabled, true)
})

test("tree admission ignores symbols and preserves own __proto__ data without aliasing", () => {
  const key = Symbol("metadata"), hidden = Symbol("getter")
  const meta = { n: 1 }
  const node = { ...leaf("a"), [key]: meta, ["__proto__"]: meta, get [hidden]() { throw Error("unexpected read") } }
  const root = { id: "r", children: [node], [key]: meta }
  const insert = { op: "insert", parentId: "r", index: 1, node: { ...leaf("b"), [key]: meta } }
  const session = createTreeSession(root)
  const outputs = [session.apply([insert]), patchTree(root, [insert]), patchTree(root, [insert], { immutable: true })]
  meta.n = 2
  for (const tree of outputs) {
    for (const item of [tree, ...tree.children]) assert.deepEqual(Object.getOwnPropertySymbols(item), [])
    assert.equal(Object.getPrototypeOf(tree.children[0]), Object.prototype)
    assert.deepEqual(tree.children[0].__proto__, { n: 1 })
  }
  assert.equal(session.getNode("a")[key], undefined)
  const nested = { value: 1 }
  let reads = 0
  const custom = { id: "a", type: "custom", get text() { reads++; return nested } }
  const snapshot = patchTree({ id: "r", children: [custom] }, [], { immutable: true })
  assert.equal(reads, 1)
  nested.value = 2
  assert.deepEqual(snapshot.children[0].text, { value: 1 })
  assert.ok(Object.isFrozen(snapshot.children[0].text))
})

test("writable custom validation cannot corrupt the live index or retain result references", () => {
  const root = { id: "r", children: [leaf("a"), leaf("b")] }
  const invalid = { validateNode(node) { if (node.id === "a") node.id = "b"; return true } }
  assert.equal(patchTree(root, [], invalid), null)
  const empty = { id: "r", children: [] }
  assert.equal(patchTree(empty, [{ op: "insert", parentId: "r", index: 0, node: root.children[0] }], invalid), null)
  const parent = { id: "r", children: [group("g", leaf("a"))] }
  assert.equal(patchTree(parent, [replace(leaf("a", "new"))], { validateNode(node) {
    if (node.children?.[0]?.text === "new") node.children[0].id = "g"
    return true
  } }), null)
  let retained
  const next = patchTree(root, [replace(leaf("a", "new"))], { validateNode(node) { retained = node; return true } })
  assert.notEqual(next.children[0], retained)
  next.children[0].text = "editable"
  assert.equal(next.children[0].text, "editable")
  assert.deepEqual(root.children, [leaf("a"), leaf("b")])
})

test("default node and depth ceilings admit the boundary, not one more", () => {
  assert.equal(GENUI_TREE_MAX_DEPTH, 64)
  assert.equal(GENUI_STREAM_MAX_DEPTH, 64)
  assert.equal(GENUI_TREE_MAX_NODES, 10_000)
  let chain = leaf("end")
  for (let i = 1; i < 64; i++) chain = group(`g${i}`, chain)
  const deep = { id: "card", children: [chain] }
  const wide = { id: "card", children: Array.from({ length: 10_000 }, (_, i) => leaf(`n${i}`)) }
  for (const fn of [nodeMap, createTreeSession, root => patchTree(root, [])]) {
    assert.ok(fn(deep))
    assert.equal(fn({ ...deep, children: [group("extra", chain)] }), null)
    assert.ok(fn(wide))
    assert.equal(fn({ ...wide, children: [...wide.children, leaf("extra")] }), null)
  }
  let root = { value: true }
  for (let depth = 3; depth < 64; depth++) root = { nested: root }
  const event = { ...start, data: { ...start.data, root } }
  assert.ok(parseSurfaceEvent(event))
  assert.equal(parseSurfaceEvent({ ...event, data: { ...event.data, root: { nested: root } } }), null)

  const drop = { op: "remove", nodeId: "n0" }
  const add = { op: "insert", parentId: "card", index: 0, node: leaf("new") }
  const session = createTreeSession(wide)
  const original = session.snapshot()
  assert.equal(session.apply([add, drop]), null)
  assert.equal(session.snapshot(), original)
  assert.equal(patchTree(wide, [add, drop]), null)
  const next = session.apply([drop, add])
  assert.equal(next.children[0].id, "new")
  assert.deepEqual(patchTree(wide, [drop, add]), next)
  assert.deepEqual(wide, original)
})

test("writable chains re-admit every node after host edits, limits changes and reentry", () => {
  const source = { id: "r", children: [group("g", leaf("a")), leaf("b")] }
  const copy = () => patchTree(source, [])
  const edited = copy()
  edited.children[0].children[0].id = "c"
  edited.children.reverse()
  edited.children[1].children.push(edited.children.shift())
  const changed = patchTree(edited, [replace(leaf("b", "nested")),
    { op: "insert", parentId: "g", index: 0, node: leaf("a") }])
  assert.deepEqual(changed.children, [group("g", leaf("a"), leaf("c"), leaf("b", "nested"))])
  assert.notEqual(changed.children[0], edited.children[0])
  assert.equal(patchTree(changed, [], { maxDepth: 1 }), null)
  const duplicate = copy()
  duplicate.children[1].id = "a"
  assert.equal(patchTree(duplicate, []), null)
  const removed = copy()
  removed.children.length = 0
  assert.equal(patchTree(removed, [replace(leaf("b"))]), null)
  assert.equal(patchTree(copy(), [], { maxNodes: 2 }), null)
  assert.equal(patchTree(copy(), [], { validateNode: node => node.id !== "a" }), null)
  const input = copy()
  let inner, busy = false
  Object.defineProperty(input.children[1], "text", { enumerable: true, get() {
    if (!busy) {
      busy = true
      inner = patchTree(input, [replace(leaf("b", "inner"))])
    }
    return "outer"
  } })
  const outer = patchTree(input, [replace(leaf("a", "updated"))])
  assert.equal(inner.children[1].text, "inner")
  assert.equal(outer.children[1].text, "outer")
  assert.equal(outer.children[0].children[0].text, "updated")
  assert.deepEqual(inner.children[0], source.children[0])
})

test("single splices update sibling positions without modifying old snapshots or failed batches", () => {
  const root = { id: "r", children: [group("g", leaf("a"), leaf("b"), leaf("c"))] }
  const session = createTreeSession(root)
  const initial = session.snapshot()
  const add = { op: "insert", parentId: "g", index: 0, node: leaf("new") }
  const afterAdd = session.apply([add])
  assert.equal(session.stats().lastChangedEntries, 5)
  assert.equal(session.apply([add]), null)
  assert.equal(session.snapshot(), afterAdd)
  assert.equal(session.apply([replace(leaf("b", "edited"))]).children[0].children[2].text, "edited")
  const afterRemove = session.apply([{ op: "remove", nodeId: "a" }])
  assert.equal(session.stats().lastChangedEntries, 4)
  assert.equal(session.apply([replace(leaf("c", "last"))]).children[0].children[2].text, "last")
  assert.deepEqual(afterRemove.children[0].children, [leaf("new"), leaf("b", "edited"), leaf("c")])
  assert.deepEqual(afterAdd.children[0].children, [leaf("new"), ...root.children[0].children])
  assert.deepEqual(initial, root)
})

test("default item and op ceilings apply during the batch, not just to its net change", () => {
  assert.equal(GENUI_MAX_ITEMS, 128)
  assert.equal(GENUI_STREAM_MAX_PATCHES, 256)
  const children = Array.from({ length: 128 }, (_, i) => leaf(`n${i}`))
  const initial = list => apply(undefined, { ...start, data: { ...start.data, root: { children: list } } })
  const full = initial(children)
  assert.throws(() => initial([...children, leaf("extra")]), { code: "too_many_items" })
  const drop = { op: "remove", nodeId: "n0" }
  const add = { op: "insert", parentId: "card", index: 0, node: leaf("new") }
  assert.throws(() => apply(full, update([add, drop])), { code: "too_many_items" })
  assert.equal(apply(full, update([drop, add])).items[0].id, "new")
  const ops = Array.from({ length: 256 }, (_, i) => replace(leaf("n0", `${i}`)))
  const tooMany = [...ops, drop]
  assert.equal(apply(full, update(ops)).items[0].text, "255")
  assert.throws(() => apply(full, update(tooMany)), { code: "invalid_event" })
  const tree = { id: "card", children }
  const session = createTreeSession(tree)
  for (const run of [patches => patchTree(tree, patches), session.apply]) {
    assert.equal(run(tooMany), null)
    assert.equal(run(ops).children[0].text, "255")
  }
  assert.deepEqual(full.items, children)
})

test("UTF-8 event and compact batch budgets accept exactly the limit and reject one extra byte or row", () => {
  assert.equal(GENUI_STREAM_MAX_EVENT_BYTES, 512 * 1024)
  assert.equal(GENUI_BATCH_MAX_BYTES, 4 * 1024 * 1024)
  assert.equal(GENUI_BATCH_MAX_EVENTS, 4096)
  const event = { ...start, data: { ...start.data, root: { text: "界" } } }
  event.data.root.text += "x".repeat(GENUI_STREAM_MAX_EVENT_BYTES - Buffer.byteLength(JSON.stringify(event)))
  assert.equal(parseSurfaceEventResult(event).byteLength, GENUI_STREAM_MAX_EVENT_BYTES)
  event.data.root.text += "x"
  assert.equal(parseSurfaceEventResult(event).code, "event_too_large")
  assert.ok(parseSurfaceEvent(finish, { wireBytes: GENUI_STREAM_MAX_EVENT_BYTES }))
  assert.equal(parseSurfaceEvent(finish, { wireBytes: GENUI_STREAM_MAX_EVENT_BYTES + 1 }), null)
  const rows = Array(4096).fill(finish)
  const encoded = encodeSurfaceEventBatch(rows)
  assert.equal(decodeSurfaceEventBatch(encoded).length, 4096)
  assert.equal(encodeSurfaceEventBatch([...rows, finish]), null)
  assert.equal(decodeSurfaceEventBatch(encoded.slice(0, -1) + ",[2,null,0]]"), null)
  const events = Array.from({ length: 9 }, () => ({ ...start, data: { ...start.data, root: { text: "界" } } }))
  const padding = GENUI_BATCH_MAX_BYTES - Buffer.byteLength(encodeSurfaceEventBatch(events))
  events.forEach(({ data }, i) => { data.root.text += "x".repeat(Math.floor(padding / 9) + Number(i < padding % 9)) })
  const frame = encodeSurfaceEventBatch(events)
  assert.equal(Buffer.byteLength(frame), GENUI_BATCH_MAX_BYTES)
  assert.deepEqual(decodeSurfaceEventBatch(frame), events)
  assert.equal(decodeSurfaceEventBatch(frame + " "), null)
  events[0].data.root.text += "x"
  assert.equal(encodeSurfaceEventBatch(events), null)
})

test("mid-stream faults do not commit a prefix, corrupt the index, or advance the revision", () => {
  const first = update([replace(leaf("rain", "updated"))])
  const previous = apply(state, first)
  const before = structuredClone(previous)
  const invalid = [remove, replace(leaf("missing")), replace(leaf("title"))]
  assert.throws(() => apply(previous, update(invalid, 1)), { code: "unknown_node" })
  assert.throws(() => apply(previous, start), { code: "invalid_start" })
  assert.throws(() => apply(previous, first), { code: "stale_revision" })
  assert.throws(() => apply(previous, finish), { code: "stale_revision" })
  for (const version of [0, 2, "1", null]) {
    const frame = JSON.parse(encodeSurfaceEventBatch([start, first]))
    frame[0] = version
    assert.equal(decodeSurfaceEventBatch(JSON.stringify(frame)), null)
  }
  const terminal = { ...finish, data: { ...finish.data, revision: 1 } }
  const completed = apply(previous, terminal)
  assert.throws(() => apply(completed, terminal), { code: "inactive_surface" })
  const root = { id: "card", children: previous.items }
  const session = createTreeSession(root)
  const initial = session.snapshot()
  assert.equal(session.apply(invalid), null)
  assert.equal(session.snapshot(), initial)
  assert.equal(session.getNode("rain"), initial.children[1])
  assert.equal(session.stats().commits, 0)
  assert.equal(patchTree(root, invalid), null)
  assert.equal(patchTree(root, invalid, { immutable: true }), null)
  assert.deepEqual(session.apply([remove]).children, apply(previous, update([remove], 1)).items)
  assert.deepEqual(previous, before)
  assert.deepEqual(initial.children, before.items)
})
