import { GENUI_STREAM_MAX_PATCHES } from "./events.ts"

export const GENUI_TREE_MAX_DEPTH = 64
export const GENUI_TREE_MAX_NODES = 10_000

export type SurfaceNode = { id: string; type: string; children?: readonly SurfaceNode[] }
export type SurfaceTree<N extends SurfaceNode> = { id: string; children: readonly N[] }
export type SurfacePatch<N> =
  | { op: "replace"; nodeId: string; node: N }
  | { op: "insert"; parentId: string; index: number; node: N }
  | { op: "remove"; nodeId: string }

export type TreePatch<N> = SurfacePatch<N>

export type TreeOptions<N extends SurfaceNode = SurfaceNode> = Readonly<{
  maxDepth?: number
  maxNodes?: number
  validateNode?: (node: N) => boolean
}>

export type PatchTreeOptions<N extends SurfaceNode = SurfaceNode> = TreeOptions<N> &
  Readonly<{
    maxPatches?: number
  }>

type ResolvedTreeOptions<N extends SurfaceNode> = {
  maxDepth: number
  maxNodes: number
  maxPatches: number
  validateNode?: (node: N) => boolean
}

type ParentRef<N extends SurfaceNode> = {
  parent: SurfaceTree<N> | N
  index: number
}

type TreeIndex<N extends SurfaceNode> = {
  nodes: Map<string, N>
  parents: Map<string, ParentRef<N>>
  depths: Map<string, number>
}

