// Runs all nine interface fixtures against dist/surface.js (integration check).
import assert from "node:assert/strict"
import test from "node:test"
import { createSurfaceSession } from "../dist/surface.js"
import { outline } from "../dist/inspect.js"
import { interfaces } from "../fixtures/interfaces.mjs"

test("G11: all nine interface fixtures apply cleanly with zero degraded nodes and exact outlines", () => {
  assert.equal(interfaces.length, 9)
  for (const iface of interfaces) {
    const session = createSurfaceSession({
      onAction: () => ({ status: "succeeded" }),
    })
    for (let i = 0; i < iface.events.length; i++) {
      const res = session.receive(iface.events[i])
      assert.equal(res.outcome, "applied", `${iface.id} event ${i} failed: ${res.code ?? ""} ${res.message ?? ""}`)
      const view = session.surface(iface.id)
      assert.ok(view, `${iface.id} surface should exist after event ${i}`)
      for (const step of iface.steps) {
        if (step.after !== i) continue
        if (step.input) assert.equal(view.setInput(step.input[0], step.input[1]), true, `${iface.id} setInput ${step.input[0]}`)
        if (step.act) {
          const actRes = view.act(step.act)
          assert.equal(actRes.ok, true, `${iface.id} act ${step.act} failed: ${actRes.ok ? "" : actRes.message}`)
        }
      }
    }
    const view = session.surface(iface.id)
    assert.ok(view)
    assert.deepEqual(view.info().missing, [], `${iface.id} missing requirements`)
    // Walk all nodes and assert none degraded.
    const stack = [...view.getChildIds(view.id)]
    while (stack.length) {
      const id = stack.pop()
      const node = view.getNode(id)
      assert.ok(node, `${iface.id} missing node ${id}`)
      assert.equal(node.degraded, undefined, `${iface.id} node ${id} degraded: ${JSON.stringify(node.degraded)}`)
      stack.push(...view.getChildIds(id))
    }
    assert.equal(outline(view), iface.outline, `${iface.id} outline mismatch`)
    session.dispose()
  }
})
