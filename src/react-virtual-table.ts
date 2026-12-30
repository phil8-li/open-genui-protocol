// Windowed ARIA grid component for large Protocol 2 tables with roving focus and zero focus loss.
import {
  Fragment,
  createElement,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type UIEvent,
} from "react"
import type { JsonObject, SurfaceChange, SurfaceView, ViewNode } from "./surface-types.ts"
import { windowCellKeys, type TableWindow, type TableWindowColumn } from "./table-window.ts"

export type VirtualizedTableProps = Readonly<{
  window: TableWindow
  /** Pixels of the whole grid. Default 480. */
  height?: number
  /** Pixels, 24 to 48. Default 36. */
  rowHeight?: number
  /** Default: English. */
  announce?: (first: number, last: number, total: number) => string
}>

const DEFAULT_HEIGHT = 480
const DEFAULT_ROW_HEIGHT = 36
const MIN_ROW_HEIGHT = 24
const MAX_ROW_HEIGHT = 48
const DEFAULT_COL_WIDTH = 140
const OVERSCAN = 8
const MAX_WINDOW_ROWS = 120
const MAX_MOUNTED_CELLS = 2000
const SCROLL_ANNOUNCE_MS = 500
const GROWTH_ANNOUNCE_MS = 2000
const EMPTY_IDS: readonly string[] = Object.freeze([])

const useIsoLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect

const SR_ONLY_STYLE: CSSProperties = Object.freeze({
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  border: 0,
})

function formatInt(n: number): string {
  const s = String(Math.trunc(n))
  let out = ""
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ","
    out += s[i]
  }
  return out
}

// Custom formatters keep receiving one-based data positions. The default
// describes grid positions, where the header occupies row one.
export function defaultAnnounce(first: number, last: number, total: number): string {
  if (total === 0) return "No rows"
  return `Rows ${formatInt(first + 1)} to ${formatInt(last + 1)} of ${formatInt(total + 1)}`
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return ""
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return ""
}

function computeMaxWindowRows(colCount: number): number {
  return Math.max(1, Math.min(MAX_WINDOW_ROWS, Math.floor((MAX_MOUNTED_CELLS - colCount) / colCount) - 2))
}

function findTableId(view: SurfaceView | undefined, surfaceId: string): string | undefined {
  if (!view) return undefined
  const preferred = surfaceId === "t" ? "t0" : "t"
  if (view.getNode(preferred)?.type === "table") return preferred
  const roots = view.getChildIds(surfaceId)
  for (let i = 0; i < roots.length; i++) {
    const id = roots[i]
    if (view.getNode(id)?.type === "table") return id
  }
  return undefined
}

type CellRegistry = Map<string, HTMLDivElement>

type VirtualRowProps = Readonly<{
  node: ViewNode
  columns: readonly TableWindowColumn[]
  gridTemplateColumns: string
  rowHeight: number
  activeCol: number
  onCellClick: (row: number, col: number) => void
  registerCell: (key: string, el: HTMLDivElement | null) => void
}>

