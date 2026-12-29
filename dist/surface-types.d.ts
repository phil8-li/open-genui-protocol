import type { RunJsonValue } from "./events.ts";
export type Json = RunJsonValue;
export type JsonObject = {
    readonly [key: string]: RunJsonValue;
};
/** `id` and `type` identify the node. Every other key except `children` is a property. */
export type WireNode = {
    readonly id: string;
    readonly type: string;
    readonly children?: readonly WireNode[];
} & {
    readonly [key: string]: unknown;
};
export type SurfaceOp = Readonly<{
    must?: true;
}> & (
/** Without `index` the node goes last. The root container's id is the surface id. */
Readonly<{
    op: "insert";
    parentId: string;
    index?: number;
    node: WireNode;
}> | Readonly<{
    op: "replace";
    nodeId: string;
    node: WireNode;
}> | Readonly<{
    op: "remove";
    nodeId: string;
}>
/** `index` counts the destination's children without the moved node. */
 | Readonly<{
    op: "move";
    nodeId: string;
    parentId: string;
    index?: number;
}>
/** Changes the named properties only. `id`, `type` and `children` are not properties. */
 | Readonly<{
    op: "set";
    nodeId: string;
    props?: JsonObject;
    unset?: readonly string[];
}>
/** Adds text to the end of a string property. `prop` defaults to "text". */
 | Readonly<{
    op: "append";
    nodeId: string;
    prop?: string;
    text: string;
}>
/** RFC 6901 pointer into the surface data. "-" appends to an array. Without `value` the target is removed. */
 | Readonly<{
    op: "data";
    path: string;
    value?: Json;
}>
/** Sets the default of a local value, and declares its name. A value that the user chose stays. Since 0.4.0. */
 | Readonly<{
    op: "state";
    name: string;
    value: Json;
}>);
export type Scalar = string | number | boolean | null;
/** One change of a local value, in `localAction` of a button. It never leaves the page. A button has at most 8. Since 0.4.0. */
export type LocalVerb = Readonly<{
    $set: string;
    value: Scalar;
}
/** `by` is 1 by default. The result stays between `min` and `max`. */
 | {
    $inc: string;
    by?: number;
    min?: number;
    max?: number;
} | {
    $toggle: string;
} | {
    $select: string;
    value: string;
}>;
/** Attribution and correlation. Identifiers only, never content. */
export type SurfaceMeta = Readonly<{
    source?: string;
    task?: string;
    cause?: string;
}>;
export type WireRoot = Readonly<{
    children: readonly WireNode[];
    id?: string;
    data?: Json;
    /** Defaults of the local values, by name. `{ $state: name }` reads one, `stateKey` connects a control to it. Since 0.4.0. */
    state?: JsonObject;
    requires?: readonly string[];
    fallback?: string;
}>;
export type ProtocolEvent = Readonly<{
    v?: number;
    meta?: SurfaceMeta;
}> & (Readonly<{
    type: "surface.started";
    data: Readonly<{
        surfaceId: string;
        epoch?: string;
        revision: number;
        root: WireRoot;
    }>;
}> | Readonly<{
    type: "surface.updated";
    data: Readonly<{
        surfaceId: string;
        epoch?: string;
        baseRevision: number;
        nextRevision: number;
        patch: readonly SurfaceOp[];
    }>;
}> | Readonly<{
    type: "surface.completed";
    data: Readonly<{
        surfaceId: string;
        epoch?: string;
        revision: number;
    }>;
}> | Readonly<{
    type: "surface.failed";
    data: Readonly<{
        surfaceId: string;
        epoch?: string;
        revision: number;
        error: Readonly<{
            code: string;
            message: string;
        }>;
    }>;
}>
/** The result of an action. It has no revision: `actionId` makes it idempotent. */
 | Readonly<{
    type: "surface.action";
    data: Readonly<{
        surfaceId: string;
        actionId: string;
        status: ActionOutcome["status"];
        message?: string;
    }>;
}>);
export type SurfaceHello = Readonly<{
    protocol: Readonly<{
        min: 1;
        max: 2;
    }>;
    catalog: string;
    /** "name@version", the vocabulary of `requires`. */
    components: readonly string[];
    limits: SurfaceLimits;
}>;
export type PropRule = Readonly<{
    type: "string" | "number" | "boolean" | "array" | "object" | "any";
    required?: boolean;
    enum?: readonly (string | number)[];
    min?: number;
    max?: number;
    maxLength?: number;
    items?: PropRule;
    fields?: Readonly<Record<string, PropRule>>;
}>;
export type ComponentDefinition = Readonly<{
    /** Default 1. A node with `requires: ["chart@2"]` needs version 2 or later. */
    version?: number;
    props: Readonly<Record<string, PropRule>>;
    children?: boolean;
    /** The one property that the user controls, for example "value" or "open". */
    owns?: string;
    /** When the component triggers its `action` property. */
    emits?: "press" | "change";
}>;
export type Catalog = Readonly<{
    id: string;
    version: number;
    components: Readonly<Record<string, ComponentDefinition>>;
}>;
export type SurfaceLimits = Readonly<{
    maxSurfaces: number;
    maxNodes: number;
    maxDepth: number;
    maxOps: number;
    maxEventBytes: number;
    maxTextLength: number;
    maxDataBytes: number;
    maxHeldEvents: number;
    maxHeldBytes: number;
    maxInputs: number;
    maxActions: number;
    /** Names of local values in a surface. Default 256. */
    maxState?: number;
}>;
export type SurfaceCode = "event_too_large" | "invalid_json" | "invalid_event" | "unsupported_event" | "unsupported_op" | "stale_revision" | "retired_epoch" | "missing_epoch" | "revision_gap" | "inactive_surface" | "unknown_node" | "duplicate_id" | "replacement_id_mismatch" | "out_of_range" | "invalid_move" | "invalid_target" | "invalid_path" | "max_surfaces" | "max_nodes" | "max_depth" | "max_text" | "max_data" | "max_held" | "unknown_action" | "disposed"
/** The host refused the surface, or the event failed in the middle. Since 0.5.0. */
 | "validation_failed";
