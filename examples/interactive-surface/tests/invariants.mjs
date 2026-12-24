// One seeded schedule: random agents, a random person, random faults. Then the questions that must always have the same answer.
import { isDeepStrictEqual } from "node:util"
import { createSurfaceSession } from "@phil8-li/open-genui-protocol/surface"
import { createWorld, seeded } from "./harness.mjs"

const NAMES = ["Ana Silva", "Noor Haddad", "李雷", "Zoë O’Neil 👩🏽‍🚀", "Bo"]
const INPUTS = { travel: ["name", "hotel", "date", "quiet", "note", "more"], approval: ["reason"] }
const BUTTONS = [["travel", "book"], ["approval", "approve"], ["approval", "decline"]]

export const invariants = {
  "input-kept": "What the person typed, chose and opened stays",
  "conflict-shown": "A different proposal of the agent is shown, and nothing is replaced",
  "ran-once": "The service runs each accepted request once, only after a press, and one for each offer",
  "answer-known": "Each request shows the answer of the service, or that there is none yet",
  "old-offer-refused": "An answer to an old offer is refused with a reason",
  "values-checked": "The service refuses values that skipped the check of the page",
  "words-shown": "The page shows the text version of a component that it does not have",
  "reason-shown": "The page shows the reason of the last refusal",
  "tree-equal": "The tree equals the state of the agent and a fresh session",
  "strip-true": "The strip shows the state that the agent has",
  "sibling-current": "A failed, flooding or cancelled agent does not hold back the others",
  "no-crash": "Nothing throws outside of a handler",
}
const equal = (a, b) => isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)))
const escaped = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#x27;")
const nodes = view => {
  const list = [], walk = id => { for (const child of view.getChildIds(id)) { list.push([id, view.getNode(child)]); walk(child) } }
  walk(view.id)
  return list
}

