// The other side of the connection: four agents, one service and their logs, in memory.
// Each agent keeps its own copy of its interface, so it can answer "send me the present state" at any time.
import { createReplayBuffer, type ReplayBuffer } from "@phil8-li/open-resumable-chat-stream/replay"
import type { Cursor } from "@phil8-li/open-resumable-chat-stream"
import { createSurfaceSession, type ActionRequest, type ProtocolEvent, type SurfaceOp, type SurfaceSession } from "@phil8-li/open-genui-protocol/surface"
import { agentIds, scripts, type AgentId } from "./agents.ts"
import { createService, type Offer } from "./service.ts"

/** On the `service` stream: a run began, or a person cancelled it. */
export type AgentNews = { type: "agent.started" | "agent.cancelled"; data: { agent: AgentId; epoch: string } }
export type StreamEvent = ProtocolEvent | AgentNews
export type Snapshot = { events: StreamEvent[]; cursor: Cursor }
export type AgentFault = "twice" | "late" | "invalid" | "broken" | "unreadable" | "flood"

type Run = {
  epoch: string
  log: ReplayBuffer<StreamEvent>
  own: SurfaceSession
  step: number
  offer: Omit<Offer, "epoch">
  faults: Set<AgentFault>
  held?: ProtocolEvent
  /** A page asked to stop it. */
  cancelled?: boolean
  resends: number
}

const LOG = { maxFrames: 1_024, maxBytes: 4 << 20, maxFrameBytes: 16_384 }
const MAX_RESENDS = 4

