# Open GenUI Protocol handoff

The `/events` entry validates envelopes without loading a renderer. The `/tree` entry iteratively indexes typed nodes and applies nested patch batches on a clone with depth, node, patch-count, and schema-hook limits. The default entry (`.`) provides atomic revisioned state reduction (`apply`), snapshot replay (`replay`), host-scoped drafts (`createDraftScope`), keyed DOM reconciliation (`renderKeyed` / `render`), and a plain-text fallback (`renderText`).

## Start here

Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md), and [roadmap](ROADMAP.md). Exercise `patchTree(root, patches)` and `replay(events)` before changing the implementation.

A price changes while a user edits a field. Preserve the local draft and focus. Reject a batch if its last operation targets a missing node.

## Latest verification

- **Verified implementation commit**: `ec38378` (on branch `agent/open-genui-protocol`, based on `6c2abac`)
- **Environment**: Linux x86_64 (Debian), Node.js `v24.23.0`, npm `11.21.3`
- **Commands executed**:
  - `npm run typecheck` — passed (0 errors)
  - `npm test` (`npm run build && node --test test.mjs`) — **18/18 tests passed** (up from 4/4 baseline)
  - `node example.mjs` — prints completed forecast state cleanly (importing `example.mjs` no longer logs)
  - `npm pack --dry-run` — verified 9 files (`LICENSE`, `README.md`, `package.json`, `dist/{events,index,tree}.{js,d.ts}`)
  - Clean-directory tarball install in `/tmp`: packed tarball installed into a fresh directory outside the repo; verified ESM imports of `@phil8-li/open-genui-protocol`, `/events`, and `/tree`, plus `tsc --noEmit --strict` consumer typecheck — passed
  - Fresh `npm run build` matches tracked `dist/` with clean `git status --porcelain -- dist`

## Unverified cases and remaining limitations

- **Real-browser IME composition & caret/selection edge cases**: Keyed DOM reuse, focus retention (`document.activeElement`), and local draft preservation are verified in Node using a browser-accurate synthetic DOM (`test.mjs`). Live CJK/accented IME composition mid-update across Chromium/WebKit/Gecko has not been run in a headless or real browser here; exercise [replay.html](../replay.html) interactively in target browsers before major renderer changes.
- **Assistive-technology announcement**: The failure banner sets `role="alert"`, verified structurally in tests, but screen-reader announcement behavior (VoiceOver/NVDA/JAWS) was not verified on real assistive technology.
- **Transport pre-parse byte cap**: `parseSurfaceEvent` and `apply` accept `wireBytes` and check it before parsing or mutation, but hosts are still responsible for bounding raw transport frames before calling `JSON.parse`.

## Related library

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Frame replay and surface revisions are independent ordering rules.
