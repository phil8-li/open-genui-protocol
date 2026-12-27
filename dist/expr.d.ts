import type { Json, JsonObject, Scalar } from "./surface-types.ts";
export type { Scalar } from "./surface-types.ts";
export type ExprCode = "syntax" | "too_long" | "too_deep" | "too_many_nodes" | "unknown_function" | "forbidden_name";
/** Frozen plain data. Its shape is not part of the contract. */
export type Expr = {
    readonly source: string;
    readonly reads: readonly string[];
};
export type ParseExprResult = Readonly<{
    ok: true;
    expr: Expr;
}> | Readonly<{
    ok: false;
    code: ExprCode;
    at: number;
    message: string;
}>;
export type EvalResult = Readonly<{
    ok: true;
    value: Json;
    steps: number;
}> | Readonly<{
    ok: false;
    code: "budget" | "type" | "not_finite" | "missing";
}>;
export declare const EXPR_LIMITS: Readonly<{
    maxLength: 2048;
    maxNodes: 256;
    maxDepth: 32;
    maxSteps: 1000;
    maxText: 4096;
}>;
/** [kind, ...parts]. Plain lists, so a tree is JSON. */
export type Node = readonly ["value", Scalar] | readonly ["name", string] | readonly ["get", Node, string] | readonly ["not" | "minus", Node] | readonly ["if", Node, Node, Node] | readonly ["call", string, readonly Node[]] | readonly ["join", readonly Node[]] | readonly ["list", readonly Node[]] | readonly ["map", readonly (readonly [string, Node])[]] | readonly [Operator, Node, Node];
type Operator = "??" | "||" | "&&" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "+" | "-" | "*" | "/" | "%";
export declare const nodeOf: (expr: Expr) => Node;
export declare const isForbidden: (name: string) => boolean;
export declare const parseExpr: (source: string) => ParseExprResult;
/** The value of an attribute: an expression, or a list or an object with expressions in it. */
export declare const parseData: (source: string) => ParseExprResult;
/** `$inc("people", 2)`. The compiler turns it into data for `localAction`. */
export type Call = {
    name: string;
    args: readonly Node[];
};
export declare function parseCalls(source: string): {
    ok: true;
    calls: readonly Call[];
} | Extract<ParseExprResult, {
    ok: false;
}>;
/** The end of the expression that starts at `at`, right after "${": the position of its "}", or -1. Quotes and inner braces are skipped.
 * A `${` between backticks begins an expression again, with quotes of its own. */
export declare function closingBrace(text: string, at: number): number;
/** Text with `${…}` in it. Plain text gives an expression that returns it. */
export declare const parseTemplate: (source: string) => ParseExprResult;
/** Never throws. The same input always gives the same result. */
export declare function evaluateExpr(expr: Expr | string, scope: JsonObject, options?: Readonly<{
    maxSteps?: number;
}>): EvalResult;
export declare function evaluateNode(node: Node, scope: JsonObject, maxSteps: number): EvalResult;
