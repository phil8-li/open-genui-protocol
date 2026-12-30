// The page without a screen: one connection, one session of interfaces, the saved state and the requests.
// It has no React and no DOM, so the tests run it as it is.
import { createStreamSession, type SessionStream, type StreamLink } from "@phil8-li/open-resumable-chat-stream/session"
import { isResyncRequiredError } from "@phil8-li/open-resumable-chat-stream/sequence"
import { parseStreamRequest, type Cursor, type Retry, type StreamRequest } from "@phil8-li/open-resumable-chat-stream"
import { coreCatalog, createSurfaceSession, type ActionOutcome, type ActionRequest, type SurfaceClock } from "@phil8-li/open-genui-protocol/surface"
import { createTaskStore, type TaskRun } from "@phil8-li/open-design-system/task-store"
import { agentIds, scripts, type AgentId } from "./agents.ts"
import type { Snapshot, StreamEvent } from "./workspace.ts"

/** The components that this page draws. An agent that sends another one gets its text version. */
const { asset: _asset, progress: _progress, ...components } = coreCatalog.components
const catalog = { id: "interactive-surface", version: 1, components }

/** What the page needs from the server. `http.ts` has it over HTTP, and the tests have it in memory. */
export type Api = {
  connect: (requests: StreamRequest[], signal: AbortSignal) => Promise<StreamLink>
  snapshot: (stream: string) => Promise<Snapshot | undefined>
  start: (agent: AgentId) => Promise<void>
  resend: (surfaceId: string) => Promise<void>
  act: (action: ActionRequest, signal: AbortSignal) => Promise<void>
  outcome: (id: string) => Promise<ActionOutcome | "running" | "not seen">
}
export type HostOptions = {
  api: Api
  storage: Pick<Storage, "getItem" | "setItem">
  retry: Retry
  /** Asked after each event: a promise when the page must draw first, and nothing when there is time for more. */
  pace: () => Promise<void> | undefined
  /** What only the screen knows, such as focus and scroll positions. It is saved with the rest. */
  capture?: () => unknown
  clock?: SurfaceClock
  /** Saving often costs time, and saving late loses text after a crash. */
  saveMs?: number
  /** Between two attempts to load a snapshot. */
  pauseMs?: number
}
export type Status = { connection: "connecting" | "open" | "lost"; saved: boolean; message: { text: string; count: number } }

const KEY = "interactive-surface"

