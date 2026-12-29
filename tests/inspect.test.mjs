import assert from "node:assert/strict"
import test from "node:test"
import { createInspector, createRecorder, outline, redactEvent, replayInto } from "../dist/inspect.js"
import { commonProps, coreCatalog } from "../dist/catalog.js"
import { createSurfaceSession } from "../dist/surface.js"
import { interfaces } from "../fixtures/interfaces.mjs"

const ALL_SURFACE_CODES = [
  "event_too_large", "invalid_json", "invalid_event", "unsupported_event", "unsupported_op",
  "stale_revision", "retired_epoch", "missing_epoch", "revision_gap", "inactive_surface",
  "unknown_node", "duplicate_id", "replacement_id_mismatch", "out_of_range", "invalid_move", "invalid_target", "invalid_path",
  "max_surfaces", "max_nodes", "max_depth", "max_text", "max_data", "max_held",
  "unknown_action", "disposed", "validation_failed",
]

test("createRecorder enforces maxEvents, maxBytes, clear(), and drops non-serializable inputs safely", () => {
  let tick = 100
  const rec = createRecorder({ maxEvents: 3, maxBytes: 1024, redact: false, now: () => tick++ })
  for (let i = 0; i < 5; i++) {
    rec.record({ v: 2, type: "surface.completed", data: { surfaceId: "s", revision: i } })
  }
  const snap = rec.recording()
  assert.equal(snap.format, "open-genui-recording")
  assert.equal(snap.version, 1)
  assert.equal(snap.dropped, 2)
  assert.equal(snap.events.length, 3)
  assert.deepEqual(snap.events.map((e) => e.event.data.revision), [2, 3, 4])
  assert.deepEqual(snap.events.map((e) => e.at), [102, 103, 104])

  // Byte bound evicts oldest and drops oversized single events.
  const tight = createRecorder({ maxEvents: 10, maxBytes: 90, redact: false, now: () => 1 })
  tight.record({ type: "a", id: "1" })
  tight.record({ type: "b", id: "2" })
  tight.record({ type: "c", id: "3" })
  tight.record({ type: "big", text: "x".repeat(200) })
  const r2 = tight.recording()
  assert.ok(r2.dropped >= 2)
  assert.ok(r2.events.every((e) => e.event.type !== "big"))

  // Cyclic and undefined inputs never throw.
  const cyc = {}
  cyc.self = cyc
  rec.record(cyc)
  rec.record(undefined)
  assert.equal(rec.recording().dropped, 4)

  // Raw JSON strings are parsed; malformed strings are retained safely.
  const strRec = createRecorder({ now: () => 5 })
  strRec.record('{"v":2,"type":"surface.completed","data":{"surfaceId":"s","revision":1}}')
  strRec.record("not-json-secret")
  const sr = strRec.recording()
  assert.equal(sr.events[0].event.data.surfaceId, "s")
  assert.equal(sr.events[1].event, "x".repeat("not-json-secret".length))

  rec.clear()
  assert.equal(rec.recording().dropped, 0)
  assert.equal(rec.recording().events.length, 0)

  // Deeply nested JSON never throws whether redact is true or false (either kept or dropped).
  const deep = "[".repeat(20_000) + "]".repeat(20_000)
  for (const redact of [true, false]) {
    const dr = createRecorder({ redact })
    assert.doesNotThrow(() => dr.record(deep))
    const snap = dr.recording()
    assert.equal(snap.events.length + snap.dropped, 1)
  }
})

