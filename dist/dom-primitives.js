import { append, bindText, detach, fmt, getActive, isOff, num, restoreSel, saveSel, setAttr, setAttrs, setBool, setText, str, toNumberText, trimEl, valOf, } from "./dom-engine.js";
import { isSafeCssValue, SANDBOX_BASE_CSS, SANDBOX_TOKENS } from "./sandbox-css.js";
const SVG_NS = "http://www.w3.org/2000/svg";
const MAX_DIFF_TOKENS = 2_000;
const MAX_DIFF_CELLS = 400_000;
const MAX_TIMELINE_ITEMS = 500;
const MAX_MARKDOWN_CHARS = 100_000;
const MAX_DIAGRAM_SHAPES = 200;
const MAX_DIAGRAM_BARS = 64;
const MAX_SANDBOX_HTML = 65_536;
const CARD_TONES = new Set(["neutral", "positive", "negative", "warning"]);
const BADGE_TONES = new Set(["neutral", "accent", "positive", "negative", "warning", "info"]);
const TIMELINE_STATUS = {
    waiting: "Waiting",
    running: "Running",
    done: "Done",
    failed: "Failed",
};
export const PRIMITIVE_TYPES = Object.freeze([
    "card",
    "metric",
    "badge",
    "tabs",
    "tab",
    "slider",
    "stepper",
    "diff",
    "timeline",
    "markdown",
    "diagram",
    "sandbox",
]);
const PRIMITIVE_SET = new Set(PRIMITIVE_TYPES);
const hookMap = new WeakMap();
export function isPrimitiveType(type) {
    return PRIMITIVE_SET.has(type);
}
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
function makeH(doc) {
    return (tag, attrs, text) => {
        const el = doc.createElement(tag);
        if (attrs) {
            setAttrs(el, attrs);
            if (attrs.type)
                el.type = attrs.type;
        }
        if (text !== undefined)
            el.textContent = text;
        return el;
    };
}
function addSvg(doc, parent, tag, attrs, text) {
    const s = typeof doc.createElementNS === "function" ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
    if (attrs)
        setAttrs(s, attrs);
    if (text !== undefined)
        s.textContent = text;
    parent.appendChild(s);
    return s;
}
function syncOpt(doc, parent, cur, text, tag, attrs, before = null) {
    if (!text) {
        detach(cur);
        return null;
    }
    const el = cur ?? makeH(doc)(tag, attrs);
    if (!cur)
        parent.insertBefore(el, before);
    setText(el, text);
    return el;
}
function sanitizeMarkdownHref(raw) {
    const u = raw.trim();
    if (!u || /[\u0000-\u001f\u007f]/.test(u) || u.startsWith("//"))
        return null;
    if (/^https?:\/\/\S+$/i.test(u))
        return u;
    if (/^mailto:\S+$/i.test(u))
        return u;
    return null;
}
function parseFiniteNumber(v) {
    if (typeof v === "number")
        return Number.isFinite(v) ? v : undefined;
    if (typeof v === "string") {
        const t = v.trim();
        if (!t)
            return undefined;
        const n = Number(t);
        return Number.isFinite(n) ? n : undefined;
    }
    return undefined;
}
function roundStep(value, step) {
    const s = String(step);
    const dot = s.indexOf(".");
    if (dot < 0)
        return Math.round(value * 1e9) / 1e9;
    const decimals = Math.min(8, s.length - dot - 1);
    const factor = Math.pow(10, decimals);
    return Math.round(value * factor) / factor;
}
const isTight = (unit) => unit === "%" || unit === "°";
function formatReadout(raw, unit) {
    if (!raw)
        return unit ? `— ${unit}` : "—";
    if (!unit)
        return raw;
    return isTight(unit) ? `${raw}${unit}` : `${raw} ${unit}`;
}
function tokenizeDiff(text, mode, limit) {
    if (!text)
        return [];
    const out = [];
    if (mode === "lines") {
        let start = 0;
        for (let i = 0; i < text.length; i++) {
            if (text.charCodeAt(i) === 10) {
                out.push(text.slice(start, i + 1));
                if (out.length > limit)
                    return null;
                start = i + 1;
            }
        }
        if (start < text.length) {
            out.push(text.slice(start));
            if (out.length > limit)
                return null;
        }
        return out;
    }
    let i = 0;
    const n = text.length;
    while (i < n) {
        const c = text.charCodeAt(i);
        const start = i;
        if (c === 32 || c === 9 || c === 10 || c === 13) {
            while (i < n) {
                const k = text.charCodeAt(i);
                if (k !== 32 && k !== 9 && k !== 10 && k !== 13)
                    break;
                i++;
            }
        }
        else if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c >= 128) {
            while (i < n) {
                const k = text.charCodeAt(i);
                if (!((k >= 48 && k <= 57) || (k >= 65 && k <= 90) || (k >= 97 && k <= 122) || k === 95 || k >= 128))
                    break;
                i++;
            }
        }
        else {
            i++;
        }
        out.push(text.slice(start, i));
        if (out.length > limit)
            return null;
    }
    return out;
}
function pushRun(runs, kind, text) {
    if (!text)
        return;
    const last = runs[runs.length - 1];
    if (last && last.kind === kind)
        runs[runs.length - 1] = { kind, text: last.text + text };
    else
        runs.push({ kind, text });
}
function computeDiffRuns(before, after, mode) {
    if (before === after)
        return before ? [{ kind: "equal", text: before }] : [];
    const a = tokenizeDiff(before, mode, MAX_DIFF_TOKENS);
    const b = tokenizeDiff(after, mode, MAX_DIFF_TOKENS);
    if (!a || !b) {
        const fallback = [];
        if (before)
            fallback.push({ kind: "removed", text: before });
        if (after)
            fallback.push({ kind: "added", text: after });
        return fallback;
    }
    let pre = 0;
    const minLen = Math.min(a.length, b.length);
    while (pre < minLen && a[pre] === b[pre])
        pre++;
    let suf = 0;
    while (suf < minLen - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf])
        suf++;
    const aMid = a.slice(pre, a.length - suf);
    const bMid = b.slice(pre, b.length - suf);
    const runs = [];
    if (pre > 0)
        pushRun(runs, "equal", a.slice(0, pre).join(""));
    if (aMid.length === 0) {
        if (bMid.length > 0)
            pushRun(runs, "added", bMid.join(""));
    }
    else if (bMid.length === 0) {
        pushRun(runs, "removed", aMid.join(""));
    }
    else if (aMid.length * bMid.length > MAX_DIFF_CELLS) {
        pushRun(runs, "removed", aMid.join(""));
        pushRun(runs, "added", bMid.join(""));
    }
    else {
        const m = aMid.length;
        const n = bMid.length;
        const cols = n + 1;
        const dp = new Int32Array((m + 1) * cols);
        for (let i = m - 1; i >= 0; i--) {
            const row = i * cols;
            const nextRow = (i + 1) * cols;
            const ai = aMid[i];
            for (let j = n - 1; j >= 0; j--) {
                if (ai === bMid[j])
                    dp[row + j] = dp[nextRow + j + 1] + 1;
                else {
                    const down = dp[nextRow + j];
                    const right = dp[row + j + 1];
                    dp[row + j] = down >= right ? down : right;
                }
            }
        }
        let i = 0;
        let j = 0;
        while (i < m && j < n) {
            if (aMid[i] === bMid[j]) {
                pushRun(runs, "equal", aMid[i]);
                i++;
                j++;
            }
            else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
                pushRun(runs, "removed", aMid[i]);
                i++;
            }
            else {
                pushRun(runs, "added", bMid[j]);
                j++;
            }
        }
        while (i < m)
            pushRun(runs, "removed", aMid[i++]);
        while (j < n)
            pushRun(runs, "added", bMid[j++]);
    }
    if (suf > 0)
        pushRun(runs, "equal", a.slice(a.length - suf).join(""));
    return runs;
}
function appendTextOrNode(doc, parent, text) {
    if (!text)
        return;
    if (typeof doc.createTextNode === "function")
        parent.appendChild(doc.createTextNode(text));
    else {
        const span = doc.createElement("span");
        span.textContent = text;
        parent.appendChild(span);
    }
}
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: "\u00a0" };
const ENTITY = /&(amp|lt|gt|quot|apos|#39|nbsp);/y;
const EMPHASIS = { "**": "strong", "__": "strong", "*": "em", "_": "em", "~~": "del" };
const isWordChar = (c) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
const isBlank = (c) => c === undefined || c === " " || c === "\t" || c === "\n";
function appendInlineMarkdown(doc, parent, line, inLink = false) {
    const n = line.length, pieces = [], open = [];
    let i = 0, buf = "";
    let middle = inLink ? Infinity : -1, bracket = -1;
    const add = (piece) => {
        if (buf)
            pieces.push({ text: buf });
        buf = "";
        pieces.push(piece);
        return piece;
    };
    while (i < n) {
        const ch = line[i];
        if (ch === "\\") {
            if (/[!-/:-@[-`{-~]/.test(line[i + 1] ?? ""))
                i++;
            buf += line[i++];
            continue;
        }
        if (ch === "&") {
            ENTITY.lastIndex = i;
            const entity = ENTITY.exec(line);
            buf += entity ? ENTITIES[entity[1]] : ch;
            i += entity ? entity[0].length : 1;
            continue;
        }
        if (ch === "\n") {
            add({ text: "", draw: (into) => { into.appendChild(doc.createElement("br")); } });
            i++;
            continue;
        }
        if (ch === "`") {
            const close = line.indexOf("`", i + 1), end = close < 0 ? n : close, code = line.slice(i + 1, end);
            add({ text: "", draw: (into) => { into.appendChild(doc.createElement("code")).textContent = code; } });
            i = end + 1;
            continue;
        }
        if (ch === "*" || ch === "_" || (ch === "~" && line[i + 1] === "~")) {
            const single = line[i + 1] !== ch || (line[i + 2] === ch && open[open.length - 1]?.text === ch), kind = single ? ch : ch + ch;
            const before = line[i - 1], after = line[i + kind.length], tag = kind === "**", at = open.findIndex(({ text }) => text === kind);
            if (at >= 0 && (tag || !isBlank(before)) && !(ch === "_" && isWordChar(after))) {
                open[at].side = "open";
                open.length = at;
                add({ text: kind, side: "close" });
            }
            else if (!isBlank(after) ? !(ch === "_" && isWordChar(before)) : tag && after !== undefined && !isWordChar(before)) {
                if (at >= 0)
                    open.splice(at, 1);
                open.push(add({ text: kind, rest: tag && !isBlank(after) && !isWordChar(before) }));
            }
            else if (!(tag && after === undefined && isBlank(before)))
                buf += kind;
            i += kind.length;
            continue;
        }
        if (ch === "[") {
            if (middle < i) {
                middle = line.indexOf("](", i);
                if (middle < 0)
                    middle = Infinity;
                else {
                    let depth = 0;
                    for (bracket = middle - 1; bracket >= i; bracket--) {
                        if (line[bracket] === "]")
                            depth++;
                        else if (line[bracket] === "[" && depth-- === 0)
                            break;
                    }
                }
            }
            if (bracket === i && middle < n) {
                let depth = 0, end = middle + 2;
                for (; end < n; end++) {
                    if (line[end] === "(")
                        depth++;
                    else if (line[end] === ")" && depth-- === 0)
                        break;
                }
                if (end === n)
                    middle = Infinity;
                else if (end > middle + 2) {
                    const label = line.slice(i + 1, middle), raw = line.slice(middle + 2, end);
                    const address = /^\s*(\S+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*$/.exec(raw)?.[1] ?? raw, href = sanitizeMarkdownHref(address.replaceAll("&amp;", "&"));
                    let slash = i - 2;
                    while (line[slash] === "\\")
                        slash--;
                    if (line[i - 1] === "!" && (i - slash) % 2 === 0)
                        buf = buf.slice(0, -1);
                    add({ text: "", draw(into) {
                            if (!href)
                                return appendInlineMarkdown(doc, into, label, true);
                            const a = into.appendChild(doc.createElement("a"));
                            setAttrs(a, { href, rel: "noopener noreferrer", target: "_blank" });
                            if (label)
                                appendInlineMarkdown(doc, a, label, true);
                            else
                                a.textContent = href;
                        } });
                    i = end + 1;
                    continue;
                }
            }
        }
        buf += ch;
        i++;
    }
    for (const piece of open)
        if (piece.rest)
            piece.side = "open";
    const around = [];
    let into = parent, text = "";
    const write = () => {
        appendTextOrNode(doc, into, text);
        text = "";
    };
    for (const piece of [...pieces, { text: buf }]) {
        if (!piece.side && !piece.draw) {
            text += piece.text;
            continue;
        }
        write();
        if (piece.draw)
            piece.draw(into);
        else if (piece.side === "close")
            into = around.pop();
        else {
            around.push(into);
            into = into.appendChild(doc.createElement(EMPHASIS[piece.text]));
        }
    }
    write();
}
function morph(now, next) {
    let old = now.firstChild, fresh = next.firstChild;
    while (fresh) {
        const following = fresh.nextSibling, after = old ? old.nextSibling : null;
        if (!old)
            now.appendChild(fresh);
        else if (old.nodeName !== fresh.nodeName)
            now.replaceChild(fresh, old);
        else if (old.nodeType === 3) {
            if (old.nodeValue !== fresh.nodeValue)
                old.nodeValue = fresh.nodeValue;
        }
        else {
            if (old.nodeName === "A" || old.nodeName === "OL")
                for (const name of ["href", "start"])
                    setAttr(old, name, fresh.getAttribute(name));
            morph(old, fresh);
        }
        old = after;
        fresh = following;
    }
    while (old) {
        const after = old.nextSibling;
        now.removeChild(old);
        old = after;
    }
}
function renderMarkdown(doc, container, raw) {
    if (!container.firstChild) {
        trimEl(container, 0);
        return renderMarkdownBlocks(doc, container, raw);
    }
    const next = doc.createElement("div");
    renderMarkdownBlocks(doc, next, raw);
    morph(container, next);
}
function renderMarkdownBlocks(doc, container, raw) {
    const text = raw.length > MAX_MARKDOWN_CHARS ? raw.slice(0, MAX_MARKDOWN_CHARS) : raw;
    if (!text.trim())
        return;
    const lines = text.split(/\r?\n/);
    let i = 0;
    const n = lines.length;
    while (i < n) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed) {
            i++;
            continue;
        }
        const fence = /^(?:`{3,}|~{3,})/.exec(trimmed)?.[0];
        if (fence) {
            const codeLines = [];
            const ends = (t) => t.startsWith(fence) && !t.replaceAll(fence[0], "");
            i++;
            while (i < n && !ends(lines[i].trim())) {
                codeLines.push(lines[i]);
                i++;
            }
            if (i < n)
                i++;
            const pre = doc.createElement("pre");
            const code = doc.createElement("code");
            code.textContent = codeLines.join("\n");
            pre.appendChild(code);
            container.appendChild(pre);
            continue;
        }
        if (trimmed[0] === "#") {
            let hashes = 0;
            while (hashes < 6 && trimmed[hashes] === "#")
                hashes++;
            if (hashes > 0 && (trimmed[hashes] === " " || trimmed.length === hashes)) {
                const heading = doc.createElement(`h${hashes}`);
                appendInlineMarkdown(doc, heading, trimmed.slice(hashes).trim());
                container.appendChild(heading);
                i++;
                continue;
            }
        }
        if (trimmed.length >= 3 && (/^-+$/.test(trimmed) || /^\*+$/.test(trimmed) || /^_+$/.test(trimmed))) {
            container.appendChild(doc.createElement("hr"));
            i++;
            continue;
        }
        if (trimmed[0] === ">") {
            const bq = doc.createElement("blockquote");
            const qLines = [];
            while (i < n) {
                const t = lines[i].trim();
                if (t[0] !== ">")
                    break;
                qLines.push(t.slice(1).trimStart());
                i++;
            }
            const p = doc.createElement("p");
            appendInlineMarkdown(doc, p, qLines.join(" "));
            bq.appendChild(p);
            container.appendChild(bq);
            continue;
        }
        if ((trimmed[0] === "-" || trimmed[0] === "*" || trimmed[0] === "+") && trimmed[1] === " ") {
            const ul = doc.createElement("ul");
            while (i < n) {
                const t = lines[i].trim();
                if (!((t[0] === "-" || t[0] === "*" || t[0] === "+") && t[1] === " "))
                    break;
                const li = doc.createElement("li");
                appendInlineMarkdown(doc, li, t.slice(2));
                ul.appendChild(li);
                i++;
            }
            container.appendChild(ul);
            continue;
        }
        const first = /^(\d{1,9})[.)]\s+/.exec(trimmed);
        if (first) {
            const ol = doc.createElement("ol");
            if (Number(first[1]) !== 1)
                ol.setAttribute("start", String(Number(first[1])));
            while (i < n) {
                const m = lines[i].trim().match(/^\d{1,9}[.)]\s+(.*)$/);
                if (!m)
                    break;
                const li = doc.createElement("li");
                appendInlineMarkdown(doc, li, m[1]);
                ol.appendChild(li);
                i++;
            }
            container.appendChild(ol);
            continue;
        }
        let para = "";
        while (i < n) {
            const t = lines[i].trim();
            if (para && (!t || t.startsWith("```") || t.startsWith("~~~") || /^#{1,6}(?: |$)/.test(t) || t[0] === ">" || /^[-*+]\s+/.test(t) || /^\d{1,9}[.)]\s+/.test(t)))
                break;
            if (para)
                para += /  $/.test(lines[i - 1]) ? "\n" : " ";
            para += t;
            i++;
        }
        const p = doc.createElement("p");
        appendInlineMarkdown(doc, p, para);
        container.appendChild(p);
    }
}
function polarPoint(cx, cy, r, deg) {
    const rad = (deg * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}
function arcPath(cx, cy, r, fromDeg, toDeg) {
    const delta = clamp(toDeg - fromDeg, -359.9, 359.9);
    const [x1, y1] = polarPoint(cx, cy, r, fromDeg);
    const [x2, y2] = polarPoint(cx, cy, r, fromDeg + delta);
    const large = Math.abs(delta) > 180 ? 1 : 0;
    const sweep = delta >= 0 ? 1 : 0;
    return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 ${large} ${sweep} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}
function renderDiagramSvg(doc, svg, kind, w, h, valuesObj, shapesList, unit) {
    trimEl(svg, 0);
    setAttr(svg, "viewBox", `0 0 ${w} ${h}`);
    const valNum = (key, fb) => {
        const raw = Object.hasOwn(valuesObj, key) ? valuesObj[key] : undefined;
        return num(raw) ?? fb;
    };
    if (kind === "bar") {
        const entries = [];
        for (const key of Object.keys(valuesObj)) {
            if (!Object.hasOwn(valuesObj, key))
                continue;
            const v = num(valuesObj[key]);
            if (v === undefined)
                continue;
            entries.push([key, clamp(v, -1e9, 1e9)]);
            if (entries.length > MAX_DIAGRAM_BARS)
                return `Exceeds limit (${MAX_DIAGRAM_BARS} bars).`;
        }
        const padL = 16;
        const padR = 16;
        const padT = 22;
        const padB = 26;
        const plotW = Math.max(20, w - padL - padR);
        const plotH = Math.max(20, h - padT - padB);
        let minV = 0;
        let maxV = 0;
        for (const [, v] of entries) {
            if (v > maxV)
                maxV = v;
            if (v < minV)
                minV = v;
        }
        const span = maxV - minV || 1;
        const yOf = (v) => padT + plotH - ((v - minV) / span) * plotH;
        const zeroY = yOf(0);
        addSvg(doc, svg, "line", {
            x1: String(padL),
            y1: zeroY.toFixed(1),
            x2: String(w - padR),
            y2: zeroY.toFixed(1),
            "data-part": "axis",
        });
        if (entries.length > 0) {
            const slotW = plotW / entries.length;
            const barW = Math.max(4, Math.min(48, slotW * 0.64));
            for (let i = 0; i < entries.length; i++) {
                const [name, v] = entries[i];
                const cx = padL + (i + 0.5) * slotW;
                const y = yOf(v);
                const bh = v === 0 ? 1 : Math.max(2, Math.abs(zeroY - y));
                const by = v >= 0 ? zeroY - bh : zeroY;
                addSvg(doc, svg, "rect", {
                    x: (cx - barW / 2).toFixed(1),
                    y: by.toFixed(1),
                    width: barW.toFixed(1),
                    height: bh.toFixed(1),
                    rx: "3",
                    "data-tone": v < 0 ? "negative" : "accent",
                    "data-part": "bar",
                });
                addSvg(doc, svg, "text", { x: cx.toFixed(1), y: (v >= 0 ? Math.max(12, by - 5) : Math.min(h - 14, by + bh + 12)).toFixed(1), "text-anchor": "middle", "font-size": "10" }, formatReadout(String(roundStep(v, 0.01)), unit));
                addSvg(doc, svg, "text", { x: cx.toFixed(1), y: String(h - 8), "text-anchor": "middle", "font-size": "10" }, name.length > 10 ? `${name.slice(0, 9)}…` : name);
            }
        }
        return null;
    }
    if (kind === "arc") {
        const sweep = clamp(valNum("sweep", 90), -360, 360);
        const count = Math.trunc(clamp(valNum("count", 8), 1, 40));
        const start = clamp(valNum("start", -90), -360, 360);
        const cx = w / 2;
        const cy = h / 2;
        const maxR = Math.max(12, Math.min(w, h) * 0.42);
        const minR = maxR * 0.22;
        addSvg(doc, svg, "circle", {
            cx: cx.toFixed(1),
            cy: cy.toFixed(1),
            r: maxR.toFixed(1),
            "data-part": "grid",
            "stroke-dasharray": "3 3",
        });
        addSvg(doc, svg, "circle", { cx: cx.toFixed(1), cy: cy.toFixed(1), r: "2.5", "data-tone": "accent" });
        for (let i = 0; i < count; i++) {
            const frac = count === 1 ? 0.65 : i / (count - 1);
            const r = minR + frac * (maxR - minR);
            const offset = start + (i % 3) * 18;
            addSvg(doc, svg, "path", {
                d: arcPath(cx, cy, r, offset, offset + sweep),
                "data-tone": i % 2 === 0 ? "accent" : "info",
                "data-stroke-only": "true",
                "stroke-width": i % 3 === 0 ? "2" : "1.4",
                "stroke-linecap": "round",
            });
        }
        addSvg(doc, svg, "text", { x: String(w - 10), y: String(h - 10), "text-anchor": "end", "font-size": "11" }, `${roundStep(sweep, 0.1)}${unit || "°"}`);
        return null;
    }
    if (kind === "horizon") {
        const rawFrom = clamp(valNum("from", 210), -360, 720);
        const rawTo = clamp(valNum("to", 330), -360, 720);
        const from = Math.min(rawFrom, rawTo);
        const to = Math.max(rawFrom, rawTo) === from ? from + 90 : Math.max(rawFrom, rawTo);
        const azimuth = clamp(valNum("azimuth", (from + to) / 2), -360, 720);
        const altitude = clamp(valNum("altitude", 12), -90, 90);
        const padX = 20;
        const horizonY = h * 0.72;
        const skyH = Math.max(20, horizonY - 18);
        const xOfAz = (az) => padX + clamp((az - from) / (to - from), 0, 1) * (w - padX * 2);
        const yOfAlt = (alt) => clamp(horizonY - (alt / 60) * skyH, 12, h - 18);
        addSvg(doc, svg, "line", {
            x1: String(padX),
            y1: horizonY.toFixed(1),
            x2: String(w - padX),
            y2: horizonY.toFixed(1),
            "data-part": "axis",
            "stroke-width": "1.5",
        });
        const compass = [
            [0, "N"], [45, "NE"], [90, "E"], [135, "SE"], [180, "S"], [225, "SW"], [270, "W"], [315, "NW"], [360, "N"],
        ];
        for (const [deg, lbl] of compass) {
            if (deg >= from && deg <= to) {
                const tx = xOfAz(deg);
                addSvg(doc, svg, "line", { x1: tx.toFixed(1), y1: (horizonY - 3).toFixed(1), x2: tx.toFixed(1), y2: (horizonY + 4).toFixed(1), "data-part": "axis" });
                addSvg(doc, svg, "text", { x: tx.toFixed(1), y: (horizonY + 16).toFixed(1), "text-anchor": "middle", "font-size": "10" }, lbl);
            }
        }
        const sx = xOfAz(azimuth);
        const sy = yOfAlt(altitude);
        addSvg(doc, svg, "line", {
            x1: sx.toFixed(1),
            y1: sy.toFixed(1),
            x2: sx.toFixed(1),
            y2: horizonY.toFixed(1),
            "data-part": "grid",
            "stroke-dasharray": "3 3",
        });
        addSvg(doc, svg, "circle", {
            cx: sx.toFixed(1),
            cy: sy.toFixed(1),
            r: "7",
            "data-tone": altitude >= 0 ? "warning" : "info",
        });
        addSvg(doc, svg, "text", { x: String(w - padX), y: "18", "text-anchor": "end", "font-size": "11" }, `${roundStep(azimuth, 0.1)}° · ${roundStep(altitude, 0.1)}°`);
        return null;
    }
    if (kind === "rhythm") {
        const a = Math.trunc(clamp(valNum("a", 3), 1, 16));
        const b = Math.trunc(clamp(valNum("b", 2), 1, 16));
        const step = clamp(valNum("step", 0), 0, 1024);
        const padL = 32;
        const padR = 18;
        const trackW = Math.max(20, w - padL - padR);
        const yA = h * 0.35;
        const yB = h * 0.68;
        const gcd = (x, y) => (y === 0 ? x : gcd(y, x % y));
        const cycle = (a * b) / gcd(a, b);
        const pos = cycle > 0 ? ((step % cycle) + cycle) % cycle : 0;
        const playX = padL + (pos / cycle) * trackW;
        addSvg(doc, svg, "line", { x1: String(padL), y1: yA.toFixed(1), x2: String(w - padR), y2: yA.toFixed(1), "data-part": "axis" });
        addSvg(doc, svg, "line", { x1: String(padL), y1: yB.toFixed(1), x2: String(w - padR), y2: yB.toFixed(1), "data-part": "axis" });
        addSvg(doc, svg, "text", { x: "10", y: (yA + 4).toFixed(1), "font-size": "11" }, String(a));
        addSvg(doc, svg, "text", { x: "10", y: (yB + 4).toFixed(1), "font-size": "11" }, String(b));
        addSvg(doc, svg, "line", {
            x1: playX.toFixed(1),
            y1: "14",
            x2: playX.toFixed(1),
            y2: String(h - 14),
            "data-tone": "warning",
            "data-stroke-only": "true",
            "stroke-width": "1.5",
        });
        for (let i = 0; i < a; i++) {
            const bx = padL + (i / a) * trackW;
            const hit = Math.abs(pos - (i * cycle) / a) < 0.05;
            addSvg(doc, svg, "circle", { cx: bx.toFixed(1), cy: yA.toFixed(1), r: hit ? "7" : "5", "data-tone": "accent" });
        }
        for (let j = 0; j < b; j++) {
            const bx = padL + (j / b) * trackW;
            const hit = Math.abs(pos - (j * cycle) / b) < 0.05;
            addSvg(doc, svg, "circle", { cx: bx.toFixed(1), cy: yB.toFixed(1), r: hit ? "7" : "5", "data-tone": "info" });
        }
        return null;
    }
    if (shapesList.length > MAX_DIAGRAM_SHAPES)
        return `Exceeds limit (${MAX_DIAGRAM_SHAPES} shapes).`;
    const maxR = Math.max(w, h);
    for (let i = 0; i < shapesList.length; i++) {
        const raw = shapesList[i];
        if (!raw || typeof raw !== "object" || Array.isArray(raw))
            continue;
        const s = raw;
        const shape = str(s.shape);
        const tone = BADGE_TONES.has(str(s.tone)) ? str(s.tone) : "neutral";
        const x = clamp(num(s.x) ?? 0, 0, w);
        const y = clamp(num(s.y) ?? 0, 0, h);
        if (shape === "circle") {
            const r = clamp(num(s.r) ?? 8, 0, maxR);
            addSvg(doc, svg, "circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: r.toFixed(1), "data-tone": tone, "stroke-width": "1.5" });
        }
        else if (shape === "line") {
            const x2 = clamp(num(s.x2) ?? x, 0, w);
            const y2 = clamp(num(s.y2) ?? y, 0, h);
            addSvg(doc, svg, "line", { x1: x.toFixed(1), y1: y.toFixed(1), x2: x2.toFixed(1), y2: y2.toFixed(1), "data-tone": tone, "data-stroke-only": "true", "stroke-width": "1.5" });
        }
        else if (shape === "rect") {
            const rw = clamp(num(s.w) ?? 20, 0, w);
            const rh = clamp(num(s.h) ?? 20, 0, h);
            addSvg(doc, svg, "rect", { x: x.toFixed(1), y: y.toFixed(1), width: rw.toFixed(1), height: rh.toFixed(1), rx: "4", "data-tone": tone, "stroke-width": "1.5" });
        }
        else if (shape === "arc") {
            const r = clamp(num(s.r) ?? 20, 1, maxR);
            const from = clamp(num(s.from) ?? 0, -360, 360);
            const to = clamp(num(s.to) ?? 90, -360, 360);
            addSvg(doc, svg, "path", { d: arcPath(x, y, r, from, to), "data-tone": tone, "data-stroke-only": "true", "stroke-width": "1.8", "stroke-linecap": "round" });
        }
        else if (shape === "label") {
            addSvg(doc, svg, "text", { x: x.toFixed(1), y: y.toFixed(1), "data-tone": tone, "font-size": "11" }, str(s.text));
        }
    }
    return null;
}
function buildSandboxTokenCss(doc, host) {
    const computed = typeof doc.defaultView?.getComputedStyle === "function" ? doc.defaultView.getComputedStyle(host) : null;
    const decls = [];
    for (const [name, fallback] of SANDBOX_TOKENS) {
        const read = computed ? computed.getPropertyValue(name).trim() : "";
        decls.push(`${name}:${isSafeCssValue(read) ? read : fallback};`);
    }
    return `:root{${decls.join("")}}${SANDBOX_BASE_CSS}`;
}
function ancestorsOf(el) {
    const found = [];
    for (let up = el.parentNode; up; up = up.parentNode ?? up.host ?? null)
        if (up.nodeType === 1)
            found.push(up);
    return found;
}
const SANDBOX_WAIT_MS = 100;
function buildSandboxSrcdoc(html, css) {
    const bounded = html.length > MAX_SANDBOX_HTML ? html.slice(0, MAX_SANDBOX_HTML) : html;
    return (`<!doctype html><html><head><meta charset="utf-8">` +
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">` +
        `<style>${css}</style></head><body>${bounded}</body></html>`);
}
function register(instance, hooks) {
    hookMap.set(instance, hooks);
    return instance;
}
function resolveTabEntries(view, tabsNodeId) {
    const out = [];
    for (const cid of view.getChildIds(tabsNodeId)) {
        const ch = view.getNode(cid);
        if (!ch || ch.type !== "tab" || ch.degraded || ch.props.hidden === true)
            continue;
        out.push({ id: cid, value: str(ch.props.value) || cid, label: str(ch.props.label) || cid });
    }
    return out;
}
function resolveSelectedTabId(tabsNode, entries) {
    if (entries.length === 0)
        return null;
    const raw = valOf(tabsNode, "selected");
    const desired = raw != null ? fmt(raw) : "";
    if (desired) {
        const match = entries.find((e) => e.value === desired || e.id === desired);
        if (match)
            return match.id;
    }
    return entries[0].id;
}
export function renderPrimitive(node, tools) {
    const doc = tools.document;
    const h = makeH(doc);
    switch (node.type) {
        case "card": {
            const el = h("section");
            const slot = h("div", { "data-slot": "true" });
            el.appendChild(slot);
            let headerEl = null;
            let titleEl = null;
            let subEl = null;
            let footerEl = null;
            const update = (n) => {
                const p = n.props;
                const tone = CARD_TONES.has(str(p.tone)) ? str(p.tone) : "neutral";
                const title = str(p.title);
                const subtitle = str(p.subtitle);
                const footer = str(p.footer);
                setAttr(el, "data-tone", tone);
                if (title || subtitle) {
                    if (!headerEl) {
                        headerEl = h("div", { "data-part": "header" });
                        el.insertBefore(headerEl, slot);
                    }
                    titleEl = syncOpt(doc, headerEl, titleEl, title, "div", { id: tools.id("title"), "data-part": "title" }, subEl);
                    subEl = syncOpt(doc, headerEl, subEl, subtitle, "p", { "data-part": "subtitle" });
                }
                else if (headerEl) {
                    detach(headerEl);
                    headerEl = titleEl = subEl = null;
                }
                setAttr(el, "aria-labelledby", titleEl ? tools.id("title") : null);
                footerEl = syncOpt(doc, el, footerEl, footer, "div", { "data-part": "footer" });
            };
            update(node);
            return register({ type: "card", element: el, slot }, { update });
        }
        case "metric": {
            const el = h("div");
            const labelEl = h("div", { "data-part": "label" });
            const valRow = h("div", { "data-part": "value-row" });
            const valEl = h("span", { "data-part": "value" });
            valRow.appendChild(valEl);
            append(el, labelEl, valRow);
            let unitEl = null;
            let deltaEl = null;
            let capEl = null;
            const update = (n) => {
                const p = n.props;
                const tone = CARD_TONES.has(str(p.tone)) ? str(p.tone) : "neutral";
                setAttr(el, "data-tone", tone);
                setText(labelEl, str(p.label));
                setText(valEl, fmt(p.value));
                unitEl = syncOpt(doc, valRow, unitEl, str(p.unit), "span", { "data-part": "unit" });
                setAttr(valRow, "data-tight", isTight(str(p.unit)) ? "true" : null);
                const deltaText = typeof p.delta === "number" && Number.isFinite(p.delta) ? String(p.delta) : str(p.delta);
                deltaEl = syncOpt(doc, el, deltaEl, deltaText, "span", { "data-part": "delta" }, capEl);
                capEl = syncOpt(doc, el, capEl, str(p.caption), "p", { "data-part": "caption" });
            };
            update(node);
            return register({ type: "metric", element: el }, { update });
        }
        case "badge": {
            const el = h("span");
            const update = (n) => {
                const tone = BADGE_TONES.has(str(n.props.tone)) ? str(n.props.tone) : "neutral";
                setAttr(el, "data-tone", tone);
                setText(el, str(n.props.text));
            };
            update(node);
            return register({ type: "badge", element: el }, { update });
        }
        case "tabs": {
            const wrap = h("div");
            const tablist = h("div", { role: "tablist", "data-part": "tablist" });
            const slot = h("div", { "data-slot": "true" });
            append(wrap, tablist, slot);
            const desc = tools.described(wrap);
            let curNode = node;
            const lastActive = new Map();
            const activate = (value) => {
                if (isOff(curNode))
                    return;
                if (tools.setInput(value) && curNode.action)
                    tools.act();
            };
            tools.listen(tablist, "click", (ev) => {
                const t = ev.target;
                if (!t || t.getAttribute("role") !== "tab")
                    return;
                const val = t.getAttribute("data-tab-value");
                if (val !== null)
                    activate(val);
            });
            tools.listen(tablist, "keydown", (ev) => {
                const ke = ev;
                const key = ke.key;
                if (key !== "ArrowRight" && key !== "ArrowLeft" && key !== "Home" && key !== "End")
                    return;
                const buttons = [...tablist.children].filter((c) => c.getAttribute("role") === "tab");
                if (buttons.length === 0)
                    return;
                const curIdx = Math.max(0, buttons.indexOf(ke.target));
                const direction = doc.defaultView?.getComputedStyle?.(wrap).direction;
                const isRtl = (direction || wrap.getAttribute("dir") || doc.documentElement?.getAttribute("dir")) === "rtl";
                let nextIdx = curIdx;
                if (key === "Home")
                    nextIdx = 0;
                else if (key === "End")
                    nextIdx = buttons.length - 1;
                else if (key === "ArrowRight")
                    nextIdx = (curIdx + (isRtl ? -1 : 1) + buttons.length) % buttons.length;
                else if (key === "ArrowLeft")
                    nextIdx = (curIdx + (isRtl ? 1 : -1) + buttons.length) % buttons.length;
                ke.preventDefault?.();
                const target = buttons[nextIdx];
                target.focus();
                const val = target.getAttribute("data-tab-value");
                if (val !== null)
                    activate(val);
            });
            const update = (n) => {
                curNode = n;
                const lbl = str(n.props.label);
                setAttr(tablist, "aria-label", lbl || null);
                const off = isOff(n);
                const entries = resolveTabEntries(tools.view, node.id);
                const selectedId = resolveSelectedTabId(n, entries);
                for (let i = 0; i < entries.length; i++) {
                    const entry = entries[i];
                    let btn = tablist.children[i];
                    if (!btn || btn.tagName !== "BUTTON") {
                        btn = h("button", { type: "button", role: "tab" });
                        tablist.appendChild(btn);
                    }
                    const isSel = entry.id === selectedId;
                    setText(btn, entry.label);
                    setBool(btn, "disabled", off);
                    setAttrs(btn, {
                        id: tools.id(`tab-${entry.id}`),
                        "aria-selected": isSel ? "true" : "false",
                        "aria-controls": tools.id(`panel-${entry.id}`),
                        tabindex: isSel ? "0" : "-1",
                        "data-tab-value": entry.value,
                        "data-tab-node": entry.id,
                    });
                }
                trimEl(tablist, entries.length);
                const seen = new Set();
                for (const entry of entries) {
                    seen.add(entry.id);
                    const active = entry.id === selectedId;
                    if (lastActive.get(entry.id) !== active) {
                        lastActive.set(entry.id, active);
                        tools.refresh(entry.id);
                    }
                }
                for (const oldId of [...lastActive.keys()]) {
                    if (!seen.has(oldId))
                        lastActive.delete(oldId);
                }
                desc.sync(tablist, n);
            };
            update(node);
            return register({ type: "tabs", element: wrap, slot }, { update, sync: () => update(curNode), reveal: desc.reveal, press: desc.press, dispose: desc.dispose });
        }
        case "tab": {
            const wrap = h("div", { "data-part": "tab-host" });
            const panel = h("div", { role: "tabpanel", "data-slot": "true" });
            wrap.appendChild(panel);
            let curNode = node;
            let lastParentId = tools.view.getParentId(node.id);
            let lastLabel = str(node.props.label);
            let lastValue = str(node.props.value) || node.id;
            const syncPanel = () => {
                const pid = tools.view.getParentId(node.id);
                if (pid)
                    lastParentId = pid;
                const pNode = pid ? tools.view.getNode(pid) : undefined;
                if (pNode?.type === "tabs" && pid) {
                    const entries = resolveTabEntries(tools.view, pid);
                    const selectedId = resolveSelectedTabId(pNode, entries);
                    const isSel = selectedId === node.id;
                    setBool(panel, "hidden", !isSel);
                    setAttr(wrap, "data-selected", isSel ? "true" : null);
                    const emptyId = tools.id("");
                    const suffix = `${node.id}-`;
                    const basePrefix = emptyId.endsWith(suffix) ? emptyId.slice(0, -suffix.length) : "";
                    const parentPrefix = `${basePrefix}${pid}-`;
                    setAttrs(panel, {
                        id: `${parentPrefix}panel-${node.id}`,
                        "aria-labelledby": `${parentPrefix}tab-${node.id}`,
                    });
                }
                else {
                    setBool(panel, "hidden", false);
                    setAttr(wrap, "data-selected", null);
                    setAttrs(panel, { id: tools.id("panel"), "aria-labelledby": null });
                }
            };
            const update = (n) => {
                curNode = n;
                const nextLabel = str(n.props.label);
                const nextValue = str(n.props.value) || n.id;
                const metaChanged = nextLabel !== lastLabel || nextValue !== lastValue;
                lastLabel = nextLabel;
                lastValue = nextValue;
                syncPanel();
                if (metaChanged) {
                    const pid = tools.view.getParentId(node.id) ?? lastParentId;
                    if (pid)
                        tools.refresh(pid);
                }
            };
            const sync = () => {
                const pid = tools.view.getParentId(node.id);
                if (pid) {
                    lastParentId = pid;
                    tools.refresh(pid);
                }
                syncPanel();
            };
            const dispose = () => {
                if (lastParentId)
                    tools.refresh(lastParentId);
            };
            update(node);
            return register({ type: "tab", element: wrap, slot: panel }, { update, sync, dispose });
        }
        case "slider": {
            const wrap = h("div");
            const header = h("div", { "data-part": "header" });
            const cid = tools.id("control");
            const labelEl = h("label", { for: cid, "data-part": "label" });
            const outputEl = h("output", { for: cid, id: tools.id("output"), "data-part": "value" });
            const inp = h("input", { type: "range", id: cid, "data-field-control": "true" });
            append(header, labelEl, outputEl);
            append(wrap, header, inp);
            const desc = tools.described(wrap);
            let curNode = node;
            let dragging = false;
            let deferredNode = null;
            const applyNode = (n) => {
                curNode = n;
                const p = n.props;
                const unit = str(p.unit);
                const min = num(p.min) ?? 0;
                const rawMax = num(p.max) ?? 100;
                const max = rawMax < min ? min : rawMax;
                const rawStep = num(p.step);
                const step = rawStep !== undefined && rawStep > 0 ? rawStep : 1;
                setText(labelEl, str(p.label));
                setBool(inp, "disabled", isOff(n));
                setAttrs(inp, { min: String(min), max: String(max), step: String(step) });
                const rawVal = valOf(n, "value");
                const parsed = parseFiniteNumber(rawVal);
                const desiredNum = parsed !== undefined ? clamp(parsed, min, max) : min;
                const desiredStr = String(desiredNum);
                if (inp.value !== desiredStr)
                    inp.value = desiredStr;
                const readout = formatReadout(desiredStr, unit);
                setText(outputEl, readout);
                setAttr(inp, "aria-valuetext", unit ? readout : null);
                desc.sync(inp, n);
            };
            const outside = doc.defaultView ?? doc;
            const releases = ["pointerup", "pointercancel", "mouseup", "touchend", "touchcancel"];
            const stopDrag = () => {
                dragging = false;
                for (const ev of releases)
                    outside.removeEventListener?.(ev, endDrag, true);
            };
            const endDrag = () => {
                if (!dragging)
                    return;
                stopDrag();
                if (deferredNode) {
                    const next = tools.view.getNode(node.id) ?? deferredNode;
                    deferredNode = null;
                    applyNode(next);
                }
            };
            for (const ev of ["pointerdown", "mousedown", "touchstart"]) {
                tools.listen(inp, ev, () => {
                    if (dragging)
                        return;
                    dragging = true;
                    for (const type of releases)
                        outside.addEventListener?.(type, endDrag, true);
                });
            }
            for (const ev of [...releases, "blur"])
                tools.listen(inp, ev, endDrag);
            tools.listen(inp, "input", () => {
                const unit = str(curNode.props.unit);
                const readout = formatReadout(inp.value, unit);
                setText(outputEl, readout);
                setAttr(inp, "aria-valuetext", unit ? readout : null);
                tools.setInput(inp.value);
            });
            tools.listen(inp, "change", () => {
                endDrag();
                if (curNode.action)
                    tools.act();
            });
            const update = (n) => {
                if (dragging) {
                    deferredNode = n;
                    setText(labelEl, str(n.props.label));
                    desc.sync(inp, n);
                    return;
                }
                applyNode(n);
            };
            applyNode(node);
            return register({ type: "slider", element: wrap }, { update, reveal: desc.reveal, press: desc.press, dispose() { stopDrag(); desc.dispose(); } });
        }
        case "stepper": {
            const wrap = h("div");
            const cid = tools.id("control");
            const labelEl = h("label", { for: cid, "data-part": "label" });
            const controls = h("div", { "data-part": "controls" });
            const decBtn = h("button", { type: "button", "data-part": "dec" }, "−");
            const inp = h("input", { type: "text", id: cid, role: "spinbutton", inputmode: "decimal", "data-field-control": "true" });
            const incBtn = h("button", { type: "button", "data-part": "inc" }, "+");
            append(controls, decBtn, inp, incBtn);
            append(wrap, labelEl, controls);
            const desc = tools.described(wrap);
            let unitEl = null;
            let curNode = node;
            const { composing, dispose } = bindText(inp, (type, fn) => tools.listen(inp, type, fn), () => tools.setInput(toNumberText(inp.value)), tools.composing, tools.flushDeferred);
            const stepBy = (dir) => {
                if (composing() || isOff(curNode))
                    return;
                const p = curNode.props;
                const rawStep = num(p.step);
                const step = rawStep !== undefined && rawStep > 0 ? rawStep : 1;
                const min = num(p.min);
                const max = num(p.max);
                const current = parseFiniteNumber(valOf(curNode, "value")) ?? parseFiniteNumber(inp.value) ?? min ?? 0;
                if (dir < 0 ? min !== undefined && current <= min : max !== undefined && current >= max)
                    return;
                let next = roundStep(current + dir * step, step);
                if (min !== undefined && next < min)
                    next = min;
                if (max !== undefined && next > max)
                    next = max;
                if (tools.setInput(String(next)) && curNode.action)
                    tools.act();
            };
            tools.listen(decBtn, "click", () => stepBy(-1));
            tools.listen(incBtn, "click", () => stepBy(1));
            tools.listen(inp, "change", () => { if (!composing() && curNode.action)
                tools.act(); });
            tools.listen(inp, "keydown", (ev) => {
                const ke = ev;
                if (ke.isComposing || composing())
                    return;
                if (ke.key === "ArrowUp") {
                    ke.preventDefault?.();
                    stepBy(1);
                }
                else if (ke.key === "ArrowDown") {
                    ke.preventDefault?.();
                    stepBy(-1);
                }
            });
            const disable = (btn, off, focused = getActive(wrap, doc) === btn) => {
                setBool(btn, "disabled", off && !focused);
                setAttr(btn, "aria-disabled", off && focused ? "true" : null);
            };
            for (const btn of [decBtn, incBtn])
                tools.listen(btn, "blur", () => {
                    if (btn.getAttribute("aria-disabled"))
                        disable(btn, true, false);
                });
            const update = (n) => {
                curNode = n;
                const p = n.props;
                const lbl = str(p.label);
                const min = num(p.min);
                const max = num(p.max);
                const off = isOff(n);
                setText(labelEl, lbl);
                setAttrs(decBtn, { "aria-label": lbl ? `Decrease ${lbl}` : "Decrease" });
                setAttrs(incBtn, { "aria-label": lbl ? `Increase ${lbl}` : "Increase" });
                setBool(inp, "disabled", off);
                setAttr(inp, "inputmode", min !== undefined && min >= 0 ? "decimal" : null);
                const rawVal = valOf(n, "value");
                const desired = fmt(rawVal);
                const focused = getActive(wrap, doc) === inp;
                if (!composing() && inp.value !== desired) {
                    const sel = focused ? saveSel(inp) : null;
                    inp.value = desired;
                    if (focused)
                        restoreSel(inp, sel);
                }
                const curNum = parseFiniteNumber(rawVal);
                setAttrs(inp, {
                    "aria-valuemin": min?.toString(), "aria-valuemax": max?.toString(), "aria-valuenow": curNum?.toString(),
                });
                disable(decBtn, off || (min !== undefined && curNum !== undefined && curNum <= min));
                disable(incBtn, off || (max !== undefined && curNum !== undefined && curNum >= max));
                const unit = tools.id("unit");
                unitEl = syncOpt(doc, controls, unitEl, str(p.unit), "span", { id: unit, "data-part": "unit" }, incBtn);
                desc.sync(inp, n, unitEl ? unit : undefined);
            };
            update(node);
            return register({ type: "stepper", element: wrap }, { update, reveal: desc.reveal, press: desc.press, dispose() { dispose(); desc.dispose(); } });
        }
        case "diff": {
            const wrap = h("div");
            const header = h("div", { "data-part": "header" });
            const legend = h("div", { "data-part": "legend" });
            const remLeg = h("span", { "data-diff": "removed" });
            const addLeg = h("span", { "data-diff": "added" });
            append(legend, remLeg, addLeg);
            header.appendChild(legend);
            const body = h("div", { "data-part": "body" });
            append(wrap, header, body);
            let labelEl = null;
            let lastKey = "";
            const update = (n) => {
                const p = n.props;
                const before = str(p.before);
                const after = str(p.after);
                const kind = str(p.kind) === "lines" ? "lines" : "words";
                const lbl = str(p.label);
                setAttr(wrap, "data-kind", kind);
                labelEl = syncOpt(doc, header, labelEl, lbl, "div", { "data-part": "label" }, legend);
                setText(remLeg, str(p.beforeLabel, "Removed"));
                setText(addLeg, str(p.afterLabel, "Added"));
                const key = `${kind}\0${before.length}:${before}\0${after.length}:${after}`;
                if (key === lastKey)
                    return;
                lastKey = key;
                const runs = computeDiffRuns(before, after, kind);
                trimEl(body, 0);
                for (const run of runs) {
                    if (run.kind === "equal") {
                        const sp = h("span", { "data-diff": "equal" }, run.text);
                        body.appendChild(sp);
                    }
                    else if (run.kind === "removed") {
                        body.appendChild(h("del", { "data-diff": "removed" }, run.text));
                    }
                    else {
                        body.appendChild(h("ins", { "data-diff": "added" }, run.text));
                    }
                }
            };
            update(node);
            return register({ type: "diff", element: wrap }, { update });
        }
        case "timeline": {
            const wrap = h("section", { "aria-labelledby": tools.id("title") });
            const titleEl = h("div", { id: tools.id("title"), "data-part": "label" });
            const listEl = h("ol", { "data-part": "list" });
            append(wrap, titleEl, listEl);
            let limitEl = null;
            const update = (n) => {
                const p = n.props;
                setText(titleEl, str(p.label));
                const rawItems = Array.isArray(p.items) ? p.items : [];
                const over = rawItems.length > MAX_TIMELINE_ITEMS;
                setAttr(wrap, "data-limit-exceeded", over ? "true" : null);
                setBool(listEl, "hidden", over);
                if (over) {
                    trimEl(listEl, 0);
                    limitEl = syncOpt(doc, wrap, limitEl, `Exceeds limit (${MAX_TIMELINE_ITEMS} items).`, "p", { "data-part": "limit" });
                    return;
                }
                detach(limitEl);
                limitEl = null;
                let count = 0;
                for (let i = 0; i < rawItems.length; i++) {
                    const item = rawItems[i];
                    if (!item || typeof item !== "object" || Array.isArray(item))
                        continue;
                    const obj = item;
                    const itemLabel = str(obj.label);
                    if (!itemLabel)
                        continue;
                    let li = listEl.children[count];
                    if (!li) {
                        li = h("li");
                        const marker = h("span", { "data-part": "marker", "aria-hidden": "true" });
                        const content = h("div", { "data-part": "content" });
                        const row = h("div", { "data-part": "row" });
                        const lblSpan = h("span", { "data-part": "item-label" });
                        const meta = h("span", { "data-part": "meta" });
                        append(row, lblSpan, meta);
                        content.appendChild(row);
                        append(li, marker, content);
                        listEl.appendChild(li);
                    }
                    const rawStatus = str(obj.status);
                    const status = Object.hasOwn(TIMELINE_STATUS, rawStatus) ? rawStatus : "waiting";
                    setAttr(li, "data-status", status);
                    const content = li.children[1];
                    const row = content.children[0];
                    const lblSpan = row.children[0];
                    const meta = row.children[1];
                    setText(lblSpan, itemLabel);
                    const statusText = Object.hasOwn(TIMELINE_STATUS, rawStatus) ? TIMELINE_STATUS[rawStatus] : "";
                    const timeText = str(obj.time);
                    let stEl = meta.children[0]?.getAttribute("data-part") === "status" ? meta.children[0] : null;
                    let tmEl = (meta.children[1]?.getAttribute("data-part") === "time"
                        ? meta.children[1]
                        : meta.children[0]?.getAttribute("data-part") === "time"
                            ? meta.children[0]
                            : null);
                    stEl = syncOpt(doc, meta, stEl, statusText, "span", { "data-part": "status" }, tmEl);
                    tmEl = syncOpt(doc, meta, tmEl, timeText, "time", { "data-part": "time" });
                    const detailCur = content.children[1]?.getAttribute("data-part") === "detail" ? content.children[1] : null;
                    syncOpt(doc, content, detailCur, str(obj.detail), "p", { "data-part": "detail" });
                    count++;
                }
                trimEl(listEl, count);
            };
            update(node);
            return register({ type: "timeline", element: wrap }, { update });
        }
        case "markdown": {
            const wrap = h("div");
            let lastText = "\0";
            const update = (n) => {
                const next = str(n.props.text);
                if (next === lastText)
                    return;
                lastText = next;
                renderMarkdown(doc, wrap, next);
            };
            update(node);
            return register({ type: "markdown", element: wrap }, { update });
        }
        case "diagram": {
            const fig = h("figure");
            const caption = h("figcaption", { id: tools.id("title") });
            fig.appendChild(caption);
            const svg = addSvg(doc, fig, "svg", { role: "img", "aria-labelledby": tools.id("title"), "data-part": "drawing" });
            let limitEl = null;
            let lastKey = "";
            const update = (n) => {
                const p = n.props;
                const lbl = str(p.label);
                const kind = str(p.kind, "bar");
                const w = Math.trunc(clamp(num(p.width) ?? 320, 40, 1000));
                const hVal = Math.trunc(clamp(num(p.height) ?? 180, 40, 1000));
                const unit = str(p.unit);
                const valuesObj = (p.values && typeof p.values === "object" && !Array.isArray(p.values) ? p.values : {});
                const shapesList = Array.isArray(p.shapes) ? p.shapes : [];
                setText(caption, lbl);
                setAttr(fig, "data-kind", kind);
                if (kind === "shapes" && shapesList.length > MAX_DIAGRAM_SHAPES) {
                    setAttr(fig, "data-limit-exceeded", "true");
                    setBool(svg, "hidden", true);
                    trimEl(svg, 0);
                    limitEl = syncOpt(doc, fig, limitEl, `Exceeds limit (${MAX_DIAGRAM_SHAPES} shapes).`, "p", { "data-part": "limit" });
                    lastKey = "";
                    return;
                }
                if (kind === "bar" && Object.keys(valuesObj).length > MAX_DIAGRAM_BARS) {
                    setAttr(fig, "data-limit-exceeded", "true");
                    setBool(svg, "hidden", true);
                    trimEl(svg, 0);
                    limitEl = syncOpt(doc, fig, limitEl, `Exceeds limit (${MAX_DIAGRAM_BARS} bars).`, "p", { "data-part": "limit" });
                    lastKey = "";
                    return;
                }
                const key = JSON.stringify([kind, w, hVal, unit, valuesObj, shapesList]);
                if (key === lastKey)
                    return;
                lastKey = key;
                const limitMsg = renderDiagramSvg(doc, svg, kind, w, hVal, valuesObj, shapesList, unit);
                if (limitMsg) {
                    setAttr(fig, "data-limit-exceeded", "true");
                    setBool(svg, "hidden", true);
                    trimEl(svg, 0);
                    limitEl = syncOpt(doc, fig, limitEl, limitMsg, "p", { "data-part": "limit" });
                }
                else {
                    setAttr(fig, "data-limit-exceeded", null);
                    setBool(svg, "hidden", false);
                    detach(limitEl);
                    limitEl = null;
                }
            };
            update(node);
            return register({ type: "diagram", element: fig }, { update });
        }
        case "sandbox": {
            const fig = h("figure");
            const caption = h("figcaption");
            fig.appendChild(caption);
            if (!tools.allowSandbox) {
                setAttr(fig, "data-sandbox", "disabled");
                const notice = h("p", { "data-part": "notice" }, "Sandbox is disabled by the host.");
                fig.appendChild(notice);
                const update = (n) => {
                    setText(caption, str(n.props.label));
                };
                update(node);
                return register({ type: "sandbox", element: fig }, { update });
            }
            setAttr(fig, "data-sandbox", "enabled");
            const frame = h("iframe", {
                sandbox: "",
                inert: "",
                referrerpolicy: "no-referrer",
            });
            fig.appendChild(frame);
            const win = doc.defaultView;
            let html = str(node.props.html), last = "", timer = 0, ended = false, watching = false;
            let theme, size;
            const draw = () => {
                timer = 0;
                if (ended)
                    return;
                watch();
                const next = buildSandboxSrcdoc(html, buildSandboxTokenCss(doc, fig));
                if (next === last)
                    return;
                last = next;
                if ("srcdoc" in frame)
                    frame.srcdoc = next;
                else
                    setAttr(frame, "srcdoc", next);
            };
            const watch = () => {
                if (watching || !win || !fig.isConnected)
                    return;
                watching = true;
                size?.disconnect();
                if (typeof win.MutationObserver === "function") {
                    theme = new win.MutationObserver(draw);
                    for (const el of ancestorsOf(fig))
                        theme.observe(el, { attributes: true });
                }
                if (typeof win.matchMedia === "function")
                    tools.listen(win.matchMedia("(prefers-color-scheme: dark)"), "change", draw);
            };
            const update = (n) => {
                const p = n.props;
                const lbl = str(p.label);
                const height = Math.trunc(clamp(num(p.height) ?? 240, 40, 1200));
                setText(caption, lbl);
                setAttrs(frame, { title: lbl || "Sandboxed preview", height: String(height) });
                if (str(p.html) === html)
                    return;
                html = str(p.html);
                if (typeof win?.setTimeout !== "function")
                    draw();
                else
                    timer ||= win.setTimeout(draw, SANDBOX_WAIT_MS);
            };
            update(node);
            if (fig.isConnected === false) {
                queueMicrotask(draw);
                if (typeof win?.ResizeObserver === "function") {
                    size = new win.ResizeObserver(() => { if (fig.isConnected)
                        draw(); });
                    size.observe(fig);
                }
            }
            else
                draw();
            return register({ type: "sandbox", element: fig }, {
                update,
                dispose() {
                    ended = true;
                    if (timer)
                        win.clearTimeout(timer);
                    theme?.disconnect();
                    size?.disconnect();
                },
            });
        }
        default:
            return null;
    }
}
export function renderBuiltIn(node, tools) {
    const instance = renderPrimitive(node, tools);
    if (!instance)
        return null;
    const hooks = hookMap.get(instance);
    return { ...instance, ...hooks, syncRow: hooks.sync };
}
export const mountPrimitive = renderPrimitive;
export function updatePrimitive(instance, node) {
    hookMap.get(instance)?.update(node);
}
export function syncPrimitive(instance) {
    hookMap.get(instance)?.sync?.();
}
export function revealPrimitive(instance) {
    hookMap.get(instance)?.reveal?.();
}
export function pressPrimitive(instance) {
    hookMap.get(instance)?.press?.();
}
export function disposePrimitive(instance) {
    hookMap.get(instance)?.dispose?.();
}
