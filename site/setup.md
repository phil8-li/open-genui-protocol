# Set up Open GenUI Protocol

Run the checkout example from source (`v0.5.0`). It uses synthetic events and does not need a model, API key, account or live order.

## 1. Check prerequisites

Use Git, npm and Node.js 22 or newer (22, 24 and 26 in CI). Check `git --version`, `node --version` and `npm --version`. Start in a directory where Git can create a new checkout. If you already have a checkout, start at `npm ci` in its root. This command replaces the local dependency directory using the committed lockfile.

## 2. Install as a dependency or build from source

Install `@phil8-li/open-genui-protocol@0.5.0` from its pinned GitHub tarball (not published to the npm registry):

```sh
npm install https://codeload.github.com/phil8-li/open-genui-protocol/tar.gz/1567ba078ae1a91ab4a0504724593d9cfea04b59
```

Or clone, install dev tools, type-check, and run the test suite from source:

```sh
git clone https://github.com/phil8-li/open-genui-protocol.git
cd open-genui-protocol
npm ci
npm run typecheck
npm test
```

Expect a clean type check and zero failing Node tests. The test command builds the TypeScript distribution first. Run `node example.mjs` to print the forecast card. Look for `id: 'card'`, revision 0 and status `completed`. Run `node examples/headless.mjs` for a nested form with an action. The last line is `button: Book [done] Booked`.

## 3. Replay the checkout

Run this from the repository root in a POSIX shell:

```sh
node --input-type=module <<'EOF'
import { replay, renderText } from './dist/index.js'
import { checkoutEvents } from './fixtures/checkout-replay.mjs'
const { snapshots, final } = replay(checkoutEvents)
console.log(snapshots.length, final.status, final.revision, renderText(final))
EOF
```

The output starts with `4 completed 2` and includes a total of $114.50. Completion does not increment the revision. For the browser version, run `node site/serve.mjs`, open the printed URL, press Start sample updates and type in the Promo code field of the Studio headphones checkout. Confirm the code and focus survive. To try the fixture shown above, open the [standalone replay](https://phil8-li.github.io/open-genui-protocol/replay.html). Stop the server with Ctrl+C.

## 4. Handle failures

- If installation fails, check the Node version and access to the npm registry. Keep the lockfile intact and report the first error. Do not skip type checks or tests.
- If a compiled module is missing, run `npm run build` from the repository root and retry the example.
- If an update is stale or invalid, preserve the last accepted state. Obtain the missing events in order or request a fresh snapshot from your host. Do not apply just part of the rejected batch.

Limit frame bytes before parsing JSON. Validate custom node schemas, scope drafts to a session and surface, and authorize each action in the host application. A model cannot grant permission to act.

[API and examples](https://github.com/phil8-li/open-genui-protocol/blob/main/docs/API.md) · [Compatibility](https://github.com/phil8-li/open-genui-protocol/blob/main/docs/COMPATIBILITY.md) · [Testing](https://github.com/phil8-li/open-genui-protocol/blob/main/docs/TESTING.md) · [Comparison](https://phil8-li.github.io/open-genui-protocol/compare/index.md) · [Issues](https://github.com/phil8-li/open-genui-protocol/issues)
