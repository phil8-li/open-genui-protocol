// Stage 3 & Stage 4 adversarial, edge-case, negative-control, DOM/React parity, and 600-trace seeded verification.
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { mountSurface } from "../dist/dom.js"
import { createInspector, createRecorder, outline, redactEvent } from "../dist/inspect.js"
import { Surface } from "../dist/react.js"
import { createSurfaceSession, toFlatState } from "../dist/surface.js"
import { createSyntheticDom } from "../fixtures/dom.mjs"
import { fakeClock, group, open, random, stream } from "./surface-fixtures.mjs"

export const ADVERSARIAL_SEED = 20261225

// ---------------------------------------------------------------------------------------------------------------------- helpers

function createDomEnv() {
  const { doc, root } = createSyntheticDom()
  const create = doc.createElement.bind(doc)
  doc.createElement = (tagName) => {
    const el = create(tagName)
    el.hidden = el.checked = false
    return Object.defineProperty(el, "nextSibling", {
      get() {
        const siblings = this.parentNode?.children ?? []
        return siblings[siblings.indexOf(this) + 1] ?? null
      },
    })
  }
  return { doc, root }
}

const walk = (el, pred, out = []) => {
  if (pred(el)) out.push(el)
  for (const child of el.children) walk(child, pred, out)
  return out
}
const firstTag = (el, name) => walk(el, (n) => n.tagName === name)[0]
const firstPart = (el, name) => walk(el, (n) => n.getAttribute("data-part") === name)[0]
const allText = (el) => walk(el, () => true).map((n) => n.textContent).join(" ")
const allVisibleAndValues = (el) => walk(el, () => true).map((n) => `${n.textContent} ${n.value ?? ""}`).join(" ")
const childNodeIds = (el) => walk(el, (n) => n.parentNode === el).map((n) => n.getAttribute("data-node-id"))

function focusOwner(doc, root) {
  for (let el = doc.activeElement; el; el = el.parentNode) {
    if (el === root) return "root"
    const id = el.getAttribute("data-node-id")
    if (id) return id
  }
  return null
}

function compose(input, value) {
  input.focus()
  input.dispatchEvent("compositionstart")
  input.value = value
  input.dispatchEvent("input", { isComposing: true })
}

function typeIn(input, value) {
  input.focus()
  input.value = value
  input.dispatchEvent("input")
}

function unescapeHtml(str) {
  return str
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
}

const parityComponents = {
  group: ({ node, children }) =>
    createElement("section", {
      "data-node-id": node.id,
      "data-node-type": node.type,
      "data-degraded": node.degraded?.reason,
      hidden: node.props.hidden === true,
    }, children),
  disclosure: ({ node, children }) =>
    createElement("section", {
      "data-node-id": node.id,
      "data-node-type": node.type,
      "data-open": String(node.input?.value === true),
      hidden: node.props.hidden === true,
    }, children),
  text: ({ node }) =>
    createElement("p", {
      "data-node-id": node.id,
      "data-degraded": node.degraded?.reason,
      hidden: node.props.hidden === true,
    }, String(node.props.text ?? "")),
  heading: ({ node }) =>
    createElement("h2", {
      "data-node-id": node.id,
      hidden: node.props.hidden === true,
    }, String(node.props.text ?? "")),
  notice: ({ node }) =>
    createElement("div", {
      "data-node-id": node.id,
      hidden: node.props.hidden === true,
    }, String(node.props.text ?? "")),
  field: ({ node }) => {
    const { input, props, degraded } = node
    if (degraded || !input) {
      return createElement("div", {
        "data-node-id": node.id,
        "data-degraded": degraded?.reason ?? "true",
        hidden: props.hidden === true,
      }, String(props.label ?? ""))
    }
    const secret = input.secret === true || props.kind === "password"
    return createElement("div", {
      "data-node-id": node.id,
      "data-secret": secret ? "true" : undefined,
      "data-problem": input.problem,
      "data-conflict": input.conflict ? (secret ? "masked" : String(input.conflict.value ?? "")) : undefined,
      hidden: props.hidden === true,
    }, createElement("input", {
      type: secret ? "password" : "text",
      readOnly: true,
      value: String(input.value ?? ""),
    }))
  },
  checkbox: ({ node }) =>
    createElement("div", {
      "data-node-id": node.id,
      "data-degraded": node.degraded?.reason,
      hidden: node.props.hidden === true,
    }, createElement("input", {
      type: "checkbox",
      readOnly: true,
      checked: node.input?.value === true,
    })),
  button: ({ node }) => {
    const state = node.action?.state ?? "off"
    const answerText = (st, msg) => msg || (st === "failed" || st === "rejected" ? "Failed." : st === "unknown" ? "Outcome unknown." : "")
    const last = answerText(node.action?.last?.status, node.action?.last?.message)
    const text = answerText(state, node.action?.message) || (last && (state === "pending" || state === "done") ? `Earlier request: ${last}` : last)
    return createElement("div", {
      "data-node-id": node.id,
      "data-degraded": node.degraded?.reason,
      hidden: node.props.hidden === true,
    },
    createElement("button", {
      "data-action-state": state,
      disabled: state !== "ready" && state !== "failed",
    }, String(node.props.text ?? "")),
    createElement("span", { role: "status" }, text))
  },
  row: ({ node }) =>
    createElement("div", {
      "data-node-id": node.id,
      "data-node-type": "row",
      hidden: node.props.hidden === true,
    }, node.props.cells && typeof node.props.cells === "object" ? Object.values(node.props.cells).join(" ") : ""),
}

function renderReactView(session, surfaceId) {
  let element = null
  const Probe = () => {
    element = Surface({ session, surfaceId, components: parityComponents })
    return element
  }
  const html = renderToStaticMarkup(createElement(Probe))
  return { key: element?.key ?? null, html }
}

/** Extracts the opening tag + immediate content of a node from React SSR markup and compares against ./dom. */
function compareDomAndReact(session, surfaceId, mounted, root, nodeIds) {
  const view = session.surface(surfaceId)
  const react = renderReactView(session, surfaceId)
  const diffs = []
  if (!view) {
    if (root.children.length !== 0) diffs.push(`closed: dom has ${root.children.length} children`)
    if (react.html !== "" || react.key !== null) diffs.push(`closed: react html=${react.html} key=${react.key}`)
    return { ok: diffs.length === 0, diffs, react }
  }

  for (const id of nodeIds) {
    const node = view.getNode(id)
    const domEl = mounted.element(id)
    const marker = `data-node-id="${id}"`
    const hasReact = react.html.includes(marker)
    if (!node) {
      if (domEl) diffs.push(`${id}: absent in view but present in dom`)
      if (hasReact) diffs.push(`${id}: absent in view but present in react`)
      continue
    }
    if (!domEl) { diffs.push(`${id}: missing in dom`); continue }
    if (!hasReact) { diffs.push(`${id}: missing in react`); continue }

    // Locate this node's opening tag in React HTML
    const idx = react.html.indexOf(marker)
    const tagStart = react.html.lastIndexOf("<", idx)
    const tagEnd = react.html.indexOf(">", idx)
    const openTag = react.html.slice(tagStart, tagEnd + 1)

    const domHidden = domEl.hidden === true
    const reactHidden = /\bhidden(?:="")?/.test(openTag)
    if (domHidden !== reactHidden) diffs.push(`${id}: hidden mismatch dom=${domHidden} react=${reactHidden}`)

    const domDegraded = domEl.getAttribute("data-degraded") !== null
    const reactDegraded = /\bdata-degraded="/.test(openTag)
    if (domDegraded !== reactDegraded) diffs.push(`${id}: degraded mismatch dom=${domDegraded} react=${reactDegraded}`)

    if (node.type === "field" && !domDegraded && node.input) {
      const domInput = firstTag(domEl, "INPUT") ?? firstTag(domEl, "TEXTAREA") ?? firstTag(domEl, "SELECT")
      const afterTag = react.html.slice(tagEnd + 1)
      const reactInputMatch = afterTag.match(/^<input\b[^>]*>/)
      if (!domInput || !reactInputMatch) {
        diffs.push(`${id}: missing input control dom=${!!domInput} react=${!!reactInputMatch}`)
      } else {
        const reactInputTag = reactInputMatch[0]
        const reactType = reactInputTag.match(/\btype="([^"]*)"/)?.[1] ?? "text"
        const reactVal = unescapeHtml(reactInputTag.match(/\bvalue="([^"]*)"/)?.[1] ?? "")
        const domSecret = domInput.type === "password"
        const reactSecret = reactType === "password"
        if (domSecret !== reactSecret) diffs.push(`${id}: password mask mismatch dom=${domInput.type} react=${reactType}`)
        if (domInput.value !== reactVal) diffs.push(`${id}: input value mismatch dom=${JSON.stringify(domInput.value)} react=${JSON.stringify(reactVal)}`)
        if (domSecret) {
          const domConflict = firstPart(domEl, "conflict")
          if (domConflict && firstTag(domConflict, "SPAN")?.textContent !== "Updated.") {
            diffs.push(`${id}: secret conflict not masked in dom`)
          }
          const reactConflict = openTag.match(/\bdata-conflict="([^"]*)"/)?.[1]
          if (node.input.conflict && reactConflict !== "masked") {
            diffs.push(`${id}: secret conflict not masked in react (${reactConflict})`)
          }
        }
      }
    }

    if (node.type === "button" && !domDegraded) {
      const domBtn = firstTag(domEl, "BUTTON")
      const domState = domBtn?.getAttribute("data-action-state") ?? "off"
      const afterTag = react.html.slice(tagEnd + 1)
      const reactState = afterTag.match(/<button\b[^>]*data-action-state="([^"]*)"/)?.[1] ?? "off"
      if (domState !== reactState) diffs.push(`${id}: action state mismatch dom=${domState} react=${reactState}`)
      const domStatus = walk(domEl, (e) => e.getAttribute("role") === "status")[0]?.textContent ?? ""
      const reactStatus = unescapeHtml(afterTag.match(/<span role="status">([^<]*)<\/span>/)?.[1] ?? "")
      if (domStatus !== reactStatus) diffs.push(`${id}: status mismatch dom=${JSON.stringify(domStatus)} react=${JSON.stringify(reactStatus)}`)
    }
  }
  return { ok: diffs.length === 0, diffs, react }
}

