import { Fragment, createElement, memo, useCallback, useSyncExternalStore, } from "react";
const viewKeys = new WeakMap();
let viewSeq = 0;
function keyOf(view) {
    let key = viewKeys.get(view);
    if (!key)
        viewKeys.set(view, (key = ++viewSeq));
    return key;
}
const EMPTY_IDS = Object.freeze([]);
const sessionStores = new WeakMap();
function emitSet(set) {
    if (!set || set.size === 0)
        return;
    for (const fn of [...set])
        fn();
}
function getStore(session, surfaceId) {
    let bySurface = sessionStores.get(session);
    if (!bySurface) {
        bySurface = new Map();
        sessionStores.set(session, bySurface);
    }
    let store = bySurface.get(surfaceId);
    if (!store) {
        store = {
            infoListeners: new Set(),
            nodeListeners: new Map(),
            childListeners: new Map(),
            prevChildren: new Map(),
            total: 0,
            unsubscribe: null,
        };
        bySurface.set(surfaceId, store);
    }
    return store;
}
function ensureSubscribed(session, surfaceId, store) {
    if (store.unsubscribe)
        return;
    store.unsubscribe = session.subscribe((change) => {
        if (change.surfaceId !== surfaceId)
            return;
        const view = session.surface(surfaceId);
        if (change.cause === "opened" || change.cause === "closed") {
            emitSet(store.infoListeners);
            for (const set of [...store.nodeListeners.values()])
                emitSet(set);
            for (const [pid, set] of [...store.childListeners.entries()]) {
                const next = view?.getChildIds(pid) ?? EMPTY_IDS;
                if (store.prevChildren.get(pid) !== next) {
                    store.prevChildren.set(pid, next);
                    emitSet(set);
                }
            }
            return;
        }
        if (change.info)
            emitSet(store.infoListeners);
        if (change.updated.length > 0) {
            for (let i = 0; i < change.updated.length; i++) {
                emitSet(store.nodeListeners.get(change.updated[i]));
            }
        }
        if (change.placed.length > 0 && store.nodeListeners.size > 0) {
            const stack = [...change.placed];
            while (stack.length > 0) {
                const id = stack.pop();
                emitSet(store.nodeListeners.get(id));
                const kids = view?.getChildIds(id);
                if (kids && kids.length > 0) {
                    for (let i = 0; i < kids.length; i++)
                        stack.push(kids[i]);
                }
            }
        }
        if (change.removed.length > 0) {
            for (let i = 0; i < change.removed.length; i++) {
                emitSet(store.nodeListeners.get(change.removed[i]));
            }
        }
        if (change.placed.length > 0 || change.removed.length > 0 || change.cause === "snapshot") {
            for (const [pid, set] of [...store.childListeners.entries()]) {
                const next = view?.getChildIds(pid) ?? EMPTY_IDS;
                if (store.prevChildren.get(pid) !== next) {
                    store.prevChildren.set(pid, next);
                    emitSet(set);
                }
            }
        }
    });
}
function maybeCleanup(session, surfaceId, store) {
    if (store.total > 0)
        return;
    store.unsubscribe?.();
    store.unsubscribe = null;
    sessionStores.get(session)?.delete(surfaceId);
}
function addToMap(map, key, fn) {
    let set = map.get(key);
    if (!set) {
        set = new Set();
        map.set(key, set);
    }
    set.add(fn);
}
function removeFromMap(map, key, fn) {
    const set = map.get(key);
    if (!set)
        return false;
    set.delete(fn);
    if (set.size === 0) {
        map.delete(key);
        return true;
    }
    return false;
}
export function useSurface(session, surfaceId) {
    const subscribe = useCallback((onChange) => {
        const store = getStore(session, surfaceId);
        store.infoListeners.add(onChange);
        store.total += 1;
        ensureSubscribed(session, surfaceId, store);
        return () => {
            if (store.infoListeners.delete(onChange)) {
                store.total -= 1;
                maybeCleanup(session, surfaceId, store);
            }
        };
    }, [session, surfaceId]);
    const getSnapshot = () => session.surface(surfaceId)?.info();
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
export function useSurfaceNode(session, surfaceId, nodeId) {
    const subscribe = useCallback((onChange) => {
        const store = getStore(session, surfaceId);
        addToMap(store.nodeListeners, nodeId, onChange);
        store.total += 1;
        ensureSubscribed(session, surfaceId, store);
        return () => {
            removeFromMap(store.nodeListeners, nodeId, onChange);
            store.total -= 1;
            maybeCleanup(session, surfaceId, store);
        };
    }, [session, surfaceId, nodeId]);
    const getSnapshot = () => session.surface(surfaceId)?.getNode(nodeId);
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
export function useSurfaceChildren(session, surfaceId, nodeId) {
    const subscribe = useCallback((onChange) => {
        const store = getStore(session, surfaceId);
        if (!store.prevChildren.has(nodeId)) {
            store.prevChildren.set(nodeId, session.surface(surfaceId)?.getChildIds(nodeId) ?? EMPTY_IDS);
        }
        addToMap(store.childListeners, nodeId, onChange);
        store.total += 1;
        ensureSubscribed(session, surfaceId, store);
        return () => {
            if (removeFromMap(store.childListeners, nodeId, onChange)) {
                store.prevChildren.delete(nodeId);
            }
            store.total -= 1;
            maybeCleanup(session, surfaceId, store);
        };
    }, [session, surfaceId, nodeId]);
    const getSnapshot = () => session.surface(surfaceId)?.getChildIds(nodeId) ?? EMPTY_IDS;
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
function DefaultComponent({ node, children }) {
    const { props, type } = node;
    const cells = props.cells && typeof props.cells === "object" ? Object.values(props.cells).filter((cell) => cell !== null && typeof cell !== "object").join(", ") : "";
    const text = [props.text, props.label, props.title, props.summary, cells].find((value) => typeof value === "string" && value) ?? `[${type}]`;
    return createElement("div", { "data-node-type": type, "data-fallback": "true", hidden: props.hidden === true }, createElement("p", null, text), children);
}
const SurfaceNodeView = memo(function SurfaceNodeView({ session, surfaceId, nodeId, components, fallback, }) {
    const node = useSurfaceNode(session, surfaceId, nodeId);
    const childIds = useSurfaceChildren(session, surfaceId, nodeId);
    const view = session.surface(surfaceId);
    if (!node || !view)
        return null;
    const Comp = Object.hasOwn(components, node.type) ? components[node.type] : fallback ?? DefaultComponent;
    const children = childIds.length > 0
        ? childIds.map((cid) => createElement(SurfaceNodeView, {
            key: cid,
            session,
            surfaceId,
            nodeId: cid,
            components,
            fallback,
        }))
        : undefined;
    return createElement(Comp, { node, view, children });
});
export function Surface(props) {
    const { session, surfaceId, components, fallback, renderAlert } = props;
    const info = useSurface(session, surfaceId);
    const childIds = useSurfaceChildren(session, surfaceId, surfaceId);
    const view = session.surface(surfaceId);
    if (!info || !view)
        return null;
    if (info.missing.length > 0) {
        return createElement("p", { "data-surface-fallback": "true" }, info.fallback || "Unsupported surface requirements.");
    }
    return createElement(Fragment, { key: keyOf(view) }, childIds.map((cid) => createElement(SurfaceNodeView, {
        key: cid,
        session,
        surfaceId,
        nodeId: cid,
        components,
        fallback,
    })), info.status !== "failed" ? null : renderAlert ? renderAlert(info) : createElement("p", { role: "alert", "data-surface-alert": "true" }, info.error ? `${info.error.code}: ${info.error.message}` : "Surface failed."));
}
