# Working on Open GenUI Protocol

**Purpose.** Turn a stream of untrusted JSON events into an interactive interface that stays usable while it changes, and give the host one safe place where actions run. The library has no transport, storage, authorization or styles.

If you only use the package, read [README.md](README.md) and [docs/PROTOCOL.md](docs/PROTOCOL.md). If you change it, read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and go on here.

## Map

| Path | Content |
| --- | --- |
| `src/surface.ts` | The session: order, user values, actions, checkpoint. Entry `./surface` |
| `src/surface-types.ts` | Every public type of the session. Start here. |
| `src/protocol.ts`, `src/live-tree.ts`, `src/components.ts`, `src/actions.ts` | Reader, store, catalog rules, action list. Internal |
| `src/catalog.ts` | The 25 core components |
| `src/compile.ts`, `src/expr.ts`, `src/table-text.ts`, `src/plain-table.ts`, `src/plain-table-types.ts` | Entry `./compile`: text of a model and plain Markdown/JSON tables to events. They import `protocol.ts` and `events.ts`, never the session. |
| `src/dom.ts`, `src/dom-core.ts`, `src/dom-engine.ts`, `src/dom-primitives.ts`, `src/theme.ts`, `src/sandbox-css.ts`, `src/react.ts`, `src/react-comparable-table.ts`, `src/react-virtual-table.ts`, `src/table-window.ts`, `src/inspect.ts`, `src/native-adapter.ts` | Entries `./dom`, `./dom-core`, `./theme`, `./react`, `./inspect`. They import only types from the session. |
| `src/index.ts`, `src/events.ts` | Protocol 1. Entries `.` and `./events` |
| `src/tree.ts` | Entry `./tree`. The session does not use it. |
| `dist/` | Built and committed. Never edit it. |
| `fixtures/`, `tests/`, `test.mjs` | [Which file tests what](docs/TESTING.md#which-file-tests-what) |
| `site/` | Public pages. `entity.json` has the facts, `aeo-gen.mjs` writes the generated files. |
| `docs/` | One subject for each page. The table in the README names them. |

## Commands

```sh
npm ci
npm run typecheck
npm test
```

Before you say that a change is done, also run `npm run test:compatibility`, and `npm run test:integration` with `CHROME_BIN` when a renderer or a page changed. [All commands](docs/TESTING.md#commands)

## What must not change

- The [13 invariants](docs/ARCHITECTURE.md#invariants).
- Exports, options, error codes and results of 0.1.0, and `fixtures/consumer.mts` as it is.
- The strictness of protocol 1. A tolerant rule belongs in `./surface`.
- Stored and sent formats: protocol 1 events, compact frame version 1, `SurfaceCheckpoint` version 1, `Recording` version 1. A new field is optional. Anything else needs a new version number.
- How an action id is made (`src/actions.ts`). A service compares ids of old and new versions.
- No runtime dependency, no network, no storage, no `innerHTML`.
- Every buffer has a limit and an answer for the case that it is full.

## Budgets

| Budget | Limit | Check |
| --- | --- | --- |
| Size of each entry | The value in `tests/size.test.mjs`: the measured size plus 3% | `npm test` |
| One legal event in a list of 10,000 | 10 ms of CPU time at p95 on the development machine | `node bench-wide.mjs` |
| Old paths against the version before your change | At most 10% slower at the median | `bench-latency.mjs` and `bench-wide.mjs`, in both checkouts |
| Heap after 10 minutes | At most 2 MB more | `npm run test:soak` |

If a needed change passes a size limit, measure again and change the number in the same commit. Say so in the changelog.

## Add a component

1. Add it to `src/catalog.ts`. Use `owns` for the one property that the user controls and `emits` when it starts an action.
2. Draw it in `src/dom.ts`, and disabled when the view has no `input` or no `action`. If the user's value names something that can go away, such as a row, add the check to `isOffered` in `src/components.ts`. Add its closed lists of values to `ENUMS` in `src/inspect.ts`, or the recorder replaces them.
3. Add cases to `tests/dom-surface.test.mjs` and to the matrix in `tests/surface-browser.mjs` when it has a control.
4. Add the row in [docs/PROTOCOL.md](docs/PROTOCOL.md#components) and in the native table of [docs/RENDERERS.md](docs/RENDERERS.md).

## Add an operation or a field to the protocol

1. An older consumer skips it. Decide whether that is safe. If not, the producer sends `must: true`.
2. Change `src/surface-types.ts`, the reader in `src/protocol.ts`, the store in `src/live-tree.ts` with its undo step, and the redaction in `src/inspect.ts`.
3. Test it at every position of a refused batch, and in the random test against the simple tree (`tests/surface-tree.test.mjs`).

## Release

There is no registered npm package. A release is a commit on `main` that the README names.

1. Set `version` in `package.json` and in `package-lock.json`, and write the section in `CHANGELOG.md`.
2. Run the commands above on Node.js 22, 24 and 26, then `node site/aeo-gen.mjs` and the [site checks](docs/TESTING.md#project-site). Note that if `version` or the README's entry list changed, `tests/front-door.test.mjs` and `site/aeo-audit.mjs` will report the old pin until step 3.
3. Commit. Then run `node site/pin.mjs <that commit>` and `node site/aeo-gen.mjs`, and commit that alone. It puts the full id into every install command. After the pin commit, re-run `npm test`, `node tests/front-door.mjs --strict-dist`, and `node site/aeo-audit.mjs`. Keep the pinned commit in the history: merge without a squash, or pin again.
4. Push both commits together, because the pages go out from `main`. After the push, wait for both workflows. Install the new address in an empty folder and open the quick start.

## Known traps

- `fixtures/browser-ime.mjs` and hosts without a bundler load `index.js`, `events.js` and `tree.js` as three files. A new import in one of them breaks these hosts.
- `./dom` handles `updated`, then `placed`, then `removed`. Another order loses the focus of a node that leaves a removed container.
- Full Chrome asks for `/favicon.ico`. A test server without an answer counts as a page error.
- `tests/surface-browser.mjs` uses the first `css` block of `docs/RENDERERS.md` and the first `html` block of the README.
- A test on a simulated DOM does not prove focus, selection or a composition. Use Chromium.
- The wall time of a busy machine says nothing about 10 ms. Compare CPU time, old and new in turn.
- `process.threadCpuUsage` needs Node.js 23.9 or newer.

Use synthetic data only. Do not depend on a sibling checkout, an account or a private address. Check a changed `package-lock.json`: each address must be `registry.npmjs.org`.
