import { GENUI_STREAM_MAX_PATCHES, isTransition } from "./events.js";
export const GENUI_TREE_MAX_DEPTH = 64;
export const GENUI_TREE_MAX_NODES = 10_000;
const isRec = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));
const isId = (v) => typeof v === "string" && v.length > 0;
const isRoot = (r) => isRec(r) && isId(r.id) && Array.isArray(r.children);
const isRes = (k) => k === "id" || k === "type" || k === "children";
const validNode = (n, rid) => isRec(n) && isId(n.id) && n.id !== rid && isId(n.type) && (n.children === undefined || Array.isArray(n.children));
const seal = (n) => { if (n.children && !Object.isFrozen(n.children))
    Object.freeze(n.children); if (!Object.isFrozen(n))
    Object.freeze(n); };
const accepted = (n, o) => { try {
    return !!o.validateNode(n);
}
catch {
    return false;
} };
function resolveOptions(o) {
    const maxDepth = o?.maxDepth ?? GENUI_TREE_MAX_DEPTH, maxNodes = o?.maxNodes ?? GENUI_TREE_MAX_NODES;
    const maxPatches = o?.maxPatches ?? GENUI_STREAM_MAX_PATCHES, validateNode = o?.validateNode;
    return Number.isSafeInteger(maxDepth) && maxDepth >= 1 && Number.isSafeInteger(maxNodes) && maxNodes >= 0 &&
        Number.isSafeInteger(maxPatches) && maxPatches >= 0 && (validateNode === undefined || typeof validateNode === "function")
        ? { maxDepth, maxNodes, maxPatches, validateNode } : null;
}
function childCount(c) {
    if (!Array.isArray(c) || Object.getPrototypeOf(c) !== Array.prototype || Object.hasOwn(c, Symbol.iterator))
        return -1;
    const l = Object.getOwnPropertyDescriptor(c, "length");
    return l && !l.configurable && !l.enumerable && Number.isSafeInteger(l.value) && l.value >= 0 && l.value === c.length ? l.value : -1;
}
export function nodeMap(root, options) {
    try {
        const o = resolveOptions(options);
        if (!o || !isRoot(root))
            return null;
        const nodes = new Map(), stack = [[root.children, 1]];
        while (stack.length) {
            const [kids, depth] = stack.pop(), count = childCount(kids);
            if (count < 0 || count > o.maxNodes - nodes.size || (count && depth > o.maxDepth))
                return null;
            for (let i = 0; i < count; i++) {
                if (!Object.hasOwn(kids, i))
                    return null;
                const n = kids[i];
                if (!validNode(n, root.id) || nodes.has(n.id) || (o.validateNode && !o.validateNode(n)))
                    return null;
                nodes.set(n.id, n);
                if (n.children !== undefined)
                    stack.push([n.children, depth + 1]);
            }
        }
        return nodes;
    }
    catch {
        return null;
    }
}
function preparePayload(value, immutable) {
    const canShare = typeof SharedArrayBuffer !== "undefined";
    if (!immutable && !canShare)
        return true;
    const stack = [value], seen = new Set();
    const push = (c) => { if (c && typeof c === "object")
        stack.push(c); };
    while (stack.length) {
        const x = stack.pop();
        if (seen.has(x))
            continue;
        seen.add(x);
        if (immutable && !Array.isArray(x) && Object.getPrototypeOf(x) !== Object.prototype)
            return false;
        if (canShare && x instanceof SharedArrayBuffer)
            return false;
        if (ArrayBuffer.isView(x) || (typeof WebAssembly !== "undefined" && x instanceof WebAssembly.Memory)) {
            if (canShare && x.buffer instanceof SharedArrayBuffer)
                return false;
            continue;
        }
        if (x instanceof Map)
            for (const [k, v] of x) {
                push(k);
                push(v);
            }
        else if (x instanceof Set)
            for (const v of x)
                push(v);
        else {
            if (x instanceof Error)
                push(x.cause);
            for (const c of Object.values(x))
                push(c);
        }
        if (immutable)
            Object.freeze(x);
    }
    return true;
}
const uncloneable = Symbol("uncloneable payload");
function detachValue(v, imm) {
    if (v !== null && (typeof v === "object" || typeof v === "function" || typeof v === "symbol")) {
        try {
            v = structuredClone(v);
        }
        catch {
            throw uncloneable;
        }
        if (!preparePayload(v, imm))
            throw uncloneable;
    }
    return v;
}
function setProp(t, k, v) {
    if (k === "__proto__")
        Object.defineProperty(t, k, { value: v, enumerable: true, writable: true, configurable: true });
    else
        t[k] = v;
}
function detach(src, imm) {
    const keys = Object.keys(src);
    if (keys.length === 3 && keys[2] === "text") {
        const f = src;
        const item = keys[0] === "id" && keys[1] === "type" ? { id: f.id, type: f.type, text: f.text }
            : keys[0] === "type" && keys[1] === "id" ? { type: f.type, id: f.id, text: f.text } : undefined;
        if (item) {
            src = item;
            if (typeof item.id === "string" && typeof item.type === "string" && typeof item.text === "string")
                return src;
        }
    }
    const copy = {};
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i], v = src[k];
        setProp(copy, k, k === "children" ? v : detachValue(v, imm));
    }
    return copy;
}
function admitChildren(container, depth, rootId, rem, o, imm, register) {
    if (!container.children)
        return;
    const count = childCount(container.children);
    if (count < 0)
        return "invalid_input";
    if ((rem -= count) < 0)
        return "max_nodes";
    const out0 = new Array(count);
    const stack = [{ ch: container.children, next: 0, pid: container.id, depth, out: out0 }];
    container.children = out0;
    while (stack.length) {
        const f = stack[stack.length - 1], idx = f.next++;
        if (idx === f.out.length) {
            stack.pop();
            continue;
        }
        if (f.depth > o.maxDepth)
            return "max_depth";
        if (!Object.hasOwn(f.ch, idx))
            return "invalid_input";
        const s = f.ch[idx];
        if (!isRec(s))
            return "invalid_input";
        const n = detach(s, imm);
        if (!validNode(n, rootId))
            return "invalid_input";
        const err = register(n, f.pid, idx, f.depth);
        if (err)
            return err;
        f.out[idx] = n;
        if (n.children) {
            const ch = n.children, c = childCount(ch);
            if (c < 0)
                return "invalid_input";
            if ((rem -= c) < 0)
                return "max_nodes";
            const out = new Array(c);
            n.children = out;
            if (c)
                stack.push({ ch, next: 0, pid: n.id, depth: f.depth + 1, out });
        }
    }
}
function deepEqual(a, b, skipKids = false, depth = 0) {
    if (Object.is(a, b))
        return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || depth > 64)
        return false;
    if (Array.isArray(a) || Array.isArray(b)) {
        return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => deepEqual(v, b[i], false, depth + 1));
    }
    if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype)
        return false;
    const ra = a, rb = b;
    let n = 0, m = 0, k0 = "", k1 = "", k2 = "";
    for (const k in ra) {
        if (n === 0)
            k0 = k;
        else if (n === 1)
            k1 = k;
        else if (n === 2)
            k2 = k;
        if (++n && (!skipKids || k !== "children") && (!Object.hasOwn(rb, k) || !deepEqual(ra[k], rb[k], false, depth + 1)))
            return false;
    }
    for (const k in rb) {
        if (m < 3 && k !== (m === 0 ? k0 : m === 1 ? k1 : k2))
            return false;
        if (++m > n)
            return false;
    }
    if (m !== n)
        return false;
    if (n <= 3)
        return true;
    const kb = Object.keys(rb);
    return Object.keys(ra).every((k, i) => k === kb[i]);
}
const nodesEqual = (a, b) => a === b || (a.id === b.id && a.type === b.type && !a.children === !b.children &&
    (!a.children || (a.children.length === b.children.length && a.children.every((c, i) => c === b.children[i]))) && deepEqual(a, b, true));
