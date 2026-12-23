# Open GenUI Protocol handoff

The `/events` entry validates envelopes without loading a renderer. The `/tree` entry iteratively indexes typed nodes and applies atomic batches to immutable, structurally shared snapshots with depth, node, patch-count, and schema-hook limits. The default entry (`.`) provides atomic revisioned state reduction (`apply`), snapshot replay (`replay`), host-scoped drafts (`createDraftScope`), keyed DOM reconciliation (`renderKeyed` / `render`), and a plain-text fallback (`renderText`).

## Start here

Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md), and [roadmap](ROADMAP.md). Exercise `patchTree(root, patches)` and `replay(events)` before changing the implementation.

A price changes while a user edits a field. Preserve the local draft and focus. Reject a batch if its last operation targets a missing node.

## Latest verification

- Candidate on `feat/hardening-20261223` (merged with `origin/main` `3c1e6ef`), baseline `8dcabf9` (and historical `a27f926` in `bench.mjs`); Node.js v24.23.0, npm 11.21.3, TypeScript 5.9.3, Chrome/159.0.8154.112, Linux x64. Zero runtime dependencies.
- `npm run typecheck`, `npm test` (**74/74** passing: 44 core/hardening in `test.mjs` + 15 in `tests/tree-events.test.mjs` + 15 in `tests/renderer-conflicts.test.mjs`), `node example.mjs`, `node tests/browser-cdp.mjs --root . --mode candidate` (**7/7** real Chrome scenarios passing), `CHROME_BIN=/usr/bin/google-chrome node fixtures/browser-ime.mjs`, `node site/check.mjs --only static`, `node site/aeo-gen.mjs --check`, `node site/aeo-audit.mjs` (82/82), `git status --porcelain -- dist` (clean), `npm pack --dry-run` (9 files), offline clean tarball install and strict TypeScript/ESM consumer checks (`fixtures/consumer.mts`) passed.
- The test suites cover simultaneous price/sort/options updates while editing, multi-form parallel isolation (3 concurrent forms + 1,000 isolated surfaces/sessions), IME composition across Chromium and Firefox/WebKit event orders, field delete & recreate (cross-revision & same-batch), focus + selection preservation (including Shadow DOM), explicit conflict replay policies (`strict` / `drop-stale` / `resync` with `ReplayCheckpoint`), opt-in session-scoped `RenderKeyedOptions.actionKeys` single-fire action gating, `createHistoryBuffer` identical-revision streaming deduplication (preserving terminal transitions and forward history), per-operation capacity enforcement (remove before insert at exact limit), single-index writable validation (`writableCopy`) and empty-slot recycling (`spareSlots`), observability & subscriptions (`TreeSession.stats()`, `TreeSession.subscribe()`, `createSurfaceObserver()`), 100,000-node and 50,000-level trees, 100,000 focused mount/unmount cycles returning all listeners (`input`/`change`/`blur`/`composition*`/`onclick`) to 0, array-proxy/SharedArrayBuffer/DAG hardening, and failed-batch atomic rollback.

### Per-operation Latency (`bench-latency.mjs`, 10k nodes × 10k ops × 5 rounds vs `8dcabf9`)

Use [bench-latency.mjs](../bench-latency.mjs) on each built revision, separately for `grouped` and `flat`. Warmup precedes five rounds of 10,000 one-operation replacements per mode on 10,000 nodes (100 per round for the additional validated writable probe). All nine measured modes (six common replacement paths, both writable custom-validator probes, and `parseSurfaceEvent`) met the 8 ms p95 goal on this host. These are observations under shared host load, not worst-case bounds.

| Shape / mode | Before p95 (`8dcabf9`) | After p50 | After p95 | After p99 | After max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Grouped / writable | 15.63 | 1.090 | 1.741 | 2.732 | 16.28 |
| Grouped / immutable | 0.02233 | 0.00271 | 0.00536 | 0.00866 | 1.681 |
| Grouped / session | 0.02371 | 0.00255 | 0.00522 | 0.00762 | 3.791 |
| Flat / writable | 17.40 | 1.098 | 1.861 | 2.983 | 14.20 |
| Flat / immutable | 0.8233 | 0.07243 | 0.1039 | 0.1347 | 5.996 |
| Flat / session | 0.8079 | 0.07298 | 0.1063 | 0.1378 | 4.180 |
| Grouped / writable + validator | 13.50 | 2.652 | 5.600 | 8.955 | 14.03 |
| Flat / writable + validator | 14.40 | 2.551 | 4.915 | 7.016 | 13.39 |
| Event / parseSurfaceEvent | 0.00633 | 0.00313 | 0.00552 | 0.00796 | 0.8058 |

