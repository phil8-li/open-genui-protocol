# Changelog

There are no tags and no npm releases. A version is a commit on `main`.

## 0.4.0

### Added

- `./compile`: a streaming compiler from Markdown, JSX-like declarative tags, and safe reactive local state to protocol 2 events, with a closed, step-bounded arithmetic expression language and async asset resolution hooks. [API](docs/API.md#compile)
- `./theme`: optional zero-specificity (`:where(...)`) stylesheet and WCAG AA semantic light/dark design tokens covering all 25 core components, plus `installGenUITheme`, `createThemeCss`, and `getSandboxThemeCss`. [API](docs/API.md#theme)
- `./surface`: local values with `root.state`, the operation `state`, `{ $state }`, `stateKey` and `localAction`, and `getState` and `setState` on `ReactiveSurfaceSession`. [Local values](docs/PROTOCOL.md#local-values)
- `./surface` & `./dom`: 12 new built-in components (`card`, `metric`, `badge`, `tabs`, `tab`, `slider`, `stepper`, `diff`, `timeline`, `markdown`, `diagram`, `sandbox`) rendered via `dom-primitives.ts` with surgical updates, drag/focus/tab-panel preservation during streaming, and strict opt-in `allowSandbox` (`<iframe sandbox="" inert>` with CSP).
- The catalog lists `subtitle` and `footer` of `card` and `caption` of `metric`, which `./dom` draws.
- `./inspect`: `describeSurface` and `createNativeAdapter` for plain-JSON native host descriptors (guidance only, secret values redacted), plus enum and local-state redaction for all new components.

### Changed

- `./surface`, `./dom`, and `./react` ship targeted hot-path optimizations (P1–P13): batched sibling splices, trie-guided data binding invalidation, lazy view invalidation, scoped `inputRetention: "visible"` rebuilds, single-pass event parsing and `OwnedEvent` in-process delivery, cached common DOM attribute sync, allocation-free focus ancestor checks, and child-to-parent incremental listener dispatch in `./react`. `bench-v04.mjs` measures 11x–274.1x speedups across all primary paths against 0.3.0, and 2.3x (host objects) and 1.6x (JSON text) for a stream of small events with the same input on both sides. [Performance](docs/PERFORMANCE.md#v040-vs-v030)
- `updated` of a change no longer lists a node that nobody read when only the raw value differs and the shown value is the same, such as `5` and `"5"` in a text.
- Shipped gzip size budgets were updated for 0.4.0: `./surface` 41,492 B (budget 42,702), `./compile` 37,344 B (budget 37,822), `./dom` 31,306 B (budget 32,136), `./theme` 6,663 B (budget 6,767), `./react` 2,281 B (budget 2,350), and `./inspect` 6,364 B (budget 6,555). [Sizes](docs/PERFORMANCE.md#size)

### Limits and guarantees

- A control can come before the `state` that it is bound to. What the user gave it becomes the value of the state and is never replaced by the default.
- A list or an object that holds others costs a step for each part of each copy, so a few short lines cannot make a value of a million parts. A tag whose name has more than 128 characters is left out, and its content stays. `maxTextLength` holds however the text is cut into chunks.
- A `sandbox` frame has the tokens of its place in the page from the first draw on, follows a change of the color scheme or of an attribute around it, and loads at most once for changes within 100 ms.
- A growing `markdown` keeps its links and text nodes, so focus and selection stay.
- A line that begins with `#tag` or `>quote` is prose or a quote. The drawing of a `markdown` ends for every text, and one kind of mark is open once at most, so neither its time nor its depth grows faster than the text.
- `markdown` reads links, code and marks inside each other, `_italic_`, `__bold__`, `~~struck~~`, backslashes and entities. [The part of Markdown that is read](docs/API.md#the-markdown-that-is-read)
- The time for one tag follows its length, also when braces in it have no end. The time for empty lines inside `<markdown>` follows their number.
- `compileStream` writes a property that a late `state` changed once for each chunk. When that took more than 65,536 characters and four times the source, the rest waits for the end. The last events always bring the right values.
- An attribute on a mark such as `<b>` is left out with the diagnostic `unknown_attribute`, so prose like `a<b then c>d` does not lose words in silence.
- A shape of a `diagram` without a value is left out alone. The other shapes stay.
- After a restore a calculated value is empty, and no reference shows. Compile the text again with a new epoch to bring it back. [After a reload](docs/API.md#after-a-reload)

## 0.3.0

Host-controlled task scopes isolate user inputs, action ids, and checkpoints across tasks that reuse a surface id, while keeping multi-step workflows inside the same scope. Existing unscoped code runs without a change and produces identical action ids, traces, and checkpoints.

**Compile-time note:** `RestoreResult` adds the `"scope_mismatch"` code. Exhaustive `switch` statements or `Record` maps over `RestoreResult` codes must handle `"scope_mismatch"` (existing unscoped hosts never see it at run time).

### Added

- `./surface`: host-controlled scopes via `createSurfaceSession({ scope })` and `session.setScope(surfaceId, scope?)` on `ScopedSurfaceSession`. Switching a surface's scope closes it (clearing live values, held events, and action records and aborting pending handlers) while keeping mounts attached for the next task. `scope` is recorded on `SurfaceInfo`, `ActionRequest`, `ActionRecord`, and `SurfaceCheckpoint` entries only when set, and enters the action id hash so separate tasks sharing an `action.key` never collide. No wire event or checkpoint can choose a scope. [Scope and retention](docs/PROTOCOL.md#scope-and-retention), [Switching tasks](docs/MIGRATION.md#switch-tasks-in-one-session)
- `./surface`: `inputRetention: "scope" | "visible"` (`"scope"` default). `"visible"` drops user values once a committed event or restore leaves their control absent, degraded, hidden, or inside a hidden or replaced container, and refuses `setInput` and new `act` arguments for off-screen controls (`invalid_input`) while keeping explicit `retryAction(id)` tied to its original stored arguments.
- `SurfaceCheckpoint`: optional `scope` on stored surfaces and actions (still `version: 1`) and `RestoreResult` code `"scope_mismatch"` when any stored surface or action does not match the host binding (including scoped vs unscoped in either direction). Rolling back to 0.2.x ignores the optional `scope` field.
- `examples/palette-scopes.mjs`: runnable demo comparing multi-step same-scope retention, cross-scope isolation via `setScope`, `"visible"` vs `"scope"` retention, and password redaction across checkpoints, snapshots, recordings, and traces.

### Changed

- `./surface`: `createSurfaceSession` returns `ScopedSurfaceSession` (`SurfaceSession` with `setScope`). Existing `SurfaceSession` implementations remain compatible; hand-made sessions must return the same `SurfaceView` object while a surface stays open (until `close`) so `./react` keeps component state.
- `./surface`: closing a surface id that has ever had a scope requires a fresh `epoch` on restart (`missing_epoch` if omitted), even after returning to the unscoped default.
- `./inspect`: `redactEvent` and `createRecorder` retain `meta.source`, `meta.task`, and `meta.cause` only for valid protocol tags and redact all other metadata values.
- `./surface` is 2.9% larger (+930 bytes, to 33,363 gzip), `./dom` 1.3% (+193 bytes, to 15,502), `./react` 3.7% (+69 bytes, to 1,937), and `./inspect` 1.5% (+48 bytes, to 3,191); `.`, `./events`, and `./tree` are unchanged. The budgets for `./surface`, `./dom`, and `./react` were raised for isolation, retention, password redaction, and renderer fixes. [Sizes](docs/PERFORMANCE.md#size)

### Fixed

- `./surface`: `restore` now preserves closed epochs for the surface id (except the restored run's epoch) so a late start of an ended run cannot revive after restoring an earlier checkpoint.
- `./surface`: changing a field to `kind: "password"` now redacts earlier action records on that surface from future checkpoints (including restored records whose original input keys are unknown), preserves secrecy across retries without marking new ordinary arguments secret after `checkpoint({ inputs: false })`, and `toFlatState` omits producer password values on protocol 1 downgrade.
- `./dom`: each mounted control now binds to the `SurfaceView` of its opening so late listeners or custom components from a closed surface cannot write into a reopened one; deferred removals, moves, and kind swaps flush when the composing control itself is removed; late cleanup of a removed node no longer clears queues of a replacement with the same id; hiding a focused control's container (including in the same patch that removes the child) moves focus to the next visible control instead of `body`; password conflicts show `"Updated."` (including mid-composition) instead of the producer's value; `data-surface-status` and `data-surface-waiting` clear on close; and stale compositions without focus are healed as a precaution for browsers that drop `compositionend`.
- `./react`: `Surface` now keys its rendered fragment by the active `SurfaceView` object so closing and reopening a surface (or switching scope, surface, or session) in the same turn resets component and DOM state while preserving state across updates and new epochs of an open surface.

## 0.2.1

A person always sees what happened to a request. Code for 0.2.0 compiles and runs without a change, and the messages are the same.

### Added

- `./surface`: `action.last` in the view of a node, with the `id`, `status` and `message` of the request of that node that ended last. When a service refuses because the offer changed, the button offers a new action, and the reason was only in `session.actions()`. A new request of the node, a new epoch or the removal of the node ends it. [The rules](docs/PROTOCOL.md#actions)
- `./react`: `renderAlert` of `Surface` draws something else for a failed surface, or nothing.
- `SurfaceCheckpoint`: each action has `last`. Version 0.2.0 reads these checkpoints, and this version reads those of 0.2.0.

### Changed

- `./dom` draws `action.last` beside its button when the present offer has no message of its own. The message is in an element with `role="status"` that is there from the press on and stays, empty when there is nothing to say.
- `./dom` draws the answer to a field, a checkbox, a table and a chart with an `action` in the same way. Version 0.2.0 showed nothing there. Check a stylesheet that gives `[data-part="message"]` a background, a border or a padding. The [example stylesheet](docs/RENDERERS.md#example-stylesheet) puts a gap between the button and its message, and none for an empty one.
- `./surface` is 0.9% larger and `./dom` 2.4%. [Sizes](docs/PERFORMANCE.md#size)
- CI: each job of the test workflow stops after 6 minutes.

### Fixed

- A refusal of the service after `failed` was dropped as `stale`, while a success was applied. Both count now.
- A node was not in `updated` when the answer to its earlier offer arrived.
- A `restore` with an action of a surface that was open already did not tell that surface, so its button kept the old state.
- A message that was cut at its limit could end with half of a character.

## 0.2.0

Nested interfaces with user values and actions, in four new entries. Code for 0.1.0 compiles and runs without a change. [Migration](docs/MIGRATION.md)

### Added

- `./surface`: a headless session for protocol 2. Nested nodes, 13 components, data bindings, seven operations, late and lost events, conflicts between the user and the producer, actions with an id, a result and a retry, checkpoints, and fallbacks for unknown content. `toFlatState` goes back to protocol 1.
- `./dom`: `mountSurface` draws a session, keeps focus, selection, scroll and a running composition, and takes your own components.
- `./react`: `Surface`, `useSurface`, `useSurfaceNode` and `useSurfaceChildren`. React 18 or newer is an optional peer.
- `./inspect`: a recorder that redacts by default, replay, a trace inspector and a text outline. `inspector.html` shows them.
- Main entry: `replaySurfaces` for a stream with up to 64 surfaces (`maxSurfaces` changes it), `readFields`, and the options `offList`, `emptySelect`, `onDraftNotice` and `allowRevisionReset`.
- Main entry and `./events`: an optional `epoch` on every event, in `State`, and in compact frames (version 2). Version 0.1.0 refuses events with an epoch.
- `./tree`: the operations `set`, `move` and `append`, and `reset(root)` and `changes()` on a session. The main entry exports their types.
- `bench-wide.mjs`, and the commands `test:smoke`, `test:regression`, `test:integration`, `test:performance`, `test:stress`, `test:soak` and `test:compatibility`.

### Changed

- `./tree`: a batch in a wide list costs far less. 256 inserts at the front of 9,744 siblings took 207 ms of CPU time at p95 and now take 3.5 ms, on a development machine. [Performance](docs/PERFORMANCE.md)
- `./tree`: a `replace` of a group keeps the nodes inside that did not change.
- `"resync"`: early events wait and apply when the gap closes. Before, everything after the gap was dropped. An event for another surface is dropped and does not stop the stream.
- `renderKeyed` connects each `<label>` to its control. A field's control has an `id` now.
- `sideEffects` is `false`. The `.js` files have no comments. The main entry is larger: 11.6 KB for `apply` and `renderKeyed` (minified, gzip), before 10.1 KB.
- CI runs on Node.js 22, 24 and 26, and in Chrome.

### Fixed

- A choice or a text of the user was deleted when the producer sent the options of a field again. It waits now, and comes back with its option.
- A field that changed its kind ended a running composition.
- A focused button that already ran lost focus. It has `aria-disabled` until it loses focus.
- Text that grows removed the reader's selection.
- With an `epoch`, a late copy of the first event cannot set a surface back.
- The observer example in the README printed nothing.

## 0.1.0

The first version: a flat surface with atomic updates, a keyed DOM renderer, replay, a strict parser with a compact frame, and an immutable tree.
