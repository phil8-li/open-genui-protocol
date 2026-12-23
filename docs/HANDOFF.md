# Open GenUI Protocol handoff

The `/events` entry validates envelopes without loading a renderer. The `/tree` entry iteratively indexes typed nodes and applies atomic batches to immutable, structurally shared snapshots with depth, node, patch-count, and schema-hook limits. The default entry (`.`) provides atomic revisioned state reduction (`apply`), snapshot replay (`replay`), host-scoped drafts (`createDraftScope`), keyed DOM reconciliation (`renderKeyed` / `render`), and a plain-text fallback (`renderText`).

## Start here

Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md), and [roadmap](ROADMAP.md). Exercise `patchTree(root, patches)` and `replay(events)` before changing the implementation.

A price changes while a user edits a field. Preserve the local draft and focus. Reject a batch if its last operation targets a missing node.

## Latest verification

- Candidate on `main`, baseline `8dcabf9` (and historical `a27f926` in `bench.mjs`); Node.js v24.23.0, npm 11.21.3, TypeScript 5.9.3, Chrome/159.0.8154.112, Linux x64. Zero runtime dependencies.
- `npm run typecheck`, `npm test` (**65/65** passing: 35 core in `test.mjs` + 15 in `tests/tree-events.test.mjs` + 15 in `tests/renderer-conflicts.test.mjs`), `node example.mjs`, `node tests/browser-cdp.mjs --root . --mode candidate` (**7/7** real Chrome scenarios passing), `git status --porcelain -- dist` (clean), `npm pack --dry-run` (9 files), offline clean tarball install and strict TypeScript/ESM consumer checks (`fixtures/consumer.mts` + extended consumer) passed.
- The test suites cover simultaneous price/sort/options updates while editing, multi-form parallel isolation (3 concurrent forms + 1,000 isolated surfaces/sessions), IME composition across Chromium and Firefox/WebKit event orders, field delete & recreate (cross-revision & same-batch), focus + selection preservation (including Shadow DOM), explicit conflict replay policies (`strict` / `drop-stale` / `resync` with `ReplayCheckpoint`), observability & subscriptions (`TreeSession.stats()`, `TreeSession.subscribe()`, `createSurfaceObserver()`), 100,000-node and 50,000-level trees, 100,000 focused mount/unmount cycles returning all listeners (`input`/`change`/`blur`/`composition*`/`onclick`) to 0, array-proxy/SharedArrayBuffer/DAG hardening, and failed-batch atomic rollback.

### Interleaved A/B Timings (vs `8dcabf9`)

`node --expose-gc bench-extended.mjs --seed 42 --rounds 10` (Node v24.23.0, Linux x64, 10 interleaved A/B rounds, warmup 2–3 rounds, deterministic PRNG seed 42, private Git-materialized `8dcabf9` baseline). Peak process RSS across the full suite: 351.91 MB (peak `heapUsed`: 176.24 MB). Distribution size (`dist/*.js` + `.d.ts`): 66,385 B → 148,508 B (JS: 57,555 B → 134,880 B).

| Workload | Metric | Baseline (`8dcabf9`) | Candidate | Delta | Speedup |
| --- | --- | ---: | ---: | ---: | ---: |
| 10k tree `createTreeSession` (single-leaf, N=2,000) | P50 / P95 | 10.79 / 15.98 µs | 3.09 / 3.62 µs | −71.4% / −77.4% | 3.49× / 4.41× |
| 10k tree `patchTree({ immutable: true })` (single-leaf, N=2,000) | P50 / P95 | 11.01 / 12.04 µs | 3.39 / 4.12 µs | −69.2% / −65.8% | 3.25× / 2.92× |
| 10k tree writable default `patchTree` (per-op, N=2,000) | P50 / P95 | 2.675 / 5.497 ms | 2.393 / 3.248 ms | −10.5% / −40.9% | 1.12× / 1.69× |
| 128-item flat `apply({ immutable: true }) + renderKeyed` (per-op, N=10,000) | P50 / P95 | 6.67 / 9.79 µs | 4.95 / 6.50 µs | −25.8% / −33.6% | 1.35× / 1.51× |
| 128-item flat `apply + renderKeyed` writable default (per-op, N=10,000) | P50 / P95 | 7.10 / 8.80 µs | 6.33 / 7.73 µs | −10.9% / −12.2% | 1.12× / 1.14× |
| 128-item flat `renderKeyed` alone (per-op, N=10,000) | P50 / P95 | 1.58 / 2.18 µs | 1.30 / 1.89 µs | −17.7% / −13.3% | 1.22× / 1.15× |
| 50,000 `parseSurfaceEvent` calls (10 rounds) | P50 / P95 | 170.35 / 206.62 ms | 157.02 / 177.30 ms | −7.8% / −14.2% | 1.09× / 1.17× |

