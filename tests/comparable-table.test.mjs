import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { createSurfaceSession } from "../dist/surface.js"
import { ComparableTableCard } from "../dist/react-comparable-table.js"

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

const TRANSIT_TABLE = deepFreeze({
  surfaceId: "transit",
  epoch: "t-001",
  label: "Ways to the museum",
  columns: [
    { key: "c1", label: "Route", align: "start" },
    { key: "c2", label: "Time", align: "end", unit: "min" },
    { key: "c3", label: "Fare", align: "end", unit: "USD" },
  ],
  rows: [
    { id: "r1", cells: { c1: "Tram 4", c2: "24 min", c3: "$2.50" }, values: { c2: 24, c3: 2.5 } },
    { id: "r2", cells: { c1: "Bus 9", c2: "30 min", c3: "$2.00" }, values: { c2: 30, c3: 2 } },
    { id: "r3", cells: { c1: "Ferry", c2: "15 min", c3: "$5.00" }, values: { c2: 15, c3: 5 } },
  ],
})

test("renders comparable table card with zero-based bars, aria-sort, caption, and live status", () => {
  const html = renderToStaticMarkup(createElement(ComparableTableCard, { table: TRANSIT_TABLE }))
  assert.match(html, /<section[^>]*data-comparable-table=""[^>]*data-surface-id="transit"/)
  assert.doesNotMatch(html, /<section[^>]*aria-label=/)
  assert.match(html, /<div[^>]*role="region"[^>]*tabindex="0"[^>]*aria-label="Ways to the museum"/)
  assert.match(html, /data-comparable-card=""/)
  assert.match(html, /<caption[^>]*>Ways to the museum<\/caption>/)
  assert.doesNotMatch(html, /<style[\s>]/i)

  // Text column has plain th without aria-sort or button.
  assert.match(html, /<th[^>]*scope="col"[^>]*>Route<\/th>/)
  assert.doesNotMatch(html, /aria-sort="[^"]*"[^>]*>(?:<button[^>]*>)?Route/)

  // Comparable columns have aria-sort="none" and native button.
  const sortHeaders = html.match(/<th[^>]*scope="col"[^>]*aria-sort="none"[^>]*><button[^>]*type="button"/g) ?? []
  assert.equal(sortHeaders.length, 2)

  // Row headers use th[scope="row"].
  assert.match(html, /<tr[^>]*data-row-id="r1"[^>]*><th[^>]*scope="row"[^>]*>Tram 4<\/th>/)

  // Zero-based proportional bars: Time max=30 -> 24=80%, 30=100%, 15=50%; Fare max=5 -> 2.5=50%, 2=40%, 5=100%.
  assert.match(html, /data-value="24"[^>]*>[\s\S]*?24 min[\s\S]*?data-bar=""[^>]*aria-hidden="true"[^>]*inline-size:80%/)
  assert.match(html, /data-value="30"[^>]*>[\s\S]*?30 min[\s\S]*?data-bar=""[^>]*aria-hidden="true"[^>]*inline-size:100%/)
  assert.match(html, /data-value="15"[^>]*>[\s\S]*?15 min[\s\S]*?data-bar=""[^>]*aria-hidden="true"[^>]*inline-size:50%/)
  assert.match(html, /data-value="2\.5"[^>]*>[\s\S]*?\$2\.50[\s\S]*?data-bar=""[^>]*aria-hidden="true"[^>]*inline-size:50%/)
  assert.match(html, /data-value="2"[^>]*>[\s\S]*?\$2\.00[\s\S]*?data-bar=""[^>]*aria-hidden="true"[^>]*inline-size:40%/)
  assert.match(html, /data-value="5"[^>]*>[\s\S]*?\$5\.00[\s\S]*?data-bar=""[^>]*aria-hidden="true"[^>]*inline-size:100%/)

  // Bar uses border-block-start and transparent track border for forced-colors resilience.
  assert.match(html, /border:1px solid transparent/)
  assert.match(html, /data-bar=""[^>]*border-block-start:6px solid/)

  // Unsorted icon opacity is 1 for >= 4.5:1 contrast.
  assert.match(html, /opacity:1[^>]*>↕<\/span>/)

  // Visually hidden polite status region is mounted empty initially.
  assert.match(html, /<span[^>]*role="status"[^>]*><\/span>/)
})

