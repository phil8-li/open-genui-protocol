# Architecture

## Data flow

```text
 host transport                                   host service
      | JSON text or object                             ^ ActionRequest, with an id
      v                                                 |
 ./surface  receive -> reader -> order -> store         | onAction
            protocol.ts          surface.ts live-tree.ts|
                                    |                   |
            user values, action list, checkpoint -------+
                                    | SurfaceChange: ids that were placed, removed, updated
                    +---------------+----------------+
                    v               v                v
                 ./dom           ./react      your own renderer
                    | setInput, act |
                    +------> SurfaceView

 ./inspect   recorder beside the transport, inspector behind onTrace

 protocol 1:  ./events parser -> . apply or replay -> State -> renderKeyed or renderText
 ./tree    :  your operations -> immutable snapshot of your own node types
```

- `src/protocol.ts` turns untrusted input into one frozen event, or a refusal.
- `src/live-tree.ts` is the store of one surface. It changes in place and writes an undo log, so a refused event restores everything. It gives a frozen snapshot only when somebody asks.
- `src/components.ts` checks properties against the catalog, follows bindings, and turns unknown content into known content.
- `src/actions.ts` makes action ids and holds the list of sent actions.
- `src/surface.ts` joins them: order of events, user values, actions, checkpoint.
- `src/expr.ts` and `src/compile.ts` turn a text into events. They never import the session. Expressions stay in the compiler: a node gets `{ "$state": "=3" }`, and the compiler writes the result of its third calculation under that name.
- `src/dom-engine.ts`, `src/dom-core.ts`, `src/dom.ts`, and `src/react.ts` read a `SurfaceView` and never import the session at run time. `./dom-core` mounts the 13 original components without loading `src/dom-primitives.ts` or `src/sandbox-css.ts`; `./dom` wraps the same engine with all 25 built-in components.
- `src/index.ts` is protocol 1. `src/tree.ts` is the tree of your own types. Neither uses the session.

## Who owns what

| The library owns | The host owns |
| --- | --- |
| Validation, limits, order, atomic updates | The connection, reconnecting, and a limit on bytes before the text is in memory |
| The user's values while the session lives | Where a checkpoint is stored, and its protection |
| Action ids, states, and one request at a time | Permission for each action, and removal of duplicates by id in the service |
| Elements inside the root of a mount | The root, the styles, the URL that an asset may load |
| Snapshot requests | The answer from the producer |

A crash loses what was after the last stored checkpoint. An action that was `pending` comes back as `unknown`, never as sent again.

## Invariants

Each one has a test. A change that breaks one is a defect, also when all other tests pass.

1. An event commits whole or changes nothing. A listener never sees a part of it.
2. The final state depends on the set of events and not on their order, as long as each gap closes inside the buffer. The starts of two runs must arrive in order.
3. An event of an older revision or an ended epoch never changes anything.
4. A node stays the same object until its own content changes. A container stays the same when only something inside it changes.
5. No producer event deletes or replaces a user value, unless an action delivered that value and succeeded, or the host chose `inputRetention: "visible"` and the control is no longer visible at commit. It can mark a conflict or a problem.
6. An action runs only from `act` or `retryAction`. `receive`, `restore`, `replayInto` and a mount never call `onAction`.
7. An action id is sent again only after `failed` or `rejected`, by `retryAction`, or with `resend: "same-id"` after an unknown result.
8. A degraded node offers no action and no input.
9. No function, HTML, regular expression or expression of a producer runs, and no URL loads without the host.
   `./compile` calculates a closed arithmetic language without access to objects, functions or time, for a host that imports it. No event can carry an expression.
10. Every buffer has a bound. When it is full the result says so, and what was accepted stays.
11. A trace has ids, codes, revisions and counts. It never has a property, a user value or an argument.
12. Two surfaces share no state.
13. Only the host chooses scope. A switch ends the previous surface; no value, held event or action record carries into the next task.

## Two trees, two contracts

`./tree` returns a plain frozen array of children in each snapshot, and it runs `validateNode` of the host inside a batch. So it needs an overlay that keeps the old tree readable, and each commit copies the child list of a changed container.
`./surface` runs the synchronous read-only host check (`validateSurface`) after cleanup and before commit (a table recovery snapshot must pass both update and start checks), guards against re-entrancy with a session flag, and returns ids. So its store still changes in place with an undo journal, and the cost follows the change and not the width of the list. One store for both was rejected for these reasons.

In a `./tree` batch, each touched parent gets one child list that the batch may change, and positions are corrected once at the end. Before 0.2.0 each operation corrected all later siblings.

## Decisions

| Decision | Rejected | Why |
| --- | --- | --- |
| Protocol 2 in new entries | A wider `apply` | The strict codes of protocol 1 are a tested contract, and a wider union breaks an exhaustive `switch` |
| Operations by node id | JSON Patch for the tree | A numeric path means something else after a sibling moves |
| The revision is the only barrier | A "resync" mode that drops events | It throws away valid events |
| Expressions in `./compile`, values in the session | An evaluator in the session | No event can carry code, other languages need no copy of the evaluator, and hosts without the compiler do not pay for it |
| Neighbouring inserts of one batch share one splice | One splice for each | The cost of 256 inserts in a list of 10,000 fell to a fifteenth |
| One comparison for each data pointer | One for each reader | 1,000 nodes that show one value need one lookup and not 2,000 |
| An optional `epoch` names a run | A stricter comparison of revisions | A restart at revision 0 is legal |
| User values belong to the session | Values in the control | A control can go away and come back |
| Check visibility after the whole update | Clear on each removal | A move or removal followed by reinsertion in the same event must not lose input |
| Close the surface on a host scope switch | Clear only the input map | The old tree, requests and held events could still affect the next task |
| Host scope in the action id and checkpoint | Separate sessions alone | Sessions isolate live state but can still generate identical ids and restore each other’s files |
| An action id is made from the content | A random id | It has to be the same after a reload |
| The last answer of a node is part of its view, in `action.last` | The answer in `action.message` of the new offer | A host must be able to tell an answer to this offer from one to an earlier offer |
| A plain JSON catalog with a small checker | A schema library | Size, a dependency, and use from other languages |
| `moveBefore` when the browser has it | Only `insertBefore` | `insertBefore` ends a composition and loses focus |
| Optional `unit` on columns and `values` on rows in `compilePlainTable` | Changing `coreCatalog` or parsing numbers in `./react` | Unknown properties pass through `ViewNode.props` cleanly, `./dom` ignores them, and `./react` needs no number parser |
| Run `validateSurface` in-place after cleanup with an undo journal | Deep-cloning the surface tree before each event | Cloning scales with total surface size on every event; the undo journal keeps small updates within 0–3% of baseline |
| Windowed 120-row active surface (`createTableWindow` + `VirtualizedTable`) in `./react` | Raising `DEFAULT_LIMITS.maxNodes` to 1,000,000 | Preserves protocol safety ceilings (`maxNodes: 10,000`, `maxOps: 256`) while keeping mounted DOM cells well under 2,000 |

## Composition

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) resumes a stream of frames. Its frame numbers and the revisions of a surface are independent: resume the frames first, then pass each event to `receive`.
