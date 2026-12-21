# Verification

Run from the repository root with Node.js 24 (minimum supported engine: Node.js 22). See [setup instructions](../README.md) for prerequisites.

```sh
npm ci
npm run typecheck
npm test
node example.mjs
```

## Acceptance scenario

A price changes while a user edits a field. Preserve the local draft and focus. Reject a batch if its last operation targets a missing node.

Validate event size and revision before mutation. Reject duplicate IDs, out-of-range inserts and replacement ID changes. Check that failed patches do not mutate the root.

## Distribution check

Run `npm pack --dry-run`, inspect the file list, then pack and install the tarball in a clean temporary directory outside this checkout:

```sh
npm pack --dry-run
TARBALL="$(npm pack --silent)"
TMP_DIR="$(mktemp -d)"
(
  cd "$TMP_DIR"
  npm init -y >/dev/null
  npm install "$OLDPWD/$TARBALL"
  node --input-type=module -e '
    import assert from "node:assert/strict"
    import { apply, renderText, replay } from "@phil8-li/open-genui-protocol"
    import { parseSurfaceEvent } from "@phil8-li/open-genui-protocol/events"
    import { patchTree } from "@phil8-li/open-genui-protocol/tree"
    const root = { id: "root", children: [{ id: "g", type: "group", children: [] }] }
    const next = patchTree(root, [{ op: "insert", parentId: "g", index: 0, node: { id: "leaf", type: "text" } }])
    assert.equal(next?.children[0].children[0].id, "leaf")
    assert.equal(root.children[0].children.length, 0)
    assert.ok(parseSurfaceEvent({ type: "surface.completed", data: { surfaceId: "s1", revision: 0 } }))
    assert.equal(typeof apply, "function")
    assert.equal(typeof renderText, "function")
    assert.equal(typeof replay, "function")
  '
)
rm -rf "$TMP_DIR" "$TARBALL"
```

Compare a fresh build to the tracked `dist/` files (`npm run build && test -z "$(git status --porcelain -- dist)"`). Record any unverified interactive checks (such as real-browser IME composition or assistive-technology screen-reader announcements) separately in [HANDOFF.md](HANDOFF.md).