Across all modes, grouped and flat processes reached 324,944 and 310,060 KiB high-water RSS. Replacing all 10,000 flat leaves in one explicitly permitted batch (`maxPatches: 10_000`) took median 822.3 ms vs 8,924 ms before; a front insert/remove probe (`maxNodes: 10_001`) reduced per-operation p95 from 26.28 to 0.577 ms. Neither raises a library default.

### Interleaved A/B Timings (vs `8dcabf9`)

`node --expose-gc bench-extended.mjs --seed 42 --rounds 5` (Node v24.23.0, Linux x64, 5 interleaved A/B rounds, warmup 2–3 rounds, deterministic PRNG seed 42, private Git-materialized `8dcabf9` baseline). Peak process RSS across the full suite: 336.03 MB (peak `heapUsed`: 171.66 MB). Distribution size (`dist/*.js` + `.d.ts`): 66,385 B → 154,400 B (JS: 57,555 B → 140,561 B).

| Workload | Metric | Baseline (`8dcabf9`) | Candidate | Delta | Speedup |
| --- | --- | ---: | ---: | ---: | ---: |
| 10k tree `createTreeSession` (single-leaf, N=1,000) | P50 / P95 | 10.70 / 11.92 µs | 2.90 / 3.49 µs | −72.9% / −70.7% | 3.69× / 3.42× |
| 10k tree `patchTree({ immutable: true })` (single-leaf, N=1,000) | P50 / P95 | 11.19 / 17.57 µs | 3.67 / 4.25 µs | −67.2% / −75.8% | 3.05× / 4.13× |
| 10k tree writable default `patchTree` (per-op, N=1,000) | P50 / P95 | 2.634 / 5.512 ms | 0.976 / 1.627 ms | −62.9% / −70.5% | 2.70× / 3.39× |
| 128-item flat `apply({ immutable: true }) + renderKeyed` (per-op, N=5,000) | P50 / P95 | 6.34 / 8.57 µs | 4.69 / 5.64 µs | −26.0% / −34.2% | 1.35× / 1.52× |
| 128-item flat `apply + renderKeyed` writable default (per-op, N=5,000) | P50 / P95 | 7.15 / 8.17 µs | 6.14 / 6.91 µs | −14.1% / −15.4% | 1.16× / 1.18× |
| 128-item flat `renderKeyed` alone (per-op, N=5,000) | P50 / P95 | 1.60 / 2.31 µs | 1.38 / 1.80 µs | −13.8% / −22.1% | 1.16× / 1.28× |
| 50,000 `parseSurfaceEvent` calls (5 rounds) | P50 / P95 | 159.36 / 173.09 ms | 153.21 / 156.37 ms | −3.9% / −9.7% | 1.04× / 1.11× |

### Historical `bench.mjs` Timings (vs `a27f926`)

`node --expose-gc bench.mjs`, medians in milliseconds on Node v24.23.0:

| Workload | Before (`a27f926`) | After | Ratio |
| --- | ---: | ---: | ---: |
| 10k nodes, 200 sequential `patchTree` batches, writable default | 4022.748 | 222.432 | 18.09× |
| Same baseline vs `patchTree` with `{ immutable: true }` | 4022.748 | 3.151 | 1276.67× |
| Same baseline vs `createTreeSession` including admission | 4022.748 | 3.065 | 1312.28× |
| 1k combined `apply` and keyed render, 128 items | 40.517 | 6.150 | 6.59× |
| 1k keyed renders alone | 27.449 | 1.173 | 23.39× |
| 50k `parseSurfaceEvent` calls | 264.531 | 151.032 | 1.75× |

