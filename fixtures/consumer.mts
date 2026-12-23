// Copy to the clean consumer directory after installing the packed tarball.
import { apply, createSelector, createHistoryBuffer, createTreeSession, type Item, type RenderKeyedOptions } from "@phil8-li/open-genui-protocol"
import { encodeSurfaceEventBatch, decodeSurfaceEventBatch, type SurfaceEvent } from "@phil8-li/open-genui-protocol/events"
import { nodeMap, patchTree, type SurfaceTree, type SurfaceNode } from "@phil8-li/open-genui-protocol/tree"

const start: SurfaceEvent = {
  type: "surface.started",
  data: { surfaceId: "s", revision: 0, root: { children: [{ id: "a", type: "text", text: "hello" }] } },
}
const state = apply(undefined, decodeSurfaceEventBatch(encodeSurfaceEventBatch([start])!)![0])
const history = createHistoryBuffer({ maxSnapshots: 4 })
history.push(state)
history.push(structuredClone(state))
if (history.size !== 1) throw new Error("Duplicate history entry")
const options: RenderKeyedOptions = { actionKeys: new Set<string>() }
if (options.actionKeys?.size !== 0) throw new Error("Unexpected action")
const item: Item | undefined = createSelector((state) => state.items[0], ["a"])(history.current()!)
if (!item || item.type !== "text" || item.text !== "hello") throw new Error("Bad replay")

type Node = SurfaceNode & { text: string }
const root: SurfaceTree<Node> = { id: "r", children: [{ id: "a", type: "text", text: "hello" }] }
const session = createTreeSession(root)!
const next = session.apply([{ op: "replace", nodeId: "a", node: { ...root.children[0], text: "updated" } }])!
if (nodeMap(patchTree(next, [])!)?.get("a")?.text !== "updated") throw new Error("Bad patch")
