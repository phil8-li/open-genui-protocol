# Renderers

`@phil8-li/open-genui-protocol` separates session state (`./surface`) from view layers. The package ships a reference DOM renderer (`./dom`) and a thin React adapter (`./react`). Neither imports `./surface` at runtime; both bind to the `SurfaceSession` and `SurfaceView` interfaces.

## DOM renderer (`@phil8-li/open-genui-protocol/dom`)

`mountSurface(root, session, surfaceId, options)` attaches a surface to a host element and applies each `SurfaceChange` incrementally.

```js
import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"
import { mountSurface } from "@phil8-li/open-genui-protocol/dom"

const session = createSurfaceSession({
  onAction: (action, { signal }) => runAuthorizedAction(action, signal),
})

const mounted = mountSurface(document.querySelector("main"), session, "checkout", {
  resolveAsset: (asset) => (asset.uri.startsWith("https://") ? asset.uri : null),
  onError: (error, nodeId) => console.error("Component error on", nodeId, error),
})

// Later, when tearing down the container:
mounted.dispose()
```

### Lifecycle and guarantees

- **Pre-event mounting:** You may call `mountSurface` before `surface.started` arrives. It renders when the surface opens (`cause: "opened"`) and empties when the surface closes (`cause: "closed"`), which also removes `data-surface-status` and `data-surface-waiting` from `root`.
- **One opening, one set of controls:** Each control writes to the `SurfaceView` that it was drawn from. When a surface closes and opens again with the same ids, a late event, a running handler or a custom component of the old one changes nothing in the new one: `ctx.setInput` does nothing and `ctx.act()` returns `disposed`. The new surface has no value, error, answer or composition of the old one. The focus is on `body` then. The host closed the surface, so the host places the focus. A session that you wrote yourself has to return the same view object from `surface(id)` until the surface closes.
- **Single mount per root:** Mounting a second surface onto an already-mounted `root` throws `RangeError`. Call `dispose()` first to re-mount.
- **Identity and incremental updates:** Each node maps to one element keyed by `data-surface-id`, `data-node-id`, and `data-node-type`. Updates touch only the ids listed in `removed`, `placed`, and `updated`.
- **Focus, selection, IME, and scroll:**
  - Moving a connected element uses `Element.prototype.moveBefore` when available so focus, text selection, and an active IME composition stay intact across same-parent and cross-parent moves.
  - When `moveBefore` is unavailable, moves use `insertBefore`, suppress synthetic blur/focus events for host listeners, and restore focus and selection. Moves of a subtree with an active IME composition are deferred until `compositionend`, or until the composing control itself is removed.
  - A composition also counts as over when its control does not have the focus at the next change, or gets an `input` event with `isComposing: false`. This is a precaution for browsers that lose `compositionend`. Chrome 159 sends it in each case that was tested, and no other browser was tested.
  - A capturing `scroll` listener on `root` and tracked scrollable containers restore `scrollTop` and `scrollLeft` after every move (including `moveBefore`, which resets scroll in Chromium).
  - Growing text on `text`, `heading`, and `notice` uses `Text.prototype.appendData`, keeping a reader's text selection intact.
  - Control kind changes during an active composition wait until `compositionend`.
  - If a focused control is removed, replaced with a non-focusable element, or hidden with its container, focus moves to the next focusable control in the surface that is not in a hidden container, or to `root` with `tabindex="-1"`. Focus is never moved in any other case. Chart data-table rows are reused by index so value updates keep focus on the active radio.
