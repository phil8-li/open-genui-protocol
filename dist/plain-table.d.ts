import type { PlainTableInput, PlainTableLimits, PlainTableOptions, PlainTableResult } from "./plain-table-types.ts";
export declare const PLAIN_TABLE_LIMITS: PlainTableLimits;
/** Makes a card from one finished table that has a column of quantities in one unit, and says why not for every other input.
 *
 * `input` is Markdown, an array of flat objects with the same keys, or the JSON text of such an array: `[{ "Route": "Tram 4", "Fare": "$2.50" }, …]`.
 * All three meet the same rules. Give it the whole answer, because a later row can end a column. It never throws for an input. A wrong option of the
 * host throws `RangeError`. */
export declare function compilePlainTable(input: PlainTableInput, options?: PlainTableOptions): PlainTableResult;
