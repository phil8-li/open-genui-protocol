// 10,000 random interleavings of update, typing, focus, sorting, reconnecting, and action clicks.
// Verifies across both `moveBefore` present and absent that focus, caret, and drafts survive,
// no non-repeat action ever runs twice, and unmount leaves zero leaked timers or listeners.
import assert from "node:assert/strict"
import test from "node:test"
import React from "react"
import { mountSurface } from "../dist/dom.js"
import { ComparableTableCard } from "../dist/react.js"
import { createSurfaceSession } from "../dist/surface.js"
import { createSyntheticDom } from "../fixtures/dom.mjs"
import { fakeClock, random } from "./surface-fixtures.mjs"

const DEFAULT_SCHEDULES = 10_000
const SCHEDULES = (() => {
  const raw = process.env.SURFACE_DRAFT_SCHEDULES
  if (raw === undefined || raw === "") return DEFAULT_SCHEDULES
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError(`SURFACE_DRAFT_SCHEDULES must be a positive integer, got ${raw}`)
  return n
})()

const SEED = 20261231
const GAP_TIMEOUT_MS = 1000
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
const IME_CHUNKS = ["漢", "東", "仮", "α", "é"]

function enhanceSyntheticDom(withMoveBefore, isComposingNode) {
  const { doc, root } = createSyntheticDom()
  doc._composingMoveViolations = 0
  doc.createTextNode = (data) => ({
    nodeType: 3,
    hidden: false,
    children: [],
    data: String(data),
    parentNode: null,
    getAttribute() { return null },
    get textContent() { return this.data },
    set textContent(v) { this.data = String(v) },
    appendData(extra) { this.data += String(extra) },
  })

  const decorate = (el) => {
    el.hidden = false
    el.checked = false
    el.isConnected = true
    el.style = {
      _map: null,
      setProperty(k, v) { (this._map ??= new Map()).set(k, String(v)) },
      removeProperty(k) { this._map?.delete(k) },
      getPropertyValue(k) { return this._map?.get(k) ?? "" },
    }
    if (!withMoveBefore) {
      const origInsertBefore = el.insertBefore.bind(el)
      el.insertBefore = (child, refNode) => {
        if (child.parentNode !== null && isComposingNode(child)) {
          doc._composingMoveViolations += 1
        }
        return origInsertBefore(child, refNode)
      }
    }
    if (withMoveBefore) {
      // Real DOM moveBefore relocates an already-attached element without blurring
      // doc.activeElement or resetting selection.
      el.moveBefore = function moveBefore(child, refNode) {
        if (child.parentNode === null) return this.insertBefore(child, refNode)
        const oldParent = child.parentNode
        const oldIdx = oldParent.children.indexOf(child)
        if (oldIdx >= 0) oldParent.children.splice(oldIdx, 1)
        child.parentNode = this
        if (refNode == null) {
          this.children.push(child)
        } else {
          const refIdx = this.children.indexOf(refNode)
          if (refIdx < 0) throw new Error("Reference node not found")
          this.children.splice(refIdx, 0, child)
        }
        this.mutationStats.moves += 1
        if (child.mutationStats) child.mutationStats.moves += 1
        this.ownerDocument.mutationStats.moves += 1
        return child
      }
    }
    return el
  }

  decorate(root)
  const proto = Object.getPrototypeOf(Object.getPrototypeOf(root))
  if (!Object.getOwnPropertyDescriptor(proto, "nextSibling")) {
    Object.defineProperty(proto, "nextSibling", {
      configurable: true,
      get() {
        const parent = this.parentNode
        if (!parent) return null
        const i = parent.children.indexOf(this)
        return i >= 0 && i + 1 < parent.children.length ? parent.children[i + 1] : null
      },
    })
  }
  const origCreate = doc.createElement.bind(doc)
  doc.createElement = (tagName) => decorate(origCreate(tagName))
  return { doc, root }
}

