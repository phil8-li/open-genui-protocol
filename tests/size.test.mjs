// What each entry costs a page that loads the files as shipped: the entry and everything it imports, gzipped.
// A budget is the measured size plus 3%. When a needed change passes it, measure again and change the number here in the same commit.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { gzipSync } from "node:zlib"

const budgets = {
  index: 34_548,
  events: 4_022,
  tree: 15_053,
  surface: 44_678,
  compile: 44_509,
  dom: 32_136,
  "dom-core": 16_693,
  theme: 6_767,
  react: 16_252,
  inspect: 6_555,
}
const source = (file) => readFileSync(new URL(`../dist/${file}`, import.meta.url), "utf8")
function graph(file, seen = new Set()) {
  if (seen.has(file)) return seen
  seen.add(file)
  for (const [, next] of source(file).matchAll(/from "\.\/([\w-]+\.js)"/g)) graph(next, seen)
  return seen
}

for (const [entry, budget] of Object.entries(budgets)) {
  test(`size: ./${entry} stays within ${budget} bytes gzip with its imports`, () => {
    const files = [...graph(`${entry}.js`)], bytes = gzipSync(files.map(source).join("")).length
    assert.ok(bytes <= budget, `${bytes} bytes in ${files.join(", ")}`)
  })
}
