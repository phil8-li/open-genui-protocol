// Plain text inside a document: entities, names as titles, and the lines of a table with pipes. Both compilers read tables with it.

const BACKSLASH = 92, PIPE = 124

export const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: "\u00a0" }
export const decode = (text: string): string => text.includes("&") ? text.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, name: string) => ENTITIES[name]) : text
export const titled = (name: string): string => {
  const text = name.replace(/_+/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2").trim().toLowerCase()
  return text.slice(0, 1).toUpperCase() + text.slice(1)
}

/** The cells of a line with pipes. `\|` is a pipe in a cell. */
export function cellsOf(line: string): string[] {
  const text = line.trim(), cells: string[] = []
  let from = text.charCodeAt(0) === PIPE ? 1 : 0
  for (let i = from; i <= text.length; i++) {
    const c = i < text.length ? text.charCodeAt(i) : PIPE
    if (c === BACKSLASH) i++
    else if (c === PIPE) {
      if (i < text.length || from < i) cells.push(text.slice(from, i).trim().replaceAll("\\|", "|"))
      from = i + 1
    }
  }
  return cells
}
/** `| --- | ---: |`, or undefined for any other line. */
export function readRule(line: string): ("start" | "end")[] | undefined {
  if (!line.includes("-") || !line.includes("|")) return undefined
  const aligns: ("start" | "end")[] = []
  for (const cell of cellsOf(line)) {
    if (!/^:?-+:?$/.test(cell)) return undefined
    aligns.push(cell.endsWith(":") && !cell.startsWith(":") ? "end" : "start")
  }
  return aligns.length ? aligns : undefined
}
// Never create a number across a removed delimiter, including a decimal or grouping mark.
const joinsDigits = (left: string, right: string): boolean =>
  /[0-9０-９]$/.test(left) && /^[.,，．]?[0-9０-９]/.test(right) || /[0-9０-９][.,，．]$/.test(left) && /^[0-9０-９]/.test(right)

// Bound nesting and keep escapes, balanced parentheses and plain characters disjoint.
const atom = String.raw`(?:\\.|[^()\\\s])`
let destination = atom
for (let i = 0; i < 32; i++) destination = `(?:${atom}|\\((?:${destination})*\\))`
const title = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))`
const link = new RegExp(String.raw`\[([^\[\]]*)\]\(\s*(?=\S)(?:<(?:\\.|[^<>\\])*>|${destination}*)(?:\s+${title})?\s*\)`, "g")
// Only the final mark of an adjacent run can have a number on its right.
const marks = /()(?:\*\*|`)+/g

function unmark(text: string, pattern: RegExp, between?: string): string {
  let from = 0, tail = ""
  return text.replace(pattern, (match: string, label: string, at: number) => {
    // Adjacent links and empty labels need the last rendered characters.
    const left = (tail + text.slice(Math.max(from, at - 2), at)).slice(-2)
    from = at + match.length
    const right = text.slice(from, from + 2)
    if (between && label) label = unmark(label, marks)
    const before = joinsDigits(left, label + right), after = joinsDigits(left + label, right)
    // A link never shows its address, so a space keeps the numbers apart. Other marks stay as they are.
    const shown = !before && !after ? label : between === undefined ? match.slice(match.endsWith("`") ? -1 : -2)
      : label ? (before ? between : "") + label + (after ? between : "") : between
    tail = (left + shown).slice(-2)
    return shown
  })
}

/** A cell shows text, so the marks around words go, and of a link its label stays. */
export const plainText = (text: string): string =>
  // A link contributes its label. Each formatting delimiter contributes an empty string.
  decode(unmark(unmark(text, link, " "), marks))
