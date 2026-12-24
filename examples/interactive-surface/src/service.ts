// The service that does the real work: it checks each request, runs it at most once, and answers with an event.
// The interface comes from an agent, so nothing in a request proves that the person may do this. A real service
// also checks who asks.
import type { ActionOutcome, ActionRequest, ProtocolEvent } from "@phil8-li/open-genui-protocol/surface"

export type Offer = { id: string; total: string; revision: number; epoch: string }
type Entry = { surfaceId: string; outcome?: ActionOutcome }
type Args = Record<string, unknown>

const MAX_ENTRIES = 5_000
const FULL: ActionOutcome = { status: "rejected", message: "The service takes no new requests now. Nothing was done." }
const text = (value: unknown, max: number) => typeof value === "string" && value.trim() !== "" && value.length <= max
const optional = (value: unknown, max: number) => value === null || (typeof value === "string" && value.length <= max)

/** Every name that this service knows, the surface that it belongs to, its check and its answer. */
const actions: Record<string, { surface: string; valid: (args: Args) => boolean; done: (args: Args) => string }> = {
  "trip.book": {
    surface: "travel",
    valid: a => text(a.traveler, 80) && text(a.hotel, 40) && /^\d{4}-\d\d-\d\d$/.test(String(a.date)) && typeof a.quiet === "boolean" && optional(a.note, 200),
    done: a => `Booked for ${a.traveler}, ${a.total}`,
  },
  "budget.approve": { surface: "approval", valid: a => optional(a.reason, 200), done: a => `Approved ${a.total}` },
  "budget.decline": { surface: "approval", valid: a => optional(a.reason, 200), done: a => `Declined ${a.total}` },
}

export function createService(options: {
  offer: (surfaceId: string) => Offer | undefined
  answer: (event: ProtocolEvent) => void
  /** Runs once for each accepted request, before the answer. */
  onDone: (surfaceId: string, message: string) => void
  later: (ms: number, run: () => void) => void
}) {
  const ledger = new Map<string, Entry>()
  const closed = new Map<string, string>()
  const effects: { id: string; name: string; args: Args }[] = []
  let mode: "normal" | "slow" | "silent" = "normal"

  function answer(id: string, entry: Entry) {
    if (entry.outcome) options.answer({ v: 2, type: "surface.action", data: { surfaceId: entry.surfaceId, actionId: id, ...entry.outcome } })
  }

  /** The reason why this request cannot run, in words for the person. */
  function refusal({ surfaceId, epoch, revision, name, args }: ActionRequest): string | undefined {
    const action = Object.hasOwn(actions, name) ? actions[name] : undefined
    if (action?.surface !== surfaceId) return "This service does not know that request."
    if (!action.valid(args)) return "Something in the form is missing or too long. Check it and send it again."
    if (closed.has(surfaceId)) return `This is already settled: ${closed.get(surfaceId)}.`
    const offer = options.offer(surfaceId)
    if (!offer || offer.epoch !== epoch) return "This offer is from an earlier run. Check the new one and send it again."
    if (args.offer !== offer.id || args.total !== offer.total || revision < offer.revision) {
      // It names the old price, because the next change would make the new one wrong.
      return `The price is no longer ${text(args.total, 20) ? args.total : "the same"}. It changed before your answer arrived. Check it and send it again.`
    }
    return undefined
  }

  return {
    effects: effects as readonly { id: string; name: string; args: Args }[],
    setMode(next: typeof mode) { mode = next },
    /** The result that closed the offer of this surface. */
    settled: (surfaceId: string) => closed.get(surfaceId),
    /** Takes a request and returns at once. The answer is an event. The same id never runs again: it gets the first answer again. */
    act(request: ActionRequest) {
      const known = ledger.get(request.id)
      if (known) return answer(request.id, known)
      // Never forget an id to make room: a forgotten one could run twice.
      if (ledger.size >= MAX_ENTRIES) return answer(request.id, { surfaceId: request.surfaceId, outcome: FULL })
      const entry: Entry = { surfaceId: request.surfaceId }
      ledger.set(request.id, entry)
      const reason = refusal(request)
      if (reason) {
        entry.outcome = { status: "rejected", message: reason }
        return answer(request.id, entry)
      }
      const message = actions[request.name].done(request.args)
      effects.push({ id: request.id, name: request.name, args: request.args })
      closed.set(request.surfaceId, message)
      if (mode === "silent") return
      options.later(mode === "slow" ? 6_000 : 500, () => {
        entry.outcome = { status: "succeeded", message }
        answer(request.id, entry)
        options.onDone(request.surfaceId, message)
      })
    },
    /** For a page that lost the answer: what happened to this id? */
    outcome(id: string): ActionOutcome | "running" | "not seen" {
      const entry = ledger.get(id)
      return entry ? entry.outcome ?? "running" : ledger.size >= MAX_ENTRIES ? FULL : "not seen"
    },
  }
}
