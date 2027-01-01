# Performance

These are development machine numbers. They are not from a phone, a slow laptop or a user's session. Measure your own interface before you decide anything.

| | |
| --- | --- |
| Before | 0.1.0, commit `5c7de43` |
| After | Speed and memory: commit `88a4514`, before 0.2.0 was released. The released version checks more before an action is sent: the two in turn gave median ratios of 0.98 to 1.16 for one `set` and 0.99 to 1.02 for the batch of 256 inserts, and one version against itself 0.98 to 1.07. Shipped gzip sizes: current `main` (v0.5.0 + `./dom-core` split); minified column is historical (esbuild 0.28.1 at 0.2.1). |
| Machine | Apple M5 Pro, 15 cores, 48 GB, macOS 27.2.1 |
| Runtime | Node.js 24.24.0 (V8 13.6), headless Chromium 153 |
| Load | Other jobs ran at the same time, with a load average of 85 to 210. "CPU" is the time of the main thread, without other processes. Wall time (no mark) includes them, so its p95 can be too high. |

`n` counts measured rounds after a warmup of 3 to 1,000 rounds. A dash means that 0.1.0 has no such function.

## Speed

| What | n | Before p95 | After p95 | Before median | After median |
| --- | ---: | ---: | ---: | ---: | ---: |
| `./tree`: one batch of 256 inserts at the front of 9,744 siblings, CPU | 30 | 207.3 ms | 3.50 ms | 178.3 ms | 2.80 ms |
| `./tree`: one batch of 256 replacements in the same list, CPU | 30 | 24.4 ms | 0.99 ms | 21.9 ms | 0.47 ms |
| `./tree`: replace one leaf of 10,000 siblings, CPU | 3,000 | 0.098 ms | 0.083 ms | 0.079 ms | 0.065 ms |
| `./tree`: replace one leaf of 10,000 nodes in groups | 3,000 | 0.0051 ms | 0.0039 ms | 0.0031 ms | 0.0027 ms |
| `./surface`: `receive` of one `set`, 1,000 siblings, with a listener that reads the node | 5,000 | – | 0.0082 ms | – | 0.0055 ms |
| `./surface`: the same with 10,000 siblings | 5,000 | – | 0.0133 ms | – | 0.0061 ms |
| `./surface`: one event with 256 inserts at the front of 9,744 siblings, CPU | 40 | – | 7.33 ms | – | 6.93 ms |
| `./surface`: one data change that 1,000 nodes read, CPU | 300 | – | 2.41 ms | – | 1.44 ms |
| `./surface`: start with 10,000 nodes (530 KB), CPU | 40 | – | 15.8 ms | – | 12.1 ms |
| `./surface`: one update, 1,000 sessions in turn | 10,000 | – | 0.0155 ms | – | 0.0070 ms |
| `./dom`: change one text of 1,000 nodes, script and layout | 500 | – | 0.060 ms | – | 0.045 ms |
| `./dom`: change one text of 10,000 nodes, script and layout | 500 | – | 0.095 ms | – | 0.070 ms |
| `./dom`: insert or remove one of 10,000 nodes, script and layout | 500 | – | 0.11 ms | – | 0.065 ms |
| `./dom`: 256 rows into a table of 10,000 rows, script | 30 | – | 5.08 ms | – | 4.31 ms |
| `./dom`: the same with layout | 30 | – | 20.1 ms | – | 12.2 ms |
| `./dom`: mount 10,000 nodes, script | 30 | – | 32.5 ms | – | 14.4 ms |
| Main entry: `renderKeyed` after one replace in 128 items, script and layout | 1,000 | 0.065 ms | 0.065 ms | 0.045 ms | 0.045 ms |

The wall time of the data change with 1,000 readers was 69 ms at p95 and 1.9 ms at the median. That p95 is above our target of 10 ms. The CPU value above meets it, and the wall time was not measured on a quiet machine yet.

The paths of 0.1.0 were also compared in one process, old and new in turn, 60 rounds, CPU time. The median ratio of 16 paths is 0.93 to 1.08, and the old version against itself gives 0.97 to 1.04.

