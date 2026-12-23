import { type Transition, type ParseSurfaceEventOptions } from "./events.ts";
export * from "./events.ts";
export { createTreeSession, type AppendPatch, type LiveTreeSession, type MovePatch, type SetPatch, type TreeChanges, type TreeOperation, type TreeRejectionCategory, type TreeResyncReason, type TreeSession, type TreeSessionEvent, type TreeSessionOptions, type TreeSessionStats, } from "./tree.ts";
export declare const GENUI_MAX_ITEMS = 128;
export declare const GENUI_MAX_TEXT_LENGTH = 4096;
export declare const GENUI_MAX_OPTIONS = 128;
export type FieldOption = Readonly<{
    value: string;
    label: string;
    disabled?: boolean;
}>;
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
    options?: readonly FieldOption[];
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
    /** The run that the surface belongs to. Present only when the producer names its runs. */
    epoch?: string;
};
export type SurfaceErrorCode = "event_too_large" | "invalid_event" | "invalid_start" | "invalid_item" | "inactive_surface" | "stale_revision" | "out_of_range" | "unknown_node" | "replacement_id_mismatch" | "duplicate_id" | "too_many_items";
export declare class SurfaceError extends Error {
    readonly code: SurfaceErrorCode;
    constructor(code: SurfaceErrorCode, message: string);
}
export type ConflictPolicy = "strict" | "drop-stale" | "resync";
export type ResyncReason = "revision_gap" | "stale_revision" | "terminal_mismatch" | "inactive_surface" | "unknown_node" | "out_of_range" | "duplicate_id" | "replacement_id_mismatch" | "invalid_event" | "event_too_large" | "too_many_items" | "invalid_item" | "invalid_start" | "surface_failed" | "snapshot_reset";
export type RenderMetrics = Readonly<{
    surfaceId: string;
    revision: number;
    mode: "delta" | "full" | "fallback";
    changedNodes: number;
    rerenderedNodes: number;
    untouchedNodes: number;
    createdNodes: number;
    updatedNodes: number;
    removedNodes: number;
    movedNodes: number;
    focusPreserved: boolean;
    selectionPreserved: boolean;
    composingPreserved: boolean;
    activeListeners: number;
}>;
export type ApplyDiagnostic = Readonly<{
    surfaceId: string | null;
    eventType: string | null;
    outcome: "applied" | "dropped" | "rejected" | "resync_required" | "resynced";
    revision: number | null;
    changedNodes: number;
    rejectionCategory: SurfaceErrorCode | null;
    resyncReason: ResyncReason | null;
    eventIndex?: number;
}>;
export type ReplayCheckpoint = Readonly<{
    resyncRequired: boolean;
    resyncReason: ResyncReason | null;
    /** Names of earlier runs, oldest first, at most 16. Present only when there are some. */
    retiredEpochs?: readonly string[];
}>;
export type SurfaceObserverEvent = Readonly<{
    type: "apply";
    diagnostic: ApplyDiagnostic;
}> | Readonly<{
    type: "render";
    metrics: RenderMetrics;
}>;
export type SurfaceObserverStats = Readonly<{
    applyCount: number;
    appliedEvents: number;
    droppedEvents: number;
    rejectedEvents: number;
    resyncRequests: number;
    resyncCompletions: number;
    totalChangedNodes: number;
    lastChangedNodes: number;
    renderCount: number;
    deltaRenders: number;
    fullRenders: number;
    fallbackRenders: number;
    totalRerenderedNodes: number;
    lastRerenderedNodes: number;
    lastUntouchedNodes: number;
    lastRejectionCategory: SurfaceErrorCode | null;
    rejectionsByCategory: Readonly<Partial<Record<SurfaceErrorCode, number>>>;
    lastResyncReason: ResyncReason | null;
    lastRenderMetrics: RenderMetrics | null;
    subscriberCount: number;
}>;
export type SurfaceObserver = {
    stats(): SurfaceObserverStats;
    recordApply(diag: ApplyDiagnostic): void;
    recordRender(metrics: RenderMetrics): void;
    subscribe(listener: (event: SurfaceObserverEvent) => void): () => void;
    reset(): void;
};
export declare function classifyResyncReason(code: SurfaceErrorCode, context?: {
    baseRevision?: number;
    currentRevision?: number;
    terminal?: boolean;
}): ResyncReason;
export declare function createSurfaceObserver(): SurfaceObserver;
export type ApplyOptions = ParseSurfaceEventOptions & {
    immutable?: boolean;
    observer?: SurfaceObserver;
};
export type DraftScope = {
    forSurface: (surfaceId: string) => Map<string, string>;
    clear: (surfaceId?: string) => void;
};
/** Host helper to scope user input drafts cleanly per surfaceId. */
export declare function createDraftScope(): DraftScope;
/** What happened to a value that the user gave a field, when an update took away its option. */
export type DraftNotice = Readonly<{
    surfaceId: string;
    nodeId: string;
    /** held: the control shows something else now; the value waits. restored: it is
     * back. off_list: the control still shows it, but it is not an option. */
    kind: "held" | "restored" | "off_list";
    value: string;
    shown: string | undefined;
}>;
type SelectMode = {
    /** What a select does with a user's value that is not an enabled option. "hold"
     * (default) shows the producer's choice and keeps the value for later. "show"
     * keeps it selected in an extra last option, and the draft stays in the map. */
    offList?: "hold" | "show";
    /** What a select shows when nobody chose a value. "first" (default) shows the
     * first enabled option. "placeholder" shows the placeholder and has no value. */
    emptySelect?: "first" | "placeholder";
};
export type RenderKeyedOptions = SelectMode & {
    onSelect?: (id: string) => void;
    /** Optional host-owned session set. Claim each (surface ID, button ID) once,
     * before onSelect, including across remounts. Not authorization or durable dedup. */
    actionKeys?: Set<string>;
    drafts?: Map<string, string>;
    onDraft?: (id: string, value: string) => void;
    /** Called after the DOM is up to date, once for each change. At most 1,000 values
     * wait for one drafts map; the oldest goes first. */
    onDraftNotice?: (notice: DraftNotice) => void;
    draftKey?: (surfaceId: string, nodeId: string) => string;
    onComposition?: (id: string, phase: "start" | "update" | "end", data: string) => void;
    onMetrics?: (metrics: RenderMetrics) => void;
    observer?: SurfaceObserver;
};
export type RenderTextOptions = SelectMode & {
    drafts?: Map<string, string>;
    draftKey?: (surfaceId: string, nodeId: string) => string;
};
export type ReplayOptions = ApplyOptions & {
    initialState?: State;
    maxSnapshots?: number;
    conflictPolicy?: ConflictPolicy;
    checkpoint?: ReplayCheckpoint;
    onConflict?: (diag: ApplyDiagnostic) => void;
    /** With "resync", a start without an epoch may set a surface back to a lower
     * revision after a gap or a failure. Default true. Use false when the producer
     * sends no epoch and never resets: then such a start is a late duplicate. */
    allowRevisionReset?: boolean;
};
export type ReplayResult = {
    snapshots: readonly State[];
    final: State;
    checkpoint?: ReplayCheckpoint;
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
/** Replay a sequence of surface events, capturing a snapshot after each applied event. */
export declare function replay(events: Iterable<unknown>, options?: ReplayOptions): ReplayResult;
/**
 * Replay one stream that carries several surfaces. Each surface gets its own
 * `ReplayResult`, with the snapshots of this call. Pass the returned map as
 * `resume` to go on. A surface without a start has no entry: with "resync",
 * `onConflict` reports it. An event that cannot be parsed belongs to no surface:
 * "strict" throws, the other policies report it with `surfaceId: null`.
 *
 * At most `maxSurfaces` surfaces open (default 64), and as many can wait for
 * their start. The waiting events of all surfaces share 4 MiB. An event for one
 * surface too many is refused with `too_many_items`: "strict" throws, the other
 * policies report it. Surfaces in `resume` always go on.
 */
export declare function replaySurfaces(events: Iterable<unknown>, options?: Omit<ReplayOptions, "initialState" | "checkpoint"> & {
    resume?: ReadonlyMap<string, ReplayResult>;
    maxSurfaces?: number;
}): ReadonlyMap<string, ReplayResult>;
export type FieldReading = Readonly<{
    id: string;
    label: string;
    value: string | undefined;
    /** default: a select shows its first enabled option and nobody chose it. */
    source: "draft" | "server" | "default" | "none";
    /** A value of the user that the control does not show. */
    held?: string;
}>;
/** Every field in document order, with the value that `renderKeyed` shows for the same options. */
export declare function readFields(state: State, options?: SelectMode & {
    drafts?: Map<string, string>;
    draftKey?: (surfaceId: string, nodeId: string) => string;
}): readonly FieldReading[];
/** Render a surface state as plain text without requiring a DOM. */
export declare function renderText(state: State, options?: RenderTextOptions): string;
/** Use a persistent, host-owned sibling region. Failures retain role=alert. */
export declare function announce(region: HTMLElement, message: string): void;
/** Disconnect handlers before the host discards or repurposes a container. */
export declare function disposeKeyed(root: HTMLElement): void;
/**
 * Reconcile surface DOM nodes in-place by `data-node-id` key so existing elements,
 * active focus, selection range, IME composition, and unsaved local field drafts
 * survive unrelated updates and sibling reordering.
 */
export declare function renderKeyed(root: HTMLElement, state: State, options?: RenderKeyedOptions): void;
export declare function render(root: HTMLElement, state: State, onSelect: (id: string) => void): void;