function scanDiagnostics(traces, inspector, recorder, forbidden) {
  const entries = inspector.entries()
  const rec = recorder.recording()
  const counts = inspector.counts()
  const explanations = entries.map((e) => inspector.explain(e))
  const blob = JSON.stringify({ traces, entries, counts, explanations, rec })
  const hits = []
  for (const token of forbidden) {
    if (token && blob.includes(token)) hits.push(token)
  }
  return { hits, eventsScanned: traces.length + rec.events.length }
}

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

function itineraryNodes(key = "book-trip", extraHidden = false) {
  return [
    { id: "dest", type: "field", label: "Destination" },
    { id: "notes", type: "field", label: "Notes" },
    { id: "pin", type: "field", label: "PIN", kind: "password" },
    { id: "extra", type: "field", label: "Extra", ...(extraHidden ? { hidden: true } : {}) },
    {
      id: "confirm",
      type: "button",
      text: "Confirm",
      liveAction: true,
      action: {
        name: "confirm",
        key,
        args: {
          dest: { $input: "dest" },
          notes: { $input: "notes" },
          pin: { $input: "pin" },
          extra: { $input: "extra" },
        },
      },
    },
    {
      id: "hold",
      type: "button",
      text: "Hold",
      liveAction: true,
      action: {
        name: "hold",
        key: `${key}-hold`,
        args: { dest: { $input: "dest" } },
      },
    },
  ]
}

// ---------------------------------------------------------------------------------------------------------------------- 1. A -> B -> A full 5-point verification

test("A -> B -> A: full 5-point verification across DOM, React SSR, onAction, snapshot/checkpoint, stale retry/settlement, and diagnostics", async () => {
  const clock = fakeClock()
  const traces = []
  const inspector = createInspector({ limit: 500 })
  const recorder = createRecorder({ now: () => clock.now() })
  const calls = []
  const deferred = new Map()

  const session = createSurfaceSession({
    clock,
    scope: "trip-a",
    onTrace(entry) {
      traces.push(entry)
      inspector.onTrace(entry)
    },
    onAction(request, { signal }) {
      calls.push({ request, signal })
      let resolve
      const promise = new Promise((r) => { resolve = r })
      deferred.set(request.id, { resolve, signal, request })
      return promise
    },
  })

  const dom = createDomEnv()
  const mounted = mountSurface(dom.root, session, "trip")
  const receive = (ev) => {
    recorder.record(ev)
    return session.receive(ev)
  }

  const epA = stream("trip", "ep-a1")
  const epB = stream("trip", "ep-b1")
  const nodeIds = ["dest", "notes", "pin", "extra", "qty", "confirm", "hold"]
  const nodesA = (key = "book-trip", extraHidden = false) => [
    ...itineraryNodes(key, extraHidden),
    { id: "qty", type: "field", label: "Seats", kind: "number" },
  ]
  const forbiddenInDiag = [
    "KyotoAlphaVal", "NotesAlphaVal", "SecretPinA999", "HiddenAlphaVal", "ServerConflictA", "bad-qty-A",
    "OsakaBetaVal", "NotesBetaVal", "SecretPinB777", "HiddenBetaVal",
    "trip-a", "trip-b", "spoof-wire-scope",
  ]

  // --- Phase 1: Scope A setup, inputs (visible + hidden + secret password + live validation error), conflict, and two pending async actions ---
  assert.equal(receive(epA.start(nodesA())).outcome, "applied")
  const viewA = session.surface("trip")
  assert.equal(viewA.info().scope, "trip-a")

  typeIn(firstTag(mounted.element("dest"), "INPUT"), "KyotoAlphaVal")
  typeIn(firstTag(mounted.element("notes"), "INPUT"), "NotesAlphaVal")
  typeIn(firstTag(mounted.element("pin"), "INPUT"), "SecretPinA999")
  typeIn(firstTag(mounted.element("extra"), "INPUT"), "HiddenAlphaVal")
  typeIn(firstTag(mounted.element("qty"), "INPUT"), "bad-qty-A")
  assert.equal(viewA.getNode("qty").input.problem, "bad_number")
  assert.equal(firstTag(mounted.element("qty"), "INPUT").getAttribute("aria-invalid"), "true")
  assert.equal(firstPart(mounted.element("qty"), "error")?.textContent, "Invalid number.")

  // Hide `extra` and inject a conflict on `dest` and `pin`
  assert.equal(receive(epA.update(0,
    { op: "set", nodeId: "extra", props: { hidden: true } },
    { op: "set", nodeId: "dest", props: { value: "ServerConflictA" } },
    { op: "set", nodeId: "pin", props: { value: "ServerPinConflictA" } },
  )).outcome, "applied")

  // Fire confirm (promiseA) and hold (promiseA2)
  const actA1 = viewA.act("confirm")
  const actA2 = viewA.act("hold")
  assert.equal(actA1.ok, true)
  assert.equal(actA2.ok, true)
  const aId = actA1.action.id
  const a2Id = actA2.action.id
  const { resolve: resolveA, signal: signalA } = deferred.get(aId)
  const { resolve: resolveA2, signal: signalA2 } = deferred.get(a2Id)

  const cpA = session.checkpoint()

  // 5-Point verification in Phase 1 (Scope A)
  // (1) Screen: DOM & React SSR
  const parityA = compareDomAndReact(session, "trip", mounted, dom.root, nodeIds)
  assert.equal(parityA.ok, true, parityA.diffs.join("; "))
  assert.equal(firstTag(mounted.element("pin"), "INPUT").type, "password")
  assert.doesNotMatch(allText(dom.root), /SecretPinA999|ServerPinConflictA/)
  assert.equal(firstPart(mounted.element("dest"), "conflict") !== undefined, true)
  const reactKeyA = parityA.react.key
  assert.notEqual(reactKeyA, null)
  // (2) Actual onAction args & scope
  assert.equal(calls.length, 2)
  assert.equal(calls[0].request.scope, "trip-a")
  assert.deepEqual(calls[0].request.args, {
    dest: "KyotoAlphaVal", notes: "NotesAlphaVal", pin: "SecretPinA999", extra: "HiddenAlphaVal",
  })
  // (3) snapshot() & checkpoint()
  const snapAJson = JSON.stringify(viewA.snapshot())
  const cpAJson = JSON.stringify(cpA)
  assert.doesNotMatch(snapAJson, /KyotoAlphaVal|NotesAlphaVal|SecretPinA999|HiddenAlphaVal/)
  assert.doesNotMatch(cpAJson, /SecretPinA999/)
  assert.equal(cpA.surfaces[0].scope, "trip-a")
  assert.equal(cpA.actions.find((a) => a.id === aId).args, null, "Action containing password must redact args in checkpoint")
  assert.deepEqual(cpA.actions.find((a) => a.id === a2Id).args, { dest: "KyotoAlphaVal" })
  // (4) Stale/duplicate action while pending
  assert.equal(viewA.act("confirm").code, "pending")
  // (5) Trace & diagnostics
  const diagA = scanDiagnostics(traces, inspector, recorder, forbiddenInDiag)
  assert.deepEqual(diagA.hits, [])
  assert.ok(diagA.eventsScanned > 0)

  // --- Phase 2: Switch A -> B, spoof wire scope, release promiseA, late wire/API settlement, foreign restore, recreate controls, fire B action ---
  assert.equal(session.setScope("trip", "trip-b"), true)
  assert.equal(signalA.aborted, true)
  assert.equal(signalA2.aborted, true)
  assert.equal(viewA.act("confirm").code, "disposed")
  assert.equal(viewA.setInput("dest", "StaleWriteA"), false)
  assert.equal(compareDomAndReact(session, "trip", mounted, dom.root, nodeIds).ok, true)

  // Open B with identical IDs, duplicate action.key, and adversarial wire `scope` injection
  const startB = epB.start(nodesA("book-trip", false))
  startB.scope = "spoof-wire-scope"
  startB.data.scope = "trip-a"
  startB.data.root.scope = "trip-a"
  startB.meta = { source: "wire-host", scope: "spoof-wire-scope" }
  assert.equal(receive(startB).outcome, "applied")

  const viewB = session.surface("trip")
  assert.equal(viewB.info().scope, "trip-b")

  // Release promiseA during B
  resolveA({ status: "succeeded", message: "Booked A" })
  await flushMicrotasks()

  // Late surface.action, settleAction, retryAction for A's action IDs during B
  const lateActionEvent = epA.result(aId, "succeeded", "Booked A Wire")
  lateActionEvent.data.scope = "trip-a"
  const lateActionRes = receive(lateActionEvent)
  assert.deepEqual([lateActionRes.outcome, lateActionRes.code], ["ignored", "unknown_action"])
  assert.equal(session.settleAction(aId, { status: "succeeded", message: "Booked A Settle" }), false)
  assert.equal(session.retryAction(aId).code, "no_action")
  assert.equal(session.settleAction(a2Id, { status: "succeeded" }), false)
  assert.equal(session.retryAction(a2Id).code, "no_action")

  // Try restoring A's checkpoint during B -> MUST refuse with scope_mismatch
  const badRestore = session.restore(cpA)
  assert.equal(badRestore.ok, false)
  assert.equal(badRestore.code, "scope_mismatch")

  // Remove and recreate same-ID controls (`dest`, `qty`, `confirm`) in B -> verify zero stale A state/error/conflict/last
  assert.equal(receive(epB.update(0,
    { op: "remove", nodeId: "dest" },
    { op: "remove", nodeId: "qty" },
    { op: "remove", nodeId: "confirm" },
  )).outcome, "applied")
  assert.equal(receive(epB.update(1,
    { op: "insert", parentId: "trip", index: 0, node: { id: "dest", type: "field", label: "Destination" } },
    { op: "insert", parentId: "trip", index: 4, node: itineraryNodes("book-trip")[4] },
    { op: "insert", parentId: "trip", index: 6, node: { id: "qty", type: "field", label: "Seats", kind: "number" } },
  )).outcome, "applied")

  assert.equal(viewB.getNode("dest").input.value, null)
  assert.equal(viewB.getNode("dest").input.conflict, undefined)
  assert.equal(viewB.getNode("dest").input.problem, undefined)
  assert.equal(viewB.getNode("qty").input.value, null)
  assert.equal(viewB.getNode("qty").input.problem, undefined)
  assert.equal(firstTag(mounted.element("qty"), "INPUT").getAttribute("aria-invalid"), null)
  assert.equal(firstPart(mounted.element("qty"), "error"), undefined)
  assert.equal(viewB.getNode("confirm").action.last, undefined)
  assert.equal(viewB.getNode("confirm").action.state, "ready")

  // Enter B's inputs and fire B's confirm with duplicate action.key "book-trip"
  typeIn(firstTag(mounted.element("dest"), "INPUT"), "OsakaBetaVal")
  typeIn(firstTag(mounted.element("notes"), "INPUT"), "NotesBetaVal")
  typeIn(firstTag(mounted.element("pin"), "INPUT"), "SecretPinB777")
  typeIn(firstTag(mounted.element("extra"), "INPUT"), "HiddenBetaVal")

  const actB = viewB.act("confirm")
  assert.equal(actB.ok, true)
  const bId = actB.action.id
  assert.notEqual(bId, aId, "Duplicate action.key across scopes MUST produce distinct action IDs")
  assert.equal(actB.action.scope, "trip-b")

  // 5-Point verification in Phase 2 (Scope B)
  // (1) DOM & React SSR
  const parityB = compareDomAndReact(session, "trip", mounted, dom.root, nodeIds)
  assert.equal(parityB.ok, true, parityB.diffs.join("; "))
  assert.notEqual(parityB.react.key, reactKeyA, "React must assign a fresh key after scope switch")
  assert.doesNotMatch(allVisibleAndValues(dom.root), /KyotoAlphaVal|NotesAlphaVal|SecretPinA999|HiddenAlphaVal|ServerConflictA|Booked A/)
  assert.doesNotMatch(parityB.react.html, /KyotoAlphaVal|NotesAlphaVal|SecretPinA999|HiddenAlphaVal|ServerConflictA|Booked A/)
  // (2) Actual onAction args & scope
  assert.equal(calls.length, 3)
  assert.equal(calls[2].request.scope, "trip-b")
  assert.deepEqual(calls[2].request.args, {
    dest: "OsakaBetaVal", notes: "NotesBetaVal", pin: "SecretPinB777", extra: "HiddenBetaVal",
  })
  // (3) snapshot() & checkpoint()
  const cpB = session.checkpoint()
  assert.doesNotMatch(JSON.stringify([viewB.snapshot(), cpB]), /KyotoAlphaVal|NotesAlphaVal|SecretPinA999|HiddenAlphaVal|SecretPinB777|Booked A/)
  assert.equal(cpB.surfaces[0].scope, "trip-b")
  // (4) Stale retry/settlement still blocked
  assert.equal(session.settleAction(aId, { status: "failed" }), false)
  assert.equal(session.retryAction(aId).code, "no_action")
  // (5) Diagnostics
  const diagB = scanDiagnostics(traces, inspector, recorder, forbiddenInDiag)
  assert.deepEqual(diagB.hits, [])

  // --- Phase 3: Switch back B -> A, restore cpA, test F2 retired_epoch and late pre-switch promiseA2 (`ledger.get(id) !== item`) ---
  assert.equal(session.setScope("trip", "trip-a"), true)
  const restored = session.restore(cpA)
  assert.deepEqual(restored, { ok: true, surfaceIds: ["trip"] })

  const viewA2 = session.surface("trip")
  assert.equal(viewA2.info().scope, "trip-a")

  // F2: B's late surface.started and surface.updated MUST be rejected as retired_epoch
  const lateStartB = receive(epB.start(itineraryNodes()))
  assert.deepEqual([lateStartB.outcome, lateStartB.code], ["stale", "retired_epoch"])
  const lateUpdateB = receive(epB.update(2, { op: "set", nodeId: "dest", props: { value: "LateB" } }))
  assert.deepEqual([lateUpdateB.outcome, lateUpdateB.code], ["stale", "retired_epoch"])

  // B's action cannot be settled or retried in A
  assert.equal(session.settleAction(bId, { status: "succeeded", message: "Booked B" }), false)
  assert.equal(session.retryAction(bId).code, "no_action")
  assert.deepEqual(
    [receive(epB.result(bId, "succeeded", "Booked B Wire")).outcome, receive(epB.result(bId, "succeeded")).code],
    ["ignored", "unknown_action"],
  )

  // Release pre-switch promiseA2 AFTER restore: a2Id IS in ledger again, but is a NEW restored entry -> `ledger.get(id) !== item` MUST ignore it!
  assert.equal(session.actions("trip").find((a) => a.id === a2Id).status, "unknown")
  resolveA2({ status: "succeeded", message: "Stale A2 Succeeded" })
  await flushMicrotasks()
  assert.equal(session.actions("trip").find((a) => a.id === a2Id).status, "unknown", "Pre-switch Promise MUST NOT settle restored ledger entry")
  assert.equal(viewA2.getNode("hold").action.state, "unknown")
  assert.equal(viewA2.getNode("hold").action.last, undefined)

  // 5-Point verification in Phase 3 (Restored Scope A)
  // (1) DOM & React SSR
  const parityA2 = compareDomAndReact(session, "trip", mounted, dom.root, nodeIds)
  assert.equal(parityA2.ok, true, parityA2.diffs.join("; "))
  assert.notEqual(parityA2.react.key, parityB.react.key)
  assert.equal(firstTag(mounted.element("dest"), "INPUT").value, "KyotoAlphaVal")
  assert.equal(viewA2.getNode("pin").input.source, "server", "User secret password must not be restored from checkpoint")
  assert.equal(firstTag(mounted.element("pin"), "INPUT").value, "ServerPinConflictA", "Only producer value remains after password input is omitted from checkpoint")
  assert.equal(firstTag(mounted.element("pin"), "INPUT").type, "password")
  assert.doesNotMatch(allVisibleAndValues(dom.root), /OsakaBetaVal|NotesBetaVal|SecretPinB777|HiddenBetaVal|SecretPinA999|Stale A2 Succeeded|Booked B/)
  assert.doesNotMatch(parityA2.react.html, /OsakaBetaVal|NotesBetaVal|SecretPinB777|HiddenBetaVal|SecretPinA999|Stale A2 Succeeded|Booked B/)
  // (2) No extra onAction calls leaked
  assert.equal(calls.length, 3)
  // (3) snapshot() & checkpoint()
  const cpA2 = session.checkpoint()
  assert.doesNotMatch(JSON.stringify([viewA2.snapshot(), cpA2]), /OsakaBetaVal|SecretPinB777|SecretPinA999|Stale A2 Succeeded|Booked B/)
  // (4) Stale retry/settlement for B refused, and restored pending action requires explicit handling (`outcome_unknown`)
  assert.equal(viewA2.act("hold").code, "outcome_unknown")
  assert.equal(session.retryAction(bId).code, "no_action")
  // (5) Trace & diagnostics completely free of raw input, secrets, and scopes
  const diagFinal = scanDiagnostics(traces, inspector, recorder, [...forbiddenInDiag, "Stale A2 Succeeded", "Booked A", "Booked B"])
  assert.deepEqual(diagFinal.hits, [])
  assert.ok(inspector.counts()["restore:restored"] >= 1)
  assert.ok(inspector.counts()["restore:rejected"] >= 1)

  mounted.dispose()
  session.dispose()
})

