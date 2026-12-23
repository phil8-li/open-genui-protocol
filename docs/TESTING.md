# Verification

Run from the repository root with Node.js 24 (minimum supported engine: Node.js 22). See [setup instructions](../README.md) for prerequisites.

```sh
npm ci
npm run typecheck
npm test
node example.mjs
```

## Acceptance scenario

A price changes while a user edits a field. Preserve the local draft and focus. Reject a batch if its last operation targets a missing node.

Validate event size and revision before mutation. Reject duplicate IDs, out-of-range inserts and replacement ID changes. Check that failed patches do not mutate the root.

## Stress tests and performance

`npm test` runs 74 fast Node tests across [test.mjs](../test.mjs) (44 core, boundary, rollback, action-key, and history-dedup tests), [tests/tree-events.test.mjs](../tests/tree-events.test.mjs) (15 tree/events perf, isolation, observability, and proxy/DAG tests), and [tests/renderer-conflicts.test.mjs](../tests/renderer-conflicts.test.mjs) (15 renderer UX, focus-anchored reordering, IME composition, selectable options, delete/recreate, multi-form, conflict policy, and observer tests). Synthetic DOM tests use [fixtures/dom.mjs](../fixtures/dom.mjs). Real browser frame-time, IME, focus/selection, and `replay.html` verification runs separately in headless Chromium via [tests/browser-cdp.mjs](../tests/browser-cdp.mjs) (zero npm dependencies). Avoid timing thresholds in unit tests; count changed entries, rerendered nodes, validator calls, and remaining handlers instead.

```sh
npm run build
node bench.mjs                                     # needs Git history containing a27f926
node --expose-gc bench.mjs                         # also stream 50 MiB through a 32-slot ring
node --expose-gc bench-extended.mjs --rounds 10    # interleaved A/B P50/P95 vs pinned 8dcabf9
node tests/browser-cdp.mjs --root . --mode candidate  # real Chromium CDP frame-time, IME & reorder check
# Alternative for a shallow checkout: supply an existing built baseline
node bench.mjs /path/to/baseline-checkout
node --expose-gc bench-extended.mjs --baseline /path/to/baseline-checkout --rounds 10
```

[bench.mjs](../bench.mjs) compares distribution code against `a27f926`, while [bench-extended.mjs](../bench-extended.mjs) runs interleaved A/B rounds with a deterministic PRNG seed against pinned `8dcabf9` (materialized into a private temporary directory cleaned up on exit) and records warmup, sample counts, P50/P95/P99, peak RSS/heap, `dist/` sizes, configured upper-limit and over-limit rejection parity, 1,000-instance isolation, and 100,000 mount/unmount listener cleanup. The writable default, opt-in immutable chain, flat immutable mode, and session are measured separately. Optional post-GC heap deltas include unrelated V8 collections and are not peak memory or a guaranteed bound.

### Per-operation latency

Run `node bench-latency.mjs grouped` and `node bench-latency.mjs flat` as separate processes on each built revision, using the same script. Each emits JSON lines with nearest-rank p50/p95/p99/max milliseconds, per-round totals, median setup time (five observations), heap sampled every 32 operations and at round end, and process high-water RSS (KiB, cumulative). Setup includes admission for indexed modes. Timed updates exclude fixture construction, assertions and memory sampling. Each mode gets warmup (50 writable or 1,000 indexed/parser), then five independent rounds of 10,000 sequential one-op batches per mode (100 per round for the additional writable validator probe). Grouped means 100 groups of 99 leaves; flat means 10,000 direct children. The event parser runs separately in the grouped process. No default limit is changed.

## Distribution check

Run `npm pack --dry-run`, inspect the file list, then pack and install the tarball in a clean temporary directory outside this checkout:

```sh
npm pack --dry-run
TARBALL="$(npm pack --silent)"
TMP_DIR="$(mktemp -d)"
(
  cd "$TMP_DIR"
  npm init -y >/dev/null
  npm install "$OLDPWD/$TARBALL"
  cp "$OLDPWD/fixtures/consumer.mts" .
  "$OLDPWD/node_modules/.bin/tsc" --strict --module NodeNext --target ES2022 consumer.mts
  node consumer.mjs
  node --input-type=module -e '
    import assert from "node:assert/strict"
    import { apply, renderText, replay } from "@phil8-li/open-genui-protocol"
    import { parseSurfaceEvent } from "@phil8-li/open-genui-protocol/events"
    import { patchTree } from "@phil8-li/open-genui-protocol/tree"
    const root = { id: "root", children: [{ id: "g", type: "group", children: [] }] }
    const next = patchTree(root, [{ op: "insert", parentId: "g", index: 0, node: { id: "leaf", type: "text" } }])
    assert.equal(next?.children[0].children[0].id, "leaf")
    assert.equal(root.children[0].children.length, 0)
    assert.ok(parseSurfaceEvent({ type: "surface.completed", data: { surfaceId: "s1", revision: 0 } }))
    assert.equal(typeof apply, "function")
    assert.equal(typeof renderText, "function")
    assert.equal(typeof replay, "function")
  '
)
rm -rf "$TMP_DIR" "$TARBALL"
```

Compare a fresh build to the tracked `dist/` files (`npm run build && test -z "$(git status --porcelain -- dist)"`). Record any unverified interactive checks (such as real-browser IME composition or assistive-technology screen-reader announcements) separately in [HANDOFF.md](HANDOFF.md).

## Browser reconciliation

Run `npm run build` then `CHROME_BIN=/usr/bin/google-chrome node fixtures/browser-ime.mjs`. This optional check drives Chromium's native composition API over a debugging pipe and imports the compiled modules without a web server. It asserts the original focused input, draft, selection and composition survive both a price replacement and an inserted sibling, then checks a committed CJK value and action deduplication after replay. It is not a system keyboard or assistive technology test.

## Project site in Chromium

With the preview running (`node site/serve.mjs`), run `node site/browser-test.mjs` in a second terminal. It uses an existing Playwright installation. Set `PLAYWRIGHT_MODULE` to its ESM entry and optionally `CHROME_BIN` to a Chromium executable. Pass the full site URL with a trailing slash as the first argument for a different preview port or deployment. This optional check is separate from the dependency-free site build and the Node test count.
