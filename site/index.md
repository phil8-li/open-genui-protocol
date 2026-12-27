# Open GenUI Protocol

> Open GenUI Protocol v0.4.0 by Phil Li (Haoyang Li, phil8-li) — MIT license, active 0.x release.

Open GenUI Protocol v0.4.0 is an MIT TypeScript library for streaming Markdown, declarative JSX primitives, reactive state, and keyed JSON into coherent browser UI without losing user drafts or focus.

[Project](https://phil8-li.github.io/open-genui-protocol/) · [Setup](https://phil8-li.github.io/open-genui-protocol/setup.md) · [Comparison](https://phil8-li.github.io/open-genui-protocol/compare/) · [GitHub](https://github.com/phil8-li/open-genui-protocol)

## Stream intelligent UI without losing focus.

[Try the keyed surface and atomic patch studio](https://phil8-li.github.io/open-genui-protocol/#demo). Type a promo code and stream a price change. The renderer updates the total by ID and keeps the code in the same input. Switch between keyed DOM, plain text and time-travel replay. Complete the stream to enable the button, or fail it to keep the button disabled.

The studio can inject a changed replacement ID, an out-of-range insert, an oversized event or a missing final target. Check that the original revision survives each rejected batch. In the copy-on-write tree, a price change creates a new price node and new ancestors, while unrelated branches keep their references.

## Follow the checkout events

- **`surface.started`**: Create a Studio headphones checkout with a price, a Promo code field and a disabled Confirm order button.
- **`surface.updated`**: Replace the price by ID. The Promo code field keeps its DOM node, focus and draft.
- **`surface.completed`**: Complete the current revision to enable the button. The host still checks permission before accepting the order.
- **`surface.failed`**: Take this branch instead of completing the checkout. Show an alert and keep the button disabled.

For a second example, open the [standalone replay](https://phil8-li.github.io/open-genui-protocol/replay.html).

## What the package includes

For nested interfaces with tables, charts, user values and actions:

- `@phil8-li/open-genui-protocol/surface`: the headless session. It puts events in order, keeps what the user typed, gives each action an id and a result, and saves a checkpoint.
- `@phil8-li/open-genui-protocol/compile`: the streaming compiler from Markdown, declarative tags, and safe reactive state to protocol 2 events.
- `@phil8-li/open-genui-protocol/dom`, `@phil8-li/open-genui-protocol/theme`, and `@phil8-li/open-genui-protocol/react`: draw a session with 25 built-in DOM components (plus an optional zero-specificity stylesheet), or with your React components.
- `@phil8-li/open-genui-protocol/inspect`: record, redact, replay, and describe a stream. Try the [inspector](https://phil8-li.github.io/open-genui-protocol/inspector.html).

For flat surfaces, as in the studio on this site:

- `@phil8-li/open-genui-protocol`: apply one event with `apply`, restore a sequence with `replay`, and display the result with `renderKeyed` or `renderText`.
- `@phil8-li/open-genui-protocol/events`: validate JSON envelopes without a DOM.
- `@phil8-li/open-genui-protocol/tree`: index nodes of your own types and apply a batch of operations atomically. Bring your own renderer.

By default, an event of a flat surface can contain up to 512 KiB of JSON, an update can carry 1 to 256 patches, and the surface can hold up to 128 items. A nested surface can take events up to 4 MiB and hold up to 10,000 nodes. An update must advance the base revision by one. If any patch fails, the previous state remains intact.

## Compatibility and boundaries

- **Version & maturity:** `v0.4.0` (active 0.x release; 0.1.0 consumers continue to compile, and protocol 1 events still work in `./surface`).
- **What was tested (see docs/COMPATIBILITY.md):** Node.js 22 and 24 locally on Linux for 0.3.0 (plus 22, 24, and 26 in CI), TypeScript 5.9, React 19 (and React 18 on the server), esbuild, and Chromium 153 / Chrome 159. Safari, Firefox, mobile touch keypads, system IMEs, screen readers, and native UIKit/Compose renderers are not yet verified or shipped.
- **Host boundary:** Limit frame bytes before parsing JSON. Validate custom node schemas, scope drafts to a session and surface, and authorize each action in the host application. A model cannot grant permission to act.

## Get started

Install `@phil8-li/open-genui-protocol@0.4.0` from its pinned GitHub tarball (not published to the npm registry):

```sh
npm install https://codeload.github.com/phil8-li/open-genui-protocol/tar.gz/163b6ede6b1846b60569ec67088f7bcc6c41b313
```

Or clone and test from source with Git, npm and Node.js 22 or newer (CI uses Node.js 22, 24 and 26). The MIT-licensed library has no runtime dependencies and 9 ES module entry points. The suite has 450+ Node tests.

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

[Phil Li (Haoyang Li)](https://www.haoyangli.com) · [GitHub](https://github.com/phil8-li) · [MIT license](https://github.com/phil8-li/open-genui-protocol/blob/main/LICENSE) · [Guide index](https://phil8-li.github.io/open-genui-protocol/llms.txt)
