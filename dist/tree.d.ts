import { type Transition } from "./events.ts";
export declare const GENUI_TREE_MAX_DEPTH = 64;
export declare const GENUI_TREE_MAX_NODES = 10000;
export type SurfaceNode = {
    id: string;
    type: string;
    children?: readonly SurfaceNode[];
};
export type SurfaceTree<N extends SurfaceNode> = {
    id: string;
    children: readonly N[];
};
export type SurfacePatch<N> = {
    transition?: Transition;
} & ({
    op: "replace";
    nodeId: string;
    node: N;
} | {
    op: "insert";
    parentId: string;
    index: number;
    node: N;
} | {
    op: "remove";
    nodeId: string;
});
export type TreePatch<N> = SurfacePatch<N>;
export type SetPatch<N extends SurfaceNode> = {
    op: "set";
    nodeId: string;
    props?: Partial<Omit<N, "id" | "type" | "children">>;
    unset?: readonly string[];
    transition?: Transition;
};
export type MovePatch = {
    op: "move";
    nodeId: string;
    parentId: string;
    index?: number;
    transition?: Transition;
};
export type AppendPatch = {
    op: "append";
    nodeId: string;
    prop?: string;
    text: string;
    transition?: Transition;
};
export type TreeOperation<N extends SurfaceNode> = SurfacePatch<N> | SetPatch<N> | MovePatch | AppendPatch;
export type TreeChanges = Readonly<{
    placed: readonly string[];
    removed: readonly string[];
    updated: readonly string[];
}>;
export type TreeOptions<N extends SurfaceNode = SurfaceNode> = Readonly<{
    maxDepth?: number;
    maxNodes?: number;
    validateNode?: (node: N) => boolean;
}>;
export type TreeSessionOptions<N extends SurfaceNode = SurfaceNode> = TreeOptions<N> & Readonly<{
    maxPatches?: number;
}>;
export type PatchTreeOptions<N extends SurfaceNode = SurfaceNode> = TreeSessionOptions<N> & Readonly<{
    immutable?: boolean;
}>;
export declare function nodeMap<N extends SurfaceNode>(root: SurfaceTree<N>, options?: TreeOptions<N>): Map<string, N> | null;
export type TreeRejectionCategory = "invalid_input" | "max_patches" | "max_nodes" | "max_depth" | "unknown_node" | "out_of_range" | "duplicate_id" | "replacement_id_mismatch" | "validation_failed" | "uncloneable_payload" | "reentrant_apply";
export type TreeResyncReason = "unknown_node" | "out_of_range" | "duplicate_id" | "replacement_id_mismatch" | "limit_exceeded" | "schema_violation" | "invalid_patch" | "reentrant_apply";
export type TreeSessionStats = Readonly<{
    size: number;
    commits: number;
    /** Rejected top-level batches. The category counts also include reentrant attempts. */
    rejected: number;
    lastChangedEntries: number;
    /** Distinct IDs added, replaced or removed by the last commit. */
    lastChangedNodes: number;
    totalChangedNodes: number;
    lastRejectionCategory: TreeRejectionCategory | null;
    rejectionsByCategory: Readonly<Partial<Record<TreeRejectionCategory, number>>>;
    lastResyncReason: TreeResyncReason | null;
    subscriberCount: number;
}>;
export type TreeSessionEvent<N extends SurfaceNode> = {
    type: "commit";
    snapshot: SurfaceTree<N>;
    changedEntries: number;
    changedNodes: number;
    size: number;
} | {
    type: "reject";
    snapshot: SurfaceTree<N>;
    rejectionCategory: TreeRejectionCategory;
    resyncReason: TreeResyncReason;
};
export type TreeSession<N extends SurfaceNode> = {
    readonly size: number;
    snapshot(): SurfaceTree<N>;
    getNode(id: string): N | undefined;
    apply(patches: readonly SurfacePatch<N>[]): SurfaceTree<N> | null;
    stats(): TreeSessionStats;
    subscribe(listener: (event: TreeSessionEvent<N>) => void): () => void;
};
export type LiveTreeSession<N extends SurfaceNode> = Omit<TreeSession<N>, "apply"> & {
    apply(patches: readonly TreeOperation<N>[]): SurfaceTree<N> | null;
    /** Take a full snapshot. Nodes with the same id and content stay the same objects. Atomic. */
    reset(root: SurfaceTree<N>): SurfaceTree<N> | null;
    /** Ids of the last commit. null before the first one. A rejected batch does not change it. */
    changes(): TreeChanges | null;
};
export declare function createTreeSession<N extends SurfaceNode>(root: SurfaceTree<N>, options?: TreeSessionOptions<N>): LiveTreeSession<N> | null;
export declare function patchTree<N extends SurfaceNode>(root: SurfaceTree<N>, patches: readonly TreeOperation<N>[], options?: PatchTreeOptions<N>): SurfaceTree<N> | null;
