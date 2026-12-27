# Performance

These are development machine numbers. They are not from a phone, a slow laptop or a user's session. Measure your own interface before you decide anything.

| | |
| --- | --- |
| Before | 0.1.0, commit `5c7de43` |
| After | Speed and memory: commit `88a4514`, before 0.2.0 was released. The released version checks more before an action is sent: the two in turn gave median ratios of 0.98 to 1.16 for one `set` and 0.99 to 1.02 for the batch of 256 inserts, and one version against itself 0.98 to 1.07. Shipped gzip sizes: 0.3.0 (minified bundles last measured with esbuild 0.28.1 at 0.2.1). |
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

Bytes after gzip. "Shipped" is the entry with every file that it imports, measured directly from `dist/` (0.3.0). "Minified" is bundled with esbuild 0.28.1 (last measured at 0.2.1). React is not included.

| Entry | Shipped, 0.1.0 | Shipped, 0.2.1 | Shipped, 0.3.0 | Minified, 0.2.1 |
| --- | ---: | ---: | ---: | ---: |
| `./surface` | – | 32,433 | 33,363 | 23,572 |
| `./dom` | – | 15,309 | 15,502 | 10,844 |
| `./react` | – | 1,868 | 1,937 | 1,402 |
| `./inspect` | – | 3,143 | 3,191 | 2,600 |
| `.` | 27,338 | 33,992 | 33,992 | 23,921 |
| `./events` | 4,413 | 3,905 | 3,905 | 2,979 |
| `./tree` | 10,837 | 14,734 | 14,734 | 8,497 |

| A page that imports only | Minified, before | Minified, after |
| --- | ---: | ---: |
| `createSurfaceSession` and `mountSurface` | – | 33,004 |
| `createSurfaceSession` and `Surface` | – | 23,679 |
| `apply` and `renderKeyed` | 10,052 | 11,559 |
| `createTreeSession` | 3,524 | 8,080 |

We wanted `./surface` at 18,432 bytes, `./dom` at 14,336 bytes, `./inspect` at 3,072 bytes and the file `tree.js` at 9,216 bytes (it has 11,115). All four targets are missed: checkpoints, the action list, recovery, the checks of what the user sees, the redaction by position and the new tree operations need the code.
`tests/size.test.mjs` fails when an entry grows by more than 3%. Version 0.2.1 added 285 bytes to `./surface`, 353 to `./dom` and 16 to `./react` and kept the limits of 0.2.0 (`./surface` had 22 bytes left and `./dom` 70). Version 0.3.0 added 930 bytes (+2.9%) to `./surface` (budget raised to 34,364), 193 bytes (+1.3%) to `./dom` (budget raised to 15,967), 69 bytes (+3.7%) to `./react` (budget raised to 1,995), and 48 bytes (+1.5%) to `./inspect` (budget kept at 3,237); `.`, `./events`, and `./tree` are unchanged. The limits rose because host-controlled scope isolation (`scope`, `setScope`, scoped action ids, checkpoint scope checks, and `missing_epoch`), `inputRetention: "visible"`, password and metadata redaction, and the `./dom` and `./react` focus, IME composition, and view-keyed remount fixes operate on internal session and renderer state and cannot be built safely outside the library.
The next version adds local values, 12 components and the faster store to `./surface`: 7,590 bytes (+23%), budget 42,182. `./inspect` got 148 bytes (+4.6%), budget 3,440. The new entry `./compile` has 36,042 bytes with its imports, budget 37,124. The other entries are unchanged.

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
