import { isNodeId, parseSurfaceEventResult, } from "./events.js";
export * from "./events.js";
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
function parseItem(raw) {
    if (!isPlainRecord(raw) || !isNodeId(raw.id) || typeof raw.type !== "string") {
        throw new SurfaceError("invalid_item", "Invalid item");
    }
    if (raw.type === "heading" || raw.type === "text" || raw.type === "button") {
        const keys = Object.keys(raw);
        if (keys.length !== 3 ||
            !Object.hasOwn(raw, "text") ||
            typeof raw.text !== "string" ||
            raw.text.length > GENUI_MAX_TEXT_LENGTH) {
            throw new SurfaceError("invalid_item", "Invalid item");
        }
        return { id: raw.id, type: raw.type, text: raw.text };
    }
    if (raw.type === "field") {
        for (const key of Object.keys(raw)) {
            if (key !== "id" &&
                key !== "type" &&
                key !== "label" &&
                key !== "value" &&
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
        if (raw.value !== undefined)
            field.value = raw.value;
        if (raw.placeholder !== undefined)
            field.placeholder = raw.placeholder;
        return field;
    }
    throw new SurfaceError("invalid_item", `Unsupported item type: ${raw.type}`);
}
function checkItems(surfaceId, items) {
    if (items.length > GENUI_MAX_ITEMS) {
        throw new SurfaceError("too_many_items", `Surface exceeds maximum of ${GENUI_MAX_ITEMS} items`);
    }
    const seen = new Set([surfaceId]);
    for (const entry of items) {
        if (seen.has(entry.id)) {
            throw new SurfaceError("duplicate_id", `Duplicate node id: ${entry.id}`);
        }
        seen.add(entry.id);
    }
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
        const items = root.children.map(parseItem);
        checkItems(id, items);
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
    const items = [...previous.items];
    for (const op of event.data.patch) {
        if (op.op === "insert") {
            if (op.parentId !== id || op.index < 0 || op.index > items.length) {
                throw new SurfaceError("out_of_range", "Invalid insertion");
            }
            items.splice(op.index, 0, parseItem(op.node));
        }
        else {
            const i = items.findIndex((x) => x.id === op.nodeId);
            if (i < 0) {
                throw new SurfaceError("unknown_node", `Unknown node: ${op.nodeId}`);
            }
            if (op.op === "remove") {
                items.splice(i, 1);
            }
            else {
                const nextItem = parseItem(op.node);
                if (nextItem.id !== op.nodeId) {
                    throw new SurfaceError("replacement_id_mismatch", `Replacement node id "${nextItem.id}" does not match target "${op.nodeId}"`);
                }
                items[i] = nextItem;
            }
        }
        checkItems(id, items);
    }
    return { ...previous, revision: event.data.nextRevision, items };
}
/** Replay a sequence of surface events, capturing an immutable snapshot after each event. */
export function replay(events, options) {
    let state = options?.initialState;
    const snapshots = [];
    for (const raw of events) {
        state = apply(state, raw, options);
        snapshots.push(state);
    }
    if (!state) {
        throw new SurfaceError("invalid_start", "Cannot replay empty event sequence without initialState");
    }
    return { snapshots, final: state };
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
        button.disabled = state.status !== "completed";
        button.onclick =
            !button.disabled && options.onSelect ? () => options.onSelect?.(nodeId) : null;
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
            };
            const onInput = () => {
                createdBinding.dirty = true;
                const currentKey = createdBinding.draftKey(createdBinding.surfaceId, createdBinding.nodeId);
                createdBinding.drafts?.set(currentKey, inputEl.value);
                createdBinding.onDraft?.(createdBinding.nodeId, inputEl.value);
            };
            if (typeof inputEl.addEventListener === "function") {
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
function buildOrUpdateAlert(doc, existing, state) {
    const alertEl = existing ?? doc.createElement("div");
    setAttr(alertEl, "data-surface-alert", "true");
    setAttr(alertEl, "role", "alert");
    const message = failureAlertText(state);
    if (alertEl.textContent !== message)
        alertEl.textContent = message;
    return alertEl;
}
/**
 * Reconcile surface DOM nodes in-place by `data-node-id` key so existing elements,
 * active focus, and unsaved local field drafts survive unrelated updates.
 */
export function renderKeyed(root, state, options = {}) {
    const doc = root.ownerDocument;
    if (!canReconcileInPlace(root)) {
        const built = state.items.map((node) => buildOrUpdateNode(doc, undefined, node, state, options));
        if (state.status === "failed") {
            built.push(buildOrUpdateAlert(doc, undefined, state));
        }
        root.replaceChildren(...built);
        return;
    }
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
}
export function render(root, state, onSelect) {
    renderKeyed(root, state, { onSelect });
}
