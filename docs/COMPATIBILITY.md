# Compatibility

What was tested, with which version, and what was not. "Not tested" means that nobody checked it, not that it fails.

## Runtimes

| Where | State | What ran |
| --- | --- | --- |
| Node.js 26.8.2 on macOS (0.5.0) | Tested | Build, typecheck, full test suite (including 100,000 validation faults, `compilePlainTable`, `ComparableTableCard`, `VirtualizedTable`), packed consumer with 0.1.0–0.5.0 fixtures + README first-step check, and `examples/end-to-end-card/` |
| Node.js 22.23.5, 24.2.0 and 26.8.2 on macOS (0.4.0) | Tested | In a new clone for each version: clean install, build, type check, the full test suite, and the packed archive in empty folders with and without React |
| Node.js 22 and 24 on Linux (0.3.0) | Tested | Build, type check, full test suite, packed archive with and without React, `examples/palette-scopes.mjs`, and site checks. Node.js 26 was not tested locally for 0.3.0 (covered in CI). |
| Node.js 22.24.0, 24.24.0, 26.8.2 on macOS (0.2.0) | Tested | Clean install, build, type check, the full test suite, the packed archive in empty folders with and without React, and the 74 tests of 0.1.0 with the new files |
| Node.js 22, 24, 26 on Linux | Tested in CI | The jobs of [test.yml](../.github/workflows/test.yml), also with the Chrome of the runner. |
| Node.js below 22 | Not supported | `engines` asks for 22 |
| Chrome 160, headless (0.5.0) | Tested | All `npm run test:integration` scripts plus `ComparableTableCard` (390px/1280px, light/dark/`forced-colors: active`, keyboard sort, disconnect/replay), `VirtualizedTable` (100,000 × 10 cells, Chromium `Accessibility.getFullAXTree`, keyboard navigation, 0 focus loss, <= 16 ms p95), and `examples/end-to-end-card/` (`ProposalBlock` + `DocumentLink`). Screen readers themselves remain not tested (AXTree verifies ARIA semantics only). |
| Chrome 160, headless (0.4.0) | Tested | The scripts of `npm run test:integration`: 93 combinations of a control and an event with and without `Element.moveBefore`, CDP IME composition, 5,000 random events, the 12 new components with `./theme`, the sandbox, and the project site at 1440 and 390 pixels with a light and a dark system |
| Chromium 153 and Chrome 159, headless shell and full browser | Tested | 93 combinations of a control and an event, with and without `Element.moveBefore`; CDP IME composition; scope switching, focus recovery, and React remounting (Chrome 159 for 0.3.0); 5,000 random events against a fresh mount; keyboard order; 1,000 mounts |
| Chrome 159.0.8154.112 & Chromium 161.0.8219.4 on Linux (current) | Tested | `tests/cross-browser-ime-a11y.mjs` (0 findings) and full `npm run test:integration`: `replay.html` (4 scenarios, delayed price + trusted CDP Chinese/Japanese IME, rollback, reconnect), `inspector.html` (interfaces, dark/light charts, JSON paste, redacted export), `./dom` trusted CDP IME (`日本語你好`, `maxLength: 2` -> `日本`) with and without `Element.moveBefore`, plus Playwright `ariaSnapshot` and CDP `Accessibility.getFullAXTree`. `./dom-core` was verified on a simulated DOM and shares `src/dom-engine.ts` with `./dom`. |
| Firefox 162.0.1 on Linux (current) | Tested | `tests/cross-browser-ime-a11y.mjs` (0 findings): `replay.html` (light & dark), `inspector.html` (light & dark incl. charts), `./dom` updates/moves/stepper/slider/tabs with and without `Element.moveBefore`, Playwright `ariaSnapshot`. Note: IME checks in Firefox used simulated DOM events (`isTrusted: false`), not an OS/browser IME driver. |
| WebKitGTK 2.52.6 (WebKit 605.1.15) on Linux (current) | Tested | `tests/cross-browser-ime-a11y.mjs` via native `WebKit2.InputMethodContext` (`tests/webkit-gtk-runner.py`, 0 findings): `replay.html` (dark), `inspector.html` (dark incl. charts), real trusted Chinese/Japanese IME compositions (`isTrusted: true`, `日本語你好`, `maxLength: 2` -> `日本`) without `Element.moveBefore` (absent natively), plus simulated DOM checks (stepper IME, slider, tabs, deferred kind-swap) and DOM ARIA/live-region checks. |
| Safari as an application on macOS | Not tested | WebKit engine behavior was tested on Linux WebKitGTK 2.52.6; Safari.app and macOS system IMEs remain not tested. |
| Phones, tablets, touch keyboards | Not tested | The example page was looked at in a window of 390 pixels. Which keypad a number field opens was not seen on a device. |
| Languages with a decimal comma | Partly tested | Chromium set to German. Digits other than 0 to 9 are `bad_number`. |
| OS system input methods, screen readers | Not tested | Trusted browser-level IME was tested in Chrome (CDP) and WebKitGTK (`WebKit2.InputMethodContext`); ARIA roles, names, descriptions, live regions, `ariaSnapshot`, and Chrome `AXTree` are verified, while real OS IMEs and screen readers (VoiceOver, NVDA, Orca speech) remain not tested. |
| Deno, Bun, web workers | Not tested | `./surface`, `./events`, `./tree` and `./inspect` use no DOM and no Node.js module |

