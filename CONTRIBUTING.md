# Contributing to Open GenUI Protocol

[Open an issue](https://github.com/phil8-li/open-genui-protocol/issues) with the smallest synthetic event sequence that shows the problem. Say what you expected and what happened, and name the Node.js or browser version. A recording of `./inspect` is ideal: it is [redacted by default](docs/DEBUGGING.md#redaction-and-privacy). Leave out user input, tokens and production logs.

## Test a change

Use Git, npm and Node.js 22 or newer. CI uses 22, 24 and 26. Read the [architecture](docs/ARCHITECTURE.md) before you change the public API.

```sh
git clone https://github.com/phil8-li/open-genui-protocol.git
cd open-genui-protocol
npm ci
npm run typecheck
npm test
```

1. Write the test first. [Which file tests what](docs/TESTING.md#which-file-tests-what)
2. For a change of a renderer, run `npm run test:integration` too. For a change of `package.json`, run `npm run test:compatibility`.
3. `npm test` builds `dist/`. Commit it with the source. Do not edit it by hand.
4. For something that a user can see, add a line to the [changelog](CHANGELOG.md) and correct the page that describes it. The tests run every code sample of the documentation.

A completed surface can enable a button. It cannot give permission. Keep validation and authorization apart.

## Edit the project site

Run `node site/serve.mjs` and open the printed address. Use the checkout with a keyboard, then turn JavaScript off and check that the links to the setup and the comparison still work.

Edit [entity.json](site/entity.json) for public facts, comparison rows and answers, and set the dates of the pages that change. Edit the home page outside the generated JSON-LD markers. Then regenerate and check:

```sh
node site/aeo-gen.mjs
node site/aeo-gen.mjs --check
node site/aeo-audit.mjs
```

To check the served pages too, pass `--base-url` and the printed address to the audit. Commit the generated files with their source.

## Send a pull request

Say what a user notices, link the issue, and list the checks that you ran. Add pictures for a visual change, and an example in the [migration guide](docs/MIGRATION.md) for a change of the public contract. Keep the [MIT license](LICENSE) and the notices of others.
