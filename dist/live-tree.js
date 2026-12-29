import { arrayIndex, childOf, deepFreeze, freezeProps, entryBytes, equal, fail, Fault, isRecord, isStateName, jsonBytes, jsonDepth, parsePointer, put, reuse, sharedBytes } from "./protocol.js";
function ownProps(node) {
    const own = {};
    for (const key in node)
        if (key !== "id" && key !== "type" && key !== "children")
            put(own, key, node[key]);
    return own;
}
export class Entry {
    id;
    type;
    parent;
    kids;
    at;
    ids = undefined;
    snap = undefined;
    view = undefined;
    shown = undefined;
    links = undefined;
    born;
    changed = 0;
    placed = 0;
    listed = 0;
    settled = 0;
    kept = 0;
    wire;
    made;
    constructor(id, type, wire, props, parent, at, born) {
        this.id = id;
        this.type = type;
        this.parent = parent;
        this.kids = undefined;
        this.at = at;
        this.born = born;
        this.wire = wire;
        this.made = props;
    }
    get props() {
        if (this.made)
            return this.made;
        this.made = ownProps(this.wire);
        this.wire = undefined;
        return this.made;
    }
    set props(props) {
        this.made = props;
        this.wire = undefined;
    }
    get source() { return this.made ?? this.wire; }
}
const ABSENT = Object.freeze({ declared: false, initial: undefined, value: undefined, touched: false });
const cellBytes = (name, cell, { maxDataBytes, maxDepth }) => isDerived(name) ? typeof cell?.value === "string" ? cell.value.length : sharedBytes(cell?.value, maxDataBytes, jsonDepth(maxDepth))
    : cell && (cell.declared || cell.touched) ? entryBytes(name, cell.initial) + (cell.touched ? jsonBytes(cell.value) : 0) : 0;
