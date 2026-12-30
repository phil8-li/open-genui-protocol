import type { Json } from "./surface-types.ts";
/** UTF-8 length. `quoted` adds the quotes and escapes of a JSON string. */
export declare function textBytes(text: string, quoted: boolean): number;
/** Exact UTF-8 length of JSON. Stop early when a supplied limit is exceeded. */
export declare function jsonSize(value: Json, limit?: number): number;
