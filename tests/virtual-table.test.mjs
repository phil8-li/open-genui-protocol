import test from "node:test"
import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { DEFAULT_LIMITS, createSurfaceSession } from "../dist/surface.js"
import { createTableWindow } from "../dist/table-window.js"
import { VirtualizedTable } from "../dist/react-virtual-table.js"

// ---------------------------------------------------------------- synthetic bookstore inventory data

const COLUMNS_10 = Object.freeze([
  { key: "c1", label: "Catalog ID", width: 120 },
  { key: "c2", label: "Title", width: 200 },
  { key: "c3", label: "Author", width: 160 },
  { key: "c4", label: "Section", width: 130 },
  { key: "c5", label: "Edition", width: 110 },
  { key: "c6", label: "Pages", align: "end", width: 100 },
  { key: "c7", label: "Price", align: "end", width: 110 },
  { key: "c8", label: "In Stock", align: "end", width: 100 },
  { key: "c9", label: "Shelf", width: 110 },
  { key: "c10", label: "Status", width: 120 },
])

const SECTIONS = ["Fiction", "History", "Science", "Poetry", "Travel", "Essays"]
const STATUSES = ["Available", "Reserved", "Restocking", "Display"]

function makeBookRow(index, override) {
  const base = [
    `BK-${String(index + 1).padStart(6, "0")}`,
    `Reading Notes Vol. ${index + 1}`,
    `Author ${(index % 500) + 1}`,
    SECTIONS[index % SECTIONS.length],
    `Ed. ${(index % 5) + 1}`,
    120 + (index % 480),
    `$${(9.5 + (index % 40) * 0.75).toFixed(2)}`,
    index % 95,
    `A${(index % 12) + 1}-${(index % 30) + 1}`,
    STATUSES[index % STATUSES.length],
  ]
  return override ? override(base) : base
}

function createMonitoredSession() {
  const session = createSurfaceSession()
  assert.equal(session.hello().limits.maxNodes, DEFAULT_LIMITS.maxNodes)
  assert.equal(session.hello().limits.maxOps, DEFAULT_LIMITS.maxOps)
  assert.equal(session.hello().limits.maxEventBytes, DEFAULT_LIMITS.maxEventBytes)

  const stats = {
    events: 0,
    maxPatchOps: 0,
    maxSurfaceNodes: 0,
    rejections: 0,
    outcomes: [],
  }
  const origReceive = session.receive.bind(session)
  session.receive = (raw) => {
    stats.events += 1
    if (raw && typeof raw === "object" && raw.type === "surface.updated") {
      const len = raw.data?.patch?.length ?? 0
      if (len > stats.maxPatchOps) stats.maxPatchOps = len
      assert.ok(len >= 1 && len <= DEFAULT_LIMITS.maxOps, `patch length ${len} exceeded maxOps`)
    }
    const res = origReceive(raw)
    stats.outcomes.push(res.outcome)
    if (res.outcome === "rejected") stats.rejections += 1
    if (res.surfaceId) {
      const view = session.surface(res.surfaceId)
      if (view && view.size > stats.maxSurfaceNodes) {
        stats.maxSurfaceNodes = view.size
      }
      if (view) {
        assert.ok(view.size <= DEFAULT_LIMITS.maxNodes, `surface size ${view.size} exceeded maxNodes`)
      }
    }
    return res
  }
  return { session, stats }
}

// ---------------------------------------------------------------- tests