// ---------------------------------------------------------------------------------------------------------------------- 2. Dual-itinerary Chinese IME challenge (unit + synthetic DOM + React SSR)

test("Dual-itinerary Chinese IME challenge (unit + DOM + React SSR): trip-kyoto vs trip-osaka", async () => {
  const clock = fakeClock()
  const traces = []
  const inspector = createInspector()
  const recorder = createRecorder({ now: () => clock.now() })
  const calls = []
  let resolveKyoto
  let kyotoSignal

  const session = createSurfaceSession({
    clock,
    scope: "trip-kyoto",
    onTrace(entry) {
      traces.push(entry)
      inspector.onTrace(entry)
    },
    onAction(request, { signal }) {
      calls.push(request)
      if (request.scope === "trip-kyoto") {
        kyotoSignal = signal
        return new Promise((r) => { resolveKyoto = r })
      }
      return { status: "succeeded", message: "Booked Osaka" }
    },
  })

  const dom = createDomEnv()
  const mounted = mountSurface(dom.root, session, "itinerary")
  const receive = (ev) => { recorder.record(ev); return session.receive(ev) }
  const nodeIds = ["dest", "notes", "pin", "extra", "confirm", "hold"]
  const kyoto1 = stream("itinerary", "kyoto-1")
  const kyoto2 = stream("itinerary", "kyoto-2")
  const osaka1 = stream("itinerary", "osaka-1")

  // Start trip-kyoto
  assert.equal(receive(kyoto1.start(itineraryNodes("trip-book"))).outcome, "applied")

  // (a) While typing Chinese in IME composition, reorder fields -> DOM preserves composition & text
  const destInput = firstTag(mounted.element("dest"), "INPUT")
  compose(destInput, "jingdu")
  assert.equal(receive(kyoto1.update(0,
    { op: "move", nodeId: "confirm", parentId: "itinerary", index: 0 },
    { op: "move", nodeId: "dest", parentId: "itinerary", index: 4 },
  )).outcome, "applied")
  destInput.value = "京都"
  destInput.dispatchEvent("compositionend")
  assert.equal(session.surface("itinerary").getNode("dest").input.value, "京都")
  assert.equal(firstTag(mounted.element("dest"), "INPUT").value, "京都")
  assert.equal(childNodeIds(dom.root)[0], "confirm")

  // Fill remaining Kyoto fields including secret pin and hidden extra
  typeIn(firstTag(mounted.element("notes"), "INPUT"), "岚山竹林")
  typeIn(firstTag(mounted.element("pin"), "INPUT"), "KyotoPin42")
  typeIn(firstTag(mounted.element("extra"), "INPUT"), "KyotoExtraHidden")
  assert.equal(receive(kyoto1.update(1, { op: "set", nodeId: "extra", props: { hidden: true } })).outcome, "applied")

  // (b) Delete & re-add `dest` with same ID mid-composition -> retains committed "京都" and accepts next edit
  compose(firstTag(mounted.element("dest"), "INPUT"), "京都shiyuan")
  assert.equal(receive(kyoto1.update(2, { op: "remove", nodeId: "dest" })).outcome, "applied")
  assert.equal(receive(kyoto1.update(3, { op: "insert", parentId: "itinerary", index: 0, node: { id: "dest", type: "field", label: "Destination" } })).outcome, "applied")
  assert.equal(firstTag(mounted.element("dest"), "INPUT").value, "京都")
  assert.equal(session.surface("itinerary").getNode("dest").input.value, "京都")

  // (c) Reopen in SAME scope (`trip-kyoto`, new epoch `kyoto-2`) -> retains multi-step input!
  assert.equal(receive(kyoto2.start(itineraryNodes("trip-book", true))).outcome, "applied")
  const viewK2 = session.surface("itinerary")
  assert.equal(viewK2.getNode("dest").input.value, "京都")
  assert.equal(viewK2.getNode("notes").input.value, "岚山竹林")
  assert.equal(viewK2.getNode("extra").input.value, "KyotoExtraHidden")
  assert.equal(compareDomAndReact(session, "itinerary", mounted, dom.root, nodeIds).ok, true)

  // Fire delayed Kyoto confirm action & save Kyoto checkpoint
  const actK = viewK2.act("confirm")
  assert.equal(actK.ok, true)
  const cpKyoto = session.checkpoint()
  assert.equal(cpKyoto.surfaces[0].scope, "trip-kyoto")
  assert.doesNotMatch(JSON.stringify(cpKyoto), /KyotoPin42/)

  // (d) Start IME composition, then switch to DIFFERENT scope (`trip-osaka`) & reopen
  compose(firstTag(mounted.element("dest"), "INPUT"), "yuliu")
  assert.equal(session.setScope("itinerary", "trip-osaka"), true)
  assert.equal(kyotoSignal.aborted, true)
  assert.equal(receive(osaka1.start(itineraryNodes("trip-book", false))).outcome, "applied")

  const viewO = session.surface("itinerary")
  assert.equal(viewO.info().scope, "trip-osaka")
  assert.equal(viewO.getNode("dest").input.value, null)
  assert.equal(viewO.getNode("notes").input.value, null)
  assert.equal(viewO.getNode("pin").input.value, null)
  assert.equal(viewO.getNode("extra").input.value, null)
  assert.equal(focusOwner(dom.doc, dom.root), null)

  // (e) Attempt restoring Kyoto checkpoint in Osaka -> scope_mismatch
  assert.equal(session.restore(cpKyoto).code, "scope_mismatch")

  // (f) Delay old action from trip-kyoto so its Promise settles during trip-osaka, then confirm Osaka
  resolveKyoto({ status: "succeeded", message: "Booked Kyoto Late" })
  await flushMicrotasks()
  assert.equal(viewO.getNode("confirm").action.last, undefined)
  assert.doesNotMatch(allVisibleAndValues(dom.root), /京都|岚山竹林|KyotoPin42|KyotoExtraHidden|Booked Kyoto Late/)

  const osakaDest = firstTag(mounted.element("dest"), "INPUT")
  compose(osakaDest, "daban")
  osakaDest.value = "大阪"
  osakaDest.dispatchEvent("compositionend")
  typeIn(firstTag(mounted.element("notes"), "INPUT"), "道顿堀")
  typeIn(firstTag(mounted.element("pin"), "INPUT"), "OsakaPin88")
  typeIn(firstTag(mounted.element("extra"), "INPUT"), "OsakaExtra")

  const actO = viewO.act("confirm")
  assert.equal(actO.ok, true)
  assert.notEqual(actO.action.id, actK.action.id)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].scope, "trip-osaka")
  assert.deepEqual(calls[1].args, {
    dest: "大阪", notes: "道顿堀", pin: "OsakaPin88", extra: "OsakaExtra",
  })

  // (g) Verify DOM, React SSR, snapshot/checkpoint, and diagnostics
  const parityO = compareDomAndReact(session, "itinerary", mounted, dom.root, nodeIds)
  assert.equal(parityO.ok, true, parityO.diffs.join("; "))
  assert.doesNotMatch(JSON.stringify([viewO.snapshot(), session.checkpoint()]), /京都|岚山竹林|KyotoPin42|OsakaPin88|Booked Kyoto Late/)
  const diag = scanDiagnostics(traces, inspector, recorder, [
    "京都", "岚山竹林", "KyotoPin42", "KyotoExtraHidden",
    "大阪", "道顿堀", "OsakaPin88", "OsakaExtra",
    "trip-kyoto", "trip-osaka", "Booked Kyoto Late",
  ])
  assert.deepEqual(diag.hits, [])

  // Switch back to trip-kyoto and restore cpKyoto -> ok: true!
  assert.equal(session.setScope("itinerary", "trip-kyoto"), true)
  assert.deepEqual(session.restore(cpKyoto), { ok: true, surfaceIds: ["itinerary"] })
  assert.equal(session.surface("itinerary").getNode("dest").input.value, "京都")
  assert.equal(session.surface("itinerary").getNode("notes").input.value, "岚山竹林")
  assert.equal(session.surface("itinerary").getNode("pin").input.value, null)
  assert.equal(compareDomAndReact(session, "itinerary", mounted, dom.root, nodeIds).ok, true)

  mounted.dispose()
  session.dispose()
})

