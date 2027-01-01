const SVG_NS = "http://www.w3.org/2000/svg";
const NO_SCROLL = { preventScroll: true };
const mountedRoots = new WeakSet();
const PROBLEMS = {
    required: "Required.",
    too_long: "Too long.",
    bad_number: "Invalid number.",
    too_small: "Below minimum.",
    too_large: "Above maximum.",
    bad_format: "Invalid format.",
    not_an_option: "Not offered. Choose again.",
};
const UNREADABLE = "unreadable";
let mountSeq = 0;
const str = (v, fb = "") => (typeof v === "string" ? v : fb);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const fmt = (v) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const problemText = (n) => { const p = n.input?.problem; return p ? PROBLEMS[p] ?? p : ""; };
const valOf = (n, k) => (n.input ? n.input.value : n.props[k]);
const answerText = (status, message) => message || (status === "failed" || status === "rejected" ? "Failed." : status === "unknown" ? "Outcome unknown." : "");
const isOff = (n) => n.props.disabled === true || !n.input;
const toNumberText = (v) => (/^[^.,]*,[^.,]*$/.test(v) && (1.5).toLocaleString().includes(",") ? v.replace(",", ".") : v);
const detach = (n) => { n?.parentNode?.removeChild(n); };
const append = (p, ...cs) => { for (const c of cs)
    p.appendChild(c); };