- **Buttons and pending actions:** A `ready` button is enabled. A `pending` button stays focusable with `aria-disabled="true"` and `aria-busy="true"` and ignores clicks. Native `disabled` is applied only when the button does not hold focus; while focused, `aria-disabled="true"` prevents focus loss and switches to `disabled` on `blur`.
- **Answers:** A button, field, checkbox, table or chart with an `action` shows the message of its request, or "Failed." or "Outcome unknown." without one. It stands beside a button, below a field, a checkbox and a chart, and in the caption of a table. When the offer changed meanwhile, the answer stays there from `action.last` until the next press. "Earlier request:" stands before it when a newer request runs or is done. The text is in one `role="status"` element that exists from the press on, so a screen reader can announce it once, and it is part of the description of the control. One case is weaker: when the page is drawn again between the press and the answer, and the control offers something else by then or may repeat its action, the element comes together with the answer, and some screen readers do not announce that.
- **Select fields:** A select with no choice (`null`) renders its placeholder or an empty line, never the first option. An offered option with value `""` selects normally when the value is `""`. A user value absent from updated options appears as a final option marked `(not offered)` with `aria-invalid="true"`.
- **Number fields:** A number is a text input. So the session gets what the user sees, and text that is no number is `bad_number` and not an empty value. There are no arrow buttons. The numeric keypad is requested only with a `min` of 0 or more, because such a keypad can lack a minus sign. In a browser whose language separates decimals with a comma, one comma is read as the point, and the field shows the point. A former password never changes this way.
- **Date fields:** A browser gives no text for a date with a missing part. The session then gets the value `unreadable`, which is `bad_format`, so no action sends the date as empty. The typed part stays on the screen until the value changes. A new element, for example after a reload, starts empty with the error.
- **Errors:** An empty required control is marked as wrong only after the user changed it, or after an action was refused because of it. `input.problem` is there from the start. A table shows its problem in the caption and a chart above the drawing.
- **Degraded nodes:** A control without `input` and a button without `action` are disabled. A selectable table has no radio buttons then, and a disclosure is open. In a table that works, a child has a radio button only when it is shown as a `row`, and the button of a degraded row is disabled. Do the same in your own renderer: the session refuses such a choice with `not_an_option`.
- **Former passwords:** A field with `input.secret` stays a password field, also when the producer changes its `kind` or adds options.
- **Conflicts of passwords:** The text of a conflict is `Updated:` with the producer's value. With `input.secret` it is only `Updated.`, because that value is a password too. The two buttons stay. `input.conflict` still has the value: do not show it in your own renderer when `input.secret` is set.
- **Refused inputs:** If `view.setInput()` returns `false` (for example after `maxInputs` is reached), the renderer restores the control to the session's current value.
- **Surface status:** When `info().status === "failed"`, the renderer appends a `role="alert"` banner while keeping the existing content. When `info().missing` is non-empty, only the root `fallback` text renders; when requirements are met later, the full surface mounts again.
- **Display limits:** To prevent a single legal event from creating millions of DOM elements, `table` caps rendering at `256` columns and `50,000` cells (`columns × rows`), and `chart` caps rendering at `64` series, `2,000` points, and `10,000` values. Nodes above these limits display an explicit limit message (`data-limit-exceeded="true"`) instead of cells or chart marks, and render normally again if reduced within bounds.
- **Security:** All text writes use `textContent` or `Text` nodes, and table cells read own properties only. `asset` nodes make no network request unless `options.resolveAsset` returns an allowed URL (`http:`, `https:`, `blob:`, or a relative path). Errors thrown by `resolveAsset` are forwarded to `options.onError`. Links always receive `rel="noopener noreferrer"`. `markdown` only allows `http:`, `https:`, and `mailto:` links. `sandbox` renders an inert `<iframe sandbox="" srcdoc>` with `default-src 'none'; style-src 'unsafe-inline'; img-src data:` only when `options.allowSandbox` is `true`; otherwise it shows a plain notice.

### Custom DOM components

Pass `options.components` to draw your own catalog types or to override any of the 25 core components. A new type must also be in the `catalog` of the session. Without it the session shows the node as text, and your component is never called. If a custom component throws during creation, update, or disposal (or returns no element), the renderer forwards the error to `options.onError`, replaces that node with plain fallback text (preserving any child `slot` on containers), and continues rendering the rest of the surface.