const VirtualRow = memo(function VirtualRow({
  node,
  columns,
  gridTemplateColumns,
  rowHeight,
  activeCol,
  onCellClick,
  registerCell,
}: VirtualRowProps): ReactElement {
  const rowIndex = typeof node.props.index === "number" ? node.props.index : 0
  const busy = node.props.busy === true
  const cells = (node.props.cells && typeof node.props.cells === "object" && !Array.isArray(node.props.cells)
    ? node.props.cells
    : undefined) as JsonObject | undefined

  const rowStyle: CSSProperties = {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: `${rowHeight}px`,
    transform: `translate3d(0, ${rowIndex * rowHeight}px, 0)`,
    display: "grid",
    gridTemplateColumns,
    boxSizing: "border-box",
    borderBlockEnd: "1px solid var(--genui-line, color-mix(in srgb, CanvasText 12%, transparent))",
    backgroundColor:
      rowIndex % 2 === 1
        ? "var(--genui-sunken, color-mix(in srgb, Canvas 97%, CanvasText 3%))"
        : "var(--genui-surface, Canvas)",
    contain: "layout style paint",
  }

  const cellLineHeight = `${Math.max(1, rowHeight - 1)}px`
  const children: ReactElement[] = new Array(columns.length)

  for (let c = 0; c < columns.length; c++) {
    const col = columns[c]
    const isActive = c === activeCol
    const key = `${rowIndex}:${c}`
    const raw = cells && Object.hasOwn(cells, col.key) ? cells[col.key] : null
    const text = busy ? (c === 0 ? "…" : "") : formatCell(raw)

    const cellStyle: CSSProperties = {
      display: "block",
      lineHeight: cellLineHeight,
      paddingInline: "12px",
      minWidth: 0,
      overflow: "hidden",
      whiteSpace: "nowrap",
      textOverflow: "ellipsis",
      boxSizing: "border-box",
      textAlign: col.align === "end" ? "end" : "start",
      fontVariantNumeric: col.align === "end" ? "tabular-nums" : undefined,
      color: busy ? "var(--genui-ink-soft, GrayText)" : "var(--genui-ink, CanvasText)",
      backgroundColor: isActive
        ? "var(--genui-accent-soft, color-mix(in srgb, Highlight 14%, transparent))"
        : undefined,
      outlineOffset: "-2px",
      cursor: "default",
    }

    children[c] = createElement(
      "div",
      {
        key: col.key,
        role: "gridcell",
        "aria-colindex": c + 1,
        tabIndex: isActive ? 0 : -1,
        "data-row": rowIndex,
        "data-col": c,
        style: cellStyle,
        ref: (el: HTMLDivElement | null) => registerCell(key, el),
        onMouseDown: (e: MouseEvent<HTMLDivElement>) => {
          if (e.button === 0) onCellClick(rowIndex, c)
        },
        onFocus: () => {
          if (!isActive) onCellClick(rowIndex, c)
        },
      },
      text,
    )
  }

  return createElement(
    "div",
    {
      role: "row",
      "aria-rowindex": rowIndex + 2,
      "data-row-id": node.id,
      style: rowStyle,
    },
    children,
  )
})

type PendingFocus = {
  row: number
  col: number
  dropPin: number | null
  targetFirst: number
  targetCount: number
  scrollTop: number | null
}

