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
/** A cell shows text, so the marks around words go, and of a link its label stays. */
export const plainText = (text: string): string => decode(text.replace(/\[([^[\]]*)\]\([^()\s]*\)/g, "$1").replaceAll("**", "").replaceAll("`", ""))
