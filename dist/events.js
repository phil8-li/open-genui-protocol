export const GENUI_STREAM_MAX_EVENT_BYTES = 512 * 1024;
export const GENUI_STREAM_MAX_PATCHES = 256;
const record = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));
const id = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(value);
const revision = (value) => typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value < Number.MAX_SAFE_INTEGER;
const keys = (value, expected) => Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key));
export function isSurfaceEventType(type) {
    return (type === "surface.started" ||
        type === "surface.updated" ||
        type === "surface.completed" ||
        type === "surface.failed");
}
function patchValid(value) {
    if (!record(value))
        return false;
    if (value.op === "remove")
        return keys(value, ["op", "nodeId"]) && id(value.nodeId);
    if (value.op === "replace")
        return keys(value, ["op", "nodeId", "node"]) && id(value.nodeId) && record(value.node);
    return (value.op === "insert" &&
        keys(value, ["op", "parentId", "index", "node"]) &&
        id(value.parentId) &&
        typeof value.index === "number" &&
        Number.isSafeInteger(value.index) &&
        value.index >= 0 &&
        record(value.node));
}
export function parseSurfaceEvent(value) {
    if (!record(value) || !isSurfaceEventType(value.type) || !record(value.data))
        return null;
    const data = value.data;
    if (!id(data.surfaceId) ||
        !revision(value.type === "surface.updated" ? data.nextRevision : data.revision))
        return null;
    if (value.type === "surface.started") {
        if (!keys(data, ["surfaceId", "revision", "root"]) || !record(data.root))
            return null;
    }
    else if (value.type === "surface.updated") {
        if (!keys(data, ["surfaceId", "baseRevision", "nextRevision", "patch"]) ||
            !revision(data.baseRevision) ||
            data.nextRevision !== data.baseRevision + 1 ||
            !Array.isArray(data.patch) ||
            !data.patch.length ||
            data.patch.length > GENUI_STREAM_MAX_PATCHES ||
            !data.patch.every(patchValid))
            return null;
    }
    else if (value.type === "surface.failed") {
        if (!keys(data, ["surfaceId", "revision", "error"]) ||
            !record(data.error) ||
            !keys(data.error, ["code", "message"]) ||
            !id(data.error.code) ||
            typeof data.error.message !== "string" ||
            !data.error.message.trim() ||
            data.error.message.length > 200)
            return null;
    }
    else if (!keys(data, ["surfaceId", "revision"]))
        return null;
    try {
        const wire = JSON.stringify({ type: value.type, data });
        if (new TextEncoder().encode(wire).byteLength > GENUI_STREAM_MAX_EVENT_BYTES)
            return null;
        return JSON.parse(wire);
    }
    catch {
        return null;
    }
}
