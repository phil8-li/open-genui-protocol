# Roadmap

Version 0.5.0 ships Protocol 1 (`.`, `./events`, `./tree`) and Protocol 2 (`./surface`, `./compile`, `./dom`, `./dom-core`, `./theme`, `./react`, `./inspect`). The [changelog](../CHANGELOG.md) has what is done.

## Open

1. Check `./dom` (and `./dom-core`, currently tested on a simulated DOM sharing `src/dom-engine.ts`) in Safari as an application on macOS, on a physical phone with touch keyboards, with OS system input methods, and with real screen readers (VoiceOver, NVDA, Orca). Chrome 159/160/161, Firefox 162, and WebKitGTK 2.52.6 (including trusted browser IME in Chrome and WebKitGTK, simulated IME in Firefox, and ARIA/AXTree checks) are now tested for `./dom`, `replay.html`, and `inspector.html` in `tests/cross-browser-ime-a11y.mjs`; the [replay page](../replay.html) and the [inspector](../inspector.html) are made for manual checks too.
2. Repeat the wall-clock measurements on a quiet machine, and measure one slow device.
3. Make `./surface` smaller without dropping invariants. Today's shipped gzip sizes are 43.5 KB (`43,502 B`) for `./surface`, 31.7 KB (`31,656 B`) for `./dom`, and 16.6 KB (`16,557 B`) for `./dom-core` (which splits out the 12 extended primitives for a 47.7% reduction on `./dom`, and 20.1% on `./surface` + `./dom` combined). Splitting checkpoint/restore out of `./surface` was measured at 2,560 B (5.88%, below the 10% threshold) and left unsplit; [exact measurements](PERFORMANCE.md#size).
4. Run React 18 in a browser.

## Left out on purpose

| What | Why |
| --- | --- |
| Merging of concurrent edits, undo scopes, change proposals | No case here needs more than a conflict on one value |
| Templates that repeat a part of the tree | `table` with rows covers the cases that we have |
| Regular expressions from a producer | A pattern of a producer can hang the page. Closed, step-bounded arithmetic expressions live in the opt-in `./compile` entry, never in `./surface` events. |
| Expiry of a surface or an action, for example an approval that ends at noon | The clock of a device is not proof, so only the service can decide. It gets `action.revision` with each request and refuses an old one with `rejected`. The producer sets `disabled` or removes the button when the time is over. The host calls `close(id)` for a surface that nobody needs. |
| Virtual scrolling | Shipped in v0.5.0 via `createTableWindow` and `VirtualizedTable` in `./react` (up to 300,000 logical rows under unmodified `DEFAULT_LIMITS`). `./dom` remains a non-virtualized reference renderer. |
| A compact frame for protocol 2 | `set` and `append` already remove most of the bytes |
| A producer library, transports, storage adapters | The messages are plain JSON, and `checkpoint()` returns plain JSON |
| More renderers | [The mapping table](RENDERERS.md#native-platform-mapping-guidance) is enough until somebody needs one |

Open an issue with a real case to change this list.