export function createHost({ api, storage, retry, pace, capture, clock, saveMs = 250, pauseMs = 1_000 }: HostOptions) {
  let status: Status = { connection: "connecting", saved: true, message: { text: "", count: 0 } }
  const listeners = new Set<() => void>()
  const set = (next: Partial<Status>) => {
    status = { ...status, ...next }
    for (const listener of [...listeners]) listener()
  }
  /** One place speaks, so a screen reader hears each change once. */
  const say = (text: string) => set({ message: { text, count: status.message.count + 1 } })
  const label = (surfaceId: string) => scripts[surfaceId as AgentId]?.name ?? surfaceId

  // ---- State that a reload keeps: interfaces with the person's values, and the place in each stream.

  const cursors: Record<string, Cursor> = {}
  /** Agents that this page cancelled, until the server says that it knows. */
  const cancelled = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  function save() {
    clearTimeout(timer)
    timer = undefined
    try {
      // One write. A place that is newer than its interface would lose events.
      storage.setItem(KEY, JSON.stringify({ checkpoint: session.checkpoint(), cursors, cancelled: [...cancelled], screen: capture?.() }))
      if (!status.saved) set({ saved: true })
    } catch {
      if (status.saved) set({ saved: false })
    }
  }
  const saveSoon = () => { timer ??= setTimeout(save, saveMs) }

  // ---- Requests of the person

  const session = createSurfaceSession({
    catalog,
    clock,
    actionTimeoutMs: 10_000,
    // The service removes repeated ids, so a second click on a request without an answer is safe.
    resend: "same-id",
    async onAction(action, { signal }) {
      save()
      // The answer is an event on the `service` stream. A failed call can still have arrived, so ask.
      const arrived = await api.act(action, signal).then(() => true, () => false)
      if (!arrived && !signal.aborted) void settle()
    },
    onSnapshotNeeded: ({ surfaceId }) => void resend(surfaceId),
  })
  // Retry snapshots and action receipts on the same clock as the connection.
  // A simulated network can reconnect before a wall-clock timer gets a turn.
  const pause = () => retry.wait ? retry.wait(pauseMs) : new Promise<void>(resolve => setTimeout(resolve, pauseMs))

  /** Asks an agent for its present state. The call can fail, and nobody else would ask again when no event follows. */
  async function resend(surfaceId: string) {
    const needed = () => !closed && session.surface(surfaceId)?.info().waiting !== "no"
    while (needed()) {
      if (await api.resend(surfaceId).then(() => true, () => false)) return
      await pause()
    }
  }

  let asking: Promise<void> | undefined
  /** Asks the service about each request that has no answer yet. Nothing runs again here. */
  async function settle() {
    for (const { id, status: state } of session.actions()) {
      if (state !== "pending" && state !== "unknown") continue
      const outcome = await api.outcome(id).catch(() => "unreachable" as const)
      if (outcome === "unreachable") {
        asking ??= pause().then(() => { asking = undefined; if (!closed) void settle() })
        return
      }
      // "not seen" is no proof of a failure: the request can still be on its way, or another page can send the same one.
      // So it stays without an answer, and the person can send it again.
      if (typeof outcome === "object") session.settleAction(id, outcome)
    }
  }

  // ---- Streams

  const follows = new Map<string, SessionStream<StreamEvent>>()
  const tasks = createTaskStore()
  const work = new Map<string, TaskRun>()
  const streams = createStreamSession<StreamEvent>({
    connect: api.connect,
    retry,
    parse: value => value as StreamEvent, // the interface session checks each event itself
    onDiagnostic(event) {
      if (event.type === "connected") {
        if (status.connection === "lost") say("Connected again.")
        set({ connection: "open" })
        void settle()
        // The answer to a request for a snapshot can get lost with an earlier page.
        for (const id of session.surfaceIds()) if (session.surface(id)!.info().waiting === "snapshot") void resend(id)
      } else if (event.type === "reconnect_scheduled" && status.connection !== "lost") {
        say("The connection is lost. Your input is kept.")
        set({ connection: "lost" })
      }
    },
  })

  function take(stream: string, event: StreamEvent) {
    if (event.type === "agent.started" || event.type === "agent.cancelled") {
      const { agent, epoch } = event.data, known = cursors[agent]?.epoch === epoch
      if (event.type === "agent.started" && !known) void follow({ stream: agent, afterSequence: 0, epoch })
      // A cancelled reader stopped at once. The agent can have said more until it heard of it, and the service knows its last offer.
      if (stream === "service" && event.type === "agent.cancelled" && known && cancelled.delete(agent)) void follow(cursors[agent], true)
      return
    }
    const result = session.receive(event)
    // A refused first event leaves no interface that could ask for a good one.
    if (result.outcome === "rejected" && !session.surface(stream)) void resend(stream)
  }

  /** Shows an agent as done or failed. One that is done and only corrects a detail stays done. */
  function report(agent: string, last?: StreamEvent) {
    const present = session.surface(agent)?.info()
    let run = work.get(agent)
    // After a new start, the interface of the earlier run stays until the first event of the new one.
    const info = present?.epoch === cursors[agent]?.epoch ? present : undefined
    const error = info ? info.error : last?.type === "surface.failed" ? last.data.error : undefined
    // The agent ended before the cancel of this page reached it, perhaps without an interface that this page could read.
    if ((error || info?.status === "completed") && tasks.get(agent)?.phase === "cancelled") work.set(agent, run = tasks.start(agent, { mode: "resume" }))
    if (info?.status === "completed") run?.done()
    if (error) run?.fail(error.code, { message: error.message })
  }

  /** Reads one stream to its end, over every break. A later call for the same stream replaces this one. */
  async function follow(cursor: Cursor, quiet = false) {
    const { stream } = cursor, isAgent = stream !== "service"
    void follows.get(stream)?.return?.()
    if (isAgent && !quiet) cancelled.delete(stream)
    if (isAgent && !quiet) work.set(stream, tasks.start(stream, { mode: session.surface(stream) ? "resume" : "load" }))
    for (let place: Cursor | undefined = cursor; place;) {
      const events = streams.open(place, { priority: stream === "costs" ? "background" : isAgent ? "normal" : "interactive" })
      follows.set(stream, events)
      cursors[stream] = place
      // A restored interface is at work already, also when its agent says nothing new for a while.
      if (place.afterSequence > 0 && session.surface(stream)) work.get(stream)?.emit({ type: "chunk", seq: place.afterSequence, cursor: String(place.afterSequence) })
      report(stream)
      // The person cancelled while this page loaded a snapshot. The earlier reader could not tell the server any more.
      if (!quiet && cancelled.has(stream)) events.cancel()
      place = await read(events, stream, isAgent)
    }
  }

  /** Returns the place to go on from when the log does not go back far enough, and nothing at the end. */
  async function read(events: SessionStream<StreamEvent>, stream: string, isAgent: boolean): Promise<Cursor | undefined> {
    const replaced = () => closed || follows.get(stream) !== events
    try {
      for await (const { frame, cursor, ack } of events) {
        take(stream, frame.data)
        if (isAgent) {
          work.get(stream)?.emit({ type: "chunk", seq: frame.sequence, cursor: String(frame.sequence) })
          report(stream, frame.data)
        }
        // Events that wait for an earlier one are not in a checkpoint. So the saved place stays before them.
        if (!isAgent || session.surface(stream)?.info().waiting === "no") cursors[stream] = cursor
        ack()
        saveSoon()
        // While this waits, no window opens for this agent. The rest of a flood stays on the server, and the other agents go on.
        await pace()
      }
      if (events.ended === "cancelled") tasks.cancel(stream)
    } catch (error) {
      while (isResyncRequiredError(error) && !replaced()) {
        const snapshot = await api.snapshot(stream).catch(() => "later" as const)
        if (replaced()) return
        if (!snapshot) break
        if (snapshot === "later") {
          await pause()
          continue
        }
        for (const event of snapshot.events) take(stream, event)
        // The answers of the service were among the lost events, and a snapshot has none.
        if (!isAgent) void settle()
        return snapshot.cursor
      }
      if (!replaced()) work.get(stream)?.fail("agent.gone", { message: "It does not run any more. You see its last state." })
    }
  }

  // ---- Say what changed, once

  const said = new Map<string, string>()
  function once(key: string, value: string, text: string) {
    if (said.get(key) === value) return
    said.set(key, value)
    if (text) say(text)
  }
  /** The last request of a button in this run, also one that is open for an earlier offer. `node.action.last` has only the last one that ended. */
  const lastAction = (surfaceId: string, nodeId: string) =>
    session.actions(surfaceId).findLast(action => action.nodeId === nodeId && action.epoch === session.surface(surfaceId)?.info().epoch)

  /** After a reload the old values and results are known and not new. */
  function lookAtInput(surfaceId: string, nodeId: string, silent = false) {
    const node = session.surface(surfaceId)?.getNode(nodeId), conflict = node?.input?.conflict
    if (node?.input) once(`${surfaceId}/${nodeId}`, conflict ? JSON.stringify(conflict.value) : "", conflict && !silent ? `${node.props.label}: ${label(surfaceId)} suggests another value. Yours is kept.` : "")
  }
  function lookAtActions(surfaceId: string, silent = false) {
    for (const { id, nodeId, status: state, message, attempt } of session.actions(surfaceId)) {
      const name = session.surface(surfaceId)?.getNode(nodeId)?.props.text ?? nodeId
      if (state === "unknown") void settle()
      once(id, `${state} ${attempt}`, silent || state === "pending" ? "" : `${name}: ${message ?? "no answer yet."}`)
    }
  }
  session.subscribe(change => {
    saveSoon()
    for (const id of change.updated) lookAtInput(change.surfaceId, id)
    if (change.cause === "action") lookAtActions(change.surfaceId)
  })

  // ---- Continue from the saved state, or start with nothing

  /** Stops one agent. Its interface and the person's values stay. */
  function cancel(agent: string) {
    if (!tasks.cancel(agent)) return
    cancelled.add(agent)
    follows.get(agent)?.cancel()
    saveSoon()
  }

  let screen: unknown
  let saved: string | null = null
  // A browser that blocks storage throws here already.
  try { saved = storage.getItem(KEY) } catch { set({ saved: false }) }
  if (saved) {
    try {
      const state = JSON.parse(saved) as { checkpoint: unknown; cursors: Record<string, Cursor>; cancelled?: string[]; screen?: unknown }
      // An interface with a damaged place would never move again, so both are checked before either is used.
      const places = Object.values(state.cursors)
      for (const place of places) parseStreamRequest({ ...place, type: "open" })
      const result = session.restore(state.checkpoint)
      if (!result.ok) throw new Error(result.message)
      screen = state.screen
      for (const id of session.surfaceIds()) {
        for (const { nodeId } of session.surface(id)!.inputs()) lookAtInput(id, nodeId, true)
        lookAtActions(id, true)
      }
      for (const place of places) void follow(place)
      for (const agent of state.cancelled ?? []) cancel(agent)
    } catch {
      let kept = true
      try { storage.setItem(`${KEY}-unreadable`, saved) } catch { kept = false }
      say(`The saved page could not be read. It starts again${kept ? "" : ", and there was no room to keep a copy"}.`)
    }
  }
  if (!cursors.service) void follow({ stream: "service", afterSequence: 0 })

  return {
    session, tasks, streams, save, saveSoon, lastAction, cancel,
    screen,
    status: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    startAll: () => Promise.all(agentIds.map(agent => api.start(agent))),
    start: (agent: AgentId) => api.start(agent),
    close() {
      closed = true
      clearTimeout(timer)
      streams.close()
      session.dispose()
    },
  }
}
export type Host = ReturnType<typeof createHost>
