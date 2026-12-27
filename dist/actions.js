import { follow, isContent } from "./components.js";
import { isInputRef } from "./live-tree.js";
import { cut, deepFreeze, isOutcomeStatus, isRecord, OUTCOMES, put } from "./protocol.js";
export function intentOf(nodeId, action, emits) {
    const { name, args, key, repeat } = action ?? { name: nodeId };
    return { name: name, args: isRecord(args) ? args : {}, ...(typeof key === "string" ? { key } : {}),
        repeat: typeof repeat === "boolean" ? repeat : emits === "change" };
}
function canonical(value) {
    if (Array.isArray(value))
        return `[${value.map(canonical).join(",")}]`;
    if (!isRecord(value))
        return JSON.stringify(value);
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}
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
export const isSecretId = (id) => id.endsWith(SECRET);
export function actionId(surfaceId, epoch, nodeId, { name, key }, args, salt, secret = false, scope) {
    return `a_${digest(canonical([surfaceId, epoch ?? "", nodeId, name, key ?? args, ...(salt === undefined ? [] : [salt]), ...(scope === undefined ? [] : [[scope]])]))}${secret ? SECRET : ""}`;
}
export function readOutcome(value) {
    if (!isRecord(value) || !isOutcomeStatus(value.status))
        return undefined;
    const { status, message } = value;
    return typeof message === "string" && message ? { status, message: cut(message) } : { status };
}
export const corrects = (outcome, { status }) => OUTCOMES.indexOf(outcome.status) > OUTCOMES.indexOf(status);
export const isSettled = ({ status }) => isOutcomeStatus(status);
export const placeOf = (surfaceId, epoch, nodeId) => `${surfaceId} ${epoch ?? ""} ${nodeId}`;
export const placeOfRecord = ({ surfaceId, epoch, nodeId }) => placeOf(surfaceId, epoch, nodeId);
export class Ledger {
    entries = new Map();
    nodes = new Map();
    answers = new Map();
    max;
    constructor(max) { this.max = max; }
    get(id) { return this.entries.get(id); }
    all() { return this.entries.values(); }
    has(place) { return this.nodes.has(place); }
    last(place, test) {
        let found;
        for (const id of this.nodes.get(place) ?? []) {
            const entry = this.entries.get(id);
            if (test(entry))
                found = entry;
        }
        return found;
    }
    show(place, entry) {
        if (entry)
            this.answers.set(place, entry);
        else
            this.answers.delete(place);
    }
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
        const { id } = entry.record, place = placeOfRecord(entry.record), ids = this.nodes.get(place);
        this.entries.set(id, entry);
        if (ids)
            ids.add(id);
        else
            this.nodes.set(place, new Set([id]));
    }
    delete(entry, abort = true) {
        const { id } = entry.record, place = placeOfRecord(entry.record), ids = this.nodes.get(place);
        entry.cancelTimer?.();
        if (this.answers.get(place) === entry)
            this.answers.delete(place);
        this.entries.delete(id);
        if (ids?.delete(id) && !ids.size)
            this.nodes.delete(place);
        if (abort)
            entry.controller?.abort();
    }
}
export function resolveArguments(args, scope, read) {
    const out = {};
    let missing;
    for (const key of Object.keys(args)) {
        const raw = args[key], found = isInputRef(raw) ? read(raw.$input) : follow(raw, scope), value = isContent(found) ? raw : found;
        if (value === undefined)
            missing ??= key;
        else
            put(out, key, value);
    }
    return { args: deepFreeze(out), missing };
}
