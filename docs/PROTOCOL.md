# Protocol 2 and the headless session

`./surface` turns events from any number of agents into nested interfaces with data, user input and actions. It has no DOM, no network, no storage and
no dependency. This page defines the messages, the rules and the limits. The types are in [surface-types.ts](../src/surface-types.ts).

```js
import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"

const session = createSurfaceSession({
  onAction: (action, { signal }) => callYourService(action, signal), // authorize there; action.id is the idempotency key
  onSnapshotNeeded: ({ surfaceId, epoch, revision }) => socket.send(JSON.stringify({ resend: surfaceId, epoch, after: revision })),
})
socket.onmessage = (message) => session.receive(message.data)
session.subscribe((change) => redraw(session.surface(change.surfaceId), change))
```

`node examples/headless.mjs` runs a form with an action and prints it as text.

## Messages

Each message is one JSON object. A protocol 1 event is a valid protocol 2 event.

```json
{ "v": 2, "type": "surface.started", "meta": { "source": "planner", "task": "t-41" },
  "data": { "surfaceId": "trip", "epoch": "run-7", "revision": 0,
    "root": { "requires": ["field"], "fallback": "Open this form in a newer app.", "data": { "total": 120 }, "children": [
      { "id": "name", "type": "field", "label": "Name", "required": true },
      { "id": "sum", "type": "text", "text": { "$bind": "/total" } },
      { "id": "ok", "type": "button", "text": "Book", "action": { "name": "book", "args": { "who": { "$input": "name" }, "total": { "$bind": "/total" } } } }
    ] } } }
{ "v": 2, "type": "surface.updated", "data": { "surfaceId": "trip", "epoch": "run-7", "baseRevision": 0, "nextRevision": 1,
    "patch": [{ "op": "data", "path": "/total", "value": 118 }, { "op": "set", "nodeId": "ok", "props": { "tone": "primary" } }] } }
{ "type": "surface.completed", "data": { "surfaceId": "trip", "epoch": "run-7", "revision": 1 } }
{ "type": "surface.failed", "data": { "surfaceId": "trip", "epoch": "run-7", "revision": 1, "error": { "code": "http.503", "message": "The service is down." } } }
{ "v": 2, "type": "surface.action", "data": { "surfaceId": "trip", "actionId": "a_f0fbe523d01d348225942481790f5d46", "status": "succeeded", "message": "Booked" } }
```

- Ids of surfaces, nodes, epochs and actions have 1 to 128 letters, digits, `-`, `_` or `:`. The first character is not `:`.
- A node has an `id`, a `type`, optional `children`, and properties. The root container's id is the surface id. An id is used once in a surface.
- `revision` counts up by 1 with each update. `nextRevision` is always `baseRevision + 1`.
- `epoch` names one run of a surface. Give each run a new one. Without it a late duplicate of the first event cannot be told from a restart.
- `meta` holds `source`, `task` and `cause`: identifiers for attribution, at most 128 characters without spaces. They reach listeners and the trace.
- An error `code` may have dots and has at most 128 characters. A message longer than 4,096 characters is cut and reported in `skipped`.
- A start can be a skeleton: a `group` with `busy: true` that later `insert` operations fill.

### Operations

An update has 1 to 256 operations. They apply in order, all of them or none. `insert` and `move` need a parent whose component takes children, or an unknown component.

