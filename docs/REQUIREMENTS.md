# Product requirements

## User outcome

A price changes while a user edits a field. Preserve the local draft and focus. Reject a batch if its last operation targets a missing node.

## Acceptance criteria

- **Compatibility** — Validate event size and revision before mutation. Reject duplicate IDs, out-of-range inserts and replacement ID changes. Check that failed patches do not mutate the root.
- **Interaction and failure** — Expose a renderer with keyed controls, focus retention and a text fallback. Disable actions before completion and after failure.
- **Independent use** — The host validates node schemas and size before tree operations, scopes drafts, and authorizes actions. Model output cannot authorize an action.
- **Distribution** — Verify a minimal example from the shipped artifact in a clean directory. Document inputs, outputs, errors and how callers recover.

## Quality target

Build a replay viewer for synthetic events with snapshots after each revision. Verify identical final state after reconnect.
