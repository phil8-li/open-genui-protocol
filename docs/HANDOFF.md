# Open GenUI Protocol handoff

The `/events` entry validates envelopes without loading a renderer. The `/tree` entry iteratively indexes typed nodes and applies atomic batches to immutable, structurally shared snapshots with depth, node, patch-count, and schema-hook limits. The default entry (`.`) provides atomic revisioned state reduction (`apply`), snapshot replay (`replay`), host-scoped drafts (`createDraftScope`), keyed DOM reconciliation (`renderKeyed` / `render`), and a plain-text fallback (`renderText`).

## Start here

Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md), and [roadmap](ROADMAP.md). Exercise `patchTree(root, patches)` and `replay(events)` before changing the implementation.

A price changes while a user edits a field. Preserve the local draft and focus. Reject a batch if its last operation targets a missing node.

## Latest verification

Compared with `8dcabf9` on Linux, Node.js v24.23.0, npm 11.21.3. No new dependencies or runtime exports. The public limits are unchanged. `npm run typecheck`, `npm test` (44/44), `node example.mjs`, both benchmark commands, static checks, guide generation check, AEO audit (82/82), staging, dry pack and an offline clean install with the [strict TypeScript and ESM consumer](../fixtures/consumer.mts) passed. The package contains nine files.

- Reuse a host-owned `actionKeys` set with `renderKeyed` to deliver `onSelect` at most once per surface/button pair for that session. Without this option clicks remain repeatable. Authorization, durable service-side idempotency and transport replay protection remain host responsibilities. Duplicate streaming snapshots no longer evict useful history or truncate redo; a same-revision completion or failure still gets a separate slot.
- Capacity is enforced at **every operation**. Remove before inserting at capacity. Reversing the operations fails atomically even if the final count would fit. Tests cover exact limits and one beyond, stale and duplicate events, bad versions and failed mid-batch updates.
- Writable `patchTree` detaches every call. Sequential writable calls without a schema hook can recycle empty index slots, never node references or prior validation. With `validateNode`, only one index is built; a final iterative copy isolates frozen hook-visible nodes and their payloads. Immutable updates copy dense arrays and commit single-splice position changes only after acceptance. Wide arrays still cost their width. Prefer a session for sustained streams; keep validators pure and stable.
- [Headless Chrome](../fixtures/browser-ime.mjs) 159.0.8154.112 passed a native CDP composition test: CJK input and selection survived a replacement and insertion, and repeated clicks plus replay produced one callback. See [testing](TESTING.md) for reproduction.

### Latency and load

Use [bench-latency.mjs](../bench-latency.mjs) on each built revision, separately for `grouped` and `flat`. Warmup precedes five rounds of 10,000 one-operation replacements per mode on 10,000 nodes. Setup and verification are outside the timed path. The additional validated writable probe uses 100 replacements per round. Compare full distributions, not just a mean; CPU contention and garbage collection on shared machines affect the tails.

Measured milliseconds per call (pooled samples; baseline `8dcabf9`). All six common replacement paths met an 8 ms p95 goal. The writable custom-validator probes improved but still missed that threshold. These are observations under varying load, not worst-case bounds.

| Shape / mode | Before p95 | After p50 | After p95 | After p99 | After max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Grouped / writable | 15.63 | 1.415 | 4.089 | 6.431 | 26.46 |
| Grouped / immutable | 0.02233 | 0.00239 | 0.00619 | 0.01074 | 5.964 |
| Grouped / session | 0.02371 | 0.00196 | 0.00502 | 0.00854 | 4.756 |
| Flat / writable | 17.40 | 1.015 | 2.632 | 4.226 | 23.86 |
| Flat / immutable | 0.8233 | 0.00945 | 0.01626 | 0.05015 | 7.418 |
| Flat / session | 0.8079 | 0.01028 | 0.01973 | 0.05748 | 10.20 |
| Grouped / writable + validator | 13.50 | 3.992 | 8.635 | 14.36 | 31.26 |
| Flat / writable + validator | 14.40 | 3.075 | 10.05 | 16.93 | 28.41 |
| Event / parseSurfaceEvent | 0.00633 | 0.00360 | 0.00639 | 0.01324 | 6.721 |

Across all modes, grouped and flat processes respectively reached 321,864 and 329,132 KiB high-water RSS. Sampled heap peaked at 172,851,160 and 169,438,944 bytes. In a separate session-only test sampling after every update, the peak heaps were 25,932,304 and 45,971,768 bytes, with less than 9 MB retained after GC at 60,000 commits per shape.

For a separate flat session test, replacing all 10,000 leaves in **one** explicitly permitted batch (`maxPatches: 10_000`) took a median 121 ms versus 8,924 ms before (one warmup and five timed runs). A front insert/remove probe (`maxNodes: 10_001`, 20 warmup pairs and 250 timed pairs) reduced per-operation p95 from 26.28 to 0.72 ms. Neither raises a library default. `node --expose-gc bench.mjs` streamed 52,432,284 bytes over 12,250 revisions and retained 32 snapshots. A post-GC heap delta of −1,317,432 bytes is noisy, not a peak bound.

## Historical verification

- Implementation `55d03af`, baseline `a27f926`; Node.js v24.23.0, npm 11.21.3, Linux. No new dependencies.
- `npm run build`, `npm run typecheck`, `npm test` (35/35, previously 18), `node example.mjs`, `git diff --exit-code dist/`, `npm pack --dry-run` (nine files), offline clean tarball install and strict TypeScript/ESM [consumer](../fixtures/consumer.mts) covering all three entry points passed.
- The [stress tests](../test.mjs) include 100,000-node and 50,000-level trees, 100,000 handler lifetimes, 1,000 simultaneous surfaces, ring eviction and failed-batch rollback. The writable default detaches mutable data on every call. Opt into `{ immutable: true }` or a session to share frozen JSON branches. Wide child arrays still cost their width. Hosts should not mutate flat states or selector inputs.

### Timings

`node --expose-gc bench.mjs <baseline-checkout>`, medians in milliseconds. See [testing](TESTING.md) for inputs and how to reproduce. These are observations, not guarantees.

| Workload | Before | After | Ratio |
| --- | ---: | ---: | ---: |
| 10k nodes, 200 sequential `patchTree` batches, writable default | 3803.064 | 538.522 | 7.06× |
| Same baseline vs `patchTree` with `{ immutable: true }` | 3803.064 | 5.151 | 738.37× |
| Same baseline vs `createTreeSession` including admission | 3803.064 | 5.166 | 736.24× |
| 1k combined `apply` and keyed render, 128 items | 47.808 | 7.723 | 6.19× |
| 1k keyed renders alone | 31.679 | 1.324 | 23.93× |
| 50k `parseSurfaceEvent` calls | 261.893 | 148.519 | 1.76× |

The compact batch measured 69,788 bytes versus 186,677 for the ordinary JSON array. The optional sustained-load test processed 52,432,284 bytes across 12,250 revisions with 32 snapshots retained. Post-GC heap delta was −1,333,288 bytes; unrelated collections make this noisy, not evidence of negative allocation or a peak memory bound.

## Unverified cases and remaining limitations

- **Other input methods and engines**: The Chromium check controls composition via CDP, not an OS keyboard. Exercise [replay.html](../replay.html) interactively with target keyboards, including WebKit and Gecko, before major renderer changes.
- **Assistive-technology announcement**: The failure banner sets `role="alert"`, verified structurally in tests, but screen-reader announcement behavior (VoiceOver/NVDA/JAWS) was not verified on real assistive technology.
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
