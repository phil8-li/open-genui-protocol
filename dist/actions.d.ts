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
    /** An argument came from a password field, so the arguments never leave this session. */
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
export declare function actionId(surfaceId: string, epoch: string | null, nodeId: string, { name, key }: Intent, args: JsonObject, salt?: string, secret?: boolean): string;
export declare function readOutcome(value: unknown): ActionOutcome | undefined;
export declare const isSettled: ({ status }: ActionRecord) => boolean;
export declare class Ledger {
    private readonly entries;
    /** Action ids of each node, oldest first. */
    private readonly nodes;
    private readonly max;
    constructor(max: number);
    get(id: string): LedgerEntry | undefined;
    all(): Iterable<LedgerEntry>;
    has(surfaceId: string, nodeId: string): boolean;
    /** The last entry of a node that matches. */
    last(surfaceId: string, nodeId: string, test: (entry: LedgerEntry) => boolean): LedgerEntry | undefined;
    /** Makes room for one entry: the oldest settled one goes. False when every action is still open. */
    makeRoom(): LedgerEntry | boolean;
    add(entry: LedgerEntry): void;
    /** Stops the timer, tells the handler to stop, and forgets the entry. */
    delete(entry: LedgerEntry): void;
}
/** Arguments with every reference resolved. `missing` names the first one without data or without an input: it must not run. */
export declare function resolveArguments(args: JsonObject, data: Json | undefined, read: (nodeId: string) => Json | undefined): {
    args: JsonObject;
    missing: string | undefined;
};
