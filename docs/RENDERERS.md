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

- **Pre-event mounting:** You may call `mountSurface` before `surface.started` arrives. It renders when the surface opens (`cause: "opened"`) and empties when the surface closes (`cause: "closed"`).
- **Single mount per root:** Mounting a second surface onto an already-mounted `root` throws `RangeError`. Call `dispose()` first to re-mount.
- **Identity and incremental updates:** Each node maps to one element keyed by `data-surface-id`, `data-node-id`, and `data-node-type`. Updates touch only the ids listed in `removed`, `placed`, and `updated`.
- **Focus, selection, IME, and scroll:**
  - Moving a connected element uses `Element.prototype.moveBefore` when available so focus, text selection, and an active IME composition stay intact across same-parent and cross-parent moves.
  - When `moveBefore` is unavailable, moves use `insertBefore`, suppress synthetic blur/focus events for host listeners, and restore focus and selection. Moves of a subtree with an active IME composition are deferred until `compositionend`.
  - A capturing `scroll` listener on `root` and tracked scrollable containers restore `scrollTop` and `scrollLeft` after every move (including `moveBefore`, which resets scroll in Chromium).
  - Growing text on `text`, `heading`, and `notice` uses `Text.prototype.appendData`, keeping a reader's text selection intact.
  - Control kind changes during an active composition wait until `compositionend`.
  - If a focused control is removed or replaced with a non-focusable element, focus moves to the next focusable control in the surface, or to `root` with `tabindex="-1"`. Focus is never moved in any other case. Chart data-table rows are reused by index so value updates keep focus on the active radio.
- **Buttons and pending actions:** A `ready` button is enabled. A `pending` button stays focusable with `aria-disabled="true"` and `aria-busy="true"` and ignores clicks. Native `disabled` is applied only when the button does not hold focus; while focused, `aria-disabled="true"` prevents focus loss and switches to `disabled` on `blur`. Action `failed`, `unknown`, and `message` text are exposed through `aria-describedby`.
- **Select fields:** A select with no choice (`null`) renders its placeholder or an empty line, never the first option. An offered option with value `""` selects normally when the value is `""`. A user value absent from updated options appears as a final option marked `(not offered)` with `aria-invalid="true"`.
- **Refused inputs:** If `view.setInput()` returns `false` (for example after `maxInputs` is reached), the renderer restores the control to the session's current value.
- **Surface status:** When `info().status === "failed"`, the renderer appends a `role="alert"` banner while keeping the existing content. When `info().missing` is non-empty, only the root `fallback` text renders; when requirements are met later, the full surface mounts again.
- **Display limits:** To prevent a single legal event from creating millions of DOM elements, `table` caps rendering at `256` columns and `50,000` cells (`columns × rows`), and `chart` caps rendering at `64` series, `2,000` points, and `10,000` values. Nodes above these limits display an explicit limit message (`data-limit-exceeded="true"`) instead of cells or chart marks, and render normally again if reduced within bounds.
- **Security:** All text writes use `textContent` or `Text` nodes, and table cells read own properties only. `asset` nodes make no network request unless `options.resolveAsset` returns an allowed URL (`http:`, `https:`, `blob:`, or a relative path). Errors thrown by `resolveAsset` are forwarded to `options.onError`. Links always receive `rel="noopener noreferrer"`.

### Custom DOM components

Pass `options.components` to add custom catalog types or override any of the 13 core components. If a custom component throws during creation, update, or disposal (or returns no element), the renderer forwards the error to `options.onError`, replaces that node with plain fallback text (preserving any child `slot` on containers), and continues rendering the rest of the surface.

```js
const Badge = (ctx) => {
  const el = ctx.document.createElement("span")
  const update = (node) => {
    el.textContent = String(node.props.text ?? "")
    el.dataset.tone = String(node.props.tone ?? "neutral")
  }
  update(ctx.node)
  return { element: el, update }
}

mountSurface(root, session, "dashboard", { components: { badge: Badge } })
```

Return `slot` on `DomInstance` if the component accepts child nodes. Use `ctx.id(part)` for unique DOM ids, `ctx.setInput(value)` for user edits, `ctx.act()` to trigger the node's action, and `ctx.resolveAsset(asset)` to apply the host URL allowlist.

### Example stylesheet