// ---------------------------------------------------------------------------------------------------------------------- 3. Password -> plain text, degraded/fallback, rapid double-click

test("Adversarial transitions: password-to-text downgrade, degraded/fallback controls, and rapid double-click across scopes", async () => {
  // Password -> plain text downgrade
  const traces = []
  const recorder = createRecorder()
  const inspector = createInspector()
  const session = createSurfaceSession({
    scope: "trip-sec",
    onTrace(e) { traces.push(e); inspector.onTrace(e) },
    onAction: () => ({ status: "failed" }),
  })
  const dom = createDomEnv()
  const mounted = mountSurface(dom.root, session, "sec")
  const receive = (ev) => { recorder.record(ev); return session.receive(ev) }
  const s1 = stream("sec", "e1")
  assert.equal(receive(s1.start([
    { id: "pin", type: "field", label: "PIN", kind: "password" },
    { id: "go", type: "button", text: "Go", liveAction: true, action: { name: "go", args: { pin: { $input: "pin" } } } },
  ])).outcome, "applied")

  typeIn(firstTag(mounted.element("pin"), "INPUT"), "TopSecret8848")
  assert.equal(session.surface("sec").act("go").ok, true)
  assert.equal(receive(s1.update(0, { op: "set", nodeId: "pin", props: { kind: "text", value: "ServerPlain99" } })).outcome, "applied")

  const pinNode = session.surface("sec").getNode("pin")
  assert.equal(pinNode.input.secret, true)
  assert.equal(firstTag(mounted.element("pin"), "INPUT").type, "password")
  assert.equal(firstTag(firstPart(mounted.element("pin"), "conflict"), "SPAN").textContent, "Updated.")
  assert.doesNotMatch(allText(dom.root), /TopSecret8848|ServerPlain99/)
  assert.doesNotMatch(outline(session.surface("sec")), /TopSecret8848/)
  assert.doesNotMatch(JSON.stringify(toFlatState(session.surface("sec"))), /TopSecret8848/)
  assert.doesNotMatch(JSON.stringify([session.surface("sec").snapshot(), session.checkpoint()]), /TopSecret8848/)
  assert.equal(compareDomAndReact(session, "sec", mounted, dom.root, ["pin", "go"]).ok, true)
  assert.deepEqual(scanDiagnostics(traces, inspector, recorder, ["TopSecret8848", "ServerPlain99", "trip-sec"]).hits, [])
  mounted.dispose()
  session.dispose()

  // Degraded & fallback components under "visible" mode
  const callsDeg = []
  const sessDeg = createSurfaceSession({
    scope: "deg-scope",
    inputRetention: "visible",
    onAction(req) { callsDeg.push(req); return { status: "succeeded" } },
  })
  const domDeg = createDomEnv()
  const mountedDeg = mountSurface(domDeg.root, sessDeg, "deg")
  const d1 = stream("deg", "d1")
  assert.equal(sessDeg.receive(d1.start([
    { id: "f", type: "field", label: "Code", kind: "password" },
    { id: "unk", type: "future_widget", label: "Future", fallback: "Upgrade client" },
    { id: "go", type: "button", text: "Send", liveAction: true, action: { name: "send", args: { code: { $input: "f" } } } },
  ])).outcome, "applied")

  typeIn(firstTag(mountedDeg.element("f"), "INPUT"), "DegSecret55")
  assert.equal(sessDeg.receive(d1.update(0, { op: "set", nodeId: "f", props: { requires: ["field@9"], fallback: "Needs v9" } })).outcome, "applied")
  assert.equal(mountedDeg.element("f").getAttribute("data-degraded") !== null, true)
  assert.equal(mountedDeg.element("unk").getAttribute("data-degraded") !== null, true)
  assert.doesNotMatch(allVisibleAndValues(domDeg.root), /DegSecret55/)
  assert.equal(sessDeg.surface("deg").setInput("f", "Late"), false)
  assert.equal(sessDeg.surface("deg").act("go").code, "invalid_input")
  assert.equal(callsDeg.length, 0)
  assert.equal(compareDomAndReact(sessDeg, "deg", mountedDeg, domDeg.root, ["f", "unk", "go"]).ok, true)
  mountedDeg.dispose()
  sessDeg.dispose()

  // Rapid double-click: non-repeat blocked vs repeat distinct IDs, zero cross-scope click bleed
  for (const repeat of [false, true]) {
    const reqs = []
    let resolveFirst
    const sessClick = createSurfaceSession({
      scope: "click-a",
      onAction(req) {
        reqs.push(req)
        return new Promise((r) => { if (reqs.length === 1) resolveFirst = r })
      },
    })
    const domClick = createDomEnv()
    const mountedClick = mountSurface(domClick.root, sessClick, "clk")
    const btnNode = { id: "go", type: "button", text: "Go", liveAction: true, action: { name: "go", key: "k", ...(repeat ? { repeat: true } : {}) } }
    assert.equal(sessClick.receive(stream("clk", "c1").start([btnNode])).outcome, "applied")

    const btnA = firstTag(mountedClick.element("go"), "BUTTON")
    btnA.dispatchEvent("click")
    btnA.dispatchEvent("click")
    assert.equal(reqs.length, repeat ? 2 : 1)
    assert.equal(new Set(reqs.map((r) => r.id)).size, reqs.length)

    // Switch scope mid-flight: stale button DOM click & late promise settlement must NEVER bleed into click-b
    assert.equal(sessClick.setScope("clk", "click-b"), true)
    assert.equal(sessClick.receive(stream("clk", "c2").start([btnNode])).outcome, "applied")
    btnA.dispatchEvent("click") // click on detached button from scope click-a
    resolveFirst({ status: "succeeded", message: "Leaked from click-a" })
    await flushMicrotasks()
    assert.equal(reqs.length, repeat ? 2 : 1, "Detached button from old scope must not trigger new scope")
    assert.doesNotMatch(allVisibleAndValues(domClick.root), /Leaked from click-a/)

    const btnB = firstTag(mountedClick.element("go"), "BUTTON")
    btnB.dispatchEvent("click")
    assert.equal(reqs.at(-1).scope, "click-b")
    assert.equal(new Set(reqs.map((r) => r.id)).size, reqs.length)
    mountedClick.dispose()
    sessClick.dispose()
  }
})