function resolveOptions<N extends SurfaceNode>(
  options?: PatchTreeOptions<N>,
): ResolvedTreeOptions<N> | null {
  const maxDepth = options?.maxDepth ?? GENUI_TREE_MAX_DEPTH
  const maxNodes = options?.maxNodes ?? GENUI_TREE_MAX_NODES
  const maxPatches = options?.maxPatches ?? GENUI_STREAM_MAX_PATCHES
  const validateNode = options?.validateNode
  if (
    !Number.isSafeInteger(maxDepth) ||
    maxDepth < 1 ||
    !Number.isSafeInteger(maxNodes) ||
    maxNodes < 0 ||
    !Number.isSafeInteger(maxPatches) ||
    maxPatches < 0 ||
    (validateNode !== undefined && typeof validateNode !== "function")
  ) {
    return null
  }
  return { maxDepth, maxNodes, maxPatches, validateNode }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function isValidRoot<N extends SurfaceNode>(root: unknown): root is SurfaceTree<N> {
  if (!isRecord(root)) return false
  return typeof root.id === "string" && root.id.length > 0 && Array.isArray(root.children)
}

function validateSubtree<N extends SurfaceNode>(
  node: unknown,
  rootId: string,
  startDepth: number,
  options: ResolvedTreeOptions<N>,
  existingNodes: Map<string, N>,
  removableIds: Set<string>,
): { nodes: Map<string, N>; depths: Map<string, number> } | null {
  const added = new Map<string, N>()
  const addedDepths = new Map<string, number>()
  const stack: Array<{ node: unknown; depth: number }> = [{ node, depth: startDepth }]
  const baseCount = existingNodes.size - removableIds.size

  while (stack.length > 0) {
    const current = stack.pop()!
    if (current.depth > options.maxDepth) return null
    if (!isRecord(current.node)) return null
    const candidate = current.node as unknown as N
    if (
      typeof candidate.id !== "string" ||
      candidate.id.length === 0 ||
      typeof candidate.type !== "string" ||
      candidate.type.length === 0 ||
      (candidate.children !== undefined && !Array.isArray(candidate.children)) ||
      candidate.id === rootId ||
      added.has(candidate.id) ||
      (existingNodes.has(candidate.id) && !removableIds.has(candidate.id))
    ) {
      return null
    }
    if (baseCount + added.size + 1 > options.maxNodes) return null
    if (options.validateNode && !options.validateNode(candidate)) return null

    added.set(candidate.id, candidate)
    addedDepths.set(candidate.id, current.depth)

    if (candidate.children) {
      for (let i = candidate.children.length - 1; i >= 0; i -= 1) {
        stack.push({ node: candidate.children[i], depth: current.depth + 1 })
      }
    }
  }

  return { nodes: added, depths: addedDepths }
}

function indexTree<N extends SurfaceNode>(
  root: SurfaceTree<N>,
  options: ResolvedTreeOptions<N>,
): TreeIndex<N> | null {
  if (!isValidRoot<N>(root)) return null

  const nodes = new Map<string, N>()
  const parents = new Map<string, ParentRef<N>>()
  const depths = new Map<string, number>()
  const stack: Array<{ parent: SurfaceTree<N> | N; children: readonly unknown[]; depth: number }> =
    [{ parent: root, children: root.children, depth: 1 }]

  while (stack.length > 0) {
    const frame = stack.pop()!
    for (let i = 0; i < frame.children.length; i += 1) {
      const raw = frame.children[i]
      if (frame.depth > options.maxDepth) return null
      if (!isRecord(raw)) return null
      const node = raw as unknown as N
      if (
        typeof node.id !== "string" ||
        node.id.length === 0 ||
        typeof node.type !== "string" ||
        node.type.length === 0 ||
        (node.children !== undefined && !Array.isArray(node.children)) ||
        node.id === root.id ||
        nodes.has(node.id)
      ) {
        return null
      }
      if (nodes.size + 1 > options.maxNodes) return null
      if (options.validateNode && !options.validateNode(node)) return null

      nodes.set(node.id, node)
      parents.set(node.id, { parent: frame.parent, index: i })
      depths.set(node.id, frame.depth)

      if (node.children && node.children.length > 0) {
        stack.push({ parent: node, children: node.children, depth: frame.depth + 1 })
      }
    }
  }

  return { nodes, parents, depths }
}

function collectSubtreeIds<N extends SurfaceNode>(node: N): Set<string> {
  const ids = new Set<string>()
  const stack: SurfaceNode[] = [node]
  while (stack.length > 0) {
    const current = stack.pop()!
    ids.add(current.id)
    if (current.children) {
      for (let i = 0; i < current.children.length; i += 1) {
        stack.push(current.children[i])
      }
    }
  }
  return ids
}

function registerClonedSubtree<N extends SurfaceNode>(
  node: N,
  parent: SurfaceTree<N> | N,
  index: number,
  startDepth: number,
  treeIndex: TreeIndex<N>,
): void {
  const stack: Array<{ node: N; parent: SurfaceTree<N> | N; index: number; depth: number }> = [
    { node, parent, index, depth: startDepth },
  ]
  while (stack.length > 0) {
    const frame = stack.pop()!
    treeIndex.nodes.set(frame.node.id, frame.node)
    treeIndex.parents.set(frame.node.id, { parent: frame.parent, index: frame.index })
    treeIndex.depths.set(frame.node.id, frame.depth)
    if (frame.node.children) {
      for (let i = frame.node.children.length - 1; i >= 0; i -= 1) {
        stack.push({
          node: frame.node.children[i] as N,
          parent: frame.node,
          index: i,
          depth: frame.depth + 1,
        })
      }
    }
  }
}

function reindexSiblings<N extends SurfaceNode>(
  parent: SurfaceTree<N> | N,
  children: readonly SurfaceNode[],
  fromIndex: number,
  parents: Map<string, ParentRef<N>>,
): void {
  for (let i = fromIndex; i < children.length; i += 1) {
    parents.set(children[i].id, { parent, index: i })
  }
}

export function nodeMap<N extends SurfaceNode>(
  root: SurfaceTree<N>,
  options?: TreeOptions<N>,
): Map<string, N> | null {
  try {
    const resolved = resolveOptions(options)
    if (!resolved) return null
    const indexed = indexTree(root, resolved)
    return indexed ? indexed.nodes : null
  } catch {
    return null
  }
}

export function patchTree<N extends SurfaceNode>(
  root: SurfaceTree<N>,
  patches: readonly SurfacePatch<N>[],
  options?: PatchTreeOptions<N>,
): SurfaceTree<N> | null {
  try {
    const resolved = resolveOptions(options)
    if (!resolved) return null
    if (!Array.isArray(patches) || patches.length > resolved.maxPatches) return null
    if (!indexTree(root, resolved)) return null

    const tree = structuredClone(root)
    const treeIndex = indexTree(tree, resolved)
    if (!treeIndex) return null

    const emptySet = new Set<string>()
    for (const patch of patches) {
      if (
        !isRecord(patch) ||
        (patch.op !== "insert" && patch.op !== "replace" && patch.op !== "remove")
      ) {
        return null
      }

      if (patch.op === "insert") {
        if (typeof patch.parentId !== "string" || patch.parentId.length === 0) return null
        const parent = patch.parentId === tree.id ? tree : treeIndex.nodes.get(patch.parentId)
        const parentDepth =
          patch.parentId === tree.id ? 0 : treeIndex.depths.get(patch.parentId)
        if (
          !parent ||
          parentDepth === undefined ||
          !Array.isArray(parent.children) ||
          typeof patch.index !== "number" ||
          !Number.isSafeInteger(patch.index) ||
          patch.index < 0 ||
          patch.index > parent.children.length
        ) {
          return null
        }

        if (
          !validateSubtree(
            patch.node,
            tree.id,
            parentDepth + 1,
            resolved,
            treeIndex.nodes,
            emptySet,
          )
        ) {
          return null
        }

        const clonedNode = structuredClone(patch.node) as N
        const children = [...parent.children]
        children.splice(patch.index, 0, clonedNode)
        Object.assign(parent, { children })
        registerClonedSubtree(clonedNode, parent, patch.index, parentDepth + 1, treeIndex)
        reindexSiblings(parent, children, patch.index + 1, treeIndex.parents)
      } else {
        if (typeof patch.nodeId !== "string" || patch.nodeId.length === 0) return null
        const existingNode = treeIndex.nodes.get(patch.nodeId)
        const entry = treeIndex.parents.get(patch.nodeId)
        const nodeDepth = treeIndex.depths.get(patch.nodeId)
        if (!existingNode || !entry || nodeDepth === undefined || !Array.isArray(entry.parent.children)) {
          return null
        }

        const oldIds = collectSubtreeIds(existingNode)
        if (patch.op === "remove") {
          const children = [...entry.parent.children]
          children.splice(entry.index, 1)
          Object.assign(entry.parent, { children })
          for (const id of oldIds) {
            treeIndex.nodes.delete(id)
            treeIndex.parents.delete(id)
            treeIndex.depths.delete(id)
          }
          reindexSiblings(entry.parent, children, entry.index, treeIndex.parents)
        } else {
          if (!isRecord(patch.node) || patch.node.id !== patch.nodeId) return null
          if (
            !validateSubtree(
              patch.node,
              tree.id,
              nodeDepth,
              resolved,
              treeIndex.nodes,
              oldIds,
            )
          ) {
            return null
          }

          const clonedNode = structuredClone(patch.node) as N
          const children = [...entry.parent.children]
          children.splice(entry.index, 1, clonedNode)
          Object.assign(entry.parent, { children })
          for (const id of oldIds) {
            treeIndex.nodes.delete(id)
            treeIndex.parents.delete(id)
            treeIndex.depths.delete(id)
          }
          registerClonedSubtree(clonedNode, entry.parent, entry.index, nodeDepth, treeIndex)
        }
      }
    }

    // Revalidate the entire final cloned tree (including mutated parents) so
    // patchTree never returns a tree for which nodeMap(result, options) is null.
    if (!indexTree(tree, resolved)) return null

    return tree
  } catch {
    return null
  }
}
