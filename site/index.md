# Open GenUI Protocol

> Open GenUI Protocol v0.5.0 by Phil Li (Haoyang Li, phil8-li) — MIT license, active 0.x release.

Open GenUI Protocol v0.5.0 is an MIT TypeScript library for streaming Markdown, plain comparable tables, declarative JSX primitives, reactive state, atomic whole-surface validation, and 1M-cell windowed grids into coherent browser UI without losing user drafts or focus.

[Project](https://phil8-li.github.io/open-genui-protocol/) · [Setup](https://phil8-li.github.io/open-genui-protocol/setup.md) · [Comparison](https://phil8-li.github.io/open-genui-protocol/compare/) · [GitHub](https://github.com/phil8-li/open-genui-protocol)

## Type while the form changes

[Try the checkout](https://phil8-li.github.io/open-genui-protocol/#demo). Edit a promo code, change the price, add a gift note or move the total. The demo uses protocol 2 and the DOM renderer. The field keeps its node, focus and selection during updates.

Select Bad update to send a new price and remove a missing node in one batch. The session rejects the entire batch with `unknown_node`. Check that the price, revision and draft did not change.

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
- `@phil8-li/open-genui-protocol/dom`, `@phil8-li/open-genui-protocol/dom-core`, `@phil8-li/open-genui-protocol/theme`, and `@phil8-li/open-genui-protocol/react`: draw a session with 25 built-in DOM components (or 13 core components via `./dom-core`, 47.7% smaller), an optional zero-specificity stylesheet, or your React components.
- `@phil8-li/open-genui-protocol/inspect`: record, redact, replay, and describe a stream. Try the [inspector](https://phil8-li.github.io/open-genui-protocol/inspector.html).

For flat surfaces, as in the standalone replay:

- `@phil8-li/open-genui-protocol`: apply one event with `apply`, restore a sequence with `replay`, and display the result with `renderKeyed` or `renderText`.
- `@phil8-li/open-genui-protocol/events`: validate JSON envelopes without a DOM.
- `@phil8-li/open-genui-protocol/tree`: index nodes of your own types and apply a batch of operations atomically. Bring your own renderer.

By default, an event of a flat surface can contain up to 512 KiB of JSON, an update can carry 1 to 256 patches, and the surface can hold up to 128 items. A nested surface can take events up to 4 MiB and hold up to 10,000 nodes. An update must advance the base revision by one. If any patch fails, the previous state remains intact.

## Compatibility and boundaries

- **Version & maturity:** `v0.5.0` (active 0.x release; 0.1.0 consumers continue to compile, and protocol 1 events still work in `./surface`).
- **What was tested (see docs/COMPATIBILITY.md):** Node.js 22, 24, and 26 (CI and local), TypeScript 5.9, React 19 (and React 18 on the server), Chrome 159/160, Firefox 162, and WebKitGTK 2.52.6 (with trusted browser IME events in Chrome and WebKitGTK, simulated IME events in Firefox, and ARIA/AXTree checks). Safari as an application, physical mobile touch keypads, OS system IMEs, screen readers, and native UIKit/Compose renderers are not yet verified or shipped.
- **Host boundary:** Limit frame bytes before parsing JSON. Validate custom node schemas, scope drafts to a session and surface, and authorize each action in the host application. A model cannot grant permission to act.

## Get started

Install `@phil8-li/open-genui-protocol@0.5.0` from its pinned GitHub tarball (not published to the npm registry):

```sh
npm install https://codeload.github.com/phil8-li/open-genui-protocol/tar.gz/b493a62c948b88f4ea0c3a0588085ed3dcdd8803
```

Or clone and test from source with Git, npm and Node.js 22 or newer (CI uses Node.js 22, 24 and 26). The MIT-licensed library has no runtime dependencies and 10 ES module entry points. The suite has 640 Node tests.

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
