// Windowed controller for large tables over Protocol 2 surfaces without relaxing DEFAULT_LIMITS.
import type { JsonObject, ProtocolEvent, ReceiveResult, Scalar, SurfaceOp, SurfaceSession, WireNode } from "./surface-types.ts"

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
  if (typeof value !== "string" || !value.length || value.length > 128) return false
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    if (
      (c >= 48 && c <= 57) ||
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      c === 45 ||
      c === 95 ||
      (i !== 0 && c === 58)
    ) {
      continue
    }
    return false
  }
  return true
}

function isWhole(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
}

function putCell(target: Record<string, Scalar>, key: string, value: Scalar): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
  } else {
    target[key] = value
  }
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

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function buildSortedIndices(start: number, end: number, pinned: readonly number[], rowCount: number): number[] {
  const validPins: number[] = []
  for (let i = 0; i < pinned.length; i++) {
    const idx = pinned[i]
    if (idx < 0 || idx >= rowCount) continue
    if (idx >= start && idx < end) continue
    if (!validPins.includes(idx)) validPins.push(idx)
  }
  validPins.sort((a, b) => a - b)

  const out: number[] = []
  let p = 0
  while (p < validPins.length && validPins[p] < start) {
    out.push(validPins[p++])
  }
  for (let i = start; i < end; i++) {
    out.push(i)
  }
  while (p < validPins.length) {
    out.push(validPins[p++])
  }
  return out
}

