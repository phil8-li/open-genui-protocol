// Zero-install, zero-browser, zero-model end-to-end Protocol 2 verification.
// Run: node examples/end-to-end-card/run.mjs
import assert from "node:assert/strict"
import { compilePlainTable, PLAIN_TABLE_LIMITS } from "../../dist/compile.js"
import { createSurfaceSession } from "../../dist/surface.js"
import { plainAnswer, MALFORMED_JSON, READING_JSON, TRANSIT_MARKDOWN, makeOversizeMarkdown } from "./src/answers.mjs"
import { createEventFeed } from "./src/feed.mjs"

// 1. Plain Markdown -> compilePlainTable -> Protocol 2 stream with mid-stream disconnect & replay
const mdResult = compilePlainTable(TRANSIT_MARKDOWN, { surfaceId: "transit" })
assert.equal(mdResult.ok, true, "Markdown table must compile")
const transitSession = createSurfaceSession()
const feed = createEventFeed(mdResult.events)
const outcomes = []

const firstLeg = feed.connect(0, (event) => {
  outcomes.push(transitSession.receive(event).outcome)
}, { cutAfter: 2 })
assert.equal(firstLeg.connected, false, "Feed must simulate a mid-stream disconnect")

// Reconnect from rewound cursor (replays event 1, then finishes stream)
const secondLeg = feed.connect(firstLeg.cursor, (event) => {
  outcomes.push(transitSession.receive(event).outcome)
})
assert.equal(secondLeg.connected, true)

// Full replay of all events must be ignored as stale and keep strictly 1 table surface
for (const event of mdResult.events) {
  const res = transitSession.receive(event)
  assert.equal(res.outcome, "stale", "Replayed event must be stale")
}
const transitView = transitSession.surface("transit")
assert.ok(transitView, "Transit surface must exist")
assert.deepEqual(transitSession.surfaceIds(), ["transit"], "Strictly one card surface must exist")
assert.equal(transitView.info().status, "completed")
assert.equal(transitView.getChildIds("t").length, 4)
console.log(`1. Markdown -> disconnect & replay -> 1 card (${transitView.getChildIds("t").length} rows, outcomes: ${outcomes.join(",")})`)

// 2. JSON array -> compilePlainTable -> Protocol 2 stream
const jsonResult = compilePlainTable(READING_JSON, { surfaceId: "reading" })
assert.equal(jsonResult.ok, true, "JSON table must compile")
const readingSession = createSurfaceSession()
for (const event of jsonResult.events) {
  assert.equal(readingSession.receive(event).outcome, "applied")
}
assert.equal(readingSession.surface("reading").getChildIds("t").length, 4)
console.log(`2. JSON array -> 1 card (${readingSession.surface("reading").getChildIds("t").length} rows)`)

// 3. Oversize payload -> graceful refusal & plain text fallback
const oversize = makeOversizeMarkdown(PLAIN_TABLE_LIMITS.maxSource)
const oversizeResult = compilePlainTable(oversize)
assert.equal(oversizeResult.ok, false)
assert.equal(oversizeResult.reason, "too_large")
assert.equal(plainAnswer(oversize), oversize)
console.log(`3. Oversize payload (${oversize.length} chars) -> refused (${oversizeResult.reason}), plain-text fallback kept`)

// 4. Malformed JSON -> graceful refusal & plain text fallback
const badJsonResult = compilePlainTable(MALFORMED_JSON)
assert.equal(badJsonResult.ok, false)
assert.equal(badJsonResult.reason, "malformed_json")
assert.equal(plainAnswer(MALFORMED_JSON), MALFORMED_JSON)
console.log(`4. Malformed JSON -> refused (${badJsonResult.reason}), plain-text fallback kept`)

// 5. Idempotent action ledger (double-click executes once) + late stale update / late stale failure ignored
const executedById = new Map()
let pendingResolve = null
const planSession = createSurfaceSession({
  onAction(action) {
    executedById.set(action.id, (executedById.get(action.id) ?? 0) + 1)
    return new Promise((resolve) => {
      pendingResolve = () => resolve({ status: "succeeded", message: "Added 4 books to Reading list." })
    })
  },
})

assert.equal(planSession.receive({
  v: 2,
  type: "surface.started",
  data: {
    surfaceId: "plan",
    epoch: "plan-v1",
    revision: 0,
    root: {
      children: [
        { id: "summary", type: "text", text: "Add 4 books to Reading list" },
        { id: "add", type: "button", text: "Add to reading list", action: { name: "add_books", args: { count: 4 }, key: "add-reading-list" } },
        { id: "undo", type: "button", text: "Undo", action: { name: "undo_books", args: { count: 4 }, key: "undo-reading-list" } },
      ],
    },
  },
}).outcome, "applied")
assert.equal(planSession.receive({
  v: 2,
  type: "surface.completed",
  data: { surfaceId: "plan", epoch: "plan-v1", revision: 0 },
}).outcome, "applied")

const planView = planSession.surface("plan")
const firstClick = planView.act("add")
const secondClick = planView.act("add")
assert.equal(firstClick.ok, true)
assert.equal(secondClick.ok, false)
assert.equal(secondClick.code, "pending", "Rapid second click must be rejected as pending")
assert.equal(executedById.size, 1)
assert.equal(executedById.get(firstClick.action.id), 1, "Service must run exactly once")

// Complete the action and advance revision to 3
pendingResolve()
await new Promise((r) => setTimeout(r, 0))
assert.equal(planView.getNode("add").action.state, "done")

for (let rev = 1; rev <= 3; rev += 1) {
  assert.equal(planSession.receive({
    v: 2,
    type: "surface.updated",
    data: {
      surfaceId: "plan",
      epoch: "plan-v1",
      baseRevision: rev - 1,
      nextRevision: rev,
      patch: [{ op: "set", nodeId: "summary", props: { text: `Reading list synced (revision ${rev})` } }],
    },
  }).outcome, "applied")
}

// Late stale update from revision 1
const staleUpdate = planSession.receive({
  v: 2,
  type: "surface.updated",
  data: {
    surfaceId: "plan",
    epoch: "plan-v1",
    baseRevision: 0,
    nextRevision: 1,
    patch: [{ op: "set", nodeId: "summary", props: { text: "STALE REVISION 1 OVERWRITE" } }],
  },
})
assert.equal(staleUpdate.outcome, "stale")
assert.equal(planView.getNode("summary").props.text, "Reading list synced (revision 3)")

// Late stale failure for an already-succeeded action
const staleFailure = planSession.receive({
  v: 2,
  type: "surface.action",
  data: {
    surfaceId: "plan",
    actionId: firstClick.action.id,
    status: "failed",
    message: "STALE TIMEOUT",
  },
})
assert.equal(staleFailure.outcome, "stale")
assert.equal(planView.getNode("add").action.state, "done")
assert.equal(planView.getNode("add").action.message, "Added 4 books to Reading list.")
console.log(`5. Double-click executed 1 time (${firstClick.action.id}); late revision 1 and late failure stayed stale`)