function findByTag(el, tag) {
  if (!el) return null
  if (el.tagName === tag) return el
  for (const ch of el.children ?? []) {
    const hit = findByTag(ch, tag)
    if (hit) return hit
  }
  return null
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

function makeStartEvent(epoch, revision, total, priceText, childOrder, rowOrder) {
  const nodes = {
    price: { id: "price", type: "text", text: priceText ?? { $bind: "/total" } },
    note: { id: "note", type: "field", label: "Note", value: "" },
    code: { id: "code", type: "field", label: "Code", value: "" },
    tbl: {
      id: "tbl",
      type: "table",
      label: "Items",
      columns: [{ key: "k", label: "Item" }],
      children: rowOrder.map((id) => ({ id, type: "row", cells: { k: id.toUpperCase() } })),
    },
    book: {
      id: "book",
      type: "button",
      text: "Book",
      liveAction: true,
      action: {
        name: "book",
        key: "order-1",
        args: {
          note: { $input: "note" },
          code: { $input: "code" },
          total: { $bind: "/total" },
        },
      },
    },
  }
  return {
    v: 2,
    type: "surface.started",
    data: {
      surfaceId: "s",
      epoch,
      revision,
      root: {
        data: { total },
        children: childOrder.map((id) => nodes[id]),
      },
    },
  }
}

function makeUpdateEvent(epoch, baseRevision, patch) {
  return {
    v: 2,
    type: "surface.updated",
    data: { surfaceId: "s", epoch, baseRevision, nextRevision: baseRevision + 1, patch },
  }
}

function makeCompletedEvent(epoch, revision) {
  return {
    v: 2,
    type: "surface.completed",
    data: { surfaceId: "s", epoch, revision },
  }
}

function rowIdsOf(tblEl) {
  const tbody = findByTag(tblEl, "TBODY")
  return (tbody?.children ?? []).map((tr) => tr.getAttribute("data-node-id"))
}

function countListenersDeep(el) {
  if (!el) return 0
  let total = typeof el.totalListenerCount === "function" ? el.totalListenerCount() : 0
  for (const ch of el.children ?? []) total += countListenersDeep(ch)
  return total
}

function runSchedule(scheduleIndex, rng) {
  const withMoveBefore = scheduleIndex % 2 === 0
  const asyncAction = scheduleIndex % 2 === 1
  const epoch = "run-1"
  let composingField = null
  let composingEl = null
  let composingBlurs = 0
  const { doc, root } = enhanceSyntheticDom(withMoveBefore, (node) => composingEl !== null && node.contains(composingEl))
  const clock = fakeClock()
  const snapshotRequests = []
  const actionCalls = []
  const errors = []
  const pendingResolvers = []

  const session = createSurfaceSession({
    clock,
    gapTimeoutMs: GAP_TIMEOUT_MS,
    onSnapshotNeeded: (req) => snapshotRequests.push(req),
    onAction: (req) => {
      actionCalls.push(req)
      if (asyncAction) {
        return new Promise((resolve) => { pendingResolvers.push(resolve) })
      }
      return { status: "succeeded", message: "Confirmed" }
    },
  })
  const mounted = mountSurface(root, session, "s", { onError: (err, id) => errors.push([id, err]) })

  let childOrder = ["price", "note", "code", "tbl", "book"]
  let rowOrder = ["r0", "r1", "r2"]
  let total = "$100"
  let priceSuffix = ""
  let nextRev = 0
  let expectedDrafts = { note: "", code: "" }
  let expectedSessionDrafts = { note: "", code: "" }
  let expectedCaret = { note: [0, 0], code: [0, 0] }
  let expectedFocusId = null
  let wasActionableClick = false
  let clickedArgs = null
  let sortMode = 0
  let history = []

  const startEv = makeStartEvent(epoch, nextRev, total, undefined, childOrder, rowOrder)
  assert.equal(session.receive(startEv).outcome, "applied", `schedule ${scheduleIndex}: start`)
  nextRev = 1

  const controlOf = (id) => {
    const host = mounted.element(id)
    if (!host) return null
    return id === "book" ? findByTag(host, "BUTTON") : findByTag(host, "INPUT")
  }

  // Watch for unexpected blurs of a composing input caused by DOM relocation or updates.
  const watchedBlur = new Set()
  const watchBlur = (el, id) => {
    if (!el || watchedBlur.has(el)) return
    watchedBlur.add(el)
    el.addEventListener("blur", () => {
      if (composingEl === el && expectedFocusId === id) composingBlurs += 1
    })
  }
  watchBlur(controlOf("note"), "note")
  watchBlur(controlOf("code"), "code")

  const assertInvariants = (stepLabel) => {
    assert.equal(errors.length, 0, `schedule ${scheduleIndex} (${stepLabel}): unexpected mount error ${errors[0]?.[1]}`)
    assert.equal(
      doc._composingMoveViolations,
      0,
      `schedule ${scheduleIndex} (${stepLabel}, moveBefore=${withMoveBefore}): composing control was moved via insertBefore instead of deferred`,
    )
    assert.equal(
      composingBlurs,
      0,
      `schedule ${scheduleIndex} (${stepLabel}, moveBefore=${withMoveBefore}): composing control was unexpectedly blurred`,
    )
    const view = session.surface("s")
    assert.ok(view, `schedule ${scheduleIndex} (${stepLabel}): surface missing`)

    if (expectedFocusId !== null) {
      const expectedEl = controlOf(expectedFocusId)
      assert.equal(
        doc.activeElement,
        expectedEl,
        `schedule ${scheduleIndex} (${stepLabel}, moveBefore=${withMoveBefore}): focus lost (expected ${expectedFocusId})`,
      )
      if (expectedFocusId === "note" || expectedFocusId === "code") {
        const [cs, ce] = expectedCaret[expectedFocusId]
        assert.equal(expectedEl.selectionStart, cs, `schedule ${scheduleIndex} (${stepLabel}): selectionStart drifted on ${expectedFocusId}`)
        assert.equal(expectedEl.selectionEnd, ce, `schedule ${scheduleIndex} (${stepLabel}): selectionEnd drifted on ${expectedFocusId}`)
      }
    }

    for (const fieldId of ["note", "code"]) {
      const el = controlOf(fieldId)
      assert.equal(
        el.value,
        expectedDrafts[fieldId],
        `schedule ${scheduleIndex} (${stepLabel}): DOM draft mismatch on ${fieldId}`,
      )
      const node = view.getNode(fieldId)
      assert.equal(
        node.input.value ?? "",
        expectedSessionDrafts[fieldId],
        `schedule ${scheduleIndex} (${stepLabel}): session draft mismatch on ${fieldId}`,
      )
    }

    assert.ok(
      actionCalls.length <= 1,
      `schedule ${scheduleIndex} (${stepLabel}): action ran ${actionCalls.length} times for key "order-1"`,
    )
    if (wasActionableClick) {
      assert.equal(
        actionCalls.length,
        1,
        `schedule ${scheduleIndex} (${stepLabel}): actionable click did not execute once`,
      )
      assert.deepEqual(
        actionCalls[0].args,
        clickedArgs,
        `schedule ${scheduleIndex} (${stepLabel}): action args did not match drafts at click time`,
      )
    }
  }

  const finishComposition = (stepLabel) => {
    if (!composingField) return
    const id = composingField
    const el = controlOf(id)
    const preEndVal = expectedDrafts[id]
    composingField = null
    composingEl = null
    el.dispatchEvent("compositionend", { data: preEndVal })
    el.dispatchEvent("input", { isComposing: false })
    // Never copy el.value/caret back from the DOM here — assert strictly against what typing put in.
    expectedSessionDrafts[id] = expectedDrafts[id]
    assertInvariants(`${stepLabel}:compend`)
  }

  const focusNode = (id) => {
    if (composingField && composingField !== id) finishComposition("blur-comp")
    const el = controlOf(id)
    el.focus()
    expectedFocusId = id
    if (id === "note" || id === "code") {
      const [cs, ce] = expectedCaret[id]
      el.setSelectionRange(cs, ce)
    }
  }

  // Start focused on one of the text fields so early updates/sorts immediately exercise focus retention.
  focusNode(rng() < 0.5 ? "note" : "code")

  // Build 10–16 shuffled ops covering all five categories + clicks.
  const opCount = 10 + Math.floor(rng() * 7)
  const ops = ["update", "type", "focus", "sort", "reconnect", "click"]
  while (ops.length < opCount) {
    const pick = rng()
    if (pick < 0.22) ops.push("update")
    else if (pick < 0.44) ops.push("type")
    else if (pick < 0.58) ops.push("focus")
    else if (pick < 0.76) ops.push("sort")
    else if (pick < 0.88) ops.push("click")
    else ops.push("reconnect")
  }
  shuffleInPlace(ops, rng)

  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i]
    const step = `op#${i}:${op}`

    if (op === "update") {
      const base = nextRev - 1
      const patchType = Math.floor(rng() * 3)
      let ev
      if (patchType === 0) {
        total = `$${100 + i + (scheduleIndex % 50)}`
        ev = makeUpdateEvent(epoch, base, [{ op: "data", path: "/total", value: total }])
      } else if (patchType === 1) {
        priceSuffix = ""
        ev = makeUpdateEvent(epoch, base, [{ op: "set", nodeId: "price", props: { text: `Total ${total}` } }])
      } else {
        const extra = ` +$${i}`
        priceSuffix += extra
        ev = makeUpdateEvent(epoch, base, [
          { op: "set", nodeId: "price", props: { text: `Total ${total}${priceSuffix.slice(0, -extra.length)}` } },
          { op: "append", nodeId: "price", text: extra },
        ])
      }
      if (history.length < 3) history.push(ev)
      const res = session.receive(ev)
      assert.equal(res.outcome, "applied", `schedule ${scheduleIndex} (${step}): ${res.code}`)
      nextRev += 1
      assertInvariants(step)
      continue
    }

    if (op === "type") {
      if (expectedFocusId !== "note" && expectedFocusId !== "code") {
        focusNode(rng() < 0.5 ? "note" : "code")
      }
      const id = expectedFocusId
      const el = controlOf(id)
      const useIme = rng() < 0.25
      if (useIme && composingField === null) {
        const chunk = IME_CHUNKS[Math.floor(rng() * IME_CHUNKS.length)]
        composingField = id
        composingEl = el
        el.dispatchEvent("compositionstart")
        const nextVal = expectedDrafts[id] + chunk
        el.value = nextVal
        el.setSelectionRange(nextVal.length, nextVal.length)
        expectedDrafts[id] = nextVal
        expectedCaret[id] = [nextVal.length, nextVal.length]
        el.dispatchEvent("input", { isComposing: true })
        // Periodically finish IME immediately; otherwise leave open across the next op to test deferral.
        if (rng() < 0.6) finishComposition(step)
        else assertInvariants(step)
      } else {
        if (composingField && composingField !== id) finishComposition(step)
        const ch = ALPHABET[Math.floor(rng() * ALPHABET.length)]
        const prev = expectedDrafts[id]
        const insertAt = Math.min(expectedCaret[id][0], prev.length)
        const nextVal = prev.slice(0, insertAt) + ch + prev.slice(insertAt)
        const caret = Math.max(0, Math.min(nextVal.length, rng() < 0.35 ? Math.floor(rng() * (nextVal.length + 1)) : insertAt + 1))
        el.value = nextVal
        el.setSelectionRange(caret, caret)
        expectedDrafts[id] = nextVal
        expectedCaret[id] = [caret, caret]
        if (composingField === id) {
          el.dispatchEvent("input", { isComposing: true })
        } else {
          expectedSessionDrafts[id] = nextVal
          el.dispatchEvent("input")
        }
        assertInvariants(step)
      }
      continue
    }

    if (op === "focus") {
      const targets = ["note", "code", "book"]
      const nextTarget = targets[Math.floor(rng() * targets.length)]
      focusNode(nextTarget)
      assertInvariants(step)
      continue
    }

    if (op === "sort") {
      const base = nextRev - 1
      sortMode = (sortMode + 1) % 3
      const nextRows =
        sortMode === 1 ? ["r0", "r1", "r2"]
          : sortMode === 2 ? ["r2", "r1", "r0"]
            : shuffleInPlace([...rowOrder], rng)
      const patch = nextRows.map((rid, idx) => ({ op: "move", nodeId: rid, parentId: "tbl", index: idx }))
      rowOrder = nextRows

      // Occasionally reorder top-level siblings around the focused field to stress place() focus + caret preservation.
      let reorderedSiblings = false
      if (rng() < 0.45) {
        reorderedSiblings = true
        const nextChildOrder = shuffleInPlace([...childOrder], rng)
        for (let idx = 0; idx < nextChildOrder.length; idx += 1) {
          patch.push({ op: "move", nodeId: nextChildOrder[idx], parentId: "s", index: idx })
        }
        childOrder = nextChildOrder
      }
      const ev = makeUpdateEvent(epoch, base, patch)
      if (history.length < 3) history.push(ev)
      const res = session.receive(ev)
      assert.equal(res.outcome, "applied", `schedule ${scheduleIndex} (${step}): ${res.code}`)
      nextRev += 1
      assert.deepEqual(rowIdsOf(mounted.element("tbl")), rowOrder, `schedule ${scheduleIndex} (${step}): table row order`)
      assertInvariants(step)
      if (reorderedSiblings && composingField) {
        finishComposition(step)
      }
      continue
    }

    if (op === "reconnect") {
      // Ensure any pending composition is flushed before asserting checkpoint draft parity.
      if (composingField) finishComposition(step)
      const reqBefore = snapshotRequests.length
      const base = nextRev - 1
      // Drop base -> base+1 and send base+1 -> base+2 so it becomes held with a gap.
      const heldTotal = `$${200 + i}`
      const heldEv = makeUpdateEvent(epoch, base + 1, [{ op: "data", path: "/total", value: heldTotal }])
      const heldRes = session.receive(heldEv)
      assert.equal(heldRes.outcome, "held", `schedule ${scheduleIndex} (${step}): expected held`)
      assert.equal(session.surface("s").info().waiting, "gap", `schedule ${scheduleIndex} (${step}): expected waiting=gap`)

      // Advance fakeClock past gap timeout to trigger onSnapshotNeeded.
      clock.advance(GAP_TIMEOUT_MS + 1)
      assert.ok(snapshotRequests.length > reqBefore, `schedule ${scheduleIndex} (${step}): onSnapshotNeeded not fired`)

      // Alternate between:
      //  (a) a newer server snapshot (base + 2) that supersedes the held event, and
      //  (b) a snapshot at current revision (base) followed by the missing update (base -> base+1) draining the held event.
      const supersede = rng() < 0.5
      const snapRev = supersede ? base + 2 : base
      const recovery = makeStartEvent(epoch, snapRev, total, priceSuffix ? `Total ${total}${priceSuffix}` : undefined, childOrder, rowOrder)
      const snapRes1 = session.receive(recovery)
      assert.equal(snapRes1.outcome, "applied", `schedule ${scheduleIndex} (${step}): recovery1 ${snapRes1.code}`)
      const snapRes2 = session.receive(recovery)
      assert.equal(snapRes2.outcome, "stale", `schedule ${scheduleIndex} (${step}): recovery2 should be stale`)

      // Replay 1–2 stale earlier updates.
      for (const staleEv of history.slice(0, 2)) {
        const staleRes = session.receive(staleEv)
        assert.equal(staleRes.outcome, "stale", `schedule ${scheduleIndex} (${step}): stale replay`)
      }

      if (supersede) {
        nextRev = snapRev + 1
      } else {
        // Fill the missing revision so the held update (base+1 -> base+2) drains in order.
        const fillRes = session.receive(makeUpdateEvent(epoch, base, [{ op: "data", path: "/total", value: total }]))
        assert.equal(fillRes.outcome, "applied", `schedule ${scheduleIndex} (${step}): gap fill ${fillRes.code}`)
        total = heldTotal
        nextRev = session.surface("s").info().revision + 1
      }
      assert.equal(session.surface("s").info().waiting, "no", `schedule ${scheduleIndex} (${step}): expected waiting=no after recovery`)

      // Send a late surface.completed for an earlier revision (stale) or the current revision (applied).
      const curRev = nextRev - 1
      const lateCompletedRev = curRev > 0 ? curRev - 1 : curRev
      const compRes = session.receive(makeCompletedEvent(epoch, lateCompletedRev))
      if (lateCompletedRev < curRev) {
        assert.equal(compRes.outcome, "stale", `schedule ${scheduleIndex} (${step}): late completed`)
      } else {
        assert.equal(compRes.outcome, "applied", `schedule ${scheduleIndex} (${step}): completed`)
      }

      // Check checkpoint + restore preserves drafts and prevents duplicate action runs.
      const cp = session.checkpoint()
      const restored = createSurfaceSession({
        clock: fakeClock(),
        gapTimeoutMs: GAP_TIMEOUT_MS,
        onAction: (req) => {
          actionCalls.push(req)
          return { status: "succeeded" }
        },
      })
      const restoreRes = restored.restore(cp)
      assert.equal(restoreRes.ok, true, `schedule ${scheduleIndex} (${step}): restore failed`)
      const rView = restored.surface("s")
      assert.equal(rView.getNode("note").input.value ?? "", expectedDrafts.note, `schedule ${scheduleIndex} (${step}): restored note draft`)
      assert.equal(rView.getNode("code").input.value ?? "", expectedDrafts.code, `schedule ${scheduleIndex} (${step}): restored code draft`)
      if (actionCalls.length === 1) {
        const dupAct = rView.act("book")
        assert.equal(dupAct.ok, false, `schedule ${scheduleIndex} (${step}): restored session must refuse duplicate action`)
        assert.equal(actionCalls.length, 1, `schedule ${scheduleIndex} (${step}): restored session ran action twice`)
      }
      restored.dispose()

      assertInvariants(step)
      continue
    }

    if (op === "click") {
      const btn = controlOf("book")
      // Simulate rapid double-click (and another click right after).
      if (actionCalls.length === 0) {
        wasActionableClick = true
        clickedArgs = { note: expectedSessionDrafts.note, code: expectedSessionDrafts.code, total }
      }
      btn.dispatchEvent("click")
      btn.dispatchEvent("click")
      // Also hit session.act directly so surface.ts's own pending/already_done/key_conflict guard is exercised.
      session.surface("s").act("book")
      assertInvariants(step)
    }
  }

  // Finish any trailing IME composition and make sure one final assertion passes.
  if (composingField) finishComposition("final")
  // Trigger one final click if never clicked yet to verify action still fires exactly once after all churn.
  if (!wasActionableClick) {
    wasActionableClick = true
    clickedArgs = { note: expectedSessionDrafts.note, code: expectedSessionDrafts.code, total }
    controlOf("book").dispatchEvent("click")
    controlOf("book").dispatchEvent("click")
  }
  assertInvariants("final")

  for (const resolve of pendingResolvers) resolve({ status: "succeeded", message: "Confirmed" })
  mounted.dispose()
  session.dispose()
  assert.equal(mounted.stats().listeners, 0, `schedule ${scheduleIndex}: mounted listener leak`)
  assert.equal(countListenersDeep(root), 0, `schedule ${scheduleIndex}: DOM listener leak`)
  assert.equal(clock.pending(), 0, `schedule ${scheduleIndex}: timer leak`)
}

