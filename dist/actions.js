// The ledger of one session: what was sent, under which id, and how it ended.
import { isBinding, isInputRef } from "./live-tree.js";
import { isOutcomeStatus, isRecord, lookup, put } from "./protocol.js";
export function intentOf(nodeId, action, emits) {
    const { name, args, key, repeat } = action ?? { name: nodeId };
    return { name: name, args: isRecord(args) ? args : {}, ...(typeof key === "string" ? { key } : {}),
        // A control that changes sends each change. A button sends the same intent once.
        repeat: typeof repeat === "boolean" ? repeat : emits === "change" };
}
function canonical(value) {
    if (Array.isArray(value))
        return `[${value.map(canonical).join(",")}]`;
    if (!isRecord(value))
        return JSON.stringify(value);
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}
/** 128 bits from four mixed 32-bit lanes. It names an intent. It is not a signature: the service must authorize every request. */
function digest(text) {
    let a = 1779033703, b = 3144134277, c = 1013904242, d = 2773480762;
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        a = b ^ Math.imul(a ^ unit, 597399067);
        b = c ^ Math.imul(b ^ unit, 2869860233);
        c = d ^ Math.imul(c ^ unit, 951274213);
        d = a ^ Math.imul(d ^ unit, 2716044179);
    }
    a = Math.imul(c ^ (a >>> 18), 597399067);
    b = Math.imul(d ^ (b >>> 22), 2869860233);
    c = Math.imul(a ^ (c >>> 17), 951274213);
    d = Math.imul(b ^ (d >>> 19), 2716044179);
    a ^= b ^ c ^ d;
    return [a, b ^ a, c ^ a, d ^ a].map((lane) => (lane >>> 0).toString(16).padStart(8, "0")).join("");
}
export function randomBits() {
    return Array.from(crypto.getRandomValues(new Uint32Array(4)), (lane) => lane.toString(16).padStart(8, "0")).join("");
}
export const sameArguments = (a, b) => canonical(a) === canonical(b);
const SECRET = "_s";
/** The id was made from a password, so another session cannot make it again. */
export const isSecretId = (id) => id.endsWith(SECRET);
/** The same intent has the same id in every session. `salt` makes an id that nobody can predict or guess back. */
export function actionId(surfaceId, epoch, nodeId, { name, key }, args, salt, secret = false) {
    return `a_${digest(canonical([surfaceId, epoch ?? "", nodeId, name, key ?? args, ...(salt === undefined ? [] : [salt])]))}${secret ? SECRET : ""}`;
}
export function readOutcome(value) {
    if (!isRecord(value) || !isOutcomeStatus(value.status))
        return undefined;
    const { status, message } = value;
    return typeof message === "string" && message ? { status, message: message.slice(0, 4096) } : { status };
}
export const isSettled = ({ status }) => status === "succeeded" || status === "failed" || status === "rejected";
export class Ledger {
    entries = new Map();
    /** Action ids of each node, oldest first. */
    nodes = new Map();
    max;
    constructor(max) { this.max = max; }
    get(id) { return this.entries.get(id); }
    all() { return this.entries.values(); }
    has(surfaceId, nodeId) { return this.nodes.has(`${surfaceId} ${nodeId}`); }
    /** The last entry of a node that matches. */
    last(surfaceId, nodeId, test) {
        let found;
        for (const id of this.nodes.get(`${surfaceId} ${nodeId}`) ?? []) {
            const entry = this.entries.get(id);
            if (test(entry))
                found = entry;
        }
        return found;
    }
    /** Makes room for one entry: the oldest settled one goes. False when every action is still open. */
    makeRoom() {
        if (this.entries.size < this.max)
            return true;
        for (const entry of this.entries.values())
            if (isSettled(entry.record)) {
                this.delete(entry);
                return entry;
            }
        return false;
    }
    add(entry) {
        const { id, surfaceId, nodeId } = entry.record, node = `${surfaceId} ${nodeId}`, ids = this.nodes.get(node);
        this.entries.set(id, entry);
        if (ids)
            ids.add(id);
        else
            this.nodes.set(node, new Set([id]));
    }
    /** Stops the timer, tells the handler to stop, and forgets the entry. */
    delete(entry) {
        const { id, surfaceId, nodeId } = entry.record, node = `${surfaceId} ${nodeId}`, ids = this.nodes.get(node);
        entry.cancelTimer?.();
        entry.controller?.abort();
        this.entries.delete(id);
        if (ids?.delete(id) && !ids.size)
            this.nodes.delete(node);
    }
}
/** Arguments with every reference resolved. `missing` names the first one without data or without an input: it must not run. */
export function resolveArguments(args, data, read) {
    const out = {};
    let missing;
    for (const key of Object.keys(args)) {
        const raw = args[key], value = isInputRef(raw) ? read(raw.$input) : isBinding(raw) ? lookup(data, raw.$bind) : raw;
        if (value === undefined)
            missing ??= key;
        else
            put(out, key, value);
    }
    return { args: Object.freeze(out), missing };
}
