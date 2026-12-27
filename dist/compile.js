import { isNodeId } from "./events.js";
import { closingBrace, evaluateNode, EXPR_LIMITS, isForbidden, nodeOf, parseCalls, parseData, parseExpr, parseTemplate } from "./expr.js";
import { equal, isRecord, isStateName, OwnedEvent } from "./protocol.js";
export { evaluateExpr, EXPR_LIMITS, parseExpr, parseTemplate } from "./expr.js";
export const COMPILE_LIMITS = Object.freeze({
    maxSource: 1_048_576, maxPending: 65_536, maxNodes: 2_000, maxDepth: 32, maxState: 256, maxPrograms: 500, maxAssets: 64,
});
const words = (text) => new Set(text.split(" "));
const LAYOUT = { stack: "stack", box: "stack", row: "row", grid: "grid" };
const CONTAINERS = words("group card tabs tab disclosure table");
const TEXTS = words("heading text badge notice button markdown");
const LEAVES = words("metric slider stepper field checkbox progress chart diff timeline diagram asset sandbox");
const NEEDS_LABEL = words("metric slider stepper field checkbox disclosure progress table chart timeline diagram asset sandbox");
const SHAPES = words("circle line rect arc label");
const NUMBERS = words("min max step level columns width height maxLength bytes x y x2 y2 r w h from to");
const FLAGS = words("disabled required hidden busy scroll open checked selectable liveAction visible");
const STRINGS = words("label text title subtitle footer caption unit delta detail description placeholder beforeLabel afterLabel before after summary error selected time");
const REFUSED = words("children type style class className ref dangerouslySetInnerHTML innerHTML srcdoc srcDoc");
const INLINE = { b: "**", strong: "**", i: "*", em: "*", code: "`", br: "\n", span: "", u: "", small: "", sub: "", sup: "", mark: "", kbd: "" };
const isKnown = (tag) => Object.hasOwn(LAYOUT, tag) || CONTAINERS.has(tag) || TEXTS.has(tag) || LEAVES.has(tag) || tag === "state";
const MAX_OPS = 256;
const MAX_HTML = 65_536;
const MAX_TYPE = 128;
const MAX_URI = 8192;
const MAX_DIAGNOSTICS = 100;
const MAX_RUNNING = 8;
const MAX_REWRITTEN = 65_536;
const MAX_ROUND = 10_000;
const MAX_DATA_STEPS = 50_000;
const isLetter = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
const isDigit = (c) => c >= 48 && c <= 57;
const isWord = (c) => isLetter(c) || isDigit(c) || c === 95;
const isSpace = (c) => c === 32 || c === 9;
const LF = 10, CR = 13, QUOTE = 34, DOLLAR = 36, AMPERSAND = 38, APOSTROPHE = 39, STAR = 42, MINUS = 45, SLASH = 47, COLON = 58, LESS = 60, EQUALS = 61, MORE = 62, BACKSLASH = 92, TICK = 96, OPEN = 123, PIPE = 124, CLOSE = 125;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: "\u00a0" };
const decode = (text) => text.includes("&") ? text.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, name) => ENTITIES[name]) : text;
const titled = (name) => {
    const text = name.replace(/_+/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2").trim().toLowerCase();
    return text.slice(0, 1).toUpperCase() + text.slice(1);
};
class Step {
    ok;
    #made;
    #shared;
    constructor(ok, made, shared) {
        this.ok = ok;
        this.#made = made;
        this.#shared = shared;
    }
    get events() {
        if (this.#shared) {
            this.#made = clone(this.#made);
            this.#shared = false;
        }
        return this.#made;
    }
}
function clone(value) {
    if (typeof value !== "object" || value === null)
        return value;
    if (Array.isArray(value))
        return value.map(clone);
    const out = {};
    for (const key in value)
        out[key] = clone(value[key]);
    return out;
}
const programRef = (value) => isRecord(value) && typeof value.$state === "string" && value.$state[0] === "=" ? value.$state : undefined;
class Compiler {
    surfaceId;
    options;
    limits;
    live;
    found = [];
    limitsTold = new Set();
    text = "";
    i = 0;
    base = 0;
    consumed = 0;
    lines = [];
    mode = 0;
    indent = 0;
    stopped = false;
    ended = false;
    carry = "";
    from = 0;
    mark = 0;
    inText = false;
    prior = -1;
    before = -1;
    quote = 0;
    depth = 0;
    dollar = false;
    outer = [];
    sure = false;
    equals = false;
    literal = false;
    plain = false;
    until = "";
    purpose = "header";
    header = "";
    jsx = false;
    root;
    stack;
    ghosts = new Map();
    sink;
    table;
    space = "";
    above = "";
    heading = "";
    counter = 0;
    nodes = 0;
    ids = new Set();
    defaults = {};
    scope = Object.create(null);
    derived = new Map();
    programs = new Map();
    readers = new Map();
    changedPrograms = new Map();
    names = 0;
    started = false;
    revision = 0;
    completed = false;
    batch = 1;
    ops = [];
    stale = new Map();
    rewritten = 0;
    firstState;
    longest = 0;
    session;
    unsubscribe;
    schedule;
    scheduled = false;
    pipes = 0;
    plainEvents = false;
    maxOps = MAX_OPS;
    seen;
    queue = [];
    running = new Set();
    assets = 0;
    resolves;
    wake;
    disposed = false;
    constructor(options, { live, assets }) {
        const surfaceId = options.surfaceId ?? "answer";
        if (!isNodeId(surfaceId))
            throw new RangeError("surfaceId needs 1 to 128 letters, digits, '-', '_' or ':'");
        if (options.epoch !== undefined && !isNodeId(options.epoch))
            throw new RangeError("epoch needs 1 to 128 letters, digits, '-', '_' or ':'");
        const limits = { ...COMPILE_LIMITS };
        for (const name of Object.keys(limits)) {
            const value = options.limits?.[name] ?? COMPILE_LIMITS[name];
            if (!Number.isSafeInteger(value) || value < 0)
                throw new RangeError(`limits.${name} must be a whole number of 0 or more`);
            limits[name] = value;
        }
        this.surfaceId = surfaceId;
        this.options = options;
        this.limits = limits;
        this.live = live;
        this.resolves = assets && !!options.onResolveAsset;
        this.root = { tag: "", draft: { id: surfaceId, type: "", children: [] }, sent: undefined, batch: 0, kind: "container", at: 0 };
        this.stack = [this.root];
        this.ids.add(surfaceId);
    }
    write(chunk) {
        if (this.ended || this.stopped)
            return new Step(false, NO_EVENTS, false);
        let text = typeof chunk === "string" ? chunk : String(chunk);
        const room = this.limits.maxSource - this.consumed, over = text.length > room;
        if (over)
            text = text.slice(0, room);
        for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
            this.lines.push(this.consumed + at);
        this.consumed += text.length;
        this.longest += text.length;
        this.feed(text, false);
        if (over && !this.stopped) {
            this.tell("max_source", this.consumed, `The text is longer than ${this.limits.maxSource} characters. The rest is left out.`);
            this.stopped = true;
        }
        return this.flush(!this.stopped);
    }
    end() {
        if (this.ended)
            return new Step(false, NO_EVENTS, false);
        if (!this.stopped) {
            this.feed("", true);
            this.finishToken();
        }
        this.ended = true;
        this.closeText();
        while (this.stack.length > 1)
            this.pop();
        const told = new Set();
        for (const { reads, at } of this.programs.values())
            for (const name of reads) {
                if (name in this.scope || this.derived.has(name) || told.has(name))
                    continue;
                told.add(name);
                this.tell("unknown_state", at, `An expression reads "${name}", and no state declares it. Add <state ${name}={…} />.`);
            }
        return this.flush(true, true);
    }
    diagnostics() { return Object.freeze([...this.found]); }
    dispose() {
        this.disposed = this.ended = true;
        this.stop();
        this.queue.length = 0;
        const running = [...this.running];
        this.running.clear();
        for (const { controller, timer } of running) {
            clearTimeout(timer);
            controller.abort();
        }
        this.wake?.();
    }
    document() {
        const children = this.root.draft.children.map((draft) => this.settled(draft));
        return { children, ...(this.names ? { state: clone(this.defaults) } : {}) };
    }
    feed(chunk, final) {
        this.text = this.text ? this.text + chunk : chunk;
        let more = true;
        while (more && !this.stopped && this.i < this.text.length) {
            switch (this.mode) {
                case 0:
                    more = this.readBlock(final);
                    break;
                case 1:
                    more = this.readText(final);
                    break;
                case 2:
                    more = this.readTag();
                    break;
                case 3:
                    more = this.readLine();
                    break;
                case 4:
                    more = this.readFence(final);
                    break;
                case 5:
                    more = this.readRaw(final);
                    break;
                case 6:
                    more = this.readExpression();
                    break;
                case 7:
                    more = this.readSkip();
                    break;
            }
        }
        if ((this.mode === 2 || this.mode === 3 || this.mode === 6) && this.mark < this.here)
            this.keep();
        if (this.i)
            this.before = this.text.charCodeAt(this.i - 1);
        this.base += this.i;
        this.text = this.stopped ? "" : this.text.slice(this.i);
        this.i = 0;
    }
    tell(code, at, message) {
        if (this.found.length >= MAX_DIAGNOSTICS)
            return;
        let low = 0, high = this.lines.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (this.lines[middle] < at)
                low = middle + 1;
            else
                high = middle;
        }
        const diagnostic = Object.freeze({ code, at, line: low + 1, message });
        this.found.push(diagnostic);
        try {
            this.options.onDiagnostic?.(diagnostic);
        }
        catch { }
    }
    tellLimit(code, at, message) {
        if (this.limitsTold.has(code))
            return;
        this.limitsTold.add(code);
        this.tell(code, at, message);
    }
    get here() { return this.base + this.i; }
    token(mode, inText = false) {
        this.mode = mode;
        this.carry = "";
        this.from = this.mark = this.here;
        this.prior = this.i > 0 ? this.text.charCodeAt(this.i - 1) : this.before;
        this.inText = inText;
        this.quote = this.depth = 0;
        this.dollar = false;
        this.outer = [];
        this.sure = this.equals = false;
    }
    taken(to) { return this.carry + this.text.slice(Math.max(this.mark - this.base, 0), to); }
    keep() {
        this.carry = this.taken(this.text.length);
        this.i = this.text.length;
        this.mark = this.here;
        return false;
    }
    get pending() { return this.here - this.from; }
    rewind() {
        if (this.from < this.base) {
            this.text = this.taken(this.text.length);
            this.base = this.from;
            this.before = this.prior;
        }
        this.i = this.from - this.base;
        this.carry = "";
    }
    readBlock(final) {
        const { text } = this, end = text.length;
        for (; this.i < end; this.i++) {
            const c = text.charCodeAt(this.i);
            if (c === 32)
                this.indent++;
            else if (c === 9)
                this.indent += 4 - this.indent % 4;
            else if (c !== CR)
                break;
        }
        if (this.i >= end)
            return true;
        const c = text.charCodeAt(this.i), at = this.i;
        if (c === LF) {
            this.i++;
            this.indent = 0;
            this.blankLine();
            return true;
        }
        const has = (n) => final || end - at >= n || text.indexOf("\n", at) >= 0;
        const { literal, plain } = this;
        if (!literal) {
            if (c === LESS) {
                if (!has(4))
                    return false;
                if (text.startsWith("<!--", at))
                    return this.raw("-->", 4);
                if (isLetter(text.charCodeAt(at + 1)) || (text.charCodeAt(at + 1) === SLASH && isLetter(text.charCodeAt(at + 2)))) {
                    this.token(2);
                    return true;
                }
            }
            else if (c === OPEN) {
                if (!has(3))
                    return false;
                if (text.startsWith("{/*", at))
                    return this.raw("*/}", 3);
            }
            else if (c === 35) {
                let level = 1;
                while (level < 7 && text.charCodeAt(at + level) === 35)
                    level++;
                if (!has(level + 1))
                    return false;
                const next = text.charCodeAt(at + level);
                if (level < 7 && isSpace(next)) {
                    this.closeText();
                    this.leaveLeaf();
                    this.i = at + level;
                    this.openBlock("heading", { type: "heading", level });
                    return true;
                }
            }
            else if (c === TICK || c === 126) {
                if (!has(3))
                    return false;
                let size = 1;
                while (text.charCodeAt(at + size) === c)
                    size++;
                if (!final && at + size >= end && size < 16)
                    return false;
                if (size >= 3) {
                    this.closeText();
                    this.leaveLeaf();
                    this.openBlock("fence", { type: "markdown" });
                    const { sink } = this;
                    if (sink) {
                        sink.fence = c;
                        sink.fenceSize = size;
                    }
                    this.mode = 4;
                    return true;
                }
            }
            else if (c === PIPE && !plain) {
                if (!this.table) {
                    this.closeText();
                    this.leaveLeaf();
                }
                this.purpose = this.table ? "row" : "header";
                this.token(3);
                return true;
            }
            else if (c === COLON) {
                if (!has(3))
                    return false;
                if (text.startsWith(":::", at) && !plain) {
                    this.closeText();
                    this.purpose = "directive";
                    this.token(3);
                    return true;
                }
            }
        }
        this.plain = false;
        this.closeTable();
        let list = false;
        if (c === MINUS || c === STAR || c === 43) {
            if (!has(2))
                return false;
            list = isSpace(text.charCodeAt(at + 1));
        }
        else if (isDigit(c)) {
            let size = 1;
            while (size < 10 && isDigit(text.charCodeAt(at + size)))
                size++;
            if (!has(size + 2))
                return false;
            const mark = text.charCodeAt(at + size);
            list = (mark === 46 || mark === 41) && isSpace(text.charCodeAt(at + size + 1));
        }
        this.continueProse(list);
        return true;
    }
    blankLine() {
        this.closeTable();
        this.plain = false;
        const { sink } = this;
        if (!sink)
            return;
        if (sink.block === "list")
            sink.gap = true;
        else if (sink.block)
            this.closeText();
    }
    continueProse(list) {
        let { sink } = this;
        if (sink?.gap && !list && this.indent <= sink.indent)
            this.closeText();
        sink = this.sink;
        if (sink) {
            const hard = !sink.gap && this.space.length > 1 && !this.space.includes("\t") ? "  " : "";
            this.space = `${hard}${sink.gap ? "\n\n" : "\n"}${sink.block === "list" ? " ".repeat(Math.min(Math.max(this.indent - sink.indent, 0), 64)) : ""}`;
            sink.gap = false;
            if (list)
                sink.block = "list";
        }
        else {
            this.leaveLeaf();
            this.openBlock(list ? "list" : "paragraph", { type: "markdown" });
        }
        this.mode = 1;
    }
    readText(final) {
        const { text, sink } = this, end = text.length;
        if (!sink) {
            this.mode = 0;
            return true;
        }
        let from = this.i, at = from;
        if (this.literal) {
            this.literal = false;
            at++;
        }
        for (; at < end; at++) {
            const c = text.charCodeAt(at);
            if (c > 96 && c !== OPEN) {
                if (sink.start)
                    this.startLine(sink);
                continue;
            }
            if (c === LF) {
                this.put(text.slice(from, at));
                this.i = at + 1;
                sink.code = false;
                this.indent = 0;
                if (sink.block === "heading") {
                    this.closeText();
                    this.mode = 0;
                }
                else if (sink.block)
                    this.mode = 0;
                else if (sink.markdown) {
                    this.above += `${this.space.replace(/[ \t]+$/, "")}\n`;
                    this.space = "";
                    sink.start = true;
                }
                else
                    this.space = " ";
                return true;
            }
            if (c === 32 || c === 9 || c === CR) {
                if (sink.start) {
                    this.indent++;
                    from = at + 1;
                    continue;
                }
                if (c === 32 && at === from && (sink.empty || this.space || this.above)) {
                    if (!sink.empty)
                        this.space += " ";
                    from = at + 1;
                    continue;
                }
                const next = at + 1 < end ? text.charCodeAt(at + 1) : 32;
                if (c === 32 && next !== 32 && next !== 9 && next !== CR && next !== LF && next !== LESS && next !== OPEN && next !== DOLLAR && next !== AMPERSAND && next !== BACKSLASH && !(sink.block === "heading" && (next === STAR || next === TICK)))
                    continue;
                this.put(text.slice(from, at));
                this.space += c === CR ? "" : text[at];
                from = at + 1;
                continue;
            }
            if (sink.start) {
                if (c === TICK) {
                    if (end - at < 3 && !final) {
                        this.i = at;
                        return false;
                    }
                    if (text.startsWith("```", at)) {
                        sink.fenced = !sink.fenced;
                        this.startLine(sink);
                        at += 2;
                        continue;
                    }
                }
                this.startLine(sink);
            }
            if (sink.fenced)
                continue;
            if (c === TICK) {
                if (sink.markdown || sink.block)
                    sink.code = !sink.code;
                if (sink.block === "heading") {
                    this.put(text.slice(from, at));
                    from = at + 1;
                }
                continue;
            }
            if (sink.code)
                continue;
            if (c === AMPERSAND && !sink.markdown) {
                const part = text.slice(at + 1, at + 7), semi = part.indexOf(";");
                if (semi < 0 && part.length < 6 && !final && !part.includes("\n")) {
                    this.put(text.slice(from, at));
                    this.i = at;
                    return false;
                }
                const name = part.slice(0, Math.max(semi, 0));
                if (Object.hasOwn(ENTITIES, name)) {
                    this.put(text.slice(from, at) + ENTITIES[name]);
                    at += semi + 1;
                    from = at + 1;
                }
                continue;
            }
            if (c === STAR && sink.block === "heading") {
                if (at + 1 >= end && !final) {
                    this.put(text.slice(from, at));
                    this.i = at;
                    return false;
                }
                if (text.charCodeAt(at + 1) !== STAR)
                    continue;
                this.put(text.slice(from, at));
                from = ++at + 1;
                continue;
            }
            if (c !== LESS && c !== DOLLAR && c !== BACKSLASH && c !== OPEN)
                continue;
            if (end - at < (c === LESS ? 4 : c === OPEN ? 3 : 2) && !final && text.indexOf("\n", at) < 0 && !(c === LESS && this.isShortTag(at))) {
                this.put(text.slice(from, at));
                this.i = at;
                return false;
            }
            const next = text.charCodeAt(at + 1);
            if (c === BACKSLASH) {
                if (next !== LESS && next !== DOLLAR && next !== OPEN) {
                    if (next === TICK || next === BACKSLASH)
                        at++;
                    continue;
                }
                this.put(text.slice(from, at));
                from = ++at;
                continue;
            }
            if (c === LESS) {
                if (text.startsWith("<!--", at)) {
                    this.put(text.slice(from, at));
                    this.i = at;
                    return this.raw("-->", 4);
                }
                if (!isLetter(next) && !(next === SLASH && isLetter(text.charCodeAt(at + 2))))
                    continue;
                this.put(text.slice(from, at));
                this.i = at;
                this.token(2, true);
                return true;
            }
            if (c === OPEN && text.startsWith("{/*", at)) {
                this.put(text.slice(from, at));
                this.i = at;
                return this.raw("*/}", 3);
            }
            if (c === DOLLAR ? next !== OPEN : sink.markdown)
                continue;
            this.put(text.slice(from, at));
            this.i = at;
            this.token(6);
            this.jsx = c === OPEN;
            this.i += c === DOLLAR ? 2 : 1;
            return true;
        }
        this.put(text.slice(from, at));
        this.i = at;
        return true;
    }
    isShortTag(at) {
        const next = this.text.charCodeAt(at + 1);
        return isLetter(next) || (next === SLASH && isLetter(this.text.charCodeAt(at + 2)));
    }
    startLine(sink) {
        if (sink.indent < 0)
            sink.indent = this.indent;
        this.space += " ".repeat(Math.min(Math.max(this.indent - sink.indent, 0), 64));
        sink.start = false;
    }
    quoted(c, escapes) {
        const { dollar } = this;
        this.dollar = false;
        if (this.quote < 0)
            this.quote = -this.quote;
        else if (c === BACKSLASH && escapes)
            this.quote = -this.quote;
        else if (c === this.quote)
            this.quote = 0;
        else if (this.quote === TICK) {
            if (c === OPEN && dollar) {
                this.outer.push(this.depth);
                this.depth = 1;
                this.quote = 0;
            }
            else
                this.dollar = c === DOLLAR;
        }
    }
    closeBrace() {
        if (--this.depth || !this.outer.length)
            return;
        this.depth = this.outer.pop();
        this.quote = TICK;
    }
    readTag() {
        const { text } = this, end = text.length;
        for (; this.i < end; this.i++) {
            const c = text.charCodeAt(this.i);
            if (this.quote)
                this.quoted(c, this.depth > 0);
            else if (c === QUOTE || c === APOSTROPHE || (c === TICK && this.depth)) {
                if (!this.sure && !this.equals)
                    return this.notTag();
                this.quote = c;
                this.sure = true;
            }
            else if (c === OPEN) {
                this.depth++;
                this.sure = true;
            }
            else if (this.depth) {
                if (c === CLOSE)
                    this.closeBrace();
            }
            else if (c === MORE) {
                this.i++;
                this.handle(this.taken(this.i), this.from);
                return true;
            }
            else if (!this.sure) {
                if (this.pending > 0 && !isWord(c) && !isSpace(c) && c !== LF && c !== CR && c !== MINUS && c !== SLASH && c !== COLON && c !== EQUALS && !(this.equals && c !== LESS))
                    return this.notTag();
                if (c === EQUALS)
                    this.equals = true;
                else if (c === LF && this.equals)
                    this.equals = false;
            }
            else if (c === LESS) {
                this.handle(`${this.taken(this.i)}>`, this.from, true);
                return true;
            }
            if (this.pending > this.limits.maxPending) {
                this.tell("max_pending", this.from, `A tag is longer than ${this.limits.maxPending} characters. It is left out.`);
                this.carry = "";
                this.mode = 7;
                return true;
            }
        }
        return this.keep();
    }
    notTag() {
        this.rewind();
        this.literal = true;
        this.mode = this.inText ? 1 : 0;
        return true;
    }
    readSkip() {
        const at = this.text.indexOf(">", this.i);
        this.i = at < 0 ? this.text.length : at + 1;
        if (at >= 0)
            this.resume();
        return true;
    }
    resume() {
        if (this.sink)
            this.mode = this.sink.block === "fence" ? 4 : 1;
        else {
            this.mode = 0;
            this.indent = 0;
        }
    }
    raw(until, skip) {
        this.i += skip;
        this.until = until;
        this.mode = 5;
        return true;
    }
    readRaw(final) {
        const { text, until } = this, frame = this.stack[this.stack.length - 1], html = until === "</sandbox>";
        let at = text.indexOf(until[0], this.i);
        for (; at >= 0; at = text.indexOf(until[0], at + 1)) {
            const part = text.slice(at, at + until.length);
            if (part.toLowerCase() === until) {
                if (html)
                    this.addHtml(frame, text.slice(this.i, at));
                this.i = at + until.length;
                if (html)
                    this.pop();
                this.resume();
                return true;
            }
            if (!final && part.length < until.length && until.startsWith(part.toLowerCase()))
                break;
        }
        const to = at < 0 || final ? text.length : at;
        if (html)
            this.addHtml(frame, text.slice(this.i, to));
        this.i = to;
        return at < 0 || final;
    }
    addHtml(frame, part) {
        const now = frame.draft.html, text = now ? part : part.trimStart();
        if (!text)
            return;
        if (now.length + text.length > MAX_HTML)
            return this.tellLimit("max_pending", this.here, `The content of a sandbox is longer than ${MAX_HTML} characters. The rest is left out.`);
        this.append(frame, "html", text);
    }
    readExpression() {
        const { text } = this, end = text.length;
        for (; this.i < end; this.i++) {
            const c = text.charCodeAt(this.i);
            if (c === LF || this.pending > EXPR_LIMITS.maxLength + 2) {
                const raw = this.taken(this.i);
                this.mode = 1;
                this.put(raw);
                return true;
            }
            if (this.quote)
                this.quoted(c, true);
            else if (c === QUOTE || c === APOSTROPHE || c === TICK)
                this.quote = c;
            else if (c === OPEN)
                this.depth++;
            else if (c === CLOSE && this.depth)
                this.closeBrace();
            else if (c === CLOSE) {
                this.i++;
                const raw = this.taken(this.i), at = this.from, skip = this.jsx ? 1 : 2;
                this.mode = 1;
                const read = parseExpr(raw.slice(skip, -1));
                if (!read.ok) {
                    this.tell(read.code, at + skip + read.at, read.message);
                    this.put(raw);
                }
                else if (this.jsx && !read.expr.reads.every((name) => name in this.scope || this.derived.has(name)))
                    this.put(raw);
                else
                    this.putExpression(read, at);
                return true;
            }
        }
        return this.keep();
    }
    readLine() {
        const at = this.text.indexOf("\n", this.i);
        this.i = at < 0 ? this.text.length : at;
        if (this.pending > this.limits.maxPending) {
            this.tell("max_pending", this.from, `A line is longer than ${this.limits.maxPending} characters. It is left out.`);
            return this.raw("\n", 0);
        }
        if (at < 0)
            return this.keep();
        const line = this.taken(at);
        this.i = at + 1;
        this.useLine(line);
        return true;
    }
    useLine(line) {
        const text = line.trim();
        this.indent = 0;
        this.mode = 0;
        if (this.purpose === "header") {
            this.header = line;
            this.purpose = "rule";
            this.mode = 3;
            this.carry = `${line}\n`;
            this.mark = this.here;
            return;
        }
        if (this.purpose === "rule") {
            const rule = line.slice(this.header.length + 1), aligns = readRule(rule);
            if (aligns)
                return this.openTable(cellsOf(this.header), aligns);
            this.rewind();
            this.plain = true;
            return;
        }
        if (this.purpose === "row") {
            if (this.table)
                this.addRow(this.table, cellsOf(text));
            return;
        }
        if (this.purpose === "directive") {
            if (text.slice(3).trim() === "state") {
                this.purpose = "state";
                this.token(3);
                return;
            }
            if (text === ":::")
                return;
            this.rewind();
            this.plain = true;
            return;
        }
        if (text === ":::")
            return;
        if (text)
            this.stateLine(text, this.from);
        this.token(3);
    }
    stateLine(line, at) {
        const colon = line.search(/[:=]/), name = colon < 0 ? "" : line.slice(0, colon).trim(), value = colon < 0 ? "" : line.slice(colon + 1).trim().replace(/,$/, "");
        if (!name)
            return this.tell("bad_attribute", at, `A line of state needs "name: value".`);
        const read = value.includes("${") && !/^["'`{[]/.test(value) ? parseTemplate(value) : parseData(value), { node, reads } = read.ok ? { node: nodeOf(read.expr), reads: read.expr.reads } : NOTHING;
        if (!read.ok || (node[0] === "name" && !(node[1] in this.scope) && !this.derived.has(node[1])))
            this.declare(name, { node: ["value", value], reads: NO_NAMES }, at);
        else
            this.declare(name, { node, reads }, at);
    }
    openTable(header, aligns) {
        const columns = header.map((label, i) => ({ key: `c${i + 1}`, label: plainText(label), ...(aligns[i] === "end" ? { align: "end" } : {}) }));
        const frame = this.insert({ type: "table", label: plainText(this.heading) || "Table", columns, children: [] }, "table", "container", this.from);
        if (!frame)
            return;
        this.stack.pop();
        this.table = { frame, keys: columns.map(({ key }) => key) };
    }
    addRow({ frame, keys }, cells) {
        const at = this.from, values = {};
        keys.forEach((key, i) => {
            const text = plainText(cells[i] ?? ""), read = text.includes("${") ? parseTemplate(text) : undefined;
            values[key] = read?.ok ? this.bind({ node: nodeOf(read.expr), reads: read.expr.reads }, at) ?? "" : text;
        });
        this.insert({ type: "row", cells: values }, "row", "leaf", at, frame);
    }
    closeTable() { this.table = undefined; }
    readFence(final) {
        const { text } = this, sink = this.sink;
        if (!sink) {
            this.mode = 0;
            return true;
        }
        if (sink.start) {
            while (this.i < text.length && text.charCodeAt(this.i) === 32) {
                this.indent++;
                this.i++;
            }
            if (this.i >= text.length)
                return true;
            if (text.charCodeAt(this.i) === sink.fence) {
                let size = 1;
                while (text.charCodeAt(this.i + size) === sink.fence)
                    size++;
                if (!final && this.i + size >= text.length && size < 16)
                    return false;
                const next = text.charCodeAt(this.i + size);
                if (size >= sink.fenceSize && (this.i + size >= text.length || next === LF || next === CR || isSpace(next))) {
                    this.put(`${this.space}${text.slice(this.i, this.i + size)}`, true);
                    this.i += size;
                    this.closeText();
                    this.mode = 0;
                    this.indent = 0;
                    return true;
                }
            }
            if (text.charCodeAt(this.i) !== LF)
                this.space += " ".repeat(Math.max(this.indent - sink.indent, 0));
            sink.start = false;
        }
        const at = text.indexOf("\n", this.i), to = at < 0 ? text.length : at, part = text.slice(this.i, to).replace("\r", "");
        if (part) {
            this.put(this.space + part, true);
        }
        this.i = to;
        if (at >= 0) {
            this.i++;
            this.space += "\n";
            this.indent = 0;
            sink.start = true;
        }
        return true;
    }
    openBlock(block, props) {
        const frame = this.insert({ ...props, text: "" }, props.type, "text", this.here);
        this.mode = 1;
        this.takeSpace();
        if (!frame)
            return;
        if (block === "heading")
            this.heading = "";
        this.stack.pop();
        this.sink = this.sinkOf(frame, "text", props.type === "markdown", block);
        this.sink.indent = this.indent;
    }
    sinkOf(frame, prop, markdown, block) {
        return { frame, prop, markdown, block, indent: -1, empty: !frame.draft[prop], code: false, start: false, fenced: false, gap: false, fence: 0, fenceSize: 0, program: undefined };
    }
    closeText() {
        this.sink = undefined;
        this.takeSpace();
    }
    takeSpace() {
        const waiting = this.above + this.space;
        this.above = this.space = "";
        return waiting;
    }
    put(text, exact = false) {
        const { sink } = this;
        if (!text || !sink)
            return;
        const space = this.takeSpace(), whole = exact || sink.empty || !space ? text : (sink.markdown ? space : " ") + text;
        sink.empty = false;
        this.append(sink.frame, sink.prop, whole, sink);
        if (sink.block === "heading" && this.heading.length < 120)
            this.heading = (this.heading + whole).slice(0, EXPR_LIMITS.maxText);
    }
    append(frame, prop, text, sink) {
        const { draft } = frame, program = sink?.program;
        if (program) {
            const parts = program.parts, last = parts[parts.length - 1];
            if (typeof last === "string")
                parts[parts.length - 1] = last + text;
            else
                parts.push(text);
            program.value = `${program.value}${text}`;
            if (this.live)
                return void this.changedPrograms.set(program.name, program.value);
        }
        else
            draft[prop] = `${draft[prop] ?? ""}${text}`;
        this.grow(frame, prop, text);
    }
    grow(frame, prop, text) {
        const sent = this.sentOf(frame), last = this.ops[this.ops.length - 1];
        if (sent)
            sent[prop] = `${sent[prop] ?? ""}${text}`;
        else if (last?.op === "append" && last.nodeId === frame.draft.id && (last.prop ?? "text") === prop)
            last.text += text;
        else
            this.ops.push(prop === "text" ? { op: "append", nodeId: frame.draft.id, text } : { op: "append", nodeId: frame.draft.id, prop, text });
    }
    sentOf(frame) { return frame.batch === this.batch ? frame.sent : undefined; }
    putExpression({ expr }, at) {
        const { sink } = this, read = { node: nodeOf(expr), reads: expr.reads };
        if (!sink)
            return;
        if (!read.reads.length) {
            const result = evaluateNode(["join", [read.node]], this.scope, EXPR_LIMITS.maxSteps);
            if (result.ok)
                this.put(result.value);
            else
                this.tell(result.code === "missing" ? "type" : result.code, at, "The expression has no result.");
            return;
        }
        if (!this.countExpression(at))
            return;
        const { draft } = sink.frame;
        if (!sink.program) {
            const text = draft[sink.prop] ?? "", program = this.program({ node: ["value", null], reads: NO_NAMES }, at, undefined, [text]);
            program.targets.push([draft, sink.prop]);
            sink.program = program;
            const ref = { $state: program.name };
            draft[sink.prop] = ref;
            if (this.live)
                this.assign(sink.frame, sink.prop, ref);
        }
        const space = this.takeSpace();
        if (space && !sink.empty)
            this.append(sink.frame, sink.prop, sink.markdown ? space : " ", sink);
        sink.empty = false;
        const program = sink.program, value = this.textOf(read, program);
        program.parts.push(read);
        this.watch(program, read.reads);
        program.value = `${program.value}${value}`;
        if (this.live)
            this.changedPrograms.set(program.name, program.value);
        else {
            if (value)
                this.grow(sink.frame, sink.prop, value);
            this.tell("static_expression", at, "The expression became the value that it has now. Compile in the page to keep it alive.");
        }
    }
    assign(frame, prop, value) {
        const sent = frame.batch === this.batch ? frame.sent : undefined;
        if (sent) {
            if (value === undefined)
                delete sent[prop];
            else
                sent[prop] = clone(value);
        }
        else
            this.ops.push(value === undefined ? { op: "set", nodeId: frame.draft.id, unset: [prop] } : { op: "set", nodeId: frame.draft.id, props: { [prop]: clone(value) } });
    }
    handle(raw, at, unclosed = false) {
        let size = raw.charCodeAt(1) === SLASH ? 2 : 1;
        const closing = size === 2, first = size;
        while (isWord(raw.charCodeAt(size)) || raw.charCodeAt(size) === MINUS)
            size++;
        const name = raw.slice(first, size), next = raw.charCodeAt(size), lower = name.toLowerCase(), tag = isKnown(lower) || Object.hasOwn(INLINE, lower) ? lower : name;
        const isTag = isSpace(next) || next === LF || next === CR || next === MORE || next === SLASH;
        if (!isTag || (this.inText && isWord(this.prior) && !isKnown(tag) && !Object.hasOwn(INLINE, tag) && !this.stack.some((frame) => frame.tag === tag) && !(closing && this.waiting(tag))))
            return void this.notTag();
        if (unclosed)
            this.tell("unclosed_tag", at, `The tag has no ">" before the next one. It was read as if it had one.`);
        this.carry = "";
        if (Object.hasOwn(INLINE, tag) && !this.stack.some((frame) => frame.tag === tag)) {
            const rest = raw.slice(size, -1).replace(/\/$/, "").trim();
            if (rest)
                this.tell("unknown_attribute", at + size, `<${tag}> takes no attributes, so "${rest.slice(0, 40)}" is left out. Write \\< for a "<" in prose.`);
            return this.inline(INLINE[tag]);
        }
        if (closing)
            this.close(tag, at);
        else {
            const self = raw.charCodeAt(raw.length - 2) === SLASH;
            this.open(tag, raw.slice(size, self ? -2 : -1), at + size, self, at);
        }
    }
    inline(mark) {
        if (!this.sink || !this.inText)
            this.continueProse(false);
        const { sink } = this;
        if (!sink)
            return;
        if (mark === "\n") {
            this.takeSpace();
            this.space = sink.markdown ? "  \n" : " ";
        }
        else if (sink.markdown && mark)
            this.put(mark);
        this.mode = 1;
    }
    open(tag, source, sourceAt, self, at) {
        const top = this.stack[this.stack.length - 1];
        if (tag === "script" || tag === "style") {
            this.tell("dropped_element", at, `<${tag}> and its content are left out. Nothing in the text can run or style the page.`);
            if (self)
                this.resume();
            else
                this.raw(`</${tag}>`, 0);
            return;
        }
        if (tag === "state") {
            for (const attribute of this.attributes(source, sourceAt))
                this.declareAttribute(attribute);
            if (!self)
                skip(top, tag);
            this.resume();
            return;
        }
        if (top.shapes && SHAPES.has(tag)) {
            this.addShape(top, tag, source, sourceAt);
            if (!self)
                skip(top, tag);
            this.resume();
            return;
        }
        if (tag.length > MAX_TYPE || (top.kind === "text" && !isKnown(tag))) {
            this.tell("dropped_element", at, tag.length > MAX_TYPE ? `The name <${tag.slice(0, 40)}…> is longer than ${MAX_TYPE} characters. The text inside stays.` : `<${tag}> cannot stand inside <${top.tag}>. Its text stays.`);
            if (!self)
                skip(top, tag);
            this.resume();
            return;
        }
        if (top.kind === "text") {
            this.tell("unclosed_tag", top.at, `<${top.tag}> has no closing tag before <${tag}>. It ends there.`);
            this.pop();
        }
        this.closeText();
        this.closeTable();
        this.leaveLeaf();
        this.element(tag, this.attributes(source, sourceAt), self, at);
    }
    leaveLeaf() {
        if (this.stack[this.stack.length - 1].kind === "leaf")
            this.pop();
    }
    waiting(tag) {
        return [this.stack[this.stack.length - 1].skipped, this.ghosts].find((map) => map?.get(tag));
    }
    close(tag, at) {
        const { stack } = this;
        let depth = stack.length - 1;
        while (depth > 0 && stack[depth].tag !== tag)
            depth--;
        const waiting = this.waiting(tag);
        if (waiting) {
            waiting.set(tag, waiting.get(tag) - 1);
            if (waiting === this.ghosts && this.sink?.block)
                this.closeText();
            return this.resume();
        }
        if (depth <= 0) {
            this.tell("unexpected_close", at, `</${tag.slice(0, 40)}> closes nothing.`);
            this.resume();
            return;
        }
        this.closeText();
        this.closeTable();
        while (stack.length - 1 > depth) {
            const { tag: open, at: from, kind } = stack[stack.length - 1];
            if (kind !== "leaf")
                this.tell("unclosed_tag", from, `<${open}> has no closing tag before </${tag}>. It ends there.`);
            this.pop();
        }
        this.pop();
        this.resume();
    }
    pop() {
        const frame = this.stack.pop();
        this.closeText();
        this.closeTable();
        this.showShapes(frame);
        if (frame.draft.type === "asset")
            this.resolveAsset(frame);
    }
    attributes(source, at) {
        const found = [], end = source.length;
        let i = 0, unclosed = false;
        while (i < end) {
            const c = source.charCodeAt(i);
            if (!isWord(c) || isDigit(c)) {
                if (!isSpace(c) && c !== LF && c !== CR && c !== SLASH) {
                    const from = i;
                    if (c === OPEN && !unclosed) {
                        const close = closingBrace(source, i + 1);
                        unclosed = close < 0;
                        i = Math.max(close, i);
                    }
                    while (i < end && !isSpace(source.charCodeAt(i)) && source.charCodeAt(i) !== LF)
                        i++;
                    this.tell("bad_attribute", at + from, `"${source.slice(from, Math.min(i, from + 40))}" is no attribute. Write name="text" or name={value}.`);
                }
                else
                    i++;
                continue;
            }
            const from = i;
            while (i < end && (isWord(source.charCodeAt(i)) || source.charCodeAt(i) === MINUS || source.charCodeAt(i) === COLON))
                i++;
            const name = source.slice(from, i);
            let next = i;
            while (next < end && (isSpace(source.charCodeAt(next)) || source.charCodeAt(next) === LF))
                next++;
            if (source.charCodeAt(next) !== EQUALS) {
                found.push({ name, at: at + from, value: true, kind: "flag" });
                continue;
            }
            i = next + 1;
            while (i < end && (isSpace(source.charCodeAt(i)) || source.charCodeAt(i) === LF))
                i++;
            const quote = source.charCodeAt(i);
            if (quote === QUOTE || quote === APOSTROPHE) {
                const close = source.indexOf(source[i], i + 1), to = close < 0 ? end : close;
                found.push({ name, at: at + from, value: decode(source.slice(i + 1, to)), kind: "text" });
                i = to + 1;
            }
            else if (quote === OPEN) {
                const close = closingBrace(source, i + 1), to = close < 0 ? end : close;
                found.push({ name, at: at + i + 1, value: source.slice(i + 1, to), kind: "data" });
                i = to + 1;
            }
            else {
                const start = i;
                while (i < end && !isSpace(source.charCodeAt(i)) && source.charCodeAt(i) !== LF)
                    i++;
                found.push({ name, at: at + from, value: source.slice(start, i), kind: "text" });
            }
        }
        return found;
    }
    read({ kind, value, at }) {
        if (value === true)
            return { node: ["value", true], reads: NO_NAMES };
        if (kind === "text" && !value.includes("${"))
            return { node: ["value", value], reads: NO_NAMES };
        const read = kind === "text" ? parseTemplate(value) : parseData(value);
        if (read.ok)
            return { node: nodeOf(read.expr), reads: read.expr.reads };
        this.tell(read.code, at + read.at, read.message);
        return undefined;
    }
    fixed({ node, reads }, at) {
        if (node[0] === "value")
            return node[1];
        const result = evaluateNode(node, reads.length ? this.scope : {}, MAX_DATA_STEPS);
        if (result.ok)
            return result.value;
        this.tell(result.code === "missing" ? "bad_attribute" : result.code, at, "The value cannot be calculated here.");
        return undefined;
    }
    bind(read, at) {
        const { node, reads } = read;
        if (!reads.length)
            return this.fixed(read, at);
        if (node[0] === "name") {
            const derived = this.derived.get(node[1]);
            if (derived)
                return this.reference(derived);
            if (Object.hasOwn(this.defaults, node[1]))
                return { $state: node[1] };
        }
        if (node[0] === "map") {
            const out = {};
            for (const [key, inner] of node[1]) {
                const names = new Set();
                namesOf(inner, names);
                const value = inner[0] === "map" && names.size ? this.reference(this.program({ node: inner, reads: [...names] }, at)) : this.bind({ node: inner, reads: [...names] }, at);
                if (value !== undefined)
                    out[key] = value;
            }
            return out;
        }
        return this.reference(this.program(read, at));
    }
    reference(program) { return program && { $state: program.name }; }
    element(tag, attributes, self, at) {
        const parent = this.stack[this.stack.length - 1], cells = attributes.some(({ name }) => name === "cells");
        const isRow = tag === "row" && (parent.draft.type === "table" || cells), layout = !isRow && Object.hasOwn(LAYOUT, tag) ? LAYOUT[tag] : undefined;
        const type = layout ? "group" : tag, props = { type, ...(layout ? { layout } : {}) };
        let id, name, args, rows;
        for (const attribute of attributes) {
            const key = attribute.name, where = attribute.at;
            if (isForbidden(key))
                this.tell("forbidden_name", where, `"${key}" cannot be an attribute.`);
            else if (key === "id") {
                const value = attribute.kind === "text" ? attribute.value : attribute.kind === "data" ? this.fixed(this.read(attribute) ?? NOTHING, where) : undefined;
                if (!isNodeId(value))
                    this.tell("bad_attribute", where, "The id is not valid. Use 1 to 128 letters, digits, '-', '_' or ':'.");
                else if (this.ids.has(value))
                    this.tell("duplicate_id", where, `The id "${value}" exists already. This element got another one.`);
                else
                    id = value;
            }
            else if (key === "bind") {
                const read = attribute.kind === "data" ? this.read(attribute) : undefined;
                const value = attribute.kind === "text" ? attribute.value : read?.node[0] === "name" ? read.node[1] : read && !read.reads.length ? this.fixed(read, where) : undefined;
                if (!isStateName(value))
                    this.tell("bad_attribute", where, `"bind" needs the name of a state, such as bind="people".`);
                else if (this.derived.has(value))
                    this.tell("read_only_state", where, `"${value}" is calculated, so a control cannot change it. Bind a name that it reads.`);
                else
                    props.stateKey = value;
            }
            else if (key === "onPress" || key === "onClick") {
                const verbs = type === "button" ? this.verbs(attribute) : void this.tell("unknown_attribute", where, `Only a button has "${key}".`);
                if (verbs)
                    props.localAction = verbs;
            }
            else if (/^on[A-Za-z]/.test(key) || (REFUSED.has(key) && !(key === "type" && type === "field"))) {
                this.tell("unknown_attribute", where, `"${key}" has no meaning here, so it is left out.`);
            }
            else if (key === "visible") {
                const read = this.read(attribute);
                if (!read)
                    continue;
                const hidden = attribute.value === "false" ? true : attribute.kind === "text" && attribute.value === "true" ? false : this.bind({ node: ["not", read.node], reads: read.reads }, where);
                if (hidden !== false && hidden !== undefined)
                    props.hidden = hidden;
            }
            else if (key === "action") {
                const read = this.read(attribute);
                name = read && this.bind(read, where);
            }
            else if (key === "args") {
                const read = this.read(attribute);
                args = read && (read.node[0] === "map" ? this.bind(read, where) : void this.tell("bad_attribute", where, `"args" needs an object, such as args={{ people: people }}.`));
            }
            else if (key === "rows" && type === "table")
                rows = attribute;
            else {
                const read = this.read(attribute);
                if (!read)
                    continue;
                const target = key === "type" ? "kind" : type === "asset" && key === "src" ? "uri" : type === "asset" && key === "alt" ? "label" : key;
                const value = this.coerce(target, type, this.bind(read, where), attribute.kind === "text");
                if (value !== undefined)
                    props[target] = value;
            }
        }
        if (name !== undefined) {
            if (isRecord(name) && !programRef(name) && typeof name.name === "string")
                props.action = args === undefined ? name : { ...name, args };
            else if (typeof name === "string" && name)
                props.action = { name, ...(isRecord(args) ? { args } : {}) };
            else
                this.tell("bad_attribute", at, `"action" needs a name, such as action="reserve".`);
        }
        if (type === "table")
            this.fillTable(props, rows);
        if (type === "chart" && props.series === undefined && Array.isArray(props.values)) {
            props.series = [{ name: typeof props.label === "string" ? props.label : "Value", values: props.values }];
            delete props.values;
        }
        if (type === "metric" && props.value === undefined)
            props.value = null;
        if (type === "tab" && props.label === undefined)
            props.label = props.title ?? props.value ?? "Tab";
        const isText = TEXTS.has(type), leaf = LEAVES.has(type) || isRow, known = isText || leaf || layout !== undefined || CONTAINERS.has(type);
        if (isText)
            props.text ??= "";
        const inner = leaf && !isRow && !self && props.label === undefined && type !== "sandbox" && type !== "diagram";
        if (NEEDS_LABEL.has(type) && props.label === undefined) {
            props.label = inner ? "" : typeof props.stateKey === "string" ? titled(props.stateKey) : type === "field" && typeof props.placeholder === "string" ? props.placeholder : this.heading || titled(type);
        }
        if (type === "sandbox")
            props.html ??= "";
        if (!isText && !leaf && (known || !self))
            props.children = [];
        const children = rows ? this.tableRows(rows, props) : NO_CHILDREN;
        if (type === "asset" && this.resolves && !(props.uri !== undefined && props.mediaType !== undefined))
            props.busy = true;
        const frame = this.insert(props, tag, isText ? "text" : leaf ? "leaf" : "container", at, undefined, id);
        if (!frame) {
            if (!self)
                this.ghosts.set(tag, (this.ghosts.get(tag) ?? 0) + 1);
            return this.resume();
        }
        for (const row of children)
            this.insert(row, "row", "leaf", at, frame);
        if (type === "diagram" && props.kind === "shapes")
            frame.shapes = { list: [], nodes: [], program: undefined, changed: false, sentRef: false };
        if (self) {
            this.pop();
            this.resume();
        }
        else if (type === "sandbox")
            this.raw("</sandbox>", 0);
        else if (isText || inner) {
            this.sink = this.sinkOf(frame, isText ? "text" : "label", type === "markdown", "");
            this.takeSpace();
            this.mode = 1;
        }
        else
            this.resume();
    }
    coerce(key, type, value, quoted) {
        if (quoted && typeof value === "string") {
            if ((NUMBERS.has(key) || (key === "value" && (type === "slider" || type === "stepper" || type === "progress"))) && value.trim() && Number.isFinite(Number(value)))
                return Number(value) + 0;
            if (FLAGS.has(key) && (value === "true" || value === "false" || value === ""))
                return value !== "false";
        }
        else if (!quoted && STRINGS.has(key) && (typeof value === "number" || typeof value === "boolean") && !(key === "selected" && value === true))
            return String(value);
        if ((key === "options" || (key === "columns" && type === "table")) && Array.isArray(value)) {
            return value.map((item) => typeof item !== "string" && typeof item !== "number" ? item : key === "options" ? { value: String(item), label: String(item) } : { key: String(item), label: String(item) });
        }
        return value;
    }
    fillTable(props, rows) {
        if (props.columns !== undefined || !rows) {
            props.columns ??= [];
            return;
        }
        const read = this.read(rows), first = read?.node[0] === "list" ? read.node[1][0] : undefined;
        props.columns = first?.[0] === "map" ? first[1].map(([key]) => ({ key, label: titled(key) })) : first?.[0] === "list" ? first[1].map((_, i) => ({ key: `c${i + 1}`, label: String(i + 1) })) : [];
    }
    tableRows(attribute, props) {
        const read = this.read(attribute), keys = Array.isArray(props.columns) ? props.columns.map((column) => isRecord(column) && typeof column.key === "string" ? column.key : "") : [];
        if (!read)
            return [];
        let list;
        if (read.node[0] === "list")
            list = read.node[1];
        else {
            const value = this.fixed(read, attribute.at);
            this.tell("static_expression", attribute.at, `"rows" became the list that it is now. Write the rows in the tag to keep their cells alive.`);
            list = Array.isArray(value) ? value.map(literal) : [];
        }
        return list.map((row) => {
            const names = new Set();
            namesOf(row, names);
            const cells = row[0] === "list" ? ["map", row[1].map((cell, i) => [keys[i] || `c${i + 1}`, cell])] : row;
            const value = this.bind({ node: cells, reads: [...names] }, attribute.at);
            return { type: "row", cells: isRecord(value) ? (isRecord(value.cells) ? value.cells : value) : {} };
        });
    }
    verbs(attribute) {
        const { at, value } = attribute, read = parseCalls(value === true ? "" : value);
        if (!read.ok)
            return void this.tell(read.code, at + read.at, read.message);
        const verbs = [];
        for (const { name, args } of read.calls) {
            const [target, second, third] = args, key = target?.[0] === "name" ? target[1] : target?.[0] === "value" ? target[1] : undefined;
            const fixed = (node) => {
                const names = new Set();
                if (node)
                    namesOf(node, names);
                if (names.size)
                    this.tell("static_expression", at, "A verb takes fixed values. This one got the value that the expression has now.");
                return node && this.fixed({ node, reads: [...names] }, at);
            };
            if (!isStateName(key))
                return void this.tell("bad_attribute", at, `${name} needs the name of a state first, such as ${name}("people").`);
            if (this.derived.has(key))
                return void this.tell("read_only_state", at, `"${key}" is calculated, so a button cannot change it. Change a name that it reads.`);
            const amount = fixed(second);
            if (name === "$set" && (typeof amount !== "object" || amount === null) && amount !== undefined)
                verbs.push({ $set: key, value: amount });
            else if ((name === "$inc" || name === "$dec") && (amount === undefined || typeof amount === "number")) {
                const range = fixed(third), { min, max } = isRecord(range) ? range : {}, by = (amount ?? 1) * (name === "$dec" ? -1 : 1);
                verbs.push({ $inc: key, ...(by === 1 ? {} : { by }), ...(typeof min === "number" ? { min } : {}), ...(typeof max === "number" ? { max } : {}) });
            }
            else if (name === "$toggle")
                verbs.push({ $toggle: key });
            else if (name === "$select" && (typeof amount === "string" || typeof amount === "number"))
                verbs.push({ $select: key, value: String(amount) });
            else
                return void this.tell(["$set", "$inc", "$dec", "$select"].includes(name) ? "bad_attribute" : "unknown_function", at, `${name.slice(0, 40)} cannot be used like this. Use $set("x", 0), $inc("x", 1), $dec("x", 1), $toggle("open") or $select("view", "a").`);
        }
        if (verbs.length > 8)
            return void this.tell("bad_attribute", at, "A button has at most 8 local changes.");
        return verbs.length ? verbs : undefined;
    }
    addShape(frame, shape, source, at) {
        const fields = [["shape", ["value", shape]]], reads = new Set();
        for (const attribute of this.attributes(source, at)) {
            const read = isForbidden(attribute.name) ? undefined : this.read(attribute);
            if (!read)
                continue;
            const value = read.node[0] === "value" ? this.coerce(attribute.name, "shape", read.node[1], attribute.kind === "text") : undefined;
            fields.push([attribute.name, value === undefined ? read.node : ["value", value]]);
            for (const name of read.reads)
                reads.add(name);
        }
        const shapes = frame.shapes, node = ["map", fields], names = [...reads];
        if (shapes.nodes.length >= 200)
            return this.tellLimit("max_nodes", at, "A diagram has at most 200 shapes. The rest is left out.");
        const value = names.length ? undefined : this.fixed({ node, reads: names }, at);
        if (!names.length && value === undefined)
            return;
        shapes.nodes.push(node);
        shapes.changed = true;
        if (!shapes.program && value !== undefined) {
            shapes.list.push(value);
            frame.draft.shapes = shapes.list;
            return;
        }
        const list = ["list", [...shapes.nodes]];
        if (shapes.program) {
            shapes.program.node = list;
            this.watch(shapes.program, names);
            this.calculate(shapes.program, { left: MAX_ROUND });
            return;
        }
        shapes.program = this.program({ node: list, reads: names }, at, undefined, undefined, true);
        if (!shapes.program)
            return;
        frame.draft.shapes = { $state: shapes.program.name };
        this.target(frame.draft, "shapes", frame.draft.shapes);
    }
    showShapes(frame) {
        const { shapes } = frame;
        if (!shapes?.changed)
            return;
        shapes.changed = false;
        if (shapes.program && this.live && shapes.sentRef)
            return;
        shapes.sentRef = !!shapes.program;
        this.assign(frame, "shapes", this.live ? frame.draft.shapes : this.settle(frame.draft.shapes, "shapes"));
    }
    insert(props, tag, kind, at, into, wanted) {
        const parent = into ?? this.stack[this.stack.length - 1], { type, children, ...own } = props;
        if (this.nodes >= this.limits.maxNodes) {
            this.tellLimit("max_nodes", at, `The document has more than ${this.limits.maxNodes} nodes. The rest is left out.`);
            this.stopped = true;
            return undefined;
        }
        if (!into && (this.stack.length > this.limits.maxDepth || (children && this.stack.length >= this.limits.maxDepth))) {
            this.tellLimit("max_depth", at, `The document has more than ${this.limits.maxDepth} levels. Deeper elements are left out, and their content stays.`);
            return undefined;
        }
        let id = wanted;
        const counted = () => `c-${++this.counter}`;
        if (id === undefined)
            do
                id = counted();
            while (this.ids.has(id));
        this.ids.add(id);
        this.nodes++;
        const draft = { id, type, ...own, ...(children ? { children: [] } : {}) };
        parent.draft.children.push(draft);
        for (const key in own)
            this.target(draft, key, own[key]);
        const sent = (this.live ? clone({ ...draft }) : this.settled(draft)), host = this.sentOf(parent);
        if (host)
            host.children.push(sent);
        else
            this.ops.push({ op: "insert", parentId: parent.draft.id, node: sent });
        const frame = { tag, draft, sent, batch: this.batch, kind, at };
        if (!into)
            this.stack.push(frame);
        return frame;
    }
    target(draft, prop, value) {
        if (this.live || typeof value !== "object" || value === null || Array.isArray(value))
            return;
        const name = programRef(value);
        if (name)
            this.programs.get(name)?.targets.push([draft, prop]);
        else
            for (const key in value)
                this.target(draft, prop, value[key]);
    }
    settle(value, key) {
        if (typeof value !== "object" || value === null || Array.isArray(value))
            return clone(value);
        const name = programRef(value);
        if (name)
            return clone(this.programs.get(name)?.value) ?? (key === "text" || key === "label" ? "" : undefined);
        const out = {};
        for (const inner in value) {
            const found = this.settle(value[inner], inner);
            if (found !== undefined)
                out[inner] = found;
        }
        return out;
    }
    settled({ children, ...own }) {
        return { ...this.settle(own, ""), ...(children ? { children: children.map((child) => this.settled(child)) } : {}) };
    }
    declareAttribute(attribute) {
        const read = this.read(attribute);
        if (read)
            this.declare(attribute.name, read, attribute.at);
    }
    declare(name, read, at) {
        if (isForbidden(name))
            return this.tell("forbidden_name", at, `"${name}" cannot be the name of a state.`);
        if (!isStateName(name))
            return this.tell("bad_attribute", at, `"${name.slice(0, 40)}" is no name for a state. Use letters, digits and _.`);
        if (Object.hasOwn(this.defaults, name) || this.derived.has(name))
            return this.tell("duplicate_state", at, `"${name}" is declared already. The first one stays.`);
        if (this.names + this.derived.size >= this.limits.maxState)
            return this.tellLimit("max_state", at, `The document declares more than ${this.limits.maxState} names. The rest is left out.`);
        if (read.reads.length) {
            if (this.leadsTo(read.reads, name))
                return this.tell("state_cycle", at, `"${name}" would need its own value. It is left out.`);
            const program = this.program(read, at, name);
            if (!program)
                return;
            this.derived.set(name, program);
            if (program.value !== undefined)
                this.scope[name] = program.value;
            this.recalculate([name]);
            return;
        }
        const value = this.fixed(read, at);
        if (value === undefined)
            return;
        const { userState } = this.options, chosen = userState && Object.hasOwn(userState, name) ? userState[name] : undefined;
        this.names++;
        this.defaults[name] = value;
        this.scope[name] = chosen === undefined ? value : clone(chosen);
        if (!this.started)
            (this.firstState ??= {})[name] = clone(value);
        else
            this.ops.push({ op: "state", name, value: clone(value) });
        this.recalculate([name]);
    }
    leadsTo(names, name) {
        const seen = new Set(), open = [...names];
        for (let next = open.pop(); next !== undefined; next = open.pop()) {
            if (next === name)
                return true;
            if (seen.has(next))
                continue;
            seen.add(next);
            open.push(...this.derived.get(next)?.reads ?? NO_NAMES);
        }
        return false;
    }
    program({ node, reads }, at, state, parts, each = false) {
        if (!parts && !this.countExpression(at))
            return undefined;
        const program = { name: `=${this.programs.size + 1}`, at, node, reads, each, value: undefined, state, waits: false, told: false, targets: [], ...(parts ? { parts } : {}) };
        this.programs.set(program.name, program);
        this.watch(program, reads);
        this.calculate(program, { left: MAX_ROUND });
        if (!this.live && !parts)
            this.tell("static_expression", at, "The expression became the value that it has now. Compile in the page to keep it alive.");
        return program;
    }
    countExpression(at) {
        if (++this.expressions <= this.limits.maxPrograms)
            return true;
        this.tellLimit("max_programs", at, `The document has more than ${this.limits.maxPrograms} expressions. The rest is left out.`);
        return false;
    }
    expressions = 0;
    watch(program, reads) {
        if (program.reads !== reads)
            program.reads = [...new Set([...program.reads, ...reads])];
        for (const name of reads) {
            const list = this.readers.get(name);
            if (!list)
                this.readers.set(name, [program]);
            else if (!list.includes(program))
                list.push(program);
        }
    }
    textOf({ node }, program, budget = { left: MAX_ROUND }) {
        const result = evaluateNode(["join", [["??", node, ["value", ""]]]], this.scope, Math.min(EXPR_LIMITS.maxSteps, budget.left));
        if (result.ok) {
            budget.left -= result.steps;
            return result.value;
        }
        this.failed(program, result, budget);
        return "";
    }
    failed(program, { code }, budget) {
        if (code === "budget")
            budget.left -= EXPR_LIMITS.maxSteps;
        if (code === "missing" || program.told)
            return;
        program.told = true;
        this.tell(code, program.at, code === "budget" ? "The expression needs too much work, or its text is too long. It has no result." : code === "type" ? "The expression got a value of the wrong type. It has no result." : "The expression has no finite result.");
    }
    calculate(program, budget) {
        let value;
        if (program.parts)
            value = program.parts.map((part) => typeof part === "string" ? part : this.textOf(part, program, budget)).join("");
        else if (program.each && program.node[0] === "list" && budget.left > 0) {
            const items = [];
            for (const node of program.node[1]) {
                const result = evaluateNode(node, this.scope, Math.min(MAX_ROUND, budget.left));
                if (result.ok) {
                    budget.left -= result.steps;
                    items.push(result.value);
                }
                else
                    this.failed(program, result, budget);
            }
            value = items;
        }
        else if (budget.left > 0) {
            const result = evaluateNode(program.node, this.scope, Math.min(program.node[0] === "list" || program.node[0] === "map" ? MAX_ROUND : EXPR_LIMITS.maxSteps, budget.left));
            if (result.ok) {
                budget.left -= result.steps;
                value = result.value;
            }
            else
                this.failed(program, result, budget);
        }
        else
            this.failed(program, { ok: false, code: "budget" }, budget);
        if (equal(value, program.value) && (value !== undefined || this.changedPrograms.has(program.name)))
            return false;
        const changed = !equal(value, program.value);
        program.value = value;
        if (this.live)
            this.changedPrograms.set(program.name, value ?? null);
        return changed;
    }
    recalculate(names) {
        const waiting = [], open = [...names];
        for (let name = open.pop(); name !== undefined; name = open.pop())
            for (const program of this.readers.get(name) ?? NO_PROGRAMS) {
                if (program.waits)
                    continue;
                program.waits = true;
                waiting.push(program);
                if (program.state !== undefined)
                    open.push(program.state);
            }
        if (!waiting.length)
            return;
        const budget = { left: MAX_ROUND }, visit = (program) => {
            if (!program.waits)
                return;
            program.waits = false;
            for (const name of program.reads) {
                const needed = this.derived.get(name);
                if (needed?.waits)
                    visit(needed);
            }
            if (!this.calculate(program, budget))
                return;
            if (program.state !== undefined) {
                if (program.value === undefined)
                    delete this.scope[program.state];
                else
                    this.scope[program.state] = program.value;
            }
            if (!this.live)
                for (const target of program.targets)
                    this.stale.set(`${target[0].id} ${target[1]}`, target);
        };
        waiting.forEach(visit);
    }
    rewrite(finish) {
        for (const [key, [draft, prop]] of this.stale) {
            if (!finish && this.rewritten > MAX_REWRITTEN + 4 * this.consumed)
                return;
            this.stale.delete(key);
            const value = this.settle(draft[prop], prop);
            this.rewritten += typeof value === "string" ? value.length : JSON.stringify(value ?? null).length;
            this.ops.push(value === undefined ? { op: "set", nodeId: draft.id, unset: [prop] } : { op: "set", nodeId: draft.id, props: { [prop]: value } });
        }
    }
    finishToken() {
        const raw = this.carry;
        this.carry = "";
        if (this.mode === 2 && raw) {
            const name = /^<\/?([\w-]*)/.exec(raw)[1].toLowerCase();
            if (this.sure || isKnown(name) || raw.charCodeAt(1) === SLASH)
                return this.tell("unclosed_tag", this.from, "The text ends inside a tag. The tag is left out.");
            if (!this.sink || this.sink.gap)
                this.continueProse(false);
            this.put(raw);
        }
        else if (this.mode === 6 && raw) {
            this.mode = 1;
            this.put(raw);
        }
        else if (this.mode === 3 && raw) {
            this.carry = "";
            if (this.purpose === "rule" && readRule(raw.slice(this.header.length + 1)) === undefined)
                this.finishProse(raw);
            else if (this.purpose === "header" || this.purpose === "directive")
                this.finishProse(raw);
            else
                this.useLine(raw);
        }
    }
    finishProse(raw) {
        this.mode = 0;
        this.indent = 0;
        for (const line of raw.split("\n")) {
            this.plain = true;
            this.feed(`${line}\n`, true);
        }
        this.finishToken();
    }
    event(type, data) {
        const { epoch } = this.options;
        return { v: 2, type, data: { surfaceId: this.surfaceId, ...(epoch === undefined ? {} : { epoch }), ...data } };
    }
    take(finish) {
        if (this.stale.size)
            this.rewrite(finish);
        const made = [], { ops, firstState } = this;
        if (!this.started && (ops.length || firstState || finish)) {
            made.push(this.event("surface.started", { revision: 0, root: { children: [], ...(firstState ? { state: firstState } : {}) } }));
            this.started = true;
            this.firstState = undefined;
        }
        if (ops.length) {
            for (let at = 0; at < ops.length; at += this.maxOps) {
                made.push(this.event("surface.updated", { baseRevision: this.revision, nextRevision: ++this.revision, patch: ops.length <= this.maxOps ? ops : ops.slice(at, at + this.maxOps) }));
            }
            this.ops = [];
        }
        if (finish) {
            made.push(this.event("surface.completed", { revision: this.revision }));
            this.completed = true;
        }
        this.batch++;
        return made;
    }
    flush(ok, finish = false) {
        const open = this.stack[this.stack.length - 1];
        if (open.shapes)
            this.showShapes(open);
        if (this.session && this.schedule && !finish) {
            if (!this.scheduled && (this.ops.length || this.firstState || this.changedPrograms.size)) {
                this.scheduled = true;
                const pipe = this.pipes;
                this.schedule(() => {
                    if (this.pipes !== pipe)
                        return;
                    this.scheduled = false;
                    if (this.session && !this.completed)
                        this.send(this.take(false));
                });
            }
            return new Step(ok, NO_EVENTS, false);
        }
        const made = this.take(finish), shared = !!this.session;
        if (shared)
            this.send(made);
        else if (!this.live)
            this.changedPrograms.clear();
        return new Step(ok, made, shared);
    }
    send(events) {
        const { session } = this;
        if (!session)
            return;
        for (const event of events) {
            if (event.type !== "surface.started")
                this.sendPrograms();
            if (!this.deliver(event))
                return;
            if (event.type === "surface.started")
                this.sendChoices();
        }
        this.sendPrograms();
        this.longest = this.carry.length + this.text.length;
    }
    get bound() { return 4 * this.longest + EXPR_LIMITS.maxText + MAX_URI; }
    deliver(event) {
        const session = this.session, wrapped = () => session.receive(this.plainEvents ? event : new OwnedEvent(event, this.bound));
        let result = wrapped();
        if (!this.plainEvents && result.code === "invalid_event") {
            this.plainEvents = true;
            result = wrapped();
        }
        if (result.outcome === "applied")
            return this.session === session;
        this.stop();
        this.tell("rejected", this.here, `The session refused an event: ${result.message ?? result.outcome}`);
        return false;
    }
    sendPrograms() {
        if (!this.changedPrograms.size || !this.session || !this.started)
            return;
        const values = Object.fromEntries(this.changedPrograms);
        this.changedPrograms.clear();
        if (!this.session.setState(this.surfaceId, values, "derived"))
            this.tellLimit("max_state", this.here, "The session has no room for more calculated values.");
    }
    sendChoices() {
        const { userState } = this.options;
        if (!userState || !this.session)
            return;
        const chosen = {};
        for (const name of Object.keys(userState))
            if (isStateName(name))
                chosen[name] = userState[name];
        if (Object.keys(chosen).length)
            this.session.setState(this.surfaceId, chosen, "user");
    }
    pipe(session, options = {}) {
        this.stop();
        if (this.disposed)
            return () => { };
        this.session = session;
        this.schedule = options.schedule;
        this.plainEvents = false;
        this.maxOps = Math.min(MAX_OPS, Math.max(session.hello().limits.maxOps, 1));
        this.seen = undefined;
        this.unsubscribe = session.subscribe(({ surfaceId, cause }) => {
            if (surfaceId !== this.surfaceId || this.session !== session)
                return;
            if (cause === "closed")
                this.stop();
            else
                this.follow();
        });
        if (this.started || this.ops.length || this.firstState)
            this.sendAll();
        return () => { if (this.session === session)
            this.stop(); };
    }
    stop() {
        this.unsubscribe?.();
        this.unsubscribe = this.session = this.schedule = undefined;
        this.scheduled = false;
        this.pipes++;
        this.maxOps = MAX_OPS;
    }
    sendAll() {
        this.ops = [];
        this.firstState = undefined;
        this.batch++;
        this.longest = this.consumed;
        const { completed } = this, children = clone(this.root.draft.children), parts = Math.ceil(children.length / this.maxOps);
        this.started = true;
        this.revision = Math.max(this.revision, parts);
        this.changedPrograms = new Map([...this.programs.values()].map(({ name, value }) => [name, value ?? null]));
        const events = [this.event("surface.started", { revision: this.revision - parts, root: { children: [], ...(this.names ? { state: clone(this.defaults) } : {}) } })];
        for (let i = 0; i < parts; i++) {
            const base = this.revision - parts + i, patch = children.slice(i * this.maxOps, (i + 1) * this.maxOps).map((node) => ({ op: "insert", parentId: this.surfaceId, node }));
            events.push(this.event("surface.updated", { baseRevision: base, nextRevision: base + 1, patch }));
        }
        if (completed)
            events.push(this.event("surface.completed", { revision: this.revision }));
        this.send(events);
    }
    follow() {
        const state = this.session?.getState(this.surfaceId);
        if (!state || state === this.seen)
            return;
        this.seen = state;
        const changed = [];
        for (const name in state)
            if (!this.derived.has(name) && !equal(this.scope[name], state[name])) {
                this.scope[name] = state[name];
                changed.push(name);
            }
        if (!changed.length)
            return;
        this.recalculate(changed);
        this.sendPrograms();
    }
    resolveAsset({ draft }) {
        if (!this.resolves || draft.busy !== true)
            return;
        const text = (key) => { const value = this.settle(draft[key], key); return typeof value === "string" && value ? value : undefined; };
        if (++this.assets > this.limits.maxAssets) {
            this.tellLimit("max_assets", this.here, `The document asks for more than ${this.limits.maxAssets} files. The rest stays without one.`);
            return this.patchAsset(draft, {}, ["busy"]);
        }
        const query = text("query"), uri = text("uri");
        this.queue.push({ draft, controller: new AbortController(), request: Object.freeze({ nodeId: draft.id, label: text("label") ?? "", ...(query ? { query } : {}), ...(uri ? { uri } : {}) }) });
        this.nextAsset();
    }
    nextAsset() {
        while (this.running.size < MAX_RUNNING && this.queue.length) {
            const asset = this.queue.shift(), { controller, request } = asset;
            this.running.add(asset);
            const done = (result, problem) => {
                if (!this.running.delete(asset))
                    return;
                clearTimeout(asset.timer);
                const file = problem ? undefined : readAsset(result);
                if (problem || (!file && result !== null && result !== undefined)) {
                    this.tell("asset_failed", this.here, `The file for "${request.nodeId}" did not come: ${problem ?? "the answer has no usable uri and mediaType"}.`);
                }
                this.patchAsset(asset.draft, file ?? {}, ["busy"]);
                this.nextAsset();
                this.late();
            };
            asset.timer = setTimeout(() => {
                done(null, "it took too long");
                controller.abort();
            }, this.options.assetTimeoutMs ?? 10_000);
            if (this.live)
                asset.timer.unref?.();
            try {
                Promise.resolve(this.options.onResolveAsset(request, { signal: controller.signal })).then((result) => done(result), () => done(null, "the host refused"));
            }
            catch {
                done(null, "the host refused");
            }
        }
    }
    patchAsset(draft, file, unset) {
        Object.assign(draft, file);
        for (const key of unset)
            delete draft[key];
        this.ops.push({ op: "set", nodeId: draft.id, ...(Object.keys(file).length ? { props: { ...file } } : {}), unset });
    }
    late() {
        if (this.wake)
            this.wake();
        else if (this.session && this.ops.length) {
            if (this.ended)
                this.send(this.take(true));
            else
                this.flush(true);
        }
    }
    async *rest() {
        for (;;) {
            if (this.ops.length)
                yield* this.take(true);
            if (this.disposed || !(this.running.size || this.queue.length))
                return;
            await new Promise((resolve) => { this.wake = resolve; });
            this.wake = undefined;
        }
    }
    build(nodes) {
        for (const node of nodes) {
            if (this.stopped)
                return;
            const { id, type, children, ...own } = node, props = {};
            for (const [name, value] of Object.entries(own)) {
                const reads = new Set(), tree = this.treeOf(value, reads);
                if (type === "state")
                    this.declare(name, { node: tree, reads: [...reads] }, 0);
                else {
                    const found = this.bind({ node: tree, reads: [...reads] }, 0);
                    if (found !== undefined)
                        props[name] = found;
                }
            }
            if (type === "state")
                continue;
            const known = isNodeId(id) && !this.ids.has(id);
            if (id !== undefined && !known)
                this.tell(isNodeId(id) ? "duplicate_id" : "bad_attribute", 0, `The id of a "${type}" is not valid or exists already. It got another one.`);
            const frame = this.insert({ type, ...props, ...(children ? { children: [] } : {}) }, "", "container", 0, undefined, known ? id : undefined);
            if (!frame)
                continue;
            if (children)
                this.build(children);
            this.stack.pop();
        }
    }
    treeOf(value, reads) {
        const add = (read) => {
            if (!read.ok) {
                this.tell(read.code, 0, read.message);
                return ["value", null];
            }
            for (const name of read.expr.reads)
                reads.add(name);
            return nodeOf(read.expr);
        };
        if (typeof value === "string")
            return value.includes("${") ? add(parseTemplate(value)) : ["value", value];
        if (Array.isArray(value))
            return ["list", value.map((item) => this.treeOf(item, reads))];
        if (!isRecord(value))
            return ["value", value];
        if (typeof value.$expr === "string")
            return add(parseExpr(value.$expr));
        if (isStateName(value.$state) && Object.keys(value).length === 1) {
            reads.add(value.$state);
            return ["name", value.$state];
        }
        return ["map", Object.entries(value).filter(([key]) => !isForbidden(key)).map(([key, inner]) => [key, this.treeOf(inner, reads)])];
    }
}
function skip(frame, tag) { (frame.skipped ??= new Map()).set(tag, (frame.skipped.get(tag) ?? 0) + 1); }
const NO_EVENTS = Object.freeze([]);
const NO_NAMES = Object.freeze([]);
const NO_PROGRAMS = Object.freeze([]);
const NO_CHILDREN = Object.freeze([]);
const NOTHING = { node: ["value", null], reads: NO_NAMES };
function namesOf(node, out) {
    if (node[0] === "value")
        return;
    if (node[0] === "name")
        return void out.add(node[1]);
    for (const part of node.slice(1)) {
        if (!Array.isArray(part))
            continue;
        if (typeof part[0] === "string" && node[0] !== "list" && node[0] !== "map" && node[0] !== "join" && node[0] !== "call")
            namesOf(part, out);
        else
            for (const inner of part)
                namesOf((node[0] === "map" ? inner[1] : inner), out);
    }
}
const literal = (value) => Array.isArray(value) ? ["list", value.map(literal)] : isRecord(value) ? ["map", Object.entries(value).filter(([key]) => !isForbidden(key)).map(([key, inner]) => [key, literal(inner)])] : ["value", value];
function cellsOf(line) {
    const text = line.trim(), cells = [];
    let from = text.charCodeAt(0) === PIPE ? 1 : 0;
    for (let i = from; i <= text.length; i++) {
        const c = i < text.length ? text.charCodeAt(i) : PIPE;
        if (c === BACKSLASH)
            i++;
        else if (c === PIPE) {
            if (i < text.length || from < i)
                cells.push(text.slice(from, i).trim().replaceAll("\\|", "|"));
            from = i + 1;
        }
    }
    return cells;
}
function readRule(line) {
    if (!line.includes("-") || !line.includes("|"))
        return undefined;
    const aligns = [];
    for (const cell of cellsOf(line)) {
        if (!/^:?-+:?$/.test(cell))
            return undefined;
        aligns.push(cell.endsWith(":") && !cell.startsWith(":") ? "end" : "start");
    }
    return aligns.length ? aligns : undefined;
}
const plainText = (text) => decode(text.replace(/\[([^[\]]*)\]\([^()\s]*\)/g, "$1").replaceAll("**", "").replaceAll("`", ""));
function readAsset(value) {
    if (!isRecord(value) || typeof value.uri !== "string" || typeof value.mediaType !== "string" || !value.uri || !value.mediaType || value.uri.length > MAX_URI || value.mediaType.length > 256)
        return undefined;
    if (/^(javascript|vbscript|data:text\/html)/i.test(value.uri.replace(/[\u0000- ]/g, "")))
        return undefined;
    return { uri: value.uri, mediaType: value.mediaType, ...(typeof value.label === "string" && value.label ? { label: value.label.slice(0, 1024) } : {}) };
}
export function createStreamCompiler(options = {}) {
    const compiler = new Compiler(options, { live: true, assets: true });
    return Object.freeze({
        surfaceId: compiler.surfaceId,
        write: (chunk) => compiler.write(chunk),
        end: () => compiler.end(),
        pipe: (session, pipeOptions) => compiler.pipe(session, pipeOptions),
        diagnostics: () => compiler.diagnostics(),
        dispose: () => compiler.dispose(),
    });
}
export async function* compileStream(source, options = {}) {
    const compiler = new Compiler(options, { live: false, assets: true });
    try {
        for await (const chunk of source) {
            const step = compiler.write(chunk);
            yield* step.events;
            if (!step.ok)
                break;
        }
        yield* compiler.end().events;
        yield* compiler.rest();
    }
    finally {
        compiler.dispose();
    }
}
export function compileDocument(source, options = {}) {
    const compiler = new Compiler(options, { live: false, assets: false });
    if (typeof source === "string")
        compiler.write(source);
    else
        compiler.build(source);
    compiler.end();
    return Object.freeze({ root: compiler.document(), diagnostics: compiler.diagnostics() });
}