test("omits caption when label is default Table", () => {
  const model = deepFreeze({ ...TRANSIT_TABLE, label: "Table" })
  const html = renderToStaticMarkup(createElement(ComparableTableCard, { table: model }))
  assert.doesNotMatch(html, /<caption[\s>]/)
  assert.match(html, /aria-label="Table"/)
})

test("handles max=0, unitless comparable columns, and invalid/missing values safely", () => {
  const model = deepFreeze({
    surfaceId: "books",
    epoch: "t-002",
    label: "Bookstore stock",
    columns: [
      { key: "c1", label: "Title", align: "start" },
      { key: "c2", label: "Copies", align: "end", unit: "" },
      { key: "c3", label: "Backorder", align: "end", unit: "" },
    ],
    rows: [
      { id: "r1", cells: { c1: "Atlas", c2: "0", c3: "" }, values: { c2: 0 } },
      { id: "r2", cells: { c1: "Field Guide", c2: "0", c3: "N/A" }, values: { c2: 0, c3: -4 } },
      { id: "r3", cells: { c1: "Almanac", c2: "", c3: "pending" }, values: { c2: Number.NaN, c3: Number.POSITIVE_INFINITY } },
    ],
  })
  const html = renderToStaticMarkup(createElement(ComparableTableCard, { table: model }))
  assert.match(html, /data-comparable-table=""/)
  // Zero values get 0% width, never NaN%.
  assert.doesNotMatch(html, /NaN/)
  assert.doesNotMatch(html, /Infinity/)
  const zeroBars = html.match(/data-bar=""[^>]*inline-size:0%/g) ?? []
  assert.equal(zeroBars.length, 2)
  // Negative, NaN, Infinity, and missing values render no data-value and no bar.
  assert.doesNotMatch(html, /data-value="-4"/)
})

test("renders plain table without card chrome when no column is comparable", () => {
  const plain = deepFreeze({
    surfaceId: "notes",
    epoch: "t-003",
    label: "Reading list",
    columns: [
      { key: "c1", label: "Title", align: "start" },
      { key: "c2", label: "Author", align: "start" },
    ],
    rows: [
      { id: "r1", cells: { c1: "River Songs", c2: "A. Chen" }, values: {} },
      { id: "r2", cells: { c1: "Cloud Atlas Notes", c2: "M. Patel" }, values: {} },
    ],
  })
  const html = renderToStaticMarkup(createElement(ComparableTableCard, { table: plain }))
  assert.doesNotMatch(html, /data-comparable-table/)
  assert.doesNotMatch(html, /data-comparable-card/)
  assert.doesNotMatch(html, /<section[\s>]/)
  assert.doesNotMatch(html, /<button[\s>]/)
  assert.doesNotMatch(html, /aria-sort=/)
  assert.doesNotMatch(html, /data-bar/)
  assert.match(html, /<table[\s>]/)
  assert.match(html, /River Songs/)
})

