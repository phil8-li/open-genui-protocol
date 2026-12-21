# Roadmap

## P0 · Before integrating a change

Validate event size and revision before mutation. Reject duplicate IDs, out-of-range inserts and replacement ID changes. Check that failed patches do not mutate the root.

## P1 · Before enabling by default

Expose a renderer with keyed controls, focus retention and a text fallback. Disable actions before completion and after failure.

## P2 · Follow-up work

Build a replay viewer for synthetic events with snapshots after each revision. Verify identical final state after reconnect.

For each milestone, link the implementation, tests, and remaining limitations. The list describes targets and does not certify completion.
