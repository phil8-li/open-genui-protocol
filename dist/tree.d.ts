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
};
export declare function nodeMap<N extends SurfaceNode>(root: SurfaceTree<N>): Map<string, N> | null;
export declare function patchTree<N extends SurfaceNode>(root: SurfaceTree<N>, patches: readonly SurfacePatch<N>[]): SurfaceTree<N> | null;