## v0.4.0 vs v0.3.0

Measured in one process in turn (`node bench-v04.mjs <0.3.0-checkout> --browser`) on Node.js v26.8.2, Apple M5 Pro, Chrome 160.0.8195.45. The table is the middle one of three runs, in the order of H1. Primary paths H1, H2, and H2b compare end-to-end streaming workloads: 0.3.0 has no streaming compiler, so its host re-parses and sends a snapshot per chunk. S4, S4b and S4c compare the same incremental operations. Only S4b and S4c also have the **same input** on both sides, so they are the like-for-like numbers of the session: 2.3x for host objects and 1.5x to 1.6x for JSON text in the three runs. S4 (6.3x to 6.6x) shows what the direct way from `./compile` to a session in the same page adds. S1, S2 and S3 use that direct way too, and F1, F2 and F3 are the same paths with the same input on both sides.

| Path | What | n | 0.3.0 median | 0.4.0 median | 0.4.0 p95 | Speedup |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| H1 | Stream 907 chunks to 240 nodes (`./compile` vs per-chunk snapshot, CPU) | 12 | 137.717 ms | 1.387 ms | 1.765 ms | **99.3x** |
| H2 | Stream 907 chunks to `./dom` in Chrome, layout after each chunk (wall) | 9 | 128.985 ms | 11.760 ms | 14.420 ms | **11x** |
| H2b | Stream 907 chunks to `./dom` vs raw HTML rewritten per chunk in Chrome (wall) | 9 | 197.900 ms | 10.865 ms | 12.420 ms | **18.2x** |
| H3 | 256 inserts at the front of 9,744 siblings, JSON text (CPU) | 40 | 2.748 ms | 0.173 ms | 0.202 ms | **15.9x** |
| H4 | One data write with 1,000 readers (CPU) | 200 | 0.347 ms | 0.017 ms | 0.036 ms | **20.4x** |
| H5 | 100 events beside 1,000 buttons, `inputRetention: "visible"` (CPU) | 20 | 56.732 ms | 0.207 ms | 0.258 ms | **274.1x** |
| S1 | Start with 10,000 nodes, in process (CPU) | 40 | 9.087 ms | 0.937 ms | 1.707 ms | **9.7x** |
| S2 | 1,000 events with one `set`, in process (CPU) | 40 | 2.999 ms | 0.265 ms | 0.467 ms | **11.3x** |
| S3 | 1,000 appended chunks in process, listener reads (CPU) | 40 | 3.015 ms | 0.446 ms | 0.530 ms | **6.8x** |
| S4 | The same 597 small operations as H1 makes, listener reads. 0.4.0 gets them in the form in which `./compile` hands them over, which needs no copy and no check of the form (CPU) | 200 | 2.107 ms | 0.334 ms | 0.676 ms | **6.3x** |
| S4b | The same operations as S4, as host objects on both sides (CPU) | 200 | 2.110 ms | 0.932 ms | 1.226 ms | 2.3x |
| S4c | The same operations as S4, as JSON text on both sides (CPU) | 200 | 1.213 ms | 0.782 ms | 1.258 ms | 1.6x |
| S5 | One data write, 1,000 readers, listener reads each view (CPU) | 200 | 0.383 ms | 0.087 ms | 0.094 ms | **4.4x** |
| F1 | Start with 10,000 nodes from JSON text (CPU) | 40 | 5.023 ms | 2.288 ms | 3.593 ms | 2.2x |
| F2 | 1,000 events with one `set`, JSON text (CPU) | 40 | 1.687 ms | 0.982 ms | 1.148 ms | 1.7x |
| F3 | 1,000 events with one `set` as host objects (CPU) | 40 | 3.081 ms | 1.204 ms | 1.341 ms | 2.6x |
| F4 | 100 writes to one item of an array of 10,000 (CPU) | 20 | 16.198 ms | 0.273 ms | 0.438 ms | 59.3x |
| F5 | First event after `completed`, 1,000 buttons (CPU) | 30 | 0.502 ms | 0.126 ms | 0.143 ms | 4x |
| F6 | Mount 10,000 text nodes in Chrome (wall) | 9 | 23.125 ms | 21.805 ms | 22.360 ms | 1.1x |