```js
import { coreCatalog, createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"
import { mountSurface } from "@phil8-li/open-genui-protocol/dom"

const catalog = { id: "shop", version: 1, components: { ...coreCatalog.components,
  badge: { props: { text: { type: "string", required: true }, tone: { type: "string", enum: ["neutral", "positive"] } } } } }
const session = createSurfaceSession({ catalog })

const Badge = (ctx) => {
  const el = ctx.document.createElement("span")
  const update = (node) => {
    el.textContent = String(node.props.text ?? "")
    el.dataset.tone = String(node.props.tone ?? "neutral")
  }
  update(ctx.node)
  return { element: el, update }
}

mountSurface(document.querySelector("main"), session, "dashboard", { components: { badge: Badge } })
```

Return `slot` on `DomInstance` if the component accepts child nodes. `dispose` runs once for each instance, and it may end the mount. Use `ctx.id(part)` for unique DOM ids, `ctx.setInput(value)` for user edits, `ctx.act()` to trigger the node's action, and `ctx.resolveAsset(asset)` to apply the host URL allowlist.

### Example stylesheet

`./dom` loads no CSS on its own. For zero-specificity semantic tokens covering all 25 components in light and dark modes, opt in with `installGenUITheme()` from `@phil8-li/open-genui-protocol/theme`, or start from this minimal stylesheet:

```css
:root { --bg: #fafafc; --surface: #fff; --text: #111318; --text-2: #525866; --accent: #5b21b6; --accent-on: #fff; --alert: #ac2337; --line: rgba(17, 19, 24, 0.16); }
[data-surface-id]:not([data-node-id]) { display: flex; flex-direction: column; gap: 14px; color: var(--text); font: 15px/1.5 system-ui, sans-serif; }
[data-node-type="group"] > [data-part="title"] { font-weight: 600; margin-bottom: 8px; }
[data-node-type="group"] > [data-slot] { display: flex; flex-direction: column; gap: 12px; }
[data-node-type="group"][data-layout="row"] > [data-slot] { flex-direction: row; flex-wrap: wrap; align-items: flex-end; }
[data-node-type="group"][data-layout="grid"] > [data-slot] { display: grid; grid-template-columns: repeat(var(--genui-columns, 2), minmax(0, 1fr)); }
[data-node-type="group"][data-gap="small"] > [data-slot] { gap: 6px; }
[data-node-type="group"][data-gap="large"] > [data-slot] { gap: 20px; }
[data-node-type="group"][data-scroll="true"] { overflow: auto; max-height: 220px; border: 1px solid var(--line); border-radius: 10px; padding: 12px; background: var(--surface); }
[data-node-type="field"], [data-node-type="checkbox"], [data-node-type="progress"] { display: flex; flex-direction: column; gap: 4px; }
[data-node-type="checkbox"] > [data-part="row"] { display: flex; align-items: center; gap: 8px; }
[data-node-type="field"] > [data-part="message"]:empty, [data-node-type="checkbox"] > [data-part="message"]:empty { margin-top: -4px; }
[data-surface-id] input:not([type="checkbox"]):not([type="radio"]), [data-surface-id] select, [data-surface-id] textarea { font: inherit; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--text); width: 100%; box-sizing: border-box; }
[data-surface-id] [data-node-id] [data-field-control][aria-invalid="true"] { border-color: var(--alert); }
[data-surface-id] [data-node-id] [data-field-control]:disabled { background: var(--bg); color: var(--text-2); cursor: not-allowed; }
[data-node-type="button"] { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
[data-surface-id] button { font: inherit; padding: 8px 14px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface); color: var(--text); cursor: pointer; }
[data-surface-id] button[data-tone="primary"] { background: var(--accent); border-color: var(--accent); color: var(--accent-on); }
[data-surface-id] button[data-tone="danger"] { background: var(--alert); border-color: var(--alert); color: #fff; }
[data-surface-id] button[disabled], [data-surface-id] button[aria-disabled="true"] { opacity: 0.55; cursor: not-allowed; }
[data-surface-id] :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
[data-node-type="notice"], [data-surface-alert] { padding: 10px 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface); }
[data-node-type="notice"][data-tone="success"] { border-left: 3px solid #00685c; }
[data-node-type="notice"][data-tone="error"], [data-surface-alert] { border-color: var(--alert); color: var(--alert); }
[data-part="error"] { color: var(--alert); font-size: 13px; font-weight: 400; margin: 0; }
[data-part="description"], [data-part="summary"], [data-part="detail"], [data-part="message"], [data-part="limit"] { color: var(--text-2); font-size: 13px; font-weight: 400; margin: 0; }
[data-part="conflict"] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px; border: 1px solid var(--accent); border-radius: 8px; font-size: 13px; }
[data-surface-id] table { width: 100%; border-collapse: collapse; background: var(--surface); border: 1px solid var(--line); }
[data-surface-id] caption { text-align: left; font-weight: 600; margin-bottom: 6px; }
[data-surface-id] th, [data-surface-id] td { padding: 8px 10px; border-bottom: 1px solid var(--line); text-align: left; }
[data-surface-id] [data-align="end"] { text-align: right; font-variant-numeric: tabular-nums; }
[data-node-type="chart"] { margin: 0; padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
[data-node-type="chart"] svg { width: 100%; max-width: 520px; height: auto; display: block; margin: 8px 0; }
[data-node-type="chart"] svg text { fill: var(--text-2); }
[data-node-type="chart"] rect, [data-node-type="chart"] circle { fill: var(--accent); cursor: pointer; }
[data-node-type="chart"] polyline { stroke: var(--accent); stroke-width: 2; }
[data-node-type="chart"] [data-part="axis"] { stroke: var(--line); }
[data-node-type="chart"] [data-selected="true"] { fill: var(--alert); }
[data-node-type="disclosure"] > [data-slot] { padding: 10px 12px; border-left: 2px solid var(--line); margin-top: 6px; }
[data-node-type="asset"] img { max-width: 100%; height: auto; border-radius: 8px; }
[data-surface-id][hidden], [data-surface-id] [hidden] { display: none; }
@media (max-width: 600px) { [data-node-type="group"][data-layout="grid"] > [data-slot] { grid-template-columns: 1fr; } }
```

