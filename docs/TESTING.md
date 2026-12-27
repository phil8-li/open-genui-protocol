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
| `npm run test:smoke` | 35 s | The two examples run. |
| `npm test`, `npm run test:regression` | 52 s | Build, then every test in `test.mjs` and `tests/*.test.mjs` |
| `npm run test:integration` | 56 s | Four scripts in a real Chromium: the main entry, a composition, `./dom` with `./react`, `inspector.html` and the quick start of the README, and the project site. Needs `CHROME_BIN`. |
| `npm run test:compatibility` | 75 s | Packs the archive and installs it in empty folders, with and without React. A consumer of 0.1.0 and two of 0.2.0 compile and run. |
| `npm run test:performance` | 54 s | Old and new paths in turn. Needs the full Git history. |
| `npm run test:stress` | 51 s | 30 seconds of events in real time with loss, repeats, late events and a busy user |
| `npm run test:soak` | 10 min | The same for 600 seconds with a reload each minute. The heap must not grow by more than 2 MB. |

Run `node examples/palette-scopes.mjs` for a side-by-side demonstration of same-scope multi-step retention, cross-scope isolation via `setScope`, `inputRetention: "visible"` vs `"scope"`, and password redaction across checkpoints, snapshots, recordings, and traces.

The browser scripts look for `/usr/bin/google-chrome`. Give another path like this:

```sh
CHROME_BIN="/path/to/chrome" npm run test:integration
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
| `tests/dom-surface.test.mjs`, `tests/surface-browser.mjs` | `./dom` and `./react`, on a simulated DOM and in Chromium |
| `tests/dom-scope-ime.test.mjs` | `./dom` opening-bound controls, deferred composition cleanup, focus recovery, password conflict masking, and `./react` view-keyed remounting (8, 13) |
| `tests/flat-recovery.test.mjs`, `tests/flat-input.test.mjs` | New options of the main entry |
| `tests/tree-operations.test.mjs` | New operations of `./tree` against a simple reference tree |
| `tests/inspect.test.mjs`, `tests/interfaces.test.mjs` | Recorder, redaction and inspector, and nine complete interfaces |
| `tests/size.test.mjs` | The size budgets |
| `tests/docs.test.mjs` | Every code sample runs, every public name and code is documented, every link has a target |
| `tests/packed-consumer.mjs`, `fixtures/consumer*.mts` | The packed archive |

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
