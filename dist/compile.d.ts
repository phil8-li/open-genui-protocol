import { type ExprCode } from "./expr.ts";
import type { JsonObject, ProtocolEvent, ReactiveSurfaceSession, WireNode, WireRoot } from "./surface-types.ts";
export { evaluateExpr, EXPR_LIMITS, parseExpr, parseTemplate } from "./expr.ts";
export type { EvalResult, Expr, ExprCode, ParseExprResult, Scalar } from "./expr.ts";
export { compilePlainTable, PLAIN_TABLE_LIMITS } from "./plain-table.ts";
export type * from "./plain-table-types.ts";
export type CompileCode = ExprCode | "unknown_attribute" | "bad_attribute" | "unclosed_tag" | "unexpected_close" | "dropped_element" | "duplicate_id" | "duplicate_state" | "state_cycle" | "read_only_state" | "static_expression" | "max_source" | "max_pending" | "max_nodes" | "max_depth" | "max_state" | "max_programs" | "max_assets" | "asset_failed"
/** An expression has no result: too much work, a value of the wrong type, or no finite number. */
 | "budget" | "type" | "not_finite"
/** An expression reads a name that the text never declares. */
 | "unknown_state"
/** The session refused what the compiler sent, so the pipe stopped. */
 | "rejected";
export type Diagnostic = Readonly<{
    code: CompileCode;
    at: number;
    line: number;
    message: string;
}>;
export type AssetRequest = Readonly<{
    nodeId: string;
    query?: string;
    uri?: string;
    label: string;
}>;
export type AssetResult = Readonly<{
    uri: string;
    mediaType: string;
    label?: string;
}>;
export type CompileOptions = Readonly<{
    /** Default "answer". */
    surfaceId?: string;
    epoch?: string;
    limits?: Partial<CompileLimits>;
    /** Finds the file for an `asset` tag, as soon as the tag ends. The renderer still decides whether its address loads. */
    onResolveAsset?: (request: AssetRequest, context: Readonly<{
        signal: AbortSignal;
    }>) => AssetResult | null | Promise<AssetResult | null>;
    /** Default 10,000. */
    assetTimeoutMs?: number;
    /** Values that the user had before a reload. They count as chosen by the user. */
    userState?: JsonObject;
    onDiagnostic?: (diagnostic: Diagnostic) => void;
}>;
export type CompileLimits = Readonly<{
    maxSource: number;
    maxPending: number;
    maxNodes: number;
    maxDepth: number;
    maxState: number;
    maxPrograms: number;
    maxAssets: number;
}>;
export declare const COMPILE_LIMITS: CompileLimits;
export type CompileStep = Readonly<{
    /** False when a limit stopped the source, or after the end. What came before stays, and `end` still completes. */
    ok: boolean;
    /** What this step made, also when it went to a session already. With `schedule` the events go out later, and this is empty. */
    events: readonly ProtocolEvent[];
}>;
export type PipeOptions = Readonly<{
    /** Groups chunks: `(run) => requestAnimationFrame(run)`. Default: each `write` at once. */
    schedule?: (run: () => void) => void;
}>;
export type StreamCompiler = {
    readonly surfaceId: string;
    /** Never throws for a text. */
    write(chunk: string): CompileStep;
    end(): CompileStep;
    /** Sends everything made so far, then each new event, and keeps the expressions alive. One session at a time. Returns the stop function. */
    pipe(session: ReactiveSurfaceSession, options?: PipeOptions): () => void;
    /** The first 100. */
    diagnostics(): readonly Diagnostic[];
    dispose(): void;
};
/** Expressions stay alive through `pipe`. */
export declare function createStreamCompiler(options?: CompileOptions): StreamCompiler;
/** For a server. Expressions become the values that they have with the defaults, with one `static_expression` diagnostic each. */
export declare function compileStream(source: AsyncIterable<string> | Iterable<string>, options?: CompileOptions): AsyncGenerator<ProtocolEvent, void, void>;
/** One finished text, or nodes built in code with `$expr`, `$state` and `${…}`. */
export declare function compileDocument(source: string | readonly WireNode[], options?: CompileOptions): Readonly<{
    root: WireRoot;
    diagnostics: readonly Diagnostic[];
}>;
