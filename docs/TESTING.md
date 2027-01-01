# Testing

Run everything from the repository root with Node.js 22 or newer.

```sh
npm ci
npm run typecheck
npm test
```

## Commands

The time is one run on a busy development machine (Apple M5 Pro), with the build.

| Command | Time | What it proves |
| --- | ---: | --- |
| `npm run test:smoke` | 35 s | Legacy `example.mjs`, `examples/headless.mjs`, and `examples/end-to-end-card/run.mjs` run. |
| `npm test`, `npm run test:regression` | 52 s | Build, then every test in `test.mjs` and `tests/*.test.mjs` |
| `npm run test:integration` | 75 s | Six scripts in a real Chromium: the main entry, a composition, `./dom` with `./react`, `inspector.html` and the quick start of the README, `ComparableTableCard`, `VirtualizedTable` (100k × 10), and the project site. Needs `CHROME_BIN`. |
| `npm run test:cross-browser` | 25 s | `tests/cross-browser-ime-a11y.mjs`: runs `replay.html`, `inspector.html`, Chinese/Japanese IME + live updates, and ARIA checks across Chrome, Firefox, and WebKit (Playwright WebKit or native WebKitGTK 4.1 on Linux). |
| `npm run test:compatibility` | 75 s | Packs the archive and installs it in empty folders, with and without React. Consumers of 0.1.0, 0.2.0, 0.4.0, and 0.5.0 compile and run, and the README's first copy-paste `card.mjs` runs verbatim. |
| `npm run test:performance` | 54 s | Old and new paths in turn. Needs the full Git history. |
| `npm run test:stress` | 51 s | 30 seconds of events in real time with loss, repeats, late events and a busy user |
| `npm run test:soak` | 10 min | The same for 600 seconds with a reload each minute. The heap must not grow by more than 2 MB. |

Run `node examples/palette-scopes.mjs` for a side-by-side demonstration of same-scope multi-step retention, cross-scope isolation via `setScope`, `inputRetention: "visible"` vs `"scope"`, and password redaction across checkpoints, snapshots, recordings, and traces.

Set `CHROME_BIN` to the Chrome or Chromium executable for the full suite. The two table scripts can also use Playwright’s browser.

```sh
npm run test:integration
```

For fault injection alone, run the tests with bad events, failures at every position of a batch, and callbacks that throw:

```sh
node --test tests/surface-order.test.mjs tests/surface-tree.test.mjs tests/flat-recovery.test.mjs tests/tree-operations.test.mjs
```

The test of checkpoints from version 0.2.0 reads that version from the Git history. Without the history it is skipped, and in CI it fails, so the workflow fetches the whole history.

Two long random tests have a switch for quick local work: `SURFACE_RANDOM_OPS` (100,000 operations) and `SURFACE_SCHEDULES` (10,000 orders). Do not lower them in CI.

## Which file tests what