test("session mode: null before start, aria-busy while streaming, single card after replay, read-only checkpoint", () => {
  const session = createSurfaceSession()

  // Before surface.started: renders null.
  assert.equal(
    renderToStaticMarkup(createElement(ComparableTableCard, { session, surfaceId: "table" })),
    "",
  )

  const startEvent = {
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "table",
      epoch: "t-1234",
      revision: 0,
      root: {
        children: [
          {
            id: "t",
            type: "table",
            label: "Release timings",
            columns: [
              { key: "c1", label: "Release" },
              { key: "c2", label: "Build", align: "end", unit: "s" },
            ],
            children: [],
          },
        ],
      },
    },
  }
  const update1 = {
    v: 2,
    type: "surface.updated",
    data: {
      surfaceId: "table",
      epoch: "t-1234",
      baseRevision: 0,
      nextRevision: 1,
      patch: [
        { op: "insert", parentId: "t", node: { id: "r1", type: "row", cells: { c1: "v1.0", c2: "40 s" }, values: { c2: 40 } } },
        { op: "insert", parentId: "t", node: { id: "r2", type: "row", cells: { c1: "v1.1", c2: "20 s" }, values: { c2: 20 } } },
      ],
    },
  }
  const complete = {
    v: 2,
    type: "surface.completed",
    data: { surfaceId: "table", epoch: "t-1234", revision: 1 },
  }

  assert.equal(session.receive(startEvent).outcome, "applied")
  const streamingHtml = renderToStaticMarkup(createElement(ComparableTableCard, { session, surfaceId: "table" }))
  assert.match(streamingHtml, /aria-busy="true"/)
  assert.equal((streamingHtml.match(/data-comparable-table=""/g) ?? []).length, 1)

  assert.equal(session.receive(update1).outcome, "applied")
  // Simulate disconnect + replay of already-seen events.
  assert.equal(session.receive(startEvent).outcome, "stale")
  assert.equal(session.receive(update1).outcome, "stale")
  assert.equal(session.receive(complete).outcome, "applied")

  const beforeCheckpoint = JSON.stringify(session.checkpoint())
  const doneHtml = renderToStaticMarkup(createElement(ComparableTableCard, { session, surfaceId: "table" }))
  const afterCheckpoint = JSON.stringify(session.checkpoint())

  assert.equal(afterCheckpoint, beforeCheckpoint)
  assert.doesNotMatch(doneHtml, /aria-busy="true"/)
  assert.equal((doneHtml.match(/data-comparable-table=""/g) ?? []).length, 1)
  assert.equal((doneHtml.match(/data-row-id="/g) ?? []).length, 2)
  assert.match(doneHtml, /data-value="40"[\s\S]*?inline-size:100%/)
  assert.match(doneHtml, /data-value="20"[\s\S]*?inline-size:50%/)
  session.dispose()
})

test("session mode: missing requirements renders fallback, nodeId selects specific table, and bindings resolve", () => {
  const session = createSurfaceSession()

  // Missing requirements surface.
  assert.equal(
    session.receive({
      v: 2,
      type: "surface.started",
      data: {
        surfaceId: "req",
        revision: 0,
        root: { requires: ["unknown@9"], fallback: "Plain summary fallback.", children: [] },
      },
    }).outcome,
    "applied",
  )
  const fallbackHtml = renderToStaticMarkup(createElement(ComparableTableCard, { session, surfaceId: "req" }))
  assert.match(fallbackHtml, /data-surface-fallback="true"[^>]*>Plain summary fallback\.</)

  // Multiple tables + data bindings.
  assert.equal(
    session.receive({
      v: 2,
      type: "surface.started",
      data: {
        surfaceId: "multi",
        revision: 0,
        root: {
          data: { rain: 12 },
          children: [
            {
              id: "first",
              type: "table",
              label: "First table",
              columns: [{ key: "c1", label: "City" }, { key: "c2", label: "Temp", align: "end", unit: "°C" }],
              children: [
                { id: "f1", type: "row", cells: { c1: "Oslo", c2: "10 °C" }, values: { c2: 10 } },
                { id: "f2", type: "row", cells: { c1: "Lisbon", c2: "20 °C" }, values: { c2: 20 } },
              ],
            },
            {
              id: "second",
              type: "table",
              label: "Rainfall",
              columns: [{ key: "c1", label: "City" }, { key: "c2", label: "Rain", align: "end", unit: "mm" }],
              children: [
                { id: "s1", type: "row", cells: { c1: "Bergen", c2: "12 mm" }, values: { c2: { $bind: "/rain" } } },
                { id: "s2", type: "row", cells: { c1: "Porto", c2: "6 mm" }, values: { c2: 6 } },
              ],
            },
          ],
        },
      },
    }).outcome,
    "applied",
  )

  const firstHtml = renderToStaticMarkup(createElement(ComparableTableCard, { session, surfaceId: "multi" }))
  assert.match(firstHtml, /First table/)
  assert.doesNotMatch(firstHtml, /Rainfall/)

  const secondHtml = renderToStaticMarkup(createElement(ComparableTableCard, { session, surfaceId: "multi", nodeId: "second" }))
  assert.match(secondHtml, /Rainfall/)
  assert.match(secondHtml, /data-value="12"[\s\S]*?inline-size:100%/)
  assert.match(secondHtml, /data-value="6"[\s\S]*?inline-size:50%/)
  session.dispose()
})

test("guards prototype keys in cells and values via Object.hasOwn", () => {
  const model = deepFreeze({
    surfaceId: "proto",
    epoch: "t-004",
    label: "Safe keys",
    columns: [
      { key: "c1", label: "Item", align: "start" },
      { key: "toString", label: "Score", align: "end", unit: "" },
    ],
    rows: [
      { id: "r1", cells: { c1: "Alpha" }, values: {} },
      { id: "r2", cells: { c1: "Beta" }, values: {} },
    ],
  })
  const html = renderToStaticMarkup(createElement(ComparableTableCard, { table: model }))
  assert.doesNotMatch(html, /function toString/)
  assert.doesNotMatch(html, /data-bar/)
})

test("skips duplicate column keys safely in both direct and session modes", () => {
  const model = deepFreeze({
    surfaceId: "dup",
    epoch: "t-dup",
    label: "Duplicate columns",
    columns: [
      { key: "c1", label: "Route", align: "start" },
      { key: "c2", label: "Time", align: "end", unit: "min" },
      { key: "c2", label: "Duplicate Time", align: "end", unit: "min" },
    ],
    rows: [
      { id: "r1", cells: { c1: "Tram", c2: "15 min" }, values: { c2: 15 } },
    ],
  })
  const html = renderToStaticMarkup(createElement(ComparableTableCard, { table: model }))
  assert.match(html, /Time/)
  assert.doesNotMatch(html, /Duplicate Time/)
  assert.equal((html.match(/<th[^>]*scope="col"/g) ?? []).length, 2)

  const session = createSurfaceSession()
  session.receive({
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "dup-session",
      revision: 0,
      root: {
        children: [
          {
            id: "t",
            type: "table",
            label: "Session dups",
            columns: [
              { key: "c1", label: "Name" },
              { key: "c2", label: "Cost", align: "end", unit: "USD" },
              { key: "c2", label: "Cost 2", align: "end", unit: "USD" },
            ],
            children: [
              { id: "r1", type: "row", cells: { c1: "A", c2: "$5" }, values: { c2: 5 } },
            ],
          },
        ],
      },
    },
  })
  const sessionHtml = renderToStaticMarkup(createElement(ComparableTableCard, { session, surfaceId: "dup-session" }))
  assert.match(sessionHtml, /Cost/)
  assert.doesNotMatch(sessionHtml, /Cost 2/)
  assert.equal((sessionHtml.match(/<th[^>]*scope="col"/g) ?? []).length, 2)
  session.dispose()
})

test("session mode: surface.failed renders accessible role=alert and supports custom renderAlert", () => {
  const session = createSurfaceSession()
  session.receive({
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "fail-card",
      epoch: "e-1",
      revision: 0,
      root: {
        children: [
          {
            id: "t",
            type: "table",
            label: "Partial routes",
            columns: [
              { key: "c1", label: "Route" },
              { key: "c2", label: "Time", align: "end", unit: "min" },
            ],
            children: [
              { id: "r1", type: "row", cells: { c1: "Tram", c2: "12 min" }, values: { c2: 12 } },
            ],
          },
        ],
      },
    },
  })
  session.receive({
    v: 2,
    type: "surface.failed",
    data: {
      surfaceId: "fail-card",
      epoch: "e-1",
      revision: 0,
      error: { code: "timeout", message: "It took too long." },
    },
  })

  const defaultHtml = renderToStaticMarkup(createElement(ComparableTableCard, { session, surfaceId: "fail-card" }))
  assert.match(defaultHtml, /role="alert"/)
  assert.match(defaultHtml, /data-comparable-alert="true"/)
  assert.match(defaultHtml, /timeout: It took too long\./)
  assert.doesNotMatch(defaultHtml, /aria-busy="true"/)

  const customHtml = renderToStaticMarkup(
    createElement(ComparableTableCard, {
      session,
      surfaceId: "fail-card",
      renderAlert: (info) => createElement("div", { role: "alert", "data-custom-alert": "true" }, `Custom ${info.status}`),
    }),
  )
  assert.match(customHtml, /data-custom-alert="true"[^>]*>Custom failed<\/div>/)
  assert.doesNotMatch(customHtml, /data-comparable-alert="true"/)

  const suppressedHtml = renderToStaticMarkup(
    createElement(ComparableTableCard, {
      session,
      surfaceId: "fail-card",
      renderAlert: () => null,
    }),
  )
  assert.doesNotMatch(suppressedHtml, /role="alert"/)
  session.dispose()
})
