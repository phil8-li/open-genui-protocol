# Migration

Every export, type and option of 0.1.0 stays, and so do its default policies. You can upgrade to 0.2.0 and change no line.

- [What changes without a change in your code](#what-changes-without-a-change-in-your-code) and the new options of the main entry and `./events`, all off by default
- [`./tree`](#the-tree-entry) and [the package](#the-package)
- [Move to `./surface`](#move-to-surface)
- [Go back](#go-back)

## What changes without a change in your code

| Situation | 0.1.0 | Now |
| --- | --- | --- |
| An update takes away the option that the user chose | The choice was deleted | The select shows another option, as before. The choice waits, and comes back with its option |
| A text field with text gets options | The draft was deleted | The draft stays in your map. The select shows the producer's option |
| A field changes its kind while the user composes with an input method | The input was replaced and the composition was lost | The input stays until the next render after the composition |
| No `drafts` map, and a field changes between text and options | The text was lost | The field keeps the value and shows it again when it can |
| A focused button is guarded by `actionKeys` and the user presses it | Focus went to `<body>` | The button has `aria-disabled="true"` and keeps focus. It gets `disabled` when it loses focus |
| Text or a heading grows at its end | The reader's text selection was lost | The selection stays |
| `<label>` | Not connected to its control | `for` and `id` connect them |
| `"resync"`: two events change places | Everything after them was dropped | The gap closes when the late event arrives |
| `"resync"`: an event for another surface | It stopped the stream | It is dropped, with the category `inactive_surface` |

Check these if you depend on them:

- **Markup.** A field's control has an `id` that starts with `genui-field-`, and its label has a `for`. A snapshot of the HTML changes. The id is the same for each mount of a surface. If two
  roots of one page show the same surface, the second one gets a dot and a number at the end (write `\.` for the dot in a CSS selector). This needs the first root to be in the page: do not build both before you attach them.
- **A delegated click listener.** A pressed, focused button is not `disabled` yet, so your own listener on a parent sees more clicks on it. `onSelect` does not run again.
- **`resync` diagnostics.** A gap can now end with `outcome: "resynced"` and `resyncReason: "revision_gap"`. After a snapshot the reason is `"snapshot_reset"`, as before.
- **A draft in your map is not always on screen.** The next section shows how to see that.

## Read what the user sees: `readFields`

In 0.1.0 a select without a value showed its first option, and nothing told you that nobody chose it.

```js
// Before: the map has only what the user touched.
const plan = drafts.get("plan") // undefined, while the screen shows "Basic"

// After
import { readFields } from "@phil8-li/open-genui-protocol"
const fields = readFields(state, { drafts })
// [{ id: "plan", label: "Plan", value: "basic", source: "default" },
//  { id: "city", label: "City", value: "oslo", source: "default", held: "Reykjavik" }]
```

`source` is `"draft"` (the user), `"server"` (the item's `value`), `"default"` (the first enabled option, nobody chose it) or `"none"`. `held` is a value of the user that the control does not show.
Pass the same `draftKey`, `offList` and `emptySelect` that you give `renderKeyed`. Then `readFields`, `renderText` and the DOM agree. Without a `drafts` map, `readFields` cannot know what the user typed.

Use it before you submit a form. If a field has `held`, ask the user.

## Know when a value waits: `onDraftNotice`

```js
renderKeyed(root, state, {
  drafts,
  onDraftNotice: ({ kind, nodeId, value, shown }) => {
    if (kind === "held") showHint(nodeId, `"${value}" is not available now. Shown: ${shown ?? "nothing"}`)
    if (kind === "restored") hideHint(nodeId)
  },
})
```

- `held`: the control shows something else now. `restored`: the value is back. `off_list`: see the next section.
- You get one notice for each change, after the DOM is up to date. If the handler throws, the DOM is complete, you still get the other notices, and `renderKeyed` throws the first error.
- A newer choice of the user, or a value that you set in the map, replaces the value that waits.
- At most 1,000 values wait for one map. The oldest goes first.
- If a chosen option leaves, its draft leaves your map. `drafts.clear()` does not reach it. To forget it, use `createDraftScope().clear(surfaceId)` or a new map.

## Keep the value on screen: `offList: "show"`

```js
renderKeyed(root, state, { drafts, offList: "show" }) // the default is "hold"
```

The user's value stays selected in one more last option, `<option data-off-list>`, and its draft stays in your map. The notice is `off_list`. The option goes away when the user chooses another one.
Validate the value on your service: it is not in the producer's list. Pass `offList` to `renderText` and `readFields` too.

## Show that nothing is chosen: `emptySelect: "placeholder"`

```js
renderKeyed(root, state, { drafts, emptySelect: "placeholder" }) // the default is "first"
```

A select without a draft and without a valid server value shows its `placeholder`, or an empty line, in a disabled and hidden `<option data-placeholder>`. `readFields` gives `value: undefined`. An option with the value `""` still
counts as a choice.

## Name each run of a surface: `epoch`

In 0.1.0 a late copy of the first event could set a surface back to its start after a gap or a failure. Nothing on the wire told a copy from a real restart. Now the producer can name a run:

```js
// Before
const before = { type: "surface.started", data: { surfaceId: "job", revision: 0, root } }
// After: any new id for each run, and the same id on every event of the run
const after = [
  { type: "surface.started", data: { surfaceId: "job", epoch: "run-7", revision: 0, root } },
  { type: "surface.updated", data: { surfaceId: "job", epoch: "run-7", baseRevision: 0, nextRevision: 1, patch } },
]
```

`epoch` follows the rules of an id: 1 to 128 letters, digits, `_`, `-` and `:`. `State` gets `epoch` when the event had one.

**Upgrade every consumer before a producer sends `epoch`.** Version 0.1.0 refuses an event with an unknown key. A compact frame with an epoch starts with `2`, and 0.1.0 refuses it. Without an epoch the frame is version 1, byte for byte.

What `conflictPolicy: "resync"` does with a `surface.started` for a surface that it already has:

| Epochs | Revision of the start | Result |
| --- | --- | --- |
| The same | Above the current one. Equal is enough after a gap or a failure | Snapshot, `resynced` |
| The same | Otherwise | `dropped`, `stale_revision` |
| The start has a new one, or the surface had none | Any | New run, `resynced`. The old epoch retires |
| The start has a retired one, or none while the surface has one | Any | `dropped`, `stale_revision` |
| None on both sides | Above the current one, or any after a gap or a failure | Snapshot, `resynced` |

- An update or a terminal event of a retired epoch is dropped. One of an unknown epoch opens a gap and waits for its start.
- An event without an epoch does not belong to a run that has one. If it is not older than the surface, it opens a gap, so a producer that forgets the field is visible.
- `apply`, `"strict"` and `"drop-stale"` do not change runs. An update of another epoch, or one without an epoch for a surface that has one, throws `stale_revision`. `"drop-stale"` drops only old events of the same run.
- An epoch has no order. A run that this consumer never saw cannot be known as old.
- `checkpoint.retiredEpochs` holds the last 16 names. Store it with the rest of the checkpoint.

**If the producer cannot send an epoch** and never sets a surface back, refuse such starts:

```js
replay(events, { conflictPolicy: "resync", allowRevisionReset: false }) // the default is true
```

## Swapped, lost and doubled events

```js
const { final, checkpoint } = replay(events, { conflictPolicy: "resync" })
if (checkpoint.resyncRequired) requestSnapshot(final.id, final.revision)
```

An event that arrives too early waits. When the missing one arrives, all of them apply in order. The event that closes the gap reports `resynced` with `revision_gap`, and the ones that waited report `applied` with their own `eventIndex`.

- For each surface, 64 events can wait, and 4 MiB in one call of `replay` or `replaySurfaces`. An event that does not fit is reported with the category `event_too_large`, and `resyncRequired` stays true until its revision has passed.
- A snapshot drops waiting events that it already contains, and those of other runs. It applies the rest. A `surface.failed` that waits at the revision of the snapshot is dropped too: the snapshot recovers from it.
- If a waiting event cannot apply, the surface stays at the last good revision. Then only a snapshot helps.
- Events wait only inside one `replay` call. A gap that you carry over with `checkpoint` needs a snapshot, as before.
- An event that cannot be parsed, or is over `maxBytes`, opens a barrier that only a snapshot ends, as before. This also holds while a gap is open: the late event does not close it then. The same is true for a `surface.started` that cannot apply.
- Behind such a barrier, events with an epoch wait for the snapshot. Without an epoch they are dropped, as before, unless a gap was open first. The producer may go on from the snapshot with other content, and nothing on the wire tells.

## One stream, several surfaces: `replaySurfaces`

```js
// Before: `replay` threw, or stopped at the first event of the second surface.
// After
import { replaySurfaces } from "@phil8-li/open-genui-protocol"
let surfaces = replaySurfaces(firstPart, { conflictPolicy: "resync" })
surfaces = replaySurfaces(nextPart, { conflictPolicy: "resync", resume: surfaces })
for (const { final } of surfaces.values()) renderKeyed(rootFor(final.id), final, { drafts: draftsFor(final.id) })
```

Each surface has its own `ReplayResult`, with the snapshots of this call. A surface without a start has no entry; `onConflict` names it. An event that cannot be parsed belongs to no surface: `"strict"` throws, and the other policies
report it with `surfaceId: null` and go on.

At most 64 surfaces open in one call, and as many can wait for their start. Pass `maxSurfaces` to change it. A surface whose start was refused, for example for a repeated id, waits too: it is forgotten when there is no room, and a correct start opens it at any time. An event for one surface too many is refused with `too_many_items`: `"strict"` throws, and the other policies report it with
its `surfaceId` and go on. Surfaces in `resume` always go on.

## Try an action again after a failed send

`actionKeys` claims a button before `onSelect` runs, and there is no release in the option itself. Your set is the only state, so remove the entry and render again:

```js
const onSelect = async (buttonId) => {
  try {
    await send(surfaceId, buttonId)
  } catch {
    actionKeys.delete(JSON.stringify([surfaceId, buttonId]))
    renderKeyed(root, state, options) // the button works again
  }
}
```

A failed request can still have reached your service. Give it an operation id, and remove duplicates there.

## What this entry still cannot do

These need another contract. The [`./surface`](PROTOCOL.md) entry has it.

- Read a newer message in part. `apply` refuses an unknown component, property or operation.
- Run a button while the surface streams, or update a surface after `surface.completed`.
- Give an action an id, arguments, a result or a retry.
- Nest nodes, or show a table, a chart, a checkbox or a progress bar.
- Append to a text. Each update sends the whole text.

## The tree entry

`createTreeSession` returns the same object with three more functions, and it accepts three more operations. Old calls give the same results.

```js
// Before: a new title needed the whole group again, and every child became a new object.
session.apply([{ op: "replace", nodeId: "items", node: { ...group, title: "2 items" } }])
// After: only the title. Every child stays the same object.
session.apply([{ op: "set", nodeId: "items", props: { title: "2 items" } }])
// Before: a reconnect needed a new session, and nothing stayed the same.
// After: nodes that did not change stay the same objects.
session.reset(snapshotFromServer)
```

A `replace` of a group now also keeps the nodes inside that did not change. `changes()` names the ids of the last commit.

## The package

- There are four new entries: `./surface`, `./dom`, `./react` and `./inspect`. Nothing loads them unless you import them.
- `react` is an optional peer. A project without React installs and runs.
- The `.js` files in `dist/` have no comments now. The comments are in the `.d.ts` files.
- `sideEffects` is `false`, so a bundler can remove entries that you do not use.
- The main entry is larger: 11.6 KB for `apply` and `renderKeyed` (minified, gzip), before 10.1 KB.

## Move to `./surface`

Move one surface at a time. Both entries can run in one page.

1. Upgrade every consumer, and let it send `session.hello()` to the producer.
2. Put `createSurfaceSession` and `mountSurface` where `apply` and `renderKeyed` were. The producer can go on with protocol 1: a session reads it.
3. For a surface that is already on screen, [give its state and drafts to the session](PROTOCOL.md#checkpoint-upgrade-and-rollback).
4. Replace `onSelect` by `onAction`. A protocol 1 button sends its own id as the name of the action. Your set of `actionKeys` is not needed any more.
5. Send protocol 2 only to consumers that said hello.

The elements differ: `./dom` has its own markup and its own `data-` attributes, so check your styles and tests.

## Switch tasks in one session

No change is needed for a single unscoped task. Keep `inputRetention: "scope"` (the default) for a wizard whose last step submits earlier fields. For a form that must read only controls still shown, use `createSurfaceSession({ inputRetention: "visible" })`; this works with or without a scope, but does not separate tasks that share visible controls. Separate sessions isolate live values and actions, but cannot on their own distinguish identical action ids or reject another task's checkpoint. Give each its own `scope`. To reuse a mount, switch one surface instead:

```js
import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"

const session = createSurfaceSession()
const start = (epoch) => session.receive({ v: 2, type: "surface.started", data: {
  surfaceId: "trip", epoch, revision: 0, root: { children: [{ id: "city", type: "field", label: "City" }] }
} })
session.setScope("trip", "trip-1")
start("a")
session.surface("trip").setInput("city", "Kyoto")
const first = session.checkpoint()

// Stop the first stream before accepting events from the second.
session.setScope("trip", "trip-2")
start("b")
console.log(session.restore(first).code) // scope_mismatch
session.setScope("trip", "trip-1")
if (session.restore(first).ok) console.log(session.surface("trip").getNode("city").input.value) // Kyoto
```

`checkpoint()` includes all surfaces. To resume only one, keep its entry in `surfaces` and its records in `actions` (by `surfaceId`). `close(id)` clears live state but keeps the binding. Use a fresh epoch on reopening. An old `SurfaceSession` type annotation still works; use the inferred return type or `ScopedSurfaceSession` to call `setScope`. Handle `scope_mismatch` in exhaustive `RestoreResult` checks.

Old unscoped files restore into unscoped sessions. To migrate, first verify the owner outside the file. Set `scope` on **both** the stored surfaces and their actions in trusted storage. Old ids remain unscoped, so settle outstanding requests with the service before accepting new presses. **Rollback to 0.2.x loses scope checks**: it reads version 1 but ignores the optional scope. Keep files separated by owner, or do not load them there.

## Go back

Pin the commit that you had before. The package writes nothing by itself, so there is no data to convert. Check these first:

- **A producer that sends `epoch` or protocol 2.** Stop that first. Version 0.1.0 refuses such events.
- **Stored `State` and `ReplayCheckpoint`.** They stay usable. A state can have `epoch` and a checkpoint can have `retiredEpochs`. Version 0.1.0 ignores both fields when you pass them to `replay`, but it drops `epoch` from the next state.
- **Surfaces in a session.** `toFlatState(view)` gives a state for the old entry, and `view.inputs()` gives the user's values. `omitted` names every node that the old entry cannot show. A control that offers nothing, for example a degraded one, comes as text. Actions with arguments have no form there. Protocol 1 cannot mask passwords. `toFlatState` omits the value of a password field; never attach a secret draft to it.
- **Stored session checkpoints.** Version 0.1.0 cannot read them. Keep the files. They work again after the next upgrade.

```js
const { state, omitted } = toFlatState(view)
const drafts = new Map(view.inputs().filter(({ source, secret }) => source === "user" && !secret).map(({ nodeId, value }) => [nodeId, String(value)]))
if (omitted.length === 0) renderKeyed(root, state, { drafts })
```

## From an early commit of 0.1.0

The first commits, before `2cba968`, had items with a `text` only, and a parser that let unknown keys pass. If you come from there:

- Read `item.type` before `item.text`. A `field` has a `label`: `item.type === "field" ? item.label : item.text`.
- Move transport data, such as a sequence number or a trace id, out of the event. Unknown keys are refused in the envelope, in the root and in items.
