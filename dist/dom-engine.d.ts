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
export type PrimitiveTools = Readonly<{
    document: Document;
    view: SurfaceView;
    id(part: string): string;
    /** False when the session refused. The renderer has then drawn the old value again. */
    setInput(value: InputValue): boolean;
    act(): ActResult;
    listen(target: EventTarget, type: string, run: (event: Event) => void): void;
    composing?: Map<HTMLElement, (() => void) | undefined>;
    flushDeferred?(): void;
    /** Description, error, conflict and answer below a control. The same function that `field` uses. */
    described(container: HTMLElement): Readonly<{
        sync(control: HTMLElement, node: ViewNode, unit?: string): void;
        reveal(): void;
        press(): void;
        dispose(): void;
    }>;
    /** Draws another node again after its children changed. */
    refresh(nodeId: string): void;
    allowSandbox: boolean;
}>;
type SelRange = readonly [number, number, "forward" | "backward" | "none"];
type BuiltInInstance = DomInstance & {
    syncRow?: () => void;
    reveal?: () => void;
    press?: () => void;
};
declare const str: (v: unknown, fb?: string) => string;
declare const num: (v: unknown) => number | undefined;
declare const fmt: (v: unknown) => string;
declare const valOf: (n: ViewNode, k: string) => unknown;
/** Without an input the session takes no value here: a degraded node, for example. */
declare const isOff: (n: ViewNode) => boolean;
/** Where a comma separates the decimals, one comma counts as the point. The field shows the point then, so nobody is misled. */
declare const toNumberText: (v: string) => string;
declare const detach: (n: Node | null | undefined) => void;
declare const append: (p: Node, ...cs: Node[]) => void;
declare function setAttr(el: Element, name: string, value: string | null | undefined): void;
declare function setAttrs(el: Element, attrs: Record<string, string | null | undefined>): void;
declare function setText(el: Element, text: string): void;
declare function setBool(el: HTMLElement, prop: "hidden" | "disabled", on: boolean): void;
declare function trimEl(el: Element, len?: number): void;
declare function getActive(root: HTMLElement, doc: Document): HTMLElement | null;
declare function saveSel(el: HTMLElement): SelRange | null;
declare function restoreSel(el: HTMLElement, sel: SelRange | null): void;
export { append, detach, fmt, getActive, isOff, num, restoreSel, saveSel, setAttr, setAttrs, setBool, setText, str, toNumberText, trimEl, valOf, };
/** Hold moves and control replacements until the committed value is in the DOM. */
export declare function bindText(el: HTMLInputElement | HTMLTextAreaElement, on: (type: string, fn: EventListener) => void, read: () => void, composing?: Map<HTMLElement, (() => void) | undefined>, settled?: () => void): {
    composing: () => boolean;
    dispose: () => void;
};
export declare function mount(root: HTMLElement, session: SurfaceSession, surfaceId: string, options?: MountOptions, primitive?: (node: ViewNode, tools: PrimitiveTools) => BuiltInInstance | null): MountedSurface;