function diffPlaced(pid, kids, old, rid, out) {
    const isNew = pid !== rid && !old.has(pid);
    let last = -1, ord = true, same = !isNew;
    if (!isNew)
        for (let i = 0; i < kids.length; i++) {
            const p = old.get(kids[i].id);
            if (p?.parent === pid) {
                if (p.index <= last) {
                    ord = false;
                    break;
                }
                last = p.index;
            }
            else
                same = false;
        }
    if (ord && same)
        return;
    const stay = new Set();
    if (!ord) {
        const pos = [], tails = [], tidx = [], link = [];
        for (let i = 0; i < kids.length; i++) {
            const p = old.get(kids[i].id);
            if (p?.parent !== pid)
                continue;
            let lo = 0, hi = tails.length, v = p.index;
            while (lo < hi) {
                const m = (lo + hi) >>> 1;
                if (tails[m] < v)
                    lo = m + 1;
                else
                    hi = m;
            }
            pos.push(i);
            link.push(lo ? tidx[lo - 1] : -1);
            tails[lo] = v;
            tidx[lo] = pos.length - 1;
        }
        for (let k = tidx[tails.length - 1]; k !== -1; k = link[k])
            stay.add(pos[k]);
    }
    for (let i = kids.length - 1; i >= 0; i--) {
        const id = kids[i].id;
        if (isNew ? old.has(id) : ord ? old.get(id)?.parent !== pid : !stay.has(i))
            out.push(id);
    }
}
const spareSlots = new WeakMap();
function initialize(root, o, imm) {
    if (!isRoot(root))
        return null;
    const copy = detach(root, imm);
    if (!isRoot(copy))
        return null;
    const spare = !imm && !o.validateNode ? spareSlots.get(root) : undefined;
    if (spare)
        spareSlots.delete(root);
    const slots = spare ?? new Map();
    let size = 0;
    const err = admitChildren(copy, 1, copy.id, o.maxNodes, o, imm, (node, parent, index, depth) => {
        if (size >= o.maxNodes)
            return "max_nodes";
        const s = slots.get(node.id);
        if (s) {
            if (s.node)
                return "duplicate_id";
            s.node = node;
            s.parent = parent;
            s.index = index;
            s.depth = depth;
        }
        else
            slots.set(node.id, { node, parent, index, depth });
        size++;
    });
    if (err)
        return null;
    if (slots.size !== size)
        for (const [id, e] of slots)
            if (!e.node)
                slots.delete(id);
    const index = slots;
    if (imm || o.validateNode)
        for (const { node } of index.values())
            seal(node);
    if (o.validateNode)
        for (const { node } of index.values())
            if (!o.validateNode(node))
                return null;
    if (imm) {
        Object.freeze(copy.children);
        Object.freeze(copy);
    }
    return { root: copy, index, immutable: imm };
}
const resyncReason = (c) => c === "max_patches" || c === "max_nodes" || c === "max_depth" ? "limit_exceeded"
    : c === "validation_failed" ? "schema_violation"
        : c === "invalid_input" || c === "uncloneable_payload" ? "invalid_patch" : c;
