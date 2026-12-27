import type { ActionOutcome, Json, JsonObject, ProtocolEvent, SurfaceCode } from "./surface-types.ts";
export type ReadResult = Readonly<{
    ok: true;
    event: ProtocolEvent;
    byteLength: number;
    skipped: readonly string[];
}> | Readonly<{
    ok: false;
    code: SurfaceCode;
    message: string;
    surfaceId: string | null;
}>;
/** The reader's result inside a session. A refusal can name the place in the stream, so the session can ask for a snapshot. */
export type Reading = {
    ok: true;
    event: ProtocolEvent; /** The size as JSON. -1 when nobody asked yet: `sizeOf` counts it. */
    bytes: number;
    skipped: string[];
    longest: number;
    must: string | undefined;
} | {
    ok: false;
    code: SurfaceCode;
    message: string;
    surfaceId: string | null;
    epoch?: string | null;
    base?: number;
};
export type ReadLimits = {
    maxBytes: number;
    maxDepth: number;
    maxOps: number; /** Count the bytes at once. */
    exact?: boolean;
};
/** An event that this package made itself. The session skips only the copy and the check of its form: ids, limits, types, order and atomicity
 * are still checked. JSON cannot make an instance, and no entry exports the class. The maker promises plain JSON with valid ids, legal
 * operations and finite numbers, at most `maxOps` operations, and that it keeps no reference. */
export declare class OwnedEvent {
    readonly event: ProtocolEvent;
    /** At least the length of the longest text in the event. */
    readonly longest: number;
    constructor(event: ProtocolEvent, longest: number);
    /** A host that records what a session receives gets the event. */
    toJSON(): ProtocolEvent;
}
/** A refusal inside the reader or the store. It never leaves the package. */
export declare class Fault {
    readonly code: SurfaceCode;
    readonly message: string;
    constructor(code: SurfaceCode, message: string);
}
export declare const fail: (code: SurfaceCode, message: string) => never;
export declare const MAX_MESSAGE = 4096;
export declare const isRecord: (value: unknown) => value is Record<string, unknown>;
/** `__proto__` is an ordinary own key here. A plain assignment would change the prototype. */
export declare function put(target: object, key: string, value: unknown): void;
export declare function equal(a: unknown, b: unknown): boolean;
/** A value that leaves the session cannot be changed. What is frozen already is frozen at every depth, so shared branches cost nothing. */
export declare function deepFreeze<T>(value: T): T;
/** The same for the properties of a node, which are new most of the time. */
export declare function freezeProps(props: JsonObject): JsonObject;
/** `next`, but every branch that equals the old one is the old object. Returns `old` when nothing changed. Copies only when it must. */
export declare function reuse<T extends Json>(old: Json | undefined, next: T): T;
/** UTF-8 length. `quoted` adds the quotes and escapes of a JSON string. */
export declare function textBytes(text: string, quoted: boolean): number;
/** Close to the size as JSON. It depends on the value only, so it can be added and subtracted. */
export declare function jsonBytes(value: Json | undefined): number;
/** The same for a value that nobody copied: one branch can stand in it many times. Infinity when it is larger than `most` or deeper than `room`,
 * and no more than `most` is ever read. */
export declare function sharedBytes(value: Json | undefined, most: number, room: number): number;
export declare const entryBytes: (key: string, value: Json | undefined) => number;
/** The keys of a pointer, or null when it is malformed or longer than this protocol allows. The list is shared. */
export declare function parsePointer(pointer: string): readonly string[] | null;
/** An existing position, or -1. */
export declare function arrayIndex(key: string, length: number): number;
export declare function lookup(data: Json | undefined, pointer: string): Json | undefined;
/** One step of a pointer. */
export declare const childOf: (value: Json | undefined, key: string) => Json | undefined;
export declare const isWhole: (value: unknown) => value is number;
/** The name of a local value. A name with "=" belongs to the compiler, and no event can write it. */
export declare const isStateName: (value: unknown) => value is string;
/** Error codes and attribution: identifiers, never sentences. */
export declare const isTag: (value: unknown) => value is string;
/** A private copy of plain JSON. Nothing the caller does later can change it. */
export declare function detach(raw: unknown, maxBytes: number, maxDepth: number): {
    value: unknown;
    longest: number;
};
/** The exact UTF-8 length of the JSON text. */
export declare function jsonSize(value: Json): number;
/** The start of a text. A character of two units stays whole or goes. */
export declare const cut: (text: string, max?: number) => string;
/** Each one corrects those before it. The service knows more than a broken connection, so its refusal corrects a failure. What it did
 * counts more than what it refused: the same id can go out again after a refusal, also from another page. Nothing corrects a success. */
export declare const OUTCOMES: readonly unknown[];
export declare const isOutcomeStatus: (value: unknown) => value is ActionOutcome["status"];
/** What a held event costs. Most events are never held, so nobody counts them. */
export declare function sizeOf(read: Extract<Reading, {
    ok: true;
}>, raw?: unknown): number;
export declare function readEvent(raw: unknown, limits: ReadLimits): Reading;
export declare const MAX_EVENT_BYTES: number;
export declare const jsonDepth: (maxDepth: number) => number;
/** Read one event without a session. The result is frozen and holds no reference to the input. */
export declare function readProtocolEvent(raw: unknown, options?: {
    maxBytes?: number;
    maxDepth?: number;
}): ReadResult;
export declare const unsupportedOp: (at: string) => string;
