import {
  Fragment,
  createElement,
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react"
import type { PlainTableColumn, PlainTableModel, PlainTableRow } from "./plain-table-types.ts"
import type { SurfaceChange, SurfaceInfo, SurfaceSession, SurfaceView, ViewNode, WireRoot } from "./surface-types.ts"

export type ComparableTableCardProps = Readonly<{
  /** What a screen reader hears after a sort. Default: English. `sort` is "none" for the original order. */
  announce?: (column: string, sort: "ascending" | "descending" | "none") => string
  /** Draws the message of a failed surface in place of the default alert. Return null when the page says it already. */
  renderAlert?: (info: SurfaceInfo) => ReactNode
}> & (
  | Readonly<{ table: PlainTableModel; session?: undefined; surfaceId?: undefined; nodeId?: undefined }>
  /** Follows the surface. `nodeId` names the table. Default: the first `table` in document order. */
  | Readonly<{ session: SurfaceSession; surfaceId: string; nodeId?: string; table?: undefined }>
)

type SortDirection = "ascending" | "descending"
type SortState = Readonly<{ key: string; direction: SortDirection }>
type SurfaceToken = Readonly<{ view: SurfaceView; snap: WireRoot; info: SurfaceInfo }>
type TableIdentity = Readonly<{
  mode: "table" | "session"
  session: SurfaceSession | undefined
  view: SurfaceView | undefined
  surfaceId: string | undefined
  nodeId: string | undefined
  epoch: string
  tableSig: string
}>

function sameIdentity(a: TableIdentity, b: TableIdentity): boolean {
  return (
    a.mode === b.mode &&
    a.session === b.session &&
    a.view === b.view &&
    a.surfaceId === b.surfaceId &&
    a.nodeId === b.nodeId &&
    a.epoch === b.epoch &&
    a.tableSig === b.tableSig
  )
}

function tableSignature(model: PlainTableModel): string {
  let sig = model.label
  for (let i = 0; i < model.columns.length; i++) {
    const col = model.columns[i]
    sig += `\0${col.key}:${col.label}`
  }
  return sig
}

const NOOP = (): void => {}
const tokenCache = new WeakMap<SurfaceView, SurfaceToken>()

function getSurfaceToken(view: SurfaceView | undefined): SurfaceToken | undefined {
  if (!view) return undefined
  const snap = view.snapshot()
  const info = view.info()
  const prev = tokenCache.get(view)
  if (prev && prev.snap === snap && prev.info === info) return prev
  const next: SurfaceToken = { view, snap, info }
  tokenCache.set(view, next)
  return next
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function readComparableValue(values: unknown, key: string): number | undefined {
  if (!isRecord(values) || !Object.hasOwn(values, key)) return undefined
  const raw = values[key]
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : undefined
}

function readCellText(cells: unknown, key: string): string {
  if (!isRecord(cells) || !Object.hasOwn(cells, key)) return ""
  const raw = cells[key]
  if (typeof raw === "string") return raw
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw)
  if (typeof raw === "boolean") return String(raw)
  return ""
}

function findFirstTable(view: SurfaceView): ViewNode | undefined {
  const stack: string[] = []
  const rootKids = view.getChildIds(view.id)
  for (let i = rootKids.length - 1; i >= 0; i--) stack.push(rootKids[i])
  while (stack.length > 0) {
    const id = stack.pop()!
    const node = view.getNode(id)
    if (!node) continue
    if (node.type === "table") return node
    const kids = view.getChildIds(id)
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
  }
  return undefined
}

function readSurfaceTable(token: SurfaceToken, nodeId: string | undefined): PlainTableModel | null {
  const { view, info } = token
  const tableNode = nodeId !== undefined ? view.getNode(nodeId) : findFirstTable(view)
  if (!tableNode || tableNode.type !== "table") return null

  const label = typeof tableNode.props.label === "string" && tableNode.props.label.length > 0
    ? tableNode.props.label
    : "Table"

  const rawCols = Array.isArray(tableNode.props.columns) ? tableNode.props.columns : []
  const seenKeys = new Set<string>()
  const columns: PlainTableColumn[] = []
  for (let i = 0; i < rawCols.length; i++) {
    const item = rawCols[i]
    if (!isRecord(item) || typeof item.key !== "string" || item.key.length === 0 || seenKeys.has(item.key)) continue
    seenKeys.add(item.key)
    columns.push({
      key: item.key,
      label: typeof item.label === "string" ? item.label : item.key,
      align: item.align === "end" ? "end" : "start",
      ...(typeof item.unit === "string" ? { unit: item.unit } : {}),
    })
  }

  const childIds = view.getChildIds(tableNode.id)
  const rows: PlainTableRow[] = []
  for (let i = 0; i < childIds.length; i++) {
    const child = view.getNode(childIds[i])
    if (!child || child.type !== "row") continue
    const cells: Record<string, string> = {}
    const values: Record<string, number> = {}
    for (let j = 0; j < columns.length; j++) {
      const col = columns[j]
      cells[col.key] = readCellText(child.props.cells, col.key)
      if (col.unit !== undefined) {
        const val = readComparableValue(child.props.values, col.key)
        if (val !== undefined) values[col.key] = val
      }
    }
    rows.push({ id: child.id, cells, values })
  }

  return {
    surfaceId: info.id,
    epoch: info.epoch ?? "",
    label,
    columns,
    rows,
  }
}

function defaultAnnouncement(column: string, sort: "ascending" | "descending" | "none"): string {
  if (sort === "ascending") return `Sorted by ${column}, ascending.`
  if (sort === "descending") return `Sorted by ${column}, descending.`
  return `${column}: original order.`
}

function formatPercent(value: number, max: number): string {
  if (max <= 0 || value <= 0) return "0%"
  const pct = Math.max(0, Math.min(100, (value / max) * 100))
  return `${Number(pct.toFixed(6))}%`
}

const LINE_COLOR = "var(--genui-line, color-mix(in srgb, CanvasText 16%, transparent))"
const SOFT_INK = "var(--genui-ink-soft, color-mix(in srgb, CanvasText 72%, Canvas))"

const CARD_STYLE: CSSProperties = {
  boxSizing: "border-box",
  display: "block",
  inlineSize: "100%",
  maxInlineSize: "100%",
  minInlineSize: 0,
  background: "var(--genui-surface, Canvas)",
  color: "var(--genui-ink, CanvasText)",
  border: `1px solid ${LINE_COLOR}`,
  borderRadius: "var(--genui-radius-lg, 12px)",
  boxShadow: "var(--genui-shadow, none)",
  fontFamily: 'var(--genui-font, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif)',
  fontSize: "var(--genui-text-sm, 14px)",
  lineHeight: 1.45,
  overflow: "hidden",
}

const SCROLL_BOX_STYLE: CSSProperties = {
  display: "block",
  inlineSize: "100%",
  maxInlineSize: "100%",
  overflowX: "auto",
  boxSizing: "border-box",
  borderRadius: "inherit",
  outlineOffset: "-2px",
}

const TABLE_STYLE: CSSProperties = {
  inlineSize: "100%",
  borderCollapse: "collapse",
  borderSpacing: 0,
  textAlign: "start",
  color: "inherit",
  background: "transparent",
  fontVariantNumeric: "tabular-nums",
}

const PLAIN_TABLE_STYLE: CSSProperties = {
  ...TABLE_STYLE,
  fontFamily: 'var(--genui-font, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif)',
  fontSize: "var(--genui-text-sm, 14px)",
  lineHeight: 1.45,
  color: "var(--genui-ink, CanvasText)",
}

const CAPTION_STYLE: CSSProperties = {
  captionSide: "top",
  textAlign: "start",
  paddingBlock: "var(--genui-space-3, 12px)",
  paddingInline: "var(--genui-space-4, 16px)",
  fontSize: "var(--genui-text-md, 15px)",
  fontWeight: 600,
  lineHeight: 1.35,
  letterSpacing: "-0.01em",
  color: "var(--genui-ink, CanvasText)",
  borderBottom: `1px solid ${LINE_COLOR}`,
}

const PLAIN_CAPTION_STYLE: CSSProperties = {
  captionSide: "top",
  textAlign: "start",
  paddingBlockEnd: "var(--genui-space-2, 8px)",
  fontSize: "var(--genui-text-md, 15px)",
  fontWeight: 600,
  lineHeight: 1.35,
  color: "var(--genui-ink, CanvasText)",
}

const HEADER_BASE_STYLE: CSSProperties = {
  paddingBlock: "10px",
  paddingInline: "var(--genui-space-4, 16px)",
  fontSize: "var(--genui-text-sm, 13px)",
  fontWeight: 500,
  lineHeight: 1.35,
  color: SOFT_INK,
  verticalAlign: "middle",
  whiteSpace: "nowrap",
  borderBottom: `1px solid ${LINE_COLOR}`,
}

const SORT_HEADER_CELL_STYLE: CSSProperties = {
  padding: 0,
  fontSize: "var(--genui-text-sm, 13px)",
  fontWeight: 500,
  lineHeight: 1.35,
  verticalAlign: "middle",
  borderBottom: `1px solid ${LINE_COLOR}`,
}

const ROW_HEADER_STYLE: CSSProperties = {
  paddingBlock: "var(--genui-space-3, 12px)",
  paddingInline: "var(--genui-space-4, 16px)",
  minInlineSize: "88px",
  fontWeight: 500,
  textAlign: "start",
  verticalAlign: "middle",
  color: "var(--genui-ink, CanvasText)",
}

const TEXT_CELL_STYLE: CSSProperties = {
  paddingBlock: "var(--genui-space-3, 12px)",
  paddingInline: "var(--genui-space-4, 16px)",
  verticalAlign: "middle",
  color: "var(--genui-ink, CanvasText)",
}

const BAR_TRACK_STYLE: CSSProperties = {
  display: "block",
  inlineSize: "100%",
  marginBlockStart: "6px",
  lineHeight: 0,
  border: "1px solid transparent",
  borderRadius: "3px",
  boxSizing: "border-box",
  background: "var(--genui-sunken, color-mix(in srgb, CanvasText 10%, transparent))",
  backgroundClip: "padding-box",
}

const ALERT_STYLE: CSSProperties = {
  margin: 0,
  paddingBlock: "var(--genui-space-3, 12px)",
  paddingInline: "var(--genui-space-4, 16px)",
  borderTop: "1px solid var(--genui-negative, currentColor)",
  background: "var(--genui-negative-soft, Canvas)",
  color: "var(--genui-negative, CanvasText)",
  fontSize: "var(--genui-text-sm, 13px)",
  lineHeight: 1.4,
}

const SR_ONLY_STYLE: CSSProperties = {
  position: "absolute",
  inlineSize: "1px",
  blockSize: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  border: 0,
}

export function ComparableTableCard(props: ComparableTableCardProps): ReactElement | null {
  const { announce, renderAlert } = props
  const directTable = "table" in props ? props.table : undefined
  const session = "session" in props ? props.session : undefined
  const surfaceId = "surfaceId" in props ? props.surfaceId : undefined
  const nodeId = "nodeId" in props ? props.nodeId : undefined

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!session || !surfaceId) return NOOP
      return session.subscribe((change: SurfaceChange) => {
        if (change.surfaceId === surfaceId) onChange()
      })
    },
    [session, surfaceId],
  )

  const getSnapshot = (): SurfaceToken | undefined =>
    session && surfaceId ? getSurfaceToken(session.surface(surfaceId)) : undefined

  const token = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  const surfaceModel = useMemo(
    () => (token && token.info.missing.length === 0 ? readSurfaceTable(token, nodeId) : null),
    [token, nodeId],
  )

  const model = directTable ?? surfaceModel

  const currentIdentity: TableIdentity = directTable
    ? {
        mode: "table",
        session: undefined,
        view: undefined,
        surfaceId: directTable.surfaceId,
        nodeId: undefined,
        epoch: directTable.epoch,
        tableSig: tableSignature(directTable),
      }
    : {
        mode: "session",
        session,
        view: token?.view,
        surfaceId,
        nodeId,
        epoch: token?.info.epoch ?? "",
        tableSig: "",
      }

  const [local, setLocal] = useState<{
    id: TableIdentity
    sort: SortState | null
    statusText: string
  }>(() => ({ id: currentIdentity, sort: null, statusText: "" }))

  const identityChanged = !sameIdentity(local.id, currentIdentity)
  if (identityChanged) {
    setLocal({ id: currentIdentity, sort: null, statusText: "" })
  }
  const sort = identityChanged ? null : local.sort
  const statusText = identityChanged ? "" : local.statusText

  const columns = useMemo(() => {
    if (!model) return []
    const seen = new Set<string>()
    const out: PlainTableColumn[] = []
    for (let i = 0; i < model.columns.length; i++) {
      const col = model.columns[i]
      if (!col || typeof col.key !== "string" || col.key.length === 0 || seen.has(col.key)) continue
      seen.add(col.key)
      out.push(col)
    }
    return out
  }, [model])

  const comparableKeys = useMemo(() => {
    const keys = new Set<string>()
    for (let i = 0; i < columns.length; i++) {
      const col = columns[i]
      if (typeof col.unit === "string") keys.add(col.key)
    }
    return keys
  }, [columns])

  const activeSort = sort && comparableKeys.has(sort.key) ? sort : null

  const maxByColumn = useMemo(() => {
    const maxima = new Map<string, number>()
    if (!model || comparableKeys.size === 0) return maxima
    for (const key of comparableKeys) maxima.set(key, 0)
    for (let i = 0; i < model.rows.length; i++) {
      const row = model.rows[i]
      for (const key of comparableKeys) {
        const val = readComparableValue(row.values, key)
        if (val !== undefined && val > maxima.get(key)!) maxima.set(key, val)
      }
    }
    return maxima
  }, [model, comparableKeys])

  const displayRows = useMemo(() => {
    if (!model) return []
    if (!activeSort) return model.rows
    const { key, direction } = activeSort
    const factor = direction === "ascending" ? 1 : -1
    return model.rows
      .map((row, index) => ({ row, index, value: readComparableValue(row.values, key) }))
      .sort((a, b) => {
        const aHas = a.value !== undefined
        const bHas = b.value !== undefined
        if (aHas && bHas) {
          if (a.value! !== b.value!) return (a.value! - b.value!) * factor
          return a.index - b.index
        }
        if (aHas) return -1
        if (bHas) return 1
        return a.index - b.index
      })
      .map((entry) => entry.row)
  }, [model, activeSort])

  if (!directTable) {
    if (!token) return null
    if (token.info.missing.length > 0) {
      return createElement(
        "p",
        { "data-surface-fallback": "true" },
        token.info.fallback || "Unsupported surface requirements.",
      )
    }
  }

  const failedInfo = !directTable && token?.info.status === "failed" ? token.info : null
  const alertNode: ReactNode =
    failedInfo === null
      ? null
      : renderAlert
        ? renderAlert(failedInfo)
        : createElement(
            "p",
            { role: "alert", "data-comparable-alert": "true", style: ALERT_STYLE },
            failedInfo.error ? `${failedInfo.error.code}: ${failedInfo.error.message}` : "Surface failed.",
          )

  if (!model) {
    return alertNode === null || alertNode === undefined || typeof alertNode === "boolean"
      ? null
      : createElement(Fragment, null, alertNode)
  }

  const streaming = !directTable && token?.info.status === "streaming"
  const isComparable = comparableKeys.size > 0
  const showCaption = Boolean(model.label && model.label !== "Table")

  const handleSort = (col: PlainTableColumn): void => {
    let next: SortState | null
    let nextDir: "ascending" | "descending" | "none"
    if (!activeSort || activeSort.key !== col.key) {
      next = { key: col.key, direction: "ascending" }
      nextDir = "ascending"
    } else if (activeSort.direction === "ascending") {
      next = { key: col.key, direction: "descending" }
      nextDir = "descending"
    } else {
      next = null
      nextDir = "none"
    }
    const nextStatus = announce ? announce(col.label, nextDir) : defaultAnnouncement(col.label, nextDir)
    setLocal({ id: currentIdentity, sort: next, statusText: nextStatus })
  }

  const headCells = columns.map((col) => {
    const colComparable = comparableKeys.has(col.key)
    const alignEnd = col.align === "end" || colComparable
    if (!colComparable) {
      return createElement(
        "th",
        {
          key: col.key,
          scope: "col",
          style: { ...HEADER_BASE_STYLE, textAlign: alignEnd ? "end" : "start" },
        },
        col.label,
      )
    }
    const dir: "ascending" | "descending" | "none" =
      activeSort && activeSort.key === col.key ? activeSort.direction : "none"
    const isSorted = dir !== "none"
    const glyph = dir === "ascending" ? "↑" : dir === "descending" ? "↓" : "↕"
    const buttonStyle: CSSProperties = {
      display: "flex",
      alignItems: "center",
      justifyContent: alignEnd ? "flex-end" : "flex-start",
      gap: "6px",
      inlineSize: "100%",
      minBlockSize: "44px",
      minInlineSize: "44px",
      paddingBlock: "10px",
      paddingInline: "var(--genui-space-4, 16px)",
      boxSizing: "border-box",
      margin: 0,
      border: 0,
      borderRadius: 0,
      background: isSorted ? "var(--genui-accent-soft, color-mix(in srgb, CanvasText 6%, transparent))" : "transparent",
      color: isSorted ? "var(--genui-ink, CanvasText)" : SOFT_INK,
      font: "inherit",
      fontWeight: 500,
      lineHeight: 1.35,
      whiteSpace: "nowrap",
      cursor: "pointer",
      textAlign: alignEnd ? "end" : "start",
      outlineOffset: "-2px",
    }
    const iconStyle: CSSProperties = {
      display: "inline-block",
      inlineSize: "1em",
      textAlign: "center",
      flexShrink: 0,
      color: isSorted ? "var(--genui-accent, currentColor)" : "inherit",
      fontWeight: isSorted ? 700 : undefined,
      opacity: 1,
    }
    return createElement(
      "th",
      {
        key: col.key,
        scope: "col",
        "aria-sort": dir,
        style: SORT_HEADER_CELL_STYLE,
      },
      createElement(
        "button",
        {
          type: "button",
          onClick: () => handleSort(col),
          style: buttonStyle,
        },
        createElement("span", null, col.label),
        createElement("span", { "aria-hidden": "true", style: iconStyle }, glyph),
      ),
    )
  })

  const bodyRows = displayRows.map((row, rowIndex) => {
    const isLast = rowIndex === displayRows.length - 1
    const rowBorder = isLast ? "none" : `1px solid ${LINE_COLOR}`
    return createElement(
      "tr",
      { key: row.id, "data-row-id": row.id },
      columns.map((col, colIndex) => {
        const text = readCellText(row.cells, col.key)
        const colComparable = comparableKeys.has(col.key)
        const isRowHeader = colIndex === 0

        if (!colComparable) {
          const base = isRowHeader ? ROW_HEADER_STYLE : TEXT_CELL_STYLE
          return createElement(
            isRowHeader ? "th" : "td",
            {
              key: col.key,
              ...(isRowHeader ? { scope: "row" } : {}),
              style: {
                ...base,
                textAlign: col.align === "end" ? "end" : "start",
                borderBottom: rowBorder,
              },
            },
            text,
          )
        }

        const val = readComparableValue(row.values, col.key)
        const max = maxByColumn.get(col.key) ?? 0
        const cellStyle: CSSProperties = {
          ...(isRowHeader ? ROW_HEADER_STYLE : TEXT_CELL_STYLE),
          textAlign: "end",
          fontVariantNumeric: "tabular-nums",
          whiteSpace: "nowrap",
          minInlineSize: "96px",
          borderBottom: rowBorder,
        }

        const barElement =
          val !== undefined
            ? createElement(
                "span",
                { "aria-hidden": "true", style: BAR_TRACK_STYLE },
                createElement("span", {
                  "data-bar": "",
                  "aria-hidden": "true",
                  style: {
                    display: "block",
                    blockSize: 0,
                    inlineSize: formatPercent(val, max),
                    borderBlockStart: "6px solid var(--genui-accent, currentColor)",
                    borderRadius: "3px",
                    boxSizing: "border-box",
                  },
                }),
              )
            : null

        return createElement(
          isRowHeader ? "th" : "td",
          {
            key: col.key,
            ...(isRowHeader ? { scope: "row" } : {}),
            ...(val !== undefined ? { "data-value": String(val) } : {}),
            style: cellStyle,
          },
          createElement("span", null, text),
          barElement,
        )
      }),
    )
  })

  const tableEl = createElement(
    "table",
    {
      "aria-busy": streaming ? "true" : undefined,
      style: isComparable ? TABLE_STYLE : PLAIN_TABLE_STYLE,
    },
    showCaption
      ? createElement("caption", { style: isComparable ? CAPTION_STYLE : PLAIN_CAPTION_STYLE }, model.label)
      : null,
    createElement("thead", null, createElement("tr", null, headCells)),
    createElement("tbody", null, bodyRows),
  )

  if (!isComparable) {
    return alertNode ? createElement(Fragment, null, tableEl, alertNode) : tableEl
  }

  return createElement(
    "section",
    {
      "data-comparable-table": "",
      "data-comparable-card": "",
      "data-surface-id": model.surfaceId,
      style: CARD_STYLE,
    },
    createElement(
      "div",
      {
        role: "region",
        tabIndex: 0,
        "aria-label": model.label || "Table",
        style: SCROLL_BOX_STYLE,
      },
      tableEl,
    ),
    alertNode,
    createElement("span", { role: "status", style: SR_ONLY_STYLE }, statusText),
  )
}