export type ReceiveResult = Readonly<{
    /** applied: committed. held: waits for an earlier event. stale: already known. ignored: not understood, nothing changed.
     * rejected: refused whole, the last good state stays. */
    outcome: "applied" | "held" | "stale" | "ignored" | "rejected";
    surfaceId: string | null;
    revision: number | null;
    code?: SurfaceCode;
    message?: string;
    /** RFC 6901 pointers of content that this version skipped. */
    skipped?: readonly string[];
}>;
export type SnapshotRequest = Readonly<{
    surfaceId: string;
    epoch: string | null;
    revision: number;
    reason: SurfaceCode;
}>;
export type ActionRequest = Readonly<{
    /** Send this to the service as the idempotency key. It is the same after a retry, a reconnect and a reload. */
    id: string;
    surfaceId: string;
    /** The host's scope of the surface. Absent without one. */
    scope?: string;
    epoch: string | null;
    nodeId: string;
    name: string;
    args: JsonObject;
    /** The revision that the user saw. */
    revision: number;
    attempt: number;
}>;
export type ActionOutcome = Readonly<{
    status: "succeeded" | "failed" | "rejected";
    message?: string;
}>;
export type ActionRecord = Omit<ActionRequest, "args"> & Readonly<{
    /** null when an argument came from a password field and the record was restored. */
    args: JsonObject | null;
    status: "pending" | "unknown" | ActionOutcome["status"];
    message?: string;
    createdAt: number;
}>;
export type ActCode = "unknown_node" | "no_action" | "not_allowed" | "disabled" | "waiting" | "pending" | "already_done" | "outcome_unknown" | "invalid_input" | "key_conflict" | "max_actions" | "disposed";
export type InputProblem = Readonly<{
    nodeId: string;
    code: "required" | "too_long" | "bad_number" | "too_small" | "too_large" | "bad_format" | "not_an_option";
}>;
export type ActResult = Readonly<{
    ok: true;
    action: ActionRecord;
}> | Readonly<{
    ok: false;
    code: ActCode;
    message: string;
    problems?: readonly InputProblem[];
}>;
export type SurfaceStatus = "streaming" | "completed" | "failed";
export type SurfaceInfo = Readonly<{
    id: string;
    /** What the host set with `scope` or `setScope`. Absent without one. No event can set it. */
    scope?: string;
    epoch: string | null;
    revision: number;
    status: SurfaceStatus;
    error?: Readonly<{
        code: string;
        message: string;
    }>;
    /** gap: an earlier event is missing. snapshot: the host was asked for a new surface.started. */
    waiting: "no" | "gap" | "snapshot";
    /** Root requirements that this consumer does not meet. When not empty, show `fallback` and no nodes. */
    missing: readonly string[];
    fallback?: string;
}>;
/** A string from a text field or a select, a boolean from a checkbox or a disclosure, a row id or a point index as a string. */
export type InputValue = string | boolean;
export type InputView = Readonly<{
    /** What the user sees now. null: nothing was chosen or typed. */
    value: InputValue | null;
    source: "user" | "server" | "none";
    /** The producer changed the value while the user's own value was in place. Never render conflict.value when secret is set. */
    conflict?: Readonly<{
        value: InputValue | null;
        revision: number;
    }>;
    problem?: InputProblem["code"];
    /** Never show the value as readable text: it is in a password field, or the user typed it into one before the producer changed the kind. */
    secret?: true;
}>;
export type ActionView = Readonly<{
    name: string;
    /** ready: may run. waiting: the surface still streams. off: disabled, not allowed or no handler. */
    state: "ready" | "waiting" | "off" | "pending" | "done" | "failed" | "unknown";
    /** The answer to what the node offers now. */
    message?: string;
    /** The request of this node that ended last, also when the node offers something else by now. A new request of the node, a new epoch
     * or the removal of the node ends it. */
    last?: ActionOutcome & Readonly<{
        id: string;
    }>;
}>;
/** Frozen. The same object until something in it changes, so it works as a store snapshot. */
export type ViewNode = Readonly<{
    id: string;
    /** Always a component of the consumer's catalog. */
    type: string;
    /** Bindings are resolved. Unknown properties stay. */
    props: JsonObject;
    /** Set when `type` is a fallback: the type that the producer sent, and why. */
    degraded?: Readonly<{
        type: string;
        reason: "unknown_component" | "missing_property" | "missing_requirement";
    }>;
    input?: InputView;
    action?: ActionView;
}>;
export type SurfaceChange = Readonly<{
    surfaceId: string;
    revision: number;
    cause: "opened" | "event" | "snapshot" | "input" | "action" | "status" | "closed";
    /** Roots of inserted subtrees, and moved nodes. In this order, the next sibling of an entry is never a later entry. */
    placed: readonly string[];
    /** Every node that is gone, descendants too. */
    removed: readonly string[];
    /** Nodes that were present before and whose ViewNode changed. */
    updated: readonly string[];
    /** `info()` changed. */
    info: boolean;
    meta?: SurfaceMeta;
}>;
export type SurfaceView = {
    readonly id: string;
    /** Nodes without the root. */
    readonly size: number;
    info(): SurfaceInfo;
    getNode(id: string): ViewNode | undefined;
    /** `view.id` gives the root's children. Same array until the order changes. */
    getChildIds(id: string): readonly string[];
    getParentId(id: string): string | undefined;
    getNextId(id: string): string | undefined;
    getData(pointer?: string): Json | undefined;
    /** Plain JSON without user input. Unchanged branches are the same objects as in the last snapshot. */
    snapshot(): WireRoot;
    /** Every value that the user sees, in document order. */
    inputs(): readonly Readonly<{
        nodeId: string;
    } & InputView>[];
    setInput(nodeId: string, value: InputValue): boolean;
    /** Give the control back to the producer's value. */
    clearInput(nodeId: string): boolean;
    resolveConflict(nodeId: string, keep: "mine" | "theirs"): boolean;
    act(nodeId: string): ActResult;
};
/** The whole surface as it would be after the event: user values, local values and actions are cleaned up already. Read it only during the call. Since 0.5.0. */
export type SurfaceCandidate = Readonly<{
    cause: "surface.started" | "surface.updated" | "surface.completed" | "surface.failed" | "restore";
    id: string;
    scope?: string;
    epoch: string | null;
    revision: number;
    status: SurfaceStatus;
    error?: Readonly<{
        code: string;
        message: string;
    }>;
    missing: readonly string[];
    /** Nodes without the root. */
    size: number;
    getState(): JsonObject;
}> & Pick<SurfaceView, "getNode" | "getChildIds" | "getParentId" | "getNextId" | "getData" | "snapshot" | "inputs">;
/** true, or `ok: true`, accepts. Everything else refuses, also nothing, a promise and an exception. */
export type SurfaceVerdict = boolean | Readonly<{
    ok: boolean;
    code?: string;
    message?: string;
}>;
export type SurfaceCheckpoint = Readonly<{
    format: "open-genui-checkpoint";
    version: 1;
    surfaces: readonly Readonly<{
        id: string;
        /** Absent without a scope. A restore needs the same one. */
        scope?: string;
        epoch: string | null;
        revision: number;
        status: SurfaceStatus;
        error?: Readonly<{
            code: string;
            message: string;
        }>;
        root: WireRoot;
        retired: readonly string[];
        inputs: readonly Readonly<{
            nodeId: string;
            owns: string;
            value: InputValue;
            accepted?: true;
            conflict?: InputView["conflict"];
            /** Only while the node is away, for example a step of a workflow: the producer's last value, and that the field held a number. */
            server?: InputValue | null;
            number?: true;
        }>[];
        /** Local values that the user chose. The defaults are in `root`. */
        state?: JsonObject;
    }>[];
    /** `last`: the node still shows this answer. */
    actions: readonly (ActionRecord & Readonly<{
        last?: boolean;
    }>)[];
}>;
export type RestoreResult = Readonly<{
    ok: true;
    surfaceIds: readonly string[];
}> | Readonly<{
    ok: false;
    code: "invalid_checkpoint" | "unsupported_checkpoint" | "surface_exists" | "scope_mismatch";
    message: string;
}>;
/** No property values, user input or arguments. */
export type TraceEntry = Readonly<{
    at: number;
    kind: "event" | "input" | "action" | "snapshot_request" | "restore";
    outcome: string;
    surfaceId: string | null;
    revision?: number;
    eventType?: string;
    code?: string;
    /** Node ids or action ids. */
    ids?: readonly string[];
    skipped?: readonly string[];
    meta?: SurfaceMeta;
}>;
export type SurfaceClock = Readonly<{
    now(): number;
    schedule(run: () => void, ms: number): () => void;
}>;
export type SurfaceSessionOptions = Readonly<{
    catalog?: Catalog;
    /** Runs the real action after the host authorized it. Return nothing when the result comes later. */
    onAction?: (request: ActionRequest, context: Readonly<{
        signal: AbortSignal;
    }>) => ActionOutcome | void | Promise<ActionOutcome | void>;
    /** Names that may reach `onAction`. Without it every name may. */
    allowActions?: readonly string[];
    /** "never" (default): an unknown outcome needs `retryAction`. "same-id": the service removes duplicates, so a click may send again. */
    resend?: "never" | "same-id";
    /** The task or object that every surface of this session belongs to, for example "trip-42". `setScope` can name another one for a surface. */
    scope?: string;
    /** "scope" (default) retains values across steps. "visible" releases them when their controls disappear
     * or become hidden, and prevents new presses from resolving those controls as arguments. */
    inputRetention?: "scope" | "visible";
    /** Checks each proposed state before it exists for anybody. It must answer at once, and it cannot change the session. After a refusal the last good
     * state stays, and `onSnapshotNeeded` runs. Not for writes of the user or the host. Since 0.5.0. */
    validateSurface?: (candidate: SurfaceCandidate) => SurfaceVerdict;
    onSnapshotNeeded?: (request: SnapshotRequest) => void;
    onTrace?: (entry: TraceEntry) => void;
    limits?: Partial<SurfaceLimits>;
    gapTimeoutMs?: number;
    actionTimeoutMs?: number;
    clock?: SurfaceClock;
}>;
export type SurfaceSession = {
    /** One event as a JSON string or an object. Never throws. */
    receive(raw: unknown): ReceiveResult;
    surface(id: string): SurfaceView | undefined;
    surfaceIds(): readonly string[];
    /** Runs after each commit. A listener may call the session: later changes arrive after this one was delivered to all. */
    subscribe(listener: (change: SurfaceChange) => void): () => void;
    actions(surfaceId?: string): readonly ActionRecord[];
    settleAction(actionId: string, outcome: ActionOutcome): boolean;
    retryAction(actionId: string): ActResult;
    checkpoint(options?: Readonly<{
        inputs?: boolean;
    }>): SurfaceCheckpoint;
    restore(checkpoint: unknown): RestoreResult;
    hello(): SurfaceHello;
    /** Stops one surface: aborts its actions and forgets it. Other surfaces do not notice. */
    close(surfaceId: string): boolean;
    dispose(): void;
};
/** What `createSurfaceSession` returned in 0.3.0. */
export type ScopedSurfaceSession = SurfaceSession & {
    /** Binds a surface, open or not, to a task or an object of the host. Omit `scope` to use the session default.
     * A switch closes the surface and clears its values, actions and held events. Returns false for the same scope. */
    setScope(surfaceId: string, scope?: string): boolean;
};
/** What `createSurfaceSession` returns. */
export type ReactiveSurfaceSession = ScopedSurfaceSession & {
    /** The local values that the user sees, without the derived ones. Frozen, and the same object until one of them changes. */
    getState(surfaceId: string): JsonObject | undefined;
    /** Writes all of them or none. False for an unknown surface, a bad name or value, or a full store. "host" (default) sets the value as a
     * default. "user" marks the values as chosen by the user, so no event changes them. "derived" takes only names that start with "=". */
    setState(surfaceId: string, values: JsonObject, as?: "host" | "user" | "derived"): boolean;
};