function copyArray(s) { const r = new Array(s.length); for (let i = 0; i < s.length; i++)
    r[i] = s[i]; return r; }
function copySplice(s, idx, n) {
    const ins = n !== undefined, r = new Array(s.length + (ins ? 1 : -1));
    for (let i = 0; i < idx; i++)
        r[i] = s[i];
    if (ins) {
        r[idx] = n;
        for (let i = idx; i < s.length; i++)
            r[i + 1] = s[i];
    }
    else
        for (let i = idx + 1; i < s.length; i++)
            r[i - 1] = s[i];
    return r;
}
const NO_SHIFT = 0x7fffffff;
const EMPTY_IDS = Object.freeze([]);
const EMPTY_CHANGES = Object.freeze({ placed: EMPTY_IDS, removed: EMPTY_IDS, updated: EMPTY_IDS });
const packChanges = (p, r, u) => !p?.length && !r?.length && !u?.length ? EMPTY_CHANGES : Object.freeze({
    placed: p?.length ? Object.freeze(p) : EMPTY_IDS, removed: r?.length ? Object.freeze(r) : EMPTY_IDS, updated: u?.length ? Object.freeze(u) : EMPTY_IDS,
});
function replaceLeaf(store, target, next, o, track) {
    if (next.children)
        next.children = [];
    const same = track && !target.node.children && !next.children &&
        target.node.text === next.text && deepEqual(target.node, next, true);
    const path = new Array(target.depth), { root, index, immutable } = store;
    let e = target;
    for (let i = 0;; i++) {
        if (immutable || o.validateNode)
            seal(next);
        if (i === 0 && o.validateNode && !accepted(next, o))
            return "validation_failed";
        path[i] = next;
        if (e.parent === root.id)
            break;
        const up = index.get(e.parent), kids = copyArray(up.node.children);
        kids[e.index] = next;
        next = { ...up.node, children: kids };
        e = up;
    }
    const kids = copyArray(root.children);
    kids[e.index] = next;
    const snap = { ...root, children: kids };
    if (immutable) {
        Object.freeze(kids);
        Object.freeze(snap);
    }
    if (o.validateNode)
        for (const n of path)
            if (!accepted(n, o))
                return "validation_failed";
    for (let i = 0; i < path.length; i++)
        index.get(path[i].id).node = path[i];
    store.root = snap;
    return { changedEntries: path.length, changedNodes: 1, changes: same ? EMPTY_CHANGES : target.node.id };
}
class Overlay {
    idx;
    rid;
    ch = new Map();
    hit = new Set();
    lists = new Map();
    dfix;
    pl;
    upd;
    nulls = 0;
    size;
    constructor(idx, rid) {
        this.idx = idx;
        this.rid = rid;
        this.size = idx.size;
    }
    get(id) { const e = this.ch.get(id); return e === undefined ? this.idx.get(id) : e; }
    depth(id) { return id === this.rid ? 0 : this.ch.get(id)?.depth ?? this.dfix?.get(id) ?? this.idx.get(id).depth; }
    kids(id, n) { return this.lists.get(id)?.list ?? n.children; }
    set(id, e) {
        const p = this.ch.get(id);
        if (p === null && e !== null)
            this.nulls--;
        else if (p !== null && e === null)
            this.nulls++;
        this.ch.set(id, e);
        this.dfix?.delete(id);
    }
    own(pid, c, pre) {
        let o = this.lists.get(pid);
        if (!o)
            this.lists.set(pid, o = { list: pre ?? copyArray(c.children), from: NO_SHIFT });
        return o;
    }
    loc(pid, e) {
        const l = this.lists.get(pid)?.list;
        if (!l)
            return e.index;
        const n = l.length, h = Math.min(e.index, n - 1), id = e.node.id;
        if (h >= 0 && l[h].id === id)
            return h;
        for (let d = 1; h + d < n || h - d >= 0; d++) {
            if (h + d < n && l[h + d].id === id)
                return h + d;
            if (h - d >= 0 && l[h - d].id === id)
                return h - d;
        }
        return -1;
    }
    mark(pid, nid) {
        const m = (this.pl ??= new Map()), cur = m.get(pid);
        if (nid === null)
            m.set(pid, null);
        else if (cur !== null)
            cur ? cur.add(nid) : m.set(pid, new Set([nid]));
    }
    splice(pid, box, sibs, idx, last, ins) {
        if (!this.lists.has(pid) && last) {
            this.own(pid, box, copySplice(sibs, idx, ins)).from = idx + (ins ? 1 : 0);
            return;
        }
        const ol = this.own(pid, box);
        if (ins) {
            ol.list.splice(idx, 0, ins);
            ol.from = Math.min(ol.from, idx + 1);
        }
        else {
            ol.list.splice(idx, 1);
            ol.from = Math.min(ol.from, idx);
        }
    }
    remove(target) {
        const st = [target];
        while (st.length) {
            const n = st.pop(), o = this.lists.get(n.id), kids = o ? o.list : n.children;
            this.set(n.id, null);
            this.hit.add(n.id);
            this.size--;
            if (o)
                this.lists.delete(n.id);
            if (kids)
                for (let i = 0; i < kids.length; i++)
                    st.push(kids[i]);
        }
    }
}
function editProps(p, cur, imm) {
    const out = { ...cur };
    if (p.op === "append") {
        const prop = p.prop ?? "text";
        if (!isId(prop) || isRes(prop) || typeof p.text !== "string" || !Object.hasOwn(cur, prop) || typeof cur[prop] !== "string")
            return "invalid_input";
        setProp(out, prop, cur[prop] + p.text);
        return out;
    }
    if (p.props !== undefined) {
        if (!isRec(p.props))
            return "invalid_input";
        for (const k of Object.keys(p.props)) {
            if (isRes(k))
                return "invalid_input";
            setProp(out, k, detachValue(p.props[k], imm));
        }
    }
    if (p.unset !== undefined) {
        const n = childCount(p.unset), list = p.unset;
        if (n < 0)
            return "invalid_input";
        for (let j = 0; j < n; j++) {
            const k = Object.hasOwn(list, j) ? list[j] : undefined;
            if (!isId(k) || isRes(k))
                return "invalid_input";
            delete out[k];
        }
    }
    return out;
}
function applyMove(root, p, maxD, track, tx) {
    const id = p.nodeId, did = p.parentId;
    if (!isId(id) || !isId(did))
        return "invalid_input";
    const t = tx.get(id), dest = did === root.id ? root : tx.get(did)?.node;
    if (!t || !dest)
        return "unknown_node";
    if (!dest.children || did === id)
        return "invalid_input";
    for (let a = did; a !== root.id; a = tx.get(a).parent)
        if (a === id)
            return "invalid_input";
    const opid = t.parent, same = did === opid;
    const lim = tx.kids(did, dest).length - (same ? 1 : 0), raw = p.index;
    if (raw !== undefined && (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0 || raw > lim))
        return "out_of_range";
    const di = raw ?? lim, nd = tx.depth(did) + 1;
    if (nd > maxD)
        return "max_depth";
    const desc = [];
    if (nd !== tx.depth(id)) {
        const kids = tx.kids(id, t.node);
        for (const st = kids ? kids.map((n) => [n, nd + 1]) : []; st.length;) {
            const [n, d] = st.pop();
            if (d > maxD)
                return "max_depth";
            desc.push([n.id, d]);
            const nx = tx.kids(n.id, n);
            if (nx)
                for (const k of nx)
                    st.push([k, d + 1]);
        }
    }
    const oi = tx.loc(opid, t);
    if (same && oi === di)
        return;
    const src = tx.own(opid, opid === root.id ? root : tx.get(opid).node), [moved] = src.list.splice(oi, 1);
    const dst = same ? src : tx.own(did, dest);
    dst.list.splice(di, 0, moved);
    src.from = Math.min(src.from, oi);
    dst.from = Math.min(dst.from, same ? di : di + 1);
    tx.set(id, { node: moved, parent: did, index: di, depth: nd });
    tx.hit.add(id);
    if (track)
        tx.mark(did, same ? null : id);
    if (desc.length) {
        const f = (tx.dfix ??= new Map());
        for (const [cid, d] of desc) {
            const c = tx.ch.get(cid);
            if (c)
                c.depth = d;
            else
                f.set(cid, d);
        }
    }
}
function collectOld(sk, lists) {
    const m = new Map(), st = copyArray(sk);
    while (st.length) {
        const c = st.pop(), ol = lists.get(c.id), kids = ol ? ol.list : c.children;
        if (!ol)
            m.set(c.id, c);
        if (kids)
            for (const k of kids)
                st.push(k);
    }
    return m;
}
function transact(store, patches, o, track) {
    if (!Array.isArray(patches))
        return "invalid_input";
    const count = patches.length;
    if (!Number.isSafeInteger(count) || count < 0)
        return "invalid_input";
    if (count > o.maxPatches)
        return "max_patches";
    const { root, immutable } = store, val = !!o.validateNode;
    let ov;
    for (let i = 0; i < count; i++) {
        const p = patches[i];
        if (!isRec(p))
            return "invalid_input";
        const { op, transition } = p;
        if (transition !== undefined && !isTransition(transition))
            return "invalid_input";
        if (op === "set" || op === "append") {
            if (!isId(p.nodeId))
                return "invalid_input";
            const tx = (ov ??= new Overlay(store.index, root.id)), id = p.nodeId, t = tx.get(id);
            if (!t)
                return "unknown_node";
            const u = editProps(p, t.node, immutable);
            if (typeof u === "string")
                return u;
            const n = u, pid = t.parent, pos = tx.loc(pid, t);
            if (immutable || val)
                seal(n);
            tx.set(id, { node: n, parent: pid, index: pos, depth: tx.depth(id) });
            tx.hit.add(id);
            if (track && store.index.has(id))
                (tx.upd ??= new Set()).add(id);
            tx.own(pid, pid === root.id ? root : tx.get(pid).node).list[pos] = n;
            continue;
        }
        if (op === "move") {
            const err = applyMove(root, p, o.maxDepth, track, ov ??= new Overlay(store.index, root.id));
            if (err)
                return err;
            continue;
        }
        let pid, idx, t;
        if (op === "insert") {
            if (!isId(p.parentId))
                return "invalid_input";
            pid = p.parentId;
            idx = p.index;
        }
        else if (op === "replace" || op === "remove") {
            if (!isId(p.nodeId))
                return "invalid_input";
            t = ov ? ov.get(p.nodeId) : store.index.get(p.nodeId);
            if (!t)
                return "unknown_node";
            pid = t.parent;
            idx = ov ? ov.loc(pid, t) : t.index;
        }
        else
            return "invalid_input";
        const pe = pid === root.id ? undefined : ov ? ov.get(pid) : store.index.get(pid);
        const box = pid === root.id ? root : pe?.node;
        if (!box)
            return "unknown_node";
        if (!box.children)
            return "invalid_input";
        const sibs = ov?.lists.get(pid)?.list ?? box.children;
        if (typeof idx !== "number" || !Number.isSafeInteger(idx) || idx < 0 || idx > sibs.length)
            return "out_of_range";
        const d0 = (pid === root.id ? 0 : ov ? ov.depth(pid) : pe.depth) + 1;
        let next;
        if (op !== "remove") {
            if (d0 > o.maxDepth)
                return "max_depth";
            const src = p.node;
            if (!isRec(src))
                return "invalid_input";
            const det = detach(src, immutable);
            if (!validNode(det, root.id))
                return "invalid_input";
            next = det;
            if (t) {
                if (det.id !== t.node.id)
                    return "replacement_id_mismatch";
                if (count === 1 && !t.node.children?.length && (!det.children || childCount(det.children) === 0))
                    return replaceLeaf(store, t, det, o, track);
            }
        }
        const tx = (ov ??= new Overlay(store.index, root.id));
        let sk, oldSub;
        if (t && next && t.node.children && next.children) {
            const so = tx.lists.get(t.node.id);
            sk = so ? so.list : t.node.children;
            if (sk.length && (so || tx.lists.size))
                oldSub = collectOld(sk, tx.lists);
        }
        if (t)
            tx.remove(t.node);
        const last = i === count - 1;
        if (!next) {
            tx.splice(pid, box, sibs, idx, last);
        }
        else {
            const added = [];
            const reg = (n, p0, j, d) => {
                if (tx.get(n.id))
                    return "duplicate_id";
                if (tx.size >= o.maxNodes)
                    return "max_nodes";
                tx.size++;
                tx.set(n.id, { node: n, parent: p0, index: j, depth: d });
                tx.hit.add(n.id);
                added.push(n);
            };
            const err = reg(next, pid, idx, d0) ?? admitChildren(next, d0 + 1, root.id, o.maxNodes - tx.size, o, immutable, reg);
            if (err)
                return err;
            if (sk?.length)
                for (let k = added.length - 1; k >= 1; k--) {
                    const n = added[k], e = tx.ch.get(n.id);
                    const prev = !oldSub && e.parent === next.id && e.index < sk.length && sk[e.index].id === n.id ? sk[e.index] : (oldSub ??= collectOld(sk, tx.lists)).get(n.id);
                    if (!prev || !nodesEqual(prev, n))
                        continue;
                    e.node = prev;
                    (e.parent === next.id ? next : tx.ch.get(e.parent).node).children[e.index] = prev;
                    added[k] = undefined;
                }
            for (const n of added)
                if (n) {
                    if (immutable || val)
                        seal(n);
                    if (track && store.index.has(n.id))
                        (tx.upd ??= new Set()).add(n.id);
                }
            if (val)
                for (const n of added)
                    if (n && !accepted(n, o))
                        return "validation_failed";
            if (t) {
                tx.own(pid, box).list[idx] = next;
                if (track && (t.node.children || next.children))
                    tx.mark(next.id, null);
            }
            else {
                tx.splice(pid, box, sibs, idx, last, next);
                if (track) {
                    tx.mark(pid, next.id);
                    if (store.index.has(next.id) && next.children)
                        tx.mark(next.id, null);
                }
            }
        }
    }
    if (!ov || !ov.lists.size)
        return { changedEntries: 0, changedNodes: 0, changes: EMPTY_CHANGES };
    const tx = ov, reb = [], seen = new Set();
    for (const id of tx.lists.keys())
        for (let c = id; c && c !== root.id && !seen.has(c);) {
            const e = tx.get(c);
            if (!e)
                break;
            seen.add(c);
            reb.push(c);
            c = e.parent;
        }
    if (reb.length > 1)
        reb.sort((a, b) => tx.depth(b) - tx.depth(a));
    for (const id of reb) {
        const e = tx.get(id), n = { ...e.node, children: tx.kids(id, e.node) };
        if (immutable || val)
            seal(n);
        tx.set(id, { node: n, parent: e.parent, index: e.index, depth: tx.depth(id) });
        tx.own(e.parent, e.parent === root.id ? root : tx.get(e.parent).node).list[tx.loc(e.parent, e)] = n;
    }
    let nextRoot = root;
    const ro = tx.lists.get(root.id);
    if (ro) {
        nextRoot = { ...root, children: ro.list };
        if (immutable) {
            Object.freeze(ro.list);
            Object.freeze(nextRoot);
        }
    }
    if (val)
        for (const e of tx.ch.values())
            if (e && !accepted(e.node, o))
                return "validation_failed";
    let rem, upd, plan;
    if (track) {
        if (tx.nulls > 0)
            for (const [id, e] of tx.ch)
                if (e === null && store.index.has(id))
                    (rem ??= []).push(id);
        if (tx.upd)
            for (const id of tx.upd) {
                const b = store.index.get(id), a = b && tx.get(id);
                if (a && !deepEqual(b.node, a.node, true))
                    (upd ??= []).push(id);
            }
        if (tx.pl) {
            plan = [];
            for (const [pid, mode] of tx.pl) {
                if (pid !== root.id && !tx.get(pid))
                    continue;
                const ids = [];
                if (mode === null)
                    diffPlaced(pid, (pid === root.id ? nextRoot : tx.get(pid).node).children ?? [], store.index, root.id, ids);
                else {
                    const isNew = pid !== root.id && !store.index.has(pid);
                    for (const cid of mode)
                        if (tx.get(cid)?.parent === pid && (!isNew || store.index.has(cid)))
                            ids.push(cid);
                }
                if (ids.length)
                    plan.push([tx.depth(pid), ids, mode !== null && ids.length > 1]);
            }
            if (plan.length > 1)
                plan.sort((a, b) => a[0] - b[0]);
        }
    }
    let entries = tx.ch.size;
    for (const [id, e] of tx.ch)
        if (e)
            store.index.set(id, e);
        else
            store.index.delete(id);
    if (tx.dfix)
        for (const [id, d] of tx.dfix) {
            const e = store.index.get(id);
            if (e)
                e.depth = d;
        }
    for (const [pid, ol] of tx.lists)
        if (pid === root.id || store.index.has(pid)) {
            for (let i = ol.from; i < ol.list.length; i++) {
                const id = ol.list[i].id;
                store.index.get(id).index = i;
                if (!tx.ch.has(id))
                    entries++;
            }
        }
    store.root = nextRoot;
    let pl;
    if (plan?.length) {
        pl = [];
        for (const [, ids, sort] of plan) {
            if (sort)
                ids.sort((a, b) => store.index.get(b).index - store.index.get(a).index);
            pl.push(...ids);
        }
    }
    return { changedEntries: entries, changedNodes: tx.hit.size, changes: track ? packChanges(pl, rem, upd) : undefined };
}
function resetStore(store, nextRoot, o) {
    if (!isRoot(nextRoot) || nextRoot.id !== store.root.id)
        return "invalid_input";
    const copy = detach(nextRoot, store.immutable);
    if (!isRoot(copy) || copy.id !== store.root.id)
        return "invalid_input";
    const old = store.index, next = new Map(), order = [];
    const err = admitChildren(copy, 1, copy.id, o.maxNodes, o, store.immutable, (node, parent, index, depth) => next.has(node.id) ? "duplicate_id" : next.size >= o.maxNodes ? "max_nodes" : (next.set(node.id, { node, parent, index, depth }), order.push(node), undefined));
    if (err)
        return err;
    for (let i = order.length - 1; i >= 0; i--) {
        const n = order[i], prev = old.get(n.id);
        if (prev && nodesEqual(prev.node, n)) {
            const e = next.get(n.id);
            e.node = prev.node;
            (e.parent === copy.id ? copy : next.get(e.parent).node).children[e.index] = prev.node;
        }
        else if (store.immutable || o.validateNode)
            seal(n);
    }
    const same = copy.children.length === store.root.children.length &&
        copy.children.every((c, i) => c === store.root.children[i]) && deepEqual(store.root, copy, true);
    if (!same && store.immutable) {
        Object.freeze(copy.children);
        Object.freeze(copy);
    }
    if (o.validateNode)
        for (const { node } of next.values())
            if (!accepted(node, o))
                return "validation_failed";
    if (same) {
        store.index = next;
        return { changedEntries: 0, changedNodes: 0, changes: EMPTY_CHANGES };
    }
    const rem = [], upd = [], pl = [];
    for (const id of old.keys())
        if (!next.has(id))
            rem.push(id);
    let entries = rem.length;
    const log = new Set(rem);
    for (const [id, e] of next) {
        const p = old.get(id);
        if (!p) {
            entries++;
            log.add(id);
        }
        else if (p.node !== e.node) {
            if (!deepEqual(p.node, e.node, true)) {
                upd.push(id);
                log.add(id);
            }
            entries++;
        }
        else if (p.parent !== e.parent || p.index !== e.index)
            entries++;
    }
    const q = [[copy.id, copy.children]];
    for (let h = 0; h < q.length; h++) {
        const [pid, kids] = q[h], from = pl.length;
        diffPlaced(pid, kids, old, copy.id, pl);
        for (let j = from; j < pl.length; j++)
            log.add(pl[j]);
        for (const c of kids)
            if (c.children && old.get(c.id)?.node !== c)
                q.push([c.id, c.children]);
    }
    store.root = copy;
    store.index = next;
    return { changedEntries: entries, changedNodes: log.size, changes: packChanges(pl, rem, upd) };
}
export function createTreeSession(root, options) {
    try {
        const o = resolveOptions(options), store = o && initialize(root, o, true);
        if (!o || !store)
            return null;
        let busy = false, notifying = false, lastChanges = null;
        const rej = {};
        const subs = new Set();
        const st = { commits: 0, rejected: 0, lastChangedEntries: 0, lastChangedNodes: 0, totalChangedNodes: 0,
            lastRejectionCategory: null, lastResyncReason: null };
        const notify = (e) => { Object.freeze(e); for (const s of [...subs])
            if (subs.has(s))
                try {
                    s.listener(e);
                }
                catch { } };
        const reject = (c) => {
            if (c !== "reentrant_apply")
                st.rejected++;
            rej[c] = (rej[c] ?? 0) + 1;
            st.lastRejectionCategory = c;
            st.lastResyncReason = resyncReason(c);
            if (subs.size && !notifying) {
                notifying = true;
                try {
                    notify({ type: "reject", snapshot: store.root, rejectionCategory: c, resyncReason: st.lastResyncReason });
                }
                finally {
                    notifying = false;
                }
            }
            return null;
        };
        const run = (isReset, arg) => {
            if (busy)
                return reject("reentrant_apply");
            busy = true;
            try {
                const r = isReset ? resetStore(store, arg, o) : transact(store, arg, o, true);
                if (typeof r === "string")
                    return reject(r);
                st.commits++;
                st.lastChangedEntries = r.changedEntries;
                st.lastChangedNodes = r.changedNodes;
                st.totalChangedNodes += r.changedNodes;
                lastChanges = r.changes ?? EMPTY_CHANGES;
                if (subs.size)
                    notify({ type: "commit", snapshot: store.root, changedEntries: r.changedEntries, changedNodes: r.changedNodes, size: store.index.size });
                return store.root;
            }
            catch (e) {
                return reject(e === uncloneable ? "uncloneable_payload" : "invalid_input");
            }
            finally {
                busy = false;
            }
        };
        return {
            get size() { return store.index.size; },
            snapshot: () => store.root,
            getNode: (id) => store.index.get(id)?.node,
            changes() {
                if (typeof lastChanges === "string")
                    lastChanges = Object.freeze({ placed: EMPTY_IDS, removed: EMPTY_IDS, updated: Object.freeze([lastChanges]) });
                return lastChanges;
            },
            stats: () => ({ size: store.index.size, ...st, rejectionsByCategory: { ...rej }, subscriberCount: subs.size }),
            subscribe(listener) { const s = { listener }; subs.add(s); return () => { subs.delete(s); }; },
            apply: (patches) => run(false, patches),
            reset: (nextRoot) => run(true, nextRoot),
        };
    }
    catch {
        return null;
    }
}
function writableCopy(root) {
    const result = detach(root, false), st = [result];
    while (st.length) {
        const p = st.pop(), src = p.children, dst = new Array(src.length);
        for (let i = 0; i < src.length; i++) {
            const c = detach(src[i], false);
            if (c.children)
                st.push(c);
            dst[i] = c;
        }
        p.children = dst;
    }
    return result;
}
const indexes = new WeakMap();
export function patchTree(root, patches, options) {
    try {
        const o = resolveOptions(options);
        if (!o || !Array.isArray(patches) || patches.length > o.maxPatches)
            return null;
        const imm = options?.immutable === true, cached = imm && !o.validateNode && indexes.get(root);
        const reuse = cached && cached.maxDepth === o.maxDepth && cached.maxNodes === o.maxNodes;
        const store = reuse ? cached.store : initialize(root, o, imm);
        if (!store)
            return null;
        if (reuse)
            indexes.delete(root);
        try {
            if (typeof transact(store, patches, o, false) === "string")
                return null;
        }
        finally {
            if (reuse && store.root === root)
                indexes.set(root, cached);
        }
        if (!imm) {
            if (o.validateNode)
                return writableCopy(store.root);
            const slots = store.index;
            for (const s of slots.values())
                s.node = undefined;
            spareSlots.set(store.root, slots);
        }
        else if (!o.validateNode)
            indexes.set(store.root, { store, maxNodes: o.maxNodes, maxDepth: o.maxDepth });
        return store.root;
    }
    catch {
        return null;
    }
}
