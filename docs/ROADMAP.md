# Roadmap

Version 0.2 closes the first list of requirements, except for the size targets and the checks that need a device or a person. The [changelog](../CHANGELOG.md) has what is done.

## Open

1. Check `./dom` in Safari and Firefox, on a phone, with a system input method, and with a screen reader. The [replay page](../replay.html) and the [inspector](../inspector.html) are made for this.
2. Repeat the wall-clock measurements on a quiet machine, and measure one slow device.
3. Make `./surface` and `./dom` smaller. They have 32.4 KB and 15.3 KB as shipped, and the targets were 18 KB and 14 KB. A split of the checkpoint into its own entry is the first idea to measure.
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