/** Returns the count of each check. `fail(invariant, text)` is called for each problem. */
export async function runSchedule(seed, { steps = 40, render, faults = true } = {}) {
  const random = seeded(seed ^ 0x9e3779b9), pick = list => list[Math.floor(random() * list.length)]
  const counts = Object.fromEntries(Object.keys(invariants).map(name => [name, 0])), problems = [], seen = {}
  const check = (name, ok, text) => { counts[name]++; if (!ok) problems.push({ name, seed, text }) }
  const world = createWorld({ seed }), { workspace, net } = world
  const pressed = new Map() // action id -> what the person saw
  const refused = new Set()

  // Look at the offer at the moment a request arrives.
  const act = workspace.service.act
  workspace.service.act = request => {
    const offer = workspace.truth(request.surfaceId)?.getData("/offer")
    const old = request.args.offer !== offer?.id || request.args.total !== offer?.total
    const before = workspace.service.effects.length, known = workspace.service.outcome(request.id) !== "not seen"
    act(request)
    if (known) return check("ran-once", workspace.service.effects.length === before, `a repeated ${request.id} ran again`)
    if (!old) return
    const outcome = workspace.service.outcome(request.id)
    check("old-offer-refused", outcome.status === "rejected" && outcome.message.length > 20 && workspace.service.effects.length === before, `an old offer gave ${JSON.stringify(outcome)}`)
    refused.add(request.id)
  }

  // Each page has its person. `mine` is what this person sees in each control, and `base` the last proposal they know.
  // `saved` is `mine` at the last write to the storage: all that a page can know after a crash.
  const people = new Map()
  function join(page, mine = new Map()) {
    const person = { mine, saved: structuredClone(mine) }, { storage } = page, write = storage.set.bind(storage)
    storage.set = (key, value) => { person.saved = structuredClone(person.mine); return write(key, value) }
    people.set(page, person)
    return page
  }
  const view = (page, surface) => page.host.session.surface(surface)
  join(world.open())
  await world.settle()
  await [...world.pages][0].host.startAll()
  await world.settle()

  // A proposal without an open conflict is one that the person saw, or that is equal to their value.
  const proposed = ({ props }) => props.value ?? props.checked ?? props.open ?? null
  function edit(page) {
    const surface = pick(Object.keys(INPUTS)), node = pick(INPUTS[surface]), shown = view(page, surface)?.getNode(node)
    if (!shown?.input) return
    const value = { quiet: () => !shown.input.value, more: () => !shown.input.value, hotel: () => pick(shown.props.options).value,
      date: () => pick(["2027-03-08", "2027-03-11", "2027-04-01"]) }[node]?.() ?? pick(NAMES).slice(0, 1 + Math.floor(random() * 20))
    if (!view(page, surface).setInput(node, value)) return
    const mine = people.get(page).mine, key = `${surface}/${node}`, old = mine.get(key)
    mine.set(key, { value, base: shown.input.conflict ? old.base : proposed(shown) })
  }
  function decide(page) {
    for (const surface of Object.keys(INPUTS)) for (const { nodeId, conflict } of view(page, surface)?.inputs() ?? []) {
      if (!conflict || random() < 0.5) continue
      const mine = people.get(page).mine, key = `${surface}/${nodeId}`, keep = random() < 0.5 ? "mine" : "theirs"
      if (!view(page, surface).resolveConflict(nodeId, keep)) problems.push({ name: "conflict-shown", seed, text: `${key} cannot be decided` })
      if (keep === "theirs") mine.delete(key)
      else mine.set(key, { ...mine.get(key), base: conflict.value })
    }
  }
  function press(page) {
    const [surface, button] = pick(BUTTONS), shown = view(page, surface)
    if (surface === "travel" && random() < 0.7) for (const [node, value] of [["name", "Ana Silva"], ["hotel", "garden-court"]]) {
      if (shown?.getNode(node)?.input?.source !== "user" && shown?.setInput(node, value)) people.get(page).mine.set(`travel/${node}`, { value, base: proposed(shown.getNode(node)) })
    }
    for (let i = random() < 0.4 ? 2 : 1; i > 0; i--) {
      const result = shown?.act(button)
      if (result?.ok) pressed.set(result.action.id, result.action)
    }
  }
  async function reload(page, crash) {
    const { mine } = people.get(page)
    const other = random() < 0.2 // a copied tab: two pages with one session
    if (other && world.pages.size < 2) {
      page.host.save()
      join(world.open(new Map(page.storage)), structuredClone(mine))
    } else {
      // Most crashes come after the pause between two writes. A sudden one can lose the last values, and nothing else.
      const sudden = crash && random() < 0.3
      if (crash && !sudden) await new Promise(resolve => setTimeout(resolve, 3))
      const { saved } = people.get(page)
      people.delete(page)
      join(world.open(new Map(world.close(page, { save: !crash }))), sudden ? saved : mine)
    }
    if (random() < 0.5) await world.settle()
  }

  /** Another program sends the right offer with wrong values, so only the service can stop it. */
  function forge() {
    const [surface, name, wrong] = pick([["travel", "trip.book", { traveler: "" }], ["travel", "trip.book", { date: "soon" }], ["approval", "budget.approve", { reason: "x".repeat(201) }], ["approval", "budget.pay", {}]])
    const truth = workspace.truth(surface), { epoch, revision } = truth.info(), offer = truth.getData("/offer"), id = `forged-${Math.floor(random() * 1e9)}`
    const good = surface === "travel" ? { traveler: "Bo", hotel: "garden-court", date: "2027-03-08", quiet: false, note: "" } : { reason: "" }
    const before = workspace.service.effects.length
    workspace.service.act({ id, surfaceId: surface, epoch, revision, nodeId: "book", attempt: 1, name, args: { offer: offer.id, total: offer.total, ...good, ...wrong } })
    check("values-checked", workspace.service.outcome(id).status === "rejected" && workspace.service.effects.length === before, `${name} ran with ${JSON.stringify(wrong)}`)
  }

  const acts = [
    [10, () => { for (let i = Math.ceil(random() * 6); i > 0; i--) workspace.step(pick(world.agentIds)) }],
    [7, page => edit(page)], [4, page => press(page)], [2, page => decide(page)],
    [2, page => reload(page, random() < 0.3)],
    [0.5, forge], [2, () => world.settle()], [2, () => world.advance(Math.floor(random() * 1_500))],
    ...(faults ? [
      [3, () => { for (const link of world.links) random() < 0.5 ? link.cut() : link.cutAfter = Math.floor(random() * 3_000) }],
      [2, () => { net.offline = !net.offline }],
      [1, () => { net.loseAnswers++ }], [1, () => { net.loseRequests++ }], [1, () => { net.doubleRequests++ }],
      [3, () => workspace.fault(pick(world.agentIds), pick(["twice", "late", "invalid"]))],
      [0.3, () => { workspace.fault("costs", "flood"); for (let i = 0; i < 40; i++) workspace.step("costs") }],
      [0.4, async () => {
        const agent = pick(["costs", "route"])
        workspace.fault(agent, "broken")
        for (let i = 0; i < 8; i++) { workspace.step(agent); await world.advance(1_100) }
      }],
      [0.3, page => page.host.cancel(pick(world.agentIds))],
      // Most often one that ended, because a start changes nothing for an agent that runs.
      [1, async page => {
        const ended = world.agentIds.filter(agent => workspace.resolve(agent).ended !== undefined)
        if (!net.offline) await page.host.start(pick(ended.length ? ended : world.agentIds))
      }],
      [0.3, () => { workspace.service.setMode("silent"); seen.silent = true }],
    ] : []),
  ]
  const total = acts.reduce((sum, [weight]) => sum + weight, 0)
  for (let i = 0; i < steps; i++) {
    let at = random() * total
    const [, run] = acts.find(([weight]) => (at -= weight) < 0) ?? acts[0]
    await run(pick([...world.pages]))
    if (random() < 0.4) await world.settle()
  }

  // The faults stop. A late event leaves with the next one of its agent.
  net.offline = false
  net.loseAnswers = net.loseRequests = net.doubleRequests = 0
  await world.settle()
  for (let i = 0; i < 3; i++) for (const agent of world.agentIds) workspace.step(agent)
  await world.advance(12_000)
  await world.advance(12_000)

  for (const page of world.pages) {
    const { session, tasks } = page.host
    for (const agent of world.agentIds) {
      const mine = view(page, agent), truth = workspace.truth(agent)
      const present = mine && equal(mine.snapshot(), truth.snapshot()) && mine.info().revision === truth.info().revision && mine.info().status === truth.info().status
      check("tree-equal", present, `${agent} is at ${mine?.info().revision} ${mine?.info().waiting}, the agent at ${truth.info().revision}, stream ${workspace.resolve(agent).ended}, task ${tasks.get(agent)?.phase}`)
      check("sibling-current", present || !mine, `${agent} is behind`)
      const phase = { completed: "done", cancelled: "cancelled", failed: "failed" }[workspace.resolve(agent).ended ?? (truth.info().status === "completed" ? "completed" : "")] ?? "streaming"
      check("strip-true", tasks.get(agent)?.phase === phase, `${agent} shows ${tasks.get(agent)?.phase}, the agent is ${phase}`)
      if (!mine) continue
      // The same state in a new session, with the same input, gives the same nodes.
      const fresh = createSurfaceSession(), at = { surfaceId: agent, epoch: truth.info().epoch, revision: truth.info().revision }
      fresh.receive({ v: 2, type: "surface.started", data: { ...at, root: truth.snapshot() } })
      const plain = list => list.map(([parent, { input, action, ...node }]) => [parent, node])
      check("tree-equal", equal(plain(nodes(mine)), plain(nodes(fresh.surface(agent)))), `${agent} draws other nodes than a fresh session`)
      if (render) {
        const copy = createSurfaceSession({ onAction() {}, resend: "same-id" })
        copy.restore(session.checkpoint())
        const html = render(page.host, agent)
        check("tree-equal", html === render({ session: copy, lastAction: page.host.lastAction }, agent), `${agent} has other markup than a fresh render`)
        for (const { nodeId, conflict } of mine.inputs()) {
          const { props } = mine.getNode(nodeId)
          check("conflict-shown", html.includes(escaped(`Two values for ${props.label}`)) === Boolean(conflict), `${agent}/${nodeId} ${conflict ? "does not show its two values" : "asks about one value"}`)
        }
        for (const [, { degraded, props }] of nodes(mine)) if (degraded) check("words-shown", html.includes(escaped(props.text)), `${agent} does not show: ${props.text}`)
      }
    }
    for (const [key, { value, base }] of people.get(page).mine) {
      const [surface, node] = key.split("/"), input = view(page, surface)?.getNode(node)?.input
      const proposal = workspace.truth(surface).getNode(node)?.input?.value ?? null
      // After an accepted request the agent may write the control again: the value is delivered.
      const delivered = [...pressed.values()].some(action => action.surfaceId === surface && workspace.service.outcome(action.id).status === "succeeded" && Object.values(action.args).includes(value))
      if (delivered && input?.value === proposal) continue
      check("input-kept", input?.value === value, `${key} was ${JSON.stringify(value)} and is ${JSON.stringify(input?.value)} (${input?.source})`)
      if (proposal === value || proposal === null) continue
      check("conflict-shown", proposal === base || input?.conflict?.value === proposal, `${key} hides the proposal ${JSON.stringify(proposal)}, base ${JSON.stringify(base)}`)
    }
    for (const { id, surfaceId, nodeId, status, message } of session.actions()) {
      const outcome = workspace.service.outcome(id)
      const ok = typeof outcome === "object" ? outcome.status === status && outcome.message === message
        : status === "unknown" && (outcome === "not seen" || seen.silent)
      if (render && status === "rejected" && page.host.lastAction(surfaceId, nodeId)?.id === id) check("reason-shown", render(page.host, surfaceId).includes(message), `${surfaceId}/${nodeId} does not show: ${message}`)
      check("answer-known", ok, `${surfaceId}/${nodeId} shows ${status}, the service says ${JSON.stringify(outcome)}`)
    }
  }
  const ids = workspace.service.effects.map(effect => effect.id)
  check("ran-once", new Set(ids).size === ids.length, "an id ran twice")
  const closed = workspace.service.effects.map(({ name }) => name.split(".")[0])
  check("ran-once", new Set(closed).size === closed.length, `one offer was settled twice: ${workspace.service.effects.map(({ name }) => name)}`)
  for (const { id, args } of workspace.service.effects) check("ran-once", pressed.has(id) && equal(pressed.get(id).args, args), `${id} ran without a press, or with other values`)
  world.dispose()
  return { counts, problems, effects: ids.length, refused: refused.size }
}
