import type { ActResult, InputValue, SurfaceView, ViewNode } from "./surface-types.ts";
export type PrimitiveTools = Readonly<{
    document: Document;
    view: SurfaceView;
    id(part: string): string;
    /** False when the session refused. The renderer has then drawn the old value again. */
    setInput(value: InputValue): boolean;
    act(): ActResult;
    listen(target: EventTarget, type: string, run: (event: Event) => void): void;
    /** Description, error, conflict and answer below a control. The same function that `field` uses. */
    described(container: HTMLElement): Readonly<{
        sync(control: HTMLElement, node: ViewNode): void;
        reveal(): void;
        press(): void;
        dispose(): void;
    }>;
    /** Draws another node again after its children changed. */
    refresh(nodeId: string): void;
    allowSandbox: boolean;
}>;
export type PrimitiveInstance = {
    readonly type: string;
    readonly element: HTMLElement;
    readonly slot?: HTMLElement;
};
export declare const PRIMITIVE_TYPES: readonly string[];
export declare function isPrimitiveType(type: string): boolean;
export declare function renderPrimitive(node: ViewNode, tools: PrimitiveTools): PrimitiveInstance | null;
/** Adapt registered hooks to the same lifecycle as the core controls. */
export declare function renderBuiltIn(node: ViewNode, tools: PrimitiveTools): {
    syncRow: (() => void) | undefined;
    update(node: ViewNode): void;
    sync?(): void;
    reveal?(): void;
    press?(): void;
    dispose?(): void;
    type: string;
    element: HTMLElement;
    slot?: HTMLElement;
} | null;
export declare const mountPrimitive: typeof renderPrimitive;
export declare function updatePrimitive(instance: PrimitiveInstance, node: ViewNode): void;
export declare function syncPrimitive(instance: PrimitiveInstance): void;
export declare function revealPrimitive(instance: PrimitiveInstance): void;
export declare function pressPrimitive(instance: PrimitiveInstance): void;
export declare function disposePrimitive(instance: PrimitiveInstance): void;