`node bench-wide.mjs` on 0.4.0: `./tree` 256 front inserts p50 0.657 ms / p95 1.050 ms; `./surface` 256 front inserts p50 0.163 ms / p95 0.193 ms; `./surface` 100 single-text events p50 0.126 ms / p95 0.147 ms.

The 240-node answer of H1 has 10,880 bytes as tags and Markdown (707 after gzip), 19,306 as protocol JSON (1,504), and 8,770 as bare HTML (556). The HTML has the same words and tags, and no style, state or behavior.

## v0.5.0 vs v0.4.0

Measured on M5 Pro (15 cores, macOS 27.3.0), Node.js v26.8.2, Chrome 160.0.8195.45 against baseline v0.4.0 (`81a194f`).

**Cost of small updates: v0.5.0 is slower, by 0 to 7% at the median without `validateSurface` and by 2 to 8% with it.** The limit for a change is 10%. `81a194f` and v0.5.0 ran in turn in one process with the same input, and the order changed in each round. "Noise" is a second copy of `81a194f`. Each value is the median of the processes, and a percentage compares with `81a194f` in the same process. The load average was 5 to 7 on 15 cores, so the machine was not idle.

| Workload | Build | CPU median | CPU p95 | Wall median | Wall p95 | CPU median, change | CPU p95, change |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| One session: 100 texts, 50 `set` events, `"scope"` | `81a194f` | 0.106 ms | 0.131 ms | 0.105 ms | 0.129 ms | – | – |
| | Noise | 0.105 ms | 0.131 ms | 0.104 ms | 0.129 ms | 0.0% | 0.0% |
| | v0.5.0 | 0.105 ms | 0.126 ms | 0.104 ms | 0.125 ms | 0.0% | -5.0% |
| | v0.5.0 with a validator | 0.108 ms | 0.131 ms | 0.107 ms | 0.130 ms | +2.9% | -2.2% |
| The same, `"visible"` | `81a194f` | 0.114 ms | 0.135 ms | 0.113 ms | 0.134 ms | – | – |
| | Noise | 0.114 ms | 0.134 ms | 0.112 ms | 0.133 ms | 0.0% | 0.0% |
| | v0.5.0 | 0.115 ms | 0.136 ms | 0.114 ms | 0.134 ms | +0.9% | 0.0% |
| | v0.5.0 with a validator | 0.118 ms | 0.138 ms | 0.117 ms | 0.137 ms | +3.6% | +1.6% |
| 100 events that each change one text, JSON text, 100 nodes | `81a194f` | 0.102 ms | 0.141 ms | 0.101 ms | 0.140 ms | – | – |
| | Noise | 0.103 ms | 0.132 ms | 0.102 ms | 0.131 ms | 0.0% | -2.3% |
| | v0.5.0 | 0.105 ms | 0.141 ms | 0.104 ms | 0.141 ms | +4.1% | +2.4% |
| | v0.5.0 with a validator | 0.106 ms | 0.138 ms | 0.105 ms | 0.137 ms | +3.9% | 0.0% |
| The same, 10,000 nodes | `81a194f` | 0.135 ms | 0.163 ms | 0.134 ms | 0.161 ms | – | – |
| | Noise | 0.135 ms | 0.161 ms | 0.134 ms | 0.162 ms | -0.6% | +0.9% |
| | v0.5.0 | 0.138 ms | 0.165 ms | 0.137 ms | 0.164 ms | +2.5% | +1.7% |
| | v0.5.0 with a validator | 0.147 ms | 0.177 ms | 0.146 ms | 0.179 ms | +8.4% | +7.4% |

