// Windowed controller for large tables over Protocol 2 surfaces without relaxing DEFAULT_LIMITS.
import { jsonSize } from "./json-size.ts"
import { recoveryStarts } from "./window-recovery.ts"
import type { Json, JsonObject, ProtocolEvent, ReceiveResult, Scalar, SurfaceOp, SurfaceSession } from "./surface-types.ts"

export type TableWindowColumn = Readonly<{
  key: string
  label: string
  align?: "start" | "end"
  /** Pixels. Default 140. */
  width?: number
}>

export type TableWindowOptions = Readonly<{
  session: SurfaceSession
  surfaceId: string
  epoch?: string
  /** The name of the grid. */
  label: string
  /** 1 to 50. */
  columns: readonly TableWindowColumn[]
  /** 0 to 300,000. */
  rowCount: number
  /** Rows from `start` up to `end`, without `end`. The cells are in the order of `columns`. undefined for a row that is not there yet. It must answer at
   * once: load in the background and call `refresh`. A text that is longer than `maxTextLength` of the session is cut and ends with "…". */
  readRows: (start: number, end: number) => readonly (readonly Scalar[] | undefined)[]
}>

export type TableWindow = {
  readonly session: SurfaceSession
  readonly surfaceId: string
  readonly columns: readonly TableWindowColumn[]
  readonly rowCount: number
  /** The first row in the surface, and the one after the last. Pinned rows are not counted. */
  readonly start: number
  readonly end: number
  /** The answer of the session to the last event, when the session refused it. Then the surface keeps its last good rows, or does not exist when the first
   * event was refused. undefined after a call that worked. Read it after `createTableWindow`, and when a method returns false. */
  readonly lastError: ReceiveResult | undefined
  /** Makes these rows the content of the surface with one event. At most 120 rows. `pinned` names up to 2 rows that stay outside of them. */
  show(first: number, count: number, pinned?: readonly number[]): boolean
  /** Rows of the host changed or arrived. Reads only those that the surface has now. */
  refresh(start?: number, end?: number): boolean
  /** The list grew or shrank. */
  setRowCount(rowCount: number): boolean
  /** Closes the surface. */
  dispose(): void
}

const MAX_COLUMNS = 50
const MAX_ROW_COUNT = 300_000
const MAX_WINDOW_ROWS = 120
const MAX_PINNED = 2
const DEFAULT_WIDTH = 140
const INITIAL_WINDOW_CAP = 32
const EMPTY_CELLS: JsonObject = Object.freeze({})

type RowState = Readonly<{ busy: boolean; cells: JsonObject }>

function isId(value: unknown): value is string {
  return typeof value === "string" && /^[\w-][\w:-]{0,127}$/.test(value)
}

function isWhole(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
}

function normalizeScalar(value: unknown, maxText: number): Scalar {
  if (typeof value === "string") return cut(value, maxText)
  if (value === null || typeof value === "boolean") return value
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  return null
}