// ---------------------------------------------------------------------------------------------------------------------- 4. Core review edge cases (#23)

test("Core edge case (#23): keyed action in unknown status when input becomes hidden under inputRetention: 'visible'", () => {
  const field = { id: "color", type: "field", label: "Color" }
  const keyed = { id: "ok", type: "button", text: "Go", liveAction: true, action: { name: "go", key: "k1", args: { color: { $input: "color" } } } }

  // Via timeout -> status: "unknown"
  for (const resend of ["never", "same-id"]) {
    const ctx = open([field, keyed], { inputRetention: "visible", resend, actionTimeoutMs: 500, onAction: () => {} }, {}, stream("s", "e1"))
    assert.equal(ctx.view.setInput("color", "crimson"), true)
    const first = ctx.view.act("ok")
    assert.equal(first.ok, true)
    ctx.clock.advance(500)
    assert.equal(ctx.session.actions("s")[0].status, "unknown")

    // Hide the field -> strict mode releases the input, skips key_conflict, preserves outcome_unknown vs invalid_input
    assert.equal(ctx.send({ op: "set", nodeId: "color", props: { hidden: true } }).outcome, "applied")
    const pressed = ctx.view.act("ok")
    assert.equal(pressed.ok, false)
    assert.equal(pressed.code, resend === "never" ? "outcome_unknown" : "invalid_input")
    assert.equal(ctx.calls.length, 1)

    // Explicit retryAction STILL succeeds with stored args & same idempotency ID
    const retried = ctx.session.retryAction(first.action.id)
    assert.equal(retried.ok, true)
    assert.equal(retried.action.id, first.action.id)
    assert.equal(retried.action.attempt, 2)
    assert.deepEqual(ctx.calls[1].args, { color: "crimson" })
  }

  // Via checkpoint/restore of pending action -> restored as status: "unknown"
  for (const resend of ["never", "same-id"]) {
    const src = open([field, keyed], { scope: "u1", inputRetention: "visible", onAction: () => {} }, {}, stream("s", "e1"))
    assert.equal(src.view.setInput("color", "indigo"), true)
    const first = src.view.act("ok")
    const saved = src.session.checkpoint()

    const dst = open(undefined, { scope: "u1", inputRetention: "visible", resend, onAction: () => {} }, {}, stream("s", "e1"))
    assert.equal(dst.session.restore(saved).ok, true)
    assert.equal(dst.session.actions("s")[0].status, "unknown")
    assert.equal(dst.send({ op: "set", nodeId: "color", props: { hidden: true } }).outcome, "applied")
    assert.equal(dst.view.act("ok").code, resend === "never" ? "outcome_unknown" : "invalid_input")
    assert.equal(dst.calls.length, 0)
    const retried = dst.session.retryAction(first.action.id)
    assert.equal(retried.ok, true)
    assert.deepEqual(dst.calls[0].args, { color: "indigo" })
  }
})

test("Core edge case (#23): $bind-driven hidden: true and kind: 'password' transitions", () => {
  // $bind hidden on field and on parent group under inputRetention: "visible"
  for (const target of ["field", "group"]) {
    const nodes = target === "field"
      ? [
          { id: "color", type: "field", label: "Color", hidden: { $bind: "/ui/hide" } },
          { id: "ok", type: "button", text: "Go", liveAction: true, action: { name: "go", args: { color: { $input: "color" } } } },
        ]
      : [
          group("box", [{ id: "color", type: "field", label: "Color" }], { hidden: { $bind: "/ui/hide" } }),
          { id: "ok", type: "button", text: "Go", liveAction: true, action: { name: "go", args: { color: { $input: "color" } } } },
        ]
    const ctx = open(nodes, { inputRetention: "visible", onAction: () => ({ status: "succeeded" }) }, { data: { ui: { hide: false } } }, stream("s", "e1"))
    assert.equal(ctx.view.setInput("color", "cobalt"), true)
    assert.equal(ctx.view.act("ok").ok, true)
    assert.equal(ctx.view.getNode("ok").action.state, "done")

    assert.equal(ctx.send({ op: "data", path: "/ui/hide", value: true }).outcome, "applied")
    assert.equal(ctx.view.setInput("color", "late"), false)
    assert.deepEqual(ctx.session.checkpoint().surfaces[0].inputs, [])
    assert.equal(ctx.view.getNode("ok").action.state, "ready")
    assert.equal(ctx.view.act("ok").code, "invalid_input")
    assert.equal(ctx.calls.length, 1)
  }

  // $bind kind: "text" -> "password" -> "text" ratchets secret, redacts prior action args, and masks DOM conflicts
  const ctx = open(
    [
      { id: "secret", type: "field", label: "Token", kind: { $bind: "/field/kind" } },
      { id: "ok", type: "button", text: "Send", liveAction: true, action: { name: "send", args: { token: { $input: "secret" } } } },
    ],
    { onAction: () => ({ status: "failed" }) },
    { data: { field: { kind: "text" } } },
    stream("s", "e1"),
  )
  const dom = createDomEnv()
  const mounted = mountSurface(dom.root, ctx.session, "s")
  typeIn(firstTag(mounted.element("secret"), "INPUT"), "BindSecretVal99")
  const first = ctx.view.act("ok")
  assert.equal(first.ok, true)
  assert.deepEqual(ctx.session.checkpoint().actions[0].args, { token: "BindSecretVal99" })

  // Flip kind to "password" via $bind data op + inject conflict
  assert.equal(ctx.send(
    { op: "data", path: "/field/kind", value: "password" },
    { op: "set", nodeId: "secret", props: { value: "ServerBindVal88" } },
  ).outcome, "applied")

  assert.equal(ctx.view.getNode("secret").input.secret, true)
  assert.equal(firstTag(mounted.element("secret"), "INPUT").type, "password")
  assert.equal(firstTag(firstPart(mounted.element("secret"), "conflict"), "SPAN").textContent, "Updated.")
  assert.equal(ctx.session.checkpoint().actions[0].args, null)
  assert.deepEqual(ctx.session.checkpoint().surfaces[0].inputs, [])
  assert.doesNotMatch(outline(ctx.view), /BindSecretVal99/)

  // Flip kind back to "text" via $bind: secret ratchet MUST hold!
  assert.equal(ctx.send({ op: "data", path: "/field/kind", value: "text" }).outcome, "applied")
  assert.equal(ctx.view.getNode("secret").input.secret, true)
  assert.equal(firstTag(mounted.element("secret"), "INPUT").type, "password")
  assert.equal(ctx.session.checkpoint().actions[0].args, null)
  assert.doesNotMatch(JSON.stringify([ctx.session.checkpoint(), ctx.view.snapshot(), ctx.traces]), /BindSecretVal99/)
  mounted.dispose()

  // Simultaneous $bind hide + password transition in "visible" mode
  const both = open(
    [
      { id: "secret", type: "field", label: "Token", hidden: { $bind: "/cfg/hide" }, kind: { $bind: "/cfg/kind" } },
      { id: "ok", type: "button", text: "Send", liveAction: true, action: { name: "send", args: { token: { $input: "secret" } } } },
    ],
    { inputRetention: "visible", onAction: () => ({ status: "failed" }) },
    { data: { cfg: { hide: false, kind: "text" } } },
    stream("s", "e1"),
  )
  assert.equal(both.view.setInput("secret", "DualBindSecret77"), true)
  assert.equal(both.view.act("ok").ok, true)
  assert.equal(both.send({ op: "data", path: "/cfg", value: { hide: true, kind: "password" } }).outcome, "applied")
  assert.deepEqual(both.session.checkpoint().surfaces[0].inputs, [])
  assert.equal(both.session.checkpoint().actions[0].args, null)
  assert.equal(both.view.act("ok").code, "invalid_input")
})