The package ships no stylesheet. The renderer emits semantic native elements and data attributes (`data-layout`, `data-gap`, `data-scroll`, `data-tone`, `data-align`, `--genui-columns`). Below is a 40-line starting stylesheet:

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
[data-surface-id] input:not([type="checkbox"]):not([type="radio"]), [data-surface-id] select, [data-surface-id] textarea { font: inherit; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--text); width: 100%; box-sizing: border-box; }
[data-surface-id] [aria-invalid="true"] { border-color: var(--alert); }
[data-surface-id] button { font: inherit; padding: 8px 14px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface); color: var(--text); cursor: pointer; }
[data-surface-id] button[data-tone="primary"] { background: var(--accent); border-color: var(--accent); color: var(--accent-on); }
[data-surface-id] button[data-tone="danger"] { background: var(--alert); border-color: var(--alert); color: #fff; }
[data-surface-id] button[disabled], [data-surface-id] button[aria-disabled="true"] { opacity: 0.55; cursor: not-allowed; }
[data-surface-id] :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
[data-node-type="notice"], [data-surface-alert] { padding: 10px 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface); }
[data-node-type="notice"][data-tone="success"] { border-left: 3px solid #00685c; }
[data-node-type="notice"][data-tone="error"], [data-surface-alert] { border-color: var(--alert); color: var(--alert); }
[data-part="error"] { color: var(--alert); font-size: 13px; margin: 0; }
[data-part="description"], [data-part="summary"], [data-part="detail"], [data-part="message"], [data-part="limit"] { color: var(--text-2); font-size: 13px; margin: 0; }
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

- `Surface({ session, surfaceId, components, fallback })`
- `useSurface(session, surfaceId): SurfaceInfo | undefined`
- `useSurfaceNode(session, surfaceId, nodeId): ViewNode | undefined`
- `useSurfaceChildren(session, surfaceId, nodeId): readonly string[]`
- `type SurfaceComponentProps = { node: ViewNode; view: SurfaceView; children?: ReactNode }`

The adapter keeps one session subscription per `(session, surfaceId)` in a `WeakMap` and dispatches notifications only to the node and child listener sets affected by each `SurfaceChange`. Each hook uses `useSyncExternalStore` with the same snapshot function on client and server. Child nodes render through a memoized component keyed by node id, so updating one leaf in a 1,000-node surface renders one component and leaves unrelated controlled inputs untouched.

```tsx
import { Surface, type SurfaceComponentProps } from "@phil8-li/open-genui-protocol/react"

const components = {
  group: ({ children }: SurfaceComponentProps) => <section>{children}</section>,
  text: ({ node }: SurfaceComponentProps) => <p>{String(node.props.text)}</p>,
  field: ({ node, view }: SurfaceComponentProps) => (
    <label>
      {String(node.props.label)}
      <input
        value={String(node.input?.value ?? "")}
        onChange={(e) => view.setInput(node.id, e.target.value)}
      />
    </label>
  ),
}

export function Panel({ session }: { session: SurfaceSession }) {
  return <Surface session={session} surfaceId="checkout" components={components} />
}
```

## Native platform mapping (guidance)

> **Guidance only:** No automated test in this repository compiles or runs SwiftUI, UIKit, Jetpack Compose, or Android Views. Use this table as a mapping reference when implementing a native renderer over the same protocol.

| Core component / state | SwiftUI | UIKit | Jetpack Compose | Android Views |
| --- | --- | --- | --- | --- |
| `group` (`stack`, `row`, `grid`, `scroll`) | `VStack`, `HStack`, `LazyVGrid`, wrapped in `ScrollView` when `scroll`; `.accessibilityElement(children: .contain)` + `.accessibilityLabel(title)` | `UIStackView`, `UICollectionView` (compositional layout), `UIScrollView`; `accessibilityContainerType = .semanticGroup` | `Column`, `Row`, `LazyVerticalGrid`, `.verticalScroll(rememberScrollState())`; `semantics { contentDescription = title }` | `LinearLayout`, `GridLayout`, `NestedScrollView`; `contentDescription` + `accessibilityHeading` on title |
| `heading` (`level`) | `Text(text).font(...)` + `.accessibilityAddTraits(.isHeader)` | `UILabel` with Dynamic Type + `accessibilityTraits.insert(.header)` | `Text(text, style = ...)` + `Modifier.semantics { heading() }` | `TextView` with `ViewCompat.setAccessibilityHeading(view, true)` |
| `text` (`tone`) | `Text(text)` (semantic foreground style) | `UILabel` (`numberOfLines = 0`, `adjustsFontForContentSizeCategory = true`) | `Text(text)` | `TextView` |
| `notice` (`info`, `success`, `warning`, `error`) | Status card with icon + `Text`; post `AccessibilityNotification.Announcement` for `error` | Container view + `UILabel`; `UIAccessibility.post(notification: .announcement, argument: text)` on `error` | `Surface` + `Text`; `Modifier.semantics { liveRegion = LiveRegionMode.Assertive / Polite }` | `TextView` with `ViewCompat.setAccessibilityLiveRegion(LIVE_REGION_ASSERTIVE / POLITE)` |
| `button` (`ready`, `pending`, `waiting`, `off`, `failed`, `unknown`) | `Button(text)` + `ProgressView()` while `pending`; keep focusable while `pending` and ignore taps; show error/message caption via `.accessibilityHint` | `UIButton` (`configuration.showsActivityIndicator` while `pending`, `isUserInteractionEnabled = false` while focused); `accessibilityHint` for message | `Button` + `CircularProgressIndicator` while `pending`; gate `onClick` instead of disabling while focused; `semantics { stateDescription }` | `MaterialButton` / `Button`; gate click listener while `pending`; `ViewCompat.setStateDescription` |
| `field` (`text`, `multiline`, `number`, `email`, `url`, `date`, `password`, `options`) | `TextField`, `TextEditor`, `SecureField`, `DatePicker`, or `Picker` with empty placeholder tag; off-list user value kept as flagged item + error text | `UITextField`, `UITextView`, `UIDatePicker`, or `UIButton` with `UIMenu`; keep user text while composing (`markedTextRange != nil`) | `OutlinedTextField` (`KeyboardType`, `PasswordVisualTransformation`), `ExposedDropdownMenuBox` with empty initial state and `isError` | `TextInputLayout` + `TextInputEditText` / `AutoCompleteTextView` (`setError`) |
| `checkbox` (`checked`, `error`) | `Toggle(label, isOn: binding).toggleStyle(.checkbox)` (macOS) or custom toggle row (iOS, >= 44pt target) | `UISwitch` or checkbox `UIButton` paired with `UILabel` (min 44x44 pt hit target) | `Row(Modifier.toggleable(...)) { Checkbox(...); Text(label) }` (>= 48dp target) | `CheckBox` / `MaterialCheckBox` (>= 48dp target) |
| `disclosure` (`open`) | `DisclosureGroup(label, isExpanded: binding)` | Header `UIButton` toggling body container visibility + `accessibilityValue` ("Expanded"/"Collapsed") | `Row` toggle button with `semantics { stateDescription }` + `AnimatedVisibility(open)` | Toggle `Button` + `View.VISIBLE` / `View.GONE` region |
| `progress` (`value`, `status`, `detail`) | `ProgressView(label, value: value)` (or indeterminate `ProgressView(label)`) + detail `Text` | `UIProgressView` (or `UIActivityIndicatorView` when indeterminate) + `UILabel` | `LinearProgressIndicator(progress)` (or indeterminate) + `Text(detail)` | `ProgressBar` (`isIndeterminate = value == null`) + `TextView` |
| `table` + `row` (`columns`, `selectable`, `selected`) | `Table` (macOS/iPadOS) or `LazyVStack` rows with selection indicator button (iOS) | `UITableView` / `UICollectionView` list with single-selection checkmark/radio accessory | `LazyColumn` with header row and `RadioButton` in `selectable` rows (`Modifier.selectable`) | `RecyclerView` with header view and `RadioButton` in selectable rows |
| `chart` (`bar`, `line`, `points`, `series`, `selected`) | Swift Charts (`Chart` with `BarMark` / `LineMark` + `.accessibilityChartDescriptor`) plus collapsible data table | Custom Core Graphics / Swift Charts view with `AXChartDescriptorRepresentable` + expandable data list | `Canvas` drawing (`Modifier.clearAndSetSemantics {}`) + expandable data table with `RadioButton` rows | Custom `View` (`importantForAccessibility = NO`) + expandable `TableLayout` with `RadioButton` rows |
| `asset` (`image/*`, `audio/*`, other) | Host-resolved URL only: `AsyncImage`, `AVPlayer` controls, or `Link`; label `Text` when unresolved | Host-resolved URL only: `UIImageView`, `AVPlayerViewController`, or `SFSafariViewController` link; `UILabel` when unresolved | Host-resolved URL only: image loader composable, media controller, or external link action; `Text(label)` when unresolved | Host-resolved URL only: `ImageView`, `MediaController`, or `Intent.ACTION_VIEW` link; `TextView` when unresolved |
| Common states (`hidden`, `busy`, `conflict`, `missing`, `failed`) | Hide node when `hidden`; overlay `ProgressView` on `busy`; inline conflict bar ("Keep mine" / "Use updated"); root `missing` shows fallback only; `failed` shows alert banner keeping content | `isHidden`; activity indicator; inline conflict bar; root `missing` swaps to fallback view; `failed` appends alert banner keeping content | Omit or `visibility` hide; progress indicator + `semantics { contentDescription }`; inline conflict row; `missing` renders fallback only; `failed` shows banner keeping content | `View.GONE`; `ProgressBar`; inline conflict bar; `missing` renders fallback only; `failed` adds alert banner keeping content |

## Verification scope and limits

- **Verified:** Headless Chromium (input retention with and without `Element.prototype.moveBefore`, CDP IME composition, 5,000-event DOM parity, 1,000 mount/dispose cycles, 10k-node mount and 256-row batch timings, React 19 single-component leaf updates, keyboard Tab traversal, label and `aria-describedby` wiring, and 1440px / 390px visual captures); Node 22, 24, and 26 unit and packed-tarball consumer checks (with and without React).
- **Not verified:** Safari/WebKit, Firefox/Gecko, OS system IMEs, live screen readers (VoiceOver, NVDA, JAWS, TalkBack), and the native SwiftUI, UIKit, Jetpack Compose, and Android Views mappings above.
