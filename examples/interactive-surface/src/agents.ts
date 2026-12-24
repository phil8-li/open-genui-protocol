// What the four agents say. Each one has a first interface and a next change. A real agent would be a model or a job.
// All content is invented. The same seed gives the same events.
import type { SurfaceOp, SurfaceView, WireNode, WireRoot } from "@phil8-li/open-genui-protocol/surface"

export type Script = {
  name: string
  /** Milliseconds between two changes. */
  every: number
  /** The number of changes until the agent is done. */
  last: number
  first: (rows: number) => WireRoot
  /** The next change. `view` is the agent's own copy of its interface. */
  next: (step: number, random: () => number, view: SurfaceView) => SurfaceOp[]
}

export const usd = (value: number) => `$${value.toLocaleString("en-US")}`
const pick = <T,>(random: () => number, list: readonly T[]) => list[Math.floor(random() * list.length)]
const read = <T,>(view: SurfaceView, path: string) => view.getData(path) as T
const field = (id: string, label: string, more: object = {}): WireNode => ({ id, type: "field", label, ...more })

/** A new price is a new offer. The service refuses an answer to an old one. */
function newOffer(view: SurfaceView, total: number): SurfaceOp {
  const number = Number(read<string>(view, "/offer/id").split("-")[1]) + 1
  return { op: "data", path: "/offer", value: { id: `offer-${number}`, total: usd(total) } }
}

const HOTELS = ["Harbor House", "Garden Court", "Station Hotel", "The Lantern", "Hill View", "Old Mill"].map(label => ({
  value: label.toLowerCase().replaceAll(" ", "-"), label,
}))
const ADVICE = "Your meeting is near the harbor. I am looking for rooms within a short walk. Prices change while I look.".split(" ")
const DATES = ["2027-03-08", "2027-03-09", "2027-03-10"]

const travel: Script = {
  name: "Trip planner",
  every: 900,
  last: 48,
  first: () => ({
    data: { offer: { id: "offer-1", total: "$1,240" } },
    children: [
      { id: "title", type: "heading", level: 2, text: "Book the trip" },
      { id: "advice", type: "text", text: ADVICE.slice(0, 6).join(" ") },
      field("name", "Traveler", { required: true, maxLength: 80, placeholder: "Full name" }),
      { id: "stay", type: "group", layout: "grid", columns: 2, children: [
        field("hotel", "Hotel", { required: true, options: HOTELS.slice(0, 2) }),
        field("date", "Arrival", { kind: "date", required: true, value: DATES[0] }),
      ] },
      { id: "more", type: "disclosure", label: "More options", children: [
        { id: "quiet", type: "checkbox", label: "Ask for a quiet room", checked: false },
        field("note", "Note for the hotel", { kind: "multiline", value: "", maxLength: 200 }),
      ] },
      { id: "total", type: "text", text: { $bind: "/offer/total" }, description: "Total for two nights" },
      { id: "book", type: "button", text: "Book the trip", tone: "primary", liveAction: true, action: { name: "trip.book", args: {
        offer: { $bind: "/offer/id" }, total: { $bind: "/offer/total" }, traveler: { $input: "name" },
        hotel: { $input: "hotel" }, date: { $input: "date" }, quiet: { $input: "quiet" }, note: { $input: "note" },
      } } },
    ],
  }),
  next(step, random, view) {
    if (step + 5 < ADVICE.length) return [{ op: "append", nodeId: "advice", text: ` ${ADVICE[step + 5]}` }, ...travelChange(step, random, view)]
    return travelChange(step, random, view)
  },
}

function travelChange(step: number, random: () => number, view: SurfaceView): SurfaceOp[] {
  const offered = (view.getNode("hotel")?.props.options as typeof HOTELS | undefined) ?? []
  if (step % 3 === 0 && offered.length < HOTELS.length) return [{ op: "set", nodeId: "hotel", props: { options: HOTELS.slice(0, offered.length + 1) } }]
  if (step % 8 === 5) return [newOffer(view, 1180 + 10 * Math.floor(random() * 12))]
  if (step % 8 === 7) return [{ op: "set", nodeId: "hotel", props: { value: pick(random, offered).value } }]
  if (step % 16 === 9) return [{ op: "set", nodeId: "date", props: { value: pick(random, DATES) } }]
  if (step % 16 === 12) return [{ op: "move", nodeId: "date", parentId: "stay", index: random() < 0.5 ? 0 : 1 }]
  return [{ op: "set", nodeId: "total", props: { description: `Total for two nights. Price check ${step}` } }]
}

