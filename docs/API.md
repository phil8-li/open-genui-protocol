# API reference

Every public name of every entry point. The declaration files in `dist/` have the exact types, and an editor shows them. All entries are ES modules.

| Entry | Names |
| --- | --- |
| [`./surface`](#surface) | `createSurfaceSession`, `readProtocolEvent`, `toFlatState`, `coreCatalog`, `commonProps`, `DEFAULT_LIMITS` |
| [`./compile`](#compile) | `createStreamCompiler`, `compileStream`, `compileDocument`, `compilePlainTable`, `parseExpr`, `parseTemplate`, `evaluateExpr`, `COMPILE_LIMITS`, `PLAIN_TABLE_LIMITS`, `EXPR_LIMITS` |
| [`./dom`](#dom) | `mountSurface` |
| [`./dom-core`](#dom-core) | `mountSurface` for the 13 original components |
| [`./theme`](#theme) | `themeTokens`, `GENUI_THEME_TOKENS`, `GENUI_THEME_CSS`, `createThemeCss`, `getSandboxThemeCss`, `installGenUITheme` |
| [`./react`](#react) | `Surface`, `ComparableTableCard`, `VirtualizedTable`, `createTableWindow`, `useSurface`, `useSurfaceNode`, `useSurfaceChildren` |
| [`./inspect`](#inspect) | `createRecorder`, `createInspector`, `replayInto`, `redactEvent`, `outline`, `describeSurface`, `createNativeAdapter` |
| [`.`](#main-entry) | `apply`, `replay`, `replaySurfaces`, `render`, `renderKeyed`, `disposeKeyed`, `renderText`, `readFields`, `announce`, `createDraftScope`, `createHistoryBuffer`, `createSelector`, `createSurfaceObserver`, `classifyResyncReason`, `SurfaceError`, limits; also everything of `./events`, and `createTreeSession` |
| [`./events`](#events) | `parseSurfaceEvent`, `parseSurfaceEventResult`, `encodeSurfaceEventBatch`, `decodeSurfaceEventBatch`, `isSurfaceEventType`, `isNodeId`, `isJsonValue`, `isTransition`, limits |
| [`./tree`](#tree) | `createTreeSession`, `patchTree`, `nodeMap`, limits |

Each `js` example on this page runs as printed in a clone, from the repository root. In your project, only the fixture imports are missing.

## `./surface`

```js
import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"

const session = createSurfaceSession({
  allowActions: ["approve"],
  onAction: async (action) => ({ status: "succeeded", message: `Approved ${action.args.amount}` }),
})
session.subscribe((change) => console.log(change.cause, change.updated))
session.receive({ v: 2, type: "surface.started", data: { surfaceId: "invoice", epoch: "run-1", revision: 0, root: { children: [
  { id: "sum", type: "text", text: "Pay $40 to Example Ltd." },
  { id: "yes", type: "button", text: "Approve", liveAction: true, action: { name: "approve", args: { amount: 40 } } },
] } } })

const view = session.surface("invoice")
console.log(view.act("yes").action.status) // pending
await new Promise((done) => setTimeout(done))
console.log(view.getNode("yes").action) // { name: "approve", state: "done", message: "Approved 40", last: { id: "a_…", status: "succeeded", message: "Approved 40" } }
console.log(view.act("yes").code) // already_done
```

### `createSurfaceSession(options?)`

Returns a `ReactiveSurfaceSession`: a `ScopedSurfaceSession` with `getState` and `setState`, which is a `SurfaceSession` with `setScope`. The original interface still works for custom implementations: a hand-made `SurfaceSession` must return the same `SurfaceView` object while a surface stays open (until `close`) and return a new one on reopening, so `./react` keeps component state during updates and resets it across openings.

The factory throws `RangeError` for an invalid scope, a limit or a timeout that is not a number of 0 or more, and `TypeError` for a catalog without `text` and `group`.

| Option of `SurfaceSessionOptions` | Default | Meaning |
| --- | --- | --- |
| `onAction(request, { signal })` | none | Runs the real action. Return an `ActionOutcome`, a promise of one, or nothing when the result comes later. Without it no action can run. |
| `allowActions` | every name | Action names that may reach `onAction`. |
| `resend` | `"never"` | `"same-id"`: a click may send an action with an unknown result again. Use it only when the service removes duplicates by id. |
| `inputRetention` | `"scope"` | Keep inputs for the task, including earlier steps. `"visible"` releases any input whose control is no longer offered or is hidden. [Rules and limits](PROTOCOL.md#scope-and-retention). |
| `scope` | none | Host task or object id for every surface: 1–128 ASCII letters, digits or `. _ : @ / + -`. Appears on `SurfaceInfo`, `ActionRequest`, `ActionRecord` and stored surfaces and actions only when set. |
| `onSnapshotNeeded(request)` | none | An event is missing. Ask the producer for a `surface.started`. |
| `validateSurface(candidate)` | none | Synchronous whole-surface check run inside the same atomic transaction after cleanup and before commit. Receives a read-only `SurfaceCandidate` (read the candidate, never mutate the session inside it) and returns a `SurfaceVerdict` (`true` or `{ ok: true }` accepts; anything else or a throw rolls back the tree, inputs, local state, and ledger with `validation_failed`). Runs on surface events and `restore`, not on `setInput`, `setState`, `act`, or `surface.action`. Check completeness only when `candidate.status === "completed"`. |
| `onTrace(entry)` | none | One `TraceEntry` for each decision, without content. |
| `catalog` | `coreCatalog` | Components that this consumer knows. |
| `limits` | `DEFAULT_LIMITS` | Any subset of `SurfaceLimits`. |
| `gapTimeoutMs`, `actionTimeoutMs` | 1,000, 60,000 | Time before a snapshot request, and before a pending action becomes `unknown`. |
| `clock` | system time | A `SurfaceClock` with `now()` and `schedule(run, ms)`, for tests. |

During validation, subscribe and unsubscribe calls have no effect. After rollback, a rejected update can still set `waiting` to `"snapshot"` and notify existing subscribers with a `status` change requesting recovery. The rejected rows are never published.

`session.setScope(surfaceId, scope?)` binds one id even before its first start. Omit `scope` to return to the session default. A change closes the surface and returns `true`; an unchanged scope or a disposed session returns `false`. An invalid id or scope throws `RangeError` before anything changes. The binding survives `close`. After a close, use a fresh epoch even when returning to the unscoped default. The session remembers each id whose binding the host changed until `dispose()`. See [switching tasks](MIGRATION.md#switch-tasks-in-one-session).

| Member of `SurfaceSession` | Result |
| --- | --- |
| `receive(raw)` | `ReceiveResult`. Takes a JSON string or an object. It never throws. |
| `surface(id)` | The `SurfaceView`, or `undefined` before its start and after `close`. |
| `surfaceIds()` | Ids of the open surfaces. |
| `subscribe(listener)` | Calls `listener(change)` after each commit. Returns the function that stops it. |
| `actions(surfaceId?)` | The `ActionRecord` list. |
| `settleAction(id, outcome)` | Records a result that arrived another way. `false` when the id is unknown or the result corrects nothing: a refusal corrects a failure, and a success corrects both. |
| `retryAction(id)` | `ActResult`. Sends a failed, rejected or unknown action again. |
| `checkpoint({ inputs? })` | `SurfaceCheckpoint`, plain JSON. |
| `restore(checkpoint)` | `RestoreResult`. Restores everything or nothing. |
| `hello()` | `SurfaceHello`: protocol range, catalog, components and limits for the producer. |
| `close(id)` | Stops one surface, aborts its actions and forgets it. |
| `dispose()` | Stops everything. A new session is needed after it. |
| `getState(id)` | The [local values](PROTOCOL.md#local-values) that the user sees: frozen, and the same object until one changes. On `ReactiveSurfaceSession`. |
| `setState(id, values, as?)` | Writes local values, all or none, and returns `false` when one is not possible. `"host"` (default) sets a value as the new default. `"user"` marks it as chosen by the user. `"derived"` is for `./compile`. |

| Member of `SurfaceView` | Result |
| --- | --- |
| `id`, `size`, `info()` | The id, the number of nodes, and `SurfaceInfo` (revision, epoch, status, `waiting`, `missing`, error). |
| `getNode(id)` | `ViewNode`: `type`, resolved `props`, and `degraded`, `input` or `action` where they apply. `action.message` belongs to what the node offers now, and [`action.last`](PROTOCOL.md#actions) is the answer to its last request. Never render `InputView.conflict` verbatim when `secret` is `true`. |
| `getChildIds(id)`, `getParentId(id)`, `getNextId(id)` | The structure. The root container has the id of the surface. |
| `getData(pointer?)`, `snapshot()` | The data of the surface, and the whole surface as a `WireRoot` without user values. |
| `inputs()` | What the user sees in each control, in document order. |
| `setInput(id, value)` | Records a user value. `false` when the node takes none, is hidden in `"visible"` mode, the value has the wrong type or is too long, or `maxInputs` is reached. |
| `clearInput(id)`, `resolveConflict(id, "mine" \| "theirs")` | Give a control back to the producer, or end a conflict. |
| `act(id)` | `ActResult`. Starts the action of a node. |

The rules behind these members are in [PROTOCOL.md](PROTOCOL.md). The codes and what to do are in [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

### `readProtocolEvent(raw, { maxBytes?, maxDepth? })`

Reads one event without a session. `ReadResult` is `{ ok: true, event, byteLength, skipped }` or `{ ok: false, code, message, surfaceId }`. The event is frozen and shares nothing with the input. `skipped` has pointers to content that this version does not know.

### `toFlatState(view)`

Returns `{ state, omitted }`: the surface as a `State` of the main entry, and the ids that do not fit there. A control that offers nothing becomes text. See [Go back](MIGRATION.md#go-back).

### Catalog

`coreCatalog` is plain JSON: 25 components with their properties. `commonProps` has the properties that every component accepts. [Components](PROTOCOL.md#components) lists both. Add your own component beside them, and give the renderer a component of the same name:

```js
import { coreCatalog, createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"

const catalog = { id: "shop", version: 1, components: { ...coreCatalog.components,
  rating: { version: 2, owns: "stars", emits: "change", props: { label: { type: "string", required: true }, stars: { type: "string", enum: ["1", "2", "3"] } } } } }
const session = createSurfaceSession({ catalog })
session.receive({ v: 2, type: "surface.started", data: { surfaceId: "review", revision: 0, root: { children: [
  { id: "stars", type: "rating", requires: ["rating@2"], label: "Your rating" },
  { id: "map", type: "map", fallback: "Map of the store" },
] } } })
console.log(session.surface("review").getNode("stars").type) // rating
console.log(session.surface("review").getNode("map")) // type "text", degraded: { type: "map", reason: "unknown_component" }
```

### Types

| Group | Names |
| --- | --- |
| On the wire | `ProtocolEvent`, `SurfaceOp`, `LocalVerb`, `Scalar`, `WireNode`, `WireRoot`, `SurfaceMeta`, `SurfaceHello`, `Json`, `JsonObject` |
| Catalog and limits | `Catalog`, `ComponentDefinition`, `PropRule`, `SurfaceLimits` |
| Session | `SurfaceSession`, `ScopedSurfaceSession`, `ReactiveSurfaceSession`, `SurfaceSessionOptions`, `SurfaceCandidate`, `SurfaceVerdict`, `SurfaceClock`, `ReceiveResult`, `ReadResult`, `SurfaceCode`, `SnapshotRequest`, `SurfaceChange`, `TraceEntry` |
| View | `SurfaceView`, `SurfaceInfo`, `SurfaceStatus`, `ViewNode`, `InputView`, `InputValue`, `InputProblem`, `ActionView` |
| Actions | `ActionRequest`, `ActionOutcome`, `ActionRecord`, `ActResult`, `ActCode` |
| Storage | `SurfaceCheckpoint`, `RestoreResult` |

## `./compile`

Turns the text of a model into events while it arrives: Markdown for prose, tags for structure, state for interaction. An open tag is already a node, so there is nothing to repair when the text stops in the middle.

```js
import { createStreamCompiler } from "@phil8-li/open-genui-protocol/compile"
import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"

const session = createSurfaceSession(), compiler = createStreamCompiler({ surfaceId: "bake" })
compiler.pipe(session)
compiler.write(`<state cookies={1} total={cookies * 2} />
## Bake sale
We raised **\${money(total)}**.
<slider label="Cookies" bind="cookies" max={50} />
<button onPress={$inc("cookies")}>Sell a cook`)
const view = session.surface("bake")
console.log(view.getNode("c-2").props.text) // We raised **$2.00**.
view.act("c-4") // the text of the button is not complete yet, and the button works
console.log(session.getState("bake"), view.getNode("c-2").props.text) // { cookies: 2 } We raised **$4.00**.
compiler.write("ie</button>")
compiler.end()
console.log(view.getNode("c-3").input.value, view.getNode("c-4").props.text) // 2 Sell a cookie
```

### The text

| Part | Form |
| --- | --- |
| Prose | [A part of Markdown](#the-markdown-that-is-read). One `markdown` node for each block, and it grows. `# ` to `###### ` gives a `heading`. Lines with pipes and a rule give a `table`, and each later line one `row`. |
| Tags | The components by name. `stack`, `box`, `row` and `grid` are a `group` with that layout; inside a `table`, or with `cells`, `row` is a table row. Any other name is a node of that type, for a catalog of the host. |
| Attributes | `label="text"`, `value={expression}`, `args={{ data }}`, or a name alone for `true`. `${…}` works in quotes and in prose, and `{…}` between the tags of a plain text. |
| State | `<state people={4} total={people * price} />`, or lines of `name: value` between `:::state` and `:::`. A literal can change. An expression is calculated again when a name in it changes, and nobody can write it. The first declaration of a name stays. |
| Controls | `bind="people"` connects a control. `onPress={$inc("people", 1, { max: 12 })}` changes local values, also with `$set`, `$dec`, `$toggle` and `$select`, or a list of them. `action="reserve" args={{ people: people }}` is an action of the host. `visible={people > 2}` hides without removing. |

Ids are `c-1`, `c-2` and so on, in the order of opening, or the `id` of the author. The same text always gives the same nodes, whatever its pieces are. The content of `script` and `style` is left out. A missing `label` comes from the name in `bind`, the last heading or the type.

### The Markdown that is read

`./compile` finds the blocks, and `./dom` draws the text of a `markdown` node.

| Part | Read |
| --- | --- |
| Blocks | Paragraphs, `#` to `######`, lists with `-`, `*`, `+`, `1.` or `1)` (one level, and a list goes on counting after a break), `>` quotes, fences of three or more backticks or `~`, `---` as a rule, tables with pipes. Two spaces at the end of a line, or `<br />`, break the line. |
| Marks, also inside each other | `**bold**`, `__bold__`, `*italic*`, `_italic_`, `~~struck~~`, `` `code` `` and links as `[label](https://example.com)`, with an optional title. A bold mark or code without its end goes on to the end of the line, so a text looks right while it streams. |
| Characters | A backslash before a punctuation mark makes it text. `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&#39;` and `&nbsp;` are their characters, except in code. |
| Links | `http:`, `https:` and `mailto:` only. Of any other address the label stays. An image is a link to it, because nothing loads by itself. |

Everything else is shown as it is typed: addresses without brackets, references such as `[a][1]`, footnotes, task lists and HTML. An item of an inner list stands on the level of the outer one. A heading, a cell and a plain tag such as `<text>` show plain text: a heading and a cell lose `**` and backticks, a cell also the address of a link, and other marks and backslashes stay, except one backslash right before `<`, `{` or `${`.

**Expressions** have numbers, text, `true`, `false`, `null`, names of state, `.name` of data, `? :`, `??`, `||`, `&&`, comparisons, `+ - * / %` and `!`. `+` joins when one side is a text. Nothing else converts. The functions are `min`, `max`, `clamp`, `abs`, `sign`, `round`, `floor`, `ceil`, `sqrt`, `pow`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan2` (in degrees), `sum`, `avg`, `len`, `fixed`, `percent`, `money`, `pad`, `time` (minutes to `14:30`), `day` (day of the year to `Jun 21`) and `text`. There is no access to objects of the page, to time or to chance.

| Name | Meaning |
| --- | --- |
| `createStreamCompiler(options?)` | A `StreamCompiler`. `write(chunk)` and `end()` return a `CompileStep` with the `events` of that step. `pipe(session, options?)` sends everything made so far and each new event, keeps the expressions alive, and returns the stop function. It works with one session at a time. `diagnostics()` has the first 100 problems, `dispose()` stops. |
| `compileStream(source, options?)` | For a server: an async iterable of events from an iterable of texts. Expressions become the values that they have, so for live ones send the text and compile in the page. A `state` that comes after its readers sends each changed property once for each chunk. When these repeats took more than 65,536 characters and four times the source, the rest waits for the end, so many late states cannot send a long text again and again. Declare the state first to avoid them. |
| `compileDocument(source, options?)` | One finished text as `{ root, diagnostics }`. Also takes nodes that are built in code, with `{ $expr: "count * 2" }`, `{ $state: "count" }` and `"${count} items"`, and `state` nodes that declare names. |
| `compilePlainTable(input, options?)` | Turns one plain Markdown table or JSON array of flat objects (`PlainTableInput`) with at least one non-negative single-unit numeric column into `{ ok: true, table, events }` (`PlainTableModel` + Protocol 2 events) or `{ ok: false, reason, message }` (`PlainTableResult`, `PlainTableReason`). Never throws on input (only invalid host `PlainTableOptions` throw `RangeError`). A link with a web address keeps its label and loses its address. [What stays text](#plain-tables-and-whole-surface-validation). Bounded by `PLAIN_TABLE_LIMITS` (`PlainTableLimits`: `maxSource: 262_144`, `maxRows: 1_000`, `maxColumns: 32`, `maxCell: 500`). |
| `parseExpr(text)`, `parseTemplate(text)`, `evaluateExpr(expr, scope, { maxSteps? })` | The expression language alone. `ParseExprResult` has an `Expr` or an `ExprCode` with its place. `EvalResult` has a value or `budget`, `type`, `not_finite` or `missing`. None of them throws. |

| `CompileOptions` | Meaning |
| --- | --- |
| `surfaceId`, `epoch` | The surface of the events. `"answer"` and none by default. |
| `onResolveAsset(request, { signal })` | Called when an `asset` tag ends, with an `AssetRequest`. Return an `AssetResult`, `null`, or a promise. The node is there with its label and `busy: true`, and the answer changes only that node. At most 8 run at a time. The renderer still decides whether the address loads. |
| `assetTimeoutMs` | 10,000 |
| `userState` | What the user chose before a reload, from `getState` or a checkpoint. It counts as chosen. A session that was [restored](#after-a-reload) has these values already. |
| `limits` | Any subset of `CompileLimits`, by default `COMPILE_LIMITS`. |
| `onDiagnostic(diagnostic)` | Each `Diagnostic` when it is found: a `CompileCode`, the place, the line and a message. |

### After a reload

A checkpoint has the nodes, the defaults and what the user chose. It does not have calculated values, because only the compiler can calculate them again. After `restore` a text or a number that was calculated is **empty**, and a button that sends one refuses the press. Store the text of the model beside the checkpoint, and compile it again **with a new epoch**. With the old epoch, or without one, the session takes it for a late copy and refuses it (`rejected`).

```js
session.restore(stored.checkpoint)
const compiler = createStreamCompiler({ surfaceId: "answer", epoch: crypto.randomUUID() })
compiler.pipe(session)
compiler.write(stored.text)
compiler.end()
```

The slider stands where the user left it, and each calculated value follows it. Without a checkpoint, `userState` does the same for the local values.

With `PipeOptions` `{ schedule: (run) => requestAnimationFrame(run) }`, chunks of one frame go out together. Then `events` of a step is empty, and `end` still sends at once.

| `COMPILE_LIMITS` | Default | When it is reached |
| --- | --- | --- |
| `maxSource`, `maxNodes` | 1,048,576 characters, 2,000 | The rest of the text is left out, and `write` returns `ok: false`. |
| `maxPending` | 65,536 characters in one tag or line | It is left out, and the text goes on after it. |
| `maxDepth` | 32 | Deeper tags are left out. Their content stays. |
| `maxState`, `maxPrograms` | 256 names, 500 expressions | More of them are left out. |
| `maxAssets` | 64 | More of them stay without a file. |

Two more limits are fixed. A tag whose name has more than 128 characters is left out, and its content stays (`dropped_element`), because no event can carry such a type. A list or an object may hold other ones: each copy costs a step for every part and for every 64 characters in it, up to 10,000 steps for one attribute or state and 32 levels. Above that the value has no result (`budget`).

`EXPR_LIMITS` are 2,048 characters, 256 parts and 32 levels for an expression, 1,000 steps for one result, 10,000 for one round after a change, and 4,096 characters for a result. An expression past a limit has no result, and the node shows its empty form.

### Plain tables and whole-surface validation

`compilePlainTable` replaces hand-written Markdown/JSON table parsers, currency/unit regexes, and replay deduplication, while `validateSurface` replaces host-side snapshot cloning and manual rollback:

```js
import { compilePlainTable } from "@phil8-li/open-genui-protocol/compile"
import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"

const compiled = compilePlainTable(`
# Ways to the museum
| Route | Time | Fare |
| --- | ---: | ---: |
| Tram 4 | 24 min | $2.50 |
| Bus 9 | 31 min | $2.00 |
`, { surfaceId: "routes" })
if (!compiled.ok) throw new Error(compiled.reason)

const session = createSurfaceSession({
  validateSurface: (candidate) =>
    candidate.status !== "completed" || candidate.getChildIds("t").length >= 2
      ? true
      : { ok: false, code: "too_few_rows", message: "Need at least 2 routes" },
})
for (const event of compiled.events) session.receive(event)
const replay = session.receive(compiled.events[0])
console.log(compiled.table.columns.filter((c) => c.unit !== undefined).map((c) => `${c.label}:${c.unit}`).join(","), replay.outcome)
```

Use JSON text for untrusted input. Proxy traps can run when reading an array supplied by the host. The compiler refuses tables with numbers outside the safe integer range. Quote long identifiers to preserve their digits.

A column is comparable only when each cell is a number of 0 or more in one unit. These columns stay text, because a bar would mean nothing or something wrong:

- A heading with any identifier word, such as "ID", "Number", "Phone", "Rank" or "Day", unless it ends in a known unit or currency in parentheses or square brackets. "Ticket No. [local]" stays text and "Day rate (USD)" is a measurement. Without a unit, a column of years or calendar dates such as `20261229` also stays text.
- Money with one point and exactly three digits after it, such as `1.234 €` or `$1.234`, because it is 1234 in one country and 1.234 in another. `$0.125` and `$1,234.50` have one meaning and are compared.
- Cells that contradict the unit in parentheses or square brackets in the heading, such as `$10` under "Cost (EUR)". `¥10` under "Price (CNY)" is CNY.

The words are a closed list, so a name or a code under an unusual heading can still get a bar. Give such a column a prefix (`#1042`) or leave it out.

In JSON text, the last value of a repeated key counts, as in `JSON.parse`: `[{ "p": 1, "p": 9 }, …]` shows 9, and no result says that there was a 1. Text such as `{{ name }}` or `<%= name %>` is ordinary text: it is shown as it is written, and nothing in this library runs it. Do not put it into a page through a template engine of your own. `${` is refused as `unsafe_content`.

Plain table types: `PlainTableCell`, `PlainTableInput`, `PlainTableLimits`, `PlainTableOptions`, `PlainTableColumn`, `PlainTableRow`, `PlainTableModel`, `PlainTableReason`, `PlainTableResult`.

## `./dom`

`mountSurface(root, session, surfaceId, options?)` draws one surface and follows it. It may run before the first event. A second mount on the same root throws `RangeError`. The guarantees, a stylesheet and custom components are in [RENDERERS.md](RENDERERS.md).

| `MountOptions` | Meaning |
| --- | --- |
| `components` | Your `DomComponent` functions by component name. They add to the 25 built-in ones or replace them. |
| `resolveAsset(asset)` | Returns the URL to load for an `AssetRef`, or `null`. Without it nothing is requested. |
| `allowSandbox` | Lets a `sandbox` node draw its HTML in an isolated `<iframe sandbox="" inert>` without scripts. Default: `false`. The frame gets the `--genui-*` tokens of its place in the page, and gets them again when the color scheme or an attribute of an element around it changes. Nobody can scroll or read inside an inert frame, and a screen reader gets the `label` only. So make it high enough, and say in the text beside it what it shows. |
| `onError(error, nodeId)` | An exception of a custom component or of `resolveAsset`. |

A `MountedSurface` has `surfaceId`, `element(nodeId)`, `stats()` with `MountStats` (`nodes`, `created`, `updated`, `moved`, `removed`, `listeners`), and `dispose()`.
A `DomComponent` gets a `DomContext` and returns a `DomInstance`.

## `./dom-core`

Use this smaller entry for answers built from `group`, `heading`, `text`, `notice`, `button`, `field`, `checkbox`, `disclosure`, `progress`, `table`, `row`, `chart` and `asset`. It exports the same `mountSurface` and types as [`./dom`](#dom). Only the import path changes.

Other components show plain fallback text unless you supply a renderer in `options.components`. A `card`, `tabs` or `tab` also shows its children, so every panel and its controls remain available. Setting `allowSandbox` alone never creates a frame in `./dom-core`. Use `./dom` for all 25 built-in renderers.

## `./theme`

Optional zero-specificity (`:where(...)`) stylesheet and semantic token set for all 25 built-in DOM components across light and dark modes. Importing `./dom` never loads styles unless the host opts in here.

| Name | Meaning |
| --- | --- |
| `themeTokens` | Semantic CSS custom properties (`ThemeTokenSet`: `light`, `dark`, `shared`, each a `ThemeTokens` map of `--genui-*` names). |
| `GENUI_THEME_TOKENS` | Alias of `themeTokens`. |
| `GENUI_THEME_CSS` | Complete generated stylesheet covering all 25 components, light/dark media and attribute cascade, focus rings, disabled/error/pending/empty states, and reduced motion. |
| `createThemeCss(overrides?)` | Generates theme CSS with sanitized `ThemeOverrides` (`light`, `dark`, `shared`). Unsafe CSS values are ignored. |
| `getSandboxThemeCss(overrides?)` | The `:root` token stylesheet of a `sandbox` frame, for a renderer of your own. `./dom` does not call it: it writes the same rules with the values that it reads from the page. |
| `installGenUITheme(target?, options?)` | Installs one reference-counted `<style data-genui-theme="true">` into `document` or a `ShadowRoot` (with optional `{ nonce }`). Returns an idempotent uninstall function. |

Types: `ThemeTokens`, `ThemeTokenSet`, `ThemeOverrides`.

## `./react`

Needs `react` 18 or newer in your project. See [the example](RENDERERS.md#react-adapter-phil8-liopen-genui-protocolreact).

| Name | Meaning |
| --- | --- |
| `Surface` | Props `session`, `surfaceId`, `components`, `fallback` and `renderAlert(info)`. Draws the surface with your components, and [text for everything else](RENDERERS.md#react-adapter-phil8-liopen-genui-protocolreact). `renderAlert` replaces the alert of a failed surface, or leaves it out with `() => null`. |
| `ComparableTableCard` | Read-only comparable table card (`ComparableTableCardProps`) taking either `{ table }` (`PlainTableModel`) or `{ session, surfaceId, nodeId? }`, plus optional `announce` and `renderAlert(info)`. Renders zero-based proportional bars, local-only ascending/descending/original sort (`aria-sort`) reset when table identity changes, 44px touch targets, keyboard-focusable horizontal scroll region, failed-surface `role="alert"` banner, and forced-colors safe borders. Renders a plain table without card chrome when no column is comparable. |
| `createTableWindow(options)` | Windowed Protocol 2 controller (`TableWindowOptions` -> `TableWindow`, with `TableWindowColumn`) keeping at most 120 active rows in a surface (`DEFAULT_LIMITS` unmodified) while exposing up to 300,000 logical rows (`show`, `refresh`, `setRowCount`, `lastError`, `dispose`). [When a cell or an event is too large](#a-table-window-and-its-limits). |
| `VirtualizedTable` | ARIA grid (`VirtualizedTableProps`) bound to a `TableWindow` (`role="grid"`, `aria-rowcount`, `aria-colcount`, `aria-rowindex`, `aria-colindex`, roving `tabIndex`, keyboard navigation, pinned active row so focus never drops across scroll or streaming `refresh`). |
| `useSurface(session, surfaceId)` | `SurfaceInfo`, or `undefined` before the start |
| `useSurfaceNode(session, surfaceId, nodeId)` | `ViewNode`, or `undefined` |
| `useSurfaceChildren(session, surfaceId, nodeId)` | Child ids |
| `SurfaceComponentProps` | Type of the props of your component: `node`, `view`, `children` |

### A table window and its limits

One long cell does not stop a `TableWindow`:

- A text that is longer than `maxTextLength` of the session (262,144 characters by default) is cut to that length and ends with "…". `readRows` still has the whole text.
- If an update would exceed `maxOps` or `maxEventBytes` (serialized UTF-8), the window sends a snapshot directly. It shortens cells only if the snapshot itself is too large.
- Replacement snapshots, including recovery after a stale revision, must pass both update and start validation before commit. After a validation refusal, the window waits for different rows or a changed request.
- On refusal, `show`, `refresh` and `setRowCount` return `false`, the last good rows stay, and `lastError` has the `ReceiveResult` of the session with its `code` and `message`. After a call that worked it is `undefined`.

The host's `window.columns` keeps the original keys. When reading a row directly from the surface, use the table node's column keys. The window escapes `$bind` and `$state` with extra dollar signs to keep cells literal.

`createTableWindow` throws `RangeError` only for wrong options. When the session refuses the first event, for example because it has `maxSurfaces` already, the surface does not exist and `lastError` says why. After a capacity refusal, the next `show` sends the start again. So read `lastError` once after `createTableWindow`, and when a method returns `false`.

## `./inspect`

It imports only types, so it adds no session code. [DEBUGGING.md](DEBUGGING.md) has the examples and the rules of redaction.

| Name | Meaning |
| --- | --- |
| `createRecorder({ maxEvents?, maxBytes?, redact?, now? })` | `record(raw)`, `recording()`, `clear()`. Redacts by default. |
| `replayInto(session, recording, { until? })` | Calls `session.receive` for each event of a `Recording` and returns the results. |
| `createInspector({ limit? })` | `onTrace`, `entries(filter?)`, `counts()`, `explain(entry)`, `clear()` |
| `redactEvent(event)` | One event with its content replaced. It has no limit of depth. A cycle, which is not JSON, throws `RangeError` at once. More than 1.5 million objects and lists throw it too. |
| `outline(view)` | A surface as text, one line for each node |
| `describeSurface(view)` | Plain-JSON tree of `NativeNode` descriptors (`role`, `label`, `value`, `hint`, `traits`, `range`, `children`) for native hosts (guidance only; secret values are never included). |
| `createNativeAdapter(session, surfaceId, emit)` | Subscribes to a `SurfaceSession` and emits `NativeInstruction` values (`reset`, `upsert`, `remove`, `close`) with `NativeViewDescriptor` payloads. Returns a `NativeAdapter` with `dispose()`. |

Types: `Recording`, `NativeNode`, `NativeTrait`, `NativeRange`, `NativeViewDescriptor`, `NativeInstruction`, `NativeAdapter`.

## Main entry

One surface as a flat list of `heading`, `text`, `button` and `field` items: protocol 1, the contract of version 0.1.0. It is strict: it refuses unknown content. Use `./surface` for nesting, tables, action results, or a producer that is newer than its consumer.

```js
import { createDraftScope, renderText, replay } from "@phil8-li/open-genui-protocol"
import { checkoutEvents } from "./fixtures/checkout-replay.mjs"

const { snapshots, final } = replay(checkoutEvents)
const drafts = createDraftScope().forSurface(final.id)
drafts.set("delivery-note", "Leave at the door")
console.log(snapshots.length, final.status, final.revision) // 4 completed 2
console.log(renderText(final, { drafts }))
```

In a page, draw each state with the same drafts map:

```js page
import { apply, renderKeyed } from "@phil8-li/open-genui-protocol"

const root = document.querySelector("main"), drafts = new Map(), actionKeys = new Set()
let state
export function onEvent(event) {
  state = apply(state, event) // throws SurfaceError and changes nothing when the event is wrong
  renderKeyed(root, state, { drafts, actionKeys, onSelect: (buttonId) => console.log("selected", buttonId) })
}
```

### State

| Name | Meaning |
| --- | --- |
| `apply(previous, event, options?)` | The next `State`. Throws `SurfaceError` and leaves `previous` alone. `ApplyOptions`: `maxBytes`, `maxDepth`, `wireBytes`, `immutable`, `observer`. |
| `replay(events, options?)` | `ReplayResult`: `snapshots`, `final`, and a `checkpoint` with `"resync"`. `ReplayOptions` adds `initialState`, `checkpoint`, `conflictPolicy`, `onConflict`, `maxSnapshots`, `allowRevisionReset`. |
| `replaySurfaces(events, options?)` | A map with one `ReplayResult` for each surface of a mixed stream. Pass the map as `resume` to go on. At most `maxSurfaces` open, 64 by default, and as many that wait for a start that can be applied. |
| `SurfaceError` | An `Error` with a stable `code` (`SurfaceErrorCode`) |
| `createSelector(select, itemIds?)` | Reuses the last result for the same state. With `itemIds` it also reuses it while those items, the status and the error stay the same. List every item that `select` reads, and do not list any when it reads the revision or the order. |
| `createHistoryBuffer({ maxSnapshots? })` | A `HistoryBuffer` with `push`, `current`, `back`, `forward`, `jumpToRevision`, `snapshots` and `size`. It keeps 128 states by default. |
| `classifyResyncReason(code, context?)` | Turns an error code into a `ResyncReason`. |
| `GENUI_MAX_ITEMS`, `GENUI_MAX_TEXT_LENGTH`, `GENUI_MAX_OPTIONS` | 128, 4,096, 128 |

`ConflictPolicy` decides what `replay` does with an event that does not fit:

- `"strict"` (default) throws on any stale event, gap or invalid batch.
- `"drop-stale"` skips old events of the same run and throws on a gap.
- `"resync"` skips old events and keeps up to 64 early ones until the gap closes. If the event never comes, the last good state stays, `checkpoint.resyncRequired` is true, and a new `surface.started` recovers. [The rules](MIGRATION.md#swapped-lost-and-doubled-events).

`replay` keeps every snapshot unless you set `maxSnapshots`: 100,000 events with 128 items held 130 MB in one measurement, and 0.26 MB with `maxSnapshots: 32`. `replay` never calls an action.

Treat a `State` and its items as immutable. `immutable: true` freezes them.

```js
import { createHistoryBuffer, createSelector, replay } from "@phil8-li/open-genui-protocol"
import { checkoutEvents } from "./fixtures/checkout-replay.mjs"

const history = createHistoryBuffer({ maxSnapshots: 32 })
const price = createSelector((state) => state.items.find((item) => item.id === "price"), ["price"])
for (const snapshot of replay(checkoutEvents).snapshots) history.push(snapshot)
console.log(price(history.current()).text)
history.back() // the event before, even at the same revision
history.forward()
console.log(history.jumpToRevision(1).revision) // the latest entry of revision 1, or undefined
```

`push` ignores a repeated streaming state, drops the entries that you went back over, and throws `RangeError` for another surface or a lower revision.

### Rendering

| Name | Meaning |
| --- | --- |
| `renderKeyed(root, state, options?)` | Updates the elements in place, by surface id, node id and type. |
| `render(root, state, onSelect)` | `renderKeyed` with one option |
| `disposeKeyed(root)` | Removes the handlers and leaves the markup. Call it before you remove or reuse `root`. |
| `renderText(state, options?)` | The surface as plain text, without a DOM. `RenderTextOptions`: `drafts`, `draftKey`, `offList`, `emptySelect`. |
| `readFields(state, options?)` | A `FieldReading` for each field: what the user sees, and who chose it. |
| `createDraftScope()` | A `DraftScope`: `forSurface(id)` gives one drafts map for each surface, `clear(id?)` forgets them. |
| `announce(region, message)` | Writes a polite live message into an element that you keep beside the surface. |

| `RenderKeyedOptions` | Meaning |
| --- | --- |
| `drafts`, `onDraft(id, value)`, `draftKey` | Your map with the user's values, its change handler, and the key of a field (the node id by default) |
| `onSelect(id)`, `actionKeys` | The click handler, and your set of buttons that already ran. The key is `JSON.stringify([surfaceId, buttonId])`. Without the set each click calls `onSelect`. |
| `offList`, `emptySelect`, `onDraftNotice(notice)` | [What a select shows](MIGRATION.md#know-when-a-value-waits-ondraftnotice) when an option goes away or nobody chose one |
| `onComposition(id, phase, data)` | Progress of an input method |
| `onMetrics(metrics)`, `observer` | `RenderMetrics` of each render |

- A button is disabled until the surface is completed, and after a failure.
- A failure stays in `state.error`, and `renderKeyed` shows it with `role="alert"`.
- The focused element is never moved, so focus, selection and a running composition survive an update or a new order.
- A `transition` hint (`none`, `fade`, `slide`, `morph`) becomes `data-transition`. The library animates nothing.
- Text goes through `textContent`. There is no HTML path.
- An item of an unknown type shows as plain text only in a state that you build yourself. `apply` refuses it with `invalid_item`.

### Observing

```js
import { createSurfaceObserver, replay } from "@phil8-li/open-genui-protocol"
import { checkoutConflictEvents } from "./fixtures/checkout-replay.mjs"

const observer = createSurfaceObserver()
const unsubscribe = observer.subscribe((entry) => {
  if (entry.type === "apply" && entry.diagnostic.resyncReason) {
    console.log("resync:", entry.diagnostic.outcome, entry.diagnostic.resyncReason, "at event", entry.diagnostic.eventIndex)
  }
})
const { final, checkpoint } = replay(checkoutConflictEvents, { conflictPolicy: "resync", observer })
unsubscribe()
console.log(final.status, checkpoint, observer.stats().appliedEvents)
```

A `SurfaceObserver` has `stats()`, `subscribe`, `recordApply`, `recordRender` and `reset`. An `ApplyDiagnostic` has the outcome, the category, the reason and the index of the event.

### Types

`State`, `Item`, `TextItem`, `FieldItem`, `FieldOption`, `SurfaceFailure`, `SurfaceErrorCode`, `ApplyOptions`, `ReplayOptions`, `ReplayResult`, `ReplayCheckpoint`, `ConflictPolicy`, `ResyncReason`, `ApplyDiagnostic`, `RenderKeyedOptions`, `RenderTextOptions`, `RenderMetrics`, `DraftScope`, `DraftNotice`, `FieldReading`, `HistoryBuffer`, `SurfaceObserver`, `SurfaceObserverEvent`, `SurfaceObserverStats`. The entry also exports the types of `./events`, and of `./tree`: `TreeSession`, `LiveTreeSession`, `TreeSessionOptions`, `TreeSessionStats`, `TreeSessionEvent`, `TreeRejectionCategory`, `TreeResyncReason`, `TreeOperation`, `SetPatch`, `MovePatch`, `AppendPatch`, `TreeChanges`.

`Item` is a union. Read `type` before `text`: a field has a `label` instead.

## `./events`

The strict parser of protocol 1, without a DOM.

| Name | Meaning |
| --- | --- |
| `parseSurfaceEvent(raw, options?)` | A separate copy of the event as `SurfaceEvent`, or `null` |
| `parseSurfaceEventResult(raw, options?)` | `ParseSurfaceEventResult`: `{ ok: true, event, byteLength }` or `{ ok: false, code, message }`. The code is an `EventRejectionCategory`. |
| `encodeSurfaceEventBatch(events)`, `decodeSurfaceEventBatch(text)` | The compact frame below. `null` for an invalid event or frame, never a part of it. |
| `isSurfaceEventType`, `isNodeId`, `isJsonValue`, `isTransition` | Checks for one value |
| `GENUI_STREAM_MAX_EVENT_BYTES`, `GENUI_STREAM_MAX_PATCHES`, `GENUI_STREAM_MAX_DEPTH` | 512 KiB, 256, 64 |
| `GENUI_BATCH_MAX_BYTES`, `GENUI_BATCH_MAX_EVENTS` | 4 MiB, 4,096 |

`ParseSurfaceEventOptions` has `maxBytes`, `maxDepth` and `wireBytes`. Pass the byte length of the received message as `wireBytes`, and a message that is too large is refused before any other work. More types: `SurfacePatch`, `Transition`, `RunJsonValue`.

The parser refuses unknown keys beside `type` and `data`, values that JSON cannot hold, getters, cycles, and an update whose `nextRevision` is not `baseRevision + 1`. Put transport data, such as a sequence number, beside the event and not inside it.

**Compact frame.** An optional JSON text for many events: `[1, ...rows]`. A row is `[tag, surfaceId, revision, payload?]`, and `null` repeats the surface id of the row before.
Tags 0, 1, 2 and 3 mean start, update, completed and failed. An update has `[0, nodeId, node]`, `[1, parentId, index, node]` or `[2, nodeId]` for each patch, with an optional transition at the end. A frame that starts with 2 can end each row with an epoch; version 0.1.0 cannot read it.
The frame carries no order of its own. For a frame with several surfaces, use `replaySurfaces`.

```js
import { decodeSurfaceEventBatch, encodeSurfaceEventBatch } from "@phil8-li/open-genui-protocol/events"
import { checkoutEvents } from "./fixtures/checkout-replay.mjs"

const frame = encodeSurfaceEventBatch(checkoutEvents)
console.log(JSON.stringify(checkoutEvents).length, frame.length, decodeSurfaceEventBatch(frame).length)
```

## `./tree`

An immutable tree of your own node types. It has no surface, revision, action or renderer.

```js
import { createTreeSession } from "@phil8-li/open-genui-protocol/tree"

const session = createTreeSession({ id: "order", children: [
  { id: "items", type: "group", title: "Items", children: [{ id: "price", type: "text", text: "$5" }] },
  { id: "total", type: "text", text: "$5" },
] })
const before = session.snapshot()
session.apply([
  { op: "set", nodeId: "items", props: { title: "2 items" } },
  { op: "move", nodeId: "total", parentId: "items" },
  { op: "append", nodeId: "price", text: " each" },
])
console.log(session.changes()) // { placed: ["total"], removed: [], updated: ["items", "price"] }
console.log(session.apply([{ op: "remove", nodeId: "total" }, { op: "remove", nodeId: "gone" }])) // null: nothing changed
console.log(session.stats().lastRejectionCategory, before.children.length) // unknown_node 2
```

| Name | Meaning |
| --- | --- |
| `createTreeSession(root, options?)` | A `LiveTreeSession`, or `null` for a bad root. The fast way for many updates. |
| `patchTree(root, patches, options?)` | One batch without a session. The result is a writable copy, so the cost grows with the whole tree. `immutable: true` gives frozen results that share unchanged branches; pass it on every call. `null` when the batch fails. |
| `nodeMap(root, options?)` | A `Map` from id to node, or `null` for a bad tree |
| `GENUI_TREE_MAX_DEPTH`, `GENUI_TREE_MAX_NODES` | 64, 10,000 |

`LiveTreeSession` has `size`, `snapshot()`, `getNode(id)`, `apply(operations)`, `reset(root)`, `changes()`, `stats()` and `subscribe(listener)`. `reset` takes a full snapshot and keeps every node that did not change. `apply` and `reset` return `null` when they refuse.
`changes()` has the ids of the last commit, for a renderer: `placed`, `removed` and `updated`.

- `TreeSessionOptions`: `maxDepth`, `maxNodes`, `maxPatches` (256) and `validateNode(node)`. `validateNode` must have no side effects. It gets frozen nodes, also for an operation that changes nothing, and a `false` refuses the batch.
- Limits count after each operation. In a full tree, remove before you insert.
- Use plain data. `patchTree` without `immutable` also takes values such as `Date` and `Map`. Shared memory is refused.
- A replaced or changed node copies the child list of each ancestor, because `children` is a plain array. In a list of 10,000 siblings that is about 87 KB for one update. `./surface` does not have this cost.

Types: `SurfaceNode`, `SurfaceTree`, `SurfacePatch`, `TreePatch`, `SetPatch`, `MovePatch`, `AppendPatch`, `TreeOperation`, `TreeChanges`, `TreeOptions`, `TreeSessionOptions`, `PatchTreeOptions`, `TreeSession`, `LiveTreeSession`, `TreeSessionStats`, `TreeSessionEvent`, `TreeRejectionCategory`, `TreeResyncReason`.
