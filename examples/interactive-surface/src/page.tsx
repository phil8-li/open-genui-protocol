// The page: a strip with the agents, one card for each interface, and one place that speaks.
import { StrictMode, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { createRoot } from "react-dom/client"
import { createRetry } from "@phil8-li/open-resumable-chat-stream"
import { Button } from "@phil8-li/open-design-system/react/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@phil8-li/open-design-system/react/collapsible"
import { TaskSurface, useTask } from "@phil8-li/open-design-system/react/task"
import { Surface, useSurface } from "@phil8-li/open-genui-protocol/react"
import { Illustration, type IllustrationName } from "@phil8-li/open-illustration/react"
import { agentIds, scripts, type AgentId } from "./agents.ts"
import { components, HostContext, Icon } from "./components.tsx"
import { createHost, type Host } from "./host.ts"
import { httpApi, post } from "./http.ts"

/** `build.mjs` chooses the two scenes by meaning. */
declare const EMPTY_SCENE: IllustrationName, PROBLEM_SCENE: IllustrationName

/** What only the screen knows. */
type Screen = { focus?: string; selection?: [number, number]; scroll: Record<string, number>; page: number }
const scrolls = () => document.querySelectorAll<HTMLElement>("[data-scroll]")
function capture(): Screen {
  const active = document.activeElement as HTMLInputElement | null
  let selection: [number, number] | undefined
  if (active?.matches("input, textarea") && active.selectionStart != null) selection = [active.selectionStart, active.selectionEnd!]
  return { focus: active?.dataset.control, selection, scroll: Object.fromEntries([...scrolls()].map(part => [part.dataset.scroll!, part.scrollTop])), page: scrollY }
}
function putBack({ focus, selection, scroll, page }: Screen) {
  for (const part of scrolls()) part.scrollTop = scroll[part.dataset.scroll!] ?? 0
  const control = focus ? document.querySelector<HTMLInputElement>(`[data-control="${CSS.escape(focus)}"]`) : null
  control?.focus({ preventScroll: true })
  if (selection) control?.setSelectionRange?.(...selection)
  scrollTo(0, page)
}

/** Work on events in one frame, for all agents together. A count does not do: an event can take ten microseconds or a whole millisecond. */
const FRAME_MS = 6
let began = 0
function pace() {
  if (performance.now() - began < FRAME_MS) return undefined
  return new Promise<void>(resolve => {
    const go = () => { cancelAnimationFrame(frame); clearTimeout(timer); began = performance.now(); resolve() }
    const frame = requestAnimationFrame(go), timer = setTimeout(go, 100) // a hidden page has no frames
  })
}
/** A browser that blocks storage throws when the page only names it. The host catches that. */
const storage = { getItem: (key: string) => sessionStorage.getItem(key), setItem: (key: string, value: string) => sessionStorage.setItem(key, value) }
const host = createHost({ api: httpApi, storage, retry: createRetry({ baseDelayMs: 300, maxDelayMs: 5_000 }), pace, capture })
for (const type of ["focusin", "scroll", "selectionchange"]) document.addEventListener(type, host.saveSoon, true)
addEventListener("pagehide", host.save)

const LABELS = { stop: "Cancel", cancelled: "Cancelled", streaming: "Working", loading: "Starting", updating: "Working", retry: "Start again", failed: "Stopped with a problem" }

function Agent({ host, agent }: { host: Host; agent: AgentId }) {
  const { name } = scripts[agent], start = () => void host.start(agent).catch(() => {})
  return (
    <li>
      <TaskSurface className="agent" task={useTask(host.tasks, agent)} label={name} labels={LABELS} placeholder={name} onCancel={() => host.cancel(agent)} onRetry={start}>{name}</TaskSurface>
    </li>
  )
}

function Card({ host, agent }: { host: Host; agent: AgentId }) {
  const info = useSurface(host.session, agent), { phase } = useTask(host.tasks, agent)
  if (!info && phase === "idle") return null
  return (
    <section className="card" data-surface={agent} aria-label={scripts[agent].name}>
      {info ? <Surface session={host.session} surfaceId={agent} components={components} renderAlert={() => null /* the strip of agents says it, in words for people */} /> : phase === "failed" ? (
        <div className="scene">
          <Illustration name={PROBLEM_SCENE} delivery="mask" variantBase="variants" targetWidth={160} />
          <h2>Nothing to show from {scripts[agent].name}</h2>
          <p className="quiet">It sent something that this page cannot read. Start it again, or go on with the others.</p>
          <Button variant="secondary" onClick={() => void host.start(agent).catch(() => {})}>Start {scripts[agent].name} again</Button>
        </div>
      ) : <p className="quiet">{phase === "cancelled" ? "Cancelled before it sent anything." : "Waiting for the first content."}</p>}
    </section>
  )
}

const FAILURES: [label: string, body: object][] = [
  ["Cut the connection", { kind: "cut" }], ["Lose the next answer", { kind: "lose-answer" }], ["Answer slowly", { kind: "slow" }], ["Never answer", { kind: "silent" }], ["Answer normally", { kind: "normal" }],
  ["Flood from Cost watcher", { kind: "flood", agent: "costs" }], ["Repeat an event", { kind: "twice", agent: "costs" }], ["Delay an event", { kind: "late", agent: "costs" }], ["Break Cost watcher", { kind: "broken", agent: "costs" }],
]

function Page({ host }: { host: Host }) {
  const { connection, saved, message } = useSyncExternalStore(host.subscribe, host.status)
  const ids = useSyncExternalStore(host.tasks.subscribeIds, host.tasks.ids), [failed, setFailed] = useState(false)
  const agents = agentIds.filter(agent => ids.includes(agent)), restored = useRef(false)
  useEffect(() => {
    if (!restored.current && host.screen) putBack(host.screen as Screen)
    restored.current = true
  }, [host])
  // The button goes away with the first agent. Then the focus goes to the list of agents.
  const list = useRef<HTMLUListElement>(null), started = useRef(false)
  useEffect(() => {
    if (agents.length && started.current) { started.current = false; list.current?.focus({ preventScroll: true }) }
  }, [agents.length])
  const start = () => { started.current = true; setFailed(false); host.startAll().catch(() => setFailed(true)) }
  return (
    <main>
      <header>
        <h1>Trip plan</h1>
        <p className="connection" data-connection={connection}>
          <Icon href={connection === "lost" ? "#icon-wifi-off" : connection === "open" ? "#icon-circle-check" : "#icon-loader-circle"} />
          {connection === "lost" ? "Reconnecting. Your input is kept" : connection === "open" ? "Connected" : "Connecting"}
        </p>
      </header>
      {!saved && <p className="notice" data-tone="warning"><Icon href="#icon-triangle-alert" />Your input cannot be saved in this browser. A reload loses it.</p>}
      {agents.length === 0 ? (
        <div className="scene card">
          <Illustration name={EMPTY_SCENE} delivery="mask" variantBase="variants" />
          <h2>No plan yet</h2>
          <p className="quiet">Four agents prepare a booking, a cost estimate, an approval and the way to the hotel. You can work while they do.</p>
          <Button onClick={start}>Start the agents</Button>
          {failed && <p className="problem" role="alert">The agents did not start. Check the connection and try again.</p>}
        </div>
      ) : (
        <>
          <ul className="agents" aria-label="Agents" tabIndex={-1} ref={list}>{agents.map(agent => <Agent key={agent} host={host} agent={agent} />)}</ul>
          <div className="cards">{agents.map(agent => <Card key={agent} host={host} agent={agent} />)}</div>
        </>
      )}
      <p className="sr-only" role="status" data-said={message.count}>{message.text}</p>
      {agents.length > 0 && (
        <Collapsible className="failures">
          <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="disclose"><Icon href="#icon-chevron-right" />Test a failure</Button></CollapsibleTrigger>
          <CollapsibleContent className="row">{FAILURES.map(([label, body]) => <Button key={label} variant="outline" size="sm" onClick={() => void post("fault", body).catch(() => {})}>{label}</Button>)}</CollapsibleContent>
        </Collapsible>
      )}
    </main>
  )
}

createRoot(document.getElementById("root")!).render(<StrictMode><HostContext value={host}><Page host={host} /></HostContext></StrictMode>)