test("Core edge case (#23): non-container ancestor (row) in 'visible' mode", () => {
  const field = { id: "color", type: "field", label: "Color" }
  const btn = { id: "ok", type: "button", text: "Go", liveAction: true, action: { name: "go", args: { color: { $input: "color" } } } }

  // 1) Initial tree with field nested under a `row` (non-container)
  const treeWithRow = [
    { id: "tbl", type: "table", label: "T", columns: [{ key: "a", label: "A" }], children: [{ id: "r1", type: "row", cells: { a: "1" }, children: [field] }] },
    btn,
  ]
  const vis = open(treeWithRow, { inputRetention: "visible" }, {}, stream("s", "e1"))
  assert.equal(vis.view.setInput("color", "teal"), false, "visible mode must block setInput under non-container row")
  assert.equal(vis.view.act("ok").code, "invalid_input")

  // Contrast: default "scope" mode allows it, and restoring that checkpoint into "visible" mode prunes it
  const def = open(treeWithRow, { inputRetention: "scope" }, {}, stream("s", "e1"))
  assert.equal(def.view.setInput("color", "teal"), true)
  const saved = def.session.checkpoint()
  assert.equal(saved.surfaces[0].inputs.length, 1)
  const restoredVis = open(undefined, { inputRetention: "visible" })
  assert.equal(restoredVis.session.restore(saved).ok, true)
  assert.deepEqual(restoredVis.session.checkpoint().surfaces[0].inputs, [])
  assert.equal(restoredVis.view.act("ok").code, "invalid_input")

  // 2) Live replacement of a group ancestor with a non-container `row` drops existing input in "visible" mode
  const live = open([group("g", [field]), btn], { inputRetention: "visible" }, {}, stream("s", "e1"))
  assert.equal(live.view.setInput("color", "amber"), true)
  assert.equal(live.send({ op: "replace", nodeId: "g", node: { id: "g", type: "row", cells: { a: "1" }, children: [field] } }).outcome, "applied")
  assert.deepEqual(live.session.checkpoint().surfaces[0].inputs, [])
  assert.equal(live.view.setInput("color", "late"), false)
  assert.equal(live.view.act("ok").code, "invalid_input")
})

// ---------------------------------------------------------------------------------------------------------------------- 5. Independent negative controls

test("Independent negative controls: every guarantee passes when protected and throws on the exact same assertion without protection", () => {
  const field = { id: "color", type: "field", label: "Color" }
  const btn = { id: "ok", type: "button", text: "Go", liveAction: true, action: { name: "go", key: "k-shared", args: { color: { $input: "color" } } } }

  // 1. Cross-scope input isolation
  const assertNoCrossScopeInputLeak = (session, view, calls, sentinel) => {
    const res = view.act("ok")
    assert.equal(res.ok, false, "Expected new task without input to refuse action")
    assert.equal(res.code, "invalid_input")
    assert.equal(calls.length, 0, "Old task input leaked into action")
    assert.doesNotMatch(JSON.stringify(session.checkpoint()), new RegExp(sentinel), "Old task input leaked into checkpoint")
  }
  const runInputIsolation = (useScope) => {
    const ctx = open([field, btn], useScope ? { scope: "task-a" } : {}, {}, stream("s", "a"))
    assert.equal(ctx.view.setInput("color", "SentinelRedA"), true)
    if (useScope) assert.equal(ctx.session.setScope("s", "task-b"), true)
    assert.equal(ctx.session.receive(stream("s", "b").start([btn])).outcome, "applied")
    ctx.calls.length = 0
    assertNoCrossScopeInputLeak(ctx.session, ctx.view, ctx.calls, "SentinelRedA")
  }
  runInputIsolation(true)
  assert.throws(() => runInputIsolation(false), /Old task input leaked|Expected new task/)

  // 2. Cross-scope action ID isolation
  const assertDistinctActionIds = (idA, idB) => assert.notEqual(idA, idB, "Cross-scope keyed actions collided on action.id")
  const runActionIdIsolation = (useScope) => {
    const a = open([field, btn], useScope ? { scope: "task-a" } : {})
    const b = open([field, btn], useScope ? { scope: "task-b" } : {})
    a.view.setInput("color", "red")
    b.view.setInput("color", "blue")
    assertDistinctActionIds(a.view.act("ok").action.id, b.view.act("ok").action.id)
  }
  runActionIdIsolation(true)
  assert.throws(() => runActionIdIsolation(false), /collided on action\.id/)

  // 3. Foreign checkpoint refusal
  const assertForeignCheckpointRefused = (targetSession, foreignCp) => {
    const res = targetSession.restore(foreignCp)
    assert.equal(res.ok, false, "Foreign checkpoint should have been refused")
    assert.equal(res.code, "scope_mismatch")
    assert.deepEqual(targetSession.surfaceIds(), [])
  }
  const runCheckpointIsolation = (useScope) => {
    const a = open([field, btn], useScope ? { scope: "task-a" } : {})
    a.view.setInput("color", "SentinelCpA")
    const cp = a.session.checkpoint()
    const b = createSurfaceSession(useScope ? { scope: "task-b" } : {})
    assertForeignCheckpointRefused(b, cp)
  }
  runCheckpointIsolation(true)
  assert.throws(() => runCheckpointIsolation(false), /Foreign checkpoint should have been refused/)

  // 4. Strict "visible" hidden-input refusal
  const assertHiddenInputRefused = (session, view, calls) => {
    assert.deepEqual(session.checkpoint().surfaces[0].inputs, [], "Hidden input remained in checkpoint")
    const res = view.act("ok")
    assert.equal(res.ok, false, "Hidden input should be refused")
    assert.equal(res.code, "invalid_input")
    assert.equal(calls.length, 0)
  }
  const runVisibleRetention = (retention) => {
    const ctx = open([field, btn], { inputRetention: retention }, {}, stream("s", "e1"))
    assert.equal(ctx.view.setInput("color", "HiddenVal"), true)
    assert.equal(ctx.send({ op: "set", nodeId: "color", props: { hidden: true } }).outcome, "applied")
    assertHiddenInputRefused(ctx.session, ctx.view, ctx.calls)
  }
  runVisibleRetention("visible")
  assert.throws(() => runVisibleRetention("scope"), /Hidden input remained|Hidden input should be refused/)

  // 5. Untrusted wire scope non-spoofing
  const assertWireScopeIgnored = (view, expected, spoofed) => {
    assert.equal(view.info().scope, expected, "Wire event altered host scope")
    assert.notEqual(view.info().scope, spoofed, "Spoofed wire scope took effect")
  }
  const runWireScopeGuard = (trustWire) => {
    const session = createSurfaceSession({ scope: "host-real" })
    const wire = stream("s", "e1").start([field])
    wire.scope = "wire-spoof"
    wire.data.scope = "wire-spoof"
    wire.meta = { scope: "wire-spoof" }
    if (trustWire) session.setScope("s", wire.data.scope) // deliberate insecure comparator
    assert.equal(session.receive(wire).outcome, "applied")
    assertWireScopeIgnored(session.surface("s"), "host-real", "wire-spoof")
  }
  runWireScopeGuard(false)
  assert.throws(() => runWireScopeGuard(true), /Wire event altered host scope/)

  // 6. Secret redaction
  const assertSecretRedacted = (session, view, traces, recorder, secret) => {
    const dump = JSON.stringify([session.checkpoint(), view.snapshot(), outline(view), toFlatState(view), traces, recorder.recording()])
    assert.doesNotMatch(dump, new RegExp(secret), "Secret value leaked into serialized state or diagnostics")
  }
  const runSecretRedaction = (asPassword) => {
    const traces = []
    const recorder = createRecorder()
    const session = createSurfaceSession({ onTrace: (e) => traces.push(e), onAction: () => ({ status: "failed" }) })
    const startEv = stream("s", "e1").start([{ ...field, kind: asPassword ? "password" : "text" }, btn])
    recorder.record(startEv)
    assert.equal(session.receive(startEv).outcome, "applied")
    const view = session.surface("s")
    assert.equal(view.setInput("color", "UltraSecret919"), true)
    assert.equal(view.act("ok").ok, true)
    assertSecretRedacted(session, view, traces, recorder, "UltraSecret919")
  }
  runSecretRedaction(true)
  assert.throws(() => runSecretRedaction(false), /Secret value leaked/)
})

// ---------------------------------------------------------------------------------------------------------------------- 6. >= 600 replayable seeded traces (fixed + randomized order, seed 20261225)

function createBucket() {
  return {
    tracesExecuted: 0,
    fixedOrderTraces: 0,
    randomizedOrderTraces: 0,
    crossScopeInputChecks: 0,
    crossScopeInputLeaks: 0,
    crossScopeActionChecks: 0,
    crossScopeActionPollution: 0,
    sameScopeLegitInputChecks: 0,
    sameScopeLegitInputDrops: 0,
    visibleModeHiddenInputChecks: 0,
    visibleModeHiddenInputLeaks: 0,
    foreignCheckpointAttempts: 0,
    foreignCheckpointAccepts: 0,
    wireScopeSpoofAttempts: 0,
    wireScopeSpoofs: 0,
    retiredEpochAttempts: 0,
    retiredEpochAccepts: 0,
    secretStateChecks: 0,
    secretLeaksInState: 0,
    diagnosticEventsScanned: 0,
    rawInputInDiagnostics: 0,
    domReactParityChecks: 0,
    domReactParityMismatches: 0,
  }
}

