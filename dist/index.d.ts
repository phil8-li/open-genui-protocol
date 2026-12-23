import { type Transition, type ParseSurfaceEventOptions } from "./events.ts";
export * from "./events.ts";
export { createTreeSession, type TreeSession } from "./tree.ts";
export declare const GENUI_MAX_ITEMS = 128;
export declare const GENUI_MAX_TEXT_LENGTH = 4096;
export type TextItem = {
    transition?: Transition;
    id: string;
    type: "heading" | "text" | "button";
    text: string;
};
export type FieldItem = {
    transition?: Transition;
    id: string;
    type: "field";
    label: string;
    value?: string;
    placeholder?: string;
};
export type Item = TextItem | FieldItem;
export type SurfaceFailure = Readonly<{
    code: string;
    message: string;
}>;
export type State = {
    id: string;
    revision: number;
    status: "streaming" | "completed" | "failed";
    items: readonly Item[];
    error?: SurfaceFailure;
};
export type SurfaceErrorCode = "event_too_large" | "invalid_event" | "invalid_start" | "invalid_item" | "inactive_surface" | "stale_revision" | "out_of_range" | "unknown_node" | "replacement_id_mismatch" | "duplicate_id" | "too_many_items";
export declare class SurfaceError extends Error {
    readonly code: SurfaceErrorCode;
    constructor(code: SurfaceErrorCode, message: string);
}
export type ApplyOptions = ParseSurfaceEventOptions;
export type DraftScope = {
    forSurface: (surfaceId: string) => Map<string, string>;
    clear: (surfaceId?: string) => void;
};
/** Host helper to scope user input drafts cleanly per surfaceId. */
export declare function createDraftScope(): DraftScope;
export type RenderKeyedOptions = {
    onSelect?: (id: string) => void;
    /** Optional host-owned session set. Claim each (surface ID, button ID) once,
     * before onSelect, including across remounts. Not authorization or durable dedup. */
    actionKeys?: Set<string>;
    drafts?: Map<string, string>;
    onDraft?: (id: string, value: string) => void;
    draftKey?: (surfaceId: string, nodeId: string) => string;
};
export type RenderTextOptions = {
    drafts?: Map<string, string>;
    draftKey?: (surfaceId: string, nodeId: string) => string;
};
export type ReplayOptions = ApplyOptions & {
    initialState?: State;
    maxSnapshots?: number;
};
export type ReplayResult = {
    snapshots: readonly State[];
    final: State;
};
/** Apply a complete event atomically. One root list per surface. */
export declare function apply(previous: State | undefined, raw: unknown, options?: ApplyOptions): State;
/** Pure state selector. Supply the complete set of item dependencies for
 * cross-revision reuse; otherwise only repeated reads of one state are cached. */
export declare function createSelector<T>(selector: (state: State) => T, itemIds?: readonly string[]): (state: State) => T;
export type HistoryBuffer = {
    readonly size: number;
    push(state: State): void;
    current(): State | undefined;
    back(): State | undefined;
    forward(): State | undefined;
    jumpToRevision(revision: number): State | undefined;
    snapshots(): readonly State[];
};
/** A bounded single-surface timeline. Repeating the current streaming snapshot
 * is a no-op. Terminal events share its revision; jump selects the latest entry. */
export declare function createHistoryBuffer({ maxSnapshots }?: {
    maxSnapshots?: number;
}): HistoryBuffer;
/** Replay a sequence of surface events, capturing an immutable snapshot after each event. */
export declare function replay(events: Iterable<unknown>, options?: ReplayOptions): ReplayResult;
/** Render a surface state as plain text without requiring a DOM. */
export declare function renderText(state: State, options?: RenderTextOptions): string;
/** Use a persistent, host-owned sibling region. Failures retain role=alert. */
export declare function announce(region: HTMLElement, message: string): void;
/** Disconnect handlers before the host discards or repurposes a container. */
export declare function disposeKeyed(root: HTMLElement): void;
/**
 * Reconcile surface DOM nodes in-place by `data-node-id` key so existing elements,
 * active focus, and unsaved local field drafts survive unrelated updates.
 */
export declare function renderKeyed(root: HTMLElement, state: State, options?: RenderKeyedOptions): void;
export declare function render(root: HTMLElement, state: State, onSelect: (id: string) => void): void;
