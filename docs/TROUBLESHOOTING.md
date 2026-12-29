# Troubleshooting

First look at what the session said. `receive` returns an outcome, a code and a message with the cause and one repair. For a log, connect an inspector:

```js
import { createInspector } from "@phil8-li/open-genui-protocol/inspect"
import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"

const inspector = createInspector()
const session = createSurfaceSession({ onTrace: inspector.onTrace })
session.receive({ type: "surface.updated", data: { surfaceId: "trip", baseRevision: 3, nextRevision: 4, patch: [{ op: "remove", nodeId: "old" }] } })
for (const entry of inspector.entries()) console.log(entry.kind, entry.outcome, entry.surfaceId, inspector.explain(entry))
// event held trip Revision gap; send surface.started.
```

## Symptoms

| What you see | Cause | What to do |
| --- | --- | --- |
| An earlier field vanished and `act` gives `invalid_input` | `inputRetention: "visible"` will not read a removed or hidden field | Ask for it again, or use `"scope"` for a multi-step form in the same task. |
| The form is empty after `setScope` | A switch closes the surface | Deliver a new `surface.started` with a fresh epoch or restore that task’s checkpoint. Read the new view, not the old one. |
| The surface stays empty | No `surface.started` arrived, or it was refused. Or the root `requires` something that is missing. | Read the result of `receive`, then `session.surface(id)?.info()`. `missing` names the requirements. |
| A button does nothing and `action.state` is `waiting` | The producer is not done | Send `surface.completed`, or set `liveAction: true` on the button. |
| A button is off | It is disabled, the surface failed, `onAction` is absent, or `allowActions` does not have the name | `view.act(id)` returns the code. |
| A button works only once | The same intent runs once | For a new intent change an argument or the `key`. For a button that may repeat, send `repeat: true`. |
| A button is `ready` again and nobody sees why the service refused | The offer changed, so the button offers a new action without a message | Show `action.message ?? action.last?.message`. `./dom` does it. |
| A failed surface is announced twice in React | The page has its own message beside the alert of `Surface` | Pass `renderAlert={() => null}`, or draw the message there. |
| An action stays `pending`, then becomes `unknown` | `onAction` returned nothing and no result came within `actionTimeoutMs` | Return the outcome, call `settleAction`, or send `surface.action`. |
| The producer's new value does not show in a field | The user has a value there | This is the rule. Show `input.conflict`, and call `resolveConflict` or `clearInput`. |
| The interface stops and `info().waiting` is `snapshot` | An event is lost | Pass `onSnapshotNeeded`, and let the producer answer with a `surface.started` of the present state. |
| An unknown component shows as text or as a group | The catalog does not have it | `degraded` has the type and the reason. Add it to the catalog, or upgrade the package. |
| An action is refused although a row or a point was chosen | The row or the point is gone, or the row is degraded: `input.problem` is `not_an_option` | The user chooses again. Keep the ids of rows stable when you send them again. |
| A picture shows only its label | The renderer requests nothing by itself | Pass `resolveAsset`. |
| The elements have no style | The package has no stylesheet | Start from [the example](RENDERERS.md#example-stylesheet). |
| Focus or text is lost on each update | The application builds the root again | Call `mountSurface` once and keep the root in the page. |
| `Cannot find package 'react'` | `./react` needs your React | Install `react`, or use `./dom`. |
| `ERR_PACKAGE_PATH_NOT_EXPORTED` | The import names a file inside the package | Use one of the nine entries. |
| A script ends before the snapshot request | The timers of a session do not keep Node.js alive | Keep the process alive with your own connection. |
| Main entry: buttons stay disabled | They work only after `surface.completed`, and never after a failure | Send it, or use `./surface` with `liveAction`. |
| Main entry: memory grows in a long `replay` | It keeps every snapshot | Set `maxSnapshots`. |

## Codes of `receive`

An event is applied whole or changes nothing. When the last column says "asks", the session calls `onSnapshotNeeded` by itself.

| Outcome | Code | Meaning | What the host or the producer does |
| --- | --- | --- | --- |
| `applied` | none | Committed. `skipped` can name content that this version does not know. | Nothing |
| `held` | `revision_gap` | It came early. It waits for the missing event or the start. | Nothing. After `gapTimeoutMs` the session asks. |
| `stale` | `stale_revision` | Already known, or the action already has a result | Nothing |
| `stale` | `retired_epoch` | An event of a run that ended | Nothing. For a new run, use a new epoch. |
| `stale` | `missing_epoch` | The event lacks the current epoch, or a surface that has used a scope reopened without one | Send the epoch with each event. |
| `stale` | `inactive_surface` | The host closed the surface | Send a start to open it again. |
| `ignored` | `unsupported_event` | An unknown event type | Nothing. A producer sends changes as `surface.updated`. |
| `ignored` | `unknown_action` | A result for an action that this session does not have | Check the action id. |
| `rejected` | `inactive_surface` | An update after a failure | Send a `surface.started`. |
| `rejected` | `event_too_large` | Above `maxEventBytes` | Send a small start and add the rest with `insert`, or raise the limit. |
| `rejected` | `invalid_json` | Not one complete JSON text | Repair the framing of the transport. Send one event in each message. |
| `rejected` | `invalid_event` | A wrong envelope, id, revision or operation | Asks when it was the next event of its run. Correct the producer. The message names what is wrong. |
| `rejected` | `unsupported_op` | An unknown operation with `must: true` | Asks. Send known operations. |
| `rejected` | `unknown_node`, `duplicate_id`, `replacement_id_mismatch`, `out_of_range`, `invalid_move`, `invalid_target`, `invalid_path` | An operation does not fit the present tree or data | Asks. Correct the producer: its picture of the surface differs. |
| `rejected` | `max_nodes`, `max_depth`, `max_text`, `max_data` | The surface gets too large | Asks. Send less, or raise the limit. |
| `rejected` | `max_surfaces` | Too many open surfaces | Close one. |
| `rejected` | `max_held` | Too many early events | Asks. The snapshot replaces what was refused. |
| `rejected` | `validation_failed` | Host `validateSurface` returned false / `{ ok: false }` / threw, or an internal cleanup failure rolled the event back | Asks. Nothing changed (tree, inputs, local state, and ledger rolled back). Check `message` for the host code/reason, or validate completeness only on `candidate.status === "completed"`. |
| `rejected` | `disposed` | The session is disposed | Create a new one, and restore a checkpoint. |

A refused `surface.started` of a new surface asks for nothing: send a corrected one. A text that is not JSON, or that is too large, names no surface, so nothing is asked for at that moment. The next event of the surface opens a gap, and then the session asks. If no event follows, only the producer knows that something was lost: send the end of the run again after a reconnect.

## Codes of `act` and `retryAction`

| Code | What to do |
| --- | --- |
| `invalid_input` | Show `problems`. The user corrects the fields. Without `problems`, an argument has no value yet, or the arguments were not stored. |
| `waiting` | Wait for `surface.completed`, or use `liveAction`. |
| `pending` | Wait for the result. |
| `already_done` | Nothing. The service did it. |
| `outcome_unknown` | Ask the service with the action id. Then call `settleAction` with the answer, or `retryAction`. |
| `key_conflict` | The `key` was used with other arguments. The producer sends a new key. |
| `not_allowed` | Add the name to `allowActions`, or pass `onAction`. |
| `disabled` | Wait until the producer enables the button or starts the surface again. |
| `max_actions` | Too many actions without a result. Settle one. |
| `unknown_node`, `no_action` | The node or the action is gone. Read the view again. |
| `disposed` | The surface is closed or the session is disposed. |

## Codes of `restore`

| Code | What to do |
| --- | --- |
| `invalid_checkpoint` | Nothing was restored. Keep the bytes for a report, and ask the producer for a snapshot. |
| `scope_mismatch` | The saved surfaces or actions belong to another task, or only one side has a scope. Check the owner in trusted storage. Do not choose the scope from the file. |
| `unsupported_checkpoint` | A newer version wrote it. Keep the bytes and upgrade. |
| `surface_exists` | Restore before you receive events, or close that surface. |

## Codes of the main entry

`apply` and `replay` throw `SurfaceError` with a `code`. The state from before stays valid. With `conflictPolicy: "resync"`, `replay` does not throw for these: it reports them to `onConflict`.

| Code | Cause | What to do |
| --- | --- | --- |
| `event_too_large` | Above `maxBytes` (512 KiB) | Send less. |
| `invalid_event` | A wrong envelope, an unknown key, or a value that JSON cannot hold | Correct the producer. If events are lost, ask for a snapshot. |
| `invalid_start` | A start for a surface that exists, or a bad root | For a new run call `apply(undefined, event)`. |
| `invalid_item` | An unknown item type or property, or a text above 4,096 characters | Use the four item types, or `./surface`. |
| `inactive_surface` | Another surface id, or an update after the end | Send the event to its own state. After the end, start again. |
| `stale_revision` | The revision or the epoch does not match | If it is older, drop it. If it is newer, get a snapshot. |
| `out_of_range`, `unknown_node`, `duplicate_id`, `replacement_id_mismatch` | A patch does not fit the state | Ask for a snapshot. |
| `too_many_items` | More than 128 items. In `replaySurfaces`: more than `maxSurfaces` surfaces | Remove before you insert, or use `./surface`. Raise `maxSurfaces`, or replay fewer surfaces at once. |

## Categories of `./tree`

`apply`, `reset`, `patchTree`, `nodeMap` and `createTreeSession` return `null`. For a session, `stats().lastRejectionCategory` and the `reject` event have the reason.

| Category | What to do |
| --- | --- |
| `unknown_node`, `out_of_range`, `duplicate_id`, `replacement_id_mismatch` | The producer's tree differs. Call `reset` with a full snapshot. |
| `max_patches`, `max_nodes`, `max_depth` | Send smaller batches, or raise the option. Remove before you insert. |
| `invalid_input` | A malformed operation, a move into its own subtree, `set` of `id`, `type` or `children`, or `append` to a property that is not a string |
| `validation_failed` | `validateNode` returned `false` or threw. |
| `uncloneable_payload` | Send plain data. |
| `reentrant_apply` | Call `apply` after the running one, not from `validateNode` or from a listener. |

## Limits

The limits of `./surface` and their results are in [PROTOCOL.md](PROTOCOL.md#limits). The others:

| Where | Limit |
| --- | --- |
| Main entry and `./events` | 512 KiB and 64 levels for one event, 256 patches, 128 items, 4,096 characters for a text, 128 options, a failure message of 200 characters. In `"resync"`: 64 waiting events for each surface, 4 MiB of them in one call, 16 old epochs. `replaySurfaces`: 64 open surfaces, and as many that wait for their start; `maxSurfaces` changes both. |
| Drafts of `renderKeyed` | 1,000 waiting values for one drafts map |
| Compact frame | 4 MiB, 4,096 events |
| `./tree` | 10,000 nodes, 64 levels, 256 operations. Options change them. |
| `./dom` | A table draws at most 256 columns and 50,000 cells. A chart draws at most 64 series, 2,000 points and 10,000 values. Above that the element shows a message. |
| `./inspect` | 1,000 events and 4 MiB in a recorder, 500 trace entries. Options change them. |