test("redactEvent preserves structural metadata and core catalog enums while redacting all private content", () => {
  const sample = {
    v: 2,
    type: "surface.started",
    meta: { source: "planner", task: "t-41", cause: "user-click" },
    data: {
      surfaceId: "trip",
      epoch: "run-7",
      revision: 0,
      root: {
        requires: ["field", "button@1"],
        fallback: "Upgrade to view booking",
        data: { secretName: "Ada Lovelace", total: 120 },
        children: [
          {
            id: "name",
            type: "field",
            label: "Full name",
            kind: "password",
            value: "hunter2",
            placeholder: "Secret hint",
            options: [{ value: "opt-a", label: "Private option", disabled: false }],
          },
          {
            id: "ok",
            type: "button",
            text: "Confirm",
            tone: "primary",
            transition: "fade",
            action: { name: "book", key: "k-1", repeat: false, args: { who: { $input: "name" }, memo: "private note", amount: 99 } },
          },
        ],
      },
    },
  }
  const redacted = redactEvent(sample)
  assert.equal(redacted.v, 2)
  assert.equal(redacted.type, "surface.started")
  assert.deepEqual(redacted.meta, sample.meta)
  assert.equal(redacted.data.surfaceId, "trip")
  assert.equal(redacted.data.epoch, "run-7")
  assert.equal(redacted.data.revision, 0)
  assert.deepEqual(redacted.data.root.requires, ["field", "button@1"])
  assert.equal(redacted.data.root.fallback, "x".repeat("Upgrade to view booking".length))
  assert.equal(redacted.data.root.data.secretName, "x".repeat("Ada Lovelace".length))
  assert.equal(redacted.data.root.data.total, 0)
  const [field, btn] = redacted.data.root.children
  assert.equal(field.id, "name")
  assert.equal(field.type, "field")
  assert.equal(field.kind, "password")
  assert.equal(field.label, "x".repeat("Full name".length))
  assert.equal(field.value, "x".repeat("hunter2".length))
  assert.equal(field.placeholder, "x".repeat("Secret hint".length))
  assert.equal(field.options[0].value, "xxxxx")
  assert.equal(field.options[0].label, "x".repeat("Private option".length))
  assert.equal(field.options[0].disabled, false)
  assert.equal(btn.tone, "primary")
  assert.equal(btn.transition, "fade")
  assert.equal(btn.text, "xxxxxxx")
  assert.equal(btn.action.name, "book")
  assert.equal(btn.action.key, "k-1")
  assert.deepEqual(btn.action.args.who, { $input: "name" })
  assert.equal(btn.action.args.memo, "x".repeat("private note".length))
  assert.equal(btn.action.args.amount, 0)

  // Every enum property in coreCatalog and commonProps must remain unredacted.
  const checkRule = (key, rule) => {
    if (rule.enum) {
      for (const val of rule.enum) {
        const ev = { v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "n", props: { [key]: val } }] } }
        assert.equal(redactEvent(ev).data.patch[0].props[key], val, `enum ${key}=${val} should stay`)
      }
    }
    if (rule.items) checkRule(key, rule.items)
    if (rule.fields) for (const [fk, fr] of Object.entries(rule.fields)) checkRule(fk, fr)
  }
  for (const [k, r] of Object.entries(commonProps)) checkRule(k, r)
  for (const def of Object.values(coreCatalog.components)) {
    for (const [k, r] of Object.entries(def.props)) checkRule(k, r)
  }

  // Private strings in custom node properties, nested objects, and unknown event bodies are redacted.
  const secret = "PRIVATE-7781"
  const up = (patch) => ({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [patch] } })
  for (const ev of [
    up({ op: "insert", parentId: "s", node: { id: "c", type: "patient-card", patient: { id: secret, code: secret, path: secret } } }),
    up({ op: "set", nodeId: "c", props: { code: secret } }),
    up({ op: "set", nodeId: "c", props: { path: secret } }),
    { v: 3, type: "surface.note", data: { surfaceId: "s", body: { code: secret } } },
  ]) {
    assert.equal(JSON.stringify(redactEvent(ev)).includes(secret), false, `must redact ${JSON.stringify(ev)}`)
  }
})

test("redaction removes every private content string from all nine interface fixtures", () => {
  const sensitive = [
    "Booking", "Guest details", "Full name", "Ada Lovelace", "Confirm booking", "Total: $120", "Total: $115",
    "Weekly latency", "p95 latency (ms)", "Peak on Tue at 18 ms", "Build jobs", "Recent jobs", "Passed",
    "Release approval", "This promotes build 42 to staging.", "Setup wizard", "Service health", "1,240 req/s",
    "Parallel agents", "Drafting", "All checks passed", "Compare options", "$10 / month", "Analysis summary",
    "Found 2 anomalies", "https://example.org/traces/run-42.json", "sha256:0123456789abcdef",
  ]
  const rec = createRecorder()
  for (const iface of interfaces) {
    for (const ev of iface.events) rec.record(ev)
  }
  const serialized = JSON.stringify(rec.recording())
  for (const text of sensitive) {
    assert.equal(serialized.includes(text), false, `redacted recording must not contain "${text}"`)
  }
})

