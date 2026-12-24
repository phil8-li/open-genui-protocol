# Product requirements

An interface that a producer describes must stay usable while it changes. The [roadmap](ROADMAP.md) says what is open.

| Requirement | Accepted when | Where |
| --- | --- | --- |
| Declarative | A message has components, properties, data, actions and fallbacks, and no code | [PROTOCOL.md](PROTOCOL.md) |
| Compatible | A consumer shows the known part of a newer message, and code for 0.1.0 runs unchanged | [COMPATIBILITY.md](COMPATIBILITY.md) |
| Incremental | A small change does not rebuild the tree. 10 ms or less at p95 for one legal event in a list of 10,000 | [PERFORMANCE.md](PERFORMANCE.md) |
| Consistent | 100,000 random operations equal a simple reference tree. A failed event changes nothing. | [TESTING.md](TESTING.md) |
| Input is safe | Text, focus, selection, composition, scroll and open sections stay in all tested combinations | [RENDERERS.md](RENDERERS.md#lifecycle-and-guarantees) |
| Actions are safe | A double click, a reconnect or a reload does not start the same action twice while the action list lives | [PROTOCOL.md](PROTOCOL.md#actions) |
| Independent | No runtime dependency, no network, no storage, no telemetry | [ARCHITECTURE.md](ARCHITECTURE.md#who-owns-what) |

The example that everything started from: a price changes while a user edits a field. The draft and the focus stay. A batch whose last operation names a missing node is refused whole.
