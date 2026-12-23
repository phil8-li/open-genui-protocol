// Protocol 2 on the wire: turn untrusted input into one frozen event, or say why not.
// Unknown content is skipped and reported. A malformed envelope is refused.
import { isJsonValue, isNodeId, isTransition } from "./events.js";
/** A refusal inside the reader or the store. It never leaves the package. */
export class Fault {
    code;
    message;
    constructor(code, message) {
        this.code = code;
        this.message = message;
    }
}
export const fail = (code, message) => { throw new Fault(code, message); };
export const MAX_MESSAGE = 4096;
const MAX_SKIPPED = 100;
const MAX_POINTER = 1024;
const MAX_POINTER_KEYS = 64;
export const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/** `__proto__` is an ordinary own key here. A plain assignment would change the prototype. */
export function put(target, key, value) {
    if (key === "__proto__")
        Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
    else
        target[key] = value;
}
export function equal(a, b) {
    if (a === b)
        return true;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null)
        return false;
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length)
            return false;
        for (let i = 0; i < a.length; i++)
            if (!equal(a[i], b[i]))
                return false;
        return true;
    }
    if (Array.isArray(b))
        return false;
    let count = 0;
    for (const key in a) {
        if (!Object.hasOwn(b, key) || !equal(a[key], b[key]))
            return false;
        count++;
    }
    for (const _ in b)
        count--;
    return !count;
}
/** `next`, but every branch that equals the old one is the old object. Returns `old` when nothing changed. Copies only when it must. */
export function reuse(old, next) {
    if (old === next || typeof next !== "object" || next === null || typeof old !== "object" || old === null)
        return next;
    const list = Array.isArray(next);
    if (list !== Array.isArray(old))
        return next;
    const before = old, after = next;
    let same = true, count = 0, copy;
    for (const key in after) {
        count++;
        const value = after[key], known = Object.hasOwn(before, key) ? before[key] : undefined, kept = reuse(known, value);
        if (kept !== known)
            same = false;
        if (kept !== value)
            put(copy ??= list ? next.slice() : { ...after }, key, kept);
    }
    if (same) {
        for (const _ in before)
            count--;
        if (!count)
            return old;
    }
    return copy ? Object.freeze(copy) : next;
}
/** UTF-8 length. `quoted` adds the quotes and escapes of a JSON string. */
export function textBytes(text, quoted) {
    let bytes = quoted ? 2 : 0;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c < 128)
            bytes += quoted && (c === 34 || c === 92) ? 2 : quoted && c < 32 ? 6 : 1;
        else if (c < 2048)
            bytes += 2;
        else if ((c & 0xfc00) === 0xd800 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
            bytes += 4;
            i++;
        }
        else
            bytes += 3;
    }
    return bytes;
}
/** Close to the size as JSON. It depends on the value only, so it can be added and subtracted. */
export function jsonBytes(value) {
    if (value === undefined)
        return 0;
    if (typeof value === "string")
        return textBytes(value, true);
    if (typeof value !== "object" || value === null)
        return String(value).length;
    let bytes = 2;
    if (Array.isArray(value))
        for (const item of value)
            bytes += jsonBytes(item) + 1;
    else
        for (const key of Object.keys(value))
            bytes += entryBytes(key, value[key]);
    return bytes;
}
export const entryBytes = (key, value) => textBytes(key, true) + jsonBytes(value) + 2;
// ---------------------------------------------------------------- pointers, RFC 6901
/** The keys of a pointer, or null when it is malformed or longer than this protocol allows. */
export function parsePointer(pointer) {
    if (pointer === "")
        return [];
    if (pointer[0] !== "/" || pointer.length > MAX_POINTER)
        return null;
    const keys = pointer.slice(1).split("/");
    if (keys.length > MAX_POINTER_KEYS)
        return null;
    if (!pointer.includes("~"))
        return keys;
    if (/~(?![01])/.test(pointer))
        return null;
    return keys.map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}