test(`drafts, focus, caret, and single-run actions survive ${SCHEDULES.toLocaleString("en-US")} random orders`, () => {
  const rng = random(SEED)
  const started = performance.now()
  for (let i = 0; i < SCHEDULES; i += 1) {
    runSchedule(i, rng)
  }
  const elapsedMs = performance.now() - started
  console.log(`drafts-survive: ${SCHEDULES} schedules passed in ${elapsedMs.toFixed(0)} ms (${(elapsedMs / SCHEDULES).toFixed(3)} ms/schedule)`)
})

// Companion check: drive ComparableTableCard local column sorting (ascending -> descending -> none)
// interleaved with surface updates and reconnect snapshots, confirming sort state survives same-epoch
// updates/reconnects and resets only on a new epoch.
function createHookHost() {
  const internals =
    React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE ??
    React.__SECRET_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
  const getSlot = () => {
    if ("H" in internals) return ["H", internals.H]
    return ["current", internals.ReactCurrentDispatcher.current]
  }
  const setSlot = (key, value) => {
    if (key === "H") internals.H = value
    else internals.ReactCurrentDispatcher.current = value
  }
  const stateSlots = []
  const memoSlots = []
  const callbackSlots = []
  const storeSubs = []
  let sIdx = 0
  let mIdx = 0
  let cIdx = 0
  let stIdx = 0
  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  const dispatcher = {
    useState(init) {
      const i = sIdx++
      if (!(i in stateSlots)) stateSlots[i] = typeof init === "function" ? init() : init
      const setState = (next) => {
        stateSlots[i] = typeof next === "function" ? next(stateSlots[i]) : next
      }
      return [stateSlots[i], setState]
    },
    useMemo(fn, deps) {
      const i = mIdx++
      if (!memoSlots[i] || !sameDeps(memoSlots[i].deps, deps)) {
        memoSlots[i] = { value: fn(), deps }
      }
      return memoSlots[i].value
    },
    useCallback(fn, deps) {
      const i = cIdx++
      if (!callbackSlots[i] || !sameDeps(callbackSlots[i].deps, deps)) {
        callbackSlots[i] = { fn, deps }
      }
      return callbackSlots[i].fn
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      const i = stIdx++
      if (!storeSubs[i]) storeSubs[i] = subscribe(() => {})
      return getSnapshot()
    },
  }
  return {
    render(Component, props) {
      sIdx = mIdx = cIdx = stIdx = 0
      const [key, prev] = getSlot()
      setSlot(key, dispatcher)
      try {
        return Component(props)
      } finally {
        setSlot(key, prev)
      }
    },
    dispose() {
      for (const unsub of storeSubs) unsub?.()
      storeSubs.length = 0
    },
  }
}