## React adapter (`@phil8-li/open-genui-protocol/react`)

`react` (`>= 18`) is an optional peer dependency. All other entries load without React installed.

Exports:

- `Surface({ session, surfaceId, components, fallback, renderAlert })`
- `ComparableTableCard({ table } | { session, surfaceId, nodeId?, announce? })`
- `createTableWindow({ session, surfaceId, epoch?, label, columns, rowCount, readRows })`
- `VirtualizedTable({ window, height?, rowHeight?, announce? })`
- `useSurface(session, surfaceId): SurfaceInfo | undefined`
- `useSurfaceNode(session, surfaceId, nodeId): ViewNode | undefined`
- `useSurfaceChildren(session, surfaceId, nodeId): readonly string[]`
- `type SurfaceComponentProps = { node: ViewNode; view: SurfaceView; children?: ReactNode }`
- `type ComparableTableCardProps`, `type VirtualizedTableProps`, `type TableWindow`, `type TableWindowColumn`, `type TableWindowOptions`

The adapter keeps one session subscription per `(session, surfaceId)` in a `WeakMap` and dispatches notifications only to the node and child listener sets affected by each `SurfaceChange`. Each hook uses `useSyncExternalStore` with the same snapshot function on client and server. Child nodes render through a memoized component keyed by node id, so updating one leaf in a 1,000-node surface renders one component and leaves unrelated controlled inputs untouched.

