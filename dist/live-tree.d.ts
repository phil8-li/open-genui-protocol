import type { Json, JsonObject, SurfaceLimits, SurfaceOp, ViewNode, WireNode, WireRoot } from "./surface-types.ts";
/** What a node reads: pointers into the data, names of local values, and the user's values that its action sends. */
type Links = {
    paths: (readonly string[])[];
    names: string[];
    inputs: string[];
    /** The only thing that the node reads is this property, and nothing else decides how the node looks. */
    quick: string | undefined;
};
export declare class Entry {
    readonly id: string;
    type: string;
    parent: Entry | null;
    kids: Entry[] | undefined;
    /** Last known position. Never renumbered: `position` corrects it when somebody asks. */
    at: number;
    ids: readonly string[] | undefined;
    snap: WireNode | undefined;
    /** The session's cached view of this node. */
    view: ViewNode | undefined;
    /** In place of `view` after a change of the one value that the node reads: that value as it is shown now. The next reader makes the view. */
    shown: Json | undefined;
    links: Links | undefined;
    /** The transactions that created it, last changed its properties, last listed it as placed and as updated, and last updated `shown`. */
    readonly born: number;
    changed: number;
    placed: number;
    listed: number;
    settled: number;
    /** The transaction that wrote down its caches. */
    kept: number;
    /** The node as it came, until somebody needs its properties. Most nodes of a long list are never read. */
    private wire;
    private made;
    constructor(id: string, type: string, wire: WireNode | undefined, props: JsonObject | undefined, parent: Entry | null, at: number, born: number);
    /** Without id, type and children. Private to the session until a view or a snapshot freezes it, so change only a copy. */
    get props(): JsonObject;
    set props(props: JsonObject);
    /** The properties, and maybe id, type and children beside them. */
    get source(): JsonObject;
}
/** One local value. Replaced and never changed. */
export type Cell = Readonly<{
    /** A producer, the host or the compiler named it. The user's value of a name that is gone waits here. */
    declared: boolean;
    initial: Json | undefined;
    /** What everybody sees. */
    value: Json | undefined;
    /** The user chose it, so no event changes it. */
    touched: boolean;
    /** What the user typed for a number, for example "1.", and the control that wrote it. */
    text?: string | undefined;
    by?: string | undefined;
}>;
/** Calculated by the compiler. No event can write such a name. */
export declare const isDerived: (name: string) => boolean;
/** What a reader of `{ $state: name }` gets. A calculated value without a result is null in the store and absent for a reader. */
export declare const seen: (name: string, cell: Cell | undefined) => Json | undefined;
/** What the store must know about components. */
export type StoreRules = {
    container(type: string): boolean;
    acts(type: string): boolean;
    accepts(type: string, prop: string, value: Json): boolean;
    /** The component has a control that writes a local value. */
    keyed(type: string): boolean;
    /** Only the value of this one property can change how the node looks. */
    quick(type: string, props: JsonObject, prop: string): boolean;
    /** The value as it is shown, or undefined when the component cannot use it. */
    fit(type: string, prop: string, value: Json | undefined): Json | undefined;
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
    /** Local values that had no declaration before. */
    declared?: ReadonlySet<string> | undefined;
};
/** Keys beside `$bind` are skipped, like every key that this version does not know. Without a pointer such an object is ordinary content. */
export declare const isBinding: (value: unknown) => value is {
    $bind: string;
};
export declare const isInputRef: (value: unknown) => value is {
    $input: string;
};
/** The name in `{ $state: name }`. It is a reference only while the name is declared. Otherwise the object is ordinary content, except for a calculated name: that one is empty. */
export declare function stateRef(value: unknown): string | undefined;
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
    /** Local values by name. Derived ones too. */
    private cells;
    private readonly named;
    /** How many names producers and the host declared, and a number that changes with each local value that is not derived. */
    private names;
    stateVersion: number;
    private stateBytes;
    private dataBytes;
    private stamp;
    private log;
    /** Entries that left the index. An entry comes back when its id does, so a node keeps identity. */
    private pool;
    private fresh;
    private paths;
    /** Neighbouring inserts of one parent. They enter its child list with one splice, before any other operation looks at a list. */
    private batch;
    private invalid;
    private longest;
    private open;
    constructor(id: string, limits: SurfaceLimits, rules: StoreRules);
    get size(): number;
    get(id: string): Entry | undefined;
    entries(): Iterable<Entry>;
    /** Usually the hint is right or a few steps off, because only siblings before it moved. */
    position(entry: Entry, kids?: Entry[]): number;
    childIds(entry: Entry): readonly string[];
    snapshot(entry?: Entry): WireNode;
    /** The view of a node whose only read value changed since the last one. */
    viewOf(entry: Entry): ViewNode;
    cell(name: string): Cell | undefined;
    /** The value behind `{ $state: name }`. */
    local(name: string): Cell | undefined;
    allCells(): Iterable<[string, Cell]>;
    get hasState(): boolean;
    /** Opens a transaction without an operation. */
    hold(): void;
    /** The transaction is final. */
    seal(): void;
    /** Before a write to a cache of this node. New nodes go away as a whole, so they need no record. */
    keep(entry: Entry): void;
    /** Ends the transaction as if it never began. Every node has the same cached objects again. */
    revert(): void;
    /** Applies every operation or none. Throws after it restored the state. After a success the transaction is open. */
    apply(patch: readonly SurfaceOp[], longest?: number): Commit;
    /** Takes a full snapshot. Nodes are matched by id, and what did not change stays the same object. */
    reset({ children, data, state }: WireRoot, longest?: number): Commit;
    private run;
    private note;
    /** Puts lists, properties and data back. A later operation can have given the entry another parent, so each record names its list.
     * The index and the parents of pooled entries follow once at the end. */
    private undo;
    private adopt;
    private each;
    private step;
    private insert;
    /** Ends the run of inserts. */
    private place;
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
    private put;
    private mark;
    private checkData;
    /** A producer writes the default. The user's value stays. */
    private declare;
    private define;
    private get maxState();
    /** A new start declares every name again. Derived values belong to the run that ended. */
    private redeclare;
    /** Writes outside of an event: the user, the host or the compiler. `null` gives a name back to its default. The caller checked names and
     * types. Returns the nodes that can look different, or undefined when the store is full and nothing changed. */
    assign(values: ReadonlyMap<string, Pick<Cell, "value" | "touched" | "text" | "by"> | null>): Entry[] | undefined;
    private restate;
    private attached;
    private link;
    private attach;
    private unlink;
    /** An ancestor has a cached snapshot only while all its descendants have one. */
    private stale;
    private moved;
    private reorder;
    /** Every check passed. From here only a catalog of the host with accessors can fail. */
    private commit;
    /** True when a node from before really has other properties now. */
    private refresh;
    /** A whole child list was replaced: only nodes outside the longest run in the old order move. */
    private settle;
    /** These nodes read a value that was `before` and is `after`. Lists those that can look different. `other`: more than the value changed. */
    private touch;
    /** The last transaction already gave this node its new look. */
    isSettled(entry: Entry): boolean;
}
export {};