const COSTS: [id: string, label: string, cost: number][] = [
  ["flights", "Flights", 420], ["hotel", "Hotel, two nights", 510], ["train", "Local trains", 36], ["meals", "Meals", 180], ["venue", "Meeting room", 94],
]
const row = (id: string, item: string): WireNode => ({ id: `row-${id}`, type: "row", cells: { item, cost: { $bind: `/shown/${id}` } } })
const sum = (cost: Record<string, number>) => Object.values(cost).reduce((total, value) => total + value, 0)

const costs: Script = {
  name: "Cost watcher",
  every: 320,
  last: 400,
  first(rows) {
    const extra = Array.from({ length: Math.max(0, rows - COSTS.length) }, (_, i): [string, string, number] => [`line-${i + 1}`, `Cost line ${i + 1}`, 5 + i % 40])
    const all = [...COSTS, ...extra], cost = Object.fromEntries(all.map(([id, , value]) => [id, value]))
    return {
      data: { cost, shown: Object.fromEntries(all.map(([id, , value]) => [id, usd(value)])), sum: usd(sum(cost)), bars: bars(cost) },
      children: [
        { id: "title", type: "heading", level: 2, text: "Cost estimate" },
        { id: "sum", type: "text", text: { $bind: "/sum" }, description: "Expected total" },
        { id: "chart", type: "chart", label: "Cost by part", points: COSTS.map(([, label]) => label), series: { $bind: "/bars" } },
        { id: "box", type: "group", scroll: true, title: "All cost lines", children: [
          { id: "table", type: "table", label: "Cost lines", columns: [{ key: "item", label: "Item" }, { key: "cost", label: "Cost", align: "end" }],
            children: all.map(([id, label]) => row(id, label)) },
        ] },
      ],
    }
  },
  next(step, random, view) {
    const kind = random(), ids = view.getChildIds("table")
    if (kind < 0.08) return [{ op: "move", nodeId: pick(random, ids), parentId: "table", index: Math.floor(random() * ids.length) }]
    if (kind < 0.16) return [
      { op: "data", path: `/shown/tip-${step}`, value: usd(step) },
      { op: "insert", parentId: "table", index: Math.floor(random() * ids.length), node: row(`tip-${step}`, `Small expense ${step}`) },
    ]
    const tip = ids.find(id => id.startsWith("row-tip-"))
    if (kind < 0.24 && tip) return [{ op: "remove", nodeId: tip }, { op: "data", path: `/shown/${tip.slice(4)}` }]
    const [id, , base] = pick(random, COSTS), cost = { ...read<Record<string, number>>(view, "/cost"), [id]: Math.round(base * (0.85 + random() * 0.3)) }
    return [
      { op: "data", path: `/cost/${id}`, value: cost[id] }, { op: "data", path: `/shown/${id}`, value: usd(cost[id]) },
      { op: "data", path: "/sum", value: usd(sum(cost)) }, { op: "data", path: "/bars", value: bars(cost) },
    ]
  },
}
const bars = (cost: Record<string, number>) => [{ name: "USD", values: COSTS.map(([id]) => cost[id]) }]

const approval: Script = {
  name: "Approval desk",
  every: 5200,
  last: 6,
  first: () => ({
    data: { offer: { id: "offer-1", total: "$1,240" } },
    children: [
      { id: "title", type: "heading", level: 2, text: "Approve the budget" },
      { id: "amount", type: "text", text: { $bind: "/offer/total" }, description: "Requested for the trip" },
      field("reason", "Comment for the team", { value: "", maxLength: 200 }),
      { id: "answer", type: "group", layout: "row", children: [
        ...([["approve", "Approve", "primary"], ["decline", "Decline", "neutral"]] as const).map(([id, text, tone]): WireNode => ({
          id, type: "button", text, tone, liveAction: true,
          action: { name: `budget.${id}`, args: { offer: { $bind: "/offer/id" }, total: { $bind: "/offer/total" }, reason: { $input: "reason" } } },
        })),
      ] },
    ],
  }),
  next: (step, random, view) => step % 2
    ? [newOffer(view, 1180 + 10 * Math.floor(random() * 12))]
    : [{ op: "set", nodeId: "amount", props: { description: `Requested for the trip, version ${step}` } }],
}

const route: Script = {
  name: "Route guide",
  every: 1500,
  last: 2,
  first: () => ({
    children: [
      { id: "title", type: "heading", level: 2, text: "Way to the hotel" },
      { id: "map", type: "map", label: "Map", stops: ["Airport", "Central"], fallback: "Airport to Central: take the red line, 25 minutes." },
    ],
  }),
  next: () => [{ op: "set", nodeId: "map", props: {
    stops: ["Airport", "Central", "Harbor"], fallback: "Airport to Central: take the red line, 25 minutes. Then walk 6 minutes along the harbor.",
  } }],
}

export const scripts = { travel, approval, costs, route }
export type AgentId = keyof typeof scripts
export const agentIds = Object.keys(scripts) as AgentId[]
