# Open GenUI Protocol

Open GenUI Protocol (`v0.5.0`, active 0.x release) is an MIT-licensed TypeScript library by [Phil Li (Haoyang Li)](https://www.haoyangli.com) ([`@phil8-li`](https://github.com/phil8-li)) that turns a stream of JSON events or Markdown + declarative tags into an interactive interface. A model, a tool or a server describes forms, tables, charts, diagrams, metrics and controls. Your application shows them, keeps what the user types while the stream goes on, and decides which actions run.

[Interactive demo](https://phil8-li.github.io/open-genui-protocol/) · [Setup guide](https://phil8-li.github.io/open-genui-protocol/setup.md) · [Compare approaches](https://phil8-li.github.io/open-genui-protocol/compare/) · [Agent index](https://phil8-li.github.io/open-genui-protocol/llms.txt)

[![Tests](https://github.com/phil8-li/open-genui-protocol/actions/workflows/test.yml/badge.svg)](https://github.com/phil8-li/open-genui-protocol/actions/workflows/test.yml) · [MIT License](LICENSE)

## Who is it for?

Use it if an agent or a service changes an interface while a person works in it: a form that arrives in pieces, an approval, a live dashboard, a task monitor.

| It does | It does not do |
| --- | --- |
| Checks each event and applies it whole, or not at all | Open a connection or reconnect |
| Puts late, repeated and swapped events in order, and says when a snapshot is needed | Store anything. You save the checkpoint |
| Keeps text, focus, selection and choices of the user while the interface changes | Authorize an action. Your service does |
| Gives each action an id, a state, a result and a retry | Run arbitrary JS, `eval`, or scripts from a producer (`./compile` evaluates closed arithmetic; `sandbox` stays off unless `allowSandbox: true`) |
| Shows unknown components as something known | Force a stylesheet (opt in via `./theme`), ship a producer SDK, or compile a native renderer |

There is no runtime dependency. React is an optional peer, only for the `./react` entry.

## Install

The package is not on the npm registry. Install one commit from GitHub (omit `react react-dom` if you only use `./surface`, `./compile`, or `./dom`):

```sh
mkdir genui-quickstart
cd genui-quickstart
npm init -y
npm install https://codeload.github.com/phil8-li/open-genui-protocol/tar.gz/b493a62c948b88f4ea0c3a0588085ed3dcdd8803 react react-dom
```

You need Node.js 22 or newer for the tools. The code is ES modules only.

## First card in 30 seconds (Protocol 2)

Save this as `card.mjs` in the same folder. It compiles a plain Markdown table into a Protocol 2 comparable card with zero-based bars:

```js
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { compilePlainTable } from "@phil8-li/open-genui-protocol/compile"
import { ComparableTableCard } from "@phil8-li/open-genui-protocol/react"

const answer = `
| Route | Time | Fare |
| --- | ---: | ---: |
| Tram 4 | 24 min | $2.50 |
| Bus 9 | 31 min | $2.00 |
| Ferry | 18 min | $6.25 |`

const result = compilePlainTable(answer)
if (!result.ok) throw new Error(result.message)
console.log(`<!doctype html><meta charset="utf-8"><title>Card</title>${renderToStaticMarkup(createElement(ComparableTableCard, { table: result.table }))}`)
```

Run it and open the generated file (no server and no wait; interactive column sorting activates when React runs in the page):

```sh
node card.mjs > card.html
```

## Streaming form quickstart (`./dom`)

Save this as `index.html` in the same folder. A form arrives, the price changes while you type, and the button works when the producer is done.

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Book a trip</title>
  <script type="importmap">
  { "imports": {
    "@phil8-li/open-genui-protocol/surface": "./node_modules/@phil8-li/open-genui-protocol/dist/surface.js",
    "@phil8-li/open-genui-protocol/dom": "./node_modules/@phil8-li/open-genui-protocol/dist/dom.js"
  } }
  </script>
</head>
<body>
  <main></main>
  <script type="module">
    import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"
    import { mountSurface } from "@phil8-li/open-genui-protocol/dom"

    const session = createSurfaceSession({
      // Call your service here. It authorizes the request, and it removes duplicates by action.id.
      onAction: async (action) => ({ status: "succeeded", message: `Booked for ${action.args.who} at ${action.args.total}` }),
    })
    mountSurface(document.querySelector("main"), session, "trip")

    // In your application: socket.onmessage = (message) => session.receive(message.data)
    const send = (type, data) => session.receive({ v: 2, type, data: { surfaceId: "trip", epoch: "run-1", ...data } })
    send("surface.started", { revision: 0, root: { data: { total: "$120" }, children: [
      { id: "name", type: "field", label: "Name", required: true },
      { id: "sum", type: "text", text: { $bind: "/total" } },
      { id: "book", type: "button", text: "Book", action: { name: "book", args: { who: { $input: "name" }, total: { $bind: "/total" } } } },
    ] } })
    setTimeout(() => send("surface.updated", { baseRevision: 0, nextRevision: 1, patch: [{ op: "data", path: "/total", value: "$118" }] }), 3000)
    setTimeout(() => send("surface.completed", { revision: 1 }), 4000)
  </script>
</body>
</html>
```

Serve the folder with any static server and open `http://127.0.0.1:8080/`:

```sh
python3 -m http.server 8080 --bind 127.0.0.1
```

Type a name at once. The price goes from $120 to $118 and your text, cursor and focus stay. After 4 seconds, press Book.

Next: [connect your transport](docs/PROTOCOL.md), [style the elements or use React](docs/RENDERERS.md), run the Protocol 2 examples in a clone (`node examples/headless.mjs`, `node examples/end-to-end-card/run.mjs`, [examples/end-to-end-card](examples/end-to-end-card/README.md), and [examples/interactive-surface](examples/interactive-surface/README.md)). Legacy Protocol 1 compatibility demos remain in `example.mjs` and root `index.html`.

## Main concepts

| Word | Meaning |
| --- | --- |
| Surface | One interface with an id. A session holds up to 64, and an error in one does not touch another. |
| Event | One JSON message: started, updated, completed, failed, or the result of an action. |
| Revision, epoch | The revision counts the updates of one run. The epoch names the run, so that a late copy of an old event cannot come back. |
| Operation | One change in an update: `insert`, `replace`, `remove`, `move`, `set`, `append`, `data` or `state`. An update applies all of them or none. |
| Catalog | The components that a producer may use. The core catalog has 25. You can pass your own. |
| User value | What the user typed or chose. The producer cannot replace it. A different proposal becomes a visible conflict. |
| Action | A request that starts only when the user acts. Its id is the idempotency key for your service. |
| Checkpoint | A surface, the user's values and the actions as plain JSON, for a reload. |

## Public entry points

| Entry point | Use it for |
| --- | --- |
| `@phil8-li/open-genui-protocol/surface` | The headless session for nested interfaces (protocol 2), with atomic whole-surface `validateSurface` rollback. Start here. |
| `@phil8-li/open-genui-protocol/compile` | Streaming compiler from Markdown, tags, and reactive state to protocol 2 events, plus `compilePlainTable` for plain Markdown/JSON tables |
| `@phil8-li/open-genui-protocol/dom` | The DOM renderer for a session (25 built-in components) |
| `@phil8-li/open-genui-protocol/dom-core` | Lean drop-in DOM renderer for the 13 original components (`text`, `table`, `button`, `field`, `group`, etc.), 47.7% smaller than `./dom` |
| `@phil8-li/open-genui-protocol/theme` | Optional zero-specificity light/dark semantic stylesheet for `./dom` |
| `@phil8-li/open-genui-protocol/react` | Hooks, `Surface`, read-only `ComparableTableCard`, and 1M-cell windowed `createTableWindow` + `VirtualizedTable` |
| `@phil8-li/open-genui-protocol/inspect` | Recording, redaction, replay, trace reading, and native descriptors |
| `@phil8-li/open-genui-protocol` | Version 0.1.0: flat surfaces with 4 item types, replay and a keyed renderer (protocol 1) |
| `@phil8-li/open-genui-protocol/events` | The strict protocol 1 parser and the compact frame |
| `@phil8-li/open-genui-protocol/tree` | An immutable tree with atomic patches, for your own node types |

Code for 0.1.0 compiles and runs without a change; [some behavior is better](docs/MIGRATION.md#what-changes-without-a-change-in-your-code). The [API reference](docs/API.md) lists every export.

## Limits

- An event has at most 4 MiB, 256 operations, 10,000 nodes and 64 levels in `./surface`. You can change these. The flat surface of the main entry has at most 128 items and 512 KiB. [All limits](docs/TROUBLESHOOTING.md#limits)
- Shipped gzip sizes: `./surface` is 43.5 KB (`43,502 B`), `./dom` is 31.7 KB (`31,656 B`), and `./dom-core` is 16.6 KB (`16,557 B`). Together `./surface` + `./dom-core` are 59.7 KB (`59,661 B` combined gzip) vs 74.7 KB (`74,740 B`) with full `./dom`. [Sizes and speed](docs/PERFORMANCE.md)
- Tested in Chrome 159/160, Firefox 162, and WebKitGTK 2.52.6 (with trusted browser IME events in Chrome and WebKitGTK, simulated IME events in Firefox, and ARIA/accessibility tree checks). Safari as an application on macOS, physical mobile touch keypads, OS system input methods, and screen readers (VoiceOver/NVDA) are not tested. [What was tested](docs/COMPATIBILITY.md)
- Never use an action name or argument as proof of permission: a model can write any of them. [What the host must do](docs/PROTOCOL.md#what-the-host-must-do)

## Documentation

| Page | Content |
| --- | --- |
| [Protocol](docs/PROTOCOL.md) | Messages, components, order, user values, actions, checkpoints |
| [Renderers](docs/RENDERERS.md) | DOM renderer, stylesheet, custom components, React, native mapping |
| [API](docs/API.md) | Every public name of every entry, with examples |
| [Debugging](docs/DEBUGGING.md) | Recorder, inspector, replay |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | Error codes, limits, symptoms and what to do |
| [Migration](docs/MIGRATION.md) | Upgrade from 0.1.0, downgrade, rollback |
| [Compatibility](docs/COMPATIBILITY.md) · [Performance](docs/PERFORMANCE.md) · [Changelog](CHANGELOG.md) | What was tested, what was measured, what changed |
| [Architecture](docs/ARCHITECTURE.md) · [Testing](docs/TESTING.md) · [Handoff](docs/HANDOFF.md) · [Contributing](CONTRIBUTING.md) | For work on the library |

## Work on the library

```sh
git clone https://github.com/phil8-li/open-genui-protocol.git
cd open-genui-protocol
npm ci
npm run typecheck
npm test
```

Coding agents: read [AGENTS.md](AGENTS.md) first.

## License

Released under the [MIT License](LICENSE).