The first two workloads have 7 processes of 2,000 rounds after a warmup of 300, and the last two have 9 processes of 600 after 150. The validator reads `candidate.size`; a validator that does more costs more. A second set of the same runs gave median changes of -0.8% to +3.0% without a validator and +1.7% to +7.2% with one, and p95 changes of at most +4.9% and +8.2%.

**100,000 × 10 (1,000,000 logical cells) virtualized grid in Chrome 160 (`CHROME_BIN=... node tests/virtual-table-browser.mjs`, 2,500 measured samples across 5 workloads after 50 warmup each, unmodified `DEFAULT_LIMITS`):**

- Max simultaneously mounted DOM cells (`gridcell` + `columnheader`): **300** (limit: 2,000)
- Max active nodes in Protocol 2 surface: **30** (max patch ops in one event: **56**, protocol rejections: **0**)
- Combined update & scroll latency (2,500 samples): **p50 0.3 ms**, **p95 2.1 ms** (limit: 16 ms)
- Focus losses across scrolling, keyboard navigation, and 500 live `refresh` updates: **0**

**`node bench-wide.mjs`, 30 runs of each build in turn, one process for each run (CPU, median of the runs):**

| Path | `81a194f` median / p95 | v0.5.0 median / p95 | Median, change | Noise |
| --- | ---: | ---: | ---: | ---: |
| `./surface`, 100 events that each change one text | 0.137 / 0.154 ms | 0.145 / 0.167 ms | +6.6% | +0.4% |
| `./surface`, one event with 256 inserts at the front | 0.185 / 0.233 ms | 0.181 / 0.232 ms | -2.2% | -1.6% |
| `./tree`, one batch of 256 inserts at the front (no change in the code) | 0.700 / 1.128 ms | 0.710 / 1.050 ms | +1.4% | +1.0% |

A run has only 60 rounds, so the start of the process counts more here than in the first table.

## Memory

Bytes allocated for one local update, median of 30 windows without a garbage collection.

| What | Before | After |
| --- | ---: | ---: |
| `./tree` session: replace one leaf of 10,000 siblings | 87,313 | 87,314 |
| `./tree` session: replace one leaf of 10,000 nodes in groups | 2,101 | 2,196 |
| `./tree` session: change the title of a group with 99 children | 69,777 | 36,524 |
| `./surface`: `receive` of one `set`, 10,000 siblings | – | 2,908 |
| `./surface`: the same, 10,000 nodes in groups | – | 2,881 |

`./tree` returns a plain array of children, so a wide list costs its width. `./surface` does not. Its 3 KB include the parsed event, the checks, the change and the result. We wanted 1,000 bytes and did not reach it.

One million updates of one session left 471 KB more on the heap. A run of 600 seconds in real time, with 121,462 events, 1% lost and 5% repeated, ended with 0 wrong states and no heap growth (-0.014 MB).

## Bytes on the wire

| What | Before | After |
| --- | ---: | ---: |
| Stream a text of 4,096 characters, 8 at a time | 1,137,958 (main entry) | 74,534 (`append` in `./surface`) |
| Change the title of a group with 1,000 children | 44,873 | 53 (one `set` operation) |
| 1,000 protocol 1 updates as JSON, and as a compact frame | 186,677 | 69,788 |

The first two rows compare the old operation with the new one. The last row compares two forms of the same events, and both exist since 0.1.0.

## Size

Bytes after gzip. "Shipped" is the entry with every file that it imports, measured directly from `dist/` (`tests/size.test.mjs`). "Minified, 0.2.1" is historical (bundled with esbuild 0.28.1 at 0.2.1, before 0.3.0–0.5.0 additions). React is not included.

