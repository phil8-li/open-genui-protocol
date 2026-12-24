# Maintenance handoff

For the next maintainer. How to work on the code is in [AGENTS.md](../AGENTS.md), why it is built this way in [ARCHITECTURE.md](ARCHITECTURE.md), and what is open in [ROADMAP.md](ROADMAP.md).

## State

Version 0.2.1 has two generations in one package:

- **Protocol 1**: `.`, `./events` and `./tree`, from 0.1.0. They get corrections and no new features. Do not remove them. Consumers pin commits, so nobody can count them.
- **Protocol 2**: `./surface`, `./dom`, `./react` and `./inspect`. New work goes here.

## Checked for 0.2.0

- Clean clones on Node.js 22.24.0, 24.24.0 and 26.8.2, with all tests, the packed archive and the site checks.
- The 74 tests, both browser scripts and the consumer of 0.1.0 pass with the new `dist/`.
- 100,000 random operations against a simple tree for each of the two trees, 3,000 streams in random order, and 600 seconds in real time: 0 wrong states.
- Old, new and old version on 1,000 surfaces and on 1,000 stored states: no difference.

## Checked for 0.2.1

- `action.last`, every order of results, late answers of earlier attempts, and two pages with one id: a random test against a simple list, and 24 breaks of one line each that the tests notice.
- Checkpoints from 0.2.0 to this version and back, with the real files of both.
- The answer at each control in Chromium: one text change in one `role="status"` element, and the description of the control.

## Not checked, or not good enough

- Everything that [COMPATIBILITY.md](COMPATIBILITY.md) marks as not tested. First of all: Safari, Firefox, a system input method and a screen reader.
- `npm audit` did not run. Run it once.
- Three size targets and one memory target are missed. [The values](PERFORMANCE.md#size)
- The wall-clock values were measured on a busy machine.

## Limits that come from the protocol

These are not defects in the code, and a correction needs a new version of the protocol.

- Without an `epoch`, a late copy of the first event cannot be told from a restart while a snapshot is wanted.
- Epochs have no order. The starts of two runs must arrive in order.
- A lost last event leaves no gap. The producer has to send the end again after a reconnect.
- After a restore, an action with a `key` and without stored arguments needs its result or a new `key`.

## Services

| What | Where |
| --- | --- |
| Tests | [test.yml](../.github/workflows/test.yml): Node.js 22, 24 and 26, and one job with Chrome |
| Pages | [pages.yml](../.github/workflows/pages.yml): checks each pull request, publishes only from `main` |
| Published files | The list in [stage.mjs](../site/stage.mjs). A new module that a page imports must be added there. |
| Design values of the site | [DESIGN.md](../DESIGN.md) must equal [styles.css](../site/styles.css). The static check compares them. |

`node site/serve.mjs` shows the site under its project path. It reads the files once at the start, so restart it after a change. `--port` chooses another port. `node site/stage.mjs <directory>` writes the files that Pages publishes; the directory must be empty or an earlier result.
