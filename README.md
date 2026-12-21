# Open GenUI Protocol

Render streaming JSON events as interactive UI in the browser. Validate revisions, apply patches atomically, and control when buttons become active.

[![Tests](https://github.com/phil8-li/open-genui-protocol/actions/workflows/test.yml/badge.svg)](https://github.com/phil8-li/open-genui-protocol/actions/workflows/test.yml) · [MIT License](LICENSE)

## Quickstart

Use Node.js 22 or newer and npm.

```sh
git clone https://github.com/phil8-li/open-genui-protocol.git
cd open-genui-protocol
npm ci
npm test
node example.mjs
```

For the interactive example run `python3 -m http.server 8080 --bind 127.0.0.1` and visit http://127.0.0.1:8080/. The button activates when the stream completes.

## Render a surface

```js
import { apply, render } from "./dist/index.js"
import { start, finish } from "./example.mjs"

const root = document.querySelector("main")
const state = apply(undefined, start)
const onSelect = id => console.log(id)
render(root, state, onSelect)
render(root, apply(state, finish), onSelect)
```

The renderer supports headings, paragraphs and buttons in a single list. Start with `apply(undefined, event)`, then pass the returned state to apply for each update. See [src/events.ts](src/events.ts) for the event types and [test.mjs](test.mjs) for patch examples. The root has a children array. Its id for insert operations is the surfaceId. Max 128 items and 256 operations per patch. The host must limit incoming wire size before JSON parsing.

render(element, state, onSelect) only creates text nodes and built-in elements. The host must validate the selected ID, authorize any actions and manage persistence. No generated scripts or network requests are executed.

## License

Released under the [MIT License](LICENSE).

## Maintainer handoff

The /events entry validates envelopes without loading a renderer. The /tree entry indexes typed nodes and applies nested patch batches on a clone. The default DOM example remains a flat list.

Read the [handoff](docs/HANDOFF.md), [requirements](docs/REQUIREMENTS.md) and [test guide](docs/TESTING.md).