test("option and argument validation throws RangeError for invalid inputs", () => {
  const session = createSurfaceSession()
  const readRows = (s, e) => Array.from({ length: e - s }, (_, i) => makeBookRow(s + i))

  assert.throws(() => createTableWindow({ session, surfaceId: "", label: "Books", columns: COLUMNS_10, rowCount: 10, readRows }), RangeError)
  assert.throws(() => createTableWindow({ session, surfaceId: "bad id!", label: "Books", columns: COLUMNS_10, rowCount: 10, readRows }), RangeError)
  assert.throws(() => createTableWindow({ session, surfaceId: "g1", epoch: "bad epoch", label: "Books", columns: COLUMNS_10, rowCount: 10, readRows }), RangeError)
  assert.throws(() => createTableWindow({ session, surfaceId: "g1", label: "", columns: COLUMNS_10, rowCount: 10, readRows }), RangeError)
  assert.throws(() => createTableWindow({ session, surfaceId: "g1", label: "Books", columns: [], rowCount: 10, readRows }), RangeError)
  assert.throws(() => createTableWindow({
    session,
    surfaceId: "g1",
    label: "Books",
    columns: Array.from({ length: 51 }, (_, i) => ({ key: `c${i}`, label: `Col ${i}` })),
    rowCount: 10,
    readRows,
  }), RangeError)
  assert.throws(() => createTableWindow({
    session,
    surfaceId: "g1",
    label: "Books",
    columns: [{ key: "c1", label: "A" }, { key: "c1", label: "B" }],
    rowCount: 10,
    readRows,
  }), RangeError)
  assert.throws(() => createTableWindow({
    session,
    surfaceId: "g1",
    label: "Books",
    columns: [{ key: "c1", label: "A", align: "center" }],
    rowCount: 10,
    readRows,
  }), RangeError)
  assert.throws(() => createTableWindow({
    session,
    surfaceId: "g1",
    label: "Books",
    columns: [{ key: "c1", label: "A", width: 0 }],
    rowCount: 10,
    readRows,
  }), RangeError)
  assert.throws(() => createTableWindow({ session, surfaceId: "g1", label: "Books", columns: COLUMNS_10, rowCount: -1, readRows }), RangeError)
  assert.throws(() => createTableWindow({ session, surfaceId: "g1", label: "Books", columns: COLUMNS_10, rowCount: 300_001, readRows }), RangeError)
  assert.throws(() => createTableWindow({ session, surfaceId: "g1", label: "Books", columns: COLUMNS_10, rowCount: 1.5, readRows }), RangeError)

  const win = createTableWindow({ session, surfaceId: "g1", label: "Books", columns: COLUMNS_10, rowCount: 100, readRows })
  assert.throws(() => win.show(-1, 10), RangeError)
  assert.throws(() => win.show(0, -1), RangeError)
  assert.throws(() => win.show(0, 121), RangeError)
  assert.throws(() => win.show(0, 10, [1, 2, 3]), RangeError)
  assert.throws(() => win.show(0, 10, [-1]), RangeError)
  assert.throws(() => win.refresh(-1, 10), RangeError)
  assert.throws(() => win.refresh(10, 5), RangeError)
  assert.throws(() => win.setRowCount(-1), RangeError)
  assert.throws(() => win.setRowCount(300_001), RangeError)
  win.dispose()
})