export const isDerived = (name) => name[0] === "=";
export const seen = (name, cell) => !cell?.declared || (isDerived(name) && cell.value === null) ? undefined : cell.value;
const NONE = Object.freeze([]);
const NO_DATA = Object.freeze({});
const MAX_RUN = 4096;
export const isBinding = (value) => isRecord(value) && Object.hasOwn(value, "$bind") && typeof value.$bind === "string" && (value.$bind[0] === "/" || Object.keys(value).length === 1);
export const isInputRef = (value) => isRecord(value) && Object.hasOwn(value, "$input") && typeof value.$input === "string";
export function stateRef(value) {
    if (!isRecord(value) || typeof value.$state !== "string" || !Object.hasOwn(value, "$state"))
        return undefined;
    for (const key in value)
        if (key !== "$state")
            return undefined;
    return isDerived(value.$state) || isStateName(value.$state) ? value.$state : undefined;
}
function linksOf(source, keyed) {
    let links, whole = 0;
    const get = () => links ??= { paths: [], names: [], inputs: [], quick: undefined };
    const add = (value) => {
        if (typeof value !== "object" || value === null)
            return false;
        if (isBinding(value)) {
            const keys = parsePointer(value.$bind);
            if (keys)
                get().paths.push(keys);
            return true;
        }
        const name = stateRef(value);
        if (name === undefined)
            return false;
        get().names.push(name);
        return true;
    };
    for (const key in source) {
        const value = source[key];
        if (typeof value !== "object" || value === null) {
            if (keyed && key === "stateKey" && isStateName(value))
                get().names.push(value);
            continue;
        }
        if (Array.isArray(value))
            continue;
        if (add(value)) {
            if (links && links.paths.length + links.names.length === ++whole)
                links.quick = key;
            continue;
        }
        for (const inner in value)
            add(value[inner]);
        const args = key === "action" ? value.args : undefined;
        if (!isRecord(args))
            continue;
        for (const name in args) {
            const arg = args[name];
            if (!add(arg) && isInputRef(arg))
                get().inputs.push(arg.$input);
        }
    }
    if (links && (links.paths.length + links.names.length !== 1 || links.inputs.length))
        links.quick = undefined;
    return links;
}
class PathIndex {
    entries;
    below;
    add(keys, entry, at = 0) {
        if (at === keys.length)
            (this.entries ??= new Set()).add(entry);
        else {
            let next = (this.below ??= new Map()).get(keys[at]);
            if (!next)
                this.below.set(keys[at], next = new PathIndex());
            next.add(keys, entry, at + 1);
        }
    }
    delete(keys, entry, at = 0) {
        if (at === keys.length)
            this.entries?.delete(entry);
        else if (this.below?.get(keys[at])?.delete(keys, entry, at + 1))
            this.below.delete(keys[at]);
        return !this.entries?.size && !this.below?.size;
    }
    visit(keys, before, after, touch, at = 0) {
        if (before === after)
            return;
        if (this.entries?.size)
            touch(this.entries, before, after);
        if (at < keys.length)
            this.below?.get(keys[at])?.visit(keys, childOf(before, keys[at]), childOf(after, keys[at]), touch, at + 1);
        else if (this.below)
            for (const [key, next] of this.below)
                next.visit(keys, childOf(before, key), childOf(after, key), touch, at);
    }
}
function increasing(values) {
    const tails = [], before = new Array(values.length);
    for (let i = 0; i < values.length; i++) {
        let low = 0, high = tails.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (values[tails[middle]] < values[i])
                low = middle + 1;
            else
                high = middle;
        }
        before[i] = low ? tails[low - 1] : -1;
        tails[low] = i;
    }
    const kept = new Set();
    for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = before[i])
        kept.add(i);
    return kept;
}
function hasLongText(value, max) {
    if (typeof value === "string")
        return value.length > max;
    return typeof value === "object" && value !== null && Object.values(value).some((child) => hasLongText(child, max));
}
export class LiveTree {
    root;
    data;
    acting = new Set();
    senders = new Map();
    index = new Map();
    bound = new PathIndex();
    limits;
    rules;
    cells = new Map();
    named = new Map();
    names = 0;
    stateVersion = 0;
    stateBytes = 0;
    dataBytes = 0;
    stamp = 0;
    log;
    pool;
    fresh;
    paths;
    batch;
    invalid;
    longest = 0;
    open;
    constructor(id, limits, rules) {
        this.root = new Entry(id, "", undefined, {}, null, 0, 0);
        this.root.kids = [];
        this.limits = limits;
        this.rules = rules;
    }
    get size() { return this.index.size; }
    get(id) { return this.index.get(id); }
    entries() { return this.index.values(); }
    position(entry, kids = entry.parent.kids) {
        const { at } = entry;
        if (at < kids.length && kids[at] === entry)
            return at;
        for (let up = at + 1, down = Math.min(at, kids.length) - 1; up < kids.length || down >= 0; up++, down--) {
            if (up < kids.length && kids[up] === entry)
                return entry.at = up;
            if (down >= 0 && kids[down] === entry)
                return entry.at = down;
        }
        throw new Error("The child list lost a node");
    }
    childIds(entry) {
        if (entry.ids)
            return entry.ids;
        this.keep(entry);
        return entry.ids = entry.kids?.length ? Object.freeze(entry.kids.map((kid) => kid.id)) : NONE;
    }
    snapshot(entry = this.root) {
        if (entry.snap)
            return entry.snap;
        this.keep(entry);
        const { source } = entry, node = { id: entry.id, type: entry.type };
        for (const key in source)
            if (key !== "id" && key !== "type" && key !== "children")
                put(node, key, deepFreeze(source[key]));
        if (entry.kids)
            node.children = Object.freeze(entry.kids.map((kid) => this.snapshot(kid)));
        return entry.snap = Object.freeze(node);
    }
    viewOf(entry) {
        this.keep(entry);
        const props = { ...entry.props };
        put(props, entry.links.quick, entry.shown);
        entry.shown = undefined;
        return entry.view = Object.freeze({ id: entry.id, type: entry.type, props: freezeProps(props) });
    }
    cell(name) { return this.cells.get(name); }
    local(name) {
        const cell = this.cells.get(name);
        return cell?.declared ? cell : undefined;
    }
    allCells() { return this.cells; }
    get hasState() { return this.names > 0; }
    hold() { this.open = { stamp: ++this.stamp, marks: [], log: undefined, pool: undefined, fresh: undefined }; }
    seal() { this.open = undefined; }
    keep(entry) {
        const { open } = this;
        if (!open || entry.kept === open.stamp || entry.born === open.stamp)
            return;
        entry.kept = open.stamp;
        open.marks.push({ entry, view: entry.view, shown: entry.shown, snap: entry.snap, ids: entry.ids, links: entry.links, acting: this.acting.has(entry) });
    }
    revert() {
        const { open } = this;
        if (!open)
            return;
        this.open = undefined;
        const { stamp, marks, log, pool, fresh } = open;
        for (let i = marks.length - 1; i >= 0; i--) {
            const mark = marks[i], { entry } = mark;
            if (!entry) {
                const { list, was, views } = mark;
                for (let at = mark.from; at < mark.to; at++) {
                    list[at].view = undefined;
                    list[at].shown = was;
                }
                for (let at = 0; at < views.length; at += 2) {
                    const one = views[at];
                    one.view = views[at + 1];
                    one.shown = undefined;
                }
                continue;
            }
            if (entry.links !== mark.links) {
                this.unlink(entry);
                if (mark.links)
                    this.attach(entry, mark.links);
            }
            if (mark.acting)
                this.acting.add(entry);
            else
                this.acting.delete(entry);
            entry.view = mark.view;
            entry.shown = mark.shown;
            entry.snap = mark.snap;
            entry.ids = mark.ids;
        }
        if (log)
            for (let i = log.length - 1; i >= 0; i--)
                this.undo(log[i]);
        if (fresh)
            for (const entry of fresh) {
                this.unlink(entry);
                this.index.delete(entry.id);
            }
        if (pool) {
            for (const entry of pool.values())
                if (entry.born !== stamp) {
                    this.index.set(entry.id, entry);
                    this.adopt(entry);
                }
            this.adopt(this.root);
        }
    }
    apply(patch, longest = 0) {
        return this.run(longest, () => {
            for (let i = 0; i < patch.length; i++) {
                try {
                    this.step(patch[i]);
                }
                catch (error) {
                    throw error instanceof Fault ? new Fault(error.code, `${error.message} in operation ${i}`) : error;
                }
            }
        });
    }
    reset({ children, data, state }, longest = 0) {
        return this.run(longest, () => {
            for (const kid of this.root.kids)
                this.release(kid);
            this.arrange(this.root, children, 1);
            this.note({ op: "data", data: this.data, bytes: this.dataBytes });
            this.data = data === undefined ? undefined : reuse(this.data, data);
            this.dataBytes = jsonBytes(data);
            this.paths = [[]];
            if (state || this.cells.size)
                this.redeclare(state);
            this.checkData();
        });
    }
    run(longest, work) {
        this.hold();
        this.longest = longest;
        const open = this.open;
        let done = false;
        try {
            work();
            this.place();
            const commit = this.commit();
            done = true;
            return commit;
        }
        finally {
            if (!done)
                this.place();
            open.log = this.log;
            open.pool = this.pool;
            open.fresh = this.fresh;
            if (!done)
                this.revert();
            this.log = this.pool = this.fresh = this.paths = this.invalid = this.batch = undefined;
        }
    }
    note(record) {
        if (this.log)
            this.log.push(record);
        else
            this.log = [record];
    }
    undo(record) {
        if (record.op === "data") {
            this.data = record.data;
            this.dataBytes = record.bytes;
            return;
        }
        if (record.op === "cell") {
            if (record.cell)
                this.cells.set(record.name, record.cell);
            else
                this.cells.delete(record.name);
            if (!record.cell?.declared)
                this.names--;
            this.stateBytes = record.bytes;
            return;
        }
        if (record.op === "cells") {
            this.cells = record.cells;
            this.names = record.names;
            this.stateBytes = record.bytes;
            return;
        }
        if (record.op === "insert")
            return void record.into.kids.splice(record.start, record.items.length);
        const { entry } = record;
        if (record.op === "props") {
            entry.type = record.type;
            entry.props = record.props;
        }
        else if (record.op === "kids")
            entry.kids = record.kids;
        else {
            if (record.op === "move")
                record.into.kids.splice(this.position(entry, record.into.kids), 1);
            record.parent.kids.splice(record.at, 0, entry);
            entry.parent = record.parent;
            entry.at = record.at;
        }
    }
    adopt(entry) {
        entry.kids?.forEach((kid, at) => {
            kid.parent = entry;
            kid.at = at;
        });
    }
    each(entry, visit) {
        visit(entry);
        if (entry.kids)
            for (const kid of entry.kids)
                this.each(kid, visit);
    }
    step(op) {
        if (op.op === "insert")
            return this.insert(op.parentId, op.index, op.node);
        if (this.batch)
            this.place();
        if (op.op === "data")
            return this.write(op.path, Object.hasOwn(op, "value") ? op.value : undefined);
        if (op.op === "state")
            return this.declare(op.name, op.value);
        const entry = this.index.get(op.nodeId);
        if (!entry)
            return fail(op.nodeId === this.root.id ? "invalid_target" : "unknown_node", op.nodeId === this.root.id
                ? `The surface itself cannot be the target` : `Unknown node "${op.nodeId}"`);
        if (op.op === "set")
            this.set(entry, op.props, op.unset);
        else if (op.op === "append") {
            const prop = op.prop ?? "text", text = Object.hasOwn(entry.props, prop) ? entry.props[prop] : undefined;
            if (typeof text !== "string")
                return fail("invalid_target", `Property "${prop}" of "${entry.id}" is not a string`);
            if (!op.text)
                return;
            if (text.length + op.text.length > this.limits.maxTextLength)
                fail("max_text", `Node "${entry.id}" gets text longer than ${this.limits.maxTextLength} characters`);
            const next = { ...entry.props };
            put(next, prop, text + op.text);
            this.setProps(entry, entry.type, next);
        }
        else if (op.op === "remove") {
            const parent = entry.parent, at = this.position(entry);
            this.release(entry);
            parent.kids.splice(at, 1);
            this.note({ op: "remove", entry, parent, at });
        }
        else if (op.op === "move")
            this.move(entry, op.parentId, op.index);
        else {
            if (op.node.id !== entry.id)
                fail("replacement_id_mismatch", `The replacement of "${entry.id}" has the id "${op.node.id}"`);
            if (!entry.kids && !op.node.children)
                return this.renew(entry, op.node);
            this.release(entry);
            this.admit(op.node, entry.parent, entry.at, this.depth(entry.parent) + 1);
        }
    }
    insert(parentId, index, node) {
        const parent = this.container(parentId), kids = parent.kids;
        let batch = this.batch;
        if (batch && batch.parent !== parent)
            batch = this.place();
        const total = kids.length + (batch ? batch.items.length : 0), at = index ?? total;
        if (at > total)
            fail("out_of_range", `Index ${at} is past the ${total} children of "${parent.id}"`);
        if (batch && (at < batch.start || at > batch.start + batch.items.length || batch.items.length >= MAX_RUN))
            batch = this.place();
        batch ??= this.batch = { parent, depth: this.depth(parent) + 1, start: at, items: [] };
        const entry = this.admit(node, parent, at, batch.depth), { start, items } = batch;
        if (at === start + items.length)
            items.push(entry);
        else
            items.splice(at - start, 0, entry);
    }
    place() {
        const { batch } = this;
        if (!batch)
            return undefined;
        this.batch = undefined;
        const { parent, start, items } = batch, kids = parent.kids;
        if (!items.length)
            return undefined;
        if (start === kids.length)
            for (const entry of items)
                kids.push(entry);
        else
            kids.splice(start, 0, ...items);
        for (let i = 0; i < items.length; i++)
            items[i].at = start + i;
        this.note({ op: "insert", entry: items[0], into: parent, start, items });
        return undefined;
    }
    container(id) {
        const parent = id === this.root.id ? this.root : this.index.get(id);
        if (!parent)
            return fail("unknown_node", `Unknown parent "${id}"`);
        if (!this.rules.container(parent.type))
            fail("invalid_target", `Node "${id}" takes no children`);
        if (!parent.kids) {
            this.note({ op: "kids", entry: parent, kids: undefined });
            parent.kids = [];
        }
        return parent;
    }
    depth(entry) {
        let depth = 0;
        for (let up = entry.parent; up; up = up.parent)
            depth++;
        return depth;
    }
    move(entry, parentId, index) {
        const parent = this.container(parentId), from = entry.parent;
        for (let up = parent; up; up = up.parent) {
            if (up === entry)
                fail("invalid_move", `Node "${entry.id}" cannot move into itself`);
        }
        const room = parent.kids.length - (parent === from ? 1 : 0), at = index ?? room;
        if (at > room)
            fail("out_of_range", `Index ${at} is past the ${room} other children of "${parent.id}"`);
        const was = this.position(entry);
        if (parent === from && was === at)
            return;
        const depth = this.depth(parent) + 1;
        if (depth > this.depth(entry))
            this.checkDepth(entry, depth);
        from.kids.splice(was, 1);
        parent.kids.splice(at, 0, entry);
        entry.parent = parent;
        entry.at = at;
        this.note({ op: "move", entry, parent: from, at: was, into: parent });
    }
    checkDepth(entry, depth) {
        if (depth > this.limits.maxDepth)
            fail("max_depth", `Node "${entry.id}" is deeper than ${this.limits.maxDepth} levels`);
        if (entry.kids)
            for (const kid of entry.kids)
                this.checkDepth(kid, depth + 1);
    }
    set(entry, props, unset) {
        let next;
        if (unset?.some((key) => Object.hasOwn(entry.props, key))) {
            next = {};
            for (const key of Object.keys(entry.props))
                if (!unset.includes(key))
                    put(next, key, entry.props[key]);
        }
        if (props)
            for (const key of Object.keys(props)) {
                const now = next ?? entry.props;
                if (Object.hasOwn(now, key) && equal(now[key], props[key]))
                    continue;
                if (!this.rules.accepts(entry.type, key, props[key]))
                    (this.invalid ??= []).push(entry.id);
                else {
                    this.checkText(entry.id, props[key]);
                    put(next ??= { ...entry.props }, key, reuse(Object.hasOwn(now, key) ? now[key] : undefined, props[key]));
                }
            }
        if (next)
            this.setProps(entry, entry.type, next);
    }
    setProps(entry, type, props) {
        if (entry.changed !== this.stamp) {
            if (entry.shown !== undefined)
                this.viewOf(entry);
            this.note({ op: "props", entry, type: entry.type, props: entry.props });
        }
        entry.changed = this.stamp;
        entry.type = type;
        entry.props = props;
    }
    checkText(id, value) {
        if (this.longest > this.limits.maxTextLength && hasLongText(value, this.limits.maxTextLength)) {
            fail("max_text", `Node "${id}" has text longer than ${this.limits.maxTextLength} characters`);
        }
    }
    release(entry) {
        const pool = this.pool ??= new Map();
        this.each(entry, (node) => {
            this.index.delete(node.id);
            pool.set(node.id, node);
        });
    }
    admit(node, parent, at, depth) {
        const { id, type, children } = node;
        if (depth > this.limits.maxDepth)
            fail("max_depth", `Node "${id}" is deeper than ${this.limits.maxDepth} levels`);
        if (id === this.root.id || this.index.has(id))
            fail("duplicate_id", `Node id "${id}" exists already`);
        if (this.index.size >= this.limits.maxNodes)
            fail("max_nodes", `The surface has more than ${this.limits.maxNodes} nodes`);
        let entry = this.pool?.get(id);
        if (entry) {
            this.renew(entry, node);
            entry.parent = parent;
            entry.at = at;
        }
        else {
            const own = children || this.longest > this.limits.maxTextLength ? ownProps(node) : undefined;
            if (own)
                this.checkText(id, own);
            entry = new Entry(id, type, node, own, parent, at, this.stamp);
            (this.fresh ??= []).push(entry);
        }
        this.index.set(id, entry);
        if (children)
            this.arrange(entry, children, depth + 1);
        else if (entry.kids) {
            this.note({ op: "kids", entry, kids: entry.kids });
            entry.kids = undefined;
        }
        return entry;
    }
    renew(entry, node) {
        const own = ownProps(node);
        this.checkText(node.id, own);
        const props = reuse(entry.props, own);
        if (props !== entry.props || node.type !== entry.type)
            this.setProps(entry, node.type, props);
    }
    arrange(entry, children, depth) {
        const old = entry.kids, kids = [];
        for (let at = 0; at < children.length; at++)
            kids.push(this.admit(children[at], entry, at, depth));
        if (old && old.length === kids.length && old.every((kid, i) => kid === kids[i]))
            return;
        if (old || entry.born !== this.stamp)
            this.note({ op: "kids", entry, kids: old });
        entry.kids = kids;
    }
    write(path, value) {
        const keys = parsePointer(path);
        if (!keys)
            return fail("invalid_path", `The path is not a JSON pointer such as "/total" with at most 64 keys`);
        const before = this.data, bytes = this.dataBytes;
        const root = keys.length && before === undefined ? NO_DATA : before, next = this.put(root, keys, 0, value);
        if (next === root)
            return;
        if (root !== before)
            this.dataBytes += 2;
        this.note({ op: "data", data: before, bytes });
        this.data = next;
        this.checkData();
    }
    put(node, keys, at, value) {
        if (at === keys.length) {
            this.dataBytes += jsonBytes(value) - jsonBytes(node);
            this.mark(keys);
            return value === undefined ? undefined : reuse(node, value);
        }
        const key = keys[at], last = at === keys.length - 1;
        const missing = () => fail("invalid_path", `The data has no place "/${keys.slice(0, at + 1).join("/").slice(0, 200)}"`);
        if (Array.isArray(node)) {
            let copy;
            if (!Object.isFrozen(node))
                copy = node.slice();
            else {
                copy = new Array(node.length);
                for (let i = 0; i < node.length; i++)
                    copy[i] = node[i];
            }
            if (key === "-" && last && value !== undefined) {
                this.dataBytes += jsonBytes(value) + 1;
                this.mark([...keys.slice(0, at), String(node.length)]);
                copy.push(value);
            }
            else {
                const index = arrayIndex(key, node.length);
                if (index < 0)
                    return missing();
                if (last && value === undefined) {
                    this.dataBytes -= jsonBytes(node[index]) + 1;
                    this.mark(keys.slice(0, at));
                    copy.splice(index, 1);
                }
                else
                    copy[index] = this.put(node[index], keys, at + 1, value);
            }
            return copy;
        }
        if (!isRecord(node))
            return missing();
        const own = Object.hasOwn(node, key);
        if (!own && !last)
            return missing();
        if (last && value === undefined) {
            if (!own)
                return node;
            this.dataBytes -= entryBytes(key, node[key]);
            this.mark(keys);
            const copy = {};
            for (const name of Object.keys(node))
                if (name !== key)
                    put(copy, name, node[name]);
            return copy;
        }
        if (!own)
            this.dataBytes += entryBytes(key, undefined);
        const next = { ...node };
        put(next, key, this.put(own ? node[key] : undefined, keys, at + 1, value));
        return next;
    }
    mark(keys) { (this.paths ??= []).push(keys); }
    checkData() {
        if (this.dataBytes + this.stateBytes > this.limits.maxDataBytes)
            fail("max_data", `The surface data is larger than ${this.limits.maxDataBytes} bytes`);
    }
    declare(name, value) {
        const old = this.cells.get(name);
        if (old?.declared && equal(old.initial, value))
            return;
        this.note({ op: "cell", name, cell: old, bytes: this.stateBytes });
        this.define(name, reuse(old?.initial, value), old);
        this.checkData();
    }
    define(name, initial, old) {
        if (!old?.declared)
            this.names++;
        const cell = old?.touched ? { ...old, declared: true, initial } : { declared: true, initial, value: initial, touched: false };
        this.stateBytes += cellBytes(name, cell, this.limits) - cellBytes(name, old, this.limits);
        this.cells.set(name, cell);
        this.stateVersion++;
        if (this.names > this.maxState)
            fail("max_data", `The surface declares more than ${this.maxState} local values`);
    }
    get maxState() { return this.limits.maxState ?? 256; }
    redeclare(state) {
        const old = this.cells;
        this.note({ op: "cells", cells: old, names: this.names, bytes: this.stateBytes });
        this.cells = new Map();
        this.names = this.stateBytes = 0;
        this.stateVersion++;
        for (const [name, cell] of old)
            if (cell.touched) {
                const waiting = { ...cell, declared: false, initial: undefined };
                this.cells.set(name, waiting);
                this.stateBytes += cellBytes(name, waiting, this.limits);
            }
        for (const name in state) {
            const before = old.get(name), kept = this.cells.get(name);
            this.define(name, reuse(before?.initial, state[name]), kept);
        }
    }
    assign(values) {
        const next = [];
        let { names, stateBytes, cells: { size } } = this;
        for (const [name, write] of values) {
            const old = this.cells.get(name) ?? ABSENT, derived = isDerived(name);
            const cell = write === null ? { declared: old.declared, initial: old.initial, value: old.initial, touched: false }
                : write.touched ? { declared: old.declared, initial: old.initial, value: write.value, touched: true, text: write.text, by: write.by } : { declared: true, initial: write.value, value: write.value, touched: false };
            if (old === ABSENT)
                size++;
            if (!derived && cell.declared && !old.declared)
                names++;
            stateBytes += cellBytes(name, cell, this.limits) - cellBytes(name, old, this.limits);
            next.push([name, old, cell]);
        }
        if (names > this.maxState || size > 2 * this.maxState + 1024 || (stateBytes > this.stateBytes && this.dataBytes + stateBytes > this.limits.maxDataBytes))
            return undefined;
        if (this.open) {
            (this.open.log ??= []).push({ op: "cells", cells: this.cells, names: this.names, bytes: this.stateBytes });
            this.cells = new Map(this.cells);
        }
        this.names = names;
        this.stateBytes = stateBytes;
        this.stamp++;
        const updated = [];
        for (const [name, , cell] of next) {
            if (cell.declared || cell.touched)
                this.cells.set(name, cell);
            else
                this.cells.delete(name);
            if (!isDerived(name))
                this.stateVersion++;
        }
        for (const [name, old] of next)
            this.restate(name, old, updated);
        return updated;
    }
    restate(name, old, updated) {
        const readers = this.named.get(name), now = this.cells.get(name);
        if (!readers || old === now)
            return;
        const was = !!old?.declared, is = !!now?.declared;
        this.touch(readers, seen(name, old), seen(name, now), updated, was !== is || old?.text !== now?.text || old?.touched !== now?.touched);
    }
    attached(entry) { return this.index.get(entry.id) === entry; }
    link(entry) {
        const acts = this.rules.acts(entry.type), links = linksOf(entry.source, this.rules.keyed(entry.type));
        if (links?.quick !== undefined && !this.rules.quick(entry.type, entry.source, links.quick))
            links.quick = undefined;
        if (!acts && !links)
            return;
        this.keep(entry);
        if (acts)
            this.acting.add(entry);
        if (links)
            this.attach(entry, links);
    }
    attach(entry, links) {
        entry.links = links;
        for (const keys of links.paths)
            this.bound.add(keys, entry);
        for (const name of links.names) {
            const readers = this.named.get(name);
            if (readers)
                readers.add(entry);
            else
                this.named.set(name, new Set([entry]));
        }
        for (const id of links.inputs) {
            const senders = this.senders.get(id);
            if (senders)
                senders.add(entry);
            else
                this.senders.set(id, new Set([entry]));
        }
    }
    unlink(entry) {
        this.keep(entry);
        this.acting.delete(entry);
        const { links } = entry;
        if (!links)
            return;
        entry.links = undefined;
        for (const keys of links.paths)
            this.bound.delete(keys, entry);
        for (const name of links.names) {
            const readers = this.named.get(name);
            if (readers?.delete(entry) && !readers.size)
                this.named.delete(name);
        }
        for (const id of links.inputs) {
            const senders = this.senders.get(id);
            if (senders?.delete(entry) && !senders.size)
                this.senders.delete(id);
        }
    }
    stale(entry) {
        for (let up = entry; up && (up === entry || up.snap); up = up.parent)
            if (up.snap) {
                this.keep(up);
                up.snap = undefined;
            }
    }
    moved(entry, placed) {
        if (entry.placed === this.stamp || (this.pool && !this.attached(entry)) || (entry.born === this.stamp && entry.parent.born === this.stamp))
            return;
        entry.placed = this.stamp;
        placed.push(entry);
    }
    reorder(entry) {
        if (entry.ids)
            this.keep(entry);
        entry.ids = undefined;
        this.stale(entry);
    }
    commit() {
        const { stamp, log, pool, fresh } = this, first = log?.[0];
        if (first?.op === "props" && log.length === 1 && !pool && !fresh) {
            return { placed: NONE, removed: NONE, updated: this.refresh(first, true) ? [first.entry] : [], fresh: NONE, invalid: this.invalid ?? NONE };
        }
        const placed = [], updated = [];
        let removed, before, toggled, named;
        if (log)
            for (const record of log) {
                if (record.op === "data")
                    before ??= record;
                else if (record.op === "cell") {
                    if (!(named ??= new Map()).has(record.name))
                        named.set(record.name, record.cell);
                }
                else if (record.op === "cells") {
                    named = new Map(record.cells);
                    for (const name of this.cells.keys())
                        if (!named.has(name))
                            named.set(name, undefined);
                }
                else if (record.op === "insert") {
                    for (const entry of record.items)
                        this.moved(entry, placed);
                    this.reorder(record.into);
                }
                else if (record.op === "props") {
                    if (this.refresh(record)) {
                        record.entry.listed = stamp;
                        updated.push(record.entry);
                    }
                }
                else if (record.op === "kids") {
                    const { entry, kids } = record;
                    this.settle(entry, kids, placed);
                    if (!kids !== !entry.kids && entry.born !== stamp && this.attached(entry))
                        (toggled ??= new Set()).add(entry);
                }
                else {
                    if (record.op !== "remove")
                        this.moved(record.entry, placed);
                    this.reorder(record.parent);
                    if (record.op === "move")
                        this.reorder(record.into);
                }
            }
        if (toggled) {
            for (const entry of updated)
                toggled.delete(entry);
            for (const entry of toggled) {
                entry.listed = stamp;
                updated.push(entry);
            }
        }
        if (fresh)
            for (const entry of fresh)
                if (!pool || this.attached(entry))
                    this.link(entry);
        if (pool)
            for (const entry of pool.values()) {
                if (this.attached(entry)) {
                    if (entry.parent.born === stamp)
                        this.moved(entry, placed);
                }
                else if (entry.born !== stamp) {
                    this.unlink(entry);
                    (removed ??= []).push(entry.id);
                }
            }
        if (before) {
            const touch = (entries, was, is) => this.touch(entries, was, is, updated, false);
            for (const keys of this.paths ?? NONE)
                this.bound.visit(keys, before.data, this.data, touch);
        }
        let declared;
        if (named)
            for (const [name, cell] of named) {
                if (!cell?.declared && this.local(name))
                    (declared ??= new Set()).add(name);
                this.restate(name, cell, updated);
            }
        if (placed.length > 1 && inOrder(placed))
            placed.reverse();
        else if (placed.length > 1) {
            const order = placed.map((entry) => ({ entry, depth: this.depth(entry), at: this.position(entry) }));
            order.sort((a, b) => a.depth - b.depth || b.at - a.at);
            order.forEach(({ entry }, i) => { placed[i] = entry; });
        }
        return { placed: placed.length ? Object.freeze(placed.map((entry) => entry.id)) : NONE, removed: removed ? Object.freeze(removed) : NONE,
            updated, fresh: (pool ? fresh?.filter((entry) => this.attached(entry)) : fresh) ?? NONE, invalid: this.invalid ?? NONE, declared };
    }
    refresh({ entry, type, props }, once = false) {
        if (entry.born === this.stamp || !this.attached(entry))
            return false;
        if (!once && entry.type === type && equal(entry.props, props)) {
            entry.props = props;
            return false;
        }
        this.stale(entry);
        if (entry.links || entry.type !== type)
            this.unlink(entry);
        this.link(entry);
        return true;
    }
    settle(entry, old, placed) {
        if (!this.attached(entry) && entry !== this.root)
            return;
        const was = new Map(old?.map((kid, at) => [kid, at])), stayed = [];
        for (const kid of entry.kids ?? NONE) {
            if (was.has(kid))
                stayed.push(kid);
            else
                this.moved(kid, placed);
        }
        const kept = increasing(stayed.map((kid) => was.get(kid)));
        stayed.forEach((kid, i) => { if (!kept.has(i))
            this.moved(kid, placed); });
        this.reorder(entry);
    }
    touch(entries, before, after, updated, other) {
        const { stamp, rules, open } = this;
        let group, old;
        let same, type, prop, look, usable = false, equalLook = false;
        for (const entry of entries) {
            if (entry.listed === stamp || entry.born === stamp)
                continue;
            const { quick } = entry.links;
            if (quick !== undefined && !other) {
                if (type !== entry.type || prop !== quick) {
                    type = entry.type;
                    prop = quick;
                    if (group) {
                        group.to = updated.length;
                        group = undefined;
                    }
                    const was = old = rules.fit(type, prop, before);
                    look = rules.fit(type, prop, after);
                    usable = was !== undefined && look !== undefined;
                    equalLook = usable && equal(was, look);
                }
                if (usable) {
                    if (equalLook)
                        continue;
                    if (!group && open)
                        open.marks.push(group = { list: updated, from: updated.length, to: 0, was: old, views: [] });
                    if (group && entry.shown === undefined)
                        group.views.push(entry, entry.view);
                    entry.view = undefined;
                    entry.shown = look;
                    entry.settled = entry.listed = stamp;
                    updated.push(entry);
                    continue;
                }
            }
            if (!other && (same ??= equal(before, after)))
                continue;
            if (entry.shown !== undefined)
                this.viewOf(entry);
            if (group) {
                group.to = updated.length;
                group = undefined;
            }
            entry.listed = stamp;
            updated.push(entry);
        }
        if (group)
            group.to = updated.length;
    }
    isSettled(entry) { return entry.settled === this.stamp; }
}
function inOrder(entries) {
    const { parent } = entries[0], kids = parent.kids;
    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry.parent !== parent || kids[entry.at] !== entry || (i && entry.at <= entries[i - 1].at))
            return false;
    }
    return true;
}
