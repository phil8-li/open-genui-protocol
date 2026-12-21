export type RunJsonValue = string | number | boolean | null | readonly RunJsonValue[] | {
    readonly [key: string]: RunJsonValue;
};
export declare const GENUI_STREAM_MAX_EVENT_BYTES: number;
export declare const GENUI_STREAM_MAX_PATCHES = 256;
export declare const GENUI_STREAM_MAX_DEPTH = 64;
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
export type ParseSurfaceEventOptions = Readonly<{
    maxBytes?: number;
    maxDepth?: number;
    wireBytes?: number;
}>;
export type ParseSurfaceEventResult = Readonly<{
    ok: true;
    event: SurfaceEvent;
    byteLength: number;
}> | Readonly<{
    ok: false;
    code: "event_too_large" | "invalid_event";
    message: string;
}>;
/** Validate a surface, node, or error identifier shared across event and state APIs. */
export declare function isNodeId(value: unknown): value is string;
/** Check whether a value is strictly JSON-representable without lossy coercion or accessors. */
export declare function isJsonValue(value: unknown, maxDepth?: number): value is RunJsonValue;
export declare function isSurfaceEventType(type: unknown): type is SurfaceEvent["type"];
export declare function parseSurfaceEventResult(value: unknown, options?: ParseSurfaceEventOptions): ParseSurfaceEventResult;
export declare function parseSurfaceEvent(value: unknown, options?: ParseSurfaceEventOptions): SurfaceEvent | null;