test("100,000 rows x 10 cols (1,000,000 logical cells) fed in 256-row batches under unmodified DEFAULT_LIMITS", () => {
  const { session, stats } = createMonitoredSession()
  const totalTarget = 100_000
  const batchSize = 256
  let loadedCount = 0

  const win = createTableWindow({
    session,
    surfaceId: "inventory",
    epoch: "run-1",
    label: "Bookstore Inventory",
    columns: COLUMNS_10,
    rowCount: 0,
    readRows(start, end) {
      const out = []
      for (let i = start; i < end; i++) {
        out.push(i < loadedCount ? makeBookRow(i) : undefined)
      }
      return out
    },
  })

  // Feed 100,000 rows in bounded batches of 256 rows (391 batches)
  let batches = 0
  while (loadedCount < totalTarget) {
    loadedCount = Math.min(totalTarget, loadedCount + batchSize)
    batches += 1
    assert.equal(win.setRowCount(loadedCount), true)
    if (batches === 1) {
      assert.equal(win.show(0, 40), true)
    }
  }

  assert.equal(batches, Math.ceil(totalTarget / batchSize))
  assert.equal(win.rowCount, 100_000)
  assert.equal(win.columns.length, 10)
  assert.equal(win.rowCount * win.columns.length, 1_000_000)
  assert.equal(stats.rejections, 0)
  assert.ok(stats.maxPatchOps <= 245, `maxPatchOps=${stats.maxPatchOps}`)
  assert.ok(stats.maxSurfaceNodes <= 123, `maxSurfaceNodes=${stats.maxSurfaceNodes}`)

  // Slide to middle (row 50,000) and bottom (row 99,960) with pinned rows
  assert.equal(win.show(50_000, 40, [0, 99_999]), true)
  assert.equal(win.start, 50_000)
  assert.equal(win.end, 50_040)

  const view = session.surface("inventory")
  assert.ok(view)
  assert.equal(view.size, 1 + 42) // 1 table + 40 window rows + 2 pinned rows

  const childIds = view.getChildIds("t")
  assert.equal(childIds.length, 42)
  assert.equal(childIds[0], "r0")
  assert.equal(childIds[1], "r50000")
  assert.equal(childIds[40], "r50039")
  assert.equal(childIds[41], "r99999")

  // Verify ascending row index order in DOM/surface children
  let prevIndex = -1
  for (const id of childIds) {
    const node = view.getNode(id)
    assert.ok(node)
    assert.equal(node.type, "row")
    assert.ok(node.props.index > prevIndex, `expected strictly ascending index after ${prevIndex}, got ${node.props.index}`)
    prevIndex = node.props.index
  }

  // Verify row 99,999 cell values
  const lastRow = view.getNode("r99999")
  assert.equal(lastRow.props.cells.c1, "BK-100000")
  assert.equal(lastRow.props.cells.c2, "Reading Notes Vol. 100000")

  // Slide to bottom with maximum window (120 rows + 2 pins)
  assert.equal(win.show(99_880, 120, [0, 10]), true)
  assert.equal(win.start, 99_880)
  assert.equal(win.end, 100_000)
  assert.equal(view.size, 123)
  assert.ok(stats.maxPatchOps <= 245, `maxPatchOps=${stats.maxPatchOps}`)
  assert.equal(stats.rejections, 0)

  win.dispose()
  assert.equal(session.surface("inventory"), undefined)
})

test("a full sweep sends all 1,000,000 cells through a real session with DEFAULT_LIMITS, each with its own value", () => {
  const ROWS = 100_000, session = createSurfaceSession(), send = session.receive, seen = new Uint8Array(ROWS * 10)
  let events = 0, refused = 0, wrong = 0, maxOps = 0
  assert.deepEqual(session.hello().limits, DEFAULT_LIMITS)
  session.receive = (event) => {
    const result = send(event)
    events++
    if (result.outcome !== "applied") refused++
    maxOps = Math.max(maxOps, event.data.patch?.length ?? 0)
    return result
  }
  // Each cell holds its own number, so a cell in a wrong place cannot pass.
  const win = createTableWindow({ session, surfaceId: "sweep", label: "Stock", columns: COLUMNS_10, rowCount: ROWS, readRows: (start, end) => Array.from({ length: end - start }, (_, i) => COLUMNS_10.map((_, c) => (start + i) * 10 + c)) })
  const view = session.surface("sweep")
  for (let first = 0; first < ROWS; first += 120) {
    assert.equal(win.show(first, 120), true)
    const ids = view.getChildIds("t")
    assert.equal(ids.length, Math.min(120, ROWS - first))
    ids.forEach((id, i) => {
      const { index, cells } = view.getNode(id).props
      if (index !== first + i) wrong++
      COLUMNS_10.forEach(({ key }, c) => {
        const value = (first + i) * 10 + c
        if (cells[key] === value) seen[value] = 1
        else wrong++
      })
    })
  }
  assert.deepEqual({ cells: seen.reduce((sum, one) => sum + one, 0), wrong, refused, events, maxOps, last: win.lastError }, { cells: 1_000_000, wrong: 0, refused: 0, events: 835, maxOps: 240, last: undefined })
  win.dispose()
})