The compact batch measured 69,788 bytes versus 186,677 for the ordinary JSON array (79,707 vs 202,590 bytes in the extended seeded suite, 60.66% smaller). The optional sustained-load test processed 52,432,284 bytes across 12,250 revisions with 32 snapshots retained.

### Real Browser Verification (Chrome 159.0.8154.112 via CDP)

`node tests/browser-cdp.mjs` (COOP/COEP high-resolution timers, 30 warmup + 120 measured `requestAnimationFrame` frames on 128 items):
- **Frame times**: JS update P50 `0.140 ms`, P95 `0.200 ms` (vs baseline `0.155 / 0.195 ms`); `rAF` frame interval P50 `16.665 ms`, P95 `16.670 ms` (locked 60 FPS, 0 dropped frames); `priceMutations` dropped from `480` → `120` (1 mutation per update, zero redundant attribute writes) with `0` unrelated branch mutations.
- **Sorting/reordering while editing**: baseline lost focus (`activeElement = BODY`) and selection on `2 -> 0` and `0 -> 3`; candidate preserves `INPUT` focus, DOM identity, draft, and selection `(2, 5)` in both directions.
- **Real Chrome IME (`Input.imeSetComposition` + commit `"你好"`)**: baseline lost focus mid-composition, leaked `"nihao"` preedit to drafts, and lost `"你好"`; candidate preserves focus & preedit without leaking drafts, then commits `"你好"` cleanly on `compositionend`.
- **Selectable options (`<select>`)**: baseline rejected `options` with `invalid_item`; candidate preserves `<select>` focus and selected value while updating labels, adding options, and disabling options.
- **Atomic failed batch rollback, XSS non-execution, and `replay.html`**: all passed with 0 console errors and 0 page exceptions (including `conflict-resync` reconnect from step 2 at event index 4).

## Unverified cases and remaining limitations

- **Non-Chromium browser engines (WebKit/Safari, Gecko/Firefox) and OS keyboards**: Real-browser CDP verification ran in headless Chromium 159 on Linux (`tests/browser-cdp.mjs` and `fixtures/browser-ime.mjs`, controlling composition via CDP rather than an OS keyboard). Firefox/WebKit IME event ordering (`compositionstart -> compositionend -> input`) is verified in unit tests via synthetic DOM, but live Safari/Firefox and OS keyboard verification in [replay.html](../replay.html) remains manual.
- **Assistive-technology announcement**: The failure banner sets `role="alert"` and `announce()` sets `aria-live="polite"` / `aria-atomic="true"`, verified structurally in tests, but real screen-reader announcement behavior (VoiceOver/NVDA/JAWS) was not verified on assistive technology hardware.
- **Transport pre-parse byte cap**: `parseSurfaceEvent` and `apply` accept `wireBytes` and check it before parsing or mutation, but hosts are still responsible for bounding raw transport frames before calling `JSON.parse`.

## Project site

The [Pages workflow](../.github/workflows/pages.yml) publishes a [separate homepage](../site/index.html). The root [forecast demo](../index.html) stays in the checkout. The [replay viewer](../replay.html) uses the same compiled ES modules and synthetic checkout events locally and on Pages. Keep the package allowlist limited to `dist`.

Use Node.js 24 from the repository root. After the [library checks](TESTING.md), update [public facts](../site/entity.json) and regenerate with `node site/aeo-gen.mjs` when needed. Keep [design tokens](../DESIGN.md) synchronized with [the stylesheet](../site/styles.css). Run:

```sh
node site/check.mjs --only static
node site/aeo-gen.mjs --check
node site/aeo-audit.mjs
node site/stage.mjs "$(mktemp -d)"
node site/serve.mjs
```

The preview loads the [publication manifest](../site/stage.mjs) into memory on startup; restart after edits. Open the printed project URL and check the checkout, replay, comparison and setup links under the project path. Use `--port` to choose another port. Staging accepts an empty directory or its own previous output. Only staging and preview accept `--preview` to omit a missing social image during initial capture; the static check and deployment require a 1200 × 630 JPEG. Pull requests run checks without deploying. Only `main` can publish.

## Related library

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Frame replay and surface revisions are independent ordering rules.
