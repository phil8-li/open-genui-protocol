import { GENUI_STREAM_MAX_PATCHES, isTransition } from "./events.js";
export const GENUI_TREE_MAX_DEPTH = 64;
export const GENUI_TREE_MAX_NODES = 10_000;
const isRec = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));
const isId = (v) => typeof v === "string" && v.length > 0;
const isRoot = (r) => isRec(r) && isId(r.id) && Array.isArray(r.children);
const isRes = (k) => k === "id" || k === "type" || k === "children";
// Node references are immutable and parent links are IDs, so copying a parent never retargets children.
const validNode = (n, rid) => isRec(n) && isId(n.id) && n.id !== rid && isId(n.type) && (n.children === undefined || Array.isArray(n.children));
// Seal descendants before exposing a parent to a schema hook.
const seal = (n) => { if (n.children)
    Object.freeze(n.children); Object.freeze(n); };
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
// Traverse only own slots of a plain array; never delegate to a caller iterator.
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
// Inspect only the structuredClone output so getters run once. Reject SharedArrayBuffer
// and, for immutable stores, non-plain prototypes with mutable internal slots.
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
// Shallow-copy own enumerable string keys (never invoking symbol getters). Track
// whether the node took the 3-key {id, type, text} string fast path; always set
// lastFast after all getters finish so reentrant sessions cannot corrupt it.
let lastFast = false;
function detach(src, imm) {
    const keys = Object.keys(src);
    if (keys.length === 3 && keys[2] === "text") {
        const f = src, std = keys[0] === "id" && keys[1] === "type";
        const item = std ? { id: f.id, type: f.type, text: f.text }
            : keys[0] === "type" && keys[1] === "id" ? { type: f.type, id: f.id, text: f.text } : undefined;
        if (item) {
            src = item;
            if (typeof item.id === "string" && typeof item.type === "string" && typeof item.text === "string") {
                lastFast = std;
                return src;
            }
        }
    }
    const copy = {};
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i], v = src[k];
        setProp(copy, k, k === "children" ? v : detachValue(v, imm));
    }
    lastFast = false;
    return copy;
}
// Admit one frame per open parent; partial nodes stay inside the fresh index or overlay.
function admitChildren(container, depth, rootId, rem, o, imm, register) {
    const stack = [];
    const push = (box, d) => {
        const ch = box.children;
        if (!ch)
            return;
        const c = childCount(ch);
        if (c < 0)
            return "invalid_input";
        if ((rem -= c) < 0)
            return "max_nodes";
        const out = new Array(c);
        box.children = out;
        if (c)
            stack.push({ ch, next: 0, pid: box.id, depth: d, out });
    };
    let err = push(container, depth);
    if (err)
        return err;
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
        f.out[idx] = n;
        if ((err = register(n, f.pid, idx, f.depth, f.out) ?? push(n, f.depth + 1)))
            return err;
    }
}
function deepEqual(a, b, skipKids = false, depth = 0, seen) {
    if (Object.is(a, b))
        return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || depth > 64)
        return false;
    if (seen) {
        const h = seen.get(a);
        if (h === b || (h instanceof Set && h.has(b)))
            return true;
    }
    let memo = seen;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
            return false;
        for (let i = 0; i < a.length; i++) {
            const ha = Object.hasOwn(a, i);
            if (ha !== Object.hasOwn(b, i))
                return false;
            if (ha) {
                const va = a[i], vb = b[i];
                if (!Object.is(va, vb)) {
                    if (va && typeof va === "object")
                        memo ??= new Map();
                    if (!deepEqual(va, vb, false, depth + 1, memo))
                        return false;
                }
            }
        }
    }
    else {
        if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype)
            return false;
        const ra = a, rb = b, ka = Object.keys(ra), kb = Object.keys(rb);
        if (ka.length !== kb.length)
            return false;
        for (let i = 0; i < ka.length; i++) {
            const k = ka[i];
            if (k !== kb[i] && !Object.prototype.propertyIsEnumerable.call(rb, k))
                return false;
            if (skipKids && k === "children")
                continue;
            const va = ra[k], vb = rb[k];
            if (!Object.is(va, vb)) {
                if (va && typeof va === "object")
                    memo ??= new Map();
                if (!deepEqual(va, vb, false, depth + 1, memo))
                    return false;
            }
        }
    }
    if (seen) {
        const h = seen.get(a);
        if (h === undefined)
            seen.set(a, b);
        else if (h instanceof Set)
            h.add(b);
        else if (h !== b)
            seen.set(a, new Set([h, b]));
    }
    return true;
}
const sameKeyOrder = (a, b) => {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length)
        return false;
    for (let i = 0; i < ka.length; i++)
        if (ka[i] !== kb[i])
            return false;
    return true;
};
const nodesEqual = (a, b, fast = false) => a === b || (fast ? a.id === b.id && a.type === b.type && a.text === b.text
    : a.id === b.id && a.type === b.type && !a.children === !b.children &&
        (!a.children || (a.children.length === b.children.length && a.children.every((c, i) => c === b.children[i]))) && deepEqual(a, b, true));
