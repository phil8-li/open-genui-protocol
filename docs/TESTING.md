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

`npm test` includes the original 18 cases plus large/deep trees, rollback and reentry, listener accounting over 100,000 focused mount cycles, 1,000 isolated surfaces, 100,000 bounded-history pushes, selector invalidation, UTF-8/JSON parity and adversarial frame validation. These use the [synthetic DOM](../fixtures/dom.mjs), not a browser. Avoid timing thresholds in unit tests; count changed entries, validator calls and remaining handlers instead.

```sh
npm run build
node bench.mjs                       # needs Git history containing a27f926
node --expose-gc bench.mjs            # also stream 50 MiB through a 32-slot ring
# Alternative for a shallow checkout: supply an existing built baseline
node bench.mjs /path/to/baseline-checkout
```

[bench.mjs](../bench.mjs) compares distribution code, not TypeScript sources. It warms both versions, checks result parity and reports median wall times (three timed runs of each writable tree implementation, five elsewhere). The writable default, opt-in immutable chain and session are measured separately. Tree timings include admission; each uses 200 sequential replacements on 100 groups of 99 leaves. Both the combined and render-only workloads use 128 items, one focused draft and 1,000 price updates; the latter reuses precomputed snapshots. Parsing uses the same updates 50 times. Optional post-GC heap deltas include unrelated V8 collections and are not peak memory or a guaranteed bound.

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
