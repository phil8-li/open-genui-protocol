# Architecture

## Source of truth

Start in src/events.ts, src/tree.ts, src/index.ts.

The /events entry validates envelopes without loading a renderer. The /tree entry detaches mutable input once, indexes typed nodes by ID with parent ID, child position and depth, then path-copies ancestors. A batch overlay holds changed entries and tombstones until final schema checks pass. A failed batch cannot change the live index or root. A weak, single-owner cache lets the stateless API transfer the index along a linear chain of immutable snapshots without linking old revisions. Custom stateless validators always force fresh admission; session validators must be pure and stable. The default DOM example remains a flat list.

## Consumer boundary

The host validates node schemas and size before tree operations, scopes drafts, and authorizes actions. Model output cannot authorize an action.

## Composition

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Frame replay and surface revisions are independent ordering rules.

Treat the exported contract as the integration point. Keep optional adapters separate from the core. A breaking change needs a migration example and a way to read existing data.
