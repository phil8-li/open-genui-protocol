export type SurfaceNode = { id: string; type: string; children?: readonly SurfaceNode[] }
export type SurfaceTree<N extends SurfaceNode> = { id: string; children: readonly N[] }
export type SurfacePatch<N> =
  | { op: "replace"; nodeId: string; node: N }
  | { op: "insert"; parentId: string; index: number; node: N }
  | { op: "remove"; nodeId: string }
export function nodeMap<N extends SurfaceNode>(root: SurfaceTree<N>): Map<string, N> | null {
  const nodes = new Map<string, N>()
  const walk = (children: readonly SurfaceNode[]): boolean =>
    children.every((node) => {
      if (
        !node ||
        typeof node.id !== "string" ||
        (node.children !== undefined && !Array.isArray(node.children)) ||
        node.id === root.id ||
        nodes.has(node.id)
      )
        return false
      nodes.set(node.id, node as N)
      return !node.children || walk(node.children)
    })
  return walk(root.children) ? nodes : null
}

export function patchTree<N extends SurfaceNode>(
  root: SurfaceTree<N>,
  patches: readonly SurfacePatch<N>[],
): SurfaceTree<N> | null {
  if (!Array.isArray(patches)) return null
  const tree = structuredClone(root)
  for (const patch of patches) {
    if (
      !patch ||
      typeof patch !== "object" ||
      (patch.op !== "insert" && patch.op !== "replace" && patch.op !== "remove")
    )
      return null
    const nodes = nodeMap(tree)
    if (!nodes) return null
    if (patch.op === "insert") {
      const parent = patch.parentId === tree.id ? tree : nodes.get(patch.parentId)
      if (
        !parent?.children ||
        !Number.isSafeInteger(patch.index) ||
        patch.index < 0 ||
        patch.index > parent.children.length
      )
        return null
      const children = [...parent.children]
      children.splice(patch.index, 0, structuredClone(patch.node))
      Object.assign(parent, { children })
    } else {
      if (!nodes.has(patch.nodeId) || (patch.op === "replace" && patch.node?.id !== patch.nodeId))
        return null
      const change = (parent: { children?: readonly SurfaceNode[] }): boolean => {
        if (!parent.children) return false
        const index = parent.children.findIndex((node) => node.id === patch.nodeId)
        if (index < 0) return parent.children.some(change)
        const children = [...parent.children]
        if (patch.op === "remove") children.splice(index, 1)
        else children.splice(index, 1, structuredClone(patch.node))
        Object.assign(parent, { children })
        return true
      }
      if (!change(tree)) return null
    }
    if (!nodeMap(tree)) return null
  }
  return tree
}