test("replayInto calls receive only, supports until, and gives identical results twice", () => {
  const rec = createRecorder({ redact: false, now: () => 42 })
  for (const ev of interfaces[0].events) rec.record(ev)
  const recording = rec.recording()

  const makeMockSession = () => {
    const calls = []
    return {
      calls,
      receive(raw) {
        calls.push(raw.type)
        return { outcome: "applied", surfaceId: raw.data.surfaceId, revision: raw.data.revision ?? raw.data.nextRevision }
      },
      surface() { throw Error("must not touch surface") },
      surfaceIds() { throw Error("must not touch surfaceIds") },
      subscribe() { throw Error("must not subscribe") },
      actions() { throw Error("must not read actions") },
      settleAction() { throw Error("must not settleAction") },
      retryAction() { throw Error("must not retryAction") },
      checkpoint() { throw Error("must not checkpoint") },
      restore() { throw Error("must not restore") },
      hello() { throw Error("must not call hello") },
      close() { throw Error("must not close") },
      dispose() { throw Error("must not dispose") },
    }
  }

  const s1 = makeMockSession()
  const s2 = makeMockSession()
  const r1 = replayInto(s1, recording)
  const r2 = replayInto(s2, recording)
  assert.deepEqual(r1, r2)
  assert.deepEqual(s1.calls, ["surface.started", "surface.updated", "surface.completed"])

  const s3 = makeMockSession()
  const partial = replayInto(s3, recording, { until: 2 })
  assert.equal(partial.length, 2)
  assert.deepEqual(s3.calls, ["surface.started", "surface.updated"])

  assert.deepEqual(replayInto(s3, { format: "bad", version: 1, dropped: 0, events: [] }), [])
  // Malformed entries in a recording are skipped without throwing.
  assert.deepEqual(replayInto(s3, { format: "open-genui-recording", version: 1, dropped: 0, events: [null, 5, {}] }), [])
})

test("createInspector bounds entries, filters, counts, and explains every SurfaceCode", () => {
  const insp = createInspector({ limit: 3 })
  insp.onTrace({ at: 1, kind: "event", outcome: "applied", surfaceId: "a", revision: 0, eventType: "surface.started" })
  insp.onTrace({ at: 2, kind: "input", outcome: "set", surfaceId: "a", ids: ["name"] })
  insp.onTrace({ at: 3, kind: "event", outcome: "rejected", surfaceId: "b", code: "unknown_node" })
  insp.onTrace({ at: 4, kind: "snapshot_request", outcome: "requested", surfaceId: "b", revision: 2 })

  assert.equal(insp.entries().length, 3)
  assert.equal(insp.entries()[0].at, 2)
  assert.equal(insp.entries({ surfaceId: "b" }).length, 2)
  assert.equal(insp.entries({ kind: "input" }).length, 1)
  assert.deepEqual(insp.counts(), {
    "event:applied": 1,
    "input:set": 1,
    "event:rejected": 1,
    "snapshot_request:requested": 1,
  })

  for (const code of ALL_SURFACE_CODES) {
    const msg = insp.explain({ at: 10, kind: "event", outcome: "rejected", surfaceId: "s", code })
    assert.equal(typeof msg, "string")
    assert.ok(msg.length > 10, `short explanation for ${code}`)
    assert.ok(msg.includes(";"), `explanation for ${code} should state cause and repair: ${msg}`)
  }
  assert.ok(insp.explain({ at: 10, kind: "snapshot_request", outcome: "requested", surfaceId: "s" }).includes("surface.started"))
  assert.ok(insp.explain({ at: 10, kind: "event", outcome: "applied", surfaceId: "s" }).includes("no repair"))
  for (const failed of [
    { at: 10, kind: "action", outcome: "refused", surfaceId: "s", code: "outcome_unknown" },
    { at: 10, kind: "action", outcome: "refused", surfaceId: "s", code: "invalid_input" },
    { at: 10, kind: "restore", outcome: "rejected", surfaceId: null, code: "unsupported_checkpoint" },
    { at: 10, kind: "action", outcome: "failed", surfaceId: "s" },
  ]) {
    const text = insp.explain(failed)
    assert.equal(/no repair needed/.test(text), false, `failure must not say no repair needed: ${text}`)
    if (failed.code) assert.ok(text.includes(failed.code), `explanation should include code ${failed.code}: ${text}`)
  }

  insp.clear()
  assert.equal(insp.entries().length, 0)
  assert.deepEqual(insp.counts(), {})
})

