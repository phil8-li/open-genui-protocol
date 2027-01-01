# What should a price update replace?

Compare keyed DOM updates, full redraws, framework components and plain text for a checkout that changes while someone types.

[Project](https://phil8-li.github.io/open-genui-protocol/) · [Setup](https://phil8-li.github.io/open-genui-protocol/setup.md) · [Comparison](https://phil8-li.github.io/open-genui-protocol/compare/) · [GitHub](https://github.com/phil8-li/open-genui-protocol)

## Choose a rendering approach

| Approach | When the price changes | What you manage |
| --- | --- | --- |
| Open GenUI Protocol | Replace the price by ID. The promo code field stays mounted. | Supply ordered events and stable IDs. Scope drafts and authorize actions. |
| Full DOM replacement | Recreate the checkout from the latest snapshot, including the input. | Restore any draft, focus and selection you need to keep. |
| Framework components | Pass the new total to the price component and keep the field identity stable. | Map stream events to component state and decide how to handle stale updates. |
| Plain text | Send the new total as a line of text. The receipt has no editable controls. | Use a separate form to collect a promo code or confirm the order. |
| Custom tree renderer | Use patchTree to update a nested price node in your own component tree. | Define the schema, render each node type and handle focus and keyboard input. |

## When to use Open GenUI Protocol

Choose Open GenUI Protocol when a stream sends small edits to a form or interactive answer and each revision must succeed or fail as a unit. The DOM renderer for nested surfaces has 25 components, from fields and buttons to tables, charts, diagrams, sliders, tabs and metrics. The flat renderer has headings, text, fields and buttons.

## When to choose another approach

Keep your existing components if they already manage focus and form state. For a read-only receipt, send text. For components outside the catalog, add your own to the DOM renderer, or draw a session with your React components.

## Frequently asked questions

### Do I need a model or an API key?

No. The examples replay local JSON events. A model, server or test fixture can produce them.

### What keeps the promo code field in focus?

The keyed renderer reuses a field when its surface ID, node ID and type stay the same during an unrelated price update. Removing the field or changing its type can replace the element.

### What if the last patch targets a missing item?

The whole batch fails. The apply function throws a SurfaceError and leaves the previous state intact. A session returns the outcome rejected with a code and asks for a snapshot. The separate patchTree API returns null for an invalid batch.

### Can I use my own components?

Yes. Add DOM components to mountSurface, or pass React components to the React adapter. To write another renderer, use the headless session: it tells you which nodes changed. The tree entry point holds your own node types without a session.

### Does replay reconnect the stream?

No. The host reconnects and supplies the missing events. A session puts late events in order and asks for a snapshot when one stays away. With replay, pass the last accepted state as initialState.

### Can a completed stream place an order?

No. Completion enables the button. The host must validate the selected action and authorize the order separately. A failed stream keeps actions disabled.

### Can I render without a browser?

Yes. The renderText function produces a plain-text view from a surface state. Use it for a transcript or a fallback where controls are unavailable.

### What does the library depend on?

The MIT-licensed package has no runtime dependencies. React is an optional peer for the React adapter only. Use Node.js 22 or newer to build and test it. The DOM renderers need a DOM.

### How do I install Open GenUI Protocol v0.5.0?

Open GenUI Protocol is not published on the npm registry. Install v0.5.0 directly from its pinned GitHub tarball URL with npm install https://codeload.github.com/phil8-li/open-genui-protocol/tar.gz/b493a62c948b88f4ea0c3a0588085ed3dcdd8803. It requires Node.js 22+ for tooling and ships ES2022 modules with zero runtime dependencies.

### Which browsers, frameworks, and protocol versions are compatible?

Node.js 22, 24, and 26, TypeScript 5.9, React 19 (and React 18 on the server), Chrome 159/160, Firefox 162, and WebKitGTK 2.52.6 are tested (with trusted browser IME events in Chrome and WebKitGTK, simulated IME events in Firefox, and ARIA/accessibility tree checks). Protocol 2 sessions in ./surface also read protocol 1 events, and 0.1.0 consumers continue to compile without changes. Safari as an application on macOS, mobile touch keypads, OS system IMEs, screen readers (VoiceOver/NVDA), and native UIKit/Compose renderers are not yet verified or shipped.

[Checkout studio](https://phil8-li.github.io/open-genui-protocol/#demo) · [Renderer source](https://github.com/phil8-li/open-genui-protocol/blob/main/src/index.ts) · [Test cases](https://github.com/phil8-li/open-genui-protocol/blob/main/test.mjs)
