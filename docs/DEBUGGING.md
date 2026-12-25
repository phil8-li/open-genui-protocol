# Debugging and Inspecting Streams

The `./inspect` entry point provides bounded recording, redaction, deterministic replay, trace inspection, and plain-text surface outlines. It imports types only from the surface contract and has no runtime dependency on the session or the DOM.

## Recording an Event Stream

Wrap incoming transport frames with `createRecorder()` to keep a bounded history of recent events.

```js
import { createRecorder } from "@phil8-li/open-genui-protocol/inspect"

const recorder = createRecorder({
  maxEvents: 1000,         // default: 1,000 events
  maxBytes: 4 * 1024 * 1024, // default: 4 MiB UTF-8 JSON
  redact: true,            // default: true
})

socket.onmessage = (message) => {
  recorder.record(message.data)
  session.receive(message.data)
}

const snapshot = recorder.recording()
// { format: "open-genui-recording", version: 1, dropped: 0, events: [...] }
```

When either `maxEvents` or `maxBytes` is reached, the oldest recorded event is removed first and `dropped` increments. An event larger than `maxBytes`, or a value that `JSON.stringify` cannot write (a cycle, or thousands of levels), is dropped without throwing, and `dropped` counts it. Call `recorder.clear()` to reset the buffer and `dropped` count.

## Redaction and Privacy

Redaction is enabled by default (`redact: true`). You can also redact a single JSON event directly with `redactEvent(event)`.

What redaction changes:
- Content strings (labels, text, titles, placeholders, summaries, data values, cell values, action arguments, error messages, URIs) become the same number of `x` characters.
- Content numbers become `0`.
- Booleans and `null` stay unchanged.

What redaction keeps so traces stay debuggable (only at their protocol positions; custom properties and nested objects are redacted):
- Object keys, ids (`surfaceId`, `id`, `nodeId`, `parentId`, `actionId`), `epoch`, `meta` (`source`, `task`, `cause` only for valid tags of 1–128 ASCII letters, digits or `. _ : @ / + -`), `type`, operation names (`op`), `prop`, `unset`, `path`, `requires`, `$bind` / `$input` references where the protocol reads them (a property, a value directly inside one, a whole `fallback`, an argument of an action; never in data, in a list, or as a key of the node itself), `v`, `revision`, `baseRevision`, `nextRevision`, `index`, `action.name`, `action.key`, table column `key`, error `code`, and enum values defined in the core catalog.

WARNING: Setting `redact: false` stores raw event text and numbers in the recording, which can include private user content, names, or secrets. Use `redact: false` only in local development or on synthetic fixtures.

## Deterministic Replay

Use `replayInto(session, recording, options?)` to feed a recording back into a fresh `SurfaceSession`:

```js
import { replayInto } from "@phil8-li/open-genui-protocol/inspect"

// Replay all recorded events, or stop after the first 5 events.
const results = replayInto(session, recording, { until: 5 })
```

`replayInto` calls `session.receive()` only. It never calls `act()` or `setInput()`, so a replay never runs an action. A gap in the recording still calls `onSnapshotNeeded`, so leave that option out of the session that you replay into.

## Inspecting Traces

Pass `inspector.onTrace` to `createSurfaceSession({ onTrace })` to keep a bounded log of content-free trace entries (default: 500 entries).

```js
import { createInspector } from "@phil8-li/open-genui-protocol/inspect"

const inspector = createInspector({ limit: 500 })
const session = createSurfaceSession({ onTrace: (entry) => inspector.onTrace(entry) })

for (const entry of inspector.entries({ surfaceId: "checkout", kind: "event" })) {
  console.log(entry.outcome, inspector.explain(entry))
}
console.log(inspector.counts())
```

- `entries({ surfaceId?, kind? })` returns retained trace entries in chronological order.
- `counts()` returns running totals keyed by `${kind}:${outcome}` since the last `clear()`.
- `explain(entry)` returns a short cause and repair for every `SurfaceCode`. [All codes](TROUBLESHOOTING.md#codes-of-receive)

## Plain-Text Surface Outlines

**Keep outlines local.** They contain ordinary user values and producer text. Do not send them to logs or telemetry. For reports, use `onTrace` with non-sensitive identifiers and metadata.

`outline(view)` prints one line per node with indentation, component type, `#id`, main text, current input value, and action state. A password prints as `[redacted]`, also after the producer changed the field to another kind. If root `requires` are not met, `outline(view)` prints the fallback line.

```js
import { outline } from "@phil8-li/open-genui-protocol/inspect"

const preview = outline(session.surface("checkout"))
```

## Local Browser Inspector

Run `node site/serve.mjs` in a clone and open `inspector.html` below the printed address. It loads the nine built-in fixtures from `fixtures/interfaces.mjs` or accepts a pasted `open-genui-recording` JSON object, lets you step backward and forward with a range slider, and displays the mounted DOM surface, its `outline()`, and explained trace entries without making any network requests.

## Debugging `./tree` Sessions

`createTreeSession()` returns a `LiveTreeSession<N>` with two inspection helpers:

- `session.changes()`: returns `{ placed, removed, updated }` for the last committed `apply()` or `reset()`, or `null` before the first commit. A rejected call leaves `changes()` unchanged. `placed` lists inserted subtree roots and moved nodes in reverse child order per container (parents before children), so a renderer can insert each node before its next sibling in one pass.
- `session.stats()` and `session.subscribe(listener)`: report commit counts, changed entries, logical changed nodes, and rejection categories without adding extra fields to the commit event.