test("a cell that is longer than a text can be is cut, and the window goes on", () => {
  const max = DEFAULT_LIMITS.maxTextLength, long = new Map([[2, "x".repeat(max + 1)], [200, "y".repeat(max * 2)], [201, "z".repeat(max)], [202, "a".repeat(max - 2) + "😀b"]])
  const session = createSurfaceSession(), win = createTableWindow({ session, surfaceId: "long", label: "Notes", columns: [{ key: "a", label: "A" }], rowCount: 1000, readRows: (s, e) => Array.from({ length: e - s }, (_, i) => [long.get(s + i) ?? "ok"]) })
  const textOf = (row) => session.surface("long").getNode(`r${row}`).props.cells.a
  // The first window has one.
  assert.deepEqual([win.start, win.end, win.lastError], [0, 32, undefined])
  assert.equal(textOf(2), "x".repeat(max - 1) + "…")
  assert.equal(win.show(190, 30), true)
  assert.deepEqual([win.start, win.end, win.lastError], [190, 220, undefined])
  assert.equal(textOf(200), "y".repeat(max - 1) + "…")
  assert.equal(textOf(201), long.get(201))
  // Never half of a character.
  assert.equal(textOf(202), "a".repeat(max - 2) + "…")
  assert.equal(textOf(199), "ok")
  // The limit is that of the session, and a refresh without a change sends nothing.
  const small = createSurfaceSession({ limits: { maxTextLength: 8 } }), narrow = createTableWindow({ session: small, surfaceId: "s", label: "Notes", columns: [{ key: "a", label: "A" }], rowCount: 3, readRows: (s, e) => Array.from({ length: e - s }, () => ["123456789"]) })
  assert.equal(small.surface("s").getNode("r0").props.cells.a, "1234567…")
  const { revision } = small.surface("s").info()
  assert.equal(narrow.refresh(), true)
  assert.equal(small.surface("s").info().revision, revision)
})

test("a window that is larger than one event gets an equal share for each cell", () => {
  const session = createSurfaceSession(), text = "\u0001".repeat(DEFAULT_LIMITS.maxTextLength)
  const win = createTableWindow({ session, surfaceId: "wide", label: "Notes", columns: COLUMNS_10, rowCount: 1000, readRows: (s, e) => Array.from({ length: e - s }, (_, i) => COLUMNS_10.map((_, c) => c ? text : `row ${s + i}`)) })
  assert.deepEqual([win.end, win.lastError], [32, undefined])
  assert.equal(win.show(500, 120, [0, 999]), true)
  assert.deepEqual([win.start, win.end, win.lastError], [500, 620, undefined])
  const { cells } = session.surface("wide").getNode("r500").props
  assert.equal(cells.c1, "row 500")
  assert.ok(cells.c2.length > 100 && cells.c2.endsWith("…"))
  const { revision } = session.surface("wide").info()
  assert.equal(win.refresh(), true)
  assert.equal(session.surface("wide").info().revision, revision)
  win.dispose()
})

test("a refusal that no shorter cell can cure is in lastError, and the window recovers when the cause is gone", () => {
  const session = createSurfaceSession({ limits: { maxTextLength: 3 } }), readRows = (s, e) => Array.from({ length: e - s }, () => ["ok"])
  const win = createTableWindow({ session, surfaceId: "bad", label: "Notes", columns: [{ key: "a", label: "A" }], rowCount: 50, readRows })
  assert.deepEqual([win.lastError.outcome, win.lastError.code, session.surface("bad"), win.end], ["rejected", "max_text", undefined, 0])
  // No call says that an absent surface is up to date.
  assert.deepEqual([win.show(0, 0), win.show(0, 20), win.refresh(), win.setRowCount(0)], [false, false, false, false])
  assert.equal(win.lastError.code, "max_text")

  const good = createSurfaceSession(), send = good.receive
  good.receive = () => ({ outcome: "rejected", surfaceId: "g", revision: null, code: "max_surfaces", message: "Full" })
  const later = createTableWindow({ session: good, surfaceId: "g", label: "Notes", columns: [{ key: "a", label: "A" }], rowCount: 50, readRows })
  assert.equal(later.lastError.code, "max_surfaces")
  good.receive = send
  assert.equal(later.show(10, 20), true)
  assert.deepEqual([later.lastError, later.start, later.end, good.surface("g").getChildIds("t").length], [undefined, 10, 30, 20])
  good.receive = () => ({ outcome: "rejected", surfaceId: "g", revision: 1, code: "disposed", message: "Disposed" })
  assert.equal(later.show(20, 20), false)
  assert.deepEqual([later.lastError.code, later.start, later.end], ["disposed", 10, 30])
  good.receive = send
  // The rows of the window are there still.
  assert.deepEqual([later.show(10, 20), later.lastError], [true, undefined])
})

