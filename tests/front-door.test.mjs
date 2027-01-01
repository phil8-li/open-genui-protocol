// Verifies README.md's install command, first runnable JS example, version, public entry points,
// and exported TypeScript symbols against the pinned commit. Byte-identical dist/ parity is gated
// behind --strict-dist / FRONT_DOOR_STRICT_DIST=1 for release verification.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import test from "node:test"
import { hasCommit, parseReadmeFrontDoor, runFrontDoorCheck } from "./front-door.mjs"

const rootDir = resolve(new URL("..", import.meta.url).pathname.replaceAll("%20", " "))
const readmeText = readFileSync(join(rootDir, "README.md"), "utf8")
const parsed = parseReadmeFrontDoor(readmeText)

function ensureCommit(t, ref) {
  const resolved = hasCommit(rootDir, ref)
  if (resolved) return true
  if (process.env.CI) assert.fail(`Required Git commit ${ref} is not available in CI checkout`)
  t.skip("no Git history")
  return false
}

test("README front-door install, card.mjs example, version, entry points, and exported symbols match pinned commit", (t) => {
  if (!ensureCommit(t, parsed.commit)) return
  const res = runFrontDoorCheck({ rootDir, readmeText })
  assert.equal(res.entryCount, parsed.entryPoints.length)
  assert.ok(res.cardBytes > 0)
})

test("front-door check fails when a README entry point is missing from the pinned commit", (t) => {
  if (!ensureCommit(t, "HEAD")) return
  const augmented = readmeText.replace(
    "## Public entry points\n\n| Entry point | Use it for |\n| --- | --- |",
    "## Public entry points\n\n| Entry point | Use it for |\n| --- | --- |\n| `@phil8-li/open-genui-protocol/nonexistent` | Missing entry check |",
  )
  assert.throws(
    () => runFrontDoorCheck({ rootDir, readmeText: augmented, commitOverride: "HEAD", strictDist: false }),
    /missing README entry points.*nonexistent/,
  )
})

test("front-door strict-dist check fails when pinned commit has stale dist/ compared to HEAD", (t) => {
  const olderSameExports = "b29bf9fc256c16516ba92227a058cb0e94cea38c"
  if (!ensureCommit(t, olderSameExports)) return
  assert.throws(
    () => runFrontDoorCheck({ rootDir, readmeText, commitOverride: olderSameExports, strictDist: true }),
    /stale dist\/|has version|missing/,
  )
})
