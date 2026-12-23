# Roadmap

Version 0.2.0 closes the first list of requirements, except for the size targets and the checks that need a device or a person. The [changelog](../CHANGELOG.md) has what is done.

## Open

1. Check `./dom` in Safari and Firefox, on a phone, with a system input method, and with a screen reader. The [replay page](../replay.html) and the [inspector](../inspector.html) are made for this.
2. Repeat the wall-clock measurements on a quiet machine, and measure one slow device.
3. Make `./surface` smaller. It has 31.5 KB as shipped, and the target was 18 KB. A split of the checkpoint into its own entry is the first idea to measure.
4. Run React 18 in a browser.

## Left out on purpose

| What | Why |
| --- | --- |
| Merging of concurrent edits, undo scopes, change proposals | No case here needs more than a conflict on one value |
| Templates that repeat a part of the tree | `table` with rows covers the cases that we have |
| Regular expressions and formulas | A pattern of a producer can hang the page |
| Virtual scrolling | A custom component of the host can do it |
| A compact frame for protocol 2 | `set` and `append` already remove most of the bytes |
| A producer library, transports, storage adapters | The messages are plain JSON, and `checkpoint()` returns plain JSON |
| More renderers | [The mapping table](RENDERERS.md#native-platform-mapping-guidance) is enough until somebody needs one |

Open an issue with a real case to change this list.