test("outline formats nested nodes, inputs, passwords, actions, degraded nodes, and root fallback", () => {
  const nodes = new Map([
    ["h", { id: "h", type: "heading", props: { text: "Order\nReview" } }],
    ["g", { id: "g", type: "group", props: { title: "Form" } }],
    ["name", { id: "name", type: "field", props: { label: "Name" }, input: { value: "Ada", source: "user", conflict: { value: "Bob", revision: 2 } } }],
    ["pw", { id: "pw", type: "field", props: { label: "Secret", kind: "password" }, input: { value: "top-secret", source: "user", problem: "too_long" } }],
    ["r1", { id: "r1", type: "row", props: { cells: { a: "item", b: 42 } } }],
    ["unk", { id: "unk", type: "text", props: { text: "Fallback" }, degraded: { type: "map", reason: "unknown_component" } }],
    ["ok", { id: "ok", type: "button", props: { text: "Send" }, action: { name: "submit", state: "ready" } }],
  ])
  const kids = new Map([["s", ["h", "g", "r1", "unk", "ok"]], ["g", ["name", "pw"]]])
  const mockView = {
    id: "s",
    size: nodes.size,
    info: () => ({ id: "s", epoch: null, revision: 1, status: "completed", waiting: "no", missing: [] }),
    getNode: (id) => nodes.get(id),
    getChildIds: (id) => kids.get(id) ?? [],
  }
  const text = outline(mockView)
  assert.equal(text.includes("top-secret"), false)
  assert.equal(text, [
    'heading #h "Order\\nReview"',
    'group #g "Form"',
    '  field #name "Name" value="Ada" conflict',
    '  field #pw "Secret" value=[redacted] problem=too_long',
    'row #r1 "item | 42"',
    'text [degraded:map] #unk "Fallback"',
    'button #ok "Send" action=submit:ready',
  ].join("\n"))

  const fallbackView = {
    ...mockView,
    info: () => ({ id: "s", epoch: null, revision: 0, status: "streaming", waiting: "no", missing: ["chart@2"], fallback: "Upgrade app." }),
  }
  assert.equal(outline(fallbackView), "fallback: Upgrade app.")
})

test("a \"__proto__\" key in a message stays data in a redacted recording and never becomes a prototype", () => {
  const event = JSON.parse('{"v":2,"type":"surface.updated","data":{"surfaceId":"s","baseRevision":0,"nextRevision":1,"patch":[{"op":"data","path":"/a","value":{"__proto__":{"secret":"abc"}}}]}}')
  const { value } = redactEvent(event).data.patch[0]
  assert.equal(Object.getPrototypeOf(value), Object.prototype)
  assert.deepEqual(Object.keys(value), ["__proto__"])
  assert.equal(JSON.stringify(value), '{"__proto__":{"secret":"xxx"}}')
})

test("a property with the name of an object method is content, and a recorder keeps the event", () => {
  for (const key of ["toString", "valueOf", "constructor", "hasOwnProperty", "__proto__"]) {
    const value = "private-words", node = JSON.parse(`{"id":"n","type":"text","text":"Hi","${key}":"${value}"}`), { id: _id, type: _type, ...props } = node
    const events = [
      { v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [node] } } },
      { v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "n", props }] } },
    ]
    const session = createSurfaceSession(), recorder = createRecorder()
    for (const event of events) {
      const text = JSON.stringify(event)
      assert.equal(session.receive(text).outcome, "applied", key)
      recorder.record(text)
      assert.equal(JSON.stringify(redactEvent(event)), text.replaceAll(value, "x".repeat(value.length)).replaceAll('"Hi"', '"xx"'), key)
    }
    const { events: kept, dropped } = recorder.recording()
    assert.deepEqual([kept.length, dropped], [2, 0], key)
  }
})

