import type { PrimitiveTools } from "./dom-primitives.ts";
import type { ActResult, InputValue, SurfaceSession, SurfaceView, ViewNode } from "./surface-types.ts";
export type AssetRef = Readonly<{
    uri: string;
    mediaType: string;
    label: string;
    bytes?: number;
    digest?: string;
}>;
export type DomInstance = {
    element: HTMLElement;
    /** Where children go. */
    slot?: HTMLElement;
    update(node: ViewNode): void;
    dispose?(): void;
};
export type DomContext = Readonly<{
    document: Document;
    view: SurfaceView;
    node: ViewNode;
    id(part: string): string;
    setInput(value: InputValue): void;
    act(): ActResult;
    resolveAsset(asset: AssetRef): string | null;
}>;
export type DomComponent = (context: DomContext) => DomInstance;
export type MountOptions = Readonly<{
    /** Add or replace components by catalog name. */
    components?: Readonly<Record<string, DomComponent>>;
    /** Gives the URL to load. Without it nothing is requested and the asset shows its label. */
    resolveAsset?: (asset: AssetRef) => string | null;
    /** Lets a sandbox draw its HTML in a frame without scripts. Default: off. */
    allowSandbox?: boolean;
    onError?: (error: unknown, nodeId: string) => void;
}>;
export type MountStats = Readonly<{
    nodes: number;
    created: number;
    updated: number;
    moved: number;
    removed: number;
    listeners: number;
}>;
export type MountedSurface = {
    readonly surfaceId: string;
    element(nodeId: string): HTMLElement | undefined;
    stats(): MountStats;
    dispose(): void;
};
type BuiltInInstance = DomInstance & {
    syncRow?: () => void;
    reveal?: () => void;
    press?: () => void;
};
export declare function mount(root: HTMLElement, session: SurfaceSession, surfaceId: string, options?: MountOptions, primitive?: (node: ViewNode, tools: PrimitiveTools) => BuiltInInstance | null): MountedSurface;
export {};