export function VirtualizedTable(props: VirtualizedTableProps): ReactElement {
  const { window: win } = props
  const height = props.height ?? DEFAULT_HEIGHT
  const rowHeight = props.rowHeight ?? DEFAULT_ROW_HEIGHT
  const announce = props.announce ?? defaultAnnounce

  if (typeof height !== "number" || !Number.isFinite(height) || height <= 0) {
    throw new RangeError("height must be a positive finite number.")
  }
  if (typeof rowHeight !== "number" || !Number.isFinite(rowHeight) || rowHeight < MIN_ROW_HEIGHT || rowHeight > MAX_ROW_HEIGHT) {
    throw new RangeError(`rowHeight must be between ${MIN_ROW_HEIGHT} and ${MAX_ROW_HEIGHT}.`)
  }

  const { session, surfaceId } = win
  const columns = useMemo(() => {
    const keys = windowCellKeys(win.columns)
    return win.columns.map((column, i) => ({ ...column, key: keys[i] }))
  }, [win.columns])
  const colCount = columns.length
  const headerHeight = rowHeight
  const bodyViewportHeight = Math.max(rowHeight, height - headerHeight)
  const visibleRows = Math.max(1, Math.floor(bodyViewportHeight / rowHeight))
  const maxWindowRows = computeMaxWindowRows(colCount)
  const windowCount = Math.min(maxWindowRows, visibleRows + OVERSCAN * 2)

  // Lightweight integer store version synced to this surface only.
  const storeRef = useRef<{ rev: number; lastView: SurfaceView | undefined; lastSurfaceRev: number }>({
    rev: 0,
    lastView: undefined,
    lastSurfaceRev: -2,
  })

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      return session.subscribe((change: SurfaceChange) => {
        if (change.surfaceId !== surfaceId) return
        storeRef.current.rev += 1
        onStoreChange()
      })
    },
    [session, surfaceId],
  )

  const getSnapshot = useCallback(() => {
    const view = session.surface(surfaceId)
    const sRev = view ? view.info().revision : -1
    if (view !== storeRef.current.lastView || sRev !== storeRef.current.lastSurfaceRev) {
      storeRef.current.lastView = view
      storeRef.current.lastSurfaceRev = sRev
      storeRef.current.rev += 1
    }
    return storeRef.current.rev
  }, [session, surfaceId])

  useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  const view = session.surface(surfaceId)
  const tableId = findTableId(view, surfaceId)
  const tableNode = tableId ? view?.getNode(tableId) : undefined
  const label = typeof tableNode?.props.label === "string" ? tableNode.props.label : "Table"
  const rowCount = typeof tableNode?.props.rowCount === "number" ? tableNode.props.rowCount : win.rowCount
  const rowIds = tableId && view ? view.getChildIds(tableId) : EMPTY_IDS

  const [active, setActive] = useState<{ row: number; col: number }>({ row: 0, col: 0 })
  const [announcement, setAnnouncement] = useState("")

  const activeRow = rowCount === 0 ? -1 : Math.min(active.row, rowCount - 1)
  const activeCol = Math.min(active.col, colCount - 1)

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const cellElsRef = useRef<CellRegistry>(new Map())
  const gridFocusedRef = useRef(false)
  const pendingFocusRef = useRef<PendingFocus | null>(null)
  const ignoreScrollAnnounceRef = useRef(false)
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const growthTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastGrowthAnnounceAtRef = useRef(0)
  const prevRowCountRef = useRef(rowCount)
  const announceRef = useRef(announce)
  announceRef.current = announce

  const registerCell = useCallback((key: string, el: HTMLDivElement | null) => {
    if (el) cellElsRef.current.set(key, el)
    else cellElsRef.current.delete(key)
  }, [])

  const { gridTemplateColumns, totalWidth, colOffsets, colWidths } = useMemo(() => {
    const widths: number[] = new Array(columns.length)
    const offsets: number[] = new Array(columns.length)
    const parts: string[] = new Array(columns.length)
    let sum = 0
    for (let i = 0; i < columns.length; i++) {
      const w = columns[i].width ?? DEFAULT_COL_WIDTH
      widths[i] = w
      offsets[i] = sum
      parts[i] = `minmax(${w}px, 1fr)`
      sum += w
    }
    return {
      gridTemplateColumns: parts.join(" "),
      totalWidth: sum,
      colOffsets: offsets,
      colWidths: widths,
    }
  }, [columns])

  const computeWindowForScroll = useCallback(
    (scrollTop: number, total: number): { first: number; count: number } => {
      if (total <= 0) return { first: 0, count: 0 }
      const firstVisible = Math.max(0, Math.floor(scrollTop / rowHeight))
      let first = Math.max(0, firstVisible - OVERSCAN)
      const count = Math.min(windowCount, total)
      if (first + count > total) first = Math.max(0, total - count)
      return { first, count }
    },
    [rowHeight, windowCount],
  )

  const ensureHorizontalVisible = useCallback(
    (scroller: HTMLDivElement, col: number) => {
      const left = colOffsets[col] ?? 0
      const width = colWidths[col] ?? DEFAULT_COL_WIDTH
      const right = left + width
      const viewLeft = scroller.scrollLeft
      const viewRight = viewLeft + scroller.clientWidth
      if (left < viewLeft) {
        scroller.scrollLeft = left
      } else if (right > viewRight) {
        scroller.scrollLeft = Math.max(0, right - scroller.clientWidth)
      }
    },
    [colOffsets, colWidths],
  )

  const scheduleScrollAnnouncement = useCallback(
    (scrollTop: number) => {
      if (scrollTimerRef.current !== null) clearTimeout(scrollTimerRef.current)
      scrollTimerRef.current = setTimeout(() => {
        scrollTimerRef.current = null
        const total = prevRowCountRef.current
        if (total <= 0) {
          setAnnouncement(announceRef.current(0, 0, 0))
          return
        }
        const firstVis = Math.min(total - 1, Math.max(0, Math.floor(scrollTop / rowHeight)))
        const lastVis = Math.min(total - 1, firstVis + visibleRows - 1)
        setAnnouncement(announceRef.current(firstVis + 1, lastVis + 1, total))
      }, SCROLL_ANNOUNCE_MS)
    },
    [rowHeight, visibleRows],
  )

  // Clean up timers on unmount.
  useEffect(() => {
    return () => {
      if (scrollTimerRef.current !== null) clearTimeout(scrollTimerRef.current)
      if (growthTimerRef.current !== null) clearTimeout(growthTimerRef.current)
    }
  }, [])

  // Handle initial window sync, rowCount growth/shrink, and two-step focus completion.
  useIsoLayoutEffect(() => {
    const scroller = scrollerRef.current
    const pending = pendingFocusRef.current

    if (pending) {
      pendingFocusRef.current = null
      const cell = cellElsRef.current.get(`${pending.row}:${pending.col}`)
      if (cell && (gridFocusedRef.current || (scroller && scroller.contains(document.activeElement)))) {
        cell.focus({ preventScroll: true })
      }
      if (scroller) {
        if (pending.scrollTop !== null && scroller.scrollTop !== pending.scrollTop) {
          ignoreScrollAnnounceRef.current = true
          scroller.scrollTop = pending.scrollTop
        }
        ensureHorizontalVisible(scroller, pending.col)
      }
      if (
        pending.dropPin !== null &&
        (pending.dropPin < pending.targetFirst || pending.dropPin >= pending.targetFirst + pending.targetCount)
      ) {
        win.show(pending.targetFirst, pending.targetCount, [pending.row])
      }
      if (rowCount === prevRowCountRef.current) return
    }

    const prevCount = prevRowCountRef.current
    prevRowCountRef.current = rowCount

    // Keep focus on the grid (never falling to document.body) when all rows disappear.
    if (rowCount === 0 && prevCount > 0) {
      if (scroller && (gridFocusedRef.current || scroller.contains(document.activeElement))) {
        scroller.focus({ preventScroll: true })
        gridFocusedRef.current = true
      }
      setAnnouncement(announceRef.current(0, 0, 0))
      return
    }

    // Recover active cell & focus immediately when the list shrinks below active.row.
    if (rowCount > 0 && active.row >= rowCount) {
      const clampedRow = rowCount - 1
      const scrollTop = scroller ? scroller.scrollTop : 0
      const actualBodyHeight = scroller ? Math.max(rowHeight, scroller.clientHeight - headerHeight) : bodyViewportHeight
      const desired = computeWindowForScroll(scrollTop, rowCount)
      const existingCell = cellElsRef.current.get(`${clampedRow}:${activeCol}`)
      const wasFocused = gridFocusedRef.current || Boolean(scroller && scroller.contains(document.activeElement))
      if (existingCell) {
        if (wasFocused) existingCell.focus({ preventScroll: true })
        setActive({ row: clampedRow, col: activeCol })
      } else {
        const nextScrollTop = Math.max(0, (clampedRow + 1) * rowHeight - actualBodyHeight)
        const nextWin = computeWindowForScroll(nextScrollTop, rowCount)
        if (wasFocused) {
          pendingFocusRef.current = {
            row: clampedRow,
            col: activeCol,
            dropPin: null,
            targetFirst: nextWin.first,
            targetCount: nextWin.count,
            scrollTop: nextScrollTop,
          }
        }
        win.show(nextWin.first, nextWin.count, [clampedRow])
        setActive({ row: clampedRow, col: activeCol })
      }
      if (desired.count > 0 && existingCell) {
        win.show(desired.first, desired.count, [clampedRow])
      }
      return
    }

    // Restore cell focus when rows return after the grid was empty while holding focus.
    let syncedWindow = false
    if (rowCount > 0 && prevCount === 0) {
      const wasFocused = gridFocusedRef.current || Boolean(scroller && scroller.contains(document.activeElement))
      const targetRow = Math.max(0, Math.min(active.row, rowCount - 1))
      const targetCol = activeCol
      const curScrollTop = scroller ? scroller.scrollTop : 0
      const actualBodyHeight = scroller ? Math.max(rowHeight, scroller.clientHeight - headerHeight) : bodyViewportHeight
      const rowTop = targetRow * rowHeight
      let targetScrollTop = curScrollTop
      if (rowTop < curScrollTop) {
        targetScrollTop = rowTop
      } else if (rowTop + rowHeight > curScrollTop + actualBodyHeight) {
        targetScrollTop = Math.max(0, rowTop + rowHeight - actualBodyHeight)
      }
      const nextWin = computeWindowForScroll(targetScrollTop, rowCount)
      if (wasFocused) {
        const existingCell = cellElsRef.current.get(`${targetRow}:${targetCol}`)
        if (existingCell) {
          existingCell.focus({ preventScroll: true })
          if (scroller && targetScrollTop !== curScrollTop) {
            ignoreScrollAnnounceRef.current = true
            scroller.scrollTop = targetScrollTop
          }
        } else {
          pendingFocusRef.current = {
            row: targetRow,
            col: targetCol,
            dropPin: null,
            targetFirst: nextWin.first,
            targetCount: nextWin.count,
            scrollTop: targetScrollTop !== curScrollTop ? targetScrollTop : null,
          }
        }
      }
      if (win.start !== nextWin.first || win.end !== Math.min(rowCount, nextWin.first + nextWin.count)) {
        win.show(nextWin.first, nextWin.count, [targetRow])
      }
      syncedWindow = true
    }

    // Ensure the visible window is populated on mount or after rowCount growth.
    if (rowCount > 0 && !syncedWindow) {
      const scrollTop = scroller ? scroller.scrollTop : 0
      const { first, count } = computeWindowForScroll(scrollTop, rowCount)
      const pins = activeRow >= 0 ? [activeRow] : []
      if (win.start !== first || win.end !== Math.min(rowCount, first + count)) {
        win.show(first, count, pins)
      }
    }

    // Throttled growth announcement (at most once every 2 seconds).
    if (rowCount > prevCount && prevCount >= 0) {
      const now = Date.now()
      const elapsed = now - lastGrowthAnnounceAtRef.current
      const emitGrowth = () => {
        lastGrowthAnnounceAtRef.current = Date.now()
        const total = prevRowCountRef.current
        if (total <= 0) {
          setAnnouncement(announceRef.current(0, 0, 0))
          return
        }
        const curScrollTop = scrollerRef.current ? scrollerRef.current.scrollTop : 0
        const firstVis = Math.min(total - 1, Math.max(0, Math.floor(curScrollTop / rowHeight)))
        const lastVis = Math.min(total - 1, firstVis + visibleRows - 1)
        setAnnouncement(announceRef.current(firstVis + 1, lastVis + 1, total))
      }
      if (elapsed >= GROWTH_ANNOUNCE_MS) {
        if (growthTimerRef.current !== null) {
          clearTimeout(growthTimerRef.current)
          growthTimerRef.current = null
        }
        emitGrowth()
      } else if (growthTimerRef.current === null) {
        growthTimerRef.current = setTimeout(() => {
          growthTimerRef.current = null
          emitGrowth()
        }, GROWTH_ANNOUNCE_MS - elapsed)
      }
    }
  })

  const handleCellClick = useCallback(
    (row: number, col: number) => {
      gridFocusedRef.current = true
      setActive((prev) => (prev.row === row && prev.col === col ? prev : { row, col }))
      const cell = cellElsRef.current.get(`${row}:${col}`)
      if (cell && document.activeElement !== cell) {
        cell.focus({ preventScroll: true })
      }
      // Keep the newly active row pinned on the surface.
      const scroller = scrollerRef.current
      if (scroller && rowCount > 0) {
        const { first, count } = computeWindowForScroll(scroller.scrollTop, rowCount)
        win.show(first, count, [row])
      }
    },
    [computeWindowForScroll, rowCount, win],
  )

  const handleScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget
      const { first, count } = computeWindowForScroll(el.scrollTop, rowCount)
      const pins = activeRow >= 0 ? [activeRow] : []
      win.show(first, count, pins)
      if (ignoreScrollAnnounceRef.current) {
        ignoreScrollAnnounceRef.current = false
        return
      }
      scheduleScrollAnnouncement(el.scrollTop)
    },
    [activeRow, computeWindowForScroll, rowCount, scheduleScrollAnnouncement, win],
  )

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (rowCount <= 0 || colCount <= 0) return
      const scroller = scrollerRef.current
      const isRtl = scroller && typeof getComputedStyle === "function" && getComputedStyle(scroller).direction === "rtl"
      const curRow = activeRow < 0 ? 0 : activeRow
      const curCol = activeCol
      const actualBodyHeight = scroller ? Math.max(rowHeight, scroller.clientHeight - headerHeight) : bodyViewportHeight
      const actualVisibleRows = Math.max(1, Math.floor(actualBodyHeight / rowHeight))
      const pageStep = Math.max(1, actualVisibleRows - 1)

      let nextRow = curRow
      let nextCol = curCol
      let handled = true

      switch (e.key) {
        case "ArrowDown":
          nextRow = Math.min(rowCount - 1, curRow + 1)
          break
        case "ArrowUp":
          nextRow = Math.max(0, curRow - 1)
          break
        case "ArrowRight":
          nextCol = isRtl ? Math.max(0, curCol - 1) : Math.min(colCount - 1, curCol + 1)
          break
        case "ArrowLeft":
          nextCol = isRtl ? Math.min(colCount - 1, curCol + 1) : Math.max(0, curCol - 1)
          break
        case "PageDown":
          nextRow = Math.min(rowCount - 1, curRow + pageStep)
          break
        case "PageUp":
          nextRow = Math.max(0, curRow - pageStep)
          break
        case "Home":
          nextCol = 0
          if (e.ctrlKey || e.metaKey) nextRow = 0
          break
        case "End":
          nextCol = colCount - 1
          if (e.ctrlKey || e.metaKey) nextRow = rowCount - 1
          break
        default:
          handled = false
      }

      if (!handled) return
      e.preventDefault()
      if (nextRow === curRow && nextCol === curCol) return

      gridFocusedRef.current = true
      const curScrollTop = scroller ? scroller.scrollTop : 0
      const rowTop = nextRow * rowHeight
      const rowBottom = rowTop + rowHeight
      let targetScrollTop = curScrollTop
      if (rowTop < curScrollTop) {
        targetScrollTop = rowTop
      } else if (rowBottom > curScrollTop + actualBodyHeight) {
        targetScrollTop = Math.max(0, rowBottom - actualBodyHeight)
      }

      const { first: targetFirst, count: targetCount } = computeWindowForScroll(targetScrollTop, rowCount)

      // Keep the old active row pinned alongside the destination row until focus moves in useLayoutEffect.
      const jumpPins = curRow !== nextRow ? [curRow, nextRow] : [nextRow]
      win.show(targetFirst, targetCount, jumpPins)

      pendingFocusRef.current = {
        row: nextRow,
        col: nextCol,
        dropPin: curRow !== nextRow ? curRow : null,
        targetFirst,
        targetCount,
        scrollTop: targetScrollTop !== curScrollTop ? targetScrollTop : null,
      }
      setActive({ row: nextRow, col: nextCol })
    },
    [activeCol, activeRow, bodyViewportHeight, colCount, computeWindowForScroll, headerHeight, rowCount, rowHeight, win],
  )

  const handleFocus = useCallback(() => {
    gridFocusedRef.current = true
  }, [])

  const handleBlur = useCallback((e: FocusEvent<HTMLDivElement>) => {
    const scroller = scrollerRef.current
    if (!scroller) {
      gridFocusedRef.current = false
      return
    }
    const next = e.relatedTarget as Node | null
    if (next && scroller.contains(next)) return
    gridFocusedRef.current = false
  }, [])

  // Build rows from view while checking if any visible row is busy.
  let hasBusyRow = false
  const rowElements: ReactElement[] = []
  if (view) {
    for (let i = 0; i < rowIds.length; i++) {
      const id = rowIds[i]
      const node = view.getNode(id)
      if (!node || node.type !== "row") continue
      if (node.props.busy === true) hasBusyRow = true
      const idx = typeof node.props.index === "number" ? node.props.index : i
      rowElements.push(
        createElement(VirtualRow, {
          key: id,
          node,
          columns,
          gridTemplateColumns,
          rowHeight,
          activeCol: idx === activeRow ? activeCol : -1,
          onCellClick: handleCellClick,
          registerCell,
        }),
      )
    }
  }

  const gridStyle: CSSProperties = {
    display: "block",
    position: "relative",
    height: `${height}px`,
    width: "100%",
    maxWidth: "100%",
    overflow: "auto",
    boxSizing: "border-box",
    scrollPaddingBlockStart: `${headerHeight}px`,
    scrollbarGutter: "stable",
    backgroundColor: "var(--genui-surface, Canvas)",
    color: "var(--genui-ink, CanvasText)",
    border: "1px solid var(--genui-line, color-mix(in srgb, CanvasText 18%, transparent))",
    borderRadius: "var(--genui-radius, 8px)",
    fontFamily: "var(--genui-font, system-ui, -apple-system, BlinkMacSystemFont, sans-serif)",
    fontSize: "var(--genui-text-sm, 0.875rem)",
    lineHeight: 1.4,
  }

  const headerRowStyle: CSSProperties = {
    position: "sticky",
    top: 0,
    zIndex: 2,
    display: "grid",
    gridTemplateColumns,
    width: `${totalWidth}px`,
    minWidth: "100%",
    height: `${headerHeight}px`,
    boxSizing: "border-box",
    backgroundColor: "var(--genui-sunken, color-mix(in srgb, Canvas 93%, CanvasText 7%))",
    borderBlockEnd: "1px solid var(--genui-line, color-mix(in srgb, CanvasText 22%, transparent))",
    color: "var(--genui-ink-soft, CanvasText)",
    fontWeight: 600,
    fontSize: "var(--genui-text-xs, 0.75rem)",
    letterSpacing: "0.02em",
  }

  const headerLineHeight = `${Math.max(1, headerHeight - 1)}px`
  const headerCells: ReactElement[] = columns.map((col, idx) =>
    createElement(
      "div",
      {
        key: col.key,
        role: "columnheader",
        "aria-colindex": idx + 1,
        style: {
          display: "block",
          lineHeight: headerLineHeight,
          paddingInline: "12px",
          minWidth: 0,
          overflow: "hidden",
          whiteSpace: "nowrap",
          textOverflow: "ellipsis",
          boxSizing: "border-box",
          textAlign: col.align === "end" ? "end" : "start",
        } satisfies CSSProperties,
      },
      col.label,
    ),
  )

  const rowGroupStyle: CSSProperties = {
    position: "relative",
    width: `${totalWidth}px`,
    minWidth: "100%",
    height: `${rowCount * rowHeight}px`,
    boxSizing: "border-box",
  }

  const gridEl = createElement(
    "div",
    {
      ref: scrollerRef,
      role: "grid",
      tabIndex: -1,
      "aria-label": label,
      "aria-rowcount": rowCount + 1,
      "aria-colcount": colCount,
      ...(hasBusyRow ? { "aria-busy": "true" } : {}),
      "data-surface-id": surfaceId,
      "data-virtual-table": "",
      style: { ...gridStyle, outlineOffset: "-2px" },
      onScroll: handleScroll,
      onKeyDown: handleKeyDown,
      onFocus: handleFocus,
      onBlur: handleBlur,
    },
    createElement("div", { role: "row", "aria-rowindex": 1, style: headerRowStyle }, headerCells),
    createElement("div", { role: "rowgroup", style: rowGroupStyle }, rowElements),
  )

  const statusEl = createElement(
    "div",
    {
      role: "status",
      "aria-live": "polite",
      style: SR_ONLY_STYLE,
    },
    announcement,
  )

  return createElement(Fragment, null, gridEl, statusEl)
}
