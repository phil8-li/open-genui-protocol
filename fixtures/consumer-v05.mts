// Copy to the clean consumer directory after installing the packed tarball with React.
// Tests v0.5.0 public API: compilePlainTable, validateSurface, ComparableTableCard, createTableWindow, and VirtualizedTable.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  PLAIN_TABLE_LIMITS,
  compilePlainTable,
  type PlainTableModel,
  type PlainTableResult,
} from "@phil8-li/open-genui-protocol/compile"
import {
  ComparableTableCard,
  VirtualizedTable,
  createTableWindow,
  type ComparableTableCardProps,
  type TableWindow,
  type TableWindowColumn,
  type VirtualizedTableProps,
} from "@phil8-li/open-genui-protocol/react"
import {
  createSurfaceSession,
  type SurfaceCandidate,
  type SurfaceVerdict,
} from "@phil8-li/open-genui-protocol/surface"

// 1. compilePlainTable + validateSurface
const compiled: PlainTableResult = compilePlainTable(`
| Route | Time | Fare |
| --- | ---: | ---: |
| Tram 4 | 24 min | $2.50 |
| Bus 9 | 31 min | $2.00 |
`, { surfaceId: "routes" })

if (!compiled.ok || PLAIN_TABLE_LIMITS.maxRows !== 1_000) {
  throw new Error("Expected compiled plain table")
}
const model: PlainTableModel = compiled.table

let rejectNext = false
const validateSurface = (candidate: SurfaceCandidate): SurfaceVerdict => {
  if (rejectNext && candidate.size > 0) {
    return { ok: false, code: "policy_refusal", message: "blocked by host" }
  }
  return true
}

const session = createSurfaceSession({ validateSurface })
for (const event of compiled.events) {
  const res = session.receive(event)
  if (res.outcome !== "applied") throw new Error(`Expected applied, got ${res.outcome}`)
}

rejectNext = true
const rejected = session.receive({
  v: 2,
  type: "surface.updated",
  data: {
    surfaceId: "routes",
    epoch: model.epoch,
    baseRevision: 1,
    nextRevision: 2,
    patch: [{ op: "set", nodeId: "t", props: { label: "Changed" } }],
  },
})
if (rejected.outcome !== "rejected" || rejected.code !== "validation_failed") {
  throw new Error("Expected validation_failed rollback")
}
if (session.surface("routes")?.getNode("t")?.props.label !== "Table") {
  throw new Error("Expected atomic rollback of label")
}

// 2. ComparableTableCard (both direct model and live session)
const directProps: ComparableTableCardProps = { table: model }
const directHtml = renderToStaticMarkup(createElement(ComparableTableCard, directProps))
const sessionHtml = renderToStaticMarkup(createElement(ComparableTableCard, { session, surfaceId: "routes" }))
if (!directHtml.includes("aria-sort=\"none\"") || !sessionHtml.includes("Tram 4")) {
  throw new Error("Expected ComparableTableCard markup")
}

// 3. createTableWindow + VirtualizedTable
const gridSession = createSurfaceSession()
const columns: readonly TableWindowColumn[] = [
  { key: "c1", label: "Item" },
  { key: "c2", label: "Score", align: "end" },
]
const win: TableWindow = createTableWindow({
  session: gridSession,
  surfaceId: "big-grid",
  label: "Scores",
  columns,
  rowCount: 100_000,
  readRows: (start, end) =>
    Array.from({ length: end - start }, (_, i) => [`Row ${start + i + 1}`, (start + i + 1) * 2]),
})
if (!win.show(0, 30) || win.end !== 30) throw new Error("Expected table window show")
const gridProps: VirtualizedTableProps = { window: win, height: 360, rowHeight: 36 }
const gridHtml = renderToStaticMarkup(createElement(VirtualizedTable, gridProps))
if (!gridHtml.includes('role="grid"') || !gridHtml.includes('aria-rowcount="100001"') ||
    !gridHtml.includes('aria-rowindex="1"') || !gridHtml.includes('aria-rowindex="2"')) {
  throw new Error("Expected VirtualizedTable ARIA grid markup")
}
win.dispose()