test("window sliding, empty diffs, and bounds clamping", () => {
  const { session, stats } = createMonitoredSession()
  const win = createTableWindow({
    session,
    surfaceId: "clamped",
    label: "Transit Schedule",
    columns: COLUMNS_10,
    rowCount: 100,
    readRows: (s, e) => Array.from({ length: e - s }, (_, i) => makeBookRow(s + i)),
  })

  // Show exact window
  assert.equal(win.show(10, 20), true)
  assert.equal(win.start, 10)
  assert.equal(win.end, 30)

  // Calling show with identical range sends ZERO events
  const before = stats.events
  assert.equal(win.show(10, 20), true)
  assert.equal(stats.events, before)

  // Bounds clamping at end of table
  assert.equal(win.show(90, 40), true)
  assert.equal(win.start, 90)
  assert.equal(win.end, 100)
  assert.equal(session.surface("clamped").getChildIds("t").length, 10)

  // Bounds clamping past rowCount
  assert.equal(win.show(200, 40), true)
  assert.equal(win.start, 100)
  assert.equal(win.end, 100)
  assert.equal(session.surface("clamped").getChildIds("t").length, 0)

  // Shrinking rowCount removes out-of-range rows in one event
  assert.equal(win.show(40, 30, [95]), true)
  assert.equal(session.surface("clamped").getChildIds("t").length, 31)
  const beforeShrink = stats.events
  assert.equal(win.setRowCount(50), true)
  assert.equal(stats.events, beforeShrink + 1)
  assert.equal(win.rowCount, 50)
  assert.equal(win.start, 40)
  assert.equal(win.end, 50)
  assert.equal(session.surface("clamped").getChildIds("t").length, 10)

  win.dispose()
})

test("live streaming updates via refresh preserve unchanged ViewNode identity and handle busy rows", () => {
  const { session, stats } = createMonitoredSession()
  const overrides = new Map()
  const pending = new Set([5])

  const win = createTableWindow({
    session,
    surfaceId: "live",
    label: "Live Releases",
    columns: COLUMNS_10,
    rowCount: 1000,
    readRows(start, end) {
      const out = []
      for (let i = start; i < end; i++) {
        if (pending.has(i)) out.push(undefined)
        else out.push(makeBookRow(i, overrides.get(i)))
      }
      return out
    },
  })

  assert.equal(win.show(0, 20, [500]), true)
  const view = session.surface("live")

  // Row 5 starts busy with empty cells
  const busyNode = view.getNode("r5")
  assert.equal(busyNode.props.busy, true)
  assert.deepEqual(busyNode.props.cells, {})

  // Unchanged row reference before refresh
  const untouchedBefore = view.getNode("r2")

  // Off-screen refresh sends ZERO events
  overrides.set(800, (r) => { r[9] = "Updated"; return r })
  const eventsBeforeOffscreen = stats.events
  assert.equal(win.refresh(700, 900), true)
  assert.equal(stats.events, eventsBeforeOffscreen)

  // Visible + pinned + pending resolution in one refresh
  pending.delete(5)
  overrides.set(3, (r) => { r[7] = 999; return r })
  overrides.set(500, (r) => { r[9] = "Sold Out"; return r })

  const eventsBeforeLive = stats.events
  assert.equal(win.refresh(), true)
  assert.equal(stats.events, eventsBeforeLive + 1)

  // Row 2 stayed identical frozen object (Invariant 4)
  assert.equal(view.getNode("r2"), untouchedBefore)
  // Row 3 updated
  assert.equal(view.getNode("r3").props.cells.c8, 999)
  // Row 5 loaded and busy cleared
  assert.equal(view.getNode("r5").props.busy, undefined)
  assert.equal(view.getNode("r5").props.cells.c1, "BK-000006")
  // Pinned row 500 updated
  assert.equal(view.getNode("r500").props.cells.c10, "Sold Out")

  win.dispose()
})

