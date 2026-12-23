// The store of one surface: mutable child order, position hints, an undo log and lazy snapshots.
// It runs no host code, so nobody can read it during a transaction. The cost of a change follows the change, not the list.
import { arrayIndex, entryBytes, equal, fail, Fault, isRecord, jsonBytes, lookup, parsePointer, put, reuse } from "./protocol.js";
const NONE = Object.freeze([]);
const NO_DATA = Object.freeze({});
/** Keys beside `$bind` are skipped, like every key that this version does not know. Without a pointer such an object is ordinary content. */
export const isBinding = (value) => isRecord(value) && Object.hasOwn(value, "$bind") && typeof value.$bind === "string" && (value.$bind[0] === "/" || Object.keys(value).length === 1);
export const isInputRef = (value) => isRecord(value) && Object.hasOwn(value, "$input") && typeof value.$input === "string";
/** A binding is a whole property, a value directly inside an object property, or a value of `action.args`. Never deeper. */
function linksOf(props) {
    let links;
    const add = (value) => {
        if (isBinding(value))
            (links ??= { paths: [], inputs: [] }).paths.push(value.$bind);
        else
            return false;
        return true;
    };
    for (const key in props) {
        const value = props[key];
        if (typeof value !== "object" || value === null || Array.isArray(value) || add(value))
            continue;
        for (const inner of Object.values(value))
            add(inner);
        const args = key === "action" ? value.args : undefined;
        if (!isRecord(args))
            continue;
        for (const arg of Object.values(args)) {
            if (!add(arg) && isInputRef(arg))
                (links ??= { paths: [], inputs: [] }).inputs.push(arg.$input);
        }
    }
    return links;
}
/** Pointer to nodes, as a trie: a change of the data finds the nodes above, at and below its path without a scan. */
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
    /** Returns true when nothing is left here. */
    delete(keys, entry, at = 0) {
        if (at === keys.length)
            this.entries?.delete(entry);
        else if (this.below?.get(keys[at])?.delete(keys, entry, at + 1))
            this.below.delete(keys[at]);
        return !this.entries?.size && !this.below?.size;
    }
    visit(keys, out, at = 0) {
        if (this.entries)
            for (const entry of this.entries)
                out.add(entry);
        if (at < keys.length)
            this.below?.get(keys[at])?.visit(keys, out, at + 1);
        else if (this.below)
            for (const next of this.below.values())
                next.visit(keys, out, at);
    }
}
/** Positions in `values` of one longest increasing subsequence. */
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
    /** Nodes whose component can start an action. */
    acting = new Set();
    /** Input node id to the nodes whose action sends its value. */
    senders = new Map();
    index = new Map();
    bound = new PathIndex();
    limits;
    rules;
    dataBytes = 0;
    stamp = 0;
    // One transaction. Empty parts stay undefined, because most events change one property of one node.
    log;
    /** Entries that left the index. An entry comes back when its id does, so a node keeps identity. */
    pool;
    fresh;
    paths;
    invalid;
    longest = 0;
    constructor(id, limits, rules) {
        this.root = { id, type: "", props: {}, parent: null, kids: [], at: 0, ids: undefined, snap: undefined, view: undefined, links: undefined, born: 0, changed: 0, placed: 0 };
        this.limits = limits;
        this.rules = rules;
    }
    get size() { return this.index.size; }
    get(id) { return this.index.get(id); }
    entries() { return this.index.values(); }
    // ---------------------------------------------------------------- reading
    /** Usually the hint is right or a few steps off, because only siblings before it moved. */
    position(entry, kids = entry.parent.kids) {
        if (kids[entry.at] === entry)
            return entry.at;
        for (let step = 1;; step++) {
            if (kids[entry.at + step] === entry)
                return entry.at += step;
            if (kids[entry.at - step] === entry)
                return entry.at -= step;
            if (entry.at + step >= kids.length && entry.at - step < 0)
                throw new Error("The child list lost a node");
        }
    }
    childIds(entry) {
        return entry.ids ??= entry.kids?.length ? Object.freeze(entry.kids.map((kid) => kid.id)) : NONE;
    }
    snapshot(entry = this.root) {
        if (entry.snap)
            return entry.snap;
        const node = { id: entry.id, type: entry.type, ...entry.props };
        return entry.snap = Object.freeze(entry.kids ? { ...node, children: Object.freeze(entry.kids.map((kid) => this.snapshot(kid))) } : node);
    }
    // ---------------------------------------------------------------- transactions
    /** Applies every operation or none. Throws a Fault after it restored the state. */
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
    /** Takes a full snapshot. Nodes are matched by id, and what did not change stays the same object. */
    reset(children, data, longest = 0) {
        return this.run(longest, () => {
            for (const kid of this.root.kids)
                this.release(kid);
            this.arrange(this.root, children, 1);
            this.note({ op: "data", data: this.data, bytes: this.dataBytes });
            this.data = data === undefined ? undefined : reuse(this.data, data);
            this.dataBytes = jsonBytes(data);
            this.paths = [[]];
            this.checkData();
        });
    }
    run(longest, work) {
        this.stamp++;
        this.longest = longest;
        try {
            work();
            return this.commit();
        }
        catch (error) {
            if (this.log)
                for (let i = this.log.length - 1; i >= 0; i--)
                    this.undo(this.log[i]);
            if (this.fresh)
                for (const { id } of this.fresh)
                    this.index.delete(id);
            if (this.pool) {
                for (const entry of this.pool.values())
                    if (entry.born !== this.stamp) {
                        this.index.set(entry.id, entry);
                        this.adopt(entry);
                    }
                this.adopt(this.root);
            }
            throw error;
        }
        finally {
            this.log = this.pool = this.fresh = this.paths = this.invalid = undefined;
        }
    }
    note(record) {
        if (this.log)
            this.log.push(record);
        else
            this.log = [record];
    }
    /** Puts lists, properties and data back. A later operation can have given the entry another parent, so each record names its list.
     * The index and the parents of pooled entries follow once at the end. */
    undo(record) {
        if (record.op === "data") {
            this.data = record.data;
            this.dataBytes = record.bytes;
            return;
        }
        const { entry } = record;
        if (record.op === "props") {
            entry.type = record.type;
            entry.props = record.props;
        }
        else if (record.op === "kids")
            entry.kids = record.kids;
        else {
            if (record.op !== "remove")
                record.into.kids.splice(this.position(entry, record.into.kids), 1);
            if (record.op === "insert")
                return;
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
    // ---------------------------------------------------------------- operations
    step(op) {
        if (op.op === "data")
            return this.write(op.path, Object.hasOwn(op, "value") ? op.value : undefined);
        if (op.op === "insert") {
            const parent = this.container(op.parentId), kids = parent.kids, at = op.index ?? kids.length;
            if (at > kids.length)
                fail("out_of_range", `Index ${at} is past the ${kids.length} children of "${parent.id}"`);
            const entry = this.admit(op.node, parent, at, this.depth(parent) + 1);
            kids.splice(at, 0, entry);
            this.note({ op: "insert", entry, into: parent });
            return;
        }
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
            this.setProps(entry, entry.type, Object.freeze(next));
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
    container(id) {
        const parent = id === this.root.id ? this.root : this.index.get(id);
        if (!parent)
            return fail("unknown_node", `Unknown parent "${id}"`);
        // A start can give such a node an empty list. That does not make it a container.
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
                // The last good value stays.
                if (!this.rules.accepts(entry.type, key, props[key]))
                    (this.invalid ??= []).push(entry.id);
                else {
                    this.checkText(entry.id, props[key]);
                    put(next ??= { ...entry.props }, key, reuse(Object.hasOwn(now, key) ? now[key] : undefined, props[key]));
                }
            }
        if (next)
            this.setProps(entry, entry.type, Object.freeze(next));
    }
    setProps(entry, type, props) {
        if (entry.changed !== this.stamp)
            this.note({ op: "props", entry, type: entry.type, props: entry.props });
        entry.changed = this.stamp;
        entry.type = type;
        entry.props = props;
    }
    checkText(id, value) {
        if (this.longest > this.limits.maxTextLength && hasLongText(value, this.limits.maxTextLength)) {
            fail("max_text", `Node "${id}" has text longer than ${this.limits.maxTextLength} characters`);
        }
    }
    /** Takes a subtree out of the index. `admit` finds its entries again by id. */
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
            const { id: _id, type: _type, children: _children, ...own } = node;
            this.checkText(id, own);
            entry = { id, type, props: Object.freeze(own), parent, kids: undefined, at, ids: undefined, snap: undefined, view: undefined, links: undefined, born: this.stamp, changed: 0, placed: 0 };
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
    /** Gives an entry the type and the properties of a wire node. */
    renew(entry, { id, type, children: _children, ...own }) {
        this.checkText(id, own);
        const props = reuse(entry.props, own);
        if (props !== entry.props || type !== entry.type)
            this.setProps(entry, type, Object.freeze(props));
    }
    arrange(entry, children, depth) {
        const old = entry.kids, kids = children.map((child, at) => this.admit(child, entry, at, depth));
        if (old && old.length === kids.length && old.every((kid, i) => kid === kids[i]))
            return;
        // The first list of a new node needs no record. A later one does: earlier records can name the old list.
        if (old || entry.born !== this.stamp)
            this.note({ op: "kids", entry, kids: old });
        entry.kids = kids;
    }
    // ---------------------------------------------------------------- data
    write(path, value) {
        const keys = parsePointer(path);
        if (!keys)
            return fail("invalid_path", `The path is not a JSON pointer such as "/total" with at most 64 keys`);
        const before = this.data, bytes = this.dataBytes;
        // No data at all counts as an empty object, so a producer can start without it.
        const root = keys.length && before === undefined ? NO_DATA : before, next = this.place(root, keys, 0, value);
        if (next === root)
            return;
        if (root !== before)
            this.dataBytes += 2;
        this.note({ op: "data", data: before, bytes });
        this.data = next;
        this.checkData();
    }
    place(node, keys, at, value) {
        if (at === keys.length) {
            this.dataBytes += jsonBytes(value) - jsonBytes(node);
            this.mark(keys);
            return value === undefined ? undefined : reuse(node, value);
        }
        const key = keys[at], last = at === keys.length - 1;
        const missing = () => fail("invalid_path", `The data has no place "/${keys.slice(0, at + 1).join("/").slice(0, 200)}"`);
        if (Array.isArray(node)) {
            const copy = node.slice();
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
                    // Every later item has a new position, so a binding to any of them can change.
                    this.mark(keys.slice(0, at));
                    copy.splice(index, 1);
                }
                else
                    copy[index] = this.place(node[index], keys, at + 1, value);
            }
            return Object.freeze(copy);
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
            return Object.freeze(copy);
        }
        if (!own)
            this.dataBytes += entryBytes(key, undefined);
        // Spread, not Object.assign: an own "__proto__" key must stay a key.
        const next = { ...node };
        put(next, key, this.place(own ? node[key] : undefined, keys, at + 1, value));
        return Object.freeze(next);
    }
    mark(keys) { (this.paths ??= []).push(keys); }
    checkData() {
        if (this.dataBytes > this.limits.maxDataBytes)
            fail("max_data", `The surface data is larger than ${this.limits.maxDataBytes} bytes`);
    }
    // ---------------------------------------------------------------- commit
    attached(entry) { return this.index.get(entry.id) === entry; }
    link(entry) {
        if (this.rules.acts(entry.type))
            this.acting.add(entry);
        const links = entry.links = linksOf(entry.props);
        if (!links)
            return;
        for (const path of links.paths) {
            const keys = parsePointer(path);
            if (keys)
                this.bound.add(keys, entry);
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
        this.acting.delete(entry);
        const { links } = entry;
        if (!links)
            return;
        entry.links = undefined;
        for (const path of links.paths) {
            const keys = parsePointer(path);
            if (keys)
                this.bound.delete(keys, entry);
        }
        for (const id of links.inputs) {
            const senders = this.senders.get(id);
            if (senders?.delete(entry) && !senders.size)
                this.senders.delete(id);
        }
    }
    /** An ancestor has a cached snapshot only while all its descendants have one. */
    stale(entry) {
        entry.snap = undefined;
        for (let up = entry.parent; up?.snap; up = up.parent)
            up.snap = undefined;
    }
    moved(entry, placed) {
        // A new node below a new parent is part of that parent's subtree.
        if (entry.placed === this.stamp || !this.attached(entry) || (entry.born === this.stamp && entry.parent.born === this.stamp))
            return;
        entry.placed = this.stamp;
        placed.push(entry);
    }
    reorder(entry) {
        entry.ids = undefined;
        this.stale(entry);
    }
    /** Every check passed. From here nothing can fail. */
    commit() {
        const { stamp, log, pool, fresh } = this, first = log?.[0];
        // Most events change one node. They need no lists.
        if (first?.op === "props" && log.length === 1 && !pool && !fresh) {
            return { placed: NONE, removed: NONE, updated: this.refresh(first) ? [first.entry] : [], fresh: NONE, invalid: this.invalid ?? NONE };
        }
        const placed = [], updated = [];
        let removed, before, toggled;
        if (log)
            for (const record of log) {
                if (record.op === "data")
                    before ??= record;
                else if (record.op === "props") {
                    if (this.refresh(record))
                        updated.push(record.entry);
                }
                else if (record.op === "kids") {
                    const { entry, kids } = record;
                    this.settle(entry, kids, placed);
                    // An unknown component is shown as text without children and as a group with them.
                    if (!kids !== !entry.kids && entry.born !== stamp && this.attached(entry))
                        (toggled ??= new Set()).add(entry);
                }
                else {
                    if (record.op !== "remove")
                        this.moved(record.entry, placed);
                    if (record.op !== "insert")
                        this.reorder(record.parent);
                    if (record.op !== "remove")
                        this.reorder(record.into);
                }
            }
        if (toggled) {
            for (const entry of updated)
                toggled.delete(entry);
            updated.push(...toggled);
        }
        if (fresh)
            for (const entry of fresh)
                if (this.attached(entry))
                    this.link(entry);
        if (pool)
            for (const entry of pool.values()) {
                if (this.attached(entry)) {
                    // A new node took it over, so no old child list names it.
                    if (entry.parent.born === stamp)
                        this.moved(entry, placed);
                }
                else if (entry.born !== stamp) {
                    this.unlink(entry);
                    (removed ??= []).push(entry.id);
                }
            }
        if (before)
            this.rebind(before.data, updated);
        if (placed.length > 1) {
            const order = placed.map((entry) => ({ entry, depth: this.depth(entry), at: this.position(entry) }));
            order.sort((a, b) => a.depth - b.depth || b.at - a.at);
            order.forEach(({ entry }, i) => { placed[i] = entry; });
        }
        return { placed: placed.length ? Object.freeze(placed.map((entry) => entry.id)) : NONE, removed: removed ? Object.freeze(removed) : NONE,
            updated, fresh: fresh?.filter((entry) => this.attached(entry)) ?? NONE, invalid: this.invalid ?? NONE };
    }
    /** True when a node from before really has other properties now. */
    refresh({ entry, type, props }) {
        if (entry.born === this.stamp || !this.attached(entry))
            return false;
        if (entry.type === type && equal(entry.props, props)) {
            entry.props = props;
            return false;
        }
        this.stale(entry);
        this.unlink(entry);
        this.link(entry);
        return true;
    }
    /** A whole child list was replaced: only nodes outside the longest run in the old order move. */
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
    rebind(before, updated) {
        const touched = new Set();
        for (const keys of this.paths ?? NONE)
            this.bound.visit(keys, touched);
        if (!touched.size)
            return;
        for (const entry of updated)
            touched.delete(entry);
        for (const entry of touched) {
            // The link index is exact, so only the values need a comparison.
            if (entry.born !== this.stamp && entry.links.paths.some((path) => !equal(lookup(before, path), lookup(this.data, path))))
                updated.push(entry);
        }
    }
}
