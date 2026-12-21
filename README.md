# Open GenUI Protocol

Render model-generated UI as a flat list of typed headings, paragraphs and buttons. A producer streams JSON events. The consumer validates revisions and applies an entire patch or throws without changing the previous state.

Run `npm ci && npm test && node example.mjs` on Node 22+. For the interactive example run `python3 -m http.server 8080 --bind 127.0.0.1` and visit http://127.0.0.1:8080/. The button activates when the stream completes.

Start with apply(undefined, event), then pass the returned state to apply for each update. See src/events.ts for the event types and test.mjs for patch examples. The root has a children array. Its id for insert operations is the surfaceId. Max 128 items and 256 operations per patch. The host must limit incoming wire size before JSON parsing.

render(element, state, onSelect) only creates text nodes and built-in elements. The host must validate the selected ID, authorize any actions and manage persistence. No generated scripts or network requests are executed.
