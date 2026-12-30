// Types only: the seam between the table compiler and the card that draws its result.
import type { ProtocolEvent, Scalar } from "./surface-types.ts"

/** One cell of a JSON row. Quote integers outside the safe range. null is an empty cell. */
export type PlainTableCell = Scalar

/** Markdown text, JSON text of an array of flat objects, or that array. Every row has the same keys. The first row gives their order, and a key is the
 * heading of its column: `[{ "Route": "Tram 4", "Fare": "$2.50" }, { "Route": "Bus 9", "Fare": "$2.00" }]`. When an object in JSON text has a key twice,
 * the last value counts and nothing says so, as in `JSON.parse`. */
export type PlainTableInput = string | readonly Readonly<Record<string, PlainTableCell>>[]

export type PlainTableLimits = Readonly<{
  /** Characters of the text, or bytes of the array as JSON. */
  maxSource: number
  maxRows: number
  maxColumns: number
  /** Characters of one cell or heading. */
  maxCell: number
}>

export type PlainTableOptions = Partial<PlainTableLimits> & Readonly<{
  /** Default "table". Give each table on a page its own id, for example the id of the message. */
  surfaceId?: string
  /** Default: a hash of the content. The same table has the same epoch, so a replay adds nothing. */
  epoch?: string
}>

export type PlainTableColumn = Readonly<{
  /** "c1", "c2", … */
  key: string
  label: string
  align: "start" | "end"
  /** Only on a comparable column: every cell is a number of 0 or more in this unit. "" is a number without a unit. */
  unit?: string
}>

export type PlainTableRow = Readonly<{
  /** "r1", "r2", … in the order of the source. */
  id: string
  /** The text of every column, as it was written. */
  cells: Readonly<Record<string, string>>
  /** The numbers of the comparable columns. An empty cell has none. */
  values: Readonly<Record<string, number>>
}>

/** Frozen at every depth. */
export type PlainTableModel = Readonly<{
  surfaceId: string
  epoch: string
  /** The heading above the table, or "Table". */
  label: string
  columns: readonly PlainTableColumn[]
  rows: readonly PlainTableRow[]
}>

export type PlainTableReason =
  /** Longer or larger than a limit. */
  | "too_large"
  /** No table, a table in a code fence or a quote, or an input that is no text and no array. */
  | "no_table"
  /** Markup, a script address, a hidden control character, the start of a JavaScript template (`${`) or a key such as "__proto__". Tokens of other template
   * languages, `{{ … }}` and `<%= … %>`, are no reason: they stay plain text in a cell, and nothing in this library runs them. */
  | "unsafe_content"
  /** The text begins like JSON and is not valid JSON. */
  | "malformed_json"
  /** Uneven rows, no rows, one row, a second column without a heading, an unsafe integer, or rows that are not flat objects with the same keys. */
  | "malformed_table"
  | "multiple_tables"
  /** Text beside the table. A card would lose it. */
  | "extra_text"
  /** No column has numbers of one unit in every cell. */
  | "no_comparable_column"

export type PlainTableResult =
  /** `events` is a whole run of protocol 2: one start, the rows in updates of at most 256 operations, and the end. */
  | Readonly<{ ok: true; table: PlainTableModel; events: readonly ProtocolEvent[] }>
  /** Show the input as text. `message` says why, without a cell of the table. */
  | Readonly<{ ok: false; reason: PlainTableReason; message: string }>