### Historical `bench.mjs` Timings (vs `a27f926`)

`node --expose-gc bench.mjs`, medians in milliseconds on Node v24.23.0:

| Workload | Before (`a27f926`) | After | Ratio |
| --- | ---: | ---: | ---: |
| 10k nodes, 200 sequential `patchTree` batches, writable default | 3979.985 | 522.127 | 7.62× |
| Same baseline vs `patchTree` with `{ immutable: true }` | 3979.985 | 3.655 | 1088.97× |
| Same baseline vs `createTreeSession` including admission | 3979.985 | 3.668 | 1084.98× |
| 1k combined `apply` and keyed render, 128 items | 45.424 | 7.285 | 6.23× |
| 1k keyed renders alone | 28.200 | 1.184 | 23.82× |
| 50k `parseSurfaceEvent` calls | 276.450 | 151.455 | 1.83× |

The compact batch measured 69,788 bytes versus 186,677 for the ordinary JSON array (79,707 vs 202,590 bytes in the extended seeded suite, 60.66% smaller). The optional sustained-load test processed 52,432,284 bytes across 12,250 revisions with 32 snapshots retained.

### Real Browser Verification (Chrome 159.0.8154.112 via CDP)

`node tests/browser-cdp.mjs` (COOP/COEP high-resolution timers, 30 warmup + 120 measured `requestAnimationFrame` frames on 128 items):
- **Frame times**: JS update P50 `0.140 ms`, P95 `0.200 ms` (vs baseline `0.155 / 0.195 ms`); `rAF` frame interval P50 `16.665 ms`, P95 `16.670 ms` (locked 60 FPS, 0 dropped frames); `priceMutations` dropped from `480` → `120` (1 mutation per update, zero redundant attribute writes) with `0` unrelated branch mutations.
- **Sorting/reordering while editing**: baseline lost focus (`activeElement = BODY`) and selection on `2 -> 0` and `0 -> 3`; candidate preserves `INPUT` focus, DOM identity, draft, and selection `(2, 5)` in both directions.
- **Real Chrome IME (`Input.imeSetComposition` + commit `"你好"`)**: baseline lost focus mid-composition, leaked `"nihao"` preedit to drafts, and lost `"你好"`; candidate preserves focus & preedit without leaking drafts, then commits `"你好"` cleanly on `compositionend`.
- **Selectable options (`<select>`)**: baseline rejected `options` with `invalid_item`; candidate preserves `<select>` focus and selected value while updating labels, adding options, and disabling options.
- **Atomic failed batch rollback, XSS non-execution, and `replay.html`**: all passed with 0 console errors and 0 page exceptions (including `conflict-resync` reconnect from step 2 at event index 4).

## Unverified cases and remaining limitations

- **Non-Chromium browser engines (WebKit/Safari, Gecko/Firefox)**: Real-browser CDP verification ran in headless Chromium 159 on Linux. Firefox/WebKit IME event ordering (`compositionstart -> compositionend -> input`) is verified in unit tests via synthetic DOM, but live Safari/Firefox browser verification remains manual.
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
