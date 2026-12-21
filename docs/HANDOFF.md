# Open GenUI Protocol handoff

The `/events` entry validates envelopes without loading a renderer. The `/tree` entry iteratively indexes typed nodes and applies atomic batches to immutable, structurally shared snapshots with depth, node, patch-count, and schema-hook limits. The default entry (`.`) provides atomic revisioned state reduction (`apply`), snapshot replay (`replay`), host-scoped drafts (`createDraftScope`), keyed DOM reconciliation (`renderKeyed` / `render`), and a plain-text fallback (`renderText`).

## Start here

Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md), and [roadmap](ROADMAP.md). Exercise `patchTree(root, patches)` and `replay(events)` before changing the implementation.

A price changes while a user edits a field. Preserve the local draft and focus. Reject a batch if its last operation targets a missing node.

## Latest verification

- Implementation `71f7771`, baseline `a27f926`; Node.js v24.23.0, npm 11.21.3, Linux. No new dependencies.
- `npm run build`, `npm run typecheck`, `npm test` (31/31, previously 18), `node example.mjs`, `git diff --exit-code dist/`, `npm pack --dry-run` (nine files), offline clean tarball install and strict TypeScript/ESM [consumer](../fixtures/consumer.mts) covering all three entry points passed.
- The [stress tests](../test.mjs) include 100,000-node and 50,000-level trees, 100,000 handler lifetimes, 1,000 simultaneous surfaces, ring eviction and failed-batch rollback. Tree admission copies caller-owned mutable data; immutable JSON snapshots can then share branches. Wide child arrays still cost their width. Hosts should not mutate flat states or selector inputs.

### Timings

`node bench.mjs`, medians in milliseconds. See [testing](TESTING.md) for inputs and how to reproduce. These are observations, not guarantees.

| Workload | Before | After | Ratio |
| --- | ---: | ---: | ---: |
| 10k nodes, 200 sequential `patchTree` batches | 4139.041 | 5.931 | 697.92× |
| Same baseline vs `createTreeSession` including admission | 4139.041 | 5.575 | 742.47× |
| 1k combined `apply` and keyed render, 128 items | 44.774 | 6.174 | 7.25× |
| 1k keyed renders alone | 30.868 | 0.420 | 73.46× |
| 50k `parseSurfaceEvent` calls | 289.294 | 154.285 | 1.88× |

The compact batch measured 69,788 bytes versus 186,677 for the ordinary JSON array. A separate `node --expose-gc bench.mjs <baseline-checkout>` run using the same baseline directly measured 472.98× stateless, 498.34× session, 7.60× combined, 24.71× render-only and 1.73× parse. The optional stream processed 52,432,284 bytes across 12,250 revisions with 32 snapshots retained. Post-GC heap delta was −1,253,472 bytes; unrelated collections make this noisy, not evidence of negative allocation or a peak memory bound.

## Unverified cases and remaining limitations

- **Real-browser IME composition & caret/selection edge cases**: Keyed DOM reuse, focus retention (`document.activeElement`), and local draft preservation are verified in Node using a browser-accurate synthetic DOM (`test.mjs`). Live CJK/accented IME composition mid-update across Chromium/WebKit/Gecko has not been run in a headless or real browser here; exercise [replay.html](../replay.html) interactively in target browsers before major renderer changes.
- **Assistive-technology announcement**: The failure banner sets `role="alert"`, verified structurally in tests, but screen-reader announcement behavior (VoiceOver/NVDA/JAWS) was not verified on real assistive technology.
- **Transport pre-parse byte cap**: `parseSurfaceEvent` and `apply` accept `wireBytes` and check it before parsing or mutation, but hosts are still responsible for bounding raw transport frames before calling `JSON.parse`.

## Related library

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Frame replay and surface revisions are independent ordering rules.
