const BACKSLASH = 92, PIPE = 124;
export const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: "\u00a0" };
export const decode = (text) => text.includes("&") ? text.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, name) => ENTITIES[name]) : text;
export const titled = (name) => {
    const text = name.replace(/_+/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2").trim().toLowerCase();
    return text.slice(0, 1).toUpperCase() + text.slice(1);
};
export function cellsOf(line) {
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
export function readRule(line) {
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
const joinsDigits = (left, right) => /[0-9０-９]$/.test(left) && /^[.,，．]?[0-9０-９]/.test(right) || /[0-9０-９][.,，．]$/.test(left) && /^[0-9０-９]/.test(right);
const atom = String.raw `(?:\\.|[^()\\\s])`;
let destination = atom;
for (let i = 0; i < 32; i++)
    destination = `(?:${atom}|\\((?:${destination})*\\))`;
const title = String.raw `(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))`;
const link = new RegExp(String.raw `\[([^\[\]]*)\]\(\s*(?=\S)(?:<(?:\\.|[^<>\\])*>|${destination}*)(?:\s+${title})?\s*\)`, "g");
const marks = /()(?:\*\*|`)+/g;
function unmark(text, pattern, between) {
    let from = 0, tail = "";
    return text.replace(pattern, (match, label, at) => {
        const left = (tail + text.slice(Math.max(from, at - 2), at)).slice(-2);
        from = at + match.length;
        const right = text.slice(from, from + 2);
        if (between && label)
            label = unmark(label, marks);
        const before = joinsDigits(left, label + right), after = joinsDigits(left + label, right);
        const shown = !before && !after ? label : between === undefined ? match.slice(match.endsWith("`") ? -1 : -2)
            : label ? (before ? between : "") + label + (after ? between : "") : between;
        tail = (left + shown).slice(-2);
        return shown;
    });
}
export const plainText = (text) => decode(unmark(unmark(text, link, " "), marks));