| Entry | Shipped, 0.1.0 | Shipped, 0.2.1 | Shipped, 0.3.0 | Shipped, 0.4.0 | Shipped, 0.5.0 (`b493a62`) | Shipped, current | Budget | Minified, 0.2.1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `./surface` | – | 32,433 | 33,363 | 41,492 | 43,376 | 43,502 | 44,678 | 23,572 |
| `./compile` | – | – | – | 37,344 | 43,213 | 44,301 | 44,509 | – |
| `./dom` | – | 15,309 | 15,502 | 31,306 | 31,306 | 31,656 | 32,136 | 10,844 |
| `./dom-core` | – | – | – | – | – | 16,557 | 16,693 | – |
| `./theme` | – | – | – | 6,663 | 6,663 | 6,665 | 6,767 | – |
| `./react` | – | 1,868 | 1,937 | 2,281 | 15,778 | 16,174 | 16,252 | 1,402 |
| `./inspect` | – | 3,143 | 3,191 | 6,364 | 6,387 | 6,389 | 6,555 | 2,600 |
| `.` | 27,338 | 33,992 | 33,992 | 34,055 | 34,055 | 33,992 | 34,548 | 23,921 |
| `./events` | 4,413 | 3,905 | 3,905 | 3,905 | 3,905 | 3,905 | 4,022 | 2,979 |
| `./tree` | 10,837 | 14,734 | 14,734 | 14,752 | 14,752 | 14,734 | 15,053 | 8,497 |

### Split comparison (`./dom` -> `./dom-core` and `./surface` audit)

Measured directly from `dist/` with Node.js `zlib.gzipSync` for a simple answer with text, a table, and two buttons:

| Entry / Combination | Before (raw / gzip) | After (raw / gzip) | Gzip delta |
| --- | ---: | ---: | ---: |
| `./dom` (all 25 components, unchanged exports) | 138,839 B / 31,367 B | 140,198 B / 31,656 B | +289 B (+0.9%, incl. IME/a11y fixes; under 32,136 B budget) |
| `./dom-core` (13 core components, no extended primitives) | 138,839 B / 31,367 B (`./dom`) | 72,939 B / 16,557 B | **-14,810 B (-47.2% vs baseline; -47.7% vs final `./dom`)** |
| `./surface` + `./dom-core` vs `./surface` + `./dom` (separate gzip sum) | 74,869 B | 60,059 B | **-14,810 B (-19.8% vs baseline; -20.1% vs final `./dom`)** |
| `./surface` + `./dom-core` vs `./surface` + `./dom` (single gzip stream) | 74,438 B | 59,661 B | **-14,777 B (-19.9% vs baseline; -20.2% vs final `./dom`)** |
| `./surface` checkpoint/restore split (measured, NOT split) | 189,276 B / 43,502 B | 177,877 B / 40,942 B | -2,560 B (**-5.88%**, below 10% threshold; left in `./surface`) |

Other isolated `./surface` subsystems were also measured below 10% each: protocol 1 `events.js` helper dependency (-2,797 B / -6.43%), `toFlatState` (-1,160 B / -2.67%), local reactive state (-1,065 B / -2.45%), the 12 v0.4 catalog entries (-396 B / -0.91%), and `validateSurface` (-346 B / -0.80%).

| A page that imports only (historical, esbuild 0.28.1 at 0.2.1) | Minified, 0.1.0 | Minified, 0.2.1 |
| --- | ---: | ---: |
| `createSurfaceSession` and `mountSurface` | – | 33,004 |
| `createSurfaceSession` and `Surface` | – | 23,679 |
| `apply` and `renderKeyed` | 10,052 | 11,559 |
| `createTreeSession` | 3,524 | 8,080 |

