import type { SurfaceInfo, SurfaceSession, SurfaceView } from "./surface-types.ts";
export type NativeTrait = "disabled" | "selected" | "busy" | "header" | "adjustable" | "secure" | "invalid";
export type NativeRange = Readonly<{
    min?: number;
    max?: number;
    step?: number;
    now?: number;
}>;
export type NativeNode = Readonly<{
    id: string;
    type: string;
    role: string;
    label: string;
    value?: string;
    hint?: string;
    traits: readonly NativeTrait[];
    range?: NativeRange;
    children: readonly NativeNode[];
}>;
export type NativeViewDescriptor = Readonly<{
    surfaceId: string;
    status: SurfaceInfo["status"];
    revision: number;
    nodes: readonly NativeNode[];
    alert?: string;
}>;
export type NativeInstruction = Readonly<{
    op: "reset";
    descriptor: NativeViewDescriptor;
}> | Readonly<{
    op: "upsert";
    parentId: string;
    index: number;
    node: NativeNode;
}> | Readonly<{
    op: "update";
    node: NativeNode;
}> | Readonly<{
    op: "remove";
    nodeId: string;
}> | Readonly<{
    op: "status";
    status: SurfaceInfo["status"];
    revision: number;
    alert?: string;
}>;
export type NativeAdapter = {
    readonly surfaceId: string;
    snapshot(): NativeViewDescriptor | null;
    subscribe(listener: (instructions: readonly NativeInstruction[], descriptor: NativeViewDescriptor | null) => void): () => void;
    dispose(): void;
};
/** Describes what a native host draws for `view` as frozen plain JSON. Never exposes secret values. */
export declare function describeSurface(view: SurfaceView): readonly NativeNode[];
/** Headless adapter translating a session's SurfaceChange stream into serializable native view instructions. */
export declare function createNativeAdapter(session: SurfaceSession, surfaceId: string): NativeAdapter;
