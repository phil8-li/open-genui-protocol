# Changelog

There are no tags and no npm releases. A version is a commit on `main`.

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