We wanted `./surface` at 18,432 bytes, `./dom` at 14,336 bytes, `./inspect` at 3,072 bytes and the file `tree.js` at 9,216 bytes (it has 11,115). All four targets are missed: checkpoints, the action list, recovery, the checks of what the user sees, the redaction by position and the new tree operations need the code.
`tests/size.test.mjs` fails when an entry grows by more than 3%. Version 0.2.1 added 285 bytes to `./surface`, 353 to `./dom` and 16 to `./react` and kept the limits of 0.2.0 (`./surface` had 22 bytes left and `./dom` 70). Version 0.3.0 added 930 bytes (+2.9%) to `./surface` (budget raised to 34,364), 193 bytes (+1.3%) to `./dom` (budget raised to 15,967), 69 bytes (+3.7%) to `./react` (budget raised to 1,995), and 48 bytes (+1.5%) to `./inspect` (budget kept at 3,237); `.`, `./events`, and `./tree` are unchanged. The limits rose because host-controlled scope isolation (`scope`, `setScope`, scoped action ids, checkpoint scope checks, and `missing_epoch`), `inputRetention: "visible"`, password and metadata redaction, and the `./dom` and `./react` focus, IME composition, and view-keyed remount fixes operate on internal session and renderer state and cannot be built safely outside the library.
Version 0.4.0 adds local values, 12 components, and the faster store to `./surface` (41,492 bytes, +24.4%, budget 42,702), the streaming compiler and expression engine in `./compile` (37,344 bytes, budget 37,822), the 12 new DOM primitives plus cached attribute/focus checks in `./dom` (31,306 bytes, +101.9%, budget 32,136), the opt-in semantic stylesheet in `./theme` (6,663 bytes, budget 6,767), child-to-parent incremental listener dispatch in `./react` (2,281 bytes, +17.8%, budget 2,350), and `describeSurface`/`createNativeAdapter` plus new enum redaction in `./inspect` (6,364 bytes, +99.4%, budget 6,555). `.`, `./events`, and `./tree` remain within their existing budgets.
Version 0.5.0 (`b493a62`) added whole-surface atomic `validateSurface` rollback to `./surface` (43,376 bytes, +4.5%, budget 44,678), `compilePlainTable` and shared `table-text.js` to `./compile` (43,213 bytes, +15.7%, budget 44,509), and `ComparableTableCard`, `createTableWindow`, and `VirtualizedTable` to `./react` (15,778 bytes, budget 16,252). Follow-up PR #2 fixes and the `./dom-core` split + cross-browser IME/a11y fixes bring shipped gzip sizes to `./surface` 43,502 B, `./compile` 44,301 B, `./dom` 31,656 B, `./dom-core` 16,557 B (budget 16,693), `./theme` 6,665 B, `./react` 16,174 B, `./inspect` 6,389 B, `.` 33,992 B, `./events` 3,905 B, and `./tree` 14,734 B — all within their existing budgets without raising any prior limit.

## What to expect at scale

- `replay` of the main entry keeps every snapshot by default: 130 MB after 100,000 events with 128 items. Set `maxSnapshots`.
- The writable default of `patchTree` copies the whole tree for each call: 1.3 MB for 10,000 nodes. Use a session.
- One update of 100,000 siblings in `./tree` took 1.2 ms of CPU time at p95 for a replacement and 8.7 ms for an insert or a removal. Groups avoid it.
- A table of 10,000 rows needs time for layout. Show fewer rows, or replace `table` with a component that draws only the visible ones.

## Measure it yourself

The tables come from harnesses that are not part of this repository. These commands are, and they repeat the main points:

```sh
node bench-wide.mjs
npm run test:performance
npm run bench
node bench-latency.mjs grouped
```

| Command | What it measures |
| --- | --- |
| `node bench-wide.mjs [checkout]` | The wide list of the first table, for `./tree` and `./surface`. The tree batch: a median of 1.4 to 1.7 ms and a p95 of 2.1 to 5.3 ms in five runs, and 127 to 187 ms and 175 to 199 ms in four runs with the checkout of `5c7de43`. |
| `npm run test:performance` | `bench-extended.mjs`: the paths of 0.1.0 against commit `8dcabf9`, in turn, with memory and limits |
| `npm run bench` | `bench.mjs`: the same idea against the older commit `a27f926` |
| `node bench-latency.mjs grouped` or `flat` | The latency of single tree updates. Each took about 5 minutes on the busy machine. |

`bench-extended.mjs` and `bench.mjs` read the old commit from Git, so they need a clone with its full history. To compare with 0.1.0, make a second checkout:

```sh
git worktree add --detach ./.baseline 5c7de43
node bench-wide.mjs ./.baseline
git worktree remove ./.baseline
```