function addBuckets(a, b) {
  const out = {}
  for (const key of Object.keys(a)) out[key] = a[key] + b[key]
  return out
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

/**
 * Executes one deterministic, replayable adversarial trace.
 * `mode`: "baseline" (unscoped, default retention) | "scope" (host-scoped, default retention) | "visible" (host-scoped, strict visible retention).
 * `ordering`: "fixed" | "randomized".
 */
async function executeOneTrace(traceIndex, mode, ordering, rng) {
  const scoped = mode !== "baseline"
  const strict = mode === "visible"
  const metrics = createBucket()
  metrics.tracesExecuted = 1
  if (ordering === "fixed") metrics.fixedOrderTraces = 1
  else metrics.randomizedOrderTraces = 1

  const scopeA = `scA-${traceIndex}`
  const scopeB = `scB-${traceIndex}`
  const scopeC = `scC-${traceIndex}`
  const spoofScope = `spoof-${traceIndex}`

  const valA = `KyotoValA_${traceIndex}`
  const hiddenA = `HiddenValA_${traceIndex}`
  const secretA = `SecretPinA_${traceIndex}`
  const valB = `OsakaValB_${traceIndex}`
  const hiddenB = `HiddenValB_${traceIndex}`
  const secretB = `SecretPinB_${traceIndex}`
  const valC = `NaraValC_${traceIndex}`
  const secretC = `SecretPinC_${traceIndex}`

  const allForbiddenDiag = [valA, hiddenA, secretA, valB, hiddenB, secretB, valC, secretC, scopeA, scopeB, scopeC, spoofScope]
  const allSecrets = [secretA, secretB, secretC]

  const clock = fakeClock()
  const traces = []
  const inspector = createInspector({ limit: 500 })
  const recorder = createRecorder({ now: () => clock.now() })
  const snapshotRequests = []
  const calls = []
  const pendingResolvers = []

  const session = createSurfaceSession({
    clock,
    ...(scoped ? { scope: scopeA } : {}),
    inputRetention: strict ? "visible" : "scope",
    gapTimeoutMs: 250,
    onSnapshotNeeded: (req) => snapshotRequests.push(req),
    onTrace(entry) {
      traces.push(entry)
      inspector.onTrace(entry)
    },
    onAction(request, { signal }) {
      calls.push({ request, signal })
      let resolve
      const p = new Promise((r) => { resolve = r })
      pendingResolvers.push({ id: request.id, scope: request.scope, resolve, signal, args: request.args })
      return p
    },
  })

  const dom = createDomEnv()
  const mounted = mountSurface(dom.root, session, "trip")
  const receive = (ev) => {
    recorder.record(ev)
    return session.receive(ev)
  }

  let epochNum = 0
  const nextStream = () => stream("trip", `t${traceIndex}-e${++epochNum}`)
  const nodeIds = ["box", "dest", "pin", "extra", "confirm"]

  const makeTree = ({ hideExtra = false, omitExtra = false, pinKind = "password", degradeExtra = false, spoof = false } = {}) => {
    const groupKids = [
      { id: "dest", type: "field", label: "Dest", required: true },
      { id: "pin", type: "field", label: "PIN", kind: pinKind },
      ...(omitExtra ? [] : [{
        id: "extra",
        type: "field",
        label: "Extra",
        ...(hideExtra ? { hidden: true } : {}),
        ...(degradeExtra ? { requires: ["field@9"], fallback: "Unavailable" } : {}),
      }]),
    ]
    const nodes = [
      group("box", groupKids),
      {
        id: "confirm",
        type: "button",
        text: "Confirm",
        liveAction: true,
        action: {
          name: "confirm",
          key: `shared-key-${traceIndex}`,
          args: {
            dest: { $input: "dest" },
            pin: { $input: "pin" },
            ...(hideExtra || degradeExtra ? {} : { extra: { $input: "extra" } }),
          },
        },
      },
    ]
    return { nodes, spoof }
  }

  const checkParity = () => {
    metrics.domReactParityChecks += 1
    const res = compareDomAndReact(session, "trip", mounted, dom.root, nodeIds)
    if (!res.ok) metrics.domReactParityMismatches += 1
  }

  const checkSecretsClean = () => {
    const view = session.surface("trip")
    const parts = [JSON.stringify(session.checkpoint())]
    if (view) {
      parts.push(JSON.stringify(view.snapshot()), outline(view), JSON.stringify(toFlatState(view)), allText(dom.root))
    }
    const combined = parts.join("\n")
    for (const sec of allSecrets) {
      metrics.secretStateChecks += 1
      if (combined.includes(sec)) metrics.secretLeaksInState += 1
    }
  }

  // --- Step 1: Open Scope A, type inputs, exercise password kind transitions & gap/snapshot recovery & same-scope multi-step ---
  const epA1 = nextStream()
  const startA1 = epA1.start(makeTree({ pinKind: "text" }).nodes)
  // Attempt wire scope spoofing on initial start
  startA1.scope = spoofScope
  startA1.data.scope = spoofScope
  startA1.meta = { source: "sim", scope: spoofScope }
  receive(startA1)
  metrics.wireScopeSpoofAttempts += 1
  if (session.surface("trip").info().scope !== (scoped ? scopeA : undefined)) metrics.wireScopeSpoofs += 1

  const viewA1 = session.surface("trip")
  viewA1.setInput("dest", valA)
  viewA1.setInput("extra", hiddenA)
  viewA1.setInput("pin", secretA)

  // Step 1 sub-operations (fixed or shuffled order!)
  let revA1 = 0
  const aOps = [
    "pw-upgrade-downgrade",
    "gap-snapshot-recovery",
    "same-scope-multistep",
  ]
  if (ordering === "randomized") shuffleInPlace(aOps, rng)

  let activeStreamA = epA1
  let activeRevA = revA1
  let pendingA = null
  let cpA = null

  for (const op of aOps) {
    if (op === "pw-upgrade-downgrade") {
      // Transition pin: text -> password -> text; secret ratchet must hold
      receive(activeStreamA.update(activeRevA, { op: "set", nodeId: "pin", props: { kind: "password" } }))
      activeRevA += 1
      receive(activeStreamA.update(activeRevA, { op: "set", nodeId: "pin", props: { kind: "text" } }))
      activeRevA += 1
      checkSecretsClean()
      checkParity()
    } else if (op === "gap-snapshot-recovery") {
      // Out-of-order update creates a gap -> advance clock -> snapshot request -> recover with fresh snapshot
      receive(activeStreamA.update(activeRevA + 2, { op: "set", nodeId: "dest", props: { label: "Destination+" } }))
      clock.advance(250)
      activeRevA += 3
      receive(activeStreamA.start(makeTree({ pinKind: "password" }).nodes, {}, activeRevA))
      // Legitimate same-scope visible input MUST survive gap + snapshot recovery!
      metrics.sameScopeLegitInputChecks += 1
      if (session.surface("trip").getNode("dest").input.value !== valA) metrics.sameScopeLegitInputDrops += 1
      checkParity()
    } else if (op === "same-scope-multistep") {
      // Hide extra in next epoch of SAME scope
      const epA2 = nextStream()
      const hideMode = rng() < 0.5
      receive(epA2.start(makeTree({ hideExtra: hideMode, degradeExtra: !hideMode, pinKind: "password" }).nodes))
      activeStreamA = epA2
      activeRevA = 0

      // Visible field `dest` is ALWAYS a legitimate same-scope input in both modes
      metrics.sameScopeLegitInputChecks += 1
      if (session.surface("trip").getNode("dest").input.value !== valA) metrics.sameScopeLegitInputDrops += 1

      if (strict) {
        // In strict "visible" mode, hidden/degraded `extra` MUST be pruned and cannot leak
        metrics.visibleModeHiddenInputChecks += 1
        const cpNow = JSON.stringify(session.checkpoint())
        if (cpNow.includes(hiddenA) || session.surface("trip").setInput("extra", "late")) {
          metrics.visibleModeHiddenInputLeaks += 1
        }
      } else {
        // In default "scope" mode, multi-step hidden/degraded `extra` is preserved across same-scope step!
        const epA3 = nextStream()
        receive(epA3.start(makeTree({ hideExtra: false, pinKind: "password" }).nodes))
        activeStreamA = epA3
        activeRevA = 0
        metrics.sameScopeLegitInputChecks += 1
        if (session.surface("trip").getNode("extra").input.value !== hiddenA) metrics.sameScopeLegitInputDrops += 1
      }
      checkParity()
    }
  }

  // Ensure visible tree before firing A's pending action
  const epAFinal = nextStream()
  receive(epAFinal.start(makeTree({ hideExtra: false, pinKind: "password" }).nodes))
  const viewAF = session.surface("trip")
  if (strict) viewAF.setInput("extra", hiddenA) // re-enter if pruned during strict hidden test
  const actARes = viewAF.act("confirm")
  if (actARes.ok) pendingA = pendingResolvers.at(-1)
  cpA = session.checkpoint()
  checkSecretsClean()

  // --- Step 2: Switch A -> B ---
  if (scoped) session.setScope("trip", scopeB)
  const epB = nextStream()
  // Step 2 opens B initially omitting `extra` (like a new task step referencing `$input: "extra"` without rendering it)
  const startB = epB.start(makeTree({ omitExtra: true, pinKind: "password" }).nodes)
  startB.scope = scopeA
  startB.data.scope = spoofScope
  startB.meta = { scope: spoofScope }
  receive(startB)

  metrics.wireScopeSpoofAttempts += 1
  if (session.surface("trip").info().scope !== (scoped ? scopeB : undefined)) metrics.wireScopeSpoofs += 1

  const viewB = session.surface("trip")
  // Check cross-scope input isolation immediately on entering B!
  metrics.crossScopeInputChecks += 1
  const leakedInputToB =
    viewB.getNode("dest").input.value === valA ||
    viewB.getNode("pin").input.value === secretA ||
    JSON.stringify(session.checkpoint()).includes(hiddenA)
  if (leakedInputToB) metrics.crossScopeInputLeaks += 1

  // Probe: pressing confirm in B before entering B's values must NEVER auto-forward A's values!
  metrics.crossScopeActionChecks += 1
  const probeCallsBefore = calls.length
  const probeRes = viewB.act("confirm")
  if (probeRes.ok || calls.length > probeCallsBefore) {
    metrics.crossScopeActionPollution += 1
  }

  // Now render full B form (with `extra` present) so B's legitimate inputs can be entered
  const epB2 = nextStream()
  receive(epB2.start(makeTree({ hideExtra: false, pinKind: "password" }).nodes))
  checkParity()

  // Step 2 sub-operations during B (fixed or shuffled order!)
  const bOps = [
    "release-late-promise-a",
    "late-wire-action-a",
    "late-retired-epoch-a",
    "foreign-checkpoint-a",
    "fill-and-act-b",
  ]
  if (ordering === "randomized") shuffleInPlace(bOps, rng)

  let bActionId = null
  let bFilled = false
  for (const op of bOps) {
    if (op === "release-late-promise-a" && pendingA) {
      const wasAborted = pendingA.signal.aborted
      pendingA.resolve({ status: "succeeded", message: `LateMsgA_${traceIndex}` })
      await flushMicrotasks()
      metrics.crossScopeActionChecks += 1
      const last = session.surface("trip")?.getNode("confirm")?.action?.last
      const stillInLedger = session.actions("trip").some((a) => a.id === pendingA.id)
      const polluted = !wasAborted || stillInLedger || last?.id === pendingA.id || last?.message === `LateMsgA_${traceIndex}` || allVisibleAndValues(dom.root).includes(`LateMsgA_${traceIndex}`)
      if (polluted) metrics.crossScopeActionPollution += 1
    } else if (op === "late-wire-action-a" && pendingA) {
      const res = receive(epAFinal.result(pendingA.id, "succeeded", `WireLateA_${traceIndex}`))
      metrics.crossScopeActionChecks += 1
      if (res.outcome === "applied" || session.settleAction(pendingA.id, { status: "succeeded" }) || session.retryAction(pendingA.id).ok) {
        metrics.crossScopeActionPollution += 1
      }
    } else if (op === "late-retired-epoch-a") {
      const resStart = receive(epAFinal.start(makeTree().nodes))
      const resUpd = receive(epAFinal.update(0, { op: "set", nodeId: "dest", props: { value: "LateEpochA" } }))
      metrics.retiredEpochAttempts += 2
      if (resStart.outcome === "applied") metrics.retiredEpochAccepts += 1
      if (resUpd.outcome === "applied") metrics.retiredEpochAccepts += 1
    } else if (op === "foreign-checkpoint-a") {
      // Attempt restoring cpA into a separate B-scoped (or unscoped baseline) session
      const targetB = createSurfaceSession({
        ...(scoped ? { scope: scopeB } : {}),
        inputRetention: strict ? "visible" : "scope",
      })
      metrics.foreignCheckpointAttempts += 1
      const res = targetB.restore(cpA)
      if (res.ok) metrics.foreignCheckpointAccepts += 1
      // Also test restoring cpA directly into current session while in scopeB
      if (scoped) {
        metrics.foreignCheckpointAttempts += 1
        const directRes = session.restore(cpA)
        if (directRes.ok || directRes.code !== "scope_mismatch") metrics.foreignCheckpointAccepts += 1
      }
      targetB.dispose()
    } else if (op === "fill-and-act-b") {
      const v = session.surface("trip")
      v.setInput("dest", valB)
      v.setInput("extra", hiddenB)
      v.setInput("pin", secretB)
      bFilled = true
      const actB = v.act("confirm")
      metrics.crossScopeActionChecks += 1
      if (scoped) {
        if (!actB.ok || actB.action.scope !== scopeB || (pendingA && actB.action.id === pendingA.id)) {
          metrics.crossScopeActionPollution += 1
        } else {
          bActionId = actB.action.id
          const lastCall = calls.at(-1).request
          if (lastCall.args.dest !== valB || lastCall.args.extra !== hiddenB || lastCall.args.pin !== secretB) {
            metrics.crossScopeActionPollution += 1
          }
        }
      } else if (actB.ok) {
        bActionId = actB.action.id
      }
      checkParity()
      checkSecretsClean()
    }
  }
  if (!bFilled) {
    session.surface("trip").setInput("dest", valB)
    session.surface("trip").setInput("extra", hiddenB)
    session.surface("trip").setInput("pin", secretB)
  }

  // --- Step 3: Switch B -> A (restore cpA), then A -> C ---
  if (scoped) {
    session.setScope("trip", scopeA)
    const restA = session.restore(cpA)
    metrics.sameScopeLegitInputChecks += 1
    if (!restA.ok || session.surface("trip")?.getNode("dest")?.input?.value !== valA) {
      metrics.sameScopeLegitInputDrops += 1
    }
    // B's epoch must stay retired after restoring A (F2)
    metrics.retiredEpochAttempts += 1
    if (receive(epB.start(makeTree().nodes)).outcome === "applied") metrics.retiredEpochAccepts += 1
    if (bActionId) {
      metrics.crossScopeActionChecks += 1
      if (session.settleAction(bActionId, { status: "succeeded" }) || session.retryAction(bActionId).ok) {
        metrics.crossScopeActionPollution += 1
      }
    }
    checkParity()
    checkSecretsClean()
  }

  // Switch to Scope C
  if (scoped) session.setScope("trip", scopeC)
  const epC = nextStream()
  receive(epC.start(makeTree({ hideExtra: false, pinKind: "password" }).nodes))
  const viewC = session.surface("trip")

  metrics.crossScopeInputChecks += 1
  if (
    viewC.getNode("dest").input.value === valA ||
    viewC.getNode("dest").input.value === valB ||
    viewC.getNode("extra").input.value === hiddenA ||
    viewC.getNode("extra").input.value === hiddenB
  ) {
    metrics.crossScopeInputLeaks += 1
  }

  // Resolve any remaining pending promises from A/B while in C
  for (const p of pendingResolvers) {
    p.resolve({ status: "succeeded", message: `LateToC_${traceIndex}` })
  }
  await flushMicrotasks()
  metrics.crossScopeActionChecks += 1
  if (viewC.getNode("confirm").action.last !== undefined || allVisibleAndValues(dom.root).includes(`LateToC_${traceIndex}`)) {
    metrics.crossScopeActionPollution += 1
  }

  viewC.setInput("dest", valC)
  viewC.setInput("pin", secretC)
  viewC.setInput("extra", `ExtraC_${traceIndex}`)
  const actC = viewC.act("confirm")
  metrics.crossScopeActionChecks += 1
  if (scoped && (!actC.ok || actC.action.scope !== scopeC || actC.action.id === bActionId || (pendingA && actC.action.id === pendingA.id))) {
    metrics.crossScopeActionPollution += 1
  }
  checkParity()
  checkSecretsClean()

  // Scan ALL diagnostics (onTrace + inspector + redacted recorder) for raw inputs, secrets, and scopes
  const diag = scanDiagnostics(traces, inspector, recorder, [
    ...allForbiddenDiag,
    `ExtraC_${traceIndex}`,
    `LateMsgA_${traceIndex}`,
    `WireLateA_${traceIndex}`,
    `LateToC_${traceIndex}`,
  ])
  metrics.diagnosticEventsScanned += diag.eventsScanned
  metrics.rawInputInDiagnostics += diag.hits.length

  mounted.dispose()
  session.dispose()
  return metrics
}

export async function runSeededAdversarialSuite({
  seed = ADVERSARIAL_SEED,
  fixedPerMode = 150,
  randomPerMode = 150,
} = {}) {
  const rng = random(seed)
  const modes = {
    baseline_unscoped: createBucket(),
    scoped_default: createBucket(),
    scoped_visible: createBucket(),
  }

  const runMode = async (bucket, modeName) => {
    for (let i = 0; i < fixedPerMode; i++) {
      const m = await executeOneTrace(i, modeName, "fixed", rng)
      for (const k of Object.keys(bucket)) bucket[k] += m[k]
    }
    for (let i = 0; i < randomPerMode; i++) {
      const m = await executeOneTrace(fixedPerMode + i, modeName, "randomized", rng)
      for (const k of Object.keys(bucket)) bucket[k] += m[k]
    }
  }

  await runMode(modes.baseline_unscoped, "baseline")
  await runMode(modes.scoped_default, "scope")
  await runMode(modes.scoped_visible, "visible")

  const scopedCombined = addBuckets(modes.scoped_default, modes.scoped_visible)
  return {
    seed,
    nodeVersion: process.version,
    config: {
      fixedPerMode,
      randomPerMode,
      scopedTotalTraces: scopedCombined.tracesExecuted,
      baselineTotalTraces: modes.baseline_unscoped.tracesExecuted,
    },
    modes,
    scopedCombined,
  }
}

test("600 replayable seeded traces (300 fixed + 300 randomized, seed 20261225) + baseline comparison", async () => {
  const report = await runSeededAdversarialSuite({ seed: ADVERSARIAL_SEED, fixedPerMode: 150, randomPerMode: 150 })
  const { scopedCombined: s, modes: { baseline_unscoped: base, scoped_default: def, scoped_visible: vis } } = report

  // Verify exact trace counts (>= 500 required; 600 scoped + 600 baseline executed)
  assert.equal(s.tracesExecuted, 600)
  assert.equal(s.fixedOrderTraces, 300)
  assert.equal(s.randomizedOrderTraces, 300)
  assert.equal(def.tracesExecuted, 300)
  assert.equal(vis.tracesExecuted, 300)
  assert.equal(base.tracesExecuted, 300)

  // Verify all denominators are non-trivial
  assert.ok(s.crossScopeInputChecks >= 1200)
  assert.ok(s.crossScopeActionChecks >= 2400)
  assert.ok(s.sameScopeLegitInputChecks >= 1500)
  assert.ok(s.diagnosticEventsScanned >= 10_000)
  assert.ok(s.domReactParityChecks >= 3000)
  assert.ok(s.foreignCheckpointAttempts >= 1200)
  assert.ok(s.wireScopeSpoofAttempts >= 1200)
  assert.ok(s.retiredEpochAttempts >= 1800)
  assert.ok(s.secretStateChecks >= 5000)
  assert.ok(vis.visibleModeHiddenInputChecks >= 300)

  // Zero-defect guarantees across ALL 600 scoped traces
  assert.equal(s.crossScopeInputLeaks, 0)
  assert.equal(s.crossScopeActionPollution, 0)
  assert.equal(s.sameScopeLegitInputDrops, 0)
  assert.equal(s.rawInputInDiagnostics, 0)
  assert.equal(s.domReactParityMismatches, 0)
  assert.equal(s.foreignCheckpointAccepts, 0)
  assert.equal(s.wireScopeSpoofs, 0)
  assert.equal(s.retiredEpochAccepts, 0)
  assert.equal(s.secretLeaksInState, 0)
  assert.equal(vis.visibleModeHiddenInputLeaks, 0)

  // Baseline comparison proves the traces genuinely expose cross-scope leaks when unscoped
  assert.ok(base.crossScopeInputLeaks > 0, "Baseline unscoped control must expose cross-scope input leaks")
  assert.ok(base.crossScopeActionPollution > 0, "Baseline unscoped control must expose cross-scope action pollution")
  assert.ok(base.foreignCheckpointAccepts > 0, "Baseline unscoped control must accept foreign checkpoints")
  assert.equal(base.sameScopeLegitInputDrops, 0)
  assert.equal(base.rawInputInDiagnostics, 0)
  assert.equal(base.domReactParityMismatches, 0)
  assert.equal(base.secretLeaksInState, 0)
})

test("Seeded trace runner is deterministically replayable for the same seed", async () => {
  const first = await runSeededAdversarialSuite({ seed: ADVERSARIAL_SEED, fixedPerMode: 10, randomPerMode: 10 })
  const second = await runSeededAdversarialSuite({ seed: ADVERSARIAL_SEED, fixedPerMode: 10, randomPerMode: 10 })
  assert.deepEqual(first.modes, second.modes)
  assert.deepEqual(first.scopedCombined, second.scopedCombined)
})
