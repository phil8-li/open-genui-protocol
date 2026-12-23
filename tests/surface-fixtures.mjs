// Shared by the surface tests: builders for events, a seeded generator and a clock that only the test moves.
import assert from "node:assert/strict"
import { createSurfaceSession } from "../dist/surface.js"

export function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
export const list = (n, make) => Array.from({ length: n }, (_, i) => make(i))
export const text = (id, value = "x", more = {}) => ({ id, type: "text", text: value, ...more })
export const group = (id, children, more = {}) => ({ id, type: "group", ...more, children })

/** Events of one run of one surface. */
export function stream(surfaceId = "s", epoch) {
  const run = epoch === undefined ? { surfaceId } : { surfaceId, epoch }
  return {
    start: (children, extra = {}, revision = 0) => ({ v: 2, type: "surface.started", data: { ...run, revision, root: { children, ...extra } } }),
    update: (baseRevision, ...patch) => ({ v: 2, type: "surface.updated", data: { ...run, baseRevision, nextRevision: baseRevision + 1, patch } }),
    complete: (revision) => ({ type: "surface.completed", data: { ...run, revision } }),
    fail: (revision, code = "timeout", message = "It took too long") => ({ type: "surface.failed", data: { ...run, revision, error: { code, message } } }),
    result: (actionId, status, message) => ({ v: 2, type: "surface.action", data: { surfaceId, actionId, status, ...(message ? { message } : {}) } }),
  }
}

export function fakeClock() {
  let now = 1000, timers = []
  return {
    now: () => now,
    schedule(run, ms) {
      const timer = { run, at: now + ms }
      timers.push(timer)
      return () => { timers = timers.filter((other) => other !== timer) }
    },
    pending: () => timers.length,
    advance(ms) {
      const end = now + ms
      for (;;) {
        const due = timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        timers = timers.filter((other) => other !== due)
        now = due.at
        due.run()
      }
      now = end
    },
  }
}

/** A session with everything it reported. */
export function open(children, options = {}, extra = {}, events = stream()) {
  const clock = fakeClock(), changes = [], requests = [], traces = [], calls = []
  const { onAction, ...rest } = options
  const session = createSurfaceSession({ clock, onSnapshotNeeded: (request) => requests.push(request), onTrace: (entry) => traces.push(entry),
    ...(onAction === null ? {} : { onAction: (request, context) => { calls.push(request); return onAction?.(request, context) } }), ...rest })
  session.subscribe((change) => changes.push(change))
  if (children) assert.equal(session.receive(events.start(children, extra)).outcome, "applied")
  const id = events.start([]).data.surfaceId
  return { session, clock, changes, requests, traces, calls, get view() { return session.surface(id) },
    send: (...patch) => session.receive(events.update(session.surface(id).info().revision, ...patch)) }
}