/** At most `max` characters, and never half of a pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text
  if (max < 1) return ""
  const last = text.charCodeAt(max - 2)
  return `${text.slice(0, last >= 0xd800 && last < 0xdc00 ? max - 2 : max - 1)}…`
}

function validateColumns(raw: readonly TableWindowColumn[]): readonly TableWindowColumn[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_COLUMNS) {
    throw new RangeError(`columns must contain 1 to ${MAX_COLUMNS} entries.`)
  }
  const seen = new Set<string>()
  const out: TableWindowColumn[] = []
  for (let i = 0; i < raw.length; i++) {
    const col = raw[i]
    if (!col || typeof col !== "object") throw new RangeError(`Column at index ${i} must be an object.`)
    if (typeof col.key !== "string" || !col.key.length) throw new RangeError(`Column at index ${i} needs a non-empty key.`)
    if (seen.has(col.key)) throw new RangeError(`Duplicate column key "${col.key}".`)
    seen.add(col.key)
    if (typeof col.label !== "string" || !col.label.length) throw new RangeError(`Column "${col.key}" needs a non-empty label.`)
    if (col.align !== undefined && col.align !== "start" && col.align !== "end") {
      throw new RangeError(`Column "${col.key}" has invalid align "${String(col.align)}".`)
    }
    if (col.width !== undefined && (typeof col.width !== "number" || !Number.isFinite(col.width) || col.width <= 0)) {
      throw new RangeError(`Column "${col.key}" width must be a positive finite number.`)
    }
    out.push(Object.freeze({
      key: col.key,
      label: col.label,
      ...(col.align !== undefined ? { align: col.align } : {}),
      ...(col.width !== undefined ? { width: col.width } : {}),
    }))
  }
  return Object.freeze(out)
}

// A cells object with one of these keys can be a protocol reference.
// Keep host keys intact and give just those columns unused keys on the wire.
export function windowCellKeys(columns: readonly TableWindowColumn[]): string[] {
  return columns.map(({ key }) => {
    if (key === "$bind" || key === "$state") {
      do { key = "$" + key } while (columns.some(column => column.key === key))
    }
    return key
  })
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((n, i) => n === b[i])
}

function buildSortedIndices(start: number, end: number, pinned: readonly number[], rowCount: number): number[] {
  const out = Array.from({ length: end - start }, (_, i) => start + i)
  for (const pin of pinned) {
    if (pin < rowCount && !out.includes(pin)) out.push(pin)
  }
  if (pinned.length) out.sort((a, b) => a - b)
  return out
}

export function createTableWindow(options: TableWindowOptions): TableWindow {
  if (!options || typeof options !== "object") throw new RangeError("TableWindowOptions must be an object.")
  const { session, surfaceId, epoch, label, readRows } = options
  if (!session || typeof session.receive !== "function" || typeof session.surface !== "function" || typeof session.close !== "function") {
    throw new RangeError("session must be a SurfaceSession.")
  }
  if (!isId(surfaceId)) throw new RangeError("surfaceId must be a valid node identifier (1 to 128 characters).")
  if (epoch !== undefined && !isId(epoch)) throw new RangeError("epoch must be a valid identifier (1 to 128 characters).")
  if (typeof label !== "string" || !label.length) throw new RangeError("label must be a non-empty string.")
  if (!isWhole(options.rowCount, 0, MAX_ROW_COUNT)) {
    throw new RangeError(`rowCount must be a safe integer between 0 and ${MAX_ROW_COUNT}.`)
  }
  if (typeof readRows !== "function") throw new RangeError("readRows must be a function.")

  const columns = validateColumns(options.columns)
  const colKeys = windowCellKeys(columns)
  const { maxTextLength, maxEventBytes, maxOps } = session.hello().limits
  const wireColumns = Object.freeze(
    columns.map((c, i) =>
      Object.freeze({
        key: colKeys[i],
        label: c.label,
        ...(c.align !== undefined ? { align: c.align } : {}),
        width: c.width ?? DEFAULT_WIDTH,
      }),
    ),
  )

  const tableId = surfaceId === "t" ? "t0" : "t"
  const rowPrefix = /^r\d+$/.test(surfaceId) ? "row-" : "r"
  const rowNodeId = (index: number): string => `${rowPrefix}${index}`

  function toRowState(raw: readonly Scalar[] | undefined): RowState {
    if (raw === undefined) return { busy: true, cells: EMPTY_CELLS }
    const cells: Record<string, Scalar> = Object.create(null)
    for (let i = 0; i < colKeys.length; i++) {
      cells[colKeys[i]] = i < raw.length ? normalizeScalar(raw[i], maxTextLength) : null
    }
    return { busy: false, cells }
  }

  function equalRowState(a: RowState, b: RowState): boolean {
    return a.busy === b.busy && (a.busy || colKeys.every(k => a.cells[k] === b.cells[k]))
  }

  function makeRowNode(index: number, state: RowState) {
    return state.busy
      ? { id: rowNodeId(index), type: "row", index, cells: EMPTY_CELLS, busy: true }
      : { id: rowNodeId(index), type: "row", index, cells: state.cells }
  }

  function fetchStates(indices: readonly number[]): Map<number, RowState> {
    const out = new Map<number, RowState>()
    for (let at = 0; at < indices.length;) {
      const lo = indices[at++]
      let hi = lo + 1
      while (indices[at] === hi) { at++; hi++ }
      const rows = readRows(lo, hi)
      for (let i = lo; i < hi; i++) {
        out.set(i, toRowState(rows[i - lo]))
      }
    }
    return out
  }

  // Only replace cells on newly built wire objects. The cache keeps the full rows.
  function receiveSnapshot(event: ProtocolEvent, rows: { cells: JsonObject }[]): ReceiveResult {
    if (rows.length && jsonSize(event as Json, maxEventBytes) > maxEventBytes) {
      // Reserve half for structure. Each UTF-16 unit may require six JSON bytes.
      const limit = Math.floor(maxEventBytes / 12 / rows.length / columns.length)
      for (const row of rows) {
        const cells = { ...row.cells }
        for (const key of Object.keys(cells)) {
          const value = cells[key]
          if (typeof value === "string") cells[key] = cut(value, limit)
        }
        row.cells = cells
      }
    }
    return session.receive(event)
  }

  let rowCount = options.rowCount
  let start = 0
  let end = 0
  let activeIndices: number[] = []
  let rowCache = new Map<number, RowState>()
  let revision = 0
  let disposed = false
  let lastError: ReceiveResult | undefined
  /** The first event was refused, and no later one was accepted. */
  let missing = true

  /** The initial window, an over-budget patch or recovery after an outside revision. */
  function sendSnapshot(rev: number, count: number, indices: readonly number[], states: ReadonlyMap<number, RowState>): boolean {
    const children = indices.map(i => makeRowNode(i, states.get(i)!))
    const table = { id: tableId, type: "table", label, columns: wireColumns, rowCount: count, children }
    const event: ProtocolEvent = {
      v: 2, type: "surface.started",
      data: { surfaceId, ...(epoch !== undefined ? { epoch } : {}), revision: rev, root: { children: [table] } },
    }
    if (!missing) recoveryStarts.add(event)
    const res = receiveSnapshot(event, children)
    lastError = res.outcome === "applied" ? undefined : res
    if (lastError) return false
    revision = rev
    missing = false
    return true
  }

  // Keep one refused candidate across revision changes, including its uncut data.
  let refused: { rows: Map<number, RowState>; count: number; error: ReceiveResult } | undefined

  // Initial start: send table shell and first rows within cell budget.
  const maxSafeWindow = Math.max(1, Math.min(MAX_WINDOW_ROWS, Math.floor((2000 - columns.length) / columns.length) - 2))
  const initCount = Math.min(rowCount, Math.min(INITIAL_WINDOW_CAP, maxSafeWindow))
  const initIndices = buildSortedIndices(0, initCount, [], rowCount)
  const initStates = fetchStates(initIndices)
  const existing = session.surface(surfaceId)
  const initRev = existing ? existing.info().revision + 1 : 0
  if (sendWithRecovery([], rowCount, initIndices, initStates)) {
    start = 0
    end = initCount
    activeIndices = initIndices
    rowCache = initStates
  }

  function sendWithRecovery(
    ops: readonly SurfaceOp[],
    nextRowCount: number,
    nextIndices: readonly number[],
    nextCache: Map<number, RowState>,
  ): boolean {
    const previous = refused?.rows
    if (previous && refused?.count === nextRowCount && previous.size === nextCache.size &&
      nextIndices.every(i => previous.has(i) && equalRowState(previous.get(i)!, nextCache.get(i)!))) {
      lastError = refused.error
      return false
    }
    const applied = send(ops, nextRowCount, nextIndices, nextCache)
    refused = lastError?.code === "validation_failed" ? { rows: nextCache, count: nextRowCount, error: lastError } : undefined
    return applied
  }

  function send(ops: readonly SurfaceOp[], nextRowCount: number, nextIndices: readonly number[], nextCache: Map<number, RowState>): boolean {
    if (missing) return sendSnapshot(initRev, nextRowCount, nextIndices, nextCache)
    const nextRev = revision + 1
    const updateEvent: ProtocolEvent = {
      v: 2,
      type: "surface.updated",
      data: {
        surfaceId,
        ...(epoch !== undefined ? { epoch } : {}),
        baseRevision: revision,
        nextRevision: nextRev,
        patch: ops,
      },
    }
    if (ops.length > maxOps || jsonSize(updateEvent as Json, maxEventBytes) > maxEventBytes) {
      const liveRev = session.surface(surfaceId)?.info().revision ?? revision
      return sendSnapshot(Math.max(revision, liveRev) + 1, nextRowCount, nextIndices, nextCache)
    }
    const res = session.receive(updateEvent)
    if (res.outcome === "applied") {
      revision = nextRev
      lastError = undefined
      return true
    }
    if (res.outcome !== "stale" || res.code !== "stale_revision") {
      lastError = res
      return false
    }
    // Single snapshot recovery with the same epoch and a higher revision. Never loop.
    const liveRev = session.surface(surfaceId)?.info().revision ?? revision
    return sendSnapshot(Math.max(nextRev, liveRev) + 1, nextRowCount, nextIndices, nextCache)
  }

  function unchanged(): boolean {
    if (missing) return false
    lastError = undefined
    return true
  }

  return {
    get session() { return session },
    get surfaceId() { return surfaceId },
    get columns() { return columns },
    get rowCount() { return rowCount },
    get start() { return start },
    get end() { return end },
    get lastError() { return lastError },

    show(first: number, count: number, pinned?: readonly number[]): boolean {
      if (!isWhole(first, 0, Number.MAX_SAFE_INTEGER)) {
        throw new RangeError("first must be a non-negative safe integer.")
      }
      if (!isWhole(count, 0, MAX_WINDOW_ROWS)) {
        throw new RangeError(`count must be a safe integer between 0 and ${MAX_WINDOW_ROWS}.`)
      }
      if (pinned !== undefined) {
        if (!Array.isArray(pinned) || pinned.length > MAX_PINNED) {
          throw new RangeError(`pinned may name at most ${MAX_PINNED} rows.`)
        }
        for (let i = 0; i < pinned.length; i++) {
          if (!isWhole(pinned[i], 0, Number.MAX_SAFE_INTEGER)) {
            throw new RangeError("Each pinned index must be a non-negative safe integer.")
          }
        }
      }
      if (disposed) return false

      const nextStart = Math.min(first, rowCount)
      const nextEnd = Math.min(rowCount, nextStart + count)
      const nextIndices = buildSortedIndices(nextStart, nextEnd, pinned ?? [], rowCount)

      if (!missing && sameNumbers(activeIndices, nextIndices)) {
        start = nextStart
        end = nextEnd
        return unchanged()
      }

      const prevSet = new Set(activeIndices)
      const nextSet = new Set(nextIndices)

      const entering: number[] = []
      for (let i = 0; i < nextIndices.length; i++) {
        if (!prevSet.has(nextIndices[i])) entering.push(nextIndices[i])
      }
      const fetched = fetchStates(entering)

      const ops: SurfaceOp[] = []
      for (let i = 0; i < activeIndices.length; i++) {
        const idx = activeIndices[i]
        if (!nextSet.has(idx)) {
          ops.push({ op: "remove", nodeId: rowNodeId(idx) })
        }
      }
      for (let i = 0; i < nextIndices.length; i++) {
        const idx = nextIndices[i]
        if (!prevSet.has(idx)) {
          const st = fetched.get(idx) ?? { busy: true, cells: EMPTY_CELLS }
          ops.push({ op: "insert", parentId: tableId, index: i, node: makeRowNode(idx, st) })
        }
      }

      const nextCache = new Map<number, RowState>()
      for (let i = 0; i < nextIndices.length; i++) {
        const idx = nextIndices[i]
        nextCache.set(idx, prevSet.has(idx) ? rowCache.get(idx)! : fetched.get(idx)!)
      }

      if (!sendWithRecovery(ops, rowCount, nextIndices, nextCache)) return false

      start = nextStart
      end = nextEnd
      activeIndices = nextIndices
      rowCache = nextCache
      return true
    },

    refresh(rangeStart?: number, rangeEnd?: number): boolean {
      if (rangeStart !== undefined && !isWhole(rangeStart, 0, Number.MAX_SAFE_INTEGER)) {
        throw new RangeError("start must be a non-negative safe integer.")
      }
      if (rangeEnd !== undefined && !isWhole(rangeEnd, 0, Number.MAX_SAFE_INTEGER)) {
        throw new RangeError("end must be a non-negative safe integer.")
      }
      const lo = rangeStart ?? 0
      const hi = rangeEnd ?? rowCount
      if (hi < lo) throw new RangeError("end must be greater than or equal to start.")
      if (disposed) return false

      const clampedHi = Math.min(rowCount, hi)
      const targets: number[] = []
      for (let i = 0; i < activeIndices.length; i++) {
        const idx = activeIndices[i]
        if (idx >= lo && idx < clampedHi) targets.push(idx)
      }
      if (targets.length === 0) return unchanged()

      const fetched = fetchStates(targets)
      const ops: SurfaceOp[] = []
      const nextCache = new Map(rowCache)
      for (const [idx, next] of fetched) {
        const prev = rowCache.get(idx)
        if (prev && equalRowState(prev, next)) continue
        nextCache.set(idx, next)
        if (next.busy) {
          ops.push({ op: "set", nodeId: rowNodeId(idx), props: { cells: EMPTY_CELLS, busy: true } })
        } else if (prev?.busy) {
          ops.push({ op: "set", nodeId: rowNodeId(idx), props: { cells: next.cells }, unset: ["busy"] })
        } else {
          ops.push({ op: "set", nodeId: rowNodeId(idx), props: { cells: next.cells } })
        }
      }

      if (!ops.length) return unchanged()
      if (!sendWithRecovery(ops, rowCount, activeIndices, nextCache)) return false

      rowCache = nextCache
      return true
    },

    setRowCount(nextRowCount: number): boolean {
      if (!isWhole(nextRowCount, 0, MAX_ROW_COUNT)) {
        throw new RangeError(`rowCount must be a safe integer between 0 and ${MAX_ROW_COUNT}.`)
      }
      if (disposed) return false
      if (nextRowCount === rowCount) return unchanged()

      const ops: SurfaceOp[] = [{ op: "set", nodeId: tableId, props: { rowCount: nextRowCount } }]
      const nextIndices: number[] = []
      const nextCache = new Map<number, RowState>()

      for (let i = 0; i < activeIndices.length; i++) {
        const idx = activeIndices[i]
        if (idx < nextRowCount) {
          nextIndices.push(idx)
          const cached = rowCache.get(idx)
          if (cached) nextCache.set(idx, cached)
        } else {
          ops.push({ op: "remove", nodeId: rowNodeId(idx) })
        }
      }

      if (!sendWithRecovery(ops, nextRowCount, nextIndices, nextCache)) return false

      rowCount = nextRowCount
      start = Math.min(start, nextRowCount)
      end = Math.min(end, nextRowCount)
      activeIndices = nextIndices
      rowCache = nextCache
      return true
    },

    dispose(): void {
      if (disposed) return
      disposed = true
      session.close(surfaceId)
    },
  }
}
