# Working on Open GenUI Protocol

Read [the handoff](docs/HANDOFF.md) before editing. Start with src/events.ts, src/tree.ts, src/index.ts. Run [the project tests](docs/TESTING.md) from this checkout and test an installed consumer before publishing.

The host validates node schemas and size before tree operations, scopes drafts, and authorizes actions. Model output cannot authorize an action.

Use synthetic fixtures and preserve MIT and third-party notices. Keep the public API compatible. Update source, generated outputs, tests and the handoff together. Do not depend on a sibling checkout, a production account or a private endpoint.