| File | Content |
| --- | --- |
| `test.mjs`, `tests/tree-events.test.mjs`, `tests/renderer-conflicts.test.mjs` | The contract of 0.1.0. Do not edit these to make a change pass. |
| `tests/surface-order.test.mjs` | Order, gaps, epochs, buffers, callbacks (invariants 1, 2, 3, 10, 12) |
| `tests/surface-tree.test.mjs` | Operations, rollback, identity, data, limits (1, 4, 10) |
| `tests/surface-inputs.test.mjs` | User values, conflicts, passwords (5, 8) |
| `tests/surface-actions.test.mjs` | Action list, retry, timeouts, abort (6, 7) |
| `tests/surface-compat.test.mjs` | Newer messages, hostile input, checkpoints, trace, downgrade (8, 9, 11) |
| `tests/surface-state.test.mjs` | Local values: defaults, choices, local actions, limits, checkpoints (4, 5, 6, 10, 11) |
| `tests/expr.test.mjs`, `tests/compile.test.mjs` | The expression language, and the text of a model in every split |
| `tests/redteam.test.mjs` | Hostile text: markup, prototypes, work without end, open tags, spoofed events and actions, passwords, and 2,000 random documents. `COMPILE_FUZZ` changes the number. (5, 6, 9, 10, 11) |
| `tests/perf-v04.test.mjs` | The same answers as 0.3.0 for 100,000 random operations, frozen results, and growth of the cost |
| `tests/surface-scope.test.mjs` | Host scopes, `setScope`, `inputRetention: "visible"`, password redaction, `missing_epoch` (5, 6, 7, 11, 13) |
| `tests/surface-adversarial.test.mjs` | Seeded multi-scope traces across fixed and shuffled orders, five-surface isolation checks, and independent controls (5, 6, 7, 11, 13) |
| `tests/dom-surface.test.mjs`, `tests/dom-core.test.mjs`, `tests/dom-ime-crossbrowser.test.mjs`, `tests/surface-browser.mjs`, `tests/cross-browser-ime-a11y.mjs` | `./dom`, `./dom-core` (simulated DOM; shares `src/dom-engine.ts`), and `./react` on a simulated DOM, plus `./dom`, `replay.html`, and `inspector.html` across Chrome, Firefox, and WebKitGTK (IME, ARIA) |
| `tests/drafts-survive.test.mjs` | 10,000 random schedules (`SURFACE_DRAFT_SCHEDULES`) of update, typing/IME, focus, table sorting, reconnecting, and single-execution action clicks (1, 2, 5, 6, 7) |
| `tests/dom-scope-ime.test.mjs` | `./dom` opening-bound controls, deferred composition cleanup, focus recovery, password conflict masking, and `./react` view-keyed remounting (8, 13) |
| `tests/flat-recovery.test.mjs`, `tests/flat-input.test.mjs` | New options of the main entry |
| `tests/tree-operations.test.mjs` | New operations of `./tree` against a simple reference tree |
| `tests/surface-validation.test.mjs` | Whole-surface `validateSurface`, re-entrancy guards, cleanup failures, `restore` validation, and 100,000 injected faults (`SURFACE_VALIDATION_FAULTS`, seed 20261230) against a twin session (1, 4, 5, 11) |
| `tests/plain-table.test.mjs` | `compilePlainTable` Markdown & JSON parsing, unit canonicalization, non-quantity exclusions, unsafe content, 256-row batching, replay idempotency, and shared parser reuse (9, 10) |
| `tests/comparable-table.test.mjs`, `tests/comparable-table-browser.mjs` | `ComparableTableCard` zero-based bars, local sort (`aria-sort`), 44px hit targets, 390px/1280px light/dark/forced-colors, and disconnect/replay single-card rendering |
| `tests/virtual-table.test.mjs`, `tests/virtual-table-browser.mjs` | `createTableWindow` + `VirtualizedTable` 100,000 × 10 under unmodified `DEFAULT_LIMITS`: a full sweep that sends all 1,000,000 cells through a session and compares each one, cells and events over a limit, ARIA grid & Chromium AXTree semantics, keyboard navigation, <= 2,000 mounted cells, <= 16 ms p95, and 0 focus loss |
| `tests/inspect.test.mjs`, `tests/interfaces.test.mjs` | Recorder, redaction and inspector, and nine complete interfaces |
| `tests/size.test.mjs` | The size budgets |
| `tests/docs.test.mjs` | Every code sample runs, every public name and code is documented, every link has a target, and every lockfile has public addresses only |
| `tests/front-door.mjs`, `tests/front-door.test.mjs`, `tests/packed-consumer.mjs`, `fixtures/consumer*.mts` | The packed archive and README install line + first-step verification against the pinned commit |

The numbers are those of the [invariants](ARCHITECTURE.md#invariants). Random tests use the seed 20261223, so a failure repeats.

Do not put time limits into unit tests. Count changed nodes, renders and handlers instead, and use the benchmarks for time. [How to measure](PERFORMANCE.md#measure-it-yourself)

## Built files

`dist/` is in Git, because an installation from GitHub needs it. After a build it must not differ:

```sh
npm run build
test -z "$(git status --porcelain -- dist)"
```

## Project site

```sh
node site/check.mjs --only static
node site/aeo-gen.mjs --check
node site/aeo-audit.mjs
```

`site/browser-test.mjs` clicks through the site in a browser and measures the contrast of every live text with a light and a dark system. It is a part of `npm run test:integration`. Alone, and with an address when you want to test a server:

```sh
CHROME_BIN="/path/to/chrome" node site/browser-test.mjs
```

What no test covers is in [COMPATIBILITY.md](COMPATIBILITY.md).
