type RunJsonValue = string | number | boolean | null | readonly RunJsonValue[] | {
    [key: string]: RunJsonValue;
};
export declare const GENUI_STREAM_MAX_EVENT_BYTES: number;
export declare const GENUI_STREAM_MAX_PATCHES = 256;
export type SurfacePatch = Readonly<{
    op: "replace";
    nodeId: string;
    node: RunJsonValue;
}> | Readonly<{
    op: "insert";
    parentId: string;
    index: number;
    node: RunJsonValue;
}> | Readonly<{
    op: "remove";
    nodeId: string;
}>;
export type SurfaceEvent = Readonly<{
    type: "surface.started";
    data: Readonly<{
        surfaceId: string;
        revision: number;
        root: RunJsonValue;
    }>;
}> | Readonly<{
    type: "surface.updated";
    data: Readonly<{
        surfaceId: string;
        baseRevision: number;
        nextRevision: number;
        patch: readonly SurfacePatch[];
    }>;
}> | Readonly<{
    type: "surface.completed";
    data: Readonly<{
        surfaceId: string;
        revision: number;
    }>;
}> | Readonly<{
    type: "surface.failed";
    data: Readonly<{
        surfaceId: string;
        revision: number;
        error: Readonly<{
            code: string;
            message: string;
        }>;
    }>;
}>;
export declare function isSurfaceEventType(type: unknown): type is SurfaceEvent["type"];
export declare function parseSurfaceEvent(value: unknown): SurfaceEvent | null;
export {};
