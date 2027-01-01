# Maintenance handoff

For the next maintainer. How to work on the code is in [AGENTS.md](../AGENTS.md), why it is built this way in [ARCHITECTURE.md](ARCHITECTURE.md), and what is open in [ROADMAP.md](ROADMAP.md).

## State

Version 0.5.0 ships ten ES module entry points across two protocol generations with zero runtime dependencies (React is an optional peer for `./react`):

- **Protocol 1 (frozen contract)**: `.`, `./events`, and `./tree`, from 0.1.0. Bugfixes only; do not add new features or remove exports. Legacy `example.mjs`, root `index.html`, `fixtures/consumer.mts`, `test.mjs`, `tests/tree-events.test.mjs`, and `tests/renderer-conflicts.test.mjs` remain intact.
- **Protocol 2 (active)**: `./surface`, `./compile`, `./dom`, `./dom-core`, `./theme`, `./react`, and `./inspect`. All new work lands here.

## Checked for 0.4.0

- Streaming compiler (`./compile`) from Markdown, declarative JSX-like tags, and closed step-bounded arithmetic expressions (`./expr`) to Protocol 2 events, with async asset resolution and chunk-split determinism.
- Local reactive values (`root.state`, `state` op, `$state`, `stateKey`, `localAction`, `getState`, `setState`) and 12 new built-in components (`card`, `metric`, `badge`, `tabs`, `tab`, `slider`, `stepper`, `diff`, `timeline`, `markdown`, `diagram`, `sandbox`) with opt-in zero-specificity `./theme` stylesheet and `describeSurface` / `createNativeAdapter` in `./inspect`.
- Hot-path optimizations (P1–P13) verified against 0.3.0 (`bench-v04.mjs`), plus Node.js 22, 24, and 26 clean-clone verification and Chrome 160 integration checks.

## Checked for 0.5.0

- **Plain Table -> Comparable Card (`./compile` + `./react`)**:
  - `compilePlainTable` reuses the single shared table parser extracted into `src/table-text.ts` (zero duplicate parser).
  - `node --test tests/plain-table-corpus.test.mjs` checks 1,080 synthetic tables against fixed labels. The final heading rule changed four labels across all variants. A trailing unit makes `年份 (years)`, `Rank (%)` and `Code (kg)` measurements. The identifier word in `Cost per day` keeps it text. The test pins the SHA-256 of the serialized inputs and labels. There are 54 templates, five sets of values, two column orders and two formats (Markdown and JSON text). After the fixes, 760 true positives, 320 true negatives, no false positives or false negatives, and 0 of 20 unsafe tables accepted give 100% precision and recall on this corpus. This measures table conversion only. The labels have no independent review and the results do not estimate accuracy on real model answers.
  - Review found columns outside the templates that got a wrong bar: compact dates, releases, ticket and employee numbers, PINs, standings, `1.234 €`, and cells that contradict the heading. They are refused now and have their own tests. The list of heading words is closed, so other names of codes can still pass.
  - `ComparableTableCard` verified in real Chrome 160 across 390 px mobile and 1280 px desktop, light, dark, and `forced-colors: active` (bar borders visible without background colors), `>= 44×44 px` header button targets, keyboard navigation (`Tab`, `Enter`, `Space`), full `aria-sort` cycle (`ascending` -> `descending` -> `none`), read-only checkpoint invariance, and strictly single-card rendering across streaming disconnect & reconnect/replay.
