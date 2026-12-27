import type { State } from "./index.ts";
import type { ReactiveSurfaceSession, SurfaceLimits, SurfaceSessionOptions, SurfaceView } from "./surface-types.ts";
export { commonProps, coreCatalog } from "./catalog.ts";
export { readProtocolEvent, type ReadResult } from "./protocol.ts";
export type * from "./surface-types.ts";
export declare const DEFAULT_LIMITS: SurfaceLimits;
export declare function createSurfaceSession(options?: SurfaceSessionOptions): ReactiveSurfaceSession;
/** The surface as a protocol 1 state, for a consumer of the first version. `omitted` lists every node that does not fit there. */
export declare function toFlatState(view: SurfaceView): {
    state: State;
    omitted: readonly string[];
};
