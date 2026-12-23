import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))

test("G16: the observer example in the README runs as written and prints the resync", () => {
  const blocks = [...readFileSync(new URL("../README.md", import.meta.url), "utf8").matchAll(/```js\n([\s\S]*?)```/g)].map(([, code]) => code)
  const example = blocks.find((code) => code.includes("observer.subscribe("))
  assert.ok(example, "The README has no observer example")
  // The package can import itself by name, so the block needs no change.
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", example], { cwd: root, encoding: "utf8" })
  assert.match(output, /^resync: /m)
})
