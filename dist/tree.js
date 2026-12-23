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
    const keys = Object.keys(source);
    // Common text items need only a shallow copy when all fields are strings.
    // Preserve property order and never read getters again on a generic fallback.
    if (keys.length === 3 && keys[2] === "text") {
        const fields = source;
        const item = keys[0] === "id" && keys[1] === "type"
            ? { id: fields.id, type: fields.type, text: fields.text }
            : keys[0] === "type" && keys[1] === "id"
                ? { type: fields.type, id: fields.id, text: fields.text }
                : undefined;
        if (item) {
            source = item;
            if (typeof item.id === "string" && typeof item.type === "string" && typeof item.text === "string")
                return source;
        }
    }
    const copy = {};
    for (const key of keys) {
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
function admit(input, parent, offset, depth, rootId, options, ownership, register) {
    // One frame per active sibling list, not per leaf in a wide tree.
    const result = [];
    const stack = [{ input, parent, offset, depth, output: result, count: input.length }];
    while (stack.length) {
        const frame = stack[stack.length - 1];
        const i = frame.output.length;
        if (i === frame.count) {
            stack.pop();
            continue;
        }
        if (frame.depth > options.maxDepth)
            return null;
        const source = frame.input[i];
        if (!isRecord(source))
            return null;
        const copy = detach(source, ownership);
        if (!validNode(copy, rootId))
            return null;
        const children = copy.children;
        if (children) {
            if (children.length >= options.maxNodes)
                return null;
            const output = [];
            copy.children = output;
            if (children.length)
                stack.push({ input: children, parent: copy.id, offset: 0,
                    depth: frame.depth + 1, output, count: children.length });
        }
        frame.output.push(copy);
        if (!register(copy, frame.parent, frame.offset + i, frame.depth))
            return null;
    }
    return result;
}
// Seal all descendants before exposing the first parent to a schema hook.
function seal(node) {
    if (node.children)
        Object.freeze(node.children);
    Object.freeze(node);
}
// Only recycle allocation for a linear chain of writable outputs. Every slot
// starts empty: no node or payload references, trusted IDs or saved validation.
// A branch or a reentrant call cannot borrow the same workspace twice.
const spareSlots = new WeakMap();
function initialize(root, options, immutable) {
    if (!isValidRoot(root))
        return null;
    const ownership = { immutable };
    const copy = detach(root, ownership);
    if (!isValidRoot(copy) || copy.children.length > options.maxNodes)
        return null;
    const spare = !immutable && !options.validateNode ? spareSlots.get(root) : undefined;
    if (spare)
        spareSlots.delete(root);
    const slots = spare ?? new Map();
    let size = 0;
    const register = (node, parent, index, depth) => {
        if (size >= options.maxNodes)
            return false;
        const slot = slots.get(node.id);
        if (slot) {
            if (slot.node)
                return false; // already seen in this admission
            slot.node = node;
            slot.parent = parent;
            slot.index = index;
            slot.depth = depth;
        }
        else
            slots.set(node.id, { node, parent, index, depth });
        size++;
        return true;
    };
    const children = admit(copy.children, copy.id, 0, 1, copy.id, options, ownership, register);
    if (!children)
        return null;
    // The host may have removed or renamed nodes. After pruning, all entries
    // contain exactly one freshly admitted N, at its current position.
    if (slots.size !== size) {
        for (const [id, entry] of slots)
            if (!entry.node)
                slots.delete(id);
    }
    const index = slots;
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
    let shifted;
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
        // These arrays belong to the store. Spreading a frozen array avoids the
        // slow generic slice path on engines that specialize dense iteration.
        let children = [...container.children];
        if (op === "remove") {
            children.splice(index, 1);
        }
        else {
            const added = [];
            const admitted = admit([patch.node], parent, index, (entry?.depth ?? 0) + 1, root.id, options, store, (node, parent, index, depth) => {
                if (size >= options.maxNodes || lookup(node.id))
                    return false;
                size++;
                const inserted = { node, parent, index, depth };
                changes.set(node.id, inserted);
                added.push(inserted);
                return true;
            });
            if (!admitted)
                return null;
            const next = admitted[0];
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
            if (op === "replace")
                children[index] = next;
            else
                children.splice(index, 0, next);
        }
        if (op !== "replace") {
            const start = index + (op === "insert" ? 1 : 0);
            // Without another op or validator, no one needs intermediate positions.
            // Defer sibling reindexing to commit instead of staging a wide overlay.
            if (count === 1 && !options.validateNode)
                shifted = { children, start };
            else {
                for (let i = start; i < children.length; i++) {
                    const id = children[i].id;
                    changes.set(id, { ...lookup(id), index: i });
                }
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
            children = [...(above?.node ?? root).children];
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
    if (shifted) {
        for (let i = shifted.start; i < shifted.children.length; i++) {
            store.index.get(shifted.children[i].id).index = i;
        }
    }
    store.root = root;
    return changes.size + (shifted ? shifted.children.length - shifted.start : 0);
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
// The validated tree has sealed nodes and child arrays. Hooks may retain those
// references, so detach again for writable output, but do not rebuild an index.
function writableCopy(root) {
    const ownership = { immutable: false };
    const result = detach(root, ownership);
    const stack = [result];
    while (stack.length) {
        const parent = stack.pop();
        parent.children = parent.children.map(child => {
            const copy = detach(child, ownership);
            if (copy.children)
                stack.push(copy);
            return copy;
        });
    }
    return result;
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
        if (!immutable) {
            if (limits.validateNode)
                return writableCopy(store.root);
            const slots = store.index;
            for (const slot of slots.values())
                slot.node = undefined;
            spareSlots.set(store.root, slots);
        }
        else if (!limits.validateNode) {
            indexes.set(store.root, { store, maxNodes: limits.maxNodes, maxDepth: limits.maxDepth });
        }
        return store.root;
    }
    catch {
        return null;
    }
}
