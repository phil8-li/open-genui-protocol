const SVG_NS = "http://www.w3.org/2000/svg";
const mountedRoots = new WeakSet();
const PROBLEMS = {
    required: "This field is required.",
    too_long: "Value is too long.",
    bad_number: "Enter a valid number.",
    too_small: "Value is below the minimum.",
    too_large: "Value exceeds the maximum.",
    bad_format: "Value format is invalid.",
    not_an_option: "Selected value is not offered.",
};
let mountSeq = 0;
const str = (v, fb = "") => (typeof v === "string" ? v : fb);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const fmt = (v) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
function setAttr(el, name, value) {
    if (value == null) {
        if (el.getAttribute(name) !== null)
            el.removeAttribute(name);
    }
    else if (el.getAttribute(name) !== value) {
        el.setAttribute(name, value);
    }
}
function setText(el, text) {
    if (el.textContent !== text)
        el.textContent = text;
}
function setHidden(el, hidden) {
    if ("hidden" in el && el.hidden !== hidden)
        el.hidden = hidden;
    setAttr(el, "hidden", hidden ? "" : null);
}
function mk(doc, tag, attrs, text) {
    const el = doc.createElement(tag);
    if (attrs)
        for (const [k, v] of Object.entries(attrs))
            el.setAttribute(k, v);
    if (text !== undefined)
        el.textContent = text;
    return el;
}
function mkSvg(doc, tag, attrs) {
    const el = typeof doc.createElementNS === "function" ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
    if (attrs)
        for (const [k, v] of Object.entries(attrs))
            el.setAttribute(k, v);
    return el;
}
function clearEl(el) {
    while (el.children.length > 0)
        el.removeChild(el.children[el.children.length - 1]);
}
function syncOpt(doc, parent, cur, text, tag, attrs, before = null) {
    if (!text) {
        cur?.parentNode?.removeChild(cur);
        return null;
    }
    const el = cur ?? mk(doc, tag, attrs);
    if (!cur)
        parent.insertBefore(el, before);
    setText(el, text);
    return el;
}
function fallbackText(node) {
    const p = node.props;
    for (const key of ["fallback", "text", "label", "title", "summary"]) {
        if (typeof p[key] === "string" && p[key])
            return p[key];
    }
    return `[${node.type}]`;
}
function sanitizeAssetUrl(raw) {
    if (typeof raw !== "string")
        return null;
    const u = raw.trim();
    if (!u || /[\u0000-\u001f\u007f]/.test(u))
        return null;
    if (/^https?:\/\//i.test(u) || /^blob:/i.test(u))
        return u;
    if (/^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith("//"))
        return null;
    return u;
}
function createTextUpdater(doc, el) {
    let prev = "";
    let tn = null;
    const canNode = typeof doc.createTextNode === "function";
    return (next) => {
        if (next === prev && (tn !== null || !canNode))
            return;
        if (canNode) {
            if (!tn) {
                tn = doc.createTextNode(next);
                el.appendChild(tn);
            }
            else if (prev.length > 0 && next.startsWith(prev) && next.length > prev.length && typeof tn.appendData === "function") {
                tn.appendData(next.slice(prev.length));
            }
            else {
                tn.data = next;
            }
        }
        else {
            el.textContent = next;
        }
        prev = next;
    };
}
function getActive(root, doc) {
    const r = typeof root.getRootNode === "function" ? root.getRootNode() : null;
    if (r && "activeElement" in r && r.activeElement)
        return r.activeElement;
    return doc.activeElement ?? null;
}
function isFocusable(el) {
    if (el.hidden || el.getAttribute("hidden") !== null)
        return false;
    const tag = el.tagName;
    if (tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA")
        return !el.disabled;
    if (tag === "A")
        return el.getAttribute("href") !== null;
    if (tag === "SUMMARY")
        return true;
    const ti = el.getAttribute("tabindex");
    return ti !== null && Number(ti) >= 0;
}
function collectFocusables(el, out) {
    if (el.hidden || el.getAttribute("hidden") !== null)
        return;
    if (isFocusable(el))
        out.push(el);
    for (let i = 0; i < el.children.length; i++)
        collectFocusables(el.children[i], out);
}
function saveSel(el) {
    if (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA")
        return null;
    try {
        const i = el;
        return i.selectionStart !== null && i.selectionEnd !== null ? [i.selectionStart, i.selectionEnd, i.selectionDirection ?? "none"] : null;
    }
    catch {
        return null;
    }
}
function restoreSel(el, sel) {
    if (!sel)
        return;
    try {
        const i = el;
        const len = i.value.length;
        i.setSelectionRange(Math.min(sel[0], len), Math.min(sel[1], len), sel[2]);
    }
    catch {
        // Input types without text selection.
    }
}
function readOpts(raw) {
    if (!Array.isArray(raw))
        return null;
    return raw.filter((o) => Boolean(o && typeof o === "object" && typeof o.value === "string" && typeof o.label === "string"));
}
function readCols(raw) {
    if (!Array.isArray(raw))
        return [];
    return raw.filter((c) => Boolean(c && typeof c === "object" && typeof c.key === "string" && typeof c.label === "string"));
}
function readSeries(raw) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    for (const s of raw) {
        if (s && typeof s === "object" && typeof s.name === "string" && Array.isArray(s.values)) {
            out.push({ name: s.name, values: s.values.filter((v) => typeof v === "number" && Number.isFinite(v)) });
        }
    }
    return out;
}
export function mountSurface(root, session, surfaceId, options = {}) {
    if (mountedRoots.has(root))
        throw new RangeError(`Surface root is already mounted (surface "${surfaceId}").`);
    mountedRoots.add(root);
    const doc = root.ownerDocument;
    const prefix = `genui-${++mountSeq}-`;
    const instances = new Map();
    const scrolled = new Set();
    const scrollable = new Set();
    const composing = new Set();
    const deferredMoves = new Set();
    const rootListeners = [];
    let disposed = false;
    let mounted = false;
    let suppressingFocus = false;
    let alertEl = null;
    let fallbackEl = null;
    let created = 0;
    let updated = 0;
    let moved = 0;
    let removed = 0;
    let listenerCount = 0;
    const reportError = (err, nodeId) => {
        try {
            options.onError?.(err, nodeId);
        }
        catch { /* ignore */ }
    };
    const addListen = (bucket, target, type, fn, opts) => {
        target.addEventListener(type, fn, opts);
        bucket.push([target, type, fn, opts]);
        listenerCount += 1;
    };
    const clearListen = (bucket) => {
        for (const [t, type, fn, opts] of bucket) {
            t.removeEventListener(type, fn, opts);
            listenerCount -= 1;
        }
        bucket.length = 0;
    };
    const onScroll = (ev) => {
        const t = ev.target;
        if (!t || typeof t.scrollTop !== "number")
            return;
        if (t.scrollTop || t.scrollLeft)
            scrolled.add(t);
        else
            scrolled.delete(t);
    };
    const suppressBlur = (ev) => {
        if (suppressingFocus)
            ev.stopImmediatePropagation?.();
    };
    addListen(rootListeners, root, "scroll", onScroll, { capture: true, passive: true });
    for (const ev of ["blur", "focusout", "focus", "focusin"])
        addListen(rootListeners, root, ev, suppressBlur, true);
    const resolveAsset = (asset) => {
        if (!options.resolveAsset)
            return null;
        try {
            return sanitizeAssetUrl(options.resolveAsset(asset));
        }
        catch {
            return null;
        }
    };
    function hasComposing(el) {
        for (const c of composing)
            if (el.contains(c))
                return true;
        return false;
    }
    function collectScroll(el) {
        if (scrolled.size === 0 && scrollable.size === 0)
            return [];
        const saved = [];
        const seen = new Set();
        for (const set of [scrolled, scrollable]) {
            for (const s of set) {
                if (seen.has(s) || !el.contains(s))
                    continue;
                seen.add(s);
                const top = s.scrollTop || 0;
                const left = s.scrollLeft || 0;
                if (top || left)
                    saved.push([s, top, left]);
                else if (set === scrolled)
                    scrolled.delete(s);
            }
        }
        return saved;
    }
    function place(slot, element, next, nodeId) {
        if (element.parentNode === slot && element.nextSibling === next)
            return;
        const isMove = element.parentNode !== null;
        const canMB = isMove &&
            typeof slot.moveBefore === "function" &&
            Boolean(slot.isConnected) &&
            Boolean(element.isConnected);
        if (isMove && !canMB && hasComposing(element)) {
            if (nodeId)
                deferredMoves.add(nodeId);
            return;
        }
        const savedScroll = isMove ? collectScroll(element) : [];
        let active = null;
        let sel = null;
        if (isMove && !canMB) {
            const a = getActive(root, doc);
            if (a && element.contains(a)) {
                active = a;
                sel = saveSel(a);
            }
        }
        if (canMB) {
            ;
            slot.moveBefore(element, next);
        }
        else if (active) {
            suppressingFocus = true;
            try {
                slot.insertBefore(element, next);
                active.focus({ preventScroll: true });
                restoreSel(active, sel);
            }
            finally {
                suppressingFocus = false;
            }
        }
        else {
            slot.insertBefore(element, next);
        }
        if (isMove)
            moved += 1;
        for (const [s, top, left] of savedScroll) {
            s.scrollTop = top;
            s.scrollLeft = left;
        }
    }
    function flushDeferredMoves() {
        if (deferredMoves.size === 0 || disposed)
            return;
        const view = session.surface(surfaceId);
        const ids = [...deferredMoves];
        deferredMoves.clear();
        if (!view)
            return;
        for (const id of ids) {
            const m = instances.get(id);
            if (m && view.getNode(id))
                placeNode(id, m.instance.element, view);
        }
    }
    function applyCommon(el, node, btnPending = false) {
        const p = node.props;
        setAttr(el, "data-surface-id", surfaceId);
        setAttr(el, "data-node-id", node.id);
        setAttr(el, "data-node-type", node.type);
        setHidden(el, p.hidden === true);
        setAttr(el, "aria-busy", p.busy === true || btnPending ? "true" : null);
        const live = str(p.live);
        if (live === "polite" || live === "assertive")
            setAttr(el, "aria-live", live);
        else if (live === "off")
            setAttr(el, "aria-live", null);
        const tr = str(p.transition);
        setAttr(el, "data-transition", tr && tr !== "none" ? tr : null);
        setAttr(el, "data-degraded", node.degraded?.type ?? null);
        setAttr(el, "data-degraded-reason", node.degraded?.reason ?? null);
    }
    function makeFallback(node) {
        const el = mk(doc, "p", { "data-fallback": "true" });
        const setT = createTextUpdater(doc, el);
        const update = (n) => setT(fallbackText(n));
        update(node);
        return { element: el, update };
    }
    function makeDescribed(container, id, listen, nodeId) {
        let descEl = null;
        let errEl = null;
        let confWrap = null;
        let confMsg = null;
        return (control, node, offList) => {
            const p = node.props;
            const ids = [];
            descEl = syncOpt(doc, container, descEl, str(p.description), "p", { id: id("desc"), "data-part": "description" });
            if (descEl)
                ids.push(id("desc"));
            const err = str(p.error) ||
                (node.input?.problem ? PROBLEMS[node.input.problem] ?? node.input.problem : "") ||
                (offList ? PROBLEMS.not_an_option : "");
            errEl = syncOpt(doc, container, errEl, err, "p", { id: id("err"), "data-part": "error" });
            if (errEl)
                ids.push(id("err"));
            const conflict = node.input?.conflict;
            if (conflict) {
                if (!confWrap) {
                    confWrap = mk(doc, "div", { "data-part": "conflict" });
                    confMsg = mk(doc, "span", { id: id("conflict") });
                    const b1 = mk(doc, "button", { type: "button", "data-conflict-action": "mine" }, "Keep mine");
                    const b2 = mk(doc, "button", { type: "button", "data-conflict-action": "theirs" }, "Use updated");
                    listen(b1, "click", () => session.surface(surfaceId)?.resolveConflict(nodeId, "mine"));
                    listen(b2, "click", () => session.surface(surfaceId)?.resolveConflict(nodeId, "theirs"));
                    confWrap.appendChild(confMsg);
                    confWrap.appendChild(b1);
                    confWrap.appendChild(b2);
                    container.appendChild(confWrap);
                }
                setText(confMsg, `Updated value offered: ${fmt(conflict.value)}`);
                ids.push(id("conflict"));
            }
            else if (confWrap) {
                confWrap.parentNode?.removeChild(confWrap);
                confWrap = confMsg = null;
            }
            setAttr(control, "aria-invalid", err ? "true" : null);
            setAttr(control, "aria-describedby", ids.length ? ids.join(" ") : null);
        };
    }
    function createBuiltIn(node, bucket) {
        const listen = (t, type, fn, opts) => addListen(bucket, t, type, fn, opts);
        const id = (part) => `${prefix}${node.id}-${part}`;
        const setInput = (value) => { session.surface(surfaceId)?.setInput(node.id, value); };
        const act = () => {
            const v = session.surface(surfaceId);
            return v ? v.act(node.id) : { ok: false, code: "disposed", message: "Surface is closed." };
        };
        switch (node.type) {
            case "group": {
                const el = doc.createElement("div");
                let titleEl = null;
                const slot = mk(doc, "div", { "data-slot": "true" });
                el.appendChild(slot);
                const update = (n) => {
                    const p = n.props;
                    const title = str(p.title);
                    const role = str(p.role);
                    titleEl = syncOpt(doc, el, titleEl, title, "div", { id: id("title"), "data-part": "title" }, slot);
                    setAttr(el, "aria-labelledby", titleEl ? id("title") : null);
                    setAttr(el, "role", role || (titleEl ? "group" : null));
                    setAttr(el, "data-layout", str(p.layout, "stack"));
                    setAttr(el, "data-gap", str(p.gap, "medium"));
                    const cols = num(p.columns);
                    if (el.style?.setProperty) {
                        if (cols !== undefined)
                            el.style.setProperty("--genui-columns", String(cols));
                        else
                            el.style.removeProperty("--genui-columns");
                    }
                    const isScroll = p.scroll === true;
                    setAttr(el, "data-scroll", isScroll ? "true" : null);
                    if (isScroll)
                        scrollable.add(el);
                    else
                        scrollable.delete(el);
                };
                update(node);
                return {
                    instance: {
                        element: el,
                        slot,
                        update,
                        dispose() {
                            scrollable.delete(el);
                            scrolled.delete(el);
                        },
                    },
                };
            }
            case "heading": {
                let lvl = Math.min(6, Math.max(1, Math.trunc(num(node.props.level) ?? 2)));
                let el = doc.createElement(`h${lvl}`);
                let setT = createTextUpdater(doc, el);
                const inst = {
                    element: el,
                    update(n) {
                        const nextLvl = Math.min(6, Math.max(1, Math.trunc(num(n.props.level) ?? 2)));
                        if (nextLvl !== lvl) {
                            const nextEl = doc.createElement(`h${nextLvl}`);
                            lvl = nextLvl;
                            setT = createTextUpdater(doc, nextEl);
                            if (el.parentNode) {
                                el.parentNode.insertBefore(nextEl, el);
                                el.parentNode.removeChild(el);
                            }
                            el = nextEl;
                            inst.element = nextEl;
                            applyCommon(nextEl, n);
                        }
                        setT(str(n.props.text));
                    },
                };
                setT(str(node.props.text));
                return { instance: inst };
            }
            case "text": {
                const el = doc.createElement("p");
                const setT = createTextUpdater(doc, el);
                const update = (n) => {
                    setAttr(el, "data-tone", str(n.props.tone) || null);
                    setT(str(n.props.text));
                };
                update(node);
                return { instance: { element: el, update } };
            }
            case "notice": {
                const el = doc.createElement("div");
                const setT = createTextUpdater(doc, el);
                const update = (n) => {
                    const tone = str(n.props.tone, "info");
                    setAttr(el, "data-tone", tone);
                    setAttr(el, "role", tone === "error" ? "alert" : "status");
                    setT(str(n.props.text));
                };
                update(node);
                return { instance: { element: el, update } };
            }
            case "button": {
                const wrap = doc.createElement("div");
                const btn = mk(doc, "button", { type: "button" });
                btn.type = "button";
                wrap.appendChild(btn);
                let msgEl = null;
                let state = "ready";
                let propOff = false;
                const applyDisable = (focused) => {
                    const hardOff = propOff || state === "waiting" || state === "off" || state === "done";
                    if (state === "pending") {
                        btn.disabled = false;
                        setAttr(btn, "aria-disabled", "true");
                        setAttr(btn, "aria-busy", "true");
                    }
                    else if (hardOff) {
                        setAttr(btn, "aria-busy", null);
                        btn.disabled = !focused;
                        setAttr(btn, "aria-disabled", focused ? "true" : null);
                    }
                    else {
                        btn.disabled = false;
                        setAttr(btn, "aria-disabled", null);
                        setAttr(btn, "aria-busy", null);
                    }
                };
                listen(btn, "click", () => {
                    if (propOff || state === "pending" || state === "waiting" || state === "off" || state === "done")
                        return;
                    act();
                });
                listen(btn, "blur", () => { if (state !== "pending")
                    applyDisable(false); });
                const update = (n) => {
                    const p = n.props;
                    propOff = p.disabled === true;
                    const av = n.action;
                    state = av ? av.state : propOff ? "off" : "ready";
                    setText(btn, str(p.text));
                    const tone = str(p.tone) || null;
                    setAttr(wrap, "data-tone", tone);
                    setAttr(btn, "data-tone", tone);
                    setAttr(wrap, "data-action-state", state);
                    setAttr(btn, "data-action-state", state);
                    applyDisable(getActive(root, doc) === btn);
                    const msg = av?.message || (state === "failed" ? "Action failed." : state === "unknown" ? "Action outcome unknown." : "");
                    msgEl = syncOpt(doc, wrap, msgEl, msg, "span", { id: id("msg"), "data-part": "message" });
                    setAttr(btn, "aria-describedby", msgEl ? id("msg") : null);
                };
                update(node);
                return { instance: { element: wrap, update } };
            }
            case "field": {
                const wrap = doc.createElement("div");
                const ctrlId = id("control");
                const labelEl = mk(doc, "label", { for: ctrlId });
                wrap.appendChild(labelEl);
                let ctrl = null;
                let mode = "";
                let ctrlListen = [];
                let isComp = false;
                let pendingNode = null;
                let curNode = node;
                let lastOptKey = "";
                const syncDesc = makeDescribed(wrap, id, listen, node.id);
                const bind = (nextMode) => {
                    const hadFocus = ctrl !== null && getActive(root, doc) === ctrl;
                    if (ctrl) {
                        clearListen(ctrlListen);
                        scrollable.delete(ctrl);
                        scrolled.delete(ctrl);
                        composing.delete(ctrl);
                    }
                    const next = mk(doc, nextMode, { id: ctrlId, "data-field-control": "true" });
                    if (nextMode === "textarea")
                        scrollable.add(next);
                    if (nextMode === "select") {
                        addListen(ctrlListen, next, "change", () => {
                            setInput(next.value);
                            if (curNode.action)
                                act();
                        });
                    }
                    else {
                        addListen(ctrlListen, next, "compositionstart", () => {
                            isComp = true;
                            composing.add(next);
                        });
                        addListen(ctrlListen, next, "compositionend", () => {
                            isComp = false;
                            composing.delete(next);
                            setInput(next.value);
                            const p = pendingNode;
                            pendingNode = null;
                            if (p)
                                update(session.surface(surfaceId)?.getNode(node.id) ?? p);
                            flushDeferredMoves();
                        });
                        addListen(ctrlListen, next, "input", () => {
                            if (!isComp)
                                setInput(next.value);
                        });
                        addListen(ctrlListen, next, "change", () => {
                            if (!isComp && curNode.action)
                                act();
                        });
                    }
                    if (ctrl?.parentNode === wrap) {
                        wrap.insertBefore(next, ctrl);
                        wrap.removeChild(ctrl);
                    }
                    else {
                        wrap.insertBefore(next, labelEl.nextSibling ?? null);
                    }
                    ctrl = next;
                    mode = nextMode;
                    lastOptKey = "";
                    if (hadFocus)
                        next.focus({ preventScroll: true });
                };
                const update = (n) => {
                    curNode = n;
                    const p = n.props;
                    setText(labelEl, str(p.label));
                    const req = p.required === true;
                    setAttr(wrap, "data-required", req ? "true" : null);
                    const opts = readOpts(p.options);
                    const kind = str(p.kind, "text");
                    const want = opts !== null ? "select" : kind === "multiline" ? "textarea" : "input";
                    if (isComp && (want !== mode || (want === "input" && ctrl.type !== kind))) {
                        pendingNode = n;
                        return;
                    }
                    if (want !== mode || !ctrl)
                        bind(want);
                    const el = ctrl;
                    setAttr(el, "required", req ? "" : null);
                    const off = p.disabled === true;
                    el.disabled = off;
                    setAttr(el, "disabled", off ? "" : null);
                    let offList = false;
                    const rawVal = n.input ? n.input.value : p.value;
                    if (want === "select") {
                        const selEl = el;
                        const hasVal = rawVal !== null && rawVal !== undefined && rawVal !== "";
                        const valStr = hasVal ? String(rawVal) : "";
                        const match = hasVal ? opts.find((o) => o.value === valStr) : undefined;
                        const needOff = hasVal && !match;
                        if (needOff || (match?.disabled && n.input?.source === "user"))
                            offList = true;
                        const ph = str(p.placeholder);
                        const list = [];
                        if (!hasVal || ph || !opts.some((o) => o.value === "")) {
                            list.push({ value: "", label: ph, disabled: false, off: false });
                        }
                        for (const o of opts)
                            list.push({ value: o.value, label: o.label, disabled: Boolean(o.disabled), off: false });
                        if (needOff)
                            list.push({ value: valStr, label: `${valStr} (not offered)`, disabled: false, off: true });
                        const key = list.map((o) => `${o.value}\0${o.label}\0${o.disabled ? 1 : 0}\0${o.off ? 1 : 0}`).join("\x01");
                        if (key !== lastOptKey) {
                            for (let i = 0; i < list.length; i++) {
                                const d = list[i];
                                let optEl = selEl.children[i];
                                if (!optEl || optEl.tagName !== "OPTION") {
                                    optEl = doc.createElement("option");
                                    selEl.appendChild(optEl);
                                }
                                if (optEl.value !== d.value)
                                    optEl.value = d.value;
                                setAttr(optEl, "value", d.value);
                                setText(optEl, d.label);
                                optEl.disabled = d.disabled;
                                setAttr(optEl, "disabled", d.disabled ? "" : null);
                                setAttr(optEl, "data-off-list", d.off ? "true" : null);
                            }
                            while (selEl.children.length > list.length)
                                selEl.removeChild(selEl.children[selEl.children.length - 1]);
                            lastOptKey = key;
                        }
                        const target = hasVal ? valStr : "";
                        if (selEl.value !== target)
                            selEl.value = target;
                    }
                    else {
                        const inp = el;
                        if (want === "input") {
                            if (inp.type !== kind)
                                inp.type = kind;
                            setAttr(inp, "type", kind);
                            const noCap = kind === "email" || kind === "url";
                            setAttr(inp, "autocapitalize", noCap ? "none" : null);
                            setAttr(inp, "autocorrect", noCap ? "off" : null);
                        }
                        const ph = str(p.placeholder);
                        if (inp.placeholder !== ph)
                            inp.placeholder = ph;
                        setAttr(inp, "placeholder", ph || null);
                        setAttr(inp, "min", num(p.min) !== undefined ? String(num(p.min)) : null);
                        setAttr(inp, "max", num(p.max) !== undefined ? String(num(p.max)) : null);
                        setAttr(inp, "maxlength", num(p.maxLength) !== undefined ? String(num(p.maxLength)) : null);
                        if (!isComp) {
                            const desired = rawVal == null ? "" : String(rawVal);
                            if (inp.value !== desired) {
                                const focused = getActive(root, doc) === inp;
                                const sel = focused ? saveSel(inp) : null;
                                inp.value = desired;
                                if (focused)
                                    restoreSel(inp, sel);
                            }
                        }
                    }
                    syncDesc(el, n, offList);
                };
                update(node);
                return {
                    instance: {
                        element: wrap,
                        update,
                        dispose() {
                            clearListen(ctrlListen);
                            if (ctrl) {
                                scrollable.delete(ctrl);
                                scrolled.delete(ctrl);
                                composing.delete(ctrl);
                            }
                        },
                    },
                };
            }
            case "checkbox": {
                const wrap = doc.createElement("div");
                const row = mk(doc, "div", { "data-part": "row" });
                const cid = id("control");
                const inp = mk(doc, "input", { type: "checkbox", id: cid });
                inp.type = "checkbox";
                const labelEl = mk(doc, "label", { for: cid });
                row.appendChild(inp);
                row.appendChild(labelEl);
                wrap.appendChild(row);
                let curNode = node;
                const syncDesc = makeDescribed(wrap, id, listen, node.id);
                listen(inp, "change", () => {
                    setInput(Boolean(inp.checked));
                    if (curNode.action)
                        act();
                });
                const update = (n) => {
                    curNode = n;
                    const p = n.props;
                    setText(labelEl, str(p.label));
                    setAttr(inp, "required", p.required === true ? "" : null);
                    const off = p.disabled === true;
                    inp.disabled = off;
                    setAttr(inp, "disabled", off ? "" : null);
                    const desired = Boolean(n.input ? n.input.value : p.checked);
                    if (Boolean(inp.checked) !== desired)
                        inp.checked = desired;
                    syncDesc(inp, n, false);
                };
                update(node);
                return { instance: { element: wrap, update } };
            }
            case "disclosure": {
                const wrap = doc.createElement("div");
                const btn = mk(doc, "button", { type: "button", id: id("toggle"), "aria-controls": id("panel") });
                btn.type = "button";
                const panel = mk(doc, "div", { id: id("panel"), role: "region", "aria-labelledby": id("toggle"), "data-slot": "true" });
                wrap.appendChild(btn);
                wrap.appendChild(panel);
                let open = false;
                listen(btn, "click", () => setInput(!open));
                const update = (n) => {
                    setText(btn, str(n.props.label));
                    open = Boolean(n.input ? n.input.value : n.props.open);
                    const v = open ? "true" : "false";
                    setAttr(btn, "aria-expanded", v);
                    setAttr(wrap, "data-open", v);
                    setHidden(panel, !open);
                };
                update(node);
                return { instance: { element: wrap, slot: panel, update } };
            }
            case "progress": {
                const wrap = doc.createElement("div");
                const labelEl = mk(doc, "label", { for: id("bar") });
                const bar = mk(doc, "progress", { id: id("bar"), max: "1" });
                wrap.appendChild(labelEl);
                wrap.appendChild(bar);
                let detailEl = null;
                const update = (n) => {
                    const p = n.props;
                    setText(labelEl, str(p.label));
                    setAttr(wrap, "data-status", str(p.status, "running"));
                    const val = num(p.value);
                    if (val !== undefined) {
                        const c = Math.min(1, Math.max(0, val));
                        setAttr(bar, "value", String(c));
                        bar.value = c;
                    }
                    else {
                        setAttr(bar, "value", null);
                    }
                    detailEl = syncOpt(doc, wrap, detailEl, str(p.detail), "span", { id: id("detail"), "data-part": "detail" });
                    setAttr(bar, "aria-describedby", detailEl ? id("detail") : null);
                };
                update(node);
                return { instance: { element: wrap, update } };
            }
            case "table": {
                const table = doc.createElement("table");
                const caption = doc.createElement("caption");
                const thead = doc.createElement("thead");
                const headRow = doc.createElement("tr");
                thead.appendChild(headRow);
                const tbody = mk(doc, "tbody", { "data-slot": "true" });
                table.appendChild(caption);
                table.appendChild(thead);
                table.appendChild(tbody);
                let lastHKey = "";
                let lastSel = "";
                const update = (n) => {
                    const p = n.props;
                    setText(caption, str(p.label));
                    const cols = readCols(p.columns);
                    const selectable = p.selectable === true;
                    const sel = fmt(n.input ? n.input.value : p.selected);
                    setAttr(table, "data-selectable", selectable ? "true" : null);
                    const hKey = `${selectable ? 1 : 0}|${cols.map((c) => `${c.key}\0${c.label}\0${c.align ?? ""}`).join("\x01")}`;
                    const hChanged = hKey !== lastHKey;
                    if (hChanged) {
                        const headers = selectable ? [["Select"]] : [];
                        for (const c of cols)
                            headers.push([c.label, c.align]);
                        for (let i = 0; i < headers.length; i++) {
                            let th = headRow.children[i];
                            if (!th) {
                                th = mk(doc, "th", { scope: "col" });
                                headRow.appendChild(th);
                            }
                            setText(th, headers[i][0]);
                            setAttr(th, "data-align", headers[i][1] ?? null);
                        }
                        while (headRow.children.length > headers.length)
                            headRow.removeChild(headRow.children[headRow.children.length - 1]);
                        lastHKey = hKey;
                    }
                    if (hChanged || sel !== lastSel) {
                        lastSel = sel;
                        const curView = session.surface(surfaceId);
                        if (curView)
                            for (const cid of curView.getChildIds(node.id))
                                instances.get(cid)?.syncRow?.();
                    }
                };
                update(node);
                return { instance: { element: table, slot: tbody, update } };
            }
            case "row": {
                const tr = doc.createElement("tr");
                let radioTd = null;
                let radio = null;
                let curNode = node;
                const sync = () => {
                    const curView = session.surface(surfaceId);
                    const pid = curView?.getParentId(node.id);
                    const tNode = pid ? curView?.getNode(pid) : undefined;
                    const isTbl = tNode?.type === "table";
                    const cols = isTbl ? readCols(tNode.props.columns) : null;
                    const selectable = isTbl && tNode.props.selectable === true;
                    const sel = isTbl ? fmt(tNode.input ? tNode.input.value : tNode.props.selected) : "";
                    const cells = (curNode.props.cells && typeof curNode.props.cells === "object" ? curNode.props.cells : {});
                    const keys = cols ? cols.map((c) => c.key) : Object.keys(cells);
                    const first = keys.length ? fmt(cells[keys[0]]) : "";
                    if (selectable && pid) {
                        if (!radioTd) {
                            radioTd = mk(doc, "td", { "data-part": "select" });
                            radio = mk(doc, "input", { type: "radio", value: node.id });
                            radio.type = "radio";
                            listen(radio, "change", () => {
                                if (!radio?.checked)
                                    return;
                                const v = session.surface(surfaceId);
                                const parentId = v?.getParentId(node.id);
                                if (v && parentId) {
                                    v.setInput(parentId, node.id);
                                    if (v.getNode(parentId)?.action)
                                        v.act(parentId);
                                }
                            });
                            radioTd.appendChild(radio);
                            tr.insertBefore(radioTd, tr.children[0] ?? null);
                        }
                        setAttr(radio, "name", `${prefix}${pid}-sel`);
                        setAttr(radio, "aria-label", `Select ${first || node.id}`);
                        const on = sel === node.id;
                        if (Boolean(radio.checked) !== on)
                            radio.checked = on;
                        setAttr(tr, "data-selected", on ? "true" : null);
                    }
                    else {
                        if (radioTd) {
                            radioTd.parentNode?.removeChild(radioTd);
                            radioTd = radio = null;
                        }
                        setAttr(tr, "data-selected", null);
                    }
                    const off = selectable ? 1 : 0;
                    for (let i = 0; i < keys.length; i++) {
                        let td = tr.children[off + i];
                        if (!td) {
                            td = doc.createElement("td");
                            tr.appendChild(td);
                        }
                        setAttr(td, "data-col", keys[i]);
                        setAttr(td, "data-align", cols?.[i].align ?? null);
                        setText(td, fmt(cells[keys[i]]));
                    }
                    while (tr.children.length > off + keys.length)
                        tr.removeChild(tr.children[tr.children.length - 1]);
                };
                const update = (n) => {
                    curNode = n;
                    sync();
                };
                update(node);
                return { instance: { element: tr, update }, syncRow: sync };
            }
            case "chart": {
                const fig = doc.createElement("figure");
                const titleEl = mk(doc, "figcaption", { id: id("title") });
                fig.appendChild(titleEl);
                let summaryEl = null;
                const svg = mkSvg(doc, "svg", { "aria-hidden": "true", viewBox: "0 0 400 180", "data-part": "drawing" });
                fig.appendChild(svg);
                const details = mk(doc, "details", { "data-part": "data" });
                const sum = doc.createElement("summary");
                const tbl = doc.createElement("table");
                const cap = doc.createElement("caption");
                const thead = doc.createElement("thead");
                const tbody = doc.createElement("tbody");
                tbl.appendChild(cap);
                tbl.appendChild(thead);
                tbl.appendChild(tbody);
                details.appendChild(sum);
                details.appendChild(tbl);
                fig.appendChild(details);
                let curNode = node;
                let lastKey = "";
                let lastSel = "";
                const selectPt = (pt) => {
                    setInput(pt);
                    if (curNode.action)
                        act();
                };
                listen(svg, "click", (ev) => {
                    for (let cur = ev.target; cur && cur !== svg; cur = cur.parentNode) {
                        const pt = cur.getAttribute("data-point");
                        if (pt !== null) {
                            selectPt(pt);
                            return;
                        }
                    }
                });
                listen(tbody, "change", (ev) => {
                    const t = ev.target;
                    if (t?.tagName === "INPUT" && t.checked)
                        selectPt(t.value);
                });
                const update = (n) => {
                    curNode = n;
                    const p = n.props;
                    const lbl = str(p.label);
                    setText(titleEl, lbl);
                    setText(sum, `Data table: ${lbl}`);
                    setText(cap, lbl);
                    summaryEl = syncOpt(doc, fig, summaryEl, str(p.summary), "p", { "data-part": "summary" }, svg);
                    const kind = str(p.kind, "bar");
                    setAttr(fig, "data-kind", kind);
                    const pts = Array.isArray(p.points) ? p.points.map(fmt) : [];
                    const series = readSeries(p.series);
                    const sel = fmt(n.input ? n.input.value : p.selected);
                    const key = `${kind}|${pts.join("\0")}|${series.map((s) => `${s.name}:${s.values.join(",")}`).join(";")}`;
                    const count = Math.max(pts.length, ...series.map((s) => s.values.length), 0);
                    if (key !== lastKey) {
                        lastKey = key;
                        clearEl(svg);
                        let maxV = 0;
                        let minV = 0;
                        for (const s of series)
                            for (const v of s.values) {
                                if (v > maxV)
                                    maxV = v;
                                if (v < minV)
                                    minV = v;
                            }
                        const span = maxV - minV || 1;
                        const padL = 24, padT = 14, w = 360, h = 140, baseY = 154;
                        svg.appendChild(mkSvg(doc, "line", { x1: "24", y1: "154", x2: "384", y2: "154", "data-part": "axis" }));
                        if (count > 0 && series.length > 0) {
                            if (kind === "line") {
                                series.forEach((s, si) => {
                                    const coords = s.values.map((v, i) => {
                                        const x = padL + (count === 1 ? w / 2 : (i / (count - 1)) * w);
                                        const y = padT + h - ((v - minV) / span) * h;
                                        return [x.toFixed(1), y.toFixed(1)];
                                    });
                                    svg.appendChild(mkSvg(doc, "polyline", { fill: "none", points: coords.map((c) => c.join(",")).join(" "), "data-series": String(si) }));
                                    coords.forEach(([cx, cy], i) => {
                                        svg.appendChild(mkSvg(doc, "circle", { cx, cy, r: "5", "data-series": String(si), "data-point": String(i) }));
                                    });
                                });
                            }
                            else {
                                const gw = w / count;
                                const bw = Math.max(4, (gw * 0.76) / series.length);
                                for (let i = 0; i < count; i++) {
                                    const gx = padL + i * gw + gw * 0.12;
                                    series.forEach((s, si) => {
                                        const bh = Math.max(2, (((s.values[i] ?? 0) - minV) / span) * h);
                                        svg.appendChild(mkSvg(doc, "rect", {
                                            x: (gx + si * bw).toFixed(1),
                                            y: (baseY - bh).toFixed(1),
                                            width: Math.max(2, bw - 2).toFixed(1),
                                            height: bh.toFixed(1),
                                            "data-series": String(si),
                                            "data-point": String(i),
                                        }));
                                    });
                                }
                            }
                            const step = Math.max(1, Math.ceil(count / 8));
                            for (let i = 0; i < count; i += step) {
                                const x = kind === "line" ? padL + (count === 1 ? w / 2 : (i / (count - 1)) * w) : padL + (i + 0.5) * (w / count);
                                const tx = mkSvg(doc, "text", { x: x.toFixed(1), y: "172", "text-anchor": "middle", "font-size": "11" });
                                tx.textContent = pts[i] ?? String(i);
                                svg.appendChild(tx);
                            }
                        }
                        clearEl(thead);
                        const htr = doc.createElement("tr");
                        for (const t of ["Select", "Point", ...series.map((s) => s.name)])
                            htr.appendChild(mk(doc, "th", { scope: "col" }, t));
                        thead.appendChild(htr);
                        clearEl(tbody);
                        const rName = id("point");
                        for (let i = 0; i < count; i++) {
                            const ptLbl = pts[i] ?? String(i);
                            const tr = mk(doc, "tr", { "data-point": String(i) });
                            const std = doc.createElement("td");
                            const r = mk(doc, "input", { type: "radio", name: rName, value: String(i), "aria-label": `Select ${ptLbl}` });
                            r.type = "radio";
                            std.appendChild(r);
                            tr.appendChild(std);
                            tr.appendChild(mk(doc, "th", { scope: "row" }, ptLbl));
                            for (const s of series)
                                tr.appendChild(mk(doc, "td", undefined, s.values[i] !== undefined ? String(s.values[i]) : ""));
                            tbody.appendChild(tr);
                        }
                        lastSel = "\0";
                    }
                    if (sel !== lastSel) {
                        lastSel = sel;
                        for (let i = 0; i < svg.children.length; i++) {
                            const c = svg.children[i];
                            const pt = c.getAttribute("data-point");
                            if (pt !== null)
                                setAttr(c, "data-selected", sel !== "" && (sel === pt || sel === pts[Number(pt)]) ? "true" : null);
                        }
                        for (let i = 0; i < tbody.children.length; i++) {
                            const tr = tbody.children[i];
                            const pt = tr.getAttribute("data-point") ?? String(i);
                            const on = sel !== "" && (sel === pt || sel === pts[i]);
                            setAttr(tr, "data-selected", on ? "true" : null);
                            const r = tr.children[0]?.children[0];
                            if (r && Boolean(r.checked) !== on)
                                r.checked = on;
                        }
                    }
                };
                update(node);
                return { instance: { element: fig, update } };
            }
            case "asset": {
                const wrap = doc.createElement("div");
                let inner = null;
                let lblEl = null;
                let mode = "";
                const update = (n) => {
                    const p = n.props;
                    const ref = {
                        uri: str(p.uri),
                        mediaType: str(p.mediaType),
                        label: str(p.label),
                        ...(num(p.bytes) !== undefined ? { bytes: num(p.bytes) } : {}),
                        ...(str(p.digest) ? { digest: str(p.digest) } : {}),
                    };
                    const url = resolveAsset(ref);
                    const nextMode = !url ? "none" : ref.mediaType.startsWith("image/") ? "image" : ref.mediaType.startsWith("audio/") ? "audio" : "link";
                    if (nextMode !== mode) {
                        clearEl(wrap);
                        inner = lblEl = null;
                        mode = nextMode;
                        if (nextMode === "image")
                            wrap.appendChild((inner = doc.createElement("img")));
                        else if (nextMode === "audio") {
                            wrap.appendChild((lblEl = mk(doc, "span", { "data-part": "label" })));
                            wrap.appendChild((inner = mk(doc, "audio", { controls: "" })));
                        }
                        else if (nextMode === "link")
                            wrap.appendChild((inner = mk(doc, "a", { rel: "noopener noreferrer" })));
                        else
                            wrap.appendChild((lblEl = mk(doc, "span", { "data-part": "label" })));
                    }
                    if (nextMode === "image" && inner) {
                        setAttr(inner, "src", url);
                        setAttr(inner, "alt", ref.label);
                    }
                    else if (nextMode === "audio" && inner && lblEl) {
                        setAttr(inner, "src", url);
                        setAttr(inner, "aria-label", ref.label);
                        setText(lblEl, ref.label);
                    }
                    else if (nextMode === "link" && inner) {
                        setAttr(inner, "href", url);
                        setAttr(inner, "rel", "noopener noreferrer");
                        setText(inner, ref.label);
                    }
                    else if (lblEl) {
                        setText(lblEl, ref.label);
                    }
                };
                update(node);
                return { instance: { element: wrap, update } };
            }
            default:
                return null;
        }
    }
    function createNode(node, view) {
        const bucket = [];
        let instance;
        let syncRow;
        const custom = options.components && Object.hasOwn(options.components, node.type) ? options.components[node.type] : undefined;
        if (custom) {
            const ctx = Object.freeze({
                document: doc,
                view,
                node,
                id: (part) => `${prefix}${node.id}-${part}`,
                setInput: (value) => { session.surface(surfaceId)?.setInput(node.id, value); },
                act: () => {
                    const v = session.surface(surfaceId);
                    return v ? v.act(node.id) : { ok: false, code: "disposed", message: "Surface is closed." };
                },
                resolveAsset,
            });
            try {
                instance = custom(ctx);
            }
            catch (err) {
                reportError(err, node.id);
                instance = makeFallback(node);
            }
        }
        else {
            const built = createBuiltIn(node, bucket);
            instance = built ? built.instance : makeFallback(node);
            syncRow = built?.syncRow;
        }
        applyCommon(instance.element, node, node.type === "button" && node.action?.state === "pending");
        created += 1;
        return { id: node.id, type: node.type, instance, lastNode: node, listeners: bucket, syncRow };
    }
    function disposeManaged(m, detach, view) {
        deferredMoves.delete(m.id);
        if (m.instance.slot) {
            const stack = [m.instance.slot];
            while (stack.length > 0) {
                const cur = stack.pop();
                for (let i = cur.children.length - 1; i >= 0; i--) {
                    const ch = cur.children[i];
                    const cid = ch.getAttribute("data-node-id");
                    if (cid && cid !== m.id && (!view || !view.getNode(cid))) {
                        const cm = instances.get(cid);
                        if (cm)
                            disposeManaged(cm, false, view);
                    }
                    else if (ch.children.length > 0) {
                        stack.push(ch);
                    }
                }
            }
        }
        if (detach)
            m.instance.element.parentNode?.removeChild(m.instance.element);
        try {
            m.instance.dispose?.();
        }
        catch (err) {
            reportError(err, m.id);
        }
        clearListen(m.listeners);
        scrollable.delete(m.instance.element);
        scrolled.delete(m.instance.element);
        if (m.instance.slot) {
            scrollable.delete(m.instance.slot);
            scrolled.delete(m.instance.slot);
        }
        instances.delete(m.id);
        removed += 1;
    }
    function updateManaged(m, node, view) {
        if (m.lastNode === node)
            return m;
        if (m.type !== node.type) {
            const next = createNode(node, view);
            if (m.instance.slot && next.instance.slot) {
                while (m.instance.slot.children.length > 0)
                    place(next.instance.slot, m.instance.slot.children[0], null);
            }
            m.instance.element.parentNode?.insertBefore(next.instance.element, m.instance.element);
            disposeManaged(m, true);
            instances.set(node.id, next);
            return next;
        }
        try {
            m.instance.update(node);
            applyCommon(m.instance.element, node, node.type === "button" && node.action?.state === "pending");
        }
        catch (err) {
            reportError(err, node.id);
            const fb = makeFallback(node);
            applyCommon(fb.element, node);
            m.instance.element.parentNode?.insertBefore(fb.element, m.instance.element);
            disposeManaged(m, true);
            const wrapped = { id: node.id, type: node.type, instance: fb, lastNode: node, listeners: [] };
            instances.set(node.id, wrapped);
            return wrapped;
        }
        m.lastNode = node;
        updated += 1;
        return m;
    }
    function getRef(slot, id, view) {
        const nextId = view.getNextId(id);
        if (nextId !== undefined) {
            const nextEl = instances.get(nextId)?.instance.element;
            if (nextEl && nextEl.parentNode === slot)
                return nextEl;
        }
        return slot === root && alertEl?.parentNode === root ? alertEl : null;
    }
    function placeNode(id, el, view) {
        const pid = view.getParentId(id);
        if (!pid)
            return;
        const slot = pid === surfaceId ? root : instances.get(pid)?.instance.slot;
        if (slot)
            place(slot, el, getRef(slot, id, view), id);
    }
    function ensureSubtree(id, view, livePlace) {
        const node = view.getNode(id);
        if (!node)
            return null;
        let m = instances.get(id);
        const isNew = !m;
        if (!m) {
            m = createNode(node, view);
            instances.set(id, m);
        }
        else {
            m = updateManaged(m, node, view);
        }
        const slot = m.instance.slot;
        if (slot && isNew) {
            if (livePlace)
                placeNode(id, m.instance.element, view);
            for (const cid of view.getChildIds(id)) {
                const cm = ensureSubtree(cid, view, livePlace);
                if (cm)
                    place(slot, cm.instance.element, null, cid);
            }
        }
        return m;
    }
    function clearContent() {
        for (const m of [...instances.values()])
            disposeManaged(m, true);
        instances.clear();
        scrolled.clear();
        scrollable.clear();
        composing.clear();
        deferredMoves.clear();
        alertEl?.parentNode?.removeChild(alertEl);
        fallbackEl?.parentNode?.removeChild(fallbackEl);
        alertEl = fallbackEl = null;
    }
    function syncInfo(info) {
        setAttr(root, "data-surface-id", surfaceId);
        setAttr(root, "data-surface-status", info.status);
        setAttr(root, "data-surface-waiting", info.waiting === "no" ? null : info.waiting);
        if (info.missing.length > 0) {
            for (const m of [...instances.values()])
                disposeManaged(m, true);
            alertEl?.parentNode?.removeChild(alertEl);
            alertEl = null;
            fallbackEl = syncOpt(doc, root, fallbackEl, info.fallback || "This surface requires capabilities not supported here.", "p", { "data-surface-fallback": "true" });
            return true;
        }
        fallbackEl = syncOpt(doc, root, fallbackEl, "", "p", { "data-surface-fallback": "true" });
        const alertMsg = info.status === "failed" ? (info.error ? `${info.error.code}: ${info.error.message}` : "Surface failed.") : "";
        alertEl = syncOpt(doc, root, alertEl, alertMsg, "div", { role: "alert", "data-surface-alert": "true" });
        return false;
    }
    function mountFull(view) {
        mounted = true;
        if (syncInfo(view.info()))
            return;
        const frag = typeof doc.createDocumentFragment === "function" ? doc.createDocumentFragment() : null;
        for (const cid of view.getChildIds(surfaceId)) {
            const m = ensureSubtree(cid, view, false);
            if (m) {
                if (frag)
                    frag.appendChild(m.instance.element);
                else
                    place(root, m.instance.element, alertEl, cid);
            }
        }
        if (frag)
            root.insertBefore(frag, alertEl);
    }
    function applyChange(change) {
        if (disposed || change.surfaceId !== surfaceId)
            return;
        const view = session.surface(surfaceId);
        if (change.cause === "closed" || !view) {
            mounted = false;
            clearContent();
            return;
        }
        if (!mounted || change.cause === "opened") {
            clearContent();
            mountFull(view);
            return;
        }
        if (change.info ? syncInfo(view.info()) : view.info().missing.length > 0)
            return;
        let focusLost = false;
        let nextFocus = null;
        if (change.removed.length > 0) {
            const active = getActive(root, doc);
            if (active && root.contains(active)) {
                const gone = [];
                let activeGone = false;
                for (const rid of change.removed) {
                    if (view.getNode(rid))
                        continue;
                    const m = instances.get(rid);
                    if (m) {
                        gone.push(m);
                        if (!activeGone && m.instance.element.contains(active))
                            activeGone = true;
                    }
                }
                if (activeGone) {
                    focusLost = true;
                    const all = [];
                    collectFocusables(root, all);
                    const idx = all.indexOf(active);
                    for (let i = idx + 1; idx >= 0 && i < all.length; i++) {
                        if (!gone.some((g) => g.instance.element.contains(all[i]))) {
                            nextFocus = all[i];
                            break;
                        }
                    }
                }
            }
        }
        for (const id of change.removed) {
            if (view.getNode(id))
                continue;
            const m = instances.get(id);
            if (m)
                disposeManaged(m, true, view);
        }
        for (const id of change.placed) {
            const m = ensureSubtree(id, view, true);
            if (m) {
                placeNode(id, m.instance.element, view);
                m.syncRow?.();
            }
        }
        for (const id of change.updated) {
            const node = view.getNode(id);
            const m = node ? instances.get(id) : undefined;
            if (node && m)
                updateManaged(m, node, view);
        }
        if (focusLost) {
            const cur = getActive(root, doc);
            if (!cur || !root.contains(cur)) {
                if (nextFocus && root.contains(nextFocus) && isFocusable(nextFocus))
                    nextFocus.focus({ preventScroll: true });
                else {
                    setAttr(root, "tabindex", "-1");
                    root.focus({ preventScroll: true });
                }
            }
        }
    }
    const unsubscribe = session.subscribe(applyChange);
    const initialView = session.surface(surfaceId);
    if (initialView)
        mountFull(initialView);
    return {
        surfaceId,
        element: (nodeId) => instances.get(nodeId)?.instance.element,
        stats: () => ({ nodes: instances.size, created, updated, moved, removed, listeners: listenerCount }),
        dispose() {
            if (disposed)
                return;
            disposed = true;
            mounted = false;
            unsubscribe();
            clearContent();
            clearListen(rootListeners);
            mountedRoots.delete(root);
        },
    };
}