- **One opening, one set of components:** `Surface` keys its content by the `SurfaceView` object. The session makes a new view when a surface opens again after `close`, so the components start again: local state, uncontrolled inputs, focus and errors of the old form are gone, also when `close` and the next `surface.started` run in one task and use the same node ids. Another `surfaceId` or `session` in the props does the same. Updates, snapshots and new epochs of an open surface keep the view, so they keep the components, their state and the caret. The key adds no element to the page.
- **Your own root:** A component that uses `useSurface`, `useSurfaceNode` or `useSurfaceChildren` without `Surface` has no such key. Give your root a `key` that you change when you close the surface or move it to another task.
- **A session that you wrote yourself** has to return the same view object from `surface(id)` until the surface closes. With a new object for each call the components start again at each render.
- **Input methods:** React moves elements with `insertBefore`. When a producer moves a control during a composition, the browser can end the composition and leave the unfinished text in the control. `./dom` protects a composition in this case and `./react` does not. Do not reorder a control that the user types in, or use `./dom`.

```tsx
import { Surface, type SurfaceComponentProps } from "@phil8-li/open-genui-protocol/react"
import type { SurfaceSession } from "@phil8-li/open-genui-protocol/surface"

const components = {
  group: ({ children }: SurfaceComponentProps) => <section>{children}</section>,
  text: ({ node }: SurfaceComponentProps) => <p>{String(node.props.text)}</p>,
  field: ({ node, view }: SurfaceComponentProps) => (
    <label>
      {String(node.props.label)}
      <input
        type={node.input?.secret ? "password" : "text"}
        disabled={!node.input || node.props.disabled === true}
        value={String(node.input?.value ?? "")}
        onChange={(e) => view.setInput(node.id, e.target.value)}
      />
    </label>
  ),
  button: ({ node: { id, props, action }, view }: SurfaceComponentProps) => (
    <>
      <button disabled={!["ready", "failed"].includes(action?.state ?? "off")} aria-describedby={`${id}-answer`} onClick={() => view.act(id)}>
        {String(props.text)}
      </button>
      <span id={`${id}-answer`} role="status">{action?.message ?? action?.last?.message ?? ""}</span>
    </>
  ),
}

export function Panel({ session }: { session: SurfaceSession }) {
  return <Surface session={session} surfaceId="checkout" components={components} />
}
```

What `Surface` shows when your components do not cover it:

| Case | Result |
| --- | --- |
| No component for the type of a node | `fallback` when you pass one, else the text of the node and its children in a `<div data-fallback="true">`. Nothing in it can be pressed. |
| The surface failed | The content, then `<p role="alert" data-surface-alert="true">` with the code and the message. `renderAlert={(info) => …}` draws something else in its place, and `renderAlert={() => null}` leaves it out for a page that says it already. |
| The root `requires` something that is missing | `<p data-surface-fallback="true">` with the root's `fallback`, or "Unsupported surface requirements." |

The adapter draws no answers: `action.message` belongs to what the button offers now, and `action.last` is the answer to its last request, also after the offer changed. Keep the `role="status"` element in the page and change only its text, as in the sample. A new element with text in it is often not announced. A refusal can come without a message: `action.last.status` is `rejected` or `failed` then, and your page chooses the words.

Your components decide about a node with `degraded`: it has no `input` and no `action`, so draw its control disabled, as above.

### ComparableTableCard and VirtualizedTable

