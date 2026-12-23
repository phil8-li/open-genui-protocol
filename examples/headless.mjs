// A form with an action, without a DOM. Run: node examples/headless.mjs
import { createSurfaceSession } from "../dist/surface.js"

const session = createSurfaceSession({
  onAction: ({ id, name, args }) => {
    console.log(`service: ${name} ${JSON.stringify(args)} (idempotency key ${id})`)
    return { status: "succeeded", message: "Booked" }
  },
})
session.receive({ v: 2, type: "surface.started", data: { surfaceId: "trip", revision: 0, root: { data: { total: 120 }, children: [
  { id: "name", type: "field", label: "Name", required: true },
  { id: "sum", type: "text", text: { $bind: "/total" } },
  { id: "ok", type: "button", text: "Book", action: { name: "book", args: { who: { $input: "name" }, total: { $bind: "/total" } } } },
] } } })
session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "trip", baseRevision: 0, nextRevision: 1, patch: [{ op: "data", path: "/total", value: 118 }] } })
session.receive({ type: "surface.completed", data: { surfaceId: "trip", revision: 1 } })

const view = session.surface("trip")
console.log("without a name:", view.act("ok").problems)
view.setInput("name", "Ada")
view.act("ok")
console.log(view.getChildIds("trip").map((id) => view.getNode(id)).map(({ type, props, input, action }) =>
  `${type}: ${props.label ?? props.text}${input ? ` = ${input.value}` : ""}${action ? ` [${action.state}] ${action.message}` : ""}`).join("\n"))