test("refusal triggers a single snapshot recovery and permanent refusal returns false without corrupting window state", () => {
  const session = createSurfaceSession()
  const win = createTableWindow({
    session,
    surfaceId: "recover",
    epoch: "ep-1",
    label: "Weather Stations",
    columns: COLUMNS_10,
    rowCount: 1000,
    readRows: (s, e) => Array.from({ length: e - s }, (_, i) => makeBookRow(s + i)),
  })

  assert.equal(win.show(0, 20), true)
  assert.equal(win.start, 0)
  assert.equal(win.end, 20)

  // Force a single rejection on the next surface.updated, then allow the snapshot recovery
  const origReceive = session.receive.bind(session)
  let forcedReject = true
  let calls = 0
  session.receive = (raw) => {
    calls += 1
    if (forcedReject && raw.type === "surface.updated") {
      forcedReject = false
      return { outcome: "rejected", surfaceId: "recover", revision: 1, code: "revision_gap", message: "Simulated gap" }
    }
    return origReceive(raw)
  }

  assert.equal(win.show(100, 20), true)
  assert.equal(calls, 2) // 1 rejected update + 1 recovery surface.started
  assert.equal(win.start, 100)
  assert.equal(win.end, 120)
  assert.equal(session.surface("recover").getNode("r100").props.cells.c1, "BK-000101")

  // Permanent refusal: returns false, does not loop, keeps old start/end/rowCount
  let permCalls = 0
  session.receive = () => {
    permCalls += 1
    return { outcome: "rejected", surfaceId: "recover", revision: 2, code: "disposed", message: "Disposed" }
  }
  assert.equal(win.show(200, 20), false)
  assert.equal(permCalls, 2) // 1 update + 1 recovery attempt, never loops
  assert.equal(win.start, 100)
  assert.equal(win.end, 120)
  assert.equal(win.rowCount, 1000)

  session.receive = origReceive
  win.dispose()
  assert.equal(win.show(0, 10), false)
  assert.equal(win.refresh(), false)
  assert.equal(win.setRowCount(10), false)
})

test("surfaceId colliding with default table or row ids avoids duplicate_id", () => {
  const session = createSurfaceSession()
  const readRows = (s, e) => Array.from({ length: e - s }, (_, i) => makeBookRow(s + i))

  const w1 = createTableWindow({ session, surfaceId: "t", label: "Books", columns: COLUMNS_10, rowCount: 10, readRows })
  assert.ok(session.surface("t"))
  assert.equal(w1.show(0, 5), true)
  w1.dispose()

  const w2 = createTableWindow({ session, surfaceId: "r0", label: "Books", columns: COLUMNS_10, rowCount: 10, readRows })
  assert.ok(session.surface("r0"))
  assert.equal(w2.show(0, 5), true)
  w2.dispose()
})

test("VirtualizedTable SSR markup has ARIA grid semantics, roving tabindex, and zero <style> tags", () => {
  const session = createSurfaceSession()
  const win = createTableWindow({
    session,
    surfaceId: "ssr-grid",
    label: "Bookstore Inventory",
    columns: COLUMNS_10,
    rowCount: 100_000,
    readRows: (s, e) => Array.from({ length: e - s }, (_, i) => makeBookRow(s + i)),
  })
  win.show(0, 25)

  const html = renderToStaticMarkup(createElement(VirtualizedTable, { window: win, height: 480, rowHeight: 36 }))
  assert.ok(html.includes('role="grid"'))
  assert.ok(html.includes('aria-label="Bookstore Inventory"'))
  assert.ok(html.includes('aria-rowcount="100000"'))
  assert.ok(html.includes('aria-colcount="10"'))
  assert.ok(html.includes('role="columnheader"'))
  assert.ok(html.includes('role="rowgroup"'))
  assert.ok(html.includes('aria-rowindex="1"'))
  assert.ok(html.includes('role="gridcell"'))
  assert.ok(html.includes('tabindex="0"'))
  assert.ok(html.includes('tabindex="-1"'))
  assert.ok(html.includes('role="status"'))
  assert.ok(html.includes('aria-live="polite"'))
  assert.equal(html.includes("<style"), false, "must not emit <style> tags")

  // Header row must not have aria-rowindex
  const firstRowMatch = html.match(/<div role="row"[^>]*>/)
  assert.ok(firstRowMatch)
  assert.equal(firstRowMatch[0].includes("aria-rowindex"), false)

  win.dispose()
})