- **Whole-Surface Atomic Validation & Rollback (`./surface`)**:
  - `validateSurface(candidate)` (`SurfaceCandidate`, `SurfaceVerdict`, `SurfaceCode` `"validation_failed"`) runs inside the commit transaction after cleanup and before notifications, guarded against host re-entrancy, and also validates each surface during `restore`.
  - 100,000 injected faults (`SURFACE_VALIDATION_FAULTS=100000`, seed `20261230`: patch errors, limits, validator refusals, validator throws, cleanup faults, re-entrant callbacks across all four surface events and held-event drains) against a twin session: **0 leaked partial states**.
  - Small updates against `81a194f`, in turn: 0 to 7% slower at the CPU median without a validator, and 2 to 8% slower with one (limit 10%). [All numbers](PERFORMANCE.md#v050-vs-v040)
- **1,000,000 Cells (100,000 × 10) Virtualized Grid (`./react`)**:
  - `createTableWindow` + `VirtualizedTable` keep `DEFAULT_LIMITS` completely unmodified (`maxNodes: 10,000`, `maxOps: 256`, `maxEventBytes: 4 MiB`), maintaining at most 120 active rows + 2 pinned rows in the surface.
  - **Protocol sweep (`tests/virtual-table.test.mjs`)**: all 1,000,000 cells go through a real session in windows of 120 rows, and each value is compared: 835 events, at most 240 operations in one, 0 refusals, 0 wrong values.
  - **Growth in Chrome (`tests/virtual-table-browser.mjs`)**: 391 calls of `setRowCount`, 256 rows more each time, bring the list to 100,000 rows. These events carry the row count and not the cells. Only rows that a test scrolls to are sent.
  - Chrome 160 on that 100,000 × 10 list: max **300** simultaneously mounted DOM cells (budget `<= 2,000`), combined p95 update/scroll latency **2.1 ms** (p50 **0.3 ms**, budget `<= 16 ms`), **0** focus losses across wheel scroll, jump scroll, keyboard navigation, and 500 live `refresh` calls, and a Chromium accessibility tree check. The corrected row numbering (header 1, data rows 2 through 100,001) is covered by static rendering tests. Screen reader behavior remains unverified.
- **End-to-End Example & Onboarding**:
  - `examples/end-to-end-card/` (zero paid model): headless `run.mjs` wired into `npm run test:smoke` + browser page using `@phil8-li/open-design-system`'s `ProposalBlock` and `DocumentLink` (pinned to `ee0f5a3`), proving disconnect/replay single-card rendering, `too_large` & `malformed_json` plain-text fallbacks, single-execution idempotency on rapid double-click, and stale revision / stale action-failure rejection.
  - `README.md` Protocol 2 `card.mjs` first step extracted and executed verbatim in a clean empty directory against the packed tarball inside `tests/packed-consumer.mjs` (static markup only, without timing the setup or fetching the install URL) alongside `consumer.mts` (0.1.0), `consumer-session.mts` (0.2.0), `consumer-v04.mts` (0.4.0), and `consumer-v05.mts` (0.5.0).
  - Full unit suite: **640 tests** (including `./dom-core`, cross-browser IME/a11y unit tests, 10,000-order `drafts-survive.test.mjs`, and pinned-commit `front-door.test.mjs`), rebuilt `dist/`, `tests/cross-browser-ime-a11y.mjs` across Chrome 159 / Firefox 162 / WebKitGTK 2.52.6, `site/check.mjs --only static`, `site/aeo-gen.mjs --check`, and `site/aeo-audit.mjs`.

## Not checked, or open gaps

- Everything that [COMPATIBILITY.md](COMPATIBILITY.md) marks as not tested: Safari as an application on macOS, physical mobile touch keypads, OS system input methods, real assistive technology / screen readers (Chrome AXTree and Playwright `ariaSnapshot` prove ARIA semantics only), and React 18 in a browser.
- `examples/end-to-end-card/` streams bare Protocol 2 events through `src/feed.mjs`; chat reply-profile envelope framing waits on `open-resumable-chat-stream` PR #1 merging `examples/reply-profile/` to `main`.
- Pre-release pin step: after merging to `main`, run `node site/pin.mjs <release commit> && node site/aeo-gen.mjs` in its own commit (see [AGENTS.md](../AGENTS.md#release)) so `node site/aeo-audit.mjs` clears the pinned-commit version check.
- Local verification ran on Node.js v26.8.2 and Chrome 160 on macOS; run CI across Node.js 22, 24, and 26 on Linux before publishing.

## Limits that come from the protocol

These are not defects in the code, and a correction needs a new version of the protocol.

- Without an `epoch`, a late copy of the first event cannot be told from a restart while a snapshot is wanted.
- Epochs have no order. The starts of two runs must arrive in order, and an unseen epoch has no known owner on the wire: the host must stop or unsubscribe the old producer before calling `setScope`.
- A lost last event leaves no gap. The producer has to send the end again after a reconnect.
- After a restore, an action with a `key` and without stored arguments needs its result or a new `key`.

## Services

| What | Where |
| --- | --- |
| Tests | [test.yml](../.github/workflows/test.yml): Node.js 22, 24 and 26, and one job with Chrome |
| Pages | [pages.yml](../.github/workflows/pages.yml): checks each pull request, publishes only from `main` |
| Published files | The list in [stage.mjs](../site/stage.mjs). A new module that a page imports must be added there. |
| Design values of the site | [DESIGN.md](../DESIGN.md) must equal [styles.css](../site/styles.css). The static check compares them. |

`node site/serve.mjs` shows the site under its project path. It reads the files once at the start, so restart it after a change. `--port` chooses another port. `node site/stage.mjs <directory>` writes the files that Pages publishes; the directory must be empty or an earlier result.
