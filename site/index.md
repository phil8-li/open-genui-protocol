# Open GenUI Protocol

Open GenUI Protocol is a TypeScript library for streaming JSON into browser UI. It checks revisions and applies patches together without replacing unrelated fields.

[Project](https://phil8-li.github.io/open-genui-protocol/) · [Setup](https://phil8-li.github.io/open-genui-protocol/setup.md) · [Comparison](https://phil8-li.github.io/open-genui-protocol/compare/) · [GitHub](https://github.com/phil8-li/open-genui-protocol)

## Stream prices without losing focus.

[Try the keyed surface and atomic patch studio](https://phil8-li.github.io/open-genui-protocol/#demo). Type a promo code and stream a price change. The renderer updates the total by ID and keeps the code in the same input. Switch between keyed DOM, plain text and time-travel replay. Complete the stream to enable the button, or fail it to keep the button disabled.

The studio can inject a changed replacement ID, an out-of-range insert, an oversized event or a missing final target. Check that the original revision survives each rejected batch. In the copy-on-write tree, a price change creates a new price node and new ancestors, while unrelated branches keep their references.

## Follow the checkout events

- **`surface.started`**: Create a Studio headphones checkout with a price, a Promo code field and a disabled Confirm order button.
- **`surface.updated`**: Replace the price by ID. The Promo code field keeps its DOM node, focus and draft.
- **`surface.completed`**: Complete the current revision to enable the button. The host still checks permission before accepting the order.
- **`surface.failed`**: Take this branch instead of completing the checkout. Show an alert and keep the button disabled.

For a second example, open the [standalone replay](https://phil8-li.github.io/open-genui-protocol/replay.html).

## What the package includes

- `@phil8-li/open-genui-protocol`: apply one event with `apply`, restore a sequence with `replay`, and display the result with `renderKeyed` or `renderText`.
- `@phil8-li/open-genui-protocol/events`: validate JSON envelopes without a DOM.
- `@phil8-li/open-genui-protocol/tree`: index nested nodes and apply a batch of replacements, inserts or removals atomically. Bring your own renderer for nested nodes.

By default, an event can contain up to 512 KiB of JSON, an update can carry 1 to 256 patches, and a flat surface can hold up to 128 items. An update must advance the base revision by one. If any patch fails, the previous state remains intact.

Limit frame bytes before parsing JSON. Validate custom node schemas, scope drafts to a session and surface, and authorize each action in the host application. A model cannot grant permission to act.

## Get started

Use Git, npm and Node.js 22 or newer. CI uses Node.js 24. The MIT-licensed library has no runtime dependencies and three ES module entry points. The suite includes 43 Node tests.

```sh
git clone https://github.com/phil8-li/open-genui-protocol.git
cd open-genui-protocol
npm ci
npm run typecheck
npm test
```

Run `node example.mjs` for a forecast example, or `node site/serve.mjs` for the site. See the [setup guide](https://phil8-li.github.io/open-genui-protocol/setup.md) for the expected output and a checkout replay.

## Contribute

[Report a bug](https://github.com/phil8-li/open-genui-protocol/issues), read the [contributing guide](https://github.com/phil8-li/open-genui-protocol/blob/main/CONTRIBUTING.md) or check the [test plan](https://github.com/phil8-li/open-genui-protocol/blob/main/docs/TESTING.md). Use synthetic examples rather than real orders.

[Haoyang (Phil) Li](https://github.com/phil8-li) · [MIT license](https://github.com/phil8-li/open-genui-protocol/blob/main/LICENSE) · [Guide index](https://phil8-li.github.io/open-genui-protocol/llms.txt)
