// What one opening of a surface leaves for the next one with the same ids. tests/surface-browser.mjs repeats the parts that need a real focus or a
// real composition.
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Surface } from "../dist/react.js"
import { open, stream } from "./surface-fixtures.mjs"

const field = (id, more = {}) => ({ id, type: "field", label: id, ...more })

// ---------------------------------------------------------------------------------------------------------------------- ./react

/** What `Surface` returns, and its HTML. React keeps the state of the components as long as the key stays. */
function drawn(session, surfaceId = "s") {
  let result
  const components = { field: ({ node }) => createElement("input", { readOnly: true, value: String(node.input?.value ?? "") }) }
  const Probe = () => { result = Surface({ session, surfaceId, components }); return result }
  const html = renderToStaticMarkup(createElement(Probe))
  return { key: result?.key ?? null, html }
}

test("React: a surface has one key from its start to its close, through updates, snapshots and new runs", () => {
  const a = stream("s", "a"), { session } = open([field("f")], {}, {}, a), first = drawn(session)
  assert.notEqual(first.key, null)
  assert.equal(first.html, '<input readOnly="" value=""/>', "The key adds no element")
  session.surface("s").setInput("f", "Kyoto")
  for (const event of [a.update(0, { op: "set", nodeId: "f", props: { label: "City" } }), a.start([field("f")], {}, 5), a.complete(5), stream("s", "b").start([field("f")])]) {
    assert.equal(session.receive(event).outcome, "applied")
    assert.deepEqual(drawn(session), { key: first.key, html: '<input readOnly="" value="Kyoto"/>' }, event.type)
  }
})

test("React: a surface that opens again, another surface and another session have another key", () => {
  const { session } = open([field("f")], {}, {}, stream("s", "a")), keys = [drawn(session).key]
  session.surface("s").setInput("f", "Kyoto")
  for (const epoch of ["b", "c"]) {
    session.close("s")
    assert.deepEqual(drawn(session), { key: null, html: "" })
    session.receive(stream("s", epoch).start([field("f")]))
    assert.equal(drawn(session).html, '<input readOnly="" value=""/>')
    keys.push(drawn(session).key)
  }
  session.receive(stream("other", "a").start([field("f")]))
  keys.push(drawn(session, "other").key, drawn(open([field("f")], {}, {}, stream("s", "a")).session).key)
  assert.equal(new Set(keys).size, 5)
})
