// Copy to the clean consumer directory after installing the packed tarball. The headless session, the inspector and the tree types, without React.
import { createTreeSession, type LiveTreeSession, type TreeChanges, type TreeOperation } from "@phil8-li/open-genui-protocol"
import { createInspector, createRecorder, outline, replayInto } from "@phil8-li/open-genui-protocol/inspect"
import {
  createSurfaceSession,
  readProtocolEvent,
  toFlatState,
  type ActionRequest,
  type SurfaceSession,
} from "@phil8-li/open-genui-protocol/surface"
import type { SurfaceNode } from "@phil8-li/open-genui-protocol/tree"

type Node = SurfaceNode & { text?: string; tone?: string; children?: readonly Node[] }

const sent: ActionRequest[] = [], inspector = createInspector(), recorder = createRecorder({ redact: false })
const session: SurfaceSession = createSurfaceSession({
  onAction: (action, { signal }) => {
    if (signal.aborted) return
    sent.push(action)
    return { status: "succeeded" }
  },
  onTrace: inspector.onTrace,
})
const events: readonly string[] = [
  { v: 2, type: "surface.started", data: { surfaceId: "trip", revision: 0, root: { children: [
    { id: "name", type: "field", label: "Name", required: true },
    { id: "ok", type: "button", text: "Book", action: { name: "book", args: { who: { $input: "name" } } } },
  ] } } },
  { type: "surface.completed", data: { surfaceId: "trip", revision: 0 } },
].map((event) => JSON.stringify(event))
for (const event of events) {
  recorder.record(event)
  if (!readProtocolEvent(event).ok || session.receive(event).outcome !== "applied") throw new Error("Expected a readable event")
}
const view = session.surface("trip")
if (!view || view.act("ok").ok || !view.setInput("name", "Ada") || !view.act("ok").ok) throw new Error("Expected one action after the name")
if (sent.length !== 1 || sent[0].args.who !== "Ada") throw new Error("Unexpected arguments")

const later = createSurfaceSession(), restored = later.restore(JSON.parse(JSON.stringify(session.checkpoint())))
if (!restored.ok || later.surface("trip")?.getNode("name")?.input?.value !== "Ada") throw new Error("The checkpoint lost the user's value")
const copy = createSurfaceSession()
if (replayInto(copy, recorder.recording()).length !== events.length || !outline(copy.surface("trip")!).includes("#ok")) throw new Error("The recording did not replay")
if (toFlatState(view).state.items.length !== 2 || inspector.entries({ kind: "event" }).length !== events.length) throw new Error("Unexpected state or trace")

const operations: readonly TreeOperation<Node>[] = [{ op: "set", nodeId: "a", props: { tone: "info" } }, { op: "move", nodeId: "a", parentId: "g" }]
const tree: LiveTreeSession<Node> | null = createTreeSession<Node>({ id: "root", children: [{ id: "a", type: "text", text: "one" }, { id: "g", type: "group", children: [] }] })
if (!tree?.apply(operations)) throw new Error("Expected the tree operations to apply")
const changes: TreeChanges | null = tree.changes()
if (changes?.placed.join() !== "a") throw new Error("Expected one placed node")