const overTable = (cols, rows) => cols > 256 || cols * rows > 50_000;
const readPairs = (raw, a, b) => Array.isArray(raw) ? raw.filter((o) => o && typeof o === "object" && typeof o[a] === "string" && typeof o[b] === "string") : [];
function setAttr(el, name, value) {
    if (value == null) {
        if (el.getAttribute(name) !== null)
            el.removeAttribute(name);
    }
    else if (el.getAttribute(name) !== value)
        el.setAttribute(name, value);
}
function setAttrs(el, attrs) {
    for (const [k, v] of Object.entries(attrs))
        setAttr(el, k, v);
}
function setText(el, text) {
    if (el.textContent !== text)
        el.textContent = text;
}
function setBool(el, prop, on) {
    if (prop in el)
        el[prop] = on;
    setAttr(el, prop, on ? "" : null);
}
function trimEl(el, len = 0) {
    while (el.children.length > len)
        el.removeChild(el.children[el.children.length - 1]);
}
function fallbackText(node) {
    for (const key of ["fallback", "text", "label", "title", "summary"]) {
        if (typeof node.props[key] === "string" && node.props[key])
            return node.props[key];
    }
    return `[${node.type}]`;
}
function sanitizeAssetUrl(raw) {
    if (typeof raw !== "string")
        return null;
    const u = raw.trim();
    if (!u || /[\u0000-\u001f\u007f]/.test(u))
        return null;
    return /^(https?:\/\/|blob:)/i.test(u) ? u : /^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith("//") ? null : u;
}
function createTextUpdater(doc, el) {
    let prev = "", tn = null;
    const canNode = typeof doc.createTextNode === "function";
    return (next) => {
        if (next === prev && (tn !== null || !canNode))
            return;
        if (canNode) {
            if (!tn)
                el.appendChild((tn = doc.createTextNode(next)));
            else if (prev.length > 0 && next.startsWith(prev) && next.length > prev.length && typeof tn.appendData === "function")
                tn.appendData(next.slice(prev.length));
            else
                tn.data = next;
        }
        else
            el.textContent = next;
        prev = next;
    };
}
function getActive(root, doc) {
    const r = typeof root.getRootNode === "function" ? root.getRootNode() : null;
    return ((r && "activeElement" in r && r.activeElement) || doc.activeElement || null);
}
const isHidden = (el) => el.hidden || el.getAttribute("hidden") !== null;
function hiddenAround(root, el) {
    let found = null;
    for (let cur = el; cur && cur !== root; cur = cur.parentNode)
        if (isHidden(cur))
            found = cur;
    return found;
}
const isShown = (root, el) => !hiddenAround(root, el);
function isFocusable(el) {
    if (isHidden(el))
        return false;
    const tag = el.tagName;
    if (/^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(tag))
        return !el.disabled;
    if (tag === "A")
        return el.getAttribute("href") !== null;
    if (tag === "SUMMARY")
        return true;
    const ti = el.getAttribute("tabindex");
    return ti !== null && Number(ti) >= 0;
}
function findNextFocusable(root, from, view) {
    const walk = (el) => {
        if (isHidden(el))
            return null;
        const nid = el.getAttribute("data-node-id");
        if (nid && !view.getNode(nid))
            return null;
        if (isFocusable(el))
            return el;
        for (const ch of el.children) {
            const hit = walk(ch);
            if (hit)
                return hit;
        }
        return null;
    };
    for (let cur = hiddenAround(root, from) ?? from; cur && cur !== root; cur = cur.parentNode) {
        for (let sib = cur.nextSibling; sib; sib = sib.nextSibling) {
            if (typeof sib.getAttribute === "function") {
                const hit = walk(sib);
                if (hit)
                    return hit;
            }
        }
    }
    return null;
}
function saveSel(el) {
    if (!/^(INPUT|TEXTAREA)$/.test(el.tagName))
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
        const i = el, len = i.value.length;
        i.setSelectionRange(Math.min(sel[0], len), Math.min(sel[1], len), sel[2]);
    }
    catch { }
}
export { append, detach, fmt, getActive, isOff, num, restoreSel, saveSel, setAttr, setAttrs, setBool, setText, str, toNumberText, trimEl, valOf, };
export function bindText(el, on, read, composing = new Map(), settled) {
    let waiting;
    const reset = () => { clearTimeout(waiting); waiting = undefined; };
    const end = () => {
        if (!composing.delete(el))
            return;
        reset();
        read();
        settled?.();
    };
    on("compositionstart", () => { reset(); composing.set(el, undefined); });
    on("blur", () => { if (composing.get(el))
        composing.set(el, undefined); });
    on("input", (ev) => {
        const e = ev;
        const legacy = !("inputType" in ev) && !("data" in ev);
        if (waiting) {
            if (e.inputType !== "deleteCompositionText")
                end();
        }
        else if (e.isComposing)
            composing.set(el, legacy ? end : undefined);
        else if (!composing.has(el))
            read();
        else if (legacy && e.isComposing === false)
            composing.get(el)?.();
    });
    on("compositionend", (ev) => {
        const data = ev.data;
        if (data && !el.value.endsWith(data, el.selectionEnd ?? el.value.length)) {
            reset();
            waiting = setTimeout(end, 0);
            composing.set(el, undefined);
        }
        else
            end();
    });
    return { composing: () => composing.has(el), dispose: () => { reset(); composing.delete(el); } };
}
export function mount(root, session, surfaceId, options = {}, primitive) {
    if (mountedRoots.has(root))
        throw new RangeError(`Already mounted: "${surfaceId}".`);
    mountedRoots.add(root);
    const doc = root.ownerDocument;
    const prefix = `genui-${++mountSeq}-`;
    const instances = new Map();
    const scrolled = new Set();
    const scrollable = new Set();
    const composing = new Map();
    const elSets = [scrolled, scrollable, composing];
    const defParents = new Set();
    const defUpdates = new Set();
    const defRemovals = new Set();
    const overTables = new Set();
    const rootListen = [];
    let disposed = false, mounted = false, noBlur = false;
    let alertEl = null, fallbackEl = null;
    let created = 0, updated = 0, moved = 0, removed = 0, listenerCount = 0;
    const curView = () => session.surface(surfaceId);
    const reportError = (err, nodeId) => { try {
        options.onError?.(err, nodeId);
    }
    catch { } };
    const drawnFrom = (view, nodeId) => (curView() === view ? instances.get(nodeId)?.inst : undefined);
    const actNode = (nodeId, view) => {
        drawnFrom(view, nodeId)?.press?.();
        const result = view.act(nodeId);
        if (!result.ok)
            for (const p of result.problems ?? [])
                drawnFrom(view, p.nodeId)?.reveal?.();
        return result;
    };
    function h(tag, attrs, text) {
        const el = doc.createElement(tag);
        if (attrs) {
            setAttrs(el, attrs);
            if (attrs.type)
                el.type = attrs.type;
        }
        if (text !== undefined)
            el.textContent = text;
        return el;
    }
    function mkTable() {
        const table = h("table"), caption = h("caption"), thead = h("thead"), headRow = h("tr"), tbody = h("tbody");
        thead.appendChild(headRow);
        append(table, caption, thead, tbody);
        return { table, caption, thead, headRow, tbody };
    }
    function childAt(parent, i, tag, attrs) {
        let el = parent.children[i];
        if (!el || el.tagName !== tag.toUpperCase())
            parent.appendChild((el = h(tag, attrs)));
        return el;
    }
    function addSvg(parent, tag, attrs) {
        const s = typeof doc.createElementNS === "function" ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
        if (attrs)
            setAttrs(s, attrs);
        parent.appendChild(s);
        return s;
    }
    function syncOpt(parent, cur, text, tag, attrs, before = null) {
        if (!text) {
            detach(cur);
            return null;
        }
        const el = cur ?? h(tag, attrs);
        if (!cur)
            parent.insertBefore(el, before);
        setText(el, text);
        return el;
    }
    function syncError(host, parent, cur, n, id, answer, before = answer.el) {
        const el = syncOpt(parent, cur, problemText(n), "p", { id, "data-part": "error" }, before), said = answer.sync(n);
        setAttr(host, "aria-describedby", el && said ? `${id} ${said}` : el ? id : said);
        return el;
    }
    function makeAnswer(parent, id, tag = "p") {
        const answer = {
            el: null,
            press() { answer.el ??= parent.appendChild(h(tag, { id, "data-part": "message", role: "status" })); },
            sync({ action }) {
                const state = action?.state, last = answerText(action?.last?.status, action?.last?.message);
                const text = answerText(state, action?.message) || (last && (state === "pending" || state === "done") ? `Earlier request: ${last}` : last);
                if (text || state === "pending")
                    answer.press();
                if (answer.el)
                    setText(answer.el, text);
                return text ? id : null;
            },
        };
        return answer;
    }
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
    addListen(rootListen, root, "scroll", (ev) => {
        const t = ev.target;
        if (!t || typeof t.scrollTop !== "number")
            return;
        if (t.scrollTop || t.scrollLeft)
            scrolled.add(t);
        else
            scrolled.delete(t);
    }, { capture: true, passive: true });
    const suppressBlur = (ev) => { if (noBlur)
        ev.stopImmediatePropagation?.(); };
    for (const ev of ["blur", "focusout", "focus", "focusin"])
        addListen(rootListen, root, ev, suppressBlur, true);
    const resolveAsset = (asset, nodeId = surfaceId) => {
        if (!options.resolveAsset)
            return null;
        try {
            return sanitizeAssetUrl(options.resolveAsset(asset));
        }
        catch (err) {
            reportError(err, nodeId);
            return null;
        }
    };
    function hasComposing(el, view) {
        for (const c of composing.keys()) {
            if (!el.contains(c))
                continue;
            if (!view)
                return true;
            for (let cur = c; cur && cur !== root; cur = cur.parentNode) {
                const nid = cur.getAttribute?.("data-node-id");
                if (nid) {
                    if (view.getNode(nid))
                        return true;
                    break;
                }
            }
        }
        return false;
    }
    function place(slot, element, next, parentId) {
        if (element.parentNode === slot && element.nextSibling === next)
            return;
        const isMove = element.parentNode !== null;
        const canMB = isMove && typeof slot.moveBefore === "function" && slot.isConnected && element.isConnected;
        if (isMove && !canMB && hasComposing(element)) {
            if (parentId)
                defParents.add(parentId);
            return;
        }
        const saved = [];
        if (isMove) {
            const save = (s, prune) => {
                if (!element.contains(s))
                    return;
                const top = s.scrollTop || 0, left = s.scrollLeft || 0;
                if (top || left)
                    saved.push([s, top, left]);
                else if (prune)
                    scrolled.delete(s);
            };
            for (const s of scrolled)
                save(s, true);
            for (const s of scrollable)
                if (!scrolled.has(s))
                    save(s, false);
        }
        const a = isMove && !canMB ? getActive(root, doc) : null;
        const active = a && element.contains(a) ? a : null, sel = active ? saveSel(active) : null;
        if (canMB)
            slot.moveBefore(element, next);
        else if (active) {
            noBlur = true;
            try {
                slot.insertBefore(element, next);
                active.focus(NO_SCROLL);
                restoreSel(active, sel);
            }
            finally {
                noBlur = false;
            }
        }
        else
            slot.insertBefore(element, next);
        if (isMove)
            moved += 1;
        for (const [s, top, left] of saved) {
            s.scrollTop = top;
            s.scrollLeft = left;
        }
    }
    function flushDeferred() {
        if (disposed || (!defUpdates.size && !defParents.size && !defRemovals.size))
            return;
        const view = curView();
        if (!view)
            return;
        for (const id of [...defUpdates]) {
            defUpdates.delete(id);
            if (disposed)
                return;
            const n = view.getNode(id), m = n ? instances.get(id) : undefined;
            if (n && m)
                updateManaged(m, n, view);
        }
        for (const pid of [...defParents]) {
            defParents.delete(pid);
            if (disposed)
                return;
            const slot = pid === surfaceId ? root : instances.get(pid)?.inst.slot;
            if (!slot)
                continue;
            const kids = view.getChildIds(pid);
            let nextEl = slot === root && alertEl?.parentNode === root ? alertEl : null;
            for (let i = kids.length - 1; i >= 0; i--) {
                const cm = instances.get(kids[i]);
                if (!cm)
                    continue;
                place(slot, cm.inst.element, nextEl, pid);
                if (cm.inst.element.parentNode === slot)
                    nextEl = cm.inst.element;
            }
        }
        for (const dm of [...defRemovals]) {
            if (disposed)
                return;
            if (!hasComposing(dm.inst.element, view))
                disposeManaged(dm, true, view);
        }
    }
    function applyCommon(m, node, btnPending = false) {
        const el = m.inst.element, p = node.props;
        const hidden = p.hidden === true;
        const busy = p.busy === true || btnPending;
        const rawTr = str(p.transition), tr = rawTr && rawTr !== "none" ? rawTr : "";
        const degType = node.degraded?.type ?? "", degReason = node.degraded?.reason ?? "";
        const rawLive = str(p.live), live = rawLive === "polite" || rawLive === "assertive" ? rawLive : "";
        if (m.commonEl !== el) {
            m.commonEl = el;
            el.setAttribute("data-surface-id", surfaceId);
            el.setAttribute("data-node-id", node.id);
            el.setAttribute("data-node-type", node.type);
            if (hidden || el.hidden)
                setBool(el, "hidden", hidden);
            if (busy)
                el.setAttribute("aria-busy", "true");
            if (tr)
                el.setAttribute("data-transition", tr);
            if (degType)
                el.setAttribute("data-degraded", degType);
            if (degReason)
                el.setAttribute("data-degraded-reason", degReason);
            if (live) {
                el.setAttribute("aria-live", live);
                m.liveSet = true;
            }
            else if (rawLive === "off") {
                setAttr(el, "aria-live", null);
                m.liveSet = false;
            }
            else
                m.liveSet = false;
            m.cHidden = hidden;
            m.cType = node.type;
            m.cBusy = busy;
            m.cTr = tr;
            m.cDegType = degType;
            m.cDegReason = degReason;
            m.cLive = live;
            return;
        }
        if (hidden !== m.cHidden) {
            setBool(el, "hidden", hidden);
            m.cHidden = hidden;
        }
        if (node.type !== m.cType) {
            el.setAttribute("data-node-type", node.type);
            m.cType = node.type;
        }
        if (busy !== m.cBusy) {
            if (busy)
                el.setAttribute("aria-busy", "true");
            else
                el.removeAttribute("aria-busy");
            m.cBusy = busy;
        }
        if (tr !== m.cTr) {
            if (tr)
                el.setAttribute("data-transition", tr);
            else
                el.removeAttribute("data-transition");
            m.cTr = tr;
        }
        if (degType !== m.cDegType) {
            if (degType)
                el.setAttribute("data-degraded", degType);
            else
                el.removeAttribute("data-degraded");
            m.cDegType = degType;
        }
        if (degReason !== m.cDegReason) {
            if (degReason)
                el.setAttribute("data-degraded-reason", degReason);
            else
                el.removeAttribute("data-degraded-reason");
            m.cDegReason = degReason;
        }
        if (live !== m.cLive) {
            if (live) {
                el.setAttribute("aria-live", live);
                m.liveSet = true;
            }
            else {
                el.removeAttribute("aria-live");
                m.liveSet = false;
            }
            m.cLive = live;
        }
        else if (!live && (m.liveSet || rawLive === "off")) {
            setAttr(el, "aria-live", null);
            m.liveSet = false;
        }
    }
    function makeFallback(node, withSlot = false) {
        const textEl = h("p"), setT = createTextUpdater(doc, textEl);
        const update = (n) => setT(fallbackText(n));
        update(node);
        if (!withSlot) {
            textEl.setAttribute("data-fallback", "true");
            return { element: textEl, update };
        }
        const element = h("div", { "data-fallback": "true" }), slot = h("div", { "data-slot": "true" });
        append(element, textEl, slot);
        return { element, slot, update };
    }
    function makeDescribed(container, id, nodeId, view) {
        let descEl = null, errEl = null, confWrap = null, confMsg = null;
        const confListen = [];
        let revealed = false, last;
        const answer = makeAnswer(container, id("msg"));
        const inst = {
            sync(control, node, offList, unit) {
                const p = node.props, ids = [], user = node.input?.source === "user";
                last = [control, node, offList, unit];
                if (unit)
                    ids.push(unit);
                if (user)
                    revealed = false;
                descEl = syncOpt(container, descEl, str(p.description), "p", { id: id("desc"), "data-part": "description" }, errEl ?? confWrap ?? answer.el);
                if (descEl)
                    ids.push(id("desc"));
                const err = str(p.error) || (user || revealed || node.input?.problem !== "required" ? problemText(node) : "") || (offList ? PROBLEMS.not_an_option : "");
                errEl = syncOpt(container, errEl, err, "p", { id: id("err"), "data-part": "error" }, confWrap ?? answer.el);
                if (errEl)
                    ids.push(id("err"));
                const conflict = node.input?.conflict;
                if (conflict) {
                    if (!confWrap) {
                        confWrap = h("div", { "data-part": "conflict" });
                        confMsg = h("span", { id: id("conflict") });
                        confWrap.appendChild(confMsg);
                        for (const [k, label] of [["mine", "Keep mine"], ["theirs", "Use updated"]]) {
                            const b = h("button", { type: "button", "data-conflict-action": k }, label);
                            addListen(confListen, b, "click", () => view.resolveConflict(nodeId, k));
                            confWrap.appendChild(b);
                        }
                        container.insertBefore(confWrap, answer.el);
                    }
                    setText(confMsg, node.input.secret ? "Updated." : `Updated: ${fmt(conflict.value)}`);
                    ids.push(id("conflict"));
                }
                else if (confWrap) {
                    clearListen(confListen);
                    detach(confWrap);
                    confWrap = confMsg = null;
                }
                const said = answer.sync(node);
                if (said)
                    ids.push(said);
                setAttrs(control, { "aria-invalid": err ? "true" : null, "aria-describedby": ids.length ? ids.join(" ") : null });
            },
            reveal() { revealed = true; if (last)
                inst.sync(...last); },
            press: answer.press,
            dispose: () => clearListen(confListen),
        };
        return inst;
    }
    function createBuiltIn(node, bucket, id, view) {
        const listen = (t, type, fn) => addListen(bucket, t, type, fn);
        const setInput = (value) => {
            const ok = view.setInput(node.id, value);
            if (!ok) {
                const latest = view.getNode(node.id);
                if (latest)
                    drawnFrom(view, node.id)?.update(latest);
            }
            return ok;
        };
        switch (node.type) {
            case "group": {
                const el = h("div"), slot = h("div", { "data-slot": "true" });
                let titleEl = null;
                el.appendChild(slot);
                const update = (n) => {
                    const p = n.props, cols = num(p.columns), isScroll = p.scroll === true;
                    titleEl = syncOpt(el, titleEl, str(p.title), "div", { id: id("title"), "data-part": "title" }, slot);
                    setAttrs(el, {
                        "aria-labelledby": titleEl ? id("title") : null,
                        role: str(p.role) || (titleEl ? "group" : null),
                        "data-layout": str(p.layout, "stack"),
                        "data-gap": str(p.gap, "medium"),
                        "data-scroll": isScroll ? "true" : null,
                    });
                    if (el.style?.setProperty) {
                        if (cols !== undefined)
                            el.style.setProperty("--genui-columns", String(cols));
                        else
                            el.style.removeProperty("--genui-columns");
                    }
                    if (isScroll)
                        scrollable.add(el);
                    else
                        scrollable.delete(el);
                };
                update(node);
                return { element: el, slot, update };
            }
            case "heading": {
                const levelOf = (n) => Math.min(6, Math.max(1, Math.trunc(num(n.props.level) ?? 2)));
                let lvl = levelOf(node), el = h(`h${lvl}`), setT = createTextUpdater(doc, el);
                const inst = {
                    element: el,
                    update(n) {
                        const nextLvl = levelOf(n);
                        if (nextLvl !== lvl) {
                            const nextEl = h(`h${nextLvl}`);
                            lvl = nextLvl;
                            setT = createTextUpdater(doc, nextEl);
                            el.parentNode?.insertBefore(nextEl, el);
                            detach(el);
                            el = inst.element = nextEl;
                        }
                        setT(str(n.props.text));
                    },
                };
                setT(str(node.props.text));
                return inst;
            }
            case "text":
            case "notice": {
                const isN = node.type === "notice", el = h(isN ? "div" : "p"), setT = createTextUpdater(doc, el);
                const update = (n) => {
                    const tone = str(n.props.tone, isN ? "info" : "");
                    setAttr(el, "data-tone", tone || null);
                    if (isN)
                        setAttr(el, "role", tone === "error" ? "alert" : "status");
                    setT(str(n.props.text));
                };
                update(node);
                return { element: el, update };
            }
            case "button": {
                const wrap = h("div"), btn = h("button", { type: "button" });
                wrap.appendChild(btn);
                const answer = makeAnswer(wrap, id("msg"), "span");
                let state = "ready", propOff = false;
                const hardOff = () => propOff || state === "waiting" || state === "off" || state === "done";
                const applyDisable = (focused) => {
                    const off = hardOff();
                    btn.disabled = state !== "pending" && off && !focused;
                    setAttrs(btn, { "aria-disabled": state === "pending" || (off && focused) ? "true" : null, "aria-busy": state === "pending" ? "true" : null });
                };
                listen(btn, "click", () => { if (state !== "pending" && !hardOff())
                    actNode(node.id, view); });
                listen(btn, "blur", () => { if (state !== "pending")
                    applyDisable(false); });
                const update = (n) => {
                    const p = n.props, av = n.action, tone = str(p.tone) || null;
                    propOff = p.disabled === true;
                    state = av ? av.state : "off";
                    setText(btn, str(p.text));
                    for (const e of [wrap, btn])
                        setAttrs(e, { "data-tone": tone, "data-action-state": state });
                    applyDisable(getActive(root, doc) === btn);
                    setAttr(btn, "aria-describedby", answer.sync(n));
                };
                update(node);
                return { element: wrap, update, press: answer.press };
            }
            case "field": {
                const wrap = h("div"), ctrlId = id("control"), labelEl = h("label", { for: ctrlId });
                wrap.appendChild(labelEl);
                let ctrl = null, mode = "";
                const ctrlListen = [];
                let unbind;
                let isBad = false, isNumber = false, curNode = node;
                const desc = makeDescribed(wrap, id, node.id, view);
                const bind = (nextMode) => {
                    const hadFocus = ctrl !== null && getActive(root, doc) === ctrl, prevSel = hadFocus && ctrl ? saveSel(ctrl) : null;
                    if (ctrl) {
                        unbind?.();
                        unbind = undefined;
                        clearListen(ctrlListen);
                        for (const s of elSets)
                            s.delete(ctrl);
                    }
                    const next = h(nextMode, { id: ctrlId, "data-field-control": "true" });
                    const on = (t, fn) => addListen(ctrlListen, next, t, fn);
                    const badNow = () => next.validity?.badInput === true;
                    const read = () => {
                        const v = next.value;
                        isBad = badNow();
                        return setInput(isBad ? UNREADABLE : isNumber ? toNumberText(v) : v);
                    };
                    const check = () => { if (!composing.has(next) && badNow() !== isBad)
                        read(); };
                    isBad = false;
                    if (nextMode === "textarea")
                        scrollable.add(next);
                    if (nextMode === "select") {
                        on("change", () => { if (setInput(next.value) && curNode.action)
                            actNode(node.id, view); });
                    }
                    else {
                        unbind = bindText(next, on, read, composing, () => {
                            if (ctrl === next && drawnFrom(view, node.id)?.element === wrap)
                                update(view.getNode(node.id) ?? curNode);
                            flushDeferred();
                        }).dispose;
                        on("keyup", check);
                        on("blur", check);
                        on("change", () => { check(); if (!composing.has(next) && curNode.action)
                            actNode(node.id, view); });
                    }
                    if (hadFocus)
                        noBlur = true;
                    try {
                        if (ctrl?.parentNode === wrap) {
                            wrap.insertBefore(next, ctrl);
                            wrap.removeChild(ctrl);
                        }
                        else
                            wrap.insertBefore(next, labelEl.nextSibling ?? null);
                        if (hadFocus)
                            next.focus(NO_SCROLL);
                    }
                    finally {
                        noBlur = false;
                    }
                    ctrl = next;
                    mode = nextMode;
                    return prevSel;
                };
                const update = (n) => {
                    curNode = n;
                    const p = n.props, req = p.required === true, secret = n.input?.secret === true;
                    const opts = !secret && Array.isArray(p.options) ? readPairs(p.options, "value", "label") : null;
                    const kind = secret ? "password" : str(p.kind, "text"), type = kind === "number" ? "text" : kind;
                    isNumber = kind === "number";
                    setText(labelEl, str(p.label));
                    setAttr(wrap, "data-required", req ? "true" : null);
                    const want = opts !== null ? "select" : kind === "multiline" ? "textarea" : "input";
                    if (composing.has(ctrl) && (want !== mode || (want === "input" && ctrl.type !== type))) {
                        desc.sync(ctrl, n, false);
                        return;
                    }
                    const pendingSel = want !== mode || !ctrl ? bind(want) : null;
                    const el = ctrl, rawVal = valOf(n, "value"), ph = str(p.placeholder);
                    setAttr(el, "required", req ? "" : null);
                    setBool(el, "disabled", isOff(n));
                    let offList = false;
                    if (want === "select") {
                        const selEl = el, hasVal = rawVal != null, valStr = fmt(rawVal);
                        const match = hasVal ? opts.find((o) => o.value === valStr) : undefined, needOff = hasVal && !match;
                        if (needOff || (match?.disabled && n.input?.source === "user"))
                            offList = true;
                        let idx = 0;
                        const putOpt = (val, lbl, dis, off) => {
                            const optEl = childAt(selEl, idx++, "option");
                            if (optEl.value !== val)
                                optEl.value = val;
                            setAttrs(optEl, { value: val, "data-off-list": off ? "true" : null });
                            setText(optEl, lbl);
                            setBool(optEl, "disabled", dis);
                        };
                        if (!hasVal || (!opts.some((o) => o.value === "") && valStr !== ""))
                            putOpt("", ph, false, false);
                        for (const o of opts)
                            putOpt(o.value, o.label, Boolean(o.disabled), false);
                        if (needOff)
                            putOpt(valStr, `${valStr} (not offered)`, false, true);
                        trimEl(selEl, idx);
                        if (!hasVal) {
                            if ("selectedIndex" in selEl && selEl.selectedIndex !== 0)
                                selEl.selectedIndex = 0;
                            if (selEl.value !== "")
                                selEl.value = "";
                        }
                        else if (selEl.value !== valStr)
                            selEl.value = valStr;
                    }
                    else {
                        const inp = el;
                        if (want === "input") {
                            if (inp.type !== type)
                                inp.type = type;
                            const noCap = kind === "email" || kind === "url";
                            setAttrs(inp, { type, inputmode: isNumber && num(p.min) >= 0 ? "decimal" : null, autocapitalize: noCap ? "none" : null, autocorrect: noCap ? "off" : null });
                        }
                        if (inp.placeholder !== ph)
                            inp.placeholder = ph;
                        setAttr(inp, "placeholder", ph || null);
                        const maxLen = num(p.maxLength);
                        setAttr(inp, "maxlength", maxLen !== undefined ? String(maxLen) : null);
                        const desired = fmt(rawVal);
                        if (!composing.has(inp) && !(type === "date" && desired === UNREADABLE)) {
                            const focused = getActive(root, doc) === inp;
                            if (inp.value !== desired || isBad) {
                                isBad = false;
                                const sel = pendingSel ?? (focused ? saveSel(inp) : null);
                                inp.value = desired;
                                if (focused)
                                    restoreSel(inp, sel);
                            }
                            else if (pendingSel && focused)
                                restoreSel(inp, pendingSel);
                        }
                    }
                    desc.sync(el, n, offList);
                };
                update(node);
                return { element: wrap, update, reveal: desc.reveal, press: desc.press, dispose() { unbind?.(); clearListen(ctrlListen); desc.dispose(); } };
            }
            case "checkbox": {
                const wrap = h("div"), row = h("div", { "data-part": "row" }), cid = id("control");
                const inp = h("input", { type: "checkbox", id: cid }), labelEl = h("label", { for: cid });
                append(row, inp, labelEl);
                wrap.appendChild(row);
                let curNode = node;
                const desc = makeDescribed(wrap, id, node.id, view);
                listen(inp, "change", () => { if (setInput(Boolean(inp.checked)) && curNode.action)
                    actNode(node.id, view); });
                const update = (n) => {
                    curNode = n;
                    const p = n.props;
                    setText(labelEl, str(p.label));
                    setAttr(inp, "required", p.required === true ? "" : null);
                    setBool(inp, "disabled", isOff(n));
                    const on = Boolean(valOf(n, "checked"));
                    if (Boolean(inp.checked) !== on)
                        inp.checked = on;
                    desc.sync(inp, n, false);
                };
                update(node);
                return { element: wrap, update, reveal: desc.reveal, press: desc.press, dispose: desc.dispose };
            }
            case "disclosure": {
                const wrap = h("div"), btn = h("button", { type: "button", id: id("toggle"), "aria-controls": id("panel") });
                const panel = h("div", { id: id("panel"), role: "region", "aria-labelledby": id("toggle"), "data-slot": "true" });
                append(wrap, btn, panel);
                let open = false;
                listen(btn, "click", () => setInput(!open));
                const update = (n) => {
                    setText(btn, str(n.props.label));
                    open = !n.input || Boolean(n.input.value);
                    setBool(btn, "disabled", !n.input);
                    const v = open ? "true" : "false";
                    setAttr(btn, "aria-expanded", v);
                    setAttr(wrap, "data-open", v);
                    setBool(panel, "hidden", !open);
                };
                update(node);
                return { element: wrap, slot: panel, update };
            }
            case "progress": {
                const wrap = h("div"), labelEl = h("label", { for: id("bar") }), bar = h("progress", { id: id("bar"), max: "1" });
                append(wrap, labelEl, bar);
                let detailEl = null;
                const update = (n) => {
                    const p = n.props, val = num(p.value);
                    setText(labelEl, str(p.label));
                    setAttr(wrap, "data-status", str(p.status, "running"));
                    if (val !== undefined) {
                        const c = Math.min(1, Math.max(0, val));
                        setAttr(bar, "value", String(c));
                        bar.value = c;
                    }
                    else
                        setAttr(bar, "value", null);
                    detailEl = syncOpt(wrap, detailEl, str(p.detail), "span", { id: id("detail"), "data-part": "detail" });
                    setAttr(bar, "aria-describedby", detailEl ? id("detail") : null);
                };
                update(node);
                return { element: wrap, update };
            }
            case "table": {
                const { table, caption, thead, headRow, tbody } = mkTable();
                tbody.setAttribute("data-slot", "true");
                const capText = h("span");
                caption.appendChild(capText);
                let lastHKey = "", lastSel = "", wasOver = false, errEl = null;
                const answer = makeAnswer(caption, id("msg"));
                const update = (n) => {
                    const p = n.props, label = str(p.label), cols = readPairs(p.columns, "key", "label"), rows = view.getChildIds(node.id);
                    const over = overTable(cols.length, rows.length);
                    errEl = syncError(table, caption, errEl, n, id("err"), answer);
                    setAttr(table, "data-limit-exceeded", over ? "true" : null);
                    setBool(thead, "hidden", over);
                    setBool(tbody, "hidden", over);
                    if (over) {
                        overTables.add(node.id);
                        setText(capText, `${label ? `${label} — ` : ""}Exceeds limit (256 cols, 50000 cells).`);
                        if (!wasOver) {
                            trimEl(headRow);
                            lastHKey = "";
                            for (const cid of rows)
                                instances.get(cid)?.inst.syncRow?.();
                        }
                        wasOver = true;
                        return;
                    }
                    overTables.delete(node.id);
                    setText(capText, label);
                    setAttr(capText, "data-part", label === "Table" ? "name" : null);
                    const selectable = p.selectable === true && !!n.input, sel = fmt(valOf(n, "selected"));
                    setAttr(table, "data-selectable", selectable ? "true" : null);
                    const hKey = JSON.stringify([selectable, cols]), hChanged = hKey !== lastHKey || wasOver;
                    wasOver = false;
                    if (hChanged) {
                        let hi = 0;
                        const putTh = (t, a) => { const th = childAt(headRow, hi++, "th", { scope: "col" }); setText(th, t); setAttr(th, "data-align", a ?? null); };
                        if (selectable)
                            putTh("Select");
                        for (const c of cols)
                            putTh(c.label, c.align);
                        trimEl(headRow, hi);
                        lastHKey = hKey;
                    }
                    if (hChanged || sel !== lastSel) {
                        lastSel = sel;
                        for (const cid of rows)
                            instances.get(cid)?.inst.syncRow?.();
                    }
                };
                update(node);
                return { element: table, slot: tbody, update, press: answer.press };
            }
            case "row": {
                const tr = h("tr"), radioListen = [];
                let radioTd = null, radio = null, curNode = node;
                const sync = () => {
                    const pid = view.getParentId(node.id), tNode = pid ? view.getNode(pid) : undefined;
                    const isTbl = tNode?.type === "table", cols = isTbl ? readPairs(tNode.props.columns, "key", "label") : null;
                    if (isTbl && cols && pid && overTable(cols.length, view.getChildIds(pid).length)) {
                        if (!overTables.has(pid))
                            instances.get(pid)?.inst.update(tNode);
                        if (radioTd) {
                            clearListen(radioListen);
                            radioTd = radio = null;
                        }
                        trimEl(tr);
                        setAttr(tr, "data-selected", null);
                        return;
                    }
                    if (isTbl && pid && overTables.has(pid))
                        instances.get(pid)?.inst.update(tNode);
                    const selectable = isTbl && tNode.props.selectable === true && !!tNode.input, sel = isTbl ? fmt(valOf(tNode, "selected")) : "";
                    const cells = (curNode.props.cells && typeof curNode.props.cells === "object" ? curNode.props.cells : {});
                    const keys = cols ? cols.map((c) => c.key) : Object.keys(cells);
                    const own = (k) => (Object.hasOwn(cells, k) ? cells[k] : undefined);
                    if (selectable && pid) {
                        if (!radioTd) {
                            radioTd = h("td", { "data-part": "select" });
                            radio = h("input", { type: "radio", value: node.id });
                            addListen(radioListen, radio, "change", () => {
                                if (!radio?.checked)
                                    return;
                                const parentId = view.getParentId(node.id);
                                if (!parentId)
                                    return;
                                if (!view.setInput(parentId, node.id))
                                    for (const cid of view.getChildIds(parentId))
                                        drawnFrom(view, cid)?.syncRow?.();
                                else if (view.getNode(parentId)?.action)
                                    actNode(parentId, view);
                            });
                            radioTd.appendChild(radio);
                            tr.insertBefore(radioTd, tr.children[0] ?? null);
                        }
                        const on = sel === node.id;
                        setBool(radio, "disabled", !!curNode.degraded);
                        if (!on && radio.checked)
                            radio.checked = false;
                        setAttrs(radio, { name: `${prefix}${pid}-sel`, "aria-label": `Select ${(keys.length ? fmt(own(keys[0])) : "") || node.id}` });
                        if (Boolean(radio.checked) !== on)
                            radio.checked = on;
                        setAttr(tr, "data-selected", on ? "true" : null);
                    }
                    else {
                        if (radioTd) {
                            clearListen(radioListen);
                            detach(radioTd);
                            radioTd = radio = null;
                        }
                        setAttr(tr, "data-selected", null);
                    }
                    const off = selectable ? 1 : 0;
                    for (let i = 0; i < keys.length; i++) {
                        const td = childAt(tr, off + i, "td");
                        setAttrs(td, { "data-col": keys[i], "data-align": cols?.[i].align ?? null });
                        setText(td, fmt(own(keys[i])));
                    }
                    trimEl(tr, off + keys.length);
                };
                const update = (n) => { curNode = n; sync(); };
                update(node);
                return { element: tr, update, syncRow: sync, dispose: () => clearListen(radioListen) };
            }
            case "chart": {
                const fig = h("figure"), titleEl = h("figcaption", { id: id("title") });
                fig.appendChild(titleEl);
                let summaryEl = null, limitEl = null, errEl = null;
                const svg = addSvg(fig, "svg", { "aria-hidden": "true", viewBox: "0 0 400 180", "data-part": "drawing" });
                const details = h("details", { "data-part": "data" }), sum = h("summary"), { table: tbl, caption: cap, headRow, tbody } = mkTable();
                append(details, sum, tbl);
                fig.appendChild(details);
                const answer = makeAnswer(fig, id("msg"));
                let curNode = node, lastKey = "", lastSel = "";
                const syncSel = (sel) => {
                    lastSel = sel;
                    for (const c of svg.children) {
                        const pt = c.getAttribute("data-point");
                        if (pt !== null)
                            setAttr(c, "data-selected", sel !== "" && sel === pt ? "true" : null);
                    }
                    for (const tr of tbody.children) {
                        const on = sel !== "" && sel === tr.getAttribute("data-point"), r = tr.children[0]?.children[0];
                        setAttr(tr, "data-selected", on ? "true" : null);
                        if (r && Boolean(r.checked) !== on)
                            r.checked = on;
                    }
                };
                const selectPt = (pt) => {
                    if (!setInput(pt)) {
                        syncSel(fmt(valOf(view.getNode(node.id) ?? curNode, "selected")));
                        return;
                    }
                    if (curNode.action)
                        actNode(node.id, view);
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
                listen(tbody, "change", (ev) => { const t = ev.target; if (t?.tagName === "INPUT" && t.checked)
                    selectPt(t.value); });
                const update = (n) => {
                    curNode = n;
                    const p = n.props, lbl = str(p.label), kind = str(p.kind, "bar");
                    setText(titleEl, lbl);
                    setText(sum, `Data table: ${lbl}`);
                    setText(cap, lbl);
                    summaryEl = syncOpt(fig, summaryEl, str(p.summary), "p", { "data-part": "summary" }, errEl ?? limitEl ?? svg);
                    errEl = syncError(fig, fig, errEl, n, id("err"), answer, limitEl ?? svg);
                    setAttr(fig, "data-kind", kind);
                    const rp = Array.isArray(p.points) ? p.points : [], rs = Array.isArray(p.series) ? p.series : [];
                    let count = rp.length, total = 0, over = rs.length > 64 || count > 2_000;
                    const series = [];
                    for (const s of rs) {
                        if (over)
                            break;
                        if (!s || typeof s !== "object" || typeof s.name !== "string" || !Array.isArray(s.values))
                            continue;
                        if (s.values.length > count)
                            count = s.values.length;
                        total += s.values.length;
                        if (count > 2_000 || total > 10_000) {
                            over = true;
                            break;
                        }
                        series.push({ name: s.name, values: s.values.filter((v) => typeof v === "number" && Number.isFinite(v)) });
                    }
                    setAttr(fig, "data-limit-exceeded", over ? "true" : null);
                    setBool(svg, "hidden", over);
                    setBool(details, "hidden", over);
                    if (over) {
                        trimEl(svg);
                        trimEl(headRow);
                        trimEl(tbody);
                        lastKey = "";
                        lastSel = "\0";
                        limitEl = syncOpt(fig, limitEl, "Exceeds limit (64 series, 2000 points, 10000 values).", "p", { "data-part": "limit" }, svg);
                        return;
                    }
                    detach(limitEl);
                    limitEl = null;
                    const pts = rp.map(fmt), sel = fmt(valOf(n, "selected")), key = JSON.stringify([kind, !n.input, pts, series]);
                    if (key !== lastKey) {
                        lastKey = key;
                        trimEl(svg);
                        let maxV = 0, minV = 0;
                        for (const s of series)
                            for (const v of s.values) {
                                if (v > maxV)
                                    maxV = v;
                                if (v < minV)
                                    minV = v;
                            }
                        const span = maxV - minV || 1, yOf = (v) => 154 - ((v - minV) / span) * 140, zeroY = yOf(0);
                        const xAt = (i) => 24 + (kind === "line" ? (count === 1 ? 180 : (i / (count - 1)) * 360) : (i + 0.5) * (360 / count));
                        addSvg(svg, "line", { x1: "24", y1: zeroY.toFixed(1), x2: "384", y2: zeroY.toFixed(1), "data-part": "axis" });
                        if (count > 0 && series.length > 0) {
                            if (kind === "line") {
                                series.forEach((s, si) => {
                                    const ds = String(si), coords = s.values.map((v, i) => [xAt(i).toFixed(1), yOf(v).toFixed(1)]);
                                    addSvg(svg, "polyline", { fill: "none", points: coords.map((c) => c.join(",")).join(" "), "data-series": ds });
                                    coords.forEach(([cx, cy], i) => addSvg(svg, "circle", { cx, cy, r: "5", "data-series": ds, "data-point": String(i) }));
                                });
                            }
                            else {
                                const gw = 360 / count, bw = Math.max(4, (gw * 0.76) / series.length), wBar = Math.max(2, bw - 2).toFixed(1);
                                for (let i = 0; i < count; i++) {
                                    const gx = 24 + i * gw + gw * 0.12, dp = String(i);
                                    series.forEach((s, si) => {
                                        const v = s.values[i] ?? 0, bh = v === 0 ? 0 : Math.max(2, Math.abs(zeroY - yOf(v)));
                                        addSvg(svg, "rect", { x: (gx + si * bw).toFixed(1), y: (v < 0 ? zeroY : zeroY - bh).toFixed(1), width: wBar, height: bh.toFixed(1), "data-series": String(si), "data-point": dp });
                                    });
                                }
                            }
                            const step = Math.max(1, Math.ceil(count / 8));
                            for (let i = 0; i < count; i += step) {
                                addSvg(svg, "text", { x: xAt(i).toFixed(1), y: "172", "text-anchor": "middle", "font-size": "11" }).textContent = pts[i] ?? String(i);
                            }
                        }
                        setText(childAt(headRow, 0, "th", { scope: "col" }), "Select");
                        setText(childAt(headRow, 1, "th", { scope: "col" }), "Point");
                        for (let i = 0; i < series.length; i++)
                            setText(childAt(headRow, 2 + i, "th", { scope: "col" }), series[i].name);
                        trimEl(headRow, 2 + series.length);
                        const rName = id("point");
                        for (let i = 0; i < count; i++) {
                            const ptLbl = pts[i] ?? String(i);
                            let tr = tbody.children[i];
                            if (!tr) {
                                tr = h("tr", { "data-point": String(i) });
                                const std = h("td");
                                std.appendChild(h("input", { type: "radio", name: rName, value: String(i) }));
                                append(tr, std, h("th", { scope: "row" }));
                                tbody.appendChild(tr);
                            }
                            else
                                setAttr(tr, "data-point", String(i));
                            const radio = tr.children[0].children[0];
                            setBool(radio, "disabled", !n.input);
                            setAttr(radio, "aria-label", `Select ${ptLbl}`);
                            setText(tr.children[1], ptLbl);
                            for (let si = 0; si < series.length; si++)
                                setText(childAt(tr, 2 + si, "td"), fmt(series[si].values[i]));
                            trimEl(tr, 2 + series.length);
                        }
                        trimEl(tbody, count);
                        lastSel = "\0";
                    }
                    if (sel !== lastSel)
                        syncSel(sel);
                };
                update(node);
                return { element: fig, update, press: answer.press };
            }
            case "asset": {
                const wrap = h("div");
                let inner = null, lblEl = null, mode = "";
                const update = (n) => {
                    const p = n.props, bytes = num(p.bytes), digest = str(p.digest);
                    const ref = { uri: str(p.uri), mediaType: str(p.mediaType), label: str(p.label), ...(bytes !== undefined ? { bytes } : {}), ...(digest ? { digest } : {}) };
                    const url = resolveAsset(ref, node.id);
                    const next = !url ? "none" : ref.mediaType.startsWith("image/") ? "image" : ref.mediaType.startsWith("audio/") ? "audio" : "link";
                    if (next !== mode) {
                        trimEl(wrap);
                        inner = lblEl = null;
                        mode = next;
                        if (next === "audio" || next === "none")
                            wrap.appendChild((lblEl = h("span", { "data-part": "label" })));
                        if (next !== "none")
                            wrap.appendChild((inner = h(next === "image" ? "img" : next === "audio" ? "audio" : "a", next === "audio" ? { controls: "" } : undefined)));
                    }
                    if (inner) {
                        if (next === "image")
                            setAttrs(inner, { src: url, alt: ref.label });
                        else if (next === "audio")
                            setAttrs(inner, { src: url, "aria-label": ref.label });
                        else {
                            setAttrs(inner, { href: url, rel: "noopener noreferrer" });
                            setText(inner, ref.label);
                        }
                    }
                    if (lblEl)
                        setText(lblEl, ref.label);
                };
                update(node);
                return { element: wrap, update };
            }
            default: {
                if (!primitive)
                    return null;
                return primitive(node, {
                    document: doc,
                    view,
                    id,
                    setInput,
                    act: () => actNode(node.id, view),
                    listen,
                    composing, flushDeferred,
                    described: (container) => {
                        const d = makeDescribed(container, id, node.id, view);
                        return { ...d, sync: (control, n, unit) => d.sync(control, n, false, unit) };
                    },
                    refresh: (other) => {
                        const n = view.getNode(other);
                        if (n)
                            drawnFrom(view, other)?.update(n);
                    },
                    allowSandbox: options.allowSandbox === true,
                });
            }
        }
    }
    function createNode(node, view) {
        const bucket = [], id = (part) => `${prefix}${node.id}-${part}`;
        const custom = options.components && Object.hasOwn(options.components, node.type) ? options.components[node.type] : undefined;
        let inst, ok = false;
        try {
            inst = custom
                ? custom(Object.freeze({
                    document: doc, view, node, id,
                    setInput: (value) => { view.setInput(node.id, value); },
                    act: () => actNode(node.id, view),
                    resolveAsset: (asset) => resolveAsset(asset, node.id),
                }))
                : createBuiltIn(node, bucket, id, view) ?? makeFallback(node, /^(card|tabs?)$/.test(node.type));
            if (!inst?.element)
                throw new TypeError(`Missing element: "${node.type}".`);
            ok = true;
        }
        catch (err) {
            clearListen(bucket);
            reportError(err, node.id);
            inst = makeFallback(node);
        }
        const m = { id: node.id, type: node.type, inst, lastNode: node, listeners: ok ? bucket : [] };
        applyCommon(m, node, ok && node.type === "button" && node.action?.state === "pending");
        created += 1;
        if (disposed)
            disposeManaged(m, true);
        return m;
    }
    function forget(id, m) {
        if (instances.get(id) !== m)
            return;
        instances.delete(id);
        defUpdates.delete(id);
        defParents.delete(id);
        overTables.delete(id);
    }
    function disposeManaged(m, detachEl, view) {
        if (m.gone)
            return;
        m.gone = true;
        if (!defRemovals.delete(m))
            forget(m.id, m);
        if (m.inst.slot) {
            const stack = [m.inst.slot];
            while (stack.length > 0) {
                const cur = stack.pop();
                for (let i = cur.children.length - 1; i >= 0; i--) {
                    const ch = cur.children[i], cid = ch.getAttribute("data-node-id");
                    const cm = cid && cid !== m.id && (!view || !view.getNode(cid)) ? instances.get(cid) : undefined;
                    if (cm?.inst.element === ch)
                        disposeManaged(cm, false, view);
                    else if (ch.children.length > 0)
                        stack.push(ch);
                }
            }
        }
        const rootEl = m.inst.element;
        if (detachEl)
            detach(rootEl);
        try {
            m.inst.dispose?.();
        }
        catch (err) {
            reportError(err, m.id);
        }
        clearListen(m.listeners);
        for (const set of elSets) {
            if (set.size > 0)
                for (const s of [...set.keys()])
                    if (s === rootEl || rootEl.contains(s))
                        set.delete(s);
        }
        removed += 1;
    }
    function swapManaged(m, next, view) {
        m.inst.element.parentNode?.insertBefore(next.inst.element, m.inst.element);
        if (m.inst.slot && next.inst.slot) {
            for (const ch of [...m.inst.slot.children])
                place(next.inst.slot, ch, null, m.id);
        }
        instances.set(m.id, next);
        disposeManaged(m, true, view);
    }
    function mountChildren(slot, pid, view, livePlace) {
        for (const cid of view.getChildIds(pid)) {
            const cm = ensureSubtree(cid, view, livePlace);
            if (cm && !disposed)
                place(slot, cm.inst.element, null, pid);
        }
    }
    function updateManaged(m, node, view) {
        if (disposed || m.lastNode === node)
            return m;
        if (m.type !== node.type) {
            if (m.inst.slot && typeof m.inst.slot.moveBefore !== "function" && hasComposing(m.inst.slot, view)) {
                defUpdates.add(node.id);
                defParents.add(node.id);
                return m;
            }
            const next = createNode(node, view);
            if (disposed)
                return m;
            swapManaged(m, next, view);
            if (!disposed && !m.inst.slot && next.inst.slot)
                mountChildren(next.inst.slot, node.id, view, true);
            const latest = view.getNode(node.id);
            return !disposed && latest && latest !== next.lastNode ? updateManaged(next, latest, view) : next;
        }
        try {
            m.inst.update(node);
            applyCommon(m, node, node.type === "button" && node.action?.state === "pending");
        }
        catch (err) {
            reportError(err, node.id);
            if (disposed)
                return m;
            const wrapped = { id: node.id, type: node.type, inst: makeFallback(node, Boolean(m.inst.slot)), lastNode: node, listeners: [] };
            applyCommon(wrapped, node);
            swapManaged(m, wrapped, view);
            return wrapped;
        }
        m.lastNode = node;
        updated += 1;
        return m;
    }
    function placeNode(id, el, view) {
        const pid = view.getParentId(id), slot = pid ? (pid === surfaceId ? root : instances.get(pid)?.inst.slot) : undefined;
        if (!slot)
            return;
        const nextId = view.getNextId(id), nextEl = nextId !== undefined ? instances.get(nextId)?.inst.element : undefined;
        place(slot, el, nextEl && nextEl.parentNode === slot ? nextEl : slot === root && alertEl?.parentNode === root ? alertEl : null, pid);
    }
    function ensureSubtree(id, view, livePlace) {
        if (disposed)
            return null;
        const node = view.getNode(id);
        if (!node)
            return null;
        let m = instances.get(id);
        const isNew = !m, hadSlot = Boolean(m?.inst.slot);
        if (!m) {
            m = createNode(node, view);
            if (disposed)
                return null;
            instances.set(id, m);
            const latest = view.getNode(id);
            if (latest && latest !== m.lastNode)
                m = updateManaged(m, latest, view);
        }
        else
            m = updateManaged(m, node, view);
        if (disposed)
            return null;
        const slot = m.inst.slot;
        if (slot && (isNew || !hadSlot)) {
            if (livePlace)
                placeNode(id, m.inst.element, view);
            mountChildren(slot, id, view, livePlace);
        }
        return m;
    }
    function clearContent(keepFallback = false) {
        for (const dm of [...defRemovals])
            disposeManaged(dm, true);
        for (const m of [...instances.values()])
            disposeManaged(m, true);
        for (const s of [defRemovals, instances, ...elSets, defParents, defUpdates, overTables])
            s.clear();
        detach(alertEl);
        alertEl = null;
        if (!keepFallback) {
            detach(fallbackEl);
            fallbackEl = null;
        }
    }
    function syncInfo(info) {
        setAttrs(root, { "data-surface-id": surfaceId, "data-surface-status": info.status, "data-surface-waiting": info.waiting === "no" ? null : info.waiting });
        if (info.missing.length > 0) {
            clearContent(true);
            fallbackEl = syncOpt(root, fallbackEl, info.fallback || "Unsupported surface requirements.", "p", { "data-surface-fallback": "true" });
            return true;
        }
        detach(fallbackEl);
        fallbackEl = null;
        const alertMsg = info.status === "failed" ? (info.error ? `${info.error.code}: ${info.error.message}` : "Surface failed.") : "";
        alertEl = syncOpt(root, alertEl, alertMsg, "div", { role: "alert", "data-surface-alert": "true" });
        return false;
    }
    function mountFull(view) {
        mounted = true;
        if (syncInfo(view.info()) || disposed)
            return;
        const frag = typeof doc.createDocumentFragment === "function" ? doc.createDocumentFragment() : null;
        for (const cid of view.getChildIds(surfaceId)) {
            const m = ensureSubtree(cid, view, false);
            if (m && !disposed) {
                if (frag)
                    frag.appendChild(m.inst.element);
                else
                    place(root, m.inst.element, alertEl, surfaceId);
            }
        }
        if (frag && !disposed)
            root.insertBefore(frag, alertEl);
    }
    function applyChange(change) {
        if (disposed || change.surfaceId !== surfaceId)
            return;
        const view = curView();
        if (change.cause === "closed" || !view) {
            mounted = false;
            clearContent();
            setAttrs(root, { "data-surface-status": null, "data-surface-waiting": null });
            return;
        }
        if (!mounted || change.cause === "opened") {
            clearContent();
            mountFull(view);
            return;
        }
        const wasFallback = fallbackEl !== null;
        if (change.info || wasFallback) {
            if (syncInfo(view.info()))
                return;
            if (wasFallback) {
                mountFull(view);
                return;
            }
        }
        else if (view.info().missing.length > 0)
            return;
        for (const [el, recover] of composing)
            if (recover && el !== getActive(root, doc))
                recover();
        if (disposed)
            return;
        let active = null, activeOwnerId = null, preNext = null;
        const curActive = getActive(root, doc);
        if (curActive && curActive !== root && root.contains(curActive)) {
            let fromEl = curActive, hit = false;
            const ancestors = [];
            for (let cur = curActive; cur && cur !== root; cur = cur.parentNode) {
                if (cur.getAttribute?.("data-part") === "conflict")
                    fromEl = cur;
                const nid = cur.getAttribute?.("data-node-id");
                if (nid) {
                    if (!activeOwnerId)
                        activeOwnerId = nid;
                    if (!view.getNode(nid)) {
                        hit = true;
                        break;
                    }
                    ancestors.push(nid);
                }
            }
            if (!hit && ancestors.length > 0) {
                const hasAny = (list) => {
                    if (list.length === 0)
                        return false;
                    if (ancestors.length === 1)
                        return list.includes(ancestors[0]);
                    for (let i = 0; i < ancestors.length; i++)
                        if (list.includes(ancestors[i]))
                            return true;
                    return false;
                };
                hit = hasAny(change.removed) || hasAny(change.updated) || hasAny(change.placed);
            }
            if (hit) {
                active = curActive;
                preNext = findNextFocusable(root, fromEl, view);
            }
        }
        for (const id of change.updated) {
            if (disposed)
                return;
            const node = view.getNode(id), m = node ? instances.get(id) : undefined;
            if (node && m)
                updateManaged(m, node, view);
        }
        for (const id of change.placed) {
            if (disposed)
                return;
            const m = ensureSubtree(id, view, true);
            if (m && !disposed) {
                placeNode(id, m.inst.element, view);
                m.inst.syncRow?.();
            }
        }
        for (const id of change.removed) {
            if (disposed)
                return;
            if (view.getNode(id))
                continue;
            const m = instances.get(id);
            if (!m)
                continue;
            if (hasComposing(m.inst.element, view)) {
                forget(id, m);
                defRemovals.add(m);
            }
            else
                disposeManaged(m, true, view);
        }
        flushDeferred();
        if (disposed)
            return;
        if (overTables.size > 0) {
            for (const tid of [...overTables]) {
                const tNode = view.getNode(tid), tm = instances.get(tid);
                if (tNode?.type !== "table" || !tm)
                    overTables.delete(tid);
                else if (!overTable(readPairs(tNode.props.columns, "key", "label").length, view.getChildIds(tid).length))
                    tm.inst.update(tNode);
            }
        }
        if (active) {
            const nowActive = getActive(root, doc);
            if (!nowActive || nowActive === doc.body || !root.contains(nowActive) || !isShown(root, nowActive)) {
                const ownerEl = activeOwnerId ? instances.get(activeOwnerId)?.inst.element : undefined;
                const preIn = preNext && root.contains(preNext) ? preNext : null;
                const target = (preIn && isFocusable(preIn) && isShown(root, preIn) ? preIn : null) ??
                    (ownerEl && root.contains(ownerEl) ? findNextFocusable(root, ownerEl, view) : null) ??
                    (preIn ? findNextFocusable(root, preIn, view) : null);
                if (target)
                    target.focus(NO_SCROLL);
                else {
                    setAttr(root, "tabindex", "-1");
                    root.focus(NO_SCROLL);
                }
            }
        }
    }
    let unsubscribe = null;
    const dispose = () => {
        if (disposed)
            return;
        disposed = true;
        mounted = false;
        unsubscribe?.();
        clearContent();
        clearListen(rootListen);
        mountedRoots.delete(root);
    };
    try {
        unsubscribe = session.subscribe(applyChange);
        const initialView = curView();
        if (initialView)
            mountFull(initialView);
    }
    catch (err) {
        dispose();
        throw err;
    }
    return {
        surfaceId,
        element: (nodeId) => instances.get(nodeId)?.inst.element,
        stats: () => ({ nodes: instances.size, created, updated, moved, removed, listeners: listenerCount }),
        dispose,
    };
}
