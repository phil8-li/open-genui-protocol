# End-to-End Card Example

Zero-paid-model Protocol 2 example turning plain Markdown or JSON into a live `ComparableTableCard`, paired with `@phil8-li/open-design-system`'s `ProposalBlock` and `DocumentLink`.

## What it demonstrates

1. **Plain Markdown -> `compilePlainTable` -> Protocol 2 stream -> `ComparableTableCard`**: includes a simulated mid-stream disconnect, cursor rewind, reconnect replay, and full replay, proving strictly **one** card renders.
2. **JSON array of flat objects -> `ComparableTableCard`**: shares the same `compilePlainTable` decision engine.
3. **Oversize payload (`> 262,144` chars)**: gracefully refused with `reason: "too_large"` and shown in a plain-text `<pre>` fallback.
4. **Malformed JSON**: gracefully refused with `reason: "malformed_json"` and shown in a plain-text `<pre>` fallback.
5. **Idempotent action execution & stale response guard** (using `@phil8-li/open-design-system/react/proposal-block` and `@phil8-li/open-design-system/react/document-link`):
   - Rapid double-click in one task executes the service **once** (the second `act` returns `pending`).
   - After advancing to revision 3, a late revision 1 update and a late `failed` action outcome are both dropped as `stale` without overwriting newer state.

## Quick headless run (no install, no browser, no model)

From the repository root (after `npm run build`):

```sh
node examples/end-to-end-card/run.mjs
```

## Full browser demo & Chromium verification

```sh
cd examples/end-to-end-card
npm ci
npm run typecheck
npm test
```

To open the interactive page locally:

```sh
npm start
```

## Chat reply-profile transport note

This example streams bare Protocol 2 events through `src/feed.mjs` and intentionally does **not** invent a rival chat reply-profile envelope format. Chat reply-profile framing waits on `open-resumable-chat-stream` PR #1 merging `examples/reply-profile/` to `main`. Once merged, `src/feed.mjs` is the only file to swap.
