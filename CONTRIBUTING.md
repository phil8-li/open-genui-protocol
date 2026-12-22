# Contributing to Open GenUI Protocol

[Open an issue](https://github.com/phil8-li/open-genui-protocol/issues) with the smallest synthetic event sequence that reproduces the problem. Include the expected and actual result, Node.js or browser version, and the first revision that diverges. Leave out private user input, tokens and production logs.

## Test a change

Use Git, npm and Node.js 22 or newer (CI uses 24). Read the [handoff](docs/HANDOFF.md) and [architecture](docs/ARCHITECTURE.md) before changing the public API.

```sh
git clone https://github.com/phil8-li/open-genui-protocol.git
cd open-genui-protocol
npm ci
npm run typecheck
npm test
```

- Add a regression test to [test.mjs](test.mjs). For an invalid patch batch, check that the previous state remains intact. For a renderer change, try an unrelated price update while editing a promo code and check the draft, focus and button state.
- `npm test` builds the distribution before running the Node tests. Run `node example.mjs`, review any compiled changes and follow the [clean package test](docs/TESTING.md#distribution-check) for library changes. Do not edit compiled files by hand.
- Keep event validation separate from host authorization. A completed surface can enable a button, but it cannot grant permission to execute an action.

## Edit the project site

Run `node site/serve.mjs` and open the printed URL. Check the checkout interaction with a keyboard, then disable JavaScript and confirm the setup and comparison links still work.

Edit [entity.json](site/entity.json) for public facts, comparison rows or FAQ answers. Keep the last modification dates aligned with substantive changes. Edit the homepage outside the generated JSON-LD markers. Regenerate and check the published text from the repository root:

```sh
node site/aeo-gen.mjs
node site/aeo-gen.mjs --check
node site/aeo-audit.mjs
```

To check served responses too, pass `--base-url` followed by the preview URL, including its project path, to the audit. Include the regenerated files in the same pull request as their source.

## Send a pull request

Describe the user-visible change, link the issue if applicable, and list the checks you ran. Include screenshots for visual changes and a migration example for any change to the public contract. Update the [handoff](docs/HANDOFF.md) for library changes. Preserve the [MIT license](LICENSE) and third-party notices.
