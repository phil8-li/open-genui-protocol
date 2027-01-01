import { type PrimitiveTools } from "./dom-engine.ts";
import type { ViewNode } from "./surface-types.ts";
export type { PrimitiveTools } from "./dom-engine.ts";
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
