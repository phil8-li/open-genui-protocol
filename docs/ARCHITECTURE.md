# Architecture

## Source of truth

Start in src/events.ts, src/tree.ts, src/index.ts.

The /events entry validates envelopes without loading a renderer, verifying strict own-property descriptors (including array `length`) and memoizing primitive-only DAG containers while bounding expanded parse bytes. The /tree entry detaches data once per writable call or once per immutable sequence (rejecting shared-memory payloads), indexes typed nodes by ID with parent ID, child position and depth via bounded indexed traversal, and path-copies ancestors using fast indexed array copies plus an allocation-lean single-leaf fast path. A batch overlay holds changed entries and tombstones until final schema checks pass; for a single splice without a validator, sibling positions are adjusted directly at commit. Capacity is an admission limit on each operation, not a net batch limit; at capacity remove before inserting. A failed batch never mutates the live index or root and preserves the immutable index cache on rollback. Consecutive writable `patchTree` calls without a schema hook can recycle empty index slots — every node is detached and validated afresh, each position is recomputed, obsolete IDs are pruned, and no payload references remain in those slots. `TreeSession` exposes structured observability (`lastChangedNodes`, `lastRejectionCategory`, `lastResyncReason`) and `subscribe()`/`unsubscribe()` notifications. The default entry (`.`) provides flat-surface reduction with optional `immutable` snapshots, focus-anchored minimal-move DOM reconciliation (with Shadow DOM and IME composition guards), selectable field options, explicit revision conflict replay policies (`strict`, `drop-stale`, `resync`) with resumable `ReplayCheckpoint`, and `createSurfaceObserver()` metrics.

## Consumer boundary

The host validates node schemas and size before tree operations, scopes drafts, and authorizes actions. Model output cannot authorize an action. Revisions guard state transitions, not side effects. A host can pass one `actionKeys` set per session to `renderKeyed` to claim each surface/button pair before invoking a callback. Retain it across replay and disposal, discard it with the session, and use durable idempotency and authorization at the service boundary.

## Composition

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Frame replay and surface revisions are independent ordering rules.

Treat the exported contract as the integration point. Keep optional adapters separate from the core. A breaking change needs a migration example and a way to read existing data.
