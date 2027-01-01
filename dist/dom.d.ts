import { type MountOptions, type MountedSurface } from "./dom-engine.ts";
import type { SurfaceSession } from "./surface-types.ts";
export type { AssetRef, DomComponent, DomContext, DomInstance, MountOptions, MountedSurface, MountStats } from "./dom-engine.ts";
export declare function mountSurface(root: HTMLElement, session: SurfaceSession, surfaceId: string, options?: MountOptions): MountedSurface;