- **`ComparableTableCard`** renders a read-only comparable table card from either a `PlainTableModel` (`table` prop from `compilePlainTable`) or a live `SurfaceSession` (`session`, `surfaceId`, optional `nodeId`, optional `announce`, optional `renderAlert`). Comparable columns (those with `unit`) draw zero-based proportional bars using CSS `border-block-start` (so bars and tracks stay visible under `forced-colors: active`), inline styles only (CSP-safe, no `<style>` injection), `>= 44×44 px` header button hit targets, keyboard-focusable horizontal scroll region, local-only ascending -> descending -> original (`aria-sort`) sorting that resets on table identity change and never mutates the session or model, and an accessible `role="alert"` banner (`data-comparable-alert="true"`, customizable via `renderAlert`) when a live surface enters `failed`. When no column is comparable, it renders a plain `<table>` without card chrome. To use it inside `Surface`, pass `components={{ table: ({ node, view }) => <ComparableTableCard session={session} surfaceId={view.id} nodeId={node.id} /> }}`.
- **`createTableWindow` + `VirtualizedTable`** render up to 300,000 logical rows (verified at 100,000 × 10 = 1,000,000 cells) without relaxing `DEFAULT_LIMITS`. The window keeps at most 120 active rows plus 2 pinned rows in the Protocol 2 surface, and `VirtualizedTable` mounts only the visible viewport plus overscan (`<= 2,000` DOM cells) with `role="grid"`, `aria-rowcount`, `aria-colcount`, `aria-rowindex`, `aria-colindex`, roving `tabIndex`, keyboard navigation (Arrows, PageUp/PageDown, Home/End, Ctrl/Meta+Home/End), and active-row pinning so focus never drops during scrolling or live `refresh` updates.

## Native platform mapping (guidance)

> **Guidance only:** No automated test in this repository compiles or runs SwiftUI, UIKit, Jetpack Compose, or Android Views. Use this table as a mapping reference when implementing a native renderer over the same protocol.

