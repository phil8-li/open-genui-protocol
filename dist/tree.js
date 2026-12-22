import { GENUI_STREAM_MAX_PATCHES, isTransition } from "./events.js";
export const GENUI_TREE_MAX_DEPTH = 64;
export const GENUI_TREE_MAX_NODES = 10_000;
function resolveOptions(options) {
    const maxDepth = options?.maxDepth ?? GENUI_TREE_MAX_DEPTH;
    const maxNodes = options?.maxNodes ?? GENUI_TREE_MAX_NODES;
    const maxPatches = options?.maxPatches ?? GENUI_STREAM_MAX_PATCHES;
    const validateNode = options?.validateNode;
    if (!Number.isSafeInteger(maxDepth) ||
        maxDepth < 1 ||
        !Number.isSafeInteger(maxNodes) ||
        maxNodes < 0 ||
        !Number.isSafeInteger(maxPatches) ||
        maxPatches < 0 ||
        (validateNode !== undefined && typeof validateNode !== "function")) {
        return null;
    }
    return { maxDepth, maxNodes, maxPatches, validateNode };
}
function isRecord(value) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function isValidRoot(root) {
    if (!isRecord(root))
        return false;
    return typeof root.id === "string" && root.id.length > 0 && Array.isArray(root.children);
}
// Node references are immutable, parent links are IDs. Copying a parent therefore
// never requires retargeting every child. Only splices shift sibling positions.
function validNode(node, rootId) {
    return isRecord(node) && typeof node.id === "string" && !!node.id && node.id !== rootId &&
        typeof node.type === "string" && !!node.type &&
        (node.children === undefined || Array.isArray(node.children));
}
export function nodeMap(root, options) {
    try {
        const limits = resolveOptions(options);
        if (!limits || !isValidRoot(root))
            return null;
        const nodes = new Map();
        const stack = [{ children: root.children, depth: 1 }];
        while (stack.length) {
            const { children, depth } = stack.pop();
            if (depth > limits.maxDepth || children.length > limits.maxNodes - nodes.size)
                return null;
            for (const node of children) {
                if (!validNode(node, root.id) || nodes.has(node.id) ||
                    (limits.validateNode && !limits.validateNode(node)))
                    return null;
                nodes.set(node.id, node);
                if (node.children?.length)
                    stack.push({ children: node.children, depth: depth + 1 });
            }
        }
        return nodes;
    }
    catch {
        return null;
    }
}
// Detach host data once, including arbitrary payload fields. Never freeze caller
// objects. Non-JSON structured-clone types (Date, Map, etc.) have mutable internal
// slots; they remain supported by patchTree but cannot enter the persistent cache.
function freezePayload(value) {
    const stack = [value];
    const seen = new Set();
    while (stack.length) {
        const next = stack.pop();
        if (seen.has(next))
            continue;
        seen.add(next);
        if (!Array.isArray(next) && Object.getPrototypeOf(next) !== Object.prototype)
            return false;
        for (const child of Object.values(next)) {
            if (child && typeof child === "object")
                stack.push(child);
        }
        Object.freeze(next);
    }
    return true;
}
function detach(source, ownership) {
    // Match structuredClone's own enumerable string keys. Spreading the input
    // would also invoke symbol getters and leak untracked symbol-keyed objects.
    const copy = {};
    for (const key of Object.keys(source)) {
        let value = source[key];
        if (key !== "children" && value !== null &&
            (typeof value === "object" || typeof value === "function" || typeof value === "symbol")) {
            value = structuredClone(value);
            if (ownership.immutable && !freezePayload(value))
                throw new TypeError("Mutable payload");
        }
        if (key === "__proto__") {
            Object.defineProperty(copy, key, { value, enumerable: true, writable: true, configurable: true });
        }
        else
            copy[key] = value;
    }
    return copy;
}
// Iterative admission, even for a chain deeper than structuredClone's call stack.
// Writes only to a fresh index or an uncommitted transaction overlay.
function admit(node, parent, index, depth, rootId, options, ownership, register) {
    const result = [];
    const stack = [{ node, parent, index, depth, output: result }];
    while (stack.length) {
        const frame = stack.pop();
        if (frame.depth > options.maxDepth || !isRecord(frame.node))
            return null;
        const copy = detach(frame.node, ownership);
        if (!validNode(copy, rootId))
            return null;
        const children = copy.children;
        if (children) {
            if (children.length + stack.length >= options.maxNodes)
                return null;
            const output = [];
            copy.children = output;
            for (let i = children.length - 1; i >= 0; i--) {
                stack.push({ node: children[i], parent: copy.id, index: i, depth: frame.depth + 1, output });
            }
        }
        frame.output.push(copy);
        if (!register({ node: copy, parent: frame.parent, index: frame.index, depth: frame.depth }))
            return null;
    }
    return result[0];
}
// Seal all descendants before exposing the first parent to a schema hook.
function seal(node) {
    if (node.children)
        Object.freeze(node.children);
    Object.freeze(node);
}
function initialize(root, options, immutable) {
    if (!isValidRoot(root))
        return null;
    const ownership = { immutable };
    const copy = detach(root, ownership);
    if (!isValidRoot(copy) || copy.children.length > options.maxNodes)
        return null;
    const index = new Map();
    const register = (entry) => {
        if (index.size >= options.maxNodes || index.has(entry.node.id))
            return false;
        index.set(entry.node.id, entry);
        return true;
    };
    const children = [];
    for (let i = 0, count = copy.children.length; i < count; i++) {
        const next = admit(copy.children[i], copy.id, i, 1, copy.id, options, ownership, register);
        if (!next)
            return null;
        children.push(next);
    }
    if (immutable || options.validateNode)
        for (const { node } of index.values())
            seal(node);
    if (options.validateNode) {
        for (const { node } of index.values())
            if (!options.validateNode(node))
                return null;
    }
    copy.children = children;
    if (immutable) {
        Object.freeze(children);
        Object.freeze(copy);
    }
    return { root: copy, index, immutable };
}
/** No writes reach the live index until every operation and schema check passes. */
function transact(store, patches, options) {
    if (!Array.isArray(patches))
        return null;
    const count = patches.length;
    if (count > options.maxPatches)
        return null;
    let { root } = store;
    let size = store.index.size;
    const { immutable } = store;
    const changes = new Map();
    const lookup = (id) => changes.has(id) ? changes.get(id) : store.index.get(id);
    for (let i = 0; i < count; i++) {
        const patch = patches[i];
        if (!isRecord(patch))
            return null;
        const { op, transition } = patch;
        if (transition !== undefined && !isTransition(transition))
            return null;
        let parent, index;
        if (op === "insert") {
            parent = patch.parentId;
            index = patch.index;
        }
        else if (op === "replace" || op === "remove") {
            const target = lookup(patch.nodeId);
            if (!target)
                return null;
            parent = target.parent;
            index = target.index;
            const removed = [target.node];
            while (removed.length) {
                const node = removed.pop();
                changes.set(node.id, null);
                size--;
                if (node.children)
                    for (const child of node.children)
                        removed.push(child);
            }
        }
        else
            return null;
        let entry = parent === root.id ? undefined : lookup(parent);
        const container = parent === root.id ? root : entry?.node;
        if (!container?.children || !Number.isSafeInteger(index) || index < 0 || index > container.children.length)
            return null;
        let children = container.children.slice();
        if (op === "remove") {
            children.splice(index, 1);
        }
        else {
            const added = [];
            const next = admit(patch.node, parent, index, (entry?.depth ?? 0) + 1, root.id, options, store, (inserted) => {
                if (size >= options.maxNodes || lookup(inserted.node.id))
                    return false;
                size++;
                changes.set(inserted.node.id, inserted);
                added.push(inserted);
                return true;
            });
            if (!next)
                return null;
            if (op === "replace" && next.id !== children[index].id)
                return null;
            if (immutable || options.validateNode)
                for (const item of added)
                    seal(item.node);
            if (options.validateNode) {
                for (const item of added)
                    if (!options.validateNode(item.node))
                        return null;
            }
            children.splice(index, op === "replace" ? 1 : 0, next);
        }
        if (op !== "replace") {
            for (let i = index + (op === "insert" ? 1 : 0); i < children.length; i++) {
                const id = children[i].id;
                changes.set(id, { ...lookup(id), index: i });
            }
        }
        // Copy only the path back to the root. Defer ancestor schema checks so a
        // remove + insert may temporarily violate a nonempty-group constraint.
        while (entry) {
            const node = { ...entry.node, children };
            if (immutable || options.validateNode)
                seal(node);
            changes.set(node.id, { ...entry, node });
            const above = entry.parent === root.id ? undefined : lookup(entry.parent);
            children = (above?.node ?? root).children.slice();
            children[entry.index] = node;
            entry = above;
        }
        root = { ...root, children };
        if (immutable) {
            Object.freeze(children);
            Object.freeze(root);
        }
    }
    if (options.validateNode) {
        for (const entry of changes.values()) {
            if (entry && !options.validateNode(entry.node))
                return null;
        }
    }
    for (const [id, entry] of changes) {
        if (entry)
            store.index.set(id, entry);
        else
            store.index.delete(id);
    }
    store.root = root;
    return changes.size;
}
export function createTreeSession(root, options) {
    try {
        const limits = resolveOptions(options);
        if (!limits)
            return null;
        const store = initialize(root, limits, true);
        if (!store)
            return null;
        let busy = false, commits = 0, rejected = 0, lastChangedEntries = 0;
        return {
            get size() { return store.index.size; },
            snapshot: () => store.root,
            getNode: (id) => store.index.get(id)?.node,
            stats: () => ({ size: store.index.size, commits, rejected, lastChangedEntries }),
            apply(patches) {
                if (busy)
                    return null;
                busy = true;
                try {
                    const changed = transact(store, patches, limits);
                    if (changed !== null) {
                        commits++;
                        lastChangedEntries = changed;
                        return store.root;
                    }
                }
                catch {
                    // Throwing schema hooks and uncloneable values reject the entire batch.
                }
                finally {
                    busy = false;
                }
                rejected++;
                return null;
            },
        };
    }
    catch {
        return null;
    }
}
// A linear stateless chain can transfer ownership of ONE index. Consume it
// before reading patch data (which may re-enter); branching an old snapshot
// simply rebuilds. Never trust mutable roots, changed limits or schema hooks.
const indexes = new WeakMap();
export function patchTree(root, patches, options) {
    try {
        const limits = resolveOptions(options);
        if (!limits || !Array.isArray(patches) || patches.length > limits.maxPatches)
            return null;
        const immutable = options?.immutable === true;
        const cached = immutable && !limits.validateNode && indexes.get(root);
        let store;
        if (cached && cached.maxDepth === limits.maxDepth && cached.maxNodes === limits.maxNodes) {
            indexes.delete(root);
            store = cached.store;
        }
        else {
            store = initialize(root, limits, immutable);
        }
        if (!store || transact(store, patches, limits) === null)
            return null;
        // Hooks see frozen structure, even on the writable path. Return a new
        // mutable copy and verify its shape without callbacks or recursive cloning.
        if (!immutable && limits.validateNode) {
            return initialize(store.root, { ...limits, validateNode: undefined }, false)?.root ?? null;
        }
        if (immutable && !limits.validateNode) {
            indexes.set(store.root, { store, maxNodes: limits.maxNodes, maxDepth: limits.maxDepth });
        }
        return store.root;
    }
    catch {
        return null;
    }
}
