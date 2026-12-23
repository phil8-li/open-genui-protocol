# Open GenUI Protocol

Open GenUI Protocol is an MIT-licensed TypeScript library that turns streaming JSON events into interactive browser UI. In the Studio headphones checkout, the keyed renderer updates the price without replacing the Promo code field someone is typing in.

[Interactive demo](https://phil8-li.github.io/open-genui-protocol/) · [Setup guide](https://phil8-li.github.io/open-genui-protocol/setup.md) · [Compare approaches](https://phil8-li.github.io/open-genui-protocol/compare/) · [Agent index](https://phil8-li.github.io/open-genui-protocol/llms.txt)

[![Tests](https://github.com/phil8-li/open-genui-protocol/actions/workflows/test.yml/badge.svg)](https://github.com/phil8-li/open-genui-protocol/actions/workflows/test.yml) · [MIT License](LICENSE)

## Who is it for?

Use it if you build forms, checkout cards or agent interfaces that change while people interact with them. Validate event envelopes, apply a batch of patches together, replay revisions after a reconnect, and render the result as keyed DOM nodes or plain text. Buttons stay disabled while a surface streams or after it fails. Your application still owns the transport, draft lifetime and authorization for every action.

## Quickstart

Use Node.js 22 or newer (CI verifies on Node.js 24) and npm.

```sh
git clone https://github.com/phil8-li/open-genui-protocol.git
cd open-genui-protocol
npm ci
npm run typecheck
npm test
```

Run `node example.mjs` to print a completed forecast card. Run `node site/serve.mjs` to preview the project site at the address it prints.

For the original interactive demos, run `python3 -m http.server 8080 --bind 127.0.0.1` (or any static file server) and visit:

- `http://127.0.0.1:8080/` — minimal forecast card where the action activates on completion.
- `http://127.0.0.1:8080/replay.html` — self-contained replay & keyed-draft viewer (live price update while editing a field, plain-text fallback, failure branch, and reconnect parity check).

## Public entry points

The package ships three ESM entry points with TypeScript declarations:

| Entry point | Purpose | Key exports |
| --- | --- | --- |
| `@phil8-li/open-genui-protocol` (`.`) | State reducer, keyed DOM renderer, plain-text fallback, replay, conflict policy, observability | `apply`, `replay`, `render`, `renderKeyed`, `renderText`, `createDraftScope`, `disposeKeyed`, `announce`, `createHistoryBuffer`, `createSelector`, `createSurfaceObserver`, `classifyResyncReason`, `createTreeSession`, `SurfaceError`, `GENUI_MAX_ITEMS`, `GENUI_MAX_OPTIONS`, plus all `./events` exports |
| `@phil8-li/open-genui-protocol/events` | Pure envelope, size, depth, ID, and JSON validation (no DOM) | `parseSurfaceEvent`, `parseSurfaceEventResult`, `isSurfaceEventType`, `isNodeId`, `isJsonValue`, `encodeSurfaceEventBatch`, `decodeSurfaceEventBatch`, `GENUI_STREAM_MAX_EVENT_BYTES`, `GENUI_STREAM_MAX_PATCHES`, `GENUI_STREAM_MAX_DEPTH` |
| `@phil8-li/open-genui-protocol/tree` | Immutable nested tree indexing, atomic patching, subscriptions, and session stats | `nodeMap`, `patchTree`, `createTreeSession`, `GENUI_TREE_MAX_DEPTH`, `GENUI_TREE_MAX_NODES` |

## Inputs and outputs

### Events (`./events`)

- **Input**: Raw event object (`surface.started`, `surface.updated`, `surface.completed`, `surface.failed`) plus optional `{ maxBytes?, maxDepth?, wireBytes? }`.
- **Size & safety checks**:
  - Pass raw frame byte length in `wireBytes` so oversized wire payloads are rejected before parsing or mutation (default limit: `GENUI_STREAM_MAX_EVENT_BYTES` = 512 KiB).
  - Non-JSON values (`NaN`, `Infinity`, `undefined` properties, sparse arrays, functions, symbols, non-plain objects, accessors/getters, non-enumerable properties, cyclic references) and structures deeper than `maxDepth` (default 64) are rejected across the entire event before serialization.
  - Unknown top-level envelope keys (anything other than `type` and `data`) are rejected.
  - `surface.updated` requires `nextRevision === baseRevision + 1` and `1..256` (`GENUI_STREAM_MAX_PATCHES`) valid operations.
  - Identifiers (`surfaceId`, `parentId`, `nodeId`, item `id`, `error.code`) are validated with the shared `isNodeId` rule (`/^[A-Za-z0-9_-][A-Za-z0-9:_-]{0,127}$/`), preserving legacy leading `_`/`-` IDs as well as colon-scoped IDs.
- **Output**: `parseSurfaceEvent` returns a detached `SurfaceEvent | null`. `parseSurfaceEventResult` returns `{ ok: true, event, byteLength }` or `{ ok: false, code: "event_too_large" | "invalid_event", message }`.

#### Optional compact JSON frames

`encodeSurfaceEventBatch(events)` returns a versioned JSON **string**; `decodeSurfaceEventBatch(wire)` returns detached, validated events. Invalid events or frames return `null`, not a partial batch. Empty batches are supported. This opt-in codec does not change ordinary JSON events, order frames or enforce surface sequencing: run decoded events through `apply` or `replay`. Hosts must bound incoming transport bytes first. A compact frame is limited to 4 MiB and 4,096 events; default per-event limits still apply after expansion.

Version 1 starts with `[1, ...rows]`. Each row is `[tag, surfaceId, revision, payload?]`; `null` repeats the previous surface ID. Tags 0/1/2/3 mean start/update/complete/fail. Updates carry the base revision and an array of `[0, nodeId, node]`, `[1, parentId, index, node]` or `[2, nodeId]` tuples, optionally ending in a transition. Other payloads are the root, no payload or the error respectively.

### Flat surface state, keyed rendering, and replay (`.`)

```js
import { apply, createDraftScope, renderKeyed, renderText, replay } from "@phil8-li/open-genui-protocol"
import { checkoutEvents } from "./fixtures/checkout-replay.mjs"

const root = document.querySelector("main")
const draftScopes = createDraftScope()
const actionKeys = new Set() // optional: keep across all renders and reconnects in this session
const { snapshots, final } = replay(checkoutEvents)

for (const state of snapshots) {
  const drafts = draftScopes.forSurface(state.id)
  renderKeyed(root, state, {
    drafts, actionKeys,
    onDraft: (nodeId, value) => console.log("draft", nodeId, value),
    onSelect: (actionId) => {
      // Host validates and authorizes actions before executing side effects.
      console.log("selected", actionId, drafts.get("delivery-note"))
    },
  })
}

console.log(renderText(final, { drafts: draftScopes.forSurface(final.id) }))
```

- **Supported item types**: `heading`, `text`, `button`, and `field` (`{ id, type: "field", label, value?, placeholder?, options? }`), up to `GENUI_MAX_ITEMS` (128) items per surface, `GENUI_MAX_OPTIONS` (128) selectable options per field, and 4096 characters per text/field string. When `options` (`readonly { value, label, disabled? }[]`) is supplied on a `field`, `renderKeyed` reconciles a keyed `<select>` and `<option>` list in place and `renderText` uses the same selection resolver.
- **Keyed DOM reconciliation, focus-anchored sorting & IME protection**: `renderKeyed(root, state, options)` (and `render(root, state, onSelect)` on standard DOM nodes) matches children by `(data-surface-id, data-node-id, data-node-type)` in place without calling `replaceChildren`. Reordering siblings anchors the focused or IME-composing element (including Shadow DOM via `getRootNode().activeElement`) so it is never passed to `insertBefore`, preserving `activeElement`, `selectionStart`/`selectionEnd`/`selectionDirection`, and active CJK/accented IME composition (`compositionstart`/`compositionupdate`/`compositionend`) across both Chromium and Firefox/WebKit event orders. Unedited focused fields synchronize deferred server values cleanly on `blur`. Unchanged DOM nodes receive zero attribute or text mutations.
- **Action gating & failure display**: Action buttons stay `disabled` with `onclick = null` while `status === "streaming"` and after `status === "failed"`. On `surface.failed`, `State.error` retains `{ code, message }` and `renderKeyed` renders an accessible `<div role="alert">`.
- **Optional single-fire actions**: Pass the same host-owned `actionKeys: Set<string>` to each `renderKeyed` call. Each completed `(surfaceId, buttonId)` is claimed before `onSelect`, even if the callback throws or reenters. The key is `JSON.stringify([surfaceId, buttonId])`; the guard survives remounts and replay as long as you retain the set. Discard the set at session end. Without it, `renderKeyed` and the `render` convenience wrapper continue delivering every eligible click.
- **Plain-text & unknown-node fallback**: `renderText(state, options?)` renders a complete text representation without a DOM. Unknown item types passed to `renderKeyed`, `render`, or `renderText` degrade to plain text via `textContent` (never `innerHTML`) instead of throwing.
- **Replay, reconnect & conflict policies**: `replay(events, { initialState?, maxSnapshots?, conflictPolicy?, checkpoint?, onConflict?, observer?, immutable?, maxBytes?, maxDepth?, wireBytes? })` returns `{ snapshots, final, checkpoint? }`. Reconnecting from any snapshot `k` and replaying `events.slice(k + 1)` with `{ initialState: snapshots[k] }` yields a `deepEqual` final state.
  - `conflictPolicy: "strict"` (default): throws `SurfaceError` on any stale revision, forward gap, or invalid batch.
  - `conflictPolicy: "drop-stale"`: silently drops already-applied past revisions/duplicate terminals while still throwing on forward gaps (`baseRevision > state.revision`).
  - `conflictPolicy: "resync"`: drops stale duplicates, holds the last valid snapshot across forward gaps or rejected batches (recording `checkpoint: { resyncRequired, resyncReason }`), and recovers seamlessly when a fresh `surface.started` snapshot arrives. Pass `checkpoint` when reconnecting mid-gap to preserve the resync barrier.
- **Observability & immutable flat mode**: Pass `observer: createSurfaceObserver()` (or `onMetrics` on `renderKeyed`) to observe `changedNodes`, `rerenderedNodes`, `untouchedNodes`, `rejectionCategory`, `resyncReason`, `eventIndex`, focus/selection/IME preservation, and active listener counts, with `observer.subscribe(fn)` returning an `unsubscribe()` cleanup handle. Opt into `{ immutable: true }` on `apply`/`replay` to freeze snapshots and enable O(1) delta verification.

#### Streaming, transitions and bounded history

- Treat `State` and its items as immutable. Replacements verify the bounded item IDs once per batch before sharing the index, copy the item array and record changed positions. Legacy writable item edits invalidate stale layouts and rendered values. Consecutive same-layout renders check child identity and synchronize unfocused fields with host drafts without rewriting unchanged controls. Structural changes, skipped revisions and callback changes can fall back to full reconciliation. `disposeKeyed(root)` releases input and button handlers without removing the markup. Call it before the host removes or repurposes the root. The renderer cleans up removed children itself.
- Any item or patch may specify `transition: "none" | "fade" | "slide" | "morph"`. An insert/replace hint overrides the item's hint and becomes `data-transition`; omission on the next replacement removes it. A remove has no remaining DOM element; the host may act on that hint before rendering. The protocol does not run animations. `announce(region, message)` sets `aria-live="polite"`, `aria-atomic="true"` and plain text on a persistent host-owned sibling. Initialize it with `""` before announcements; failures still use `role="alert"`.
- `createSelector(fn)` reuses the last result on the same state. Supply a second argument listing **all** item IDs the pure selector depends on for cross-revision memoization. It also invalidates on surface, status or error changes. Do not opt into item-based reuse if the selector reads revision, order or other undisclosed inputs.
- `replay(events, { maxSnapshots: 32 })` retains only the latest 32 snapshots in chronological order; by default it returns all snapshots. Specify a positive safe integer or get `RangeError`. An initial state is not counted. Use the event offset, not a truncated array index, to resume.

```js
import { createHistoryBuffer, createSelector, replay } from "@phil8-li/open-genui-protocol"
import { checkoutEvents } from "./fixtures/checkout-replay.mjs"

const history = createHistoryBuffer({ maxSnapshots: 32 }) // default 128
const price = createSelector(s => s.items.find(i => i.id === "price"), ["price"])
for (const snapshot of replay(checkoutEvents).snapshots) history.push(snapshot)
console.log(price(history.current()))
history.back()              // preceding event, even at the same revision
history.forward()
history.jumpToRevision(1)   // latest matching event, or undefined if absent
```

Navigation and `size` are O(1); `snapshots()` copies the retained timeline. Normal appends are O(1); pushing after undo drops the abandoned future. Repeating the current streaming revision with the same items is a no-op (a bounded item comparison), preserving forward history. A changed item or terminal event at that revision still gets a separate entry. Push one surface in nondecreasing revision order or get `RangeError`.

### Nested tree patching (`./tree`)

- `nodeMap(root, { maxDepth?, maxNodes?, validateNode? })` iteratively validates and indexes a tree without recursion (returns `Map<string, N> | null`).
- `patchTree(root, patches, { maxDepth?, maxNodes?, maxPatches?, validateNode?, immutable? })` admits and detaches a mutable root even for empty batches. Invalid roots, duplicate IDs, bad positions, replacement ID changes, exceeded limits, schema failures and uncloneable payloads return `null` without changing the input. By default the result remains detached and **writable**, which costs O(N) on each call, including when passed a frozen snapshot. As with `structuredClone`, symbol keys are ignored. Schema hooks must be pure: they receive frozen node structures. With a writable result and a custom hook, a final detached copy isolates hook-held references without rebuilding the index.
- Opt into `patchTree(root, patches, { immutable: true })` for frozen JSON snapshots that safely share unchanged branches. Pass the option on every call. A linear chain of these snapshots transfers its index; older branches, changed limits and custom validators trigger fresh admission.
- `createTreeSession(root, options?)` (also exported from `.`) returns `null` on invalid input. Keep a session for repeated updates with a pure node-schema hook. Use plain data for node metadata: mutable built-ins such as `Date` and `Map` cannot be frozen safely, so use the writable default `patchTree` instead for those values. Validate host schema and payload sizes before admission. Defaults: 64 levels, 10,000 non-root nodes, 256 operations per batch.

```js
import { createTreeSession } from "@phil8-li/open-genui-protocol/tree"

const root = { id: "order", children: [{ id: "price", type: "text", text: "$5" }] }
const session = createTreeSession(root, { maxNodes: 50_000 })
if (!session) throw Error("Invalid root")
const prior = session.snapshot()
const next = session.apply([{ op: "replace", nodeId: "price",
  node: { id: "price", type: "text", text: "$6" } }])
if (!next) console.assert(session.snapshot() === prior) // atomic rollback
console.log(session.getNode("price"), session.size, session.stats())
```

**Limits apply during a batch.** Both `apply` (128 items) and `patchTree` / sessions (default 10,000 nodes excluding the root) enforce capacity after each operation. At capacity, remove before inserting, or replace in place. Inserting first fails even when a later removal would restore the count: atomic commit does not permit temporary over-allocation. A group schema check on a changed ancestor can still wait for the final batch state.

Admission is iterative O(N) for fixed-size node data, using indexed traversal on dense plain arrays and rejecting shared-memory payloads (`SharedArrayBuffer` and views). Lookup and snapshot retrieval are O(1). Single-leaf replacements use an allocation-lean path copy and preserve the immutable index cache across rejected batches; copying each ancestor's child array still costs its width. `stats()` reports `size`, `commits`, `rejected`, `lastChangedEntries`, `lastChangedNodes`, `totalChangedNodes`, `lastRejectionCategory`, `rejectionsByCategory`, `lastResyncReason`, and `subscriberCount`. Call `session.subscribe(listener)` to receive commit/rejection events and invoke the returned `unsubscribe()` function to detach cleanly. The session retains no undo history.

```js
import { createSurfaceObserver, replay } from "@phil8-li/open-genui-protocol"
import { checkoutConflictEvents } from "./fixtures/checkout-replay.mjs"

const observer = createSurfaceObserver()
const unsubscribe = observer.subscribe((entry) => {
  if (entry.type === "apply" && entry.diagnostic.resyncReason) {
    console.log("resync:", entry.diagnostic.outcome, entry.diagnostic.resyncReason, "at event", entry.diagnostic.eventIndex)
  }
})
const { final, checkpoint } = replay(checkoutConflictEvents, {
  conflictPolicy: "resync",
  observer,
})
unsubscribe()
console.log(final.status, checkpoint, observer.stats())
```

See [testing](docs/TESTING.md) for the reproducible 10,000-node comparison and [handoff](docs/HANDOFF.md) for measured results and limitations.

## Errors and caller recovery

`apply` and `replay` throw `SurfaceError` (which extends `Error` with a stable `.code` string) and never mutate the previous `State`:

| `SurfaceError.code` | Cause | Recommended caller recovery |
| --- | --- | --- |
| `event_too_large` | `wireBytes > maxBytes` or serialized event exceeds `maxBytes`. | Drop the frame before parsing; surface a size-limit error or request a smaller server snapshot. |
| `invalid_event` | Malformed envelope, non-JSON values (`NaN`, `undefined`, non-plain objects, cycles), depth > `maxDepth`, or > 256 patches. | Quarantine/log the bad frame; do not advance revision; request a fresh snapshot if stream integrity is lost. |
| `invalid_start` | `surface.started` arrived on an existing surface or with an invalid `root`. | Start a new surface container or reset state before accepting a fresh `surface.started`. |
| `invalid_item` | Item violates allowed schema, ID syntax, or string length limits. | Reject the event, keep previous `State` rendered, and fall back to plain text (`renderText`) if needed. |
| `inactive_surface` | Event targeted an unknown `surfaceId` or a surface already `completed` / `failed`. | Ignore stale traffic for closed surfaces or route to the matching surface container. |
| `stale_revision` | `baseRevision !== previous.revision` (or terminal `revision !== previous.revision`). | If `eventRevision <= state.revision` after reconnect, drop as already applied; if `baseRevision > state.revision`, fetch a full snapshot and resume from that revision. |
| `out_of_range` | `insert` referenced wrong `parentId` or `index` outside `0..items.length`. | Keep previous `State`; request a fresh surface snapshot from the server. |
| `unknown_node` | `replace` or `remove` targeted a `nodeId` not in the surface. | Keep previous `State`; request a fresh surface snapshot from the server. |
| `replacement_id_mismatch` | `replace` attempted to change `node.id` from `op.nodeId`. | Reject the atomic batch, keep previous `State`, and report protocol violation. |
| `duplicate_id` | Patch introduced a node ID colliding with `surfaceId` or an existing node. | Reject the atomic batch, keep previous `State`, and resync from server. |
| `too_many_items` | Surface exceeded `GENUI_MAX_ITEMS` (128). | Reject the event and keep previous `State`. |

## Migration notes (from initial 0.1.0)

Most existing callers continue working unchanged. Two stricter contracts are worth noting if you upgrade existing TypeScript or event fixtures:

1. **Narrow `Item` by `type` before reading `.text`**: `Item` is now the discriminated union `TextItem | FieldItem` to support `"field"` inputs (`{ id, type: "field", label, value?, placeholder? }`). TypeScript callers iterating `state.items` should narrow on `item.type`:

   ```ts
   // Before (0.1.0): all items had `.text`
   // const labels = state.items.map((item) => item.text)

   // Now: narrow on `item.type`
   const labels = state.items.map((item) => (item.type === "field" ? item.label : item.text))
   ```

2. **Strict extra keys on envelopes, `root`, and items**: `parseSurfaceEvent` now rejects unknown top-level keys outside `{ type, data }` (and rejects getters/non-enumerable properties), and `apply` rejects unknown keys on `surface.started` `root` (allowed: `children`, optional `id` matching `surfaceId`) and on flat items (allowed: `id`, `type`, `text` for heading/text/button; `id`, `type`, `label`, `value?`, `placeholder?`, `options?` for field, and optional `transition` on either). Move transport metadata (such as SSE sequence numbers or trace IDs) outside the `SurfaceEvent` object before passing it to `parseSurfaceEvent` / `apply`, or use `@phil8-li/open-genui-protocol/tree` with custom `SurfaceNode` subtypes and `validateNode`.

3. **Opt-in rollback & migration**: All new features (`FieldItem.options`, `RenderKeyedOptions.actionKeys`, `conflictPolicy`, `ReplayCheckpoint`, `ApplyOptions.immutable`, `createSurfaceObserver`, `RenderMetrics`, `TreeSession.subscribe`, and extended `TreeSession.stats()` fields) are strictly additive and default-off/backward compatible. Existing `Item` narrowing (`item.type === "field" ? item.label : item.text`), legacy event fixtures, and `fixtures/consumer.mts` work unchanged on both the prior release (`8dcabf9`) and current `main`. To roll back a caller using new options, omit `actionKeys`, `conflictPolicy`, `observer`, `immutable`, and `options` on fields and pin the previous commit SHA.

## Security boundary

`apply` rejects duplicate starts, stale revisions and updates after a terminal event; it does not remember previous sessions. `replay` reconstructs data and never invokes actions. The optional `actionKeys` set suppresses repeated local callbacks, not cross-tab, network or server retries. For side effects, check authorization and enforce durable idempotency with a host-issued operation ID at the service boundary. Never use a model-provided button ID as proof of authorization.

`render` and `renderKeyed` only create built-in elements and assign `textContent` / standard attributes. No generated scripts, raw HTML, or network requests are executed. The host is responsible for validating incoming wire size before JSON parsing, scoping user drafts per surface/session, validating selected action IDs, and authorizing all actions — model output cannot authorize an action.

## License

Released under the [MIT License](LICENSE).

## Maintainer handoff

Read the [contributing guide](CONTRIBUTING.md), [handoff](docs/HANDOFF.md), [requirements](docs/REQUIREMENTS.md), [roadmap](docs/ROADMAP.md), and [test guide](docs/TESTING.md).
