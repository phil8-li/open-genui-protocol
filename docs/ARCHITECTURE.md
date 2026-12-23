# Architecture

## Source of truth

Start in src/events.ts, src/tree.ts, src/index.ts.

The /events entry validates envelopes without loading a renderer. The /tree entry detaches data once per writable call or once per immutable sequence, indexes typed nodes by ID with parent ID, child position and depth, then path-copies ancestors. A batch overlay holds changed entries and tombstones until final schema checks pass. For a single splice without a validator, sibling positions are adjusted directly at commit. Capacity is an admission limit on each operation, not a net batch limit; at capacity remove before inserting. A failed batch cannot change the live index or root. The stateless API preserves detached writable outputs by default. Consecutive writable calls without a schema hook can recycle empty index slots. Every node is detached and validated afresh, each position is recomputed, obsolete IDs are pruned, and no payload references remain in those slots. Unlike the immutable index, this scratch space never carries a trusted shape. With `{ immutable: true }`, a weak, single-owner cache lets it transfer the index along a linear chain of immutable snapshots without linking old revisions. Custom stateless validators always force fresh admission; session validators must be pure and stable. The default DOM example remains a flat list.

## Consumer boundary

The host validates node schemas and size before tree operations, scopes drafts, and authorizes actions. Model output cannot authorize an action. Revisions guard state transitions, not side effects. A host can pass one `actionKeys` set per session to `renderKeyed` to claim each surface/button pair before invoking a callback. Retain it across replay and disposal, discard it with the session, and use durable idempotency and authorization at the service boundary.

## Composition

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Frame replay and surface revisions are independent ordering rules.

Treat the exported contract as the integration point. Keep optional adapters separate from the core. A breaking change needs a migration example and a way to read existing data.