test("redactEvent has no limit of depth, and a cycle ends with an error", () => {
  let deep = "secret"
  for (let i = 0; i < 100_000; i++) deep = i % 2 ? [deep] : { next: deep }
  let at = redactEvent({ v: 2, type: "surface.updated", data: { patch: [{ op: "data", path: "/a", value: deep }] } }).data.patch[0].value
  while (typeof at === "object") at = Array.isArray(at) ? at[0] : at.next
  assert.equal(at, "xxxxxx")
  // A cycle is seen where it closes, so it costs no time and no memory. Before, one million containers came first.
  const one = {}, list = [], far = { data: { root: { children: [{ id: "a" }] } } }
  one.self = one
  list.push(list)
  far.data.root.children[0].back = far.data
  for (const cycle of [one, list, far]) {
    const heap = process.memoryUsage().heapUsed, started = performance.now()
    assert.throws(() => redactEvent(cycle), RangeError)
    assert.ok(performance.now() - started < 500 && process.memoryUsage().heapUsed - heap < 16e6, "A cycle took too long or too much memory")
  }
  // The same object in two places is no cycle.
  const shared = { word: "secret" }
  assert.deepEqual(redactEvent({ data: { a: shared, b: [shared, { c: shared }] } }), { data: { a: { word: "xxxxxx" }, b: [{ word: "xxxxxx" }, { c: { word: "xxxxxx" } }] } })
})

test("a reference stays readable where the protocol reads one, and is content everywhere else", () => {
  const up = (...patch) => ({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch } })
  const kept = [
    { op: "set", nodeId: "n", props: { text: { $bind: "/total" }, cells: { a: { $bind: "/a" } }, action: { name: "go", args: { who: { $input: "name" }, sum: { $bind: "/total" } } } } },
    { op: "insert", parentId: "s", node: { id: "n", type: "text", text: { $bind: "/total" }, fallback: { type: "text", text: { $bind: "/other" } }, action: { $bind: "/act" } } },
    { op: "insert", parentId: "s", node: { id: "m", type: "later", fallback: { $bind: "/spare" } } },
    { op: "insert", parentId: "s", node: { id: "t", type: "table", label: { $bind: "/l" }, columns: { $bind: "/columns" }, children: [{ id: "r", type: "row", cells: { $bind: "/cells" } }] } },
  ]
  assert.deepEqual(redactEvent(up(...kept)), up(...kept))
  const secret = "PRIVATE", both = { $bind: secret, $input: secret }, path = { $bind: `/${secret}`, $input: secret }
  for (const event of [
    up({ op: "data", path: "/a", value: both }), up({ op: "data", path: "/a", value: path }), up({ op: "data", path: "/a", value: { deep: [path] } }),
    up({ op: "set", nodeId: "n", props: { text: both } }), up({ op: "set", nodeId: "n", props: { list: [path] } }), up({ op: "set", nodeId: "n", props: { cells: { a: { b: path } } } }),
    // Beside the properties of a node, and in lists, it is an unknown key.
    ...[{ $bind: `/${secret}` }, { fallback: { type: "group", children: [{ id: "b", type: "text", $bind: `/${secret}` }] } }, { columns: [{ key: "a", $bind: `/${secret}` }] }, { action: [{ $bind: `/${secret}` }] },
      { action: { name: "go", args: [path] } }, { options: [{ value: "a", label: path }] }].map((more) => up({ op: "insert", parentId: "s", node: { id: "n", type: "text", text: "Hi", ...more } })),
    up({ op: "set", nodeId: "n", $bind: `/${secret}` }),
    { v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "n", type: "text", text: "Hi", $bind: `/${secret}` }] } } },
    { v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [], data: path } } },
    { v: 3, type: "surface.note", data: { surfaceId: "s", body: path } },
  ]) assert.ok(!JSON.stringify(redactEvent(event)).includes(secret), JSON.stringify(event))
})

test("a former password stays hidden in an outline after the producer changed its kind", () => {
  const session = createSurfaceSession()
  session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", revision: 0, root: { children: [{ id: "pw", type: "field", label: "Password", kind: "password" }] } } })
  const view = session.surface("s")
  view.setInput("pw", "TOP_SECRET")
  assert.equal(view.getNode("pw").input.secret, true)
  session.receive({ v: 2, type: "surface.updated", data: { surfaceId: "s", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "pw", props: { kind: "text" } }] } })
  assert.equal(view.getNode("pw").input.secret, true)
  assert.equal(outline(view), 'field #pw "Password" value=[redacted]')
  view.clearInput("pw")
  assert.equal(view.getNode("pw").input.secret, undefined)
})