| Core component / state | SwiftUI | UIKit | Jetpack Compose | Android Views |
| --- | --- | --- | --- | --- |
| `group` (`stack`, `row`, `grid`, `scroll`) | `VStack`, `HStack`, `LazyVGrid`, wrapped in `ScrollView` when `scroll`; `.accessibilityElement(children: .contain)` + `.accessibilityLabel(title)` | `UIStackView`, `UICollectionView` (compositional layout), `UIScrollView`; `accessibilityContainerType = .semanticGroup` | `Column`, `Row`, `LazyVerticalGrid`, `.verticalScroll(rememberScrollState())`; `semantics { contentDescription = title }` | `LinearLayout`, `GridLayout`, `NestedScrollView`; `contentDescription` + `accessibilityHeading` on title |
| `heading` (`level`) | `Text(text).font(...)` + `.accessibilityAddTraits(.isHeader)` | `UILabel` with Dynamic Type + `accessibilityTraits.insert(.header)` | `Text(text, style = ...)` + `Modifier.semantics { heading() }` | `TextView` with `ViewCompat.setAccessibilityHeading(view, true)` |
| `text` (`tone`) | `Text(text)` (semantic foreground style) | `UILabel` (`numberOfLines = 0`, `adjustsFontForContentSizeCategory = true`) | `Text(text)` | `TextView` |
| `notice` (`info`, `success`, `warning`, `error`) | Status card with icon + `Text`; post `AccessibilityNotification.Announcement` for `error` | Container view + `UILabel`; `UIAccessibility.post(notification: .announcement, argument: text)` on `error` | `Surface` + `Text`; `Modifier.semantics { liveRegion = LiveRegionMode.Assertive / Polite }` | `TextView` with `ViewCompat.setAccessibilityLiveRegion(LIVE_REGION_ASSERTIVE / POLITE)` |
| `button` (`ready`, `pending`, `waiting`, `off`, `failed`, `unknown`) | `Button(text)` + `ProgressView()` while `pending`; keep focusable while `pending` and ignore taps; show the message, or that of `action.last`, as caption and via `.accessibilityHint` | `UIButton` (`configuration.showsActivityIndicator` while `pending`, `isUserInteractionEnabled = false` while focused); `accessibilityHint` for message | `Button` + `CircularProgressIndicator` while `pending`; gate `onClick` instead of disabling while focused; `semantics { stateDescription }` | `MaterialButton` / `Button`; gate click listener while `pending`; `ViewCompat.setStateDescription` |
| `field` (`text`, `multiline`, `number`, `email`, `url`, `date`, `password`, `options`) | `TextField`, `TextEditor`, `SecureField`, `DatePicker`, or `Picker` with empty placeholder tag; off-list user value kept as flagged item + error text | `UITextField`, `UITextView`, `UIDatePicker`, or `UIButton` with `UIMenu`; keep user text while composing (`markedTextRange != nil`) | `OutlinedTextField` (`KeyboardType`, `PasswordVisualTransformation`), `ExposedDropdownMenuBox` with empty initial state and `isError` | `TextInputLayout` + `TextInputEditText` / `AutoCompleteTextView` (`setError`) |
| `checkbox` (`checked`, `error`) | `Toggle(label, isOn: binding).toggleStyle(.checkbox)` (macOS) or custom toggle row (iOS, >= 44pt target) | `UISwitch` or checkbox `UIButton` paired with `UILabel` (min 44x44 pt hit target) | `Row(Modifier.toggleable(...)) { Checkbox(...); Text(label) }` (>= 48dp target) | `CheckBox` / `MaterialCheckBox` (>= 48dp target) |
| `disclosure` (`open`) | `DisclosureGroup(label, isExpanded: binding)` | Header `UIButton` toggling body container visibility + `accessibilityValue` ("Expanded"/"Collapsed") | `Row` toggle button with `semantics { stateDescription }` + `AnimatedVisibility(open)` | Toggle `Button` + `View.VISIBLE` / `View.GONE` region |
| `progress` (`value`, `status`, `detail`) | `ProgressView(label, value: value)` (or indeterminate `ProgressView(label)`) + detail `Text` | `UIProgressView` (or `UIActivityIndicatorView` when indeterminate) + `UILabel` | `LinearProgressIndicator(progress)` (or indeterminate) + `Text(detail)` | `ProgressBar` (`isIndeterminate = value == null`) + `TextView` |
| `table` + `row` (`columns`, `selectable`, `selected`) | `Table` (macOS/iPadOS) or `LazyVStack` rows with selection indicator button (iOS) | `UITableView` / `UICollectionView` list with single-selection checkmark/radio accessory | `LazyColumn` with header row and `RadioButton` in `selectable` rows (`Modifier.selectable`) | `RecyclerView` with header view and `RadioButton` in selectable rows |
| `chart` (`bar`, `line`, `points`, `series`, `selected`) | Swift Charts (`Chart` with `BarMark` / `LineMark` + `.accessibilityChartDescriptor`) plus collapsible data table | Custom Core Graphics / Swift Charts view with `AXChartDescriptorRepresentable` + expandable data list | `Canvas` drawing (`Modifier.clearAndSetSemantics {}`) + expandable data table with `RadioButton` rows | Custom `View` (`importantForAccessibility = NO`) + expandable `TableLayout` with `RadioButton` rows |
| `asset` (`image/*`, `audio/*`, other) | Host-resolved URL only: `AsyncImage`, `AVPlayer` controls, or `Link`; label `Text` when unresolved | Host-resolved URL only: `UIImageView`, `AVPlayerViewController`, or `SFSafariViewController` link; `UILabel` when unresolved | Host-resolved URL only: image loader composable, media controller, or external link action; `Text(label)` when unresolved | Host-resolved URL only: `ImageView`, `MediaController`, or `Intent.ACTION_VIEW` link; `TextView` when unresolved |
| `card` (`title`, `subtitle`, `footer`, `tone`) | Rounded `VStack` container with optional header and footer `Text` | Rounded `UIView` with subtle border + header `UILabel` | `Card` / `OutlinedCard` with header `Text` | `MaterialCardView` with header `TextView` |
| `metric` (`label`, `value`, `unit`, `delta`, `caption`, `tone`) | `VStack` with caption `Text`, tabular-nums value `Text`, and delta badge | Vertical `UIStackView` with monospaced-digit `UILabel` | `Column` with `fontFeatureSettings = "tnum"` value `Text` | `LinearLayout` with `fontFeatureSettings = "tnum"` `TextView` |
| `badge` (`text`, `tone`) | Capsule `Text` with semantic tone color | Pill `UILabel` with padded background | `Surface(shape = CircleShape)` + `Text` | `Chip` (non-clickable) or rounded `TextView` |
| `tabs` + `tab` (`selected`, `label`, `value`) | `Picker(..., selection:)` with `.segmented` style + mounted panel views | `UISegmentedControl` + hidden/shown panel `UIView`s | `TabRow` + `Tab` + retained tab panels | `TabLayout` + retained panel `View`s |
| `slider` (`value`, `min`, `max`, `step`, `unit`) | `Slider(value:, in:, step:)` + label and value `Text` | `UISlider` + `UILabel` (`accessibilityTraits = .adjustable`) | `Slider(value:, valueRange:, steps:)` + `Text` | `com.google.android.material.slider.Slider` + `TextView` |
| `stepper` (`value`, `min`, `max`, `step`, `unit`) | `Stepper` paired with numeric `TextField` | `UIStepper` paired with `UITextField` | Row with `-` `IconButton`, numeric `OutlinedTextField`, `+` `IconButton` | `-` `Button`, numeric `EditText`, `+` `Button` |
| `diff` (`before`, `after`, `kind`) | Two-tone `AttributedString` or side-by-side `Text` blocks | `NSAttributedString` with insert/delete attributes | `AnnotatedString` with `SpanStyle` for added/removed runs | `SpannableStringBuilder` with background/strikethrough spans |
| `timeline` (`items`, `status`) | `VStack` of rows with status indicator, label, detail, and time | Vertical `UIStackView` or `UITableView` with status markers | `Column` of timeline rows with status indicator + text cues | `LinearLayout` / `RecyclerView` with status icons + `TextView`s |
| `markdown` (`text`) | Parsed block `Text` / `AttributedString` with allowlisted `https`/`http`/`mailto` links only | Parsed `NSAttributedString` with link allowlist | Parsed `AnnotatedString` with safe URL handler | Parsed `Spanned` with safe URL allowlist |
| `diagram` (`bar`, `arc`, `horizon`, `rhythm`, `shapes`) | `Canvas` / Swift Charts drawing from clamped numeric values/shapes + `.accessibilityLabel(label)` | Custom `UIView` Core Graphics drawing + `accessibilityLabel` | `Canvas` drawing from clamped numeric values/shapes + `contentDescription` | Custom `View` `onDraw` + `contentDescription` |
| `sandbox` (`label`, `html`, `height`) | Disabled fallback text by default; script-free isolated web view only on explicit host opt-in | Disabled fallback `UILabel` by default; `WKWebView` with JS disabled and CSP only on opt-in | Disabled fallback `Text` by default; script-free isolated `WebView` only on opt-in | Disabled fallback `TextView` by default; `WebView` with JS disabled only on opt-in |
| Common states (`hidden`, `busy`, `conflict`, `missing`, `failed`) | Hide node when `hidden`; overlay `ProgressView` on `busy`; inline conflict bar ("Keep mine" / "Use updated"); root `missing` shows fallback only; `failed` shows alert banner keeping content | `isHidden`; activity indicator; inline conflict bar; root `missing` swaps to fallback view; `failed` appends alert banner keeping content | Omit or `visibility` hide; progress indicator + `semantics { contentDescription }`; inline conflict row; `missing` renders fallback only; `failed` shows banner keeping content | `View.GONE`; `ProgressBar`; inline conflict bar; `missing` renders fallback only; `failed` adds alert banner keeping content |

The browsers, frameworks and assistive technology that were tested, and those that were not, are in [COMPATIBILITY.md](COMPATIBILITY.md).