| Operation | Fields | Effect |
| --- | --- | --- |
| `insert` | `parentId`, `node`, optional `index` | Adds a node with its subtree. Without `index` it goes last. |
| `replace` | `nodeId`, `node` | The id must stay the same. Nodes inside are matched by id, and equal ones stay the same object. |
| `remove` | `nodeId` | Removes the node and its subtree. |
| `move` | `nodeId`, `parentId`, optional `index` | `index` counts the children of the destination without the moved node. Everything inside stays as it is. |
| `set` | `nodeId`, optional `props`, `unset` | Changes the named properties only. `id`, `type` and `children` are not properties. |
| `append` | `nodeId`, `text`, optional `prop` | Adds text to the end of a string property, `text` by default. |
| `data` | `path`, optional `value` | Writes to the surface data. Without `value` it removes the target. |
| `state` | `name`, `value` | Sets the default of a [local value](#local-values), and declares its name. Since 0.4.0. |

`path` is a JSON pointer (RFC 6901) with at most 64 keys and 1,024 characters. `""` is all data. `"-"` appends to an array, an existing index replaces, and an index past the
end is refused. A parent must exist. To remove a key that is not there changes nothing. Data that does not exist counts as an empty object. `__proto__`, `constructor` and `prototype` are ordinary keys.

Streamed text is cheap: `append` sends only the new characters.

### Bindings and references

- `{ "$bind": "/total" }` reads the surface data. It can be a whole property, a value directly inside an object property such as `cells`, or an
  argument of an action. It is never read deeper, and never inside an array.
- `{ "$input": "name" }` in an action's `args` sends what the user sees in that control. A valid number field sends a number, an empty one sends `null`.
- A number or a boolean becomes text where the component expects text. A binding without data is left out until the data comes. `null` is data.
- `{ "$state": "people" }` reads a [local value](#local-values), in the same places as `$bind`. It must be the only key.
- Other keys beside `$bind` or `$input` are skipped. An object with `$bind` and other keys is a binding only when `$bind` starts with `/`; else it is ordinary content.

In an event there are no expressions, no functions, no patterns and no HTML. Markup in `html` of a `sandbox` is data: the session never reads it, and a renderer decides what to do with it.
[`./compile`](API.md#compile) calculates expressions of a text, for a host that imports it, and gives the session only the results.

### Local values

A local value lives in the surface and not in a service: the position of a slider, the open tab, a switch. A press changes it at once, also while the surface streams, and it never reaches `onAction`.

- A start declares names with their defaults in `root.state`: `{ "people": 4 }`. Later the operation `state` sets a default. A name has 1 to 64 letters, digits or `_`, and does not start with a digit. `__proto__`, `constructor` and `prototype` are refused.
- `{ "$state": "people" }` is a reference only while the name is declared. Without a declaration the object is ordinary content, as in 0.3.0. The names `=1`, `=2` and so on belong to `./compile`: without a value such a reference is empty.
- `stateKey: "people"` connects a `field`, `checkbox`, `disclosure`, `slider`, `stepper` or `tabs` to the name. Then the local value **is** the value of the control: two controls on one name agree, and there is no conflict. A control for a number writes a number. A field with `kind: "password"` ignores `stateKey`.
  A control can come before its name is declared. It works alone until then, and what the user gave it becomes the value of the name with the event that declares it. With several such controls the newest value counts. The default takes the place of a value only when an action delivered that value and succeeded.
- `localAction` of a `button` is a list of 1 to 8 changes: `{ "$set": "n", "value": 0 }`, `{ "$inc": "n", "by": 1, "min": 0, "max": 10 }`, `{ "$toggle": "open" }`, `{ "$select": "view", "value": "a" }`. A change that does not fit the type of the value does nothing. With a malformed list the button is off.
  Such a button shows `action: { name: "local", state: "ready" }`. Its press is not in `actions()` and has no id for a service. With an `action` beside it, the host action goes first with all its checks, and the changes follow only when it was accepted.
- What the user chose stays, whatever the producer sends. Only the default below it changes. `clearInput` gives the name back to its default. With `inputRetention: "visible"` the value also ends with the control that wrote it last.
- A local write gives one change with the cause `input` and the same revision. The trace has node ids and no value.
- `session.getState(id)` returns the values that the user sees. `snapshot()` has the defaults. A checkpoint has the choices in the optional `state` of a surface, except a value whose control holds a password by now.
- A name that starts with `=` holds a calculated value of `./compile`. An event cannot write one, and a checkpoint does not have it. [After a reload](API.md#after-a-reload)

An older consumer skips `state` and reports it. A producer that needs local values sends `"must": true`, or reads `slider@1` in `hello()`.

### Components

A component says what the interface means. The renderer decides how it looks. `coreCatalog` has these 25. **Bold** properties are required.

| Component | Properties | The user controls |
| --- | --- | --- |
| `group` | `title`, `layout` (`stack`, `row`, `grid`), `columns` (1 to 12), `gap` (`none`, `small`, `medium`, `large`), `role` (`group`, `form`, `list`, `region`), `scroll`. Takes children. | |
| `heading` | **`text`**, `level` (1 to 6) | |
| `text` | **`text`**, `tone` (`neutral`, `positive`, `negative`, `warning`) | |
| `notice` | **`text`**, `tone` (`info`, `success`, `warning`, `error`) | |
| `button` | **`text`**, `action`, `tone` (`neutral`, `primary`, `danger`), `disabled`, `liveAction`, `localAction` (each with one of `$set`, `$inc`, `$toggle`, `$select`, and `value`, `by`, `min`, `max`) | |
| `field` | **`label`**, `value`, `kind` (`text`, `multiline`, `number`, `email`, `url`, `date`, `password`), `options` (each with **`value`**, **`label`**, `disabled`), `placeholder`, `required`, `disabled`, `error`, `min`, `max`, `maxLength`, `action`, `stateKey` | `value` |
| `checkbox` | **`label`**, `checked`, `required`, `disabled`, `error`, `action`, `stateKey` | `checked` |
| `disclosure` | **`label`**, `open`, `stateKey`. Takes children. | `open` |
| `progress` | **`label`**, `value` (0 to 1), `status` (`waiting`, `running`, `done`, `failed`), `detail` | |
| `table` | **`label`**, **`columns`** (each with **`key`**, **`label`**, `align`: `start` or `end`), `selectable`, `selected` (a row id), `action`. Takes `row` children. | `selected` |
| `row` | **`cells`**: an object with a value for each column key | |
| `chart` | **`label`**, **`series`** (each with **`name`** and **`values`**, a list of numbers), `kind` (`bar`, `line`), `points` (labels), `summary`, `selected` (a point index as text), `action` | `selected` |
| `asset` | **`label`**, **`uri`**, **`mediaType`**, `bytes`, `digest`. The file itself never enters an event. | |
| `card` | `title`, `subtitle`, `footer`, `tone` (`neutral`, `positive`, `negative`, `warning`). Takes children. | |
| `metric` | **`label`**, **`value`** (a text, a number or a boolean), `unit`, `delta`, `caption`, `tone` (`neutral`, `positive`, `negative`, `warning`) | |
| `badge` | **`text`**, `tone` (`neutral`, `positive`, `negative`, `warning`, `info`) | |
| `tabs` | `label`, `selected` (the `value` or the id of a tab), `stateKey`, `action`. Takes `tab` children. | `selected` |
| `tab` | **`label`**, `value` (its id by default). Takes children. | |
| `slider` | **`label`**, `value`, `min`, `max`, `step`, `unit`, `stateKey`, `disabled`, `error`, `action`. The user's value is a number as text. | `value` |
| `stepper` | **`label`**, `value`, `min`, `max`, `step`, `unit`, `stateKey`, `disabled`, `error`, `action` | `value` |
| `diff` | **`before`**, **`after`**, `label`, `beforeLabel`, `afterLabel`, `kind` (`words`, `lines`) | |
| `timeline` | **`label`**, **`items`** (each with **`label`**, `detail`, `time`, `status`: `waiting`, `running`, `done`, `failed`) | |
| `markdown` | **`text`** | |
| `diagram` | **`label`**, **`kind`** (`bar`, `arc`, `horizon`, `rhythm`, `shapes`), `values` (an object of numbers), `shapes` (each with **`shape`**: `circle`, `line`, `rect`, `arc`, `label`, and `x`, `y`, `x2`, `y2`, `r`, `w`, `h`, `from`, `to`, `text`, `tone`: `neutral`, `positive`, `negative`, `warning`, `info`), `width`, `height` (40 to 1,000), `unit` | |
| `sandbox` | **`label`**, **`html`** (at most 65,536 characters), `height` (40 to 1,200) | |

Every component also accepts `hidden`, `busy`, `description`, `live` (`off`, `polite`, `assertive`), `transition` (`none`, `fade`, `slide`, `morph`), `requires` and `fallback`.
An `action` is `{ "name", "args", "key", "repeat" }`, and only `name` is required. A `button` runs its action on a press. A `field`, `checkbox`, `slider`, `stepper`, `tabs`, `table` or `chart` with an `action` runs it on each change.

`compilePlainTable` also attaches two optional properties that stay in `props` and that older consumers skip safely: `unit` on a comparable column of `table`, and `values` (a map from column key to non-negative finite number) on each `row`. As with `chart`, a producer can send `values` that differ from the text in `cells`; `ComparableTableCard` displays the text of `cells` and draws bars from `values`.

Your own catalog can add components: [an example](API.md#catalog).

## Compatibility

A message has a known envelope and open content.

- Unknown keys and operations are skipped. `receive` lists their pointers in `skipped`, at most 100; an extra `""` says that there were more.
- An operation with `"must": true` that the consumer does not know refuses the whole event with `unsupported_op`.
- An unknown event type gives `ignored`. It cannot change a revision, so a later version must send changes as `surface.updated`.
- A larger `v` is accepted. The reader applies what it knows.
- A malformed envelope is refused with `invalid_event`, and nothing changes.

An unknown or unusable node is shown as something known, with `degraded: { type, reason }`:

| Reason | When |
| --- | --- |
| `missing_requirement` | The node's `requires` names a component or a version that the catalog does not have. |
| `unknown_component` | The catalog does not have the type. |
| `missing_property` | A required property is absent or malformed, also when it is bound to data of the wrong kind. A binding that waits for data is not missing. |

It becomes the node in `fallback`, or a text with the `fallback` string, or a `group` when it has children, or a text from `text`, `label`, `title` or `summary`, or `[type]`.
A node that does not meet `requires` and names a `fallback` hides its children. A degraded node never offers an input or an action: its view has no `input` and no `action`, and a renderer draws such a control disabled.

A malformed optional property is left out. In a `set` the last good value stays. The trace names the node with `invalid_property`. Unknown properties stay in `props`.

`requires` on the root works for the whole surface: `info().missing` names what is absent. Show `info().fallback` and no nodes then.

**Negotiation.** Send `session.hello()` to the producer over your own channel. It names the protocol range, the catalog, `component@version` and the limits. A producer that
gets no hello must send protocol 1 only: version 0.1.0 of this package has a closed reader and refuses every message with something new in it.

## Order

Each surface has its own order. `receive` returns one of five outcomes.

| Event | Result |
| --- | --- |
| Base revision is the current one | `applied`, then every held event that follows |
| Base revision is older | `stale`, `stale_revision` |
| Base revision is newer, or the epoch or the surface is unknown | `held`, `revision_gap` |
| The epoch has ended | `stale`, `retired_epoch` |
| No epoch, but the surface has one | `stale`, `missing_epoch` |
| It is next but cannot apply | `rejected`; nothing changed; a snapshot is requested |
| `validateSurface` refuses or throws | `rejected`, `validation_failed`; tree, inputs, local state, and action answers roll back atomically; no content change fires, and a snapshot is requested (one `status` change with empty lists) |
| An update after `surface.failed` | `rejected`, `inactive_surface` |

A gap waits `gapTimeoutMs`, then the session calls `onSnapshotNeeded` once for that place. Held events stay, and a late event can still close the gap. The request or its answer can
get lost too: while later events keep arriving, the request repeats after `10 * gapTimeoutMs`, at least one second apart. A request that a listener
made useless before it went out, by a close or by the missing event, is not sent.

Answer with a `surface.started` that has the present state, revision and epoch.

| The surface | `surface.started` | Result |
| --- | --- | --- |
| closed, and this id has used a scope | without an epoch | `missing_epoch` |
| otherwise not open | any except a retired epoch | opens it |
| same epoch | revision above; or equal while a snapshot is wanted or after a failure | `applied`, a snapshot |
| same epoch | otherwise | `stale_revision` |
| any | with an epoch that ended, or in which the surface was closed | `retired_epoch` |
| any | with a new epoch | `applied`, a new run; the old epoch ends |
| has an epoch | without one | `missing_epoch` |
| no epoch on both sides | revision above; or any while a snapshot is wanted or after a failure | `applied`, a snapshot |
| no epoch on both sides | otherwise | `stale_revision` |

A snapshot is compared with the present state. Nodes with the same id and content stay the same objects, and user values stay.

`surface.completed` says that the producer is done for now. A later update makes the surface `streaming` again. `surface.failed` ends the run: only a start continues it.

Two limits of these rules:
- A surface without an epoch cannot tell a late duplicate from a restart while it waits for a snapshot. Send an epoch.
- Epochs have no order. If the very first start of an old run arrives after the start of the new run, it looks like a newer run. Keep the starts of two runs in order.

## User input

A component can own one property, for example `value` of a field, `checked`, `open` or `selected`. The producer proposes its value and the user decides.

| State | Producer writes another value | Ends when |
| --- | --- | --- |
| producer's value | shown | the user changes it with `setInput` |
| user's value | kept; `conflict` shows the producer's value | `clearInput`, `resolveConflict(id, "theirs")` |
| delivered: an action sent exactly this value and succeeded | shown; the user's value is released | the user changes it, or the producer writes |

For a delivered value, a `set`, an `append`, or a `data` operation at the bound path or above it counts as a write even when the value is the same. So `set` with an empty value clears a form after it was sent.
A `replace`, an `insert` and a snapshot carry every property of a node, also the ones that nobody meant to change. So they count only when they bring another value. To clear a form whose value was already empty, send `set`.

By default, while a node is degraded, its value is kept but hidden, and `setInput`, `clearInput` and `resolveConflict` return `false`.

By default, removal, replacement, another component, a snapshot and a new epoch keep the user's value. It returns when a component that owns the same property returns under the same id. An action can send
it while the control is away, so earlier steps of a workflow stay part of the request. A value that was typed into a password field never enters a checkpoint, the trace or a stored action.
Its `input` has `secret: true`, also after the producer changed the `kind`. Never draw such a value or its `conflict.value` as readable text. Changing a field to password also hides earlier requests that sent its input from future checkpoints. A restored record lacks input references. On this change the next checkpoint omits arguments from **all restored requests on that surface**, even unrelated ones. In-memory retries still work. After another restore, re-enter values or, for a keyed action, check the result with the service before using a new key.

Do not put secrets in producer content, ids, tags or service messages. Snapshots preserve the producer's own content, not user edits. Treat live views, action records and requests as sensitive; use `checkpoint()` for persistence, not `actions()` or `inputs()`.

`input.problem` is one of `required`, `too_long`, `bad_number`, `too_small`, `too_large`, `bad_format`, `not_an_option`. The last one means that the value is no option of the field, no row of the table, no tab of the tabs, or no point of the chart, for example because the chosen row is gone. A row counts when it is a child of the table and is shown as a `row` that is not degraded. The table is reported as changed when its chosen row stops to count, or counts again.
An action whose arguments name a control with a problem is refused with `invalid_input`. These checks help the user. The service must check again.

## Scope and retention

A surface id names a place on screen. The host's `scope` names the task in that place. The producer's `epoch` names one run within the task. Changing the run alone does **not** clear the form.

- Use `createSurfaceSession({ scope: "trip-1" })` for a single task. In a shared session, call `session.setScope(id, "trip-2")` before delivering the next task's events. No event field, including `meta.task`, can change the binding.
- A switch closes just that surface. The mount stays, the old view refuses writes, held events and user values go, pending handlers receive an abort signal, and all action records for that id are removed. Late promises cannot settle the new request. Aborting does not undo a service call.
- Start again with a fresh epoch. When an id has ever had a scope, a start without an epoch after a close is stale (`missing_epoch`), even after returning to the unscoped default. The first start and ids that never had a scope need no epoch. Ended epochs stay retired across a switch or restore, except the specific run recovered by restore. The limits below apply.
- Stop the old stream before switching. An unseen epoch has no known owner. A wire snapshot contains producer content, **not** proof of ownership: only deliver it on the right stream.

`inputRetention` controls how long a user value lives **within** a task:

| Policy | When the user value goes away |
| --- | --- |
| `"scope"` (default) | When the surface closes, its scope changes, or the rules in [User input](#user-input) release it. |
| `"visible"` | Also when a committed event or a restore leaves the control absent, degraded, unable to own that value, hidden, or inside a hidden or replaced container. This includes an unmet root requirement. |

Visibility follows the protocol, not CSS or the viewport. A closed disclosure still counts. A move, a remove and insert in one update, or a new run that keeps the control visible retains the input. A refused update never releases it.

In `"visible"` mode `setInput` refuses off-screen controls. A new `act` cannot read them via `$input`, not even a hidden producer value. If the request could otherwise run it returns `invalid_input`; a pending or completed keyed action still reports its existing state. Use a literal or `$bind` for fixed producer data. An empty optional control on screen can still supply `null`.

This policy does not erase past requests. `retryAction(id)` is an explicit host request to resend its **original** stored arguments, even after the field disappears. Use `checkpoint({ inputs: false })` to omit stored arguments and values. In JavaScript a supplied policy other than `"scope"` uses the stricter rules; omitting it or passing `undefined` keeps the default.

## Actions

`view.act(nodeId)` resolves the arguments, checks the controls that they name, records the request as `pending`, and then calls `onAction`. Nothing else calls `onAction`:
not an event, not a restore, not a new subscriber.

| Status | Next | A click |
| --- | --- | --- |
| `pending` | a result, or `unknown` after `actionTimeoutMs` or a restore | refused, `pending` |
| `succeeded` | final | refused, `already_done` |
| `failed` | `pending`; a late `rejected` or `succeeded` | sends again, with the same id and `attempt + 1`. For `repeat` see below |
| `rejected` | `pending`; a late `succeeded` | sends again, like after `failed` |
| `unknown` | any result, also a late one | refused, `outcome_unknown`; with `resend: "same-id"` it sends again |

- A result comes from the return value of `onAction`, from `settleAction`, or from a `surface.action` event. When `onAction` throws or rejects, the action is `failed`.
- The answer of the service counts more than a broken connection, whichever comes first. So a refusal corrects `failed`, and a success corrects `failed` and `rejected`: after a refusal the same id can go out again, also from
  another page. Nothing corrects a success, and a second answer of the same kind is `stale`.
- After a new attempt started, the return value of an earlier `onAction` counts only when it is a success: what was done is done, but a refusal or an error says nothing about the attempt that runs now. `settleAction` and `surface.action` name the request and
  not the attempt, so their result always counts for the last one. A service that refuses must not send that event again after a new attempt.
- `node.action.last` is the answer to the request of that node that ended last: its `id`, `status` and `message`. A service often refuses because the offer changed, and then the button offers another action: its `state` is `ready` and it has no
  `message` of its own, but `last` still says why. The node is in `updated` when `last` changes. `last` ends when the node sends a new request, when a new epoch starts, and when the node is removed (not when one event removes it and inserts it again).
  An answer that arrives while the node is away waits for its return. An answer that arrives after a newer press is shown too, because it is news: compare `last.id` with the ids in `session.actions()`.
- `retryAction(id)` sends a failed, rejected or unknown action again with its first arguments. The `signal` of the earlier attempt aborts then, and also on `close` and `dispose`.
- The id is made from the surface, epoch, node, name and arguments, or from `action.key` instead of the arguments. When present, the host scope is also part of the id, even with a key and no epoch. Without a scope the id is unchanged. The same intent has the same id after a double click, a reconnect, a reload and even a lost ledger.
  Another argument is another intent. A key with other arguments gives `key_conflict`.
- `repeat: true` lets a button send the same intent more than once. A control that sends its `action` on change repeats by default. Each press is a new request with a new id, also while an earlier one is `pending` or `unknown`.
  There is one exception: when the last request `failed`, the same arguments go out again under its id with `attempt + 1`, because the service can have done it and its answer got lost. Other arguments, and a press after `rejected`, get a new id.
- When an argument comes from a password field and there is no `key`, the id holds a secret of the session, so that nobody can guess the password from it. After a restore such a request counts as sent until its result is known.
- A checkpoint without the arguments of an action (a password, or `inputs: false`) cannot send them again by itself. After the user typed the values again, `retryAction` sends them when the id
  proves that they are the same. Two cases have no such proof. With a password and no `key`, the present values go out under the first id, and never with an empty password. With a `key`, nothing goes out:
  `retryAction` gives `invalid_input`, `act` gives `key_conflict`. Settle the action with the result that the service knows, or let the producer send a new `key`.
- A button works when the surface is `completed`, or at once with `liveAction: true`. A protocol 1 button without `action` sends its own node id as the name.

The id is a short hash, not a signature.

## Changes for a renderer

A listener gets one `SurfaceChange` after each commit, never a partial one.

1. Read `getNode(id)` again for each id in `updated`. A node can become a container here.
2. For each id in `placed`, in this order, build or reuse the node and put it before `getNextId(id)` in `getParentId(id)`. A new subtree is listed by its root; build the rest from `getChildIds`.
3. Release each id in `removed`. Descendants are listed too. Do this last: a node that moved out of a removed container must leave it first, or a DOM loses its focus, selection and scroll position.

`getNode`, `getChildIds`, `info` and `snapshot` return the same object until their content changes. A container keeps its object when only its descendants change.
Listeners, `onAction`, `onSnapshotNeeded` and `onTrace` may call the session. Their changes are delivered after the present one. When one of them throws, nothing else is affected.

## Checkpoint, upgrade and rollback

`session.checkpoint()` returns plain JSON with every surface, the user's values and the ledger. `restore(checkpoint)` checks it like an event, with the limits of this session, and restores all of it or nothing. Pending actions become `unknown`.
Each action has `last`, which says whether its node still shows that answer. A checkpoint of version 0.2.0 does not have it. Then the newest request of a node decides, and shows its answer when it has one.
A restore can also bring actions of a surface that is open already. It is told in a change with the cause `action`, and an answer from the file never replaces what the session knows about the node. Version 0.2.0 reads the checkpoints of later 0.2 versions and skips `last`.
Held events are not part of it: after a reconnect the producer sends them again, or a snapshot. `checkpoint({ inputs: false })` leaves out all user values and arguments.

- Version 1 stores an optional `scope` per surface and per action. After validating the file, `restore` compares each with the host binding for that surface id, including the absence of a scope. A single difference returns `scope_mismatch`, even for an open surface. No file can select its own scope. This check cannot detect a forged file: protect storage and verify ownership.
- Calculated values of `./compile` are not in it, so their places are empty after a restore. Compile the same text again with a new epoch: [After a reload](API.md#after-a-reload).
- Save the checkpoint inside `onAction` before you send. The record is already `pending`, so a crash cannot make a second request with a new id.
- A checkpoint with a larger `version` gives `unsupported_checkpoint` and changes nothing. Keep the stored bytes.

**From protocol 1.** Send a flat `State` as the first event, then `surface.completed` if it was completed, then the drafts:

```js
session.receive({ type: "surface.started", data: { surfaceId: state.id, revision: state.revision, root: { children: state.items } } })
if (state.status === "completed") session.receive({ type: "surface.completed", data: { surfaceId: state.id, revision: state.revision } })
for (const [id, value] of drafts) session.surface(state.id).setInput(id, value)
```

**Back to protocol 1.** `toFlatState(view)` returns `{ state, omitted }`. `state` has at most 128 items of 4,096 characters, fits in one event of 512 KiB, and passes `apply`. `omitted` names every visible node that does not fit.
Protocol 1 cannot switch a control off. So a button that is disabled, degraded or has a malformed `action` becomes a text, and a degraded field becomes a text with its label and its value, without the value of a password.
`view.inputs()` has the drafts. Actions with arguments, nesting and data have no form in protocol 1.

## Limits

`DEFAULT_LIMITS` holds the defaults. Pass `limits` to change them.

| Limit | Default | When it is reached |
| --- | --- | --- |
| `maxSurfaces` | 64 | `rejected`, `max_surfaces`. As many unknown surfaces can wait for their start; `close(id)` forgets one. |
| `maxNodes`, `maxDepth`, `maxOps` | 10,000, 64, 256 | `rejected`. Nodes and depth count during the event. |
| `maxEventBytes` | 4 MiB | `event_too_large` |
| JSON levels | `2 * maxDepth + 32` | `invalid_event` |
| `maxTextLength`, `maxDataBytes` | 262,144 characters, 1 MiB | `max_text`, `max_data` |
| `maxHeldEvents` in a surface, `maxHeldBytes` in a session | 64, 4 MiB | `max_held` for the new event, and a snapshot is requested |
| `maxInputs` in a surface | 1,000 | `setInput` returns `false`. A delivered value of a node that is gone makes room. |
| `maxState` | 256 names | `max_data` for an event. `setState` returns `false`. Local values also count toward `maxDataBytes`. |
| `maxActions` | 256 | The oldest action with a result is forgotten. Without one, `act` gives `max_actions`. |
| ended epochs in a surface, closed surfaces | 16, 64 | The oldest is forgotten. |

`gapTimeoutMs` is 1,000 and `actionTimeoutMs` is 60,000. A `message` names the cause and one repair.

**Large tables without raising limits.** `createTableWindow` and `VirtualizedTable` in `./react` expose up to 300,000 logical rows (for example 100,000 rows × 10 columns = 1,000,000 cells) without changing `DEFAULT_LIMITS`: the active protocol surface holds at most 120 visible rows plus 2 pinned rows (123 nodes total), and each window move is one atomic `surface.updated` of at most 245 operations (within `maxOps: 256`).

**Whole-surface validation.** When the host supplies `validateSurface(candidate)`, it runs synchronously inside the same transaction after tree updates and visibility/input/state cleanup and before commit, for all four surface events (`surface.started`, `surface.updated`, `surface.completed`, `surface.failed`, including held events as they drain) and for each surface in `restore` (where a refusal returns `invalid_checkpoint` and restores nothing). It does not run for `setInput`, `setState`, `act`, or `surface.action`. Read `candidate` rather than mutating the session; re-entrant mutating calls during `validateSurface` are refused. When piping `./compile`, check completeness only when `candidate.status === "completed"` because `createStreamCompiler().pipe` stops after a refusal.

## What the host must do

- **Bound the bytes before the parse.** `receive` checks the length of a string, but the string is already in memory. Set a limit in the transport.
- **Authorize each action in the service.** The names, arguments and ids come from a model. `allowActions` is a filter, not a permission.
- **Remove duplicates by `action.id` in the service.** The session prevents them as long as its ledger lives. Only the service can do it after the ledger is lost or is on two devices.
- **Store checkpoints and protect them.** They hold what the user typed, except passwords.
- **Send `hello`, answer snapshot requests, and send the end of a run again after a reconnect.** A lost last event leaves no gap that a consumer could see.

The trace (`onTrace`) has ids, codes, revisions, counts, and pointers to unknown keys. It never has a property value, user input or an argument.