function collectElements(node, pred, out = []) {
  if (!node || typeof node !== "object") return out
  if (pred(node)) out.push(node)
  const children = node.props?.children
  if (Array.isArray(children)) {
    for (const ch of children) collectElements(ch, pred, out)
  } else if (children && typeof children === "object") {
    collectElements(children, pred, out)
  }
  return out
}

test("ComparableTableCard local column sorting cycles ascending -> descending -> none across updates and reconnects", () => {
  const clock = fakeClock()
  const snapshotRequests = []
  const session = createSurfaceSession({
    clock,
    gapTimeoutMs: GAP_TIMEOUT_MS,
    onSnapshotNeeded: (req) => snapshotRequests.push(req),
  })
  const makeTableRoot = (fareBus, totalLabel = "Fares") => ({
    children: [
      {
        id: "t",
        type: "table",
        label: totalLabel,
        columns: [
          { key: "c1", label: "Route", align: "start" },
          { key: "c2", label: "Time", align: "end", unit: "min" },
          { key: "c3", label: "Fare", align: "end", unit: "USD" },
        ],
        children: [
          { id: "r0", type: "row", cells: { c1: "Tram 4", c2: "24 min", c3: "$2.50" }, values: { c2: 24, c3: 2.5 } },
          { id: "r1", type: "row", cells: { c1: "Bus 9", c2: "31 min", c3: `$${fareBus.toFixed(2)}` }, values: { c2: 31, c3: fareBus } },
          { id: "r2", type: "row", cells: { c1: "Ferry", c2: "18 min", c3: "$6.25" }, values: { c2: 18, c3: 6.25 } },
        ],
      },
    ],
  })

  assert.equal(
    session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", epoch: "e1", revision: 0, root: makeTableRoot(2.0) } }).outcome,
    "applied",
  )

  const host = createHookHost()
  const render = () => host.render(ComparableTableCard, { session, surfaceId: "s" })
  const headerOf = (tree, label) =>
    collectElements(tree, (el) => el.type === "th" && "aria-sort" in (el.props ?? {}) &&
      collectElements(el, (c) => c.type === "span" && c.props?.children === label).length > 0)[0]
  const rowOrderOf = (tree) =>
    collectElements(tree, (el) => el.type === "tr" && typeof el.props?.["data-row-id"] === "string")
      .map((el) => el.props["data-row-id"])

  let tree = render()
  assert.equal(headerOf(tree, "Time").props["aria-sort"], "none")
  assert.deepEqual(rowOrderOf(tree), ["r0", "r1", "r2"])

  // Click Time -> ascending (18, 24, 31 => r2, r0, r1)
  headerOf(tree, "Time").props.children.props.onClick()
  tree = render()
  assert.equal(headerOf(tree, "Time").props["aria-sort"], "ascending")
  assert.deepEqual(rowOrderOf(tree), ["r2", "r0", "r1"])

  // Stream update while sorted: local sort MUST stay ascending.
  assert.equal(
    session.receive({
      v: 2,
      type: "surface.updated",
      data: { surfaceId: "s", epoch: "e1", baseRevision: 0, nextRevision: 1, patch: [{ op: "set", nodeId: "r1", props: { cells: { c1: "Bus 9", c2: "10 min", c3: "$2.00" }, values: { c2: 10, c3: 2.0 } } }] },
    }).outcome,
    "applied",
  )
  tree = render()
  assert.equal(headerOf(tree, "Time").props["aria-sort"], "ascending")
  assert.deepEqual(rowOrderOf(tree), ["r1", "r2", "r0"])

  // Click Time -> descending (24, 18, 10 => r0, r2, r1)
  headerOf(tree, "Time").props.children.props.onClick()
  tree = render()
  assert.equal(headerOf(tree, "Time").props["aria-sort"], "descending")
  assert.deepEqual(rowOrderOf(tree), ["r0", "r2", "r1"])

  // Reconnect snapshot (same epoch e1): drop rev 1->2, hold rev 2->3, advance clock, deliver recovery snapshot.
  assert.equal(
    session.receive({
      v: 2,
      type: "surface.updated",
      data: { surfaceId: "s", epoch: "e1", baseRevision: 2, nextRevision: 3, patch: [{ op: "set", nodeId: "t", props: { label: "Live fares" } }] },
    }).outcome,
    "held",
  )
  clock.advance(GAP_TIMEOUT_MS + 1)
  assert.equal(snapshotRequests.length, 1)
  assert.equal(
    session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", epoch: "e1", revision: 1, root: makeTableRoot(2.0, "Fares") } }).outcome,
    "applied",
  )
  tree = render()
  assert.equal(headerOf(tree, "Time").props["aria-sort"], "descending")
  assert.deepEqual(rowOrderOf(tree), ["r1", "r0", "r2"])

  // Click Time -> none (original order r0, r1, r2)
  headerOf(tree, "Time").props.children.props.onClick()
  tree = render()
  assert.equal(headerOf(tree, "Time").props["aria-sort"], "none")
  assert.deepEqual(rowOrderOf(tree), ["r0", "r1", "r2"])

  // Sort again, then switch epoch (e2): sort state resets to none.
  headerOf(tree, "Fare").props.children.props.onClick()
  tree = render()
  assert.equal(headerOf(tree, "Fare").props["aria-sort"], "ascending")
  assert.equal(
    session.receive({ v: 2, type: "surface.started", data: { surfaceId: "s", epoch: "e2", revision: 0, root: makeTableRoot(4.0) } }).outcome,
    "applied",
  )
  tree = render()
  assert.equal(headerOf(tree, "Fare").props["aria-sort"], "none")
  assert.deepEqual(rowOrderOf(tree), ["r0", "r1", "r2"])

  host.dispose()
  session.dispose()
  assert.equal(clock.pending(), 0)
})