// Emit placed IDs for one container in reverse list order, keeping the longest
// increasing subsequence of old siblings stationary.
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
// Recycle empty slot maps across linear writable patchTree chains only; consume before reading input.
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
            s.fast = lastFast;
        }
        else
            slots.set(node.id, { node, parent, index, depth, fast: lastFast });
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
const resync = (c) => c === "max_patches" || c === "max_nodes" || c === "max_depth" ? "limit_exceeded"
    : c === "validation_failed" ? "schema_violation"
        : c === "invalid_input" || c === "uncloneable_payload" ? "invalid_patch" : c;
// Indexed copies stay fast on frozen dense arrays where Array#slice can fall off the fast path.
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
const freezeList = (a) => (a?.length ? Object.freeze(a) : EMPTY_IDS);
const packChanges = (p, r, u) => !p?.length && !r?.length && !u?.length ? EMPTY_CHANGES : Object.freeze({ placed: freezeList(p), removed: freezeList(r), updated: freezeList(u) });
// Single-op fast path for replacing a leaf or empty container. Keeps the old object
// when content and key order match, and validates the staged path before mutating the index.
function replaceLeaf(store, target, next, fast, o, track) {
    if (next.children)
        next.children = [];
    const bothFast = Boolean(fast && target.fast);
    const same = nodesEqual(target.node, next, bothFast);
    if (same && (bothFast || sameKeyOrder(target.node, next))) {
        if (o.validateNode) {
            if (!accepted(target.node, o))
                return "validation_failed";
            for (let e = target; e; e = e.parent === store.root.id ? undefined : store.index.get(e.parent)) {
                if (!accepted(e.node, o))
                    return "validation_failed";
            }
        }
        return { changedEntries: target.depth, changedNodes: 1, changes: EMPTY_CHANGES, kind: 0 };
    }
    const { root, index, immutable } = store;
    if (!o.validateNode && target.depth <= 2) {
        if (immutable)
            seal(next);
        let top = next, up, upNode;
        if (target.depth === 2) {
            up = index.get(target.parent);
            const gk = copyArray(up.node.children);
            gk[target.index] = next;
            top = upNode = { ...up.node, children: gk };
            if (immutable)
                seal(upNode);
        }
        const rk = copyArray(root.children);
        rk[(up ?? target).index] = top;
        const snap = { ...root, children: rk };
        if (immutable) {
            Object.freeze(rk);
            Object.freeze(snap);
        }
        target.node = next;
        target.fast = fast;
        if (up)
            up.node = upNode;
        store.root = snap;
        return { changedEntries: target.depth, changedNodes: 1, changes: same || !track ? EMPTY_CHANGES : target.node.id, kind: same || !track ? 0 : 1 };
    }
    const path = new Array(target.depth);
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
    for (let i = 0; i < path.length; i++) {
        const slot = index.get(path[i].id);
        slot.node = path[i];
        if (i === 0)
            slot.fast = fast;
    }
    store.root = snap;
    return { changedEntries: path.length, changedNodes: 1, changes: same || !track ? EMPTY_CHANGES : target.node.id, kind: same || !track ? 0 : 1 };
}
// Single-op fast path for inserting a leaf or removing a leaf/empty container without validators.
// Avoids Overlay/Map/Set allocations and reindexes shifted siblings in one tight pass.
function spliceOne(store, pid, pe, sibs, idx, next, fast, removedId, d0, o, track) {
    const { root, index, immutable } = store;
    if (next) {
        if (index.has(next.id))
            return "duplicate_id";
        if (index.size >= o.maxNodes)
            return "max_nodes";
        if (immutable)
            seal(next);
    }
    const kids = copySplice(sibs, idx, next);
    let snap, path;
    if (pid === root.id) {
        snap = { ...root, children: kids };
        if (immutable) {
            Object.freeze(kids);
            Object.freeze(snap);
        }
    }
    else if (pe.parent === root.id) {
        const cur = { ...pe.node, children: kids };
        if (immutable)
            seal(cur);
        const rk = copyArray(root.children);
        rk[pe.index] = cur;
        snap = { ...root, children: rk };
        if (immutable) {
            Object.freeze(rk);
            Object.freeze(snap);
        }
        pe.node = cur;
        path = undefined;
    }
    else {
        path = new Array(pe.depth);
        let cur = { ...pe.node, children: kids }, e = pe;
        for (let i = 0;; i++) {
            if (immutable)
                seal(cur);
            path[i] = cur;
            if (e.parent === root.id)
                break;
            const up = index.get(e.parent), pk = copyArray(up.node.children);
            pk[e.index] = cur;
            cur = { ...up.node, children: pk };
            e = up;
        }
        const rk = copyArray(root.children);
        rk[e.index] = cur;
        snap = { ...root, children: rk };
        if (immutable) {
            Object.freeze(rk);
            Object.freeze(snap);
        }
    }
    if (next)
        index.set(next.id, { node: next, parent: pid, index: idx, depth: d0, fast });
    else
        index.delete(removedId);
    if (path)
        for (let i = 0; i < path.length; i++)
            index.get(path[i].id).node = path[i];
    const start = idx + (next ? 1 : 0);
    for (let i = start; i < kids.length; i++)
        index.get(kids[i].id).index = i;
    store.root = snap;
    return {
        changedEntries: 1 + (pid === root.id ? 0 : path ? path.length : 1) + (kids.length - start), changedNodes: 1,
        changes: track ? (next ? next.id : removedId) : EMPTY_CHANGES, kind: track ? (next ? 2 : 3) : 0,
    };
}
// Transaction overlay: owns at most one mutable copy per touched parent list,
// defers sibling reindexing and moved-subtree depth fixes until commit.
class Overlay {
    idx;
    root;
    ch = new Map();
    hit = new Set();
    lists = new Map();
    droots;
    ub;
    pl;
    upd;
    hasRem = false;
    reused = 0;
    size;
    constructor(idx, root) {
        this.idx = idx;
        this.root = root;
        this.size = idx.size;
    }
    get(id) { const e = this.ch.get(id); return e === undefined ? this.idx.get(id) : e; }
    depth(id) {
        if (id === this.root.id)
            return 0;
        if (!this.droots)
            return this.ch.get(id)?.depth ?? this.idx.get(id).depth;
        let d = 0;
        for (let c = id; c !== this.root.id; c = this.get(c).parent)
            d++;
        return d;
    }
    kids(id, n) { return this.lists.get(id)?.list ?? n.children; }
    set(id, e) { this.ch.set(id, e); }
    box(id) { return id === this.root.id ? this.root : this.get(id)?.node; }
    own(pid, pre) {
        let o = this.lists.get(pid);
        if (!o)
            this.lists.set(pid, o = { list: pre ?? copyArray(this.box(pid).children), from: NO_SHIFT });
        return o;
    }
    // Search outward from the clamped hint; distance is at most the batch splice count.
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
    height(id, node, exact = false) {
        if (!exact) {
            const u = this.ub?.get(id);
            if (u !== undefined)
                return u;
        }
        let max = 0;
        const st = [[node, 0]];
        while (st.length) {
            const [n, d] = st.pop(), kids = this.kids(n.id, n);
            if (kids?.length) {
                const nd = d + 1;
                if (nd > max)
                    max = nd;
                for (let i = 0; i < kids.length; i++) {
                    const k = kids[i];
                    if (k.children || this.lists.has(k.id))
                        st.push([k, nd]);
                }
            }
        }
        ;
        (this.ub ??= new Map()).set(id, max);
        return max;
    }
    bumpUb(pid, h) {
        if (!this.ub)
            return;
        for (let c = pid, d = h; c !== this.root.id; c = this.get(c).parent, d++) {
            const cur = this.ub.get(c);
            if (cur !== undefined && cur < d)
                this.ub.set(c, d);
        }
    }
    mark(pid, nid) {
        const m = (this.pl ??= new Map()), cur = m.get(pid);
        if (nid === null)
            m.set(pid, null);
        else if (cur !== null)
            cur ? cur.add(nid) : m.set(pid, new Set([nid]));
    }
    splice(pid, sibs, idx, last, ins) {
        if (!this.lists.has(pid) && last) {
            this.own(pid, copySplice(sibs, idx, ins)).from = idx + (ins ? 1 : 0);
            return;
        }
        const ol = this.own(pid);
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
        this.hasRem = true;
        const st = [target];
        while (st.length) {
            const n = st.pop(), o = this.lists.get(n.id), kids = o ? o.list : n.children;
            this.ch.set(n.id, null);
            this.hit.add(n.id);
            this.ub?.delete(n.id);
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
function applyMove(p, maxD, track, tx) {
    const { root } = tx, id = p.nodeId, did = p.parentId;
    if (!isId(id) || !isId(did))
        return "invalid_input";
    const t = tx.get(id), dest = tx.box(did);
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
    const od = tx.depth(id);
    let h = -1;
    if (nd > od) {
        h = tx.height(id, t.node);
        if (nd + h > maxD) {
            h = tx.height(id, t.node, true);
            if (nd + h > maxD)
                return "max_depth";
        }
    }
    const oi = tx.loc(opid, t);
    if (same && oi === di)
        return;
    const src = tx.own(opid), [moved] = src.list.splice(oi, 1);
    const dst = same ? src : tx.own(did);
    dst.list.splice(di, 0, moved);
    src.from = Math.min(src.from, oi);
    dst.from = Math.min(dst.from, same ? di : di + 1);
    tx.set(id, { node: moved, parent: did, index: di, depth: nd, fast: t.fast });
    tx.hit.add(id);
    if (track)
        tx.mark(did, same ? null : id);
    if (nd !== od)
        (tx.droots ??= new Set()).add(id);
    if (tx.ub && !same) {
        for (let c = did; c !== root.id; c = tx.get(c).parent) {
            if (tx.ub.has(c)) {
                tx.bumpUb(did, (h < 0 ? tx.height(id, moved) : h) + 1);
                break;
            }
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
// No writes reach the live index until every operation and schema check passes.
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
            const tx = (ov ??= new Overlay(store.index, root)), id = p.nodeId, t = tx.get(id);
            if (!t)
                return "unknown_node";
            const u = editProps(p, t.node, immutable);
            if (typeof u === "string")
                return u;
            if (deepEqual(t.node, u, true))
                continue;
            const n = u, pid = t.parent, pos = tx.loc(pid, t);
            if (immutable || val)
                seal(n);
            tx.set(id, { node: n, parent: pid, index: pos, depth: tx.depth(id) });
            tx.hit.add(id);
            if (track && store.index.has(id))
                (tx.upd ??= new Set()).add(id);
            tx.own(pid).list[pos] = n;
            continue;
        }
        if (op === "move") {
            const err = applyMove(p, o.maxDepth, track, ov ??= new Overlay(store.index, root));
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
        let next, detFast = false;
        if (op !== "remove") {
            if (d0 > o.maxDepth)
                return "max_depth";
            const src = p.node;
            if (!isRec(src))
                return "invalid_input";
            const det = detach(src, immutable);
            detFast = lastFast;
            if (!validNode(det, root.id))
                return "invalid_input";
            next = det;
            if (t) {
                if (det.id !== t.node.id)
                    return "replacement_id_mismatch";
                if (count === 1 && !t.node.children?.length && (!det.children || childCount(det.children) === 0)) {
                    return replaceLeaf(store, t, det, detFast, o, track);
                }
            }
            else if (count === 1 && !val && !det.children) {
                return spliceOne(store, pid, pe || undefined, sibs, idx, det, detFast, "", d0, o, track);
            }
        }
        else if (count === 1 && !val && !t.node.children?.length) {
            return spliceOne(store, pid, pe || undefined, sibs, idx, undefined, false, t.node.id, d0, o, track);
        }
        const tx = (ov ??= new Overlay(store.index, root));
        let sk, oldSub, sameOrder = false;
        if (t && next && t.node.children && next.children) {
            const so = tx.lists.get(t.node.id);
            sk = so ? so.list : t.node.children;
            sameOrder = !so && store.index.get(t.node.id)?.node === t.node;
            if (sk.length && (so || tx.lists.size))
                oldSub = collectOld(sk, tx.lists);
        }
        if (t)
            tx.remove(t.node);
        const last = i === count - 1;
        if (!next) {
            tx.splice(pid, sibs, idx, last);
        }
        else {
            const added = [], entries = [];
            let maxD = d0, direct = 0;
            const reg = (n, p0, j, d, out) => {
                if (tx.get(n.id))
                    return "duplicate_id";
                if (tx.size >= o.maxNodes)
                    return "max_nodes";
                if (d > maxD)
                    maxD = d;
                tx.size++;
                const fast = out ? lastFast : detFast;
                if (out && p0 === next.id) {
                    if (!sk || j >= sk.length || sk[j].id !== n.id)
                        sameOrder = false;
                    direct++;
                }
                // Reuse unchanged leaves inline during container replace to avoid entry churn and re-sealing.
                if (out && sk?.length && !n.children) {
                    const prev = !oldSub && p0 === next.id && j < sk.length && sk[j].id === n.id ? sk[j] : (oldSub ??= collectOld(sk, tx.lists)).get(n.id);
                    if (prev) {
                        const s = store.index.get(n.id);
                        if (nodesEqual(prev, n, Boolean(fast && s?.fast && s.node === prev))) {
                            out[j] = prev;
                            if (last && !val && s && s.node === prev && s.parent === p0 && s.index === j && s.depth === d) {
                                tx.ch.delete(n.id);
                                tx.reused++;
                                return;
                            }
                            const e = s && s.node === prev && s.parent === p0 && s.index === j && s.depth === d ? s : { node: prev, parent: p0, index: j, depth: d, fast: s?.fast };
                            tx.ch.set(n.id, e);
                            return;
                        }
                    }
                }
                const e = { node: n, parent: p0, index: j, depth: d, fast };
                if (tx.ch.get(n.id) !== null)
                    tx.hit.add(n.id);
                tx.ch.set(n.id, e);
                added.push(n);
                entries.push(e);
            };
            const err = reg(next, pid, idx, d0) ?? admitChildren(next, d0 + 1, root.id, o.maxNodes - tx.size, o, immutable, reg);
            if (err)
                return err;
            if (sameOrder && (!sk || direct !== sk.length))
                sameOrder = false;
            // Bottom-up reuse for containers (and leaves whose parent was a reused container).
            if (sk?.length)
                for (let k = added.length - 1; k >= 1; k--) {
                    const n = added[k], e = entries[k];
                    const prev = !oldSub && e.parent === next.id && e.index < sk.length && sk[e.index].id === n.id ? sk[e.index] : (oldSub ??= collectOld(sk, tx.lists)).get(n.id);
                    const s = e.fast ? store.index.get(n.id) : undefined;
                    if (!prev || !nodesEqual(prev, n, Boolean(s?.fast && s.node === prev)))
                        continue;
                    e.node = prev;
                    (e.parent === next.id ? next : tx.ch.get(e.parent).node).children[e.index] = prev;
                    added[k] = undefined;
                }
            for (let k = 0; k < added.length; k++) {
                const n = added[k];
                if (!n)
                    continue;
                if (immutable || val)
                    seal(n);
                if (track) {
                    if (store.index.has(n.id))
                        (tx.upd ??= new Set()).add(n.id);
                    if (n.children && (k > 0 || !sameOrder))
                        tx.mark(n.id, null);
                }
            }
            if (val)
                for (const n of added)
                    if (n && !accepted(n, o))
                        return "validation_failed";
            tx.bumpUb(pid, maxD - d0 + 1);
            if (t) {
                tx.own(pid).list[idx] = next;
                if (track && t.node.children && !next.children)
                    tx.mark(next.id, null);
            }
            else {
                tx.splice(pid, sibs, idx, last, next);
                if (track)
                    tx.mark(pid, next.id);
            }
        }
    }
    if (!ov || !ov.lists.size)
        return { changedEntries: 0, changedNodes: 0, changes: EMPTY_CHANGES, kind: 0 };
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
        tx.own(e.parent).list[tx.loc(e.parent, e)] = n;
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
        if (tx.hasRem)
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
    let oldD;
    if (tx.droots) {
        oldD = new Map();
        for (const id of tx.droots) {
            const e = store.index.get(id);
            if (e)
                oldD.set(id, e.depth);
        }
    }
    let entries = tx.ch.size + tx.reused;
    for (const [id, e] of tx.ch)
        if (e)
            store.index.set(id, e);
        else
            store.index.delete(id);
    // Resolve descendant depths of moved roots once at commit, pruning unchanged subtrees.
    if (tx.droots) {
        const danc = new Set();
        for (const pid of tx.lists.keys())
            for (let c = pid; c !== root.id && !danc.has(c);) {
                const e = store.index.get(c);
                if (!e)
                    break;
                danc.add(c);
                c = e.parent;
            }
        const st = [];
        for (const id of tx.droots) {
            const e = store.index.get(id);
            if (!e)
                continue;
            let d = 0;
            for (let c = id; c !== root.id; c = store.index.get(c).parent)
                d++;
            const ch = oldD.get(id) !== d;
            e.depth = d;
            if ((ch || danc.has(id)) && e.node.children)
                st.push([e.node, d]);
        }
        while (st.length) {
            const [n, d] = st.pop(), kids = n.children, cd = d + 1;
            for (let i = 0; i < kids.length; i++) {
                const c = kids[i], ce = store.index.get(c.id), ch = ce.depth !== cd;
                ce.depth = cd;
                if ((ch || danc.has(c.id)) && c.children)
                    st.push([c, cd]);
            }
        }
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
    return { changedEntries: entries, changedNodes: tx.hit.size, changes: track ? packChanges(pl, rem, upd) : EMPTY_CHANGES, kind: 0 };
}
function resetStore(store, nextRoot, o) {
    if (!isRoot(nextRoot) || nextRoot.id !== store.root.id)
        return "invalid_input";
    const copy = detach(nextRoot, store.immutable);
    if (!isRoot(copy) || copy.id !== store.root.id)
        return "invalid_input";
    const old = store.index, next = new Map(), boxes = [], mustSeal = store.immutable || !!o.validateNode;
    const err = admitChildren(copy, 1, copy.id, o.maxNodes, o, store.immutable, (node, parent, index, depth, out) => {
        const prevSize = next.size, fast = lastFast, prev = !node.children ? old.get(node.id) : undefined;
        let e;
        if (prev && nodesEqual(prev.node, node, Boolean(fast && prev.fast))) {
            out[index] = prev.node;
            e = prev.parent === parent && prev.index === index && prev.depth === depth ? prev : { node: prev.node, parent, index, depth, fast: prev.fast };
        }
        else if (!node.children && mustSeal)
            seal(node);
        next.set(node.id, e ??= { node, parent, index, depth, fast });
        if (next.size === prevSize)
            return "duplicate_id";
        if (node.children)
            boxes.push([e, out]);
    });
    if (err)
        return err;
    for (let i = boxes.length - 1; i >= 0; i--) {
        const [e, out] = boxes[i], prev = old.get(e.node.id);
        if (prev && nodesEqual(prev.node, e.node)) {
            e.node = prev.node;
            out[e.index] = prev.node;
        }
        else if (mustSeal)
            seal(e.node);
    }
    const same = nodesEqual(store.root, copy);
    if (!same && store.immutable) {
        Object.freeze(copy.children);
        Object.freeze(copy);
    }
    if (o.validateNode)
        for (const { node } of next.values())
            if (!accepted(node, o))
                return "validation_failed";
    if (same)
        return { changedEntries: 0, changedNodes: 0, changes: EMPTY_CHANGES, kind: 0 };
    const rem = [], upd = [], pl = [];
    for (const id of old.keys())
        if (!next.has(id))
            rem.push(id);
    let entries = rem.length;
    const log = new Set(rem);
    for (const [id, e] of next) {
        const p = old.get(id);
        if (!p || p.node !== e.node || p.parent !== e.parent || p.index !== e.index)
            entries++;
        if (!p)
            log.add(id);
        else if (p.node !== e.node && !deepEqual(p.node, e.node, true)) {
            upd.push(id);
            log.add(id);
        }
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
    return { changedEntries: entries, changedNodes: log.size, changes: packChanges(pl, rem, upd), kind: 0 };
}
export function createTreeSession(root, options) {
    try {
        const o = resolveOptions(options), store = o && initialize(root, o, true);
        if (!o || !store)
            return null;
        let busy = false, notifying = false, lastChanges = null, chKind = 0;
        const rej = {};
        const subs = new Set();
        const st = { commits: 0, rejected: 0, lastChangedEntries: 0, lastChangedNodes: 0, totalChangedNodes: 0,
            lastRejectionCategory: null, lastResyncReason: null };
        // Snapshot subscribers so unsubscribes take effect immediately and observer throws are isolated.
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
            st.lastResyncReason = resync(c);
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
                chKind = r.kind;
                lastChanges = r.changes;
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
                if (chKind) {
                    const id = lastChanges;
                    lastChanges = chKind === 1 ? packChanges(undefined, undefined, [id])
                        : chKind === 2 ? packChanges([id]) : packChanges(undefined, [id]);
                    chKind = 0;
                }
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
// Re-detach a validated writable tree because schema hooks may retain sealed node references.
function writableCopy(root) {
    const result = detach(root, false), st = [result];
    while (st.length) {
        const p = st.pop();
        p.children = p.children.map((x) => { const c = detach(x, false); if (c.children)
            st.push(c); return c; });
    }
    return result;
}
// Linear stateless chains transfer one index; consume before reading input, rebuild on branch.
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
