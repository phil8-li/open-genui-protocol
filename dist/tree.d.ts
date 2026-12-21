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
export type TreeOptions<N extends SurfaceNode = SurfaceNode> = Readonly<{
    maxDepth?: number;
    maxNodes?: number;
    validateNode?: (node: N) => boolean;
}>;
export type TreeSessionOptions<N extends SurfaceNode = SurfaceNode> = TreeOptions<N> & Readonly<{
    maxPatches?: number;
}>;
export type PatchTreeOptions<N extends SurfaceNode = SurfaceNode> = TreeSessionOptions<N> & Readonly<{
    /** Opt into frozen, structurally shared snapshots for sequential updates. */
    immutable?: boolean;
}>;
export declare function nodeMap<N extends SurfaceNode>(root: SurfaceTree<N>, options?: TreeOptions<N>): Map<string, N> | null;
export type TreeSession<N extends SurfaceNode> = {
    readonly size: number;
    snapshot(): SurfaceTree<N>;
    getNode(id: string): N | undefined;
    apply(patches: readonly SurfacePatch<N>[]): SurfaceTree<N> | null;
    stats(): Readonly<{
        size: number;
        commits: number;
        rejected: number;
        lastChangedEntries: number;
    }>;
};
export declare function createTreeSession<N extends SurfaceNode>(root: SurfaceTree<N>, options?: TreeSessionOptions<N>): TreeSession<N> | null;
export declare function patchTree<N extends SurfaceNode>(root: SurfaceTree<N>, patches: readonly SurfacePatch<N>[], options?: PatchTreeOptions<N>): SurfaceTree<N> | null;
