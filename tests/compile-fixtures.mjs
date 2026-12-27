// Shared by the compiler tests: a document in pieces, a session that receives it, and everything that a reader can see.
import assert from "node:assert/strict"
import { createStreamCompiler } from "../dist/compile.js"
import { createSurfaceSession } from "../dist/surface.js"

export const split = (source, size) => Array.from({ length: Math.ceil(source.length / size) }, (_, i) => source.slice(i * size, (i + 1) * size))
/** Every node in document order, with its parent. */
export function nodesOf(view) {
  const found = [], visit = (id, parent) => { found.push({ parent, ...view.getNode(id) }); view.getChildIds(id).forEach((kid) => visit(kid, id)) }
  if (view) view.getChildIds(view.id).forEach((id) => visit(id, view.id))
  return found
}
export const find = (view, type, nth = 0) => nodesOf(view).filter((node) => node.type === type)[nth]
/** A compiler that is connected to a new session. */
export function connect(options = {}, sessionOptions = {}, pipeOptions) {
  const calls = [], changes = [], session = createSurfaceSession({ onAction: (request) => { calls.push(request) }, ...sessionOptions }), compiler = createStreamCompiler(options)
  session.subscribe((change) => changes.push(change))
  const stop = compiler.pipe(session, pipeOptions)
  return { session, compiler, calls, changes, stop, get view() { return session.surface(compiler.surfaceId) } }
}
export function compileAll(chunks, options, sessionOptions) {
  const run = connect(options, sessionOptions)
  for (const chunk of chunks) run.compiler.write(chunk)
  run.compiler.end()
  return run
}
/** What tests compare: nodes, state and diagnostics. */
export const result = ({ view, session, compiler }) => ({ nodes: nodesOf(view), state: session.getState(compiler.surfaceId), status: view.info().status, diagnostics: compiler.diagnostics() })
export function sameForAnySplit(source, options, sizes = [1, 2, 3, 5, 7, 16, 64]) {
  const whole = result(compileAll([source], options))
  for (const size of sizes) assert.deepEqual(result(compileAll(split(source, size), options)), whole, `chunks of ${size}`)
  return whole
}

export const document = `<state people={4} price={12.5} total={people * price} open={false} view="all" />

# Bake sale

We need **\${money(total)}** to cover the table, or \${ people }x\${price} each.
Second line with <b>bold</b>, a < b, x<y and \\\${literal} — <https://example.com>.${"  "}
Hard break. Emoji 🍪 stay whole.

- one
- two
  nested \${people}

- three

1. first
2) second

> A quote

\`\`\`\`ts
if (a < b) { x("<card>", \`\${y}\`) }
  \`\`\` not the end
\`\`\`\`

| City | Temp | Note |
| :--- | ---: | --- |
| Seattle | 52 | rain \\| wind |
| Portland | \${people + 50} | **dry** |

| no table here
just prose | with pipes

:::state
winner: "a"
label: Bake sale
double: total * 2,
:::

<card title="Plan" id="plan">
  <!-- a comment -->
  <slider label="People" bind="people" min={1} max={12} />
  <row>
    <metric label="Total" value={total} unit="USD" />
    <metric label="Each \${price}" value={price} unit="USD">
    <badge tone="info">\${view}</badge>
  </row>
  Prose in the card with <span>marks</span>.
  <button onPress={[$inc("people", 1, { max: 12 }), $set("open", true)]}>Add a person</button>
  <button action="reserve" args={{ people: people, note: "x", list: [people, 1] }}>Reserve &amp; pay</button>
  <text>{people} people {unknownName} {" "} {"!"}</text>
  <checkbox bind="open">I agree</checkbox>
  <notice visible={open && people > 4}>Only when open</notice>
</card>

<tabs bind="view">
  <tab label="All" value="all">First</tab>
  <tab label="Mine" value="mine">
    ## Inside
    <table label="Rows" rows={[{ item: "Flour", grams: people * 100 }, { item: "Salt", grams: 8 }]} />
  </tab>
</tabs>
<diagram label="Dial" kind="shapes"><circle x={10} y="20" r={people} /><line x="1" y="2" x2="3" y2="4" /></diagram>
<diagram label="Bars" values={{ a: people, b: 2 }} kind="bar" />
<sandbox label="Free"><b style="color:red">Hi</b></sandbox>
<markdown>
  - in
    - deeper
  \`\`\`
  <not a tag>
  \`\`\`
</markdown>
<widget foo="1">inner <gizmo/></widget>
<script>alert("</card>")</script>
{/* a comment */}
Last words`