The files are ES2022 modules without a build step for the browser. They use `Object.hasOwn`, `structuredClone`, `AbortController`, `TextEncoder` and `crypto.getRandomValues`. `Element.moveBefore` is used when it exists.
`require()` of an entry works in the three Node.js versions above, because they can load ES modules that way.

## Tools and frameworks

| What | State |
| --- | --- |
| TypeScript 5.9.3, `strict`, `module: NodeNext` | Tested, with consumers in a clean folder. `moduleResolution: bundler` finds the types too. |
| Other TypeScript versions and settings | Not tested |
| React 19.1.0 | Tested in Chromium and on the server |
| React 18.3.1 | The package compiles and renders on the server with it. Not tested in a browser. |
| No React | Tested. Every entry except `./react` loads. |
| esbuild 0.28.1 | Bundles every entry |
| Other bundlers | Not tested |
| SwiftUI, UIKit, Jetpack Compose, Android Views | No renderer exists. [A mapping table](RENDERERS.md#native-platform-mapping-guidance) helps you to write one. |

## Versions of the protocol

| Producer sends | 0.1.0, any entry | 0.2.x–0.5.0, main entry | 0.2.x–0.5.0, `./surface` |
| --- | --- | --- | --- |
| Protocol 1 events | Reads them | Reads them | Reads them |
| Protocol 1 events with `epoch` | Refuses them | Reads them | Reads them |
| Protocol 2 events | Refuses them | Refuses them | Reads them |
| Unknown components, properties or operations | Refuses the event | Refuses the event | Shows the known part. [The rules](PROTOCOL.md#compatibility) |
| A compact frame of version 1 | Reads it | Reads it | Decode it with `./events` first |
| A compact frame of version 2 | Refuses it | Reads it | Decode it with `./events` first |

A producer cannot know the version of a consumer by itself. Send `session.hello()` to it. Without a hello it must send protocol 1.

## Stored data

| Data | Written by | Read by |
| --- | --- | --- |
| `State` and `ReplayCheckpoint` as JSON | Any version | Any version. 0.1.0 ignores `epoch` and `retiredEpochs`. |
| `SurfaceCheckpoint`, `version: 1` | `./surface` | `./surface`. Version 0.4.0 adds the optional `state` with the local values that the user chose. Unscoped checkpoints from 0.2.0, 0.2.1 and 0.3.0 are mutually compatible: 0.2.0 skips `last` of an action, and newer versions work without it. In 0.3.0, scoped checkpoints add optional `scope` on each surface and action; restoring across different scopes (including scoped vs unscoped in either direction) returns `scope_mismatch`. Rolling back to 0.2.0 or 0.2.1 loads version 1 files and skips `scope`, so scope isolation is lost on rollback ([migration note](MIGRATION.md#switch-tasks-in-one-session)). A higher version gives `unsupported_checkpoint` and changes nothing. |
| `Recording`, `version: 1` | `./inspect` | `./inspect`. Another version gives no events. |

Old, new and old again was tested: 1,000 running surfaces with 2,542 fields, and 1,000 stored replay states of which 444 had lost an event. There was no difference in items, drafts or revision. [How to go back](MIGRATION.md#go-back)