function groupRuns(indices: readonly number[]): [number, number][] {
  const runs: [number, number][] = []
  if (indices.length === 0) return runs
  let runStart = indices[0]
  let prev = runStart
  for (let i = 1; i < indices.length; i++) {
    const cur = indices[i]
    if (cur === prev + 1) {
      prev = cur
    } else {
      runs.push([runStart, prev + 1])
      runStart = cur
      prev = cur
    }
  }
  runs.push([runStart, prev + 1])
  return runs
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
  const colKeys = columns.map((c) => c.key)
  const { maxTextLength, maxEventBytes } = session.hello().limits
  const wireColumns = Object.freeze(
    columns.map((c) =>
      Object.freeze({
        key: c.key,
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
    const cells: Record<string, Scalar> = {}
    for (let i = 0; i < colKeys.length; i++) {
      putCell(cells, colKeys[i], i < raw.length ? normalizeScalar(raw[i], maxTextLength) : null)
    }
    return { busy: false, cells }
  }

  function equalRowState(a: RowState, b: RowState): boolean {
    if (a.busy !== b.busy) return false
    if (a.busy) return true
    for (let i = 0; i < colKeys.length; i++) {
      const k = colKeys[i]
      if (a.cells[k] !== b.cells[k]) return false
    }
    return true
  }

  function makeRowNode(index: number, state: RowState): WireNode {
    return state.busy
      ? { id: rowNodeId(index), type: "row", index, cells: EMPTY_CELLS, busy: true }
      : { id: rowNodeId(index), type: "row", index, cells: state.cells }
  }

  function fetchStates(indices: readonly number[]): Map<number, RowState> {
    const out = new Map<number, RowState>()
    const runs = groupRuns(indices)
    for (let r = 0; r < runs.length; r++) {
      const [lo, hi] = runs[r]
      const rows = readRows(lo, hi)
      for (let i = lo; i < hi; i++) {
        out.set(i, toRowState(rows[i - lo]))
      }
    }
    return out
  }

  function shorten({ busy, cells }: RowState, maxText: number): RowState {
    const out: Record<string, Scalar> = {}
    for (const key of Object.keys(cells)) {
      const value = cells[key] as Scalar
      putCell(out, key, typeof value === "string" ? cut(value, maxText) : value)
    }
    return { busy, cells: out }
  }

  function buildStartedEvent(rev: number, count: number, indices: readonly number[], states: ReadonlyMap<number, RowState>, maxText = maxTextLength): ProtocolEvent {
    const children: WireNode[] = new Array(indices.length)
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i]
      const state = states.get(idx) ?? { busy: true, cells: EMPTY_CELLS }
      children[i] = makeRowNode(idx, maxText < maxTextLength ? shorten(state, maxText) : state)
    }
    const tableNode: WireNode = {
      id: tableId,
      type: "table",
      label,
      columns: wireColumns,
      rowCount: count,
      children,
    }
    return {
      v: 2,
      type: "surface.started",
      data: {
        surfaceId,
        ...(epoch !== undefined ? { epoch } : {}),
        revision: rev,
        root: { children: [tableNode] },
      },
    }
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

  /** The whole window as one event. When it is larger than an event can be, each cell gets an equal share of half of the bytes: the other half is for the
   * ids, keys and columns, and one character has at most six bytes. The cache keeps the full rows, so an equal row stays equal. */
  function sendSnapshot(rev: number, count: number, indices: readonly number[], states: ReadonlyMap<number, RowState>): boolean {
    let res = session.receive(buildStartedEvent(rev, count, indices, states))
    if (res.outcome === "rejected" && res.code === "event_too_large" && indices.length) {
      const share = Math.floor(maxEventBytes / 2 / (indices.length * columns.length) / 6)
      res = session.receive(buildStartedEvent(rev, count, indices, states, Math.min(maxTextLength, share)))
    }
    lastError = res.outcome === "applied" ? undefined : res
    if (lastError) return false
    revision = rev
    missing = false
    return true
  }

  // Initial start: send table shell and first rows within cell budget.
  const maxSafeWindow = Math.max(1, Math.min(MAX_WINDOW_ROWS, Math.floor((2000 - columns.length) / columns.length) - 2))
  const initCount = Math.min(rowCount, Math.min(INITIAL_WINDOW_CAP, maxSafeWindow))
  const initIndices: number[] = []
  for (let i = 0; i < initCount; i++) initIndices.push(i)
  const initStates = fetchStates(initIndices)
  const existing = session.surface(surfaceId)
  const initRev = existing ? existing.info().revision + 1 : 0
  if (sendSnapshot(initRev, rowCount, initIndices, initStates)) {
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
    const res = session.receive(updateEvent)
    if (res.outcome === "applied") {
      revision = nextRev
      lastError = undefined
      return true
    }
    // Single snapshot recovery with the same epoch and a higher revision. Never loop.
    const liveRev = session.surface(surfaceId)?.info().revision ?? revision
    return sendSnapshot(Math.max(nextRev, liveRev) + 1, nextRowCount, nextIndices, nextCache)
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
        lastError = undefined
        return true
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
      if (targets.length === 0) return !missing

      const fetched = fetchStates(targets)
      const ops: SurfaceOp[] = []
      const changed = new Map<number, RowState>()

      for (let i = 0; i < targets.length; i++) {
        const idx = targets[i]
        const prev = rowCache.get(idx)
        const next = fetched.get(idx)!
        if (prev && equalRowState(prev, next)) continue
        changed.set(idx, next)
        if (next.busy) {
          ops.push({ op: "set", nodeId: rowNodeId(idx), props: { cells: EMPTY_CELLS, busy: true } })
        } else if (prev?.busy) {
          ops.push({ op: "set", nodeId: rowNodeId(idx), props: { cells: next.cells }, unset: ["busy"] })
        } else {
          ops.push({ op: "set", nodeId: rowNodeId(idx), props: { cells: next.cells } })
        }
      }

      if (ops.length === 0) return true

      const nextCache = new Map(rowCache)
      for (const [idx, st] of changed) nextCache.set(idx, st)

      if (!sendWithRecovery(ops, rowCount, activeIndices, nextCache)) return false

      rowCache = nextCache
      return true
    },

    setRowCount(nextRowCount: number): boolean {
      if (!isWhole(nextRowCount, 0, MAX_ROW_COUNT)) {
        throw new RangeError(`rowCount must be a safe integer between 0 and ${MAX_ROW_COUNT}.`)
      }
      if (disposed) return false
      if (nextRowCount === rowCount) return !missing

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