/** An existing position, or -1. */
export function arrayIndex(key, length) {
    if (!/^(0|[1-9]\d{0,9})$/.test(key))
        return -1;
    const index = Number(key);
    return index < length ? index : -1;
}
export function lookup(data, pointer) {
    if (pointer === "")
        return data;
    const keys = parsePointer(pointer);
    if (!keys)
        return undefined;
    let value = data;
    for (const key of keys) {
        if (Array.isArray(value))
            value = value[arrayIndex(key, value.length)];
        else if (isRecord(value) && Object.hasOwn(value, key))
            value = value[key];
        else
            return undefined;
    }
    return value;
}
// ---------------------------------------------------------------- reading
export const isWhole = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
/** Error codes and attribution: identifiers, never sentences. */
export const isTag = (value) => typeof value === "string" && /^[\w.:@/+-]{1,128}$/.test(value);
function skip(skipped, pointer) {
    if (skipped.length < MAX_SKIPPED)
        skipped.push(pointer);
    // The last entry is the pointer to the whole event: more was skipped than this list can hold.
    else if (skipped.length === MAX_SKIPPED)
        skipped.push("");
}
function skipUnknown(value, known, at, skipped) {
    for (const key in value) {
        if (!Object.hasOwn(value, key) || known.includes(key))
            continue;
        skip(skipped, key.length > MAX_POINTER ? at : `${at}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`);
    }
}
/** Counts an expanded copy with its keys, so shared branches cannot grow into a huge string. Never more than the real size. */
function fits(value, budget) {
    if (typeof value === "string")
        budget.left -= value.length;
    if (--budget.left < 0)
        return false;
    if (typeof value !== "object" || value === null)
        return true;
    const list = Array.isArray(value);
    for (const key in value) {
        if (!list)
            budget.left -= key.length + 3;
        if (!fits(value[key], budget))
            return false;
    }
    return true;
}
/** A private copy of plain JSON. Nothing the caller does later can change it. */
export function detach(raw, maxBytes, maxDepth) {
    let text;
    if (typeof raw === "string")
        text = raw;
    else {
        if (!isJsonValue(raw, maxDepth)) {
            fail("invalid_event", `The event is not plain JSON, or it has more than ${maxDepth} levels. Send only null, booleans, finite numbers, strings, arrays and plain objects.`);
        }
        if (!fits(raw, { left: maxBytes }))
            fail("event_too_large", tooLarge(maxBytes));
        try {
            text = JSON.stringify(raw);
        }
        catch (error) {
            // Escapes can make the text longer than a string may be.
            if (error instanceof RangeError)
                return fail("event_too_large", tooLarge(maxBytes));
            throw error;
        }
    }
    const bytes = text.length > maxBytes ? Infinity : textBytes(text, false);
    if (bytes > maxBytes)
        fail("event_too_large", tooLarge(maxBytes));
    try {
        return { value: JSON.parse(text), bytes };
    }
    catch {
        return fail("invalid_json", "The event is not valid JSON. Send one complete event in each message.");
    }
}
const tooLarge = (maxBytes) => `The event is larger than ${maxBytes} bytes. Send less at the start and add the rest with insert operations.`;
/** Freezes parsed JSON and returns the length of its longest string. Text such as 1e999 becomes Infinity when parsed, so check numbers again. */
export function seal(value, room) {
    let longest = 0;
    for (const key in value) {
        if (!Object.hasOwn(value, key))
            continue;
        const child = value[key];
        if (typeof child === "string")
            longest = Math.max(longest, child.length);
        else if (typeof child === "object" && child !== null) {
            if (room < 2)
                fail("invalid_event", "The event has too many JSON levels. Send a flatter structure.");
            longest = Math.max(longest, seal(child, room - 1));
        }
        else if (typeof child === "number") {
            if (!Number.isFinite(child))
                fail("invalid_event", "The event has a number that JSON cannot hold. Send a finite number.");
            if (child === 0)
                value[key] = 0; // JSON has no negative zero
        }
    }
    Object.freeze(value);
    return longest;
}
function checkNode(node, room) {
    if (!isRecord(node) || !isNodeId(node.id)) {
        return fail("invalid_event", "A node has no valid id. Use 1 to 128 letters, digits, '-', '_' or ':'.");
    }
    if (typeof node.type !== "string" || !node.type || node.type.length > 128) {
        return fail("invalid_event", `Node "${node.id}" has no valid type. Use a component name of 1 to 128 characters.`);
    }
    if (!Object.hasOwn(node, "children"))
        return;
    if (!Array.isArray(node.children))
        return fail("invalid_event", `"children" of node "${node.id}" is not an array. Send an array of nodes.`);
    if (room < 1)
        return fail("invalid_event", "The event has too many JSON levels. Send a flatter structure.");
    for (const child of node.children)
        checkNode(child, room - 1);
}
const EVENT_KEYS = ["v", "type", "meta", "data"];
const DATA_KEYS = {
    "surface.started": ["surfaceId", "epoch", "revision", "root"],
    "surface.updated": ["surfaceId", "epoch", "baseRevision", "nextRevision", "patch"],
    "surface.completed": ["surfaceId", "epoch", "revision"],
    "surface.failed": ["surfaceId", "epoch", "revision", "error"],
    "surface.action": ["surfaceId", "actionId", "status", "message"],
};
const RESERVED = ["id", "type", "children"];
const OP_KEYS = {
    insert: ["op", "must", "parentId", "index", "node", "transition"],
    replace: ["op", "must", "nodeId", "node", "transition"],
    remove: ["op", "must", "nodeId", "transition"],
    move: ["op", "must", "nodeId", "parentId", "index"],
    set: ["op", "must", "nodeId", "props", "unset"],
    append: ["op", "must", "nodeId", "prop", "text"],
    data: ["op", "must", "path", "value"],
};
/** Returns what is wrong with a known operation. */
function checkOp(op, at, skipped, maxDepth) {
    if (op.op !== "data" && op.op !== "insert" && !isNodeId(op.nodeId))
        return "needs a valid nodeId";
    if (op.op === "insert" || op.op === "move") {
        if (!isNodeId(op.parentId))
            return "needs a valid parentId";
        if (op.index !== undefined && !isWhole(op.index))
            return "needs an index of 0 or more, or no index";
    }
    if (op.op === "insert" || op.op === "replace") {
        checkNode(op.node, maxDepth);
        // Protocol 1 has the hint beside the node. Here it is a property of the node.
        if (Object.hasOwn(op, "transition")) {
            if (isTransition(op.transition))
                op.node.transition = op.transition;
            else
                skip(skipped, `${at}/transition`);
            delete op.transition;
        }
    }
    else if (op.op === "set") {
        if (op.props !== undefined && !isRecord(op.props))
            return "needs an object in props";
        if (op.unset !== undefined && (!Array.isArray(op.unset) || !op.unset.every((key) => typeof key === "string")))
            return "needs an array of property names in unset";
        if (RESERVED.some((key) => (op.props && Object.hasOwn(op.props, key)) || op.unset?.includes(key))) {
            return "cannot change id, type or children; use replace, insert, remove or move";
        }
    }
    else if (op.op === "append") {
        if (typeof op.text !== "string")
            return "needs a string in text";
        if (op.prop !== undefined && (typeof op.prop !== "string" || RESERVED.includes(op.prop)))
            return "needs the name of a text property in prop";
    }
    else if (op.op === "data" && typeof op.path !== "string")
        return "needs a JSON pointer in path";
    return undefined;
}
/** Cuts long text and reports it: a failure must never be lost because its message is long. */
function boundedText(value, at, skipped) {
    if (value.length <= MAX_MESSAGE)
        return value;
    skip(skipped, at);
    return value.slice(0, (value.charCodeAt(MAX_MESSAGE - 1) & 0xfc00) === 0xd800 ? MAX_MESSAGE - 1 : MAX_MESSAGE);
}
export const isOutcomeStatus = (value) => value === "succeeded" || value === "failed" || value === "rejected";
export function readEvent(raw, limits) {
    let surfaceId = null, epoch = null, base;
    try {
        const { value, bytes } = detach(raw, limits.maxBytes, limits.maxDepth);
        const skipped = [];
        if (!isRecord(value) || typeof value.type !== "string" || !isRecord(value.data)) {
            return fail("invalid_event", `The message is not a protocol event. Send { "type": "surface.started", "data": { … } }.`);
        }
        const type = value.type, data = value.data;
        if (isNodeId(data.surfaceId))
            surfaceId = data.surfaceId;
        if (value.v !== undefined && (!isWhole(value.v) || value.v < 1))
            return fail("invalid_event", `"v" is not a protocol version. Send 2, or leave it out for protocol 1.`);
        const known = Object.hasOwn(DATA_KEYS, type) ? DATA_KEYS[type] : undefined;
        if (!known)
            return fail("unsupported_event", "This version does not know the event type. Nothing changed. Send surface changes as surface.updated.");
        if (surfaceId === null)
            return fail("invalid_event", "The event has no valid surfaceId. Use 1 to 128 letters, digits, '-', '_' or ':'.");
        skipUnknown(value, EVENT_KEYS, "", skipped);
        skipUnknown(data, known, "/data", skipped);
        if (value.meta !== undefined) {
            const meta = {};
            if (isRecord(value.meta)) {
                for (const key of ["source", "task", "cause"]) {
                    if (isTag(value.meta[key]))
                        meta[key] = value.meta[key];
                    else if (value.meta[key] !== undefined)
                        skip(skipped, `/meta/${key}`);
                }
                skipUnknown(value.meta, ["source", "task", "cause"], "/meta", skipped);
            }
            else
                skip(skipped, "/meta");
            if (Object.keys(meta).length)
                value.meta = meta;
            else
                delete value.meta;
        }
        let must;
        if (type === "surface.action") {
            if (!isNodeId(data.actionId) || !isOutcomeStatus(data.status)) {
                return fail("invalid_event", `An action result needs the actionId of the request and the status "succeeded", "failed" or "rejected".`);
            }
            if (typeof data.message === "string")
                data.message = boundedText(data.message, "/data/message", skipped);
            else if (data.message !== undefined) {
                skip(skipped, "/data/message");
                delete data.message;
            }
        }
        else {
            if (data.epoch !== undefined && !isNodeId(data.epoch))
                return fail("invalid_event", "The epoch is not valid. Use 1 to 128 letters, digits, '-', '_' or ':'.");
            epoch = data.epoch ?? null;
            const revision = type === "surface.updated" ? data.baseRevision : data.revision;
            if (!isWhole(revision))
                return fail("invalid_event", "The revision is not a whole number of 0 or more. Count revisions from the start event.");
            // Only these events continue a run. An unreadable start leaves the surface as it is.
            base = type === "surface.started" ? undefined : revision;
        }
        if (type === "surface.started") {
            const root = data.root;
            if (!isRecord(root) || !Array.isArray(root.children))
                return fail("invalid_event", `The start has no root with a "children" array. Send an empty array for an empty surface.`);
            if (root.id !== undefined && root.id !== surfaceId)
                return fail("invalid_event", "The root id differs from the surfaceId. Leave root.id out.");
            if (root.requires !== undefined && (!Array.isArray(root.requires) || !root.requires.every((name) => typeof name === "string"))) {
                return fail("invalid_event", `"requires" is not an array of names. Send ["chart"] or ["chart@2"].`);
            }
            if (root.fallback !== undefined && typeof root.fallback !== "string") {
                skip(skipped, "/data/root/fallback");
                delete root.fallback;
            }
            skipUnknown(root, ["id", "children", "data", "requires", "fallback"], "/data/root", skipped);
            for (const node of root.children)
                checkNode(node, limits.maxDepth);
        }
        else if (type === "surface.updated") {
            if (data.nextRevision !== data.baseRevision + 1)
                return fail("invalid_event", "nextRevision is not baseRevision + 1. Raise the revision by 1 for each event.");
            const patch = data.patch;
            if (!Array.isArray(patch) || !patch.length || patch.length > limits.maxOps)
                return fail("invalid_event", `The patch needs 1 to ${limits.maxOps} operations. Split a larger change into several events.`);
            const kept = patch.filter((op, i) => {
                const at = `/data/patch/${i}`;
                if (!isRecord(op) || typeof op.op !== "string")
                    return fail("invalid_event", `Operation ${i} has no "op" name. Send an object such as { "op": "set", "nodeId": "price", "props": { … } }.`);
                if (!Object.hasOwn(OP_KEYS, op.op)) {
                    if (op.must === true)
                        must ??= at;
                    skip(skipped, at);
                    return false;
                }
                const problem = checkOp(op, at, skipped, limits.maxDepth);
                if (problem)
                    return fail("invalid_event", `Operation ${i} (${op.op}) ${problem}.`);
                skipUnknown(op, OP_KEYS[op.op], at, skipped);
                return true;
            });
            if (kept.length !== patch.length)
                data.patch = kept;
        }
        else if (type === "surface.failed") {
            if (!isRecord(data.error))
                return fail("invalid_event", `The failure has no "error" object. Send { "code": "timeout", "message": "…" }.`);
            const { code, message } = data.error;
            skipUnknown(data.error, ["code", "message"], "/data/error", skipped);
            if (!isTag(code))
                skip(skipped, "/data/error/code");
            if (typeof message !== "string" || !message.trim())
                skip(skipped, "/data/error/message");
            const tag = isTag(code) ? code : "unknown_error";
            data.error = { code: tag, message: typeof message === "string" && message.trim() ? boundedText(message, "/data/error/message", skipped) : tag };
        }
        const longest = seal(value, limits.maxDepth);
        return { ok: true, event: value, byteLength: bytes, skipped, longest, must };
    }
    catch (error) {
        // Only a proxy or an accessor of the caller can throw something else.
        const { code, message } = error instanceof Fault ? error : new Fault("invalid_event", "The event cannot be read as plain JSON. Send a JSON string.");
        return { ok: false, code, message, surfaceId, epoch, base };
    }
}
export const MAX_EVENT_BYTES = 4 * 1024 * 1024;
export const jsonDepth = (maxDepth) => 2 * maxDepth + 32;
/** Read one event without a session. The result is frozen and holds no reference to the input. */
export function readProtocolEvent(raw, options) {
    const limits = { maxBytes: options?.maxBytes ?? MAX_EVENT_BYTES, maxDepth: options?.maxDepth ?? jsonDepth(64), maxOps: 256 };
    if (!Number.isSafeInteger(limits.maxBytes) || limits.maxBytes < 1 || !Number.isSafeInteger(limits.maxDepth) || limits.maxDepth < 1) {
        throw new RangeError("maxBytes and maxDepth must be whole numbers above 0");
    }
    const read = readEvent(raw, limits);
    if (!read.ok)
        return { ok: false, code: read.code, message: read.message, surfaceId: read.surfaceId };
    if (read.must)
        return { ok: false, code: "unsupported_op", message: `${unsupportedOp(read.must)}.`, surfaceId: read.event.data.surfaceId };
    return { ok: true, event: read.event, byteLength: read.byteLength, skipped: read.skipped };
}
export const unsupportedOp = (at) => `This version does not know the required operation at ${at}`;
