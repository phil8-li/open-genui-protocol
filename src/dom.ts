import { renderBuiltIn } from "./dom-primitives.ts"
import { mount, type MountOptions, type MountedSurface } from "./dom-engine.ts"
import type { SurfaceSession } from "./surface-types.ts"

export type { AssetRef, DomComponent, DomContext, DomInstance, MountOptions, MountedSurface, MountStats } from "./dom-engine.ts"

export function mountSurface(
  root: HTMLElement,
  session: SurfaceSession,
  surfaceId: string,
  options: MountOptions = {},
): MountedSurface {
  return mount(root, session, surfaceId, options, renderBuiltIn)
}
