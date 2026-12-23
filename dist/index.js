import { isNodeId, isTransition, parseSurfaceEventResult, } from "./events.js";
export * from "./events.js";
export { createTreeSession } from "./tree.js";
export const GENUI_MAX_ITEMS = 128;
export const GENUI_MAX_TEXT_LENGTH = 4096;
export class SurfaceError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = "SurfaceError";
        this.code = code;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
/** Host helper to scope user input drafts cleanly per surfaceId. */
export function createDraftScope() {
    const scopes = new Map();
    return {
        forSurface(surfaceId) {
            let map = scopes.get(surfaceId);
            if (!map) {
                map = new Map();
                scopes.set(surfaceId, map);
            }
            return map;
        },
        clear(surfaceId) {
            if (surfaceId === undefined)
                scopes.clear();
            else
                scopes.delete(surfaceId);
        },
    };
}
function isPlainRecord(value) {
    if (!value || typeof value !== "object" || Array.isArray(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}
function parseItem(raw, transition) {
    if (!isPlainRecord(raw) || !isNodeId(raw.id) || typeof raw.type !== "string") {
        throw new SurfaceError("invalid_item", "Invalid item");
    }
    if (raw.transition !== undefined && !isTransition(raw.transition)) {
        throw new SurfaceError("invalid_item", "Invalid transition");
    }
    const hint = transition ?? raw.transition;
    if (raw.type === "heading" || raw.type === "text" || raw.type === "button") {
        const keys = Object.keys(raw);
        if (keys.length !== (raw.transition === undefined ? 3 : 4) ||
            !Object.hasOwn(raw, "text") ||
            typeof raw.text !== "string" ||
            raw.text.length > GENUI_MAX_TEXT_LENGTH) {
            throw new SurfaceError("invalid_item", "Invalid item");
        }
        const item = { id: raw.id, type: raw.type, text: raw.text };
        if (hint !== undefined)
            item.transition = hint;
        return item;
    }
    if (raw.type === "field") {
        for (const key of Object.keys(raw)) {
            if (key !== "id" &&
                key !== "type" &&
                key !== "label" &&
                key !== "value" &&
                key !== "transition" &&
                key !== "placeholder") {
                throw new SurfaceError("invalid_item", "Invalid field item");
            }
        }
        if (typeof raw.label !== "string" || raw.label.length > GENUI_MAX_TEXT_LENGTH) {
            throw new SurfaceError("invalid_item", "Invalid field label");
        }
        if (raw.value !== undefined &&
            (typeof raw.value !== "string" || raw.value.length > GENUI_MAX_TEXT_LENGTH)) {
            throw new SurfaceError("invalid_item", "Invalid field value");
        }
        if (raw.placeholder !== undefined &&
            (typeof raw.placeholder !== "string" || raw.placeholder.length > GENUI_MAX_TEXT_LENGTH)) {
            throw new SurfaceError("invalid_item", "Invalid field placeholder");
        }
        const field = { id: raw.id, type: "field", label: raw.label };
        if (hint !== undefined)
            field.transition = hint;
        if (raw.value !== undefined)
            field.value = raw.value;
        if (raw.placeholder !== undefined)
            field.placeholder = raw.placeholder;
        return field;
    }
    throw new SurfaceError("invalid_item", `Unsupported item type: ${raw.type}`);
}
const layouts = new WeakMap();
function indexItems(surfaceId, items) {
    if (items.length > GENUI_MAX_ITEMS) {
        throw new SurfaceError("too_many_items", `Surface exceeds maximum of ${GENUI_MAX_ITEMS} items`);
    }
    const positions = new Map();
    for (const entry of items) {
        if (entry.id === surfaceId || positions.has(entry.id)) {
            throw new SurfaceError("duplicate_id", `Duplicate node id: ${entry.id}`);
        }
        positions.set(entry.id, positions.size);
    }
    return { token: Symbol(), surfaceId, ids: [...positions.keys()], positions };
}
// Item.id remains writable for legacy callers. Verify once per batch, not once
// per operation; a changed layout cannot use the old map or the DOM delta.
function currentLayout(surfaceId, items) {
    const layout = layouts.get(items);
    if (!layout || layout.surfaceId !== surfaceId || layout.ids.length !== items.length) {
        return indexItems(surfaceId, items);
    }
    for (let i = 0; i < items.length; i++) {
        if (layout.ids[i] !== items[i].id)
            return indexItems(surfaceId, items);
    }
    return layout;
}
/** Apply a complete event atomically. One root list per surface. */
export function apply(previous, raw, options) {
    const parsed = parseSurfaceEventResult(raw, options);
    if (!parsed.ok) {
        throw new SurfaceError(parsed.code, parsed.message);
    }
    const event = parsed.event;
    const id = event.data.surfaceId;
    if (event.type === "surface.started") {
        const root = event.data.root;
        const rootKeysValid = Object.keys(root).every((key) => key === "children" || key === "id");
        if (previous ||
            !rootKeysValid ||
            !Array.isArray(root.children) ||
            (root.id !== undefined && root.id !== id)) {
            throw new SurfaceError("invalid_start", "Invalid start");
        }
        const items = root.children.map((raw) => parseItem(raw));
        layouts.set(items, indexItems(id, items));
        return { id, revision: event.data.revision, status: "streaming", items };
    }
    if (!previous || previous.id !== id || previous.status !== "streaming") {
        throw new SurfaceError("inactive_surface", "Inactive surface");
    }
    if (event.type === "surface.completed") {
        if (previous.revision !== event.data.revision) {
            throw new SurfaceError("stale_revision", "Stale terminal event");
        }
        return { ...previous, status: "completed" };
    }
    if (event.type === "surface.failed") {
        if (previous.revision !== event.data.revision) {
            throw new SurfaceError("stale_revision", "Stale terminal event");
        }
        return {
            ...previous,
            status: "failed",
            error: { code: event.data.error.code, message: event.data.error.message },
        };
    }
    if (event.data.baseRevision !== previous.revision) {
        throw new SurfaceError("stale_revision", "Stale patch");
    }
    const items = previous.items.slice();
    const prior = currentLayout(id, previous.items);
    let layout = { ...prior, token: Symbol(), base: prior.token, dirty: [] };
    for (const op of event.data.patch) {
        if (op.op === "insert") {
            if (op.parentId !== id || op.index < 0 || op.index > items.length) {
                throw new SurfaceError("out_of_range", "Invalid insertion");
            }
            items.splice(op.index, 0, parseItem(op.node, op.transition));
            layout = indexItems(id, items);
        }
        else {
            const i = layout.positions.get(op.nodeId);
            if (i === undefined) {
                throw new SurfaceError("unknown_node", `Unknown node: ${op.nodeId}`);
            }
            if (op.op === "remove") {
                items.splice(i, 1);
                layout = indexItems(id, items);
            }
            else {
                const nextItem = parseItem(op.node, op.transition);
                if (nextItem.id !== op.nodeId) {
                    throw new SurfaceError("replacement_id_mismatch", `Replacement node id "${nextItem.id}" does not match target "${op.nodeId}"`);
                }
                if (items[i].type !== nextItem.type)
                    layout.dirty = undefined;
                layout.dirty?.push(i);
                items[i] = nextItem;
            }
        }
    }
    layouts.set(items, layout);
    return { ...previous, revision: event.data.nextRevision, items };
}
/** Pure state selector. Supply the complete set of item dependencies for
 * cross-revision reuse; otherwise only repeated reads of one state are cached. */
export function createSelector(selector, itemIds) {
    const ids = itemIds?.slice();
    let previous, result;
    function item(state, id) {
        const layout = layouts.get(state.items);
        if (!layout)
            return state.items.find((candidate) => candidate.id === id);
        const i = layout.positions.get(id);
        return i === undefined ? undefined : state.items[i];
    }
    return (state) => {
        if (previous === state)
            return result;
        const last = previous;
        if (!last || !ids || last.id !== state.id || last.status !== state.status || last.error !== state.error ||
            ids.some((id) => item(last, id) !== item(state, id)))
            result = selector(state);
        previous = state;
        return result;
    };
}
function sameItem(a, b) {
    if (a === b)
        return true;
    if (a.id !== b.id || a.type !== b.type || a.transition !== b.transition)
        return false;
    return a.type === "field" && b.type === "field"
        ? a.label === b.label && a.value === b.value && a.placeholder === b.placeholder
        : a.type !== "field" && b.type !== "field" && a.text === b.text;
}
/** A bounded single-surface timeline. Repeating the current streaming snapshot
 * is a no-op. Terminal events share its revision; jump selects the latest entry. */
export function createHistoryBuffer({ maxSnapshots = 128 } = {}) {
    if (!Number.isSafeInteger(maxSnapshots) || maxSnapshots < 1)
        throw new RangeError("Invalid maxSnapshots");
    const slots = [];
    const latest = new Map();
    let first = 0, end = 0, cursor = -1;
    const at = (position) => slots[position % maxSnapshots];
    return {
        get size() { return end - first; },
        current: () => at(cursor),
        back: () => cursor > first ? at(--cursor) : undefined,
        forward: () => cursor + 1 < end ? at(++cursor) : undefined,
        jumpToRevision(revision) {
            const position = latest.get(revision);
            if (position === undefined)
                return undefined;
            cursor = position;
            return at(cursor);
        },
        snapshots: () => Array.from({ length: end - first }, (_, i) => at(first + i)),
        push(state) {
            const current = at(cursor);
            if (current && (current.id !== state.id || current.revision > state.revision)) {
                throw new RangeError("History requires one surface with nondecreasing revisions");
            }
            // Ignore reconnect duplicates before discarding forward history. A distinct
            // edit at the same revision is not a duplicate, nor is completion/failure.
            if (current?.status === "streaming" && state.status === "streaming" &&
                current.revision === state.revision && current.items.length === state.items.length &&
                current.items.every((item, i) => sameItem(item, state.items[i])))
                return;
            // A push after undo discards the abandoned branch and its references.
            while (end > cursor + 1) {
                end--;
                latest.delete(at(end).revision);
                slots[end % maxSnapshots] = undefined;
            }
            if (current)
                latest.set(current.revision, cursor);
            if (end - first === maxSnapshots) {
                const revision = at(first).revision;
                if (latest.get(revision) === first)
                    latest.delete(revision);
                first++;
            }
            cursor = end++;
            slots[cursor % maxSnapshots] = state;
            latest.set(state.revision, cursor);
        },
    };
}
/** Replay a sequence of surface events, capturing an immutable snapshot after each event. */
export function replay(events, options) {
    let state = options?.initialState;
    const history = options?.maxSnapshots === undefined ? undefined : createHistoryBuffer(options);
    const snapshots = [];
    for (const raw of events) {
        state = apply(state, raw, options);
        if (history)
            history.push(state);
        else
            snapshots.push(state);
    }
    if (!state) {
        throw new SurfaceError("invalid_start", "Cannot replay empty event sequence without initialState");
    }
    return { snapshots: history?.snapshots() ?? snapshots, final: state };
}
function itemFallbackText(raw) {
    if (typeof raw.text === "string" && raw.text.length > 0)
        return raw.text;
    if (typeof raw.label === "string") {
        if (typeof raw.value === "string" && raw.value.length > 0) {
            return `${raw.label}: ${raw.value}`;
        }
        return raw.label;
    }
    const kind = typeof raw.type === "string" && raw.type.length > 0 ? raw.type : "unknown";
    return `[${kind}]`;
}
function failureAlertText(state) {
    return state.error ? `${state.error.message} (${state.error.code})` : "Surface failed.";
}
const defaultDraftKey = (_surfaceId, nodeId) => nodeId;
/** Render a surface state as plain text without requiring a DOM. */
export function renderText(state, options) {
    const draftKey = options?.draftKey ?? defaultDraftKey;
    const lines = [];
    for (const rawNode of state.items) {
        const id = typeof rawNode.id === "string" ? rawNode.id : "";
        if (rawNode.type === "heading" && typeof rawNode.text === "string") {
            lines.push(`# ${rawNode.text}`);
        }
        else if (rawNode.type === "text" && typeof rawNode.text === "string") {
            lines.push(rawNode.text);
        }
        else if (rawNode.type === "button" && typeof rawNode.text === "string") {
            lines.push(state.status === "completed" ? `[${rawNode.text}]` : `[${rawNode.text}] (disabled)`);
        }
        else if (rawNode.type === "field" && typeof rawNode.label === "string") {
            const key = draftKey(state.id, id);
            const value = options?.drafts?.has(key)
                ? options.drafts.get(key)
                : typeof rawNode.value === "string"
                    ? rawNode.value
                    : "";
            if (value.length > 0) {
                lines.push(`${rawNode.label}: ${value}`);
            }
            else if (typeof rawNode.placeholder === "string" && rawNode.placeholder.length > 0) {
                lines.push(`${rawNode.label}: (${rawNode.placeholder})`);
            }
            else {
                lines.push(`${rawNode.label}:`);
            }
        }
        else {
            lines.push(itemFallbackText(rawNode));
        }
    }
    if (state.status === "failed") {
        lines.push(`Error: ${failureAlertText(state)}`);
    }
    return lines.join("\n");
}
const fieldBindings = new WeakMap();
function setAttr(el, name, value) {
    if (typeof el.setAttribute === "function")
        el.setAttribute(name, value);
}
function getAttr(el, name) {
    return typeof el.getAttribute === "function" ? el.getAttribute(name) : null;
}
function canReconcileInPlace(root) {
    const candidate = root;
    return (typeof candidate.insertBefore === "function" &&
        typeof candidate.removeChild === "function" &&
        candidate.children != null &&
        typeof candidate.children.length === "number");
}
function nodeRenderType(raw) {
    if (raw.type === "heading" ||
        raw.type === "text" ||
        raw.type === "button" ||
        raw.type === "field") {
        return raw.type;
    }
    return "fallback";
}
function buildOrUpdateNode(doc, existing, rawNode, state, options) {
    const element = reconcileNode(doc, existing, rawNode, state, options);
    if (isTransition(rawNode.transition))
        setAttr(element, "data-transition", rawNode.transition);
    else if (existing && getAttr(element, "data-transition") !== null)
        element.removeAttribute?.("data-transition");
    return element;
}
function reconcileNode(doc, existing, rawNode, state, options) {
    const nodeId = typeof rawNode.id === "string" ? rawNode.id : "";
    const kind = nodeRenderType(rawNode);
    const draftKey = options.draftKey ?? defaultDraftKey;
    if (kind === "button") {
        const button = (existing ?? doc.createElement("button"));
        setAttr(button, "data-surface-id", state.id);
        setAttr(button, "data-node-id", nodeId);
        setAttr(button, "data-node-type", "button");
        button.type = "button";
        const text = typeof rawNode.text === "string" ? rawNode.text : "";
        if (button.textContent !== text)
            button.textContent = text;
        const { actionKeys } = options;
        if (state.status === "completed" && actionKeys) {
            const key = JSON.stringify([state.id, nodeId]);
            const select = () => {
                if (button.onclick !== select)
                    return; // stale handler after disposal or replay
                button.disabled = true;
                button.onclick = null;
                // Another mount may have claimed the key since the last render.
                if (actionKeys.has(key))
                    return;
                actionKeys.add(key);
                options.onSelect?.(nodeId);
            };
            button.disabled = actionKeys.has(key);
            button.onclick = !button.disabled && options.onSelect ? select : null;
        }
        else {
            button.disabled = state.status !== "completed";
            button.onclick = !button.disabled && options.onSelect ? () => options.onSelect?.(nodeId) : null;
        }
        return button;
    }
    if (kind === "field") {
        const labelText = typeof rawNode.label === "string" ? rawNode.label : "";
        const serverValue = typeof rawNode.value === "string" ? rawNode.value : "";
        const placeholder = typeof rawNode.placeholder === "string" ? rawNode.placeholder : "";
        const key = draftKey(state.id, nodeId);
        const hasDraft = options.drafts?.has(key) ?? false;
        let container = existing;
        let binding = container ? fieldBindings.get(container) : undefined;
        if (!container || !binding) {
            container = doc.createElement("div");
            setAttr(container, "data-surface-id", state.id);
            setAttr(container, "data-node-id", nodeId);
            setAttr(container, "data-node-type", "field");
            const labelEl = doc.createElement("label");
            const inputEl = doc.createElement("input");
            inputEl.type = "text";
            setAttr(inputEl, "data-field-input", nodeId);
            labelEl.textContent = labelText;
            setAttr(inputEl, "aria-label", labelText);
            inputEl.placeholder = placeholder;
            inputEl.value = hasDraft ? options.drafts.get(key) : serverValue;
            if (typeof container.appendChild === "function") {
                container.appendChild(labelEl);
                container.appendChild(inputEl);
            }
            const createdBinding = {
                surfaceId: state.id,
                nodeId,
                drafts: options.drafts,
                onDraft: options.onDraft,
                draftKey,
                dirty: false,
                labelEl,
                inputEl,
                onInput,
            };
            function onInput() {
                createdBinding.dirty = true;
                const currentKey = createdBinding.draftKey(createdBinding.surfaceId, createdBinding.nodeId);
                createdBinding.drafts?.set(currentKey, inputEl.value);
                createdBinding.onDraft?.(createdBinding.nodeId, inputEl.value);
            }
            if (typeof inputEl.addEventListener === "function" && typeof inputEl.removeEventListener === "function") {
                inputEl.addEventListener("input", onInput);
            }
            else {
                inputEl.oninput = onInput;
            }
            fieldBindings.set(container, createdBinding);
            return container;
        }
        binding.surfaceId = state.id;
        binding.nodeId = nodeId;
        binding.drafts = options.drafts;
        binding.onDraft = options.onDraft;
        binding.draftKey = draftKey;
        if (binding.labelEl.textContent !== labelText) {
            binding.labelEl.textContent = labelText;
        }
        setAttr(binding.inputEl, "aria-label", labelText);
        if (binding.inputEl.placeholder !== placeholder) {
            binding.inputEl.placeholder = placeholder;
        }
        const isFocused = doc.activeElement === binding.inputEl;
        if (hasDraft) {
            const draftValue = options.drafts.get(key);
            if (!isFocused && binding.inputEl.value !== draftValue) {
                binding.inputEl.value = draftValue;
            }
        }
        else if (options.drafts !== undefined) {
            if (!isFocused) {
                binding.dirty = false;
                if (binding.inputEl.value !== serverValue) {
                    binding.inputEl.value = serverValue;
                }
            }
        }
        else if (!isFocused && !binding.dirty) {
            if (binding.inputEl.value !== serverValue) {
                binding.inputEl.value = serverValue;
            }
        }
        return container;
    }
    if (kind === "heading" || kind === "text") {
        const element = existing ?? doc.createElement(kind === "heading" ? "h2" : "p");
        setAttr(element, "data-surface-id", state.id);
        setAttr(element, "data-node-id", nodeId);
        setAttr(element, "data-node-type", kind);
        const text = typeof rawNode.text === "string" ? rawNode.text : "";
        if (element.textContent !== text)
            element.textContent = text;
        return element;
    }
    const fallback = existing ?? doc.createElement("p");
    setAttr(fallback, "data-surface-id", state.id);
    setAttr(fallback, "data-node-id", nodeId);
    setAttr(fallback, "data-node-type", "fallback");
    const fallbackText = itemFallbackText(rawNode);
    if (fallback.textContent !== fallbackText)
        fallback.textContent = fallbackText;
    return fallback;
}
/** Use a persistent, host-owned sibling region. Failures retain role=alert. */
export function announce(region, message) {
    setAttr(region, "aria-live", "polite");
    setAttr(region, "aria-atomic", "true");
    if (region.textContent !== message)
        region.textContent = message;
}
function buildOrUpdateAlert(doc, existing, state) {
    const alertEl = existing ?? doc.createElement("div");
    setAttr(alertEl, "data-surface-alert", "true");
    setAttr(alertEl, "role", "alert");
    const message = failureAlertText(state);
    if (alertEl.textContent !== message)
        alertEl.textContent = message;
    return alertEl;
}
const mounts = new WeakMap();
function release(element) {
    const binding = fieldBindings.get(element);
    if (binding) {
        const { inputEl, onInput } = binding;
        inputEl.removeEventListener?.("input", onInput);
        if (inputEl.oninput === onInput)
            inputEl.oninput = null;
        fieldBindings.delete(element);
    }
    if (element.onclick)
        element.onclick = null;
}
/** Disconnect handlers before the host discards or repurposes a container. */
export function disposeKeyed(root) {
    const mount = mounts.get(root);
    if (!mount)
        return;
    for (const element of mount.elements)
        release(element);
    mounts.delete(root);
}
function remember(root, state, options, elements) {
    const fields = [];
    for (let i = 0; i < elements.length; i++)
        if (fieldBindings.has(elements[i]))
            fields.push(i);
    mounts.set(root, {
        elements, fields, options: { ...options }, token: layouts.get(state.items)?.token,
        id: state.id, status: state.status, rendered: state.items.map((item) => ({ ...item })),
    });
}
// Replacements with the same layout need no DOM key scan. Never replay a delta
// against a skipped revision or a different branch with the same revision.
function renderDelta(root, mount, state, options) {
    const layout = layouts.get(state.items);
    const prior = mount.options;
    if (!layout?.dirty || layout.base !== mount.token || mount.rendered.length !== state.items.length ||
        mount.id !== state.id || mount.status !== "streaming" || state.status !== "streaming" ||
        prior.onDraft !== options.onDraft || prior.drafts !== options.drafts ||
        prior.draftKey !== options.draftKey || root.children.length !== mount.elements.length)
        return false;
    // The last rendered values are separate from caller-owned, writable items.
    // Detect edits and external removals without reading clean DOM attributes.
    for (let i = 0; i < mount.elements.length; i++) {
        const old = mount.rendered[i], item = state.items[i];
        if (root.children[i] !== mount.elements[i] || old.id !== item.id || old.type !== item.type)
            return false;
        if (!layout.dirty.includes(i) && !sameItem(old, item))
            return false;
    }
    for (const i of mount.fields) {
        // Draft maps are host-mutable. An unfocused field may also need a deferred
        // server value after blur, even if its Item reference has not changed.
        const element = mount.elements[i];
        const binding = fieldBindings.get(element);
        if (!binding)
            return false;
        if (root.ownerDocument.activeElement === binding.inputEl)
            continue;
        const item = state.items[i];
        const draft = options.drafts?.get(binding.draftKey(state.id, item.id));
        if (draft === undefined && options.drafts)
            binding.dirty = false;
        if (draft === undefined && binding.dirty)
            continue;
        const value = draft ?? item.value ?? "";
        if (binding.inputEl.value !== value)
            binding.inputEl.value = value;
    }
    for (const i of layout.dirty) {
        buildOrUpdateNode(root.ownerDocument, mount.elements[i], state.items[i], state, options);
        mount.rendered[i] = { ...state.items[i] };
    }
    mount.token = layout.token;
    return true;
}
/**
 * Reconcile surface DOM nodes in-place by `data-node-id` key so existing elements,
 * active focus, and unsaved local field drafts survive unrelated updates.
 */
export function renderKeyed(root, state, options = {}) {
    const doc = root.ownerDocument;
    if (!canReconcileInPlace(root)) {
        disposeKeyed(root);
        const built = state.items.map((node) => buildOrUpdateNode(doc, undefined, node, state, options));
        if (state.status === "failed") {
            built.push(buildOrUpdateAlert(doc, undefined, state));
        }
        root.replaceChildren(...built);
        remember(root, state, options, built);
        return;
    }
    const mount = mounts.get(root);
    if (mount && renderDelta(root, mount, state, options))
        return;
    const existingById = new Map();
    let existingAlert;
    for (let i = 0; i < root.children.length; i += 1) {
        const child = root.children[i];
        if (getAttr(child, "data-surface-alert") === "true") {
            existingAlert = child;
            continue;
        }
        const id = getAttr(child, "data-node-id");
        if (id)
            existingById.set(id, child);
    }
    const desired = [];
    const desiredSet = new Set();
    for (const rawNode of state.items) {
        const nodeId = typeof rawNode.id === "string" ? rawNode.id : "";
        const kind = nodeRenderType(rawNode);
        const candidate = nodeId ? existingById.get(nodeId) : undefined;
        const reusable = candidate &&
            getAttr(candidate, "data-surface-id") === state.id &&
            getAttr(candidate, "data-node-type") === kind
            ? candidate
            : undefined;
        if (reusable && nodeId)
            existingById.delete(nodeId);
        const el = buildOrUpdateNode(doc, reusable, rawNode, state, options);
        desired.push(el);
        desiredSet.add(el);
    }
    if (state.status === "failed") {
        const alertEl = buildOrUpdateAlert(doc, existingAlert, state);
        desired.push(alertEl);
        desiredSet.add(alertEl);
    }
    if (mount) {
        for (const element of mount.elements)
            if (!desiredSet.has(element))
                release(element);
    }
    // Remove stale nodes first so remaining nodes stay in their current relative order.
    for (let i = root.children.length - 1; i >= 0; i -= 1) {
        const child = root.children[i];
        if (!desiredSet.has(child)) {
            root.removeChild(child);
        }
    }
    // Insert or reposition only nodes that are not already at their target index.
    for (let i = 0; i < desired.length; i += 1) {
        const target = desired[i];
        const current = root.children[i];
        if (current !== target) {
            root.insertBefore(target, current ?? null);
        }
    }
    remember(root, state, options, desired);
}
export function render(root, state, onSelect) {
    renderKeyed(root, state, { onSelect });
}