export function createWorkspace(options: {
  /** Names this process. A run of an earlier process must never look like a run of this one. */
  id: string
  random: () => number
  rows?: number
  /** Agents whose first run sends nothing that a page can read. */
  unreadable?: Iterable<AgentId>
  later?: (ms: number, run: () => void) => void
}) {
  const { id, random, rows = 12, later = (ms, run) => void setTimeout(run, ms) } = options
  const unreadable = new Set(options.unreadable)
  const runs = new Map<AgentId, Run>()
  const news = createReplayBuffer<StreamEvent>({ stream: "service", epoch: id, ...LOG })
  let count = 0

  const service = createService({
    later,
    answer: event => void news.append(event),
    offer: surfaceId => {
      const run = runs.get(surfaceId as AgentId)
      return run && { ...run.offer, epoch: run.epoch }
    },
    onDone: surfaceId => settle(surfaceId as AgentId),
  })

  function send(run: Run, event: ProtocolEvent) {
    const result = run.own.receive(event)
    if (result.outcome !== "applied") throw new Error(`An agent made a wrong event: ${result.message}`)
    const offer = run.own.surface(run.own.surfaceIds()[0])!.getData("/offer") as { id: string; total: string } | undefined
    if (offer && offer.id !== run.offer.id) run.offer = { ...offer, revision: result.revision! }
    // From here on, the faults. A correct agent only has the last line.
    if (run.faults.has("broken") || run.faults.has("unreadable") || run.faults.delete("invalid")) event = spoil(event)
    else run.resends = Math.max(0, run.resends - 0.2)
    // The last event has no later one that could close the gap, so it is never late.
    if (event.type === "surface.updated" && run.faults.delete("late")) return void (run.held = event)
    run.log.append(event)
    if (run.held) run.log.append(run.held)
    run.held = undefined
    if (run.faults.delete("twice")) run.log.append(event)
  }

  /** The same event with content that no page can apply. */
  const spoil = (event: ProtocolEvent) => ({ ...event, data: { ...event.data, root: null, patch: [{ op: "remove", nodeId: "nobody" }] } }) as unknown as ProtocolEvent

  /** Sends a present state. Only an agent that nobody can read spoils that one too. */
  const write = (run: Run, event: ProtocolEvent) => run.log.append(run.faults.has("unreadable") ? spoil(event) : event)

  function change(agent: AgentId, patch: SurfaceOp[]) {
    const run = runs.get(agent)!, { revision } = run.own.surface(agent)!.info()
    send(run, { v: 2, type: "surface.updated", meta: { source: agent }, data: { surfaceId: agent, epoch: run.epoch, baseRevision: revision, nextRevision: revision + 1, patch } })
  }

  function complete(agent: AgentId) {
    const run = runs.get(agent)!
    send(run, { v: 2, type: "surface.completed", data: { surfaceId: agent, epoch: run.epoch, revision: run.own.surface(agent)!.info().revision } })
  }

  /** Every page sees that the offer is closed, also a page that did not send the request. */
  function settle(agent: AgentId) {
    const message = service.settled(agent), run = runs.get(agent)
    if (!message || !run || run.log.ended !== undefined || run.own.surface(agent)!.getNode("settled")) return
    change(agent, [
      { op: "insert", parentId: agent, node: { id: "settled", type: "notice", tone: "success", text: `${message}. The offer is closed.` } },
      ...(agent === "travel" ? ["book"] : ["approve", "decline"]).map((nodeId): SurfaceOp => ({ op: "set", nodeId, props: { disabled: true } })),
    ])
    complete(agent)
  }

  /** A cancel that comes after the end changes nothing. The page that sent it still hears of it, and reads how the agent ended. */
  function cancel(agent: AgentId) {
    const run = runs.get(agent)
    if (!run) return
    run.cancelled = true
    if (run.own.surface(agent)!.info().status === "streaming") end(agent)
    news.append({ type: "agent.cancelled", data: { agent, epoch: run.epoch } })
  }

  function end(agent: AgentId, error?: { code: string; message: string }) {
    const run = runs.get(agent)
    if (!run || run.log.ended !== undefined) return
    // A page that refused the last events, or waits for a late one, still needs the good state before the end.
    write(run, present(agent)[0])
    if (!error) {
      const event: AgentNews = { type: "agent.cancelled", data: { agent, epoch: run.epoch } }
      return void run.log.end(event, "cancelled")
    }
    const failed: ProtocolEvent = { v: 2, type: "surface.failed", data: { surfaceId: agent, epoch: run.epoch, revision: run.own.surface(agent)!.info().revision, error } }
    run.own.receive(failed)
    run.log.end(failed, "failed")
  }

  /** The present state of an agent, as the events that a new page would need. */
  function present(agent: AgentId): ProtocolEvent[] {
    const { own, epoch } = runs.get(agent)!, view = own.surface(agent)!, { revision, status, error } = view.info()
    const at = { surfaceId: agent, epoch, revision }
    const events: ProtocolEvent[] = [{ v: 2, type: "surface.started", data: { ...at, root: view.snapshot() } }]
    if (status === "completed") events.push({ v: 2, type: "surface.completed", data: at })
    if (status === "failed") events.push({ v: 2, type: "surface.failed", data: { ...at, error: error! } })
    return events
  }

  /** One change of one agent. Returns false when nothing more will come. */
  function step(agent: AgentId): boolean {
    const run = runs.get(agent), view = run?.own.surface(agent)
    if (!run || !view || run.log.ended !== undefined || view.info().status !== "streaming") return false
    // The service accepted an answer to this offer, so its price must not change any more.
    if (service.settled(agent)) {
      if (run.held) run.log.append(run.held)
      run.held = undefined
      return true
    }
    const flood = run.faults.has("flood")
    if (!flood && run.step >= scripts[agent].last) return complete(agent), false
    for (let i = 0; i < (flood ? 40 : 1); i++) change(agent, scripts[agent].next(++run.step, random, view))
    return true
  }

  function start(agent: AgentId, automatic = true) {
    const old = runs.get(agent)
    if (old && old.log.ended === undefined) return
    const epoch = `${id}-${++count}`
    const own = createSurfaceSession()
    const run: Run = { epoch, own, step: 0, offer: { id: "", total: "", revision: 0 }, faults: new Set(unreadable.delete(agent) ? ["unreadable"] : []), resends: 0, log: createReplayBuffer({ stream: agent, epoch, ...LOG }) }
    runs.set(agent, run)
    send(run, { v: 2, type: "surface.started", meta: { source: agent }, data: { surfaceId: agent, epoch, revision: 0, root: scripts[agent].first(rows) } })
    news.append({ type: "agent.started", data: { agent, epoch } })
    settle(agent)
    const beat = () => { if (runs.get(agent) === run && step(agent)) later(run.faults.has("flood") ? 8 : scripts[agent].every, beat) }
    if (automatic) later(scripts[agent].every, beat)
  }

  return {
    service, start, step, change,
    cancel,
    /** For `createFairSender`. A real server checks here who may read the stream. */
    resolve: (stream: string) => stream === "service" ? news : runs.get(stream as AgentId)?.log,
    /** For a page that is too far behind for the log. */
    snapshot(stream: string): Snapshot | undefined {
      if (stream === "service") {
        const events = [...runs].flatMap(([agent, { epoch, cancelled }]) => (["agent.started", ...cancelled ? ["agent.cancelled" as const] : []] as const).map(type => ({ type, data: { agent, epoch } })))
        return { cursor: news.latestCursor(), events }
      }
      const run = runs.get(stream as AgentId)
      return run && { cursor: run.log.latestCursor(), events: present(stream as AgentId) }
    },
    /** For a page that could not read an event. An agent that needs this again and again is stopped. One that is done stays done. */
    resend(agent: AgentId) {
      const run = runs.get(agent)
      if (!run || run.log.ended !== undefined) return
      if (++run.resends > MAX_RESENDS && run.own.surface(agent)!.info().status === "streaming") return end(agent, { code: "agent.unreadable", message: "It sent changes that this page cannot read." })
      for (const event of present(agent)) write(run, event)
    },
    fault(agent: AgentId, kind: AgentFault) { runs.get(agent)?.faults.add(kind) },
    /** The agent's own copy, for a test that compares it with the page. */
    truth: (agent: AgentId) => runs.get(agent)?.own.surface(agent),
    agents: () => agentIds.filter(agent => runs.has(agent)),
  }
}
export type Workspace = ReturnType<typeof createWorkspace>
