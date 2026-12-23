// Copy to the clean consumer directory after installing the packed tarball.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  mountSurface,
  type AssetRef,
  type DomComponent,
  type MountOptions,
  type MountedSurface,
} from "@phil8-li/open-genui-protocol/dom"
import {
  Surface,
  useSurface,
  useSurfaceChildren,
  useSurfaceNode,
  type SurfaceComponentProps,
} from "@phil8-li/open-genui-protocol/react"

type SessionArg = Parameters<typeof mountSurface>[1]
type ViewArg = NonNullable<ReturnType<SessionArg["surface"]>>

const node = Object.freeze({
  id: "title",
  type: "heading",
  props: Object.freeze({ text: "Packed consumer", level: 2 }),
})

const view: ViewArg = {
  id: "s",
  size: 1,
  info: () => Object.freeze({ id: "s", epoch: null, revision: 0, status: "completed", waiting: "no", missing: [] }),
  getNode: (id) => (id === "title" ? node : undefined),
  getChildIds: (id) => (id === "s" ? Object.freeze(["title"]) : Object.freeze([])),
  getParentId: (id) => (id === "title" ? "s" : undefined),
  getNextId: () => undefined,
  getData: () => undefined,
  snapshot: () => ({ id: "s", children: [{ id: "title", type: "heading", text: "Packed consumer", level: 2 }] }),
  inputs: () => Object.freeze([]),
  setInput: () => false,
  clearInput: () => false,
  resolveConflict: () => false,
  act: () => ({ ok: false, code: "no_action", message: "No action." }),
}

const session: SessionArg = {
  receive: () => ({ outcome: "ignored", surfaceId: "s", revision: 0 }),
  surface: (id) => (id === "s" ? view : undefined),
  surfaceIds: () => ["s"],
  subscribe: () => () => {},
  actions: () => [],
  settleAction: () => false,
  retryAction: () => ({ ok: false, code: "unknown_node", message: "Unknown." }),
  checkpoint: () => ({ format: "open-genui-checkpoint", version: 1, surfaces: [], actions: [] }),
  restore: () => ({ ok: true, surfaceIds: [] }),
  hello: () => ({
    protocol: { min: 1, max: 2 },
    catalog: "core",
    components: ["heading@1"],
    limits: {
      maxSurfaces: 64, maxNodes: 10000, maxDepth: 64, maxOps: 256, maxEventBytes: 4194304,
      maxTextLength: 262144, maxDataBytes: 1048576, maxHeldEvents: 64, maxHeldBytes: 4194304,
      maxInputs: 1000, maxActions: 256,
    },
  }),
  close: () => false,
  dispose: () => {},
}

// Exercise DOM types without requiring a browser DOM in Node.
const custom: DomComponent = (ctx) => {
  const el = ctx.document.createElement("div")
  return { element: el, update: () => {} }
}
const opts: MountOptions = {
  components: { badge: custom },
  resolveAsset: (ref: AssetRef) => ref.uri,
}
const _checkMountType: (root: HTMLElement) => MountedSurface = (root) => mountSurface(root, session, "s", opts)
if (typeof _checkMountType !== "function") throw new Error("Missing mountSurface")

// Exercise React exports at runtime via SSR.
if (typeof useSurface !== "function" || typeof useSurfaceNode !== "function" || typeof useSurfaceChildren !== "function") {
  throw new Error("Missing React hooks")
}
const Heading = ({ node: n }: SurfaceComponentProps) => createElement("h2", null, String(n.props.text))
const html = renderToStaticMarkup(createElement(Surface, { session, surfaceId: "s", components: { heading: Heading } }))
if (html !== "<h2>Packed consumer</h2>") throw new Error(`Unexpected SSR output: ${html}`)
