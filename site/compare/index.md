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

Choose Open GenUI Protocol when a stream sends small edits to a form and each revision must succeed or fail as a unit. The built-in renderer supports headings, text, fields and buttons.

## When to choose another approach

Keep your existing components if they already manage focus and form state. For a read-only receipt, send text. For nested widgets, bring your own renderer and schema.

## Frequently asked questions

### Do I need a model or an API key?

No. The examples replay local JSON events. A model, server or test fixture can produce them.

### What keeps the promo code field in focus?

The keyed renderer reuses a field when its surface ID, node ID and type stay the same during an unrelated price update. Removing the field or changing its type can replace the element.

### What if the last patch targets a missing item?

The whole batch fails. The apply function throws a SurfaceError and leaves the previous state intact. The separate patchTree API returns null for an invalid batch.

### Can I use my own components?

Yes. Use the events entry point to validate envelopes without loading a renderer. For nested data, use the tree entry point with your own node validation and rendering code.

### Does replay reconnect the stream?

No. The host reconnects and supplies the missing events in order. Pass the last accepted state as initialState to replay the remaining events.

### Can a completed stream place an order?

No. Completion enables the button. The host must validate the selected action and authorize the order separately. A failed stream keeps actions disabled.

### Can I render without a browser?

Yes. The renderText function produces a plain-text view from a surface state. Use it for a transcript or a fallback where controls are unavailable.

### What does the library depend on?

The MIT-licensed package has no runtime dependencies. Use Node.js 22 or newer to build and test it. The keyed renderer needs a DOM.

[Checkout studio](https://phil8-li.github.io/open-genui-protocol/#demo) · [Renderer source](https://github.com/phil8-li/open-genui-protocol/blob/main/src/index.ts) · [Test cases](https://github.com/phil8-li/open-genui-protocol/blob/main/test.mjs)
