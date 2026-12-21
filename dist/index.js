import { parseSurfaceEvent } from "./events.js";
export * from "./events.js";
function item(raw) {
    const node = raw;
    if (!node ||
        typeof node.id !== "string" ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(node.id) ||
        !["heading", "text", "button"].includes(node.type) ||
        typeof node.text !== "string" ||
        node.text.length > 4096)
        throw Error("Invalid item");
    return { id: node.id, type: node.type, text: node.text };
}
function check(id, items) {
    if (items.length > 128 || new Set([id, ...items.map((x) => x.id)]).size !== items.length + 1)
        throw Error("Duplicate id or too many items");
}
/** Apply a complete event atomically. One root list per surface. */
export function apply(previous, raw) {
    const event = parseSurfaceEvent(raw);
    if (!event)
        throw Error("Invalid event");
    const id = event.data.surfaceId;
    if (event.type === "surface.started") {
        const root = event.data.root;
        if (previous || !Array.isArray(root.children))
            throw Error("Invalid start");
        const items = root.children.map(item);
        check(id, items);
        return { id, revision: event.data.revision, status: "streaming", items };
    }
    if (!previous || previous.id !== id || previous.status !== "streaming")
        throw Error("Inactive surface");
    if (event.type !== "surface.updated") {
        if (previous.revision !== event.data.revision)
            throw Error("Stale terminal event");
        return { ...previous, status: event.type === "surface.completed" ? "completed" : "failed" };
    }
    if (event.data.baseRevision !== previous.revision)
        throw Error("Stale patch");
    const items = [...previous.items];
    for (const op of event.data.patch) {
        if (op.op === "insert") {
            if (op.parentId !== id || op.index > items.length)
                throw Error("Invalid insertion");
            items.splice(op.index, 0, item(op.node));
        }
        else {
            const i = items.findIndex((x) => x.id === op.nodeId);
            if (i < 0)
                throw Error("Unknown node");
            if (op.op === "remove")
                items.splice(i, 1);
            else
                items[i] = item(op.node);
        }
        check(id, items);
    }
    return { ...previous, revision: event.data.nextRevision, items };
}
export function render(root, state, onSelect) {
    const doc = root.ownerDocument;
    root.replaceChildren(...state.items.map((node) => {
        if (node.type === "button") {
            const button = doc.createElement("button");
            button.type = "button";
            button.textContent = node.text;
            button.disabled = state.status !== "completed";
            if (!button.disabled)
                button.onclick = () => onSelect(node.id);
            return button;
        }
        const element = doc.createElement(node.type === "heading" ? "h2" : "p");
        element.textContent = node.text;
        return element;
    }));
}
