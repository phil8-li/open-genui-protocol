# Roadmap

## Interactive resilience, observability, and real-browser verification

- [Tree & events engine](../src/tree.ts): fast indexed array copies avoiding V8 frozen-array `.slice()` slow paths, allocation-lean single-leaf `replace` fast path (cutting 10k immutable & session single-leaf P95 by >65%), rollback cache retention in immutable mode, dense indexed `nodeMap` traversal, `SharedArrayBuffer` payload isolation, primitive-only DAG memoization in `isJsonValue`, extended `TreeSession.stats()` (`lastChangedNodes`, `totalChangedNodes`, `lastRejectionCategory`, `rejectionsByCategory`, `lastResyncReason`, `subscriberCount`), and `TreeSession.subscribe()` / unsubscribe lifecycle.
- [Renderer, conflict replay & observability](../src/index.ts): focus-anchored minimal-move sibling reordering (preserving focus, selection, and Shadow DOM active elements across any sort/permutation), IME composition protection across Chromium and Firefox/WebKit event orders, deferred server value sync on `blur`, selectable `FieldItem.options` (`<select>` + keyed `<option>` with shared DOM/text resolver), opt-in `ApplyOptions.immutable`, explicit `replay` conflict policies (`strict` / `drop-stale` / `resync`) with resumable `ReplayCheckpoint` and 0-based `eventIndex`, and `createSurfaceObserver()` / `RenderMetrics`.
- [Benchmarks & real-Chrome verification](../bench-extended.mjs): interleaved A/B single-leaf P50/P95 suite with upper/over-limit matrix, plus zero-dependency real Chromium CDP verification ([tests/browser-cdp.mjs](../tests/browser-cdp.mjs)) covering 128-item `rAF` frame times, reordering while editing, live IME composition, selectable options, atomic rollback, XSS non-execution, and [replay.html](../replay.html). Remaining manual checks: Safari/Firefox live browsers and real screen readers.

## Indexed streaming and scale

- [Tree engine](../src/tree.ts): writable default outputs, indexed sessions, opt-in immutable snapshots, transactional ancestor copying and iterative validation. [Stress tests](../test.mjs) cover 100,000 nodes, a 50,000-deep path, reentrancy, alias isolation and rollback. Wide child arrays still cost their width to copy.
- [Events](../src/events.ts): descriptor-based JSON snapshotting, UTF-8 byte accounting, bounded ID validation and optional versioned compact batches. [Tests](../test.mjs) check byte parity, invalid opcodes, aliases and round trips. Hosts own frame limits, sequencing and transport.
- [Renderer and history](../src/index.ts): item indexes with host-edit detection, keyed deltas, explicit disposal, bounded revision navigation, selector memoization, transition hints and a polite live region. [Tests](../test.mjs) cover 100,000 mount cycles and 1,000 isolated surfaces. Browser and screen-reader verification are still manual.
- [Benchmark](../bench.mjs) compares these changes with the pinned pre-change distribution. Future work: real browser timing across DOM implementations and measured workloads with extremely wide lists. See [handoff](HANDOFF.md).

## P0 · Before integrating a change

Validate event size and revision before mutation. Reject duplicate IDs, out-of-range inserts and replacement ID changes. Check that failed patches do not mutate the root.

- **Implementation**:
  - [src/events.ts](../src/events.ts) — `parseSurfaceEvent`, `parseSurfaceEventResult` (`maxBytes`, `wireBytes`, `maxDepth`), `isNodeId` (preserving legacy `_`/`-` and colon-scoped IDs), strict whole-event iterative `isJsonValue` (rejects unknown top-level keys, `NaN`, `Infinity`, `undefined`, sparse arrays, functions, symbols, non-plain objects, accessors/non-enumerable properties, cycles, excessive depth).
  - [src/index.ts](../src/index.ts) — `SurfaceError` with stable error codes, pre-mutation size check in `apply`, replacement ID integrity check (`replacement_id_mismatch`), `State.error` retention on `surface.failed`.
  - [src/tree.ts](../src/tree.ts) — iterative `nodeMap` and `patchTree` with `maxDepth` (default 64), `maxNodes`, `maxPatches` (default 256), `validateNode` (including post-patch changed-parent revalidation), empty-patch root validation, and `try/catch` null safety on invalid/uncloneable inputs.
- **Tests**: [test.mjs](../test.mjs) — `patches are atomic and revisions cannot replay`, `no raw HTML or duplicate ids`, `nested updates commit together and never mutate the input`, `P0: apply rejects replacement changing node id and leaves state untouched`, `P0: apply preserves failure error on surface.failed and disables further updates`, `P0: event size is checked before mutation via maxBytes, wireBytes, and patch count`, `P0: apply rejects out-of-range inserts, duplicate IDs, and batches whose last op targets a missing node`, `P0: events rejects non-JSON values, cyclic graphs, non-plain objects, and excessive nesting depth`, `P0: unified isNodeId agrees cleanly between parseSurfaceEvent and apply`, `P0: tree hardens nodeMap and patchTree against deep nesting, invalid roots, uncloneables, and failed batches`.
- **Remaining limitations**: Hosts must still enforce transport-level byte limits before calling `JSON.parse` on raw network streams (`wireBytes` enforces the budget once passed by the host).

## P1 · Before enabling by default

Expose a renderer with keyed controls, focus retention and a text fallback. Disable actions before completion and after failure.

- **Implementation**:
  - [src/index.ts](../src/index.ts) — `FieldItem` (`type: "field"`), `createDraftScope`, `renderKeyed` (in-place keyed reconciliation by `data-surface-id`/`data-node-id`/`data-node-type`, `role="alert"` failure banner, action gating before `completed` and after `failed`, safe plain-text fallback for unknown node types), upgraded `render`, and `renderText`.
- **Tests**: [test.mjs](../test.mjs) — `buttons become actionable only after completion`, `P1 acceptance: price update while user edits a field preserves local draft, DOM element, and activeElement focus`, `P1: surface.failed disables actions, renders role=alert, and preserves field draft & focus`, `P1: keyed render scopes drafts per surfaceId and preserves drafts without an explicit Map`, `P1: unknown node types render safely as plain text fallback without throwing`, `P1: renderText outputs plain-text fallback for streaming, drafted, completed, and failed states`.
- **Remaining limitations**:
  - Focus and draft retention are verified in Node using a browser-accurate synthetic DOM; real-browser IME composition (e.g., CJK input mid-composition) and selection-caret edge cases across browsers require manual/browser verification in [replay.html](../replay.html).
  - Screen-reader announcement of the `role="alert"` failure banner requires verification with real assistive technology.

## P2 · Follow-up work

Build a replay viewer for synthetic events with snapshots after each revision. Verify identical final state after reconnect.

- **Implementation**:
  - [src/index.ts](../src/index.ts) — `replay(events, options?)` returning `{ snapshots, final }` with `{ initialState }` resume support.
  - [fixtures/checkout-replay.mjs](../fixtures/checkout-replay.mjs) — synthetic checkout price-update + failure replay fixtures.
  - [replay.html](../replay.html) and [index.html](../index.html) — zero-dependency browser replay & keyed-draft viewer importing `./dist/index.js`.
- **Tests**: [test.mjs](../test.mjs) — `P2: replay captures snapshots per revision and reconnect from any snapshot k yields identical final state`.
- **Remaining limitations**: Interactive playback in `replay.html` is a static browser page; automated headless-browser E2E tests are not bundled to keep the package zero-dependency.

For each milestone, link the implementation, tests, and remaining limitations. The list describes targets and does not certify completion.
