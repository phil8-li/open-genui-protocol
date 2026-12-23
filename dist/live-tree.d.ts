import type { Json, JsonObject, SurfaceLimits, SurfaceOp, ViewNode, WireNode } from "./surface-types.ts";
/** What a node reads: pointers into the data, and the user's values that its action sends. */
type Links = {
    paths: string[];
    inputs: string[];
};
export type Entry = {
    readonly id: string;
    type: string;
    /** Frozen. Without id, type and children. */
    props: JsonObject;
    parent: Entry | null;
    kids: Entry[] | undefined;
    /** Last known position. Never renumbered: `position` corrects it when somebody asks. */
    at: number;
    ids: readonly string[] | undefined;
    snap: WireNode | undefined;
    /** The session's cached view of this node. */
    view: ViewNode | undefined;
    links: Links | undefined;
    /** The transactions that created it, last changed its properties, and last listed it as placed. */
    born: number;
    changed: number;
    placed: number;
};
/** What the store must know about components. */
export type StoreRules = {
    container(type: string): boolean;
    acts(type: string): boolean;
    accepts(type: string, prop: string, value: Json): boolean;
};
export type Commit = {
    placed: readonly string[];
    removed: readonly string[];
    /** Nodes from before whose view can differ: other properties, other bound values, or children for the first time. */
    updated: Entry[];
    /** Nodes that this commit created. A node that left in an earlier commit and came back is here too. */
    fresh: readonly Entry[];
    /** Nodes whose `set` carried a value that their component does not accept. */
    invalid: readonly string[];
};
/** Keys beside `$bind` are skipped, like every key that this version does not know. Without a pointer such an object is ordinary content. */
export declare const isBinding: (value: unknown) => value is {
    $bind: string;
};
export declare const isInputRef: (value: unknown) => value is {
    $input: string;
};
export declare class LiveTree {
    readonly root: Entry;
    data: Json | undefined;
    /** Nodes whose component can start an action. */
    readonly acting: Set<Entry>;
    /** Input node id to the nodes whose action sends its value. */
    readonly senders: Map<string, Set<Entry>>;
    private readonly index;
    private readonly bound;
    private readonly limits;
    private readonly rules;
    private dataBytes;
    private stamp;
    private log;
    /** Entries that left the index. An entry comes back when its id does, so a node keeps identity. */
    private pool;
    private fresh;
    private paths;
    private invalid;
    private longest;
    constructor(id: string, limits: SurfaceLimits, rules: StoreRules);
    get size(): number;
    get(id: string): Entry | undefined;
    entries(): Iterable<Entry>;
    /** Usually the hint is right or a few steps off, because only siblings before it moved. */
    position(entry: Entry, kids?: Entry[]): number;
    childIds(entry: Entry): readonly string[];
    snapshot(entry?: Entry): WireNode;
    /** Applies every operation or none. Throws a Fault after it restored the state. */
    apply(patch: readonly SurfaceOp[], longest?: number): Commit;
    /** Takes a full snapshot. Nodes are matched by id, and what did not change stays the same object. */
    reset(children: readonly WireNode[], data: Json | undefined, longest?: number): Commit;
    private run;
    private note;
    /** Puts lists, properties and data back. A later operation can have given the entry another parent, so each record names its list.
     * The index and the parents of pooled entries follow once at the end. */
    private undo;
    private adopt;
    private each;
    private step;
    private container;
    private depth;
    private move;
    private checkDepth;
    private set;
    private setProps;
    private checkText;
    /** Takes a subtree out of the index. `admit` finds its entries again by id. */
    private release;
    private admit;
    /** Gives an entry the type and the properties of a wire node. */
    private renew;
    private arrange;
    private write;
    private place;
    private mark;
    private checkData;
    private attached;
    private link;
    private unlink;
    /** An ancestor has a cached snapshot only while all its descendants have one. */
    private stale;
    private moved;
    private reorder;
    /** Every check passed. From here nothing can fail. */
    private commit;
    /** True when a node from before really has other properties now. */
    private refresh;
    /** A whole child list was replaced: only nodes outside the longest run in the old order move. */
    private settle;
    private rebind;
}
export {};
