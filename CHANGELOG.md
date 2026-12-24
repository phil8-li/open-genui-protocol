# Changelog

There are no tags and no npm releases. A version is a commit on `main`.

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
