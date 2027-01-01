import { renderBuiltIn } from "./dom-primitives.js";
import { mount } from "./dom-engine.js";
export function mountSurface(root, session, surfaceId, options = {}) {
    return mount(root, session, surfaceId, options, renderBuiltIn);
}
