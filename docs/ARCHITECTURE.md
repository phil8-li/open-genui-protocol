# Architecture

## Source of truth

Start in src/events.ts, src/tree.ts, src/index.ts.

The /events entry validates envelopes without loading a renderer, verifying strict own-property descriptors (including array `length`) and memoizing primitive-only DAG containers while bounding expanded parse bytes. The /tree entry detaches data once per writable call or once per immutable sequence (rejecting shared-memory payloads), indexes typed nodes by ID with parent ID, child position and depth via bounded indexed traversal, and path-copies ancestors using fast indexed array copies plus an allocation-lean single-leaf fast path. A batch overlay holds changed entries and tombstones until final schema checks pass; a failed batch never mutates the live index or root and preserves the immutable index cache on rollback. `TreeSession` exposes structured observability (`lastChangedNodes`, `lastRejectionCategory`, `lastResyncReason`) and `subscribe()`/`unsubscribe()` notifications. The default entry (`.`) provides flat-surface reduction with optional `immutable` snapshots, focus-anchored minimal-move DOM reconciliation (with Shadow DOM and IME composition guards), selectable field options, explicit revision conflict replay policies (`strict`, `drop-stale`, `resync`) with resumable `ReplayCheckpoint`, and `createSurfaceObserver()` metrics.

## Consumer boundary

The host validates node schemas and size before tree operations, scopes drafts, and authorizes actions. Model output cannot authorize an action.

## Composition

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Frame replay and surface revisions are independent ordering rules.

Treat the exported contract as the integration point. Keep optional adapters separate from the core. A breaking change needs a migration example and a way to read existing data.
