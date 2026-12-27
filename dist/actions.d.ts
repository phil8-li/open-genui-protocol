import { type Scope } from "./components.ts";
import type { ActionOutcome, ActionRecord, InputValue, Json, JsonObject } from "./surface-types.ts";
/** The `action` property of a node, or the node id for a protocol 1 button. */
export type Intent = Readonly<{
    name: string;
    args: JsonObject;
    key?: string;
    repeat: boolean;
}>;
export type LedgerEntry = {
    record: ActionRecord;
    /** The user's values that this action delivered, by input key. Unknown after a restore. */
    sent?: ReadonlyMap<string, InputValue | null>;
    /** A checkpoint does not identify the original inputs, even if a retry reconstructs some of them. */
    restored?: true;
    /** Arguments may contain a password. Omit them from every checkpoint. */
    secret: boolean;
    /** The arguments are gone: the checkpoint did not hold them. */
    opaque: boolean;
    controller?: AbortController;
    cancelTimer?: () => void;
};
export declare function intentOf(nodeId: string, action: JsonObject | undefined, emits: "press" | "change"): Intent;
export declare function randomBits(): string;
export declare const sameArguments: (a: JsonObject, b: JsonObject) => boolean;
/** The id was made from a password, so another session cannot make it again. */
export declare const isSecretId: (id: string) => boolean;
/** The same intent has the same id in every session. `salt` makes an id that nobody can predict or guess back. */
export declare function actionId(surfaceId: string, epoch: string | null, nodeId: string, { name, key }: Intent, args: JsonObject, salt?: string, secret?: boolean, scope?: string): string;
export declare function readOutcome(value: unknown): ActionOutcome | undefined;
/** Every result corrects a request without one. */
export declare const corrects: (outcome: ActionOutcome, { status }: Pick<ActionRecord, "status">) => boolean;
export declare const isSettled: ({ status }: ActionRecord) => boolean;
/** Names a node in one run of its surface. No id has a space. */
export declare const placeOf: (surfaceId: string, epoch: string | null, nodeId: string) => string;
export declare const placeOfRecord: ({ surfaceId, epoch, nodeId }: ActionRecord) => string;
export declare class Ledger {
    private readonly entries;
    /** Action ids of each place, oldest first. */
    private readonly nodes;
    /** The request whose answer a node shows: the one that ended last. */
    readonly answers: Map<string, LedgerEntry>;
    private readonly max;
    constructor(max: number);
    get(id: string): LedgerEntry | undefined;
    all(): Iterable<LedgerEntry>;
    has(place: string): boolean;
    /** The last entry of a node that matches. */
    last(place: string, test: (entry: LedgerEntry) => boolean): LedgerEntry | undefined;
    /** From now on the node shows the answer of `entry`, or none. */
    show(place: string, entry?: LedgerEntry): void;
    /** Makes room for one entry: the oldest settled one goes. False when every action is still open. */
    makeRoom(): LedgerEntry | boolean;
    add(entry: LedgerEntry): void;
    /** Stops the timer, tells the handler to stop, and forgets the entry. */
    delete(entry: LedgerEntry, abort?: boolean): void;
}
/** Arguments with every reference resolved. `missing` names the first one without data or without an input: it must not run. */
export declare function resolveArguments(args: JsonObject, scope: Scope, read: (nodeId: string) => Json | undefined): {
    args: JsonObject;
    missing: string | undefined;
};
