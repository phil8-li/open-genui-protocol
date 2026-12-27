import type { Json, ReceiveResult, SurfaceSession, SurfaceView, TraceEntry } from "./surface-types.ts";
export type Recording = Readonly<{
    format: "open-genui-recording";
    version: 1;
    dropped: number;
    events: readonly Readonly<{
        at: number;
        event: Json;
    }>[];
}>;
/**
 * Keeps protocol identifiers and catalog enums only at their protocol positions, and redacts all content.
 * A stack of open containers and no recursion, so depth cannot overflow the call stack. A cycle throws `RangeError`.
 */
export declare function redactEvent(event: Json): Json;
export declare function createRecorder(options?: {
    maxEvents?: number;
    maxBytes?: number;
    redact?: boolean;
    now?: () => number;
}): {
    record(raw: unknown): void;
    recording(): Recording;
    clear(): void;
};
export declare function replayInto(session: SurfaceSession, recording: Recording, options?: {
    until?: number;
}): readonly ReceiveResult[];
export declare function createInspector(options?: {
    limit?: number;
}): {
    onTrace(entry: TraceEntry): void;
    entries(filter?: {
        surfaceId?: string;
        kind?: TraceEntry["kind"];
    }): readonly TraceEntry[];
    counts(): Readonly<Record<string, number>>;
    explain(entry: TraceEntry): string;
    clear(): void;
};
export declare function outline(view: SurfaceView): string;
export { describeSurface, createNativeAdapter } from "./native-adapter.ts";
export type { NativeAdapter, NativeInstruction, NativeNode, NativeRange, NativeTrait, NativeViewDescriptor, } from "./native-adapter.ts";
