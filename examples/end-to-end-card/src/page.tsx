import { useEffect, useMemo, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import type { ProposalPart } from "@phil8-li/open-design-system/react/proposal-block"
import { compilePlainTable, PLAIN_TABLE_LIMITS, type PlainTableResult } from "@phil8-li/open-genui-protocol/compile"
import { ComparableTableCard } from "@phil8-li/open-genui-protocol/react"
import { createSurfaceSession, type ActionOutcome, type ActionRequest, type ProtocolEvent } from "@phil8-li/open-genui-protocol/surface"
import { installGenUITheme } from "@phil8-li/open-genui-protocol/theme"
import { MALFORMED_JSON, READING_JSON, TRANSIT_MARKDOWN, makeOversizeMarkdown } from "./answers.mjs"
import { createEventFeed } from "./feed.mjs"
import { PlanProposal } from "./proposal.tsx"

type ScenarioId = "markdown-replay" | "json-table" | "oversize" | "malformed-json"

type ServiceLogEntry = Readonly<{
  id: string
  name: string
  executions: number
}>

const READING_PARTS: readonly ProposalPart[] = [
  { kind: "text", text: "Append four architecture and design references to the Reading list." },
  {
    kind: "table",
    columns: ["Title", "Pages", "Hours"],
    rows: READING_JSON.map((row) => [row.Title, String(row.Pages), row.Hours]),
  },
]

function makePlanStartEvents(): readonly ProtocolEvent[] {
  return [
    {
      v: 2,
      type: "surface.started",
      data: {
        surfaceId: "plan",
        epoch: "plan-v1",
        revision: 0,
        root: {
          children: [
            { id: "summary", type: "text", text: "Ready to add 4 books (revision 0)" },
            {
              id: "add",
              type: "button",
              text: "Add to reading list",
              action: { name: "add_books", args: { count: 4 }, key: "add-reading-list" },
            },
            {
              id: "undo",
              type: "button",
              text: "Undo",
              action: { name: "undo_books", args: { count: 4 }, key: "undo-reading-list" },
            },
          ],
        },
      },
    },
    {
      v: 2,
      type: "surface.completed",
      data: { surfaceId: "plan", epoch: "plan-v1", revision: 0 },
    },
  ]
}

function syncColorScheme(isDark: boolean): void {
  document.documentElement.classList.toggle("dark", isDark)
  document.documentElement.dataset.theme = isDark ? "dark" : "light"
}

if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
  syncColorScheme(window.matchMedia("(prefers-color-scheme: dark)").matches)
}

function App() {
  const [scenario, setScenario] = useState<ScenarioId>("markdown-replay")
  const [fallbackText, setFallbackText] = useState<string | null>(null)
  const [fallbackReason, setFallbackReason] = useState<string | null>(null)
  const [streamStatus, setStreamStatus] = useState<string>("Streaming transit Markdown...")
  const [replayCounts, setReplayCounts] = useState<{ applied: number; stale: number }>({ applied: 0, stale: 0 })

  const [serviceCalls, setServiceCalls] = useState<number>(0)
  const [serviceById, setServiceById] = useState<readonly ServiceLogEntry[]>([])
  const [lastClickReport, setLastClickReport] = useState<string>("No actions run yet.")
  const [staleReport, setStaleReport] = useState<string>("Not injected yet.")

  const executionMapRef = useRef(new Map<string, { name: string; count: number }>())
  const lastActionIdRef = useRef<string | null>(null)
  const resolvePendingRef = useRef<((outcome: ActionOutcome) => void) | null>(null)

  const [tableSession, setTableSession] = useState(() => createSurfaceSession())

  const planSession = useMemo(
    () =>
      createSurfaceSession({
        onAction(action: ActionRequest): Promise<ActionOutcome> {
          lastActionIdRef.current = action.id
          const prev = executionMapRef.current.get(action.id)
          const nextCount = (prev?.count ?? 0) + 1
          executionMapRef.current.set(action.id, { name: action.name, count: nextCount })
          setServiceCalls((n) => n + 1)
          setServiceById(
            [...executionMapRef.current.entries()].map(([id, entry]) => ({
              id,
              name: entry.name,
              executions: entry.count,
            })),
          )
          return new Promise<ActionOutcome>((resolve) => {
            resolvePendingRef.current = resolve
            window.setTimeout(() => {
              if (resolvePendingRef.current === resolve) {
                resolvePendingRef.current = null
                resolve({
                  status: "succeeded",
                  message:
                    action.name === "undo_books"
                      ? "Reverted Reading list update."
                      : "Added 4 books to Reading list.",
                })
              }
            }, 80)
          })
        },
      }),
    [],
  )

  useEffect(() => {
    const cleanup = installGenUITheme()
    const mq = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null
    const onChange = (e: MediaQueryListEvent) => syncColorScheme(e.matches)
    if (mq) {
      syncColorScheme(mq.matches)
      mq.addEventListener("change", onChange)
    }
    return () => {
      mq?.removeEventListener("change", onChange)
      cleanup()
    }
  }, [])

  // Initialize the plan surface once
  useEffect(() => {
    for (const event of makePlanStartEvents()) {
      planSession.receive(event)
    }
  }, [planSession])

  // Run the selected table scenario
  const runScenario = (next: ScenarioId) => {
    setScenario(next)
    const nextSession = createSurfaceSession()

    let rawInput: string | typeof READING_JSON
    let label: string
    if (next === "markdown-replay") {
      rawInput = TRANSIT_MARKDOWN
      label = "Markdown table with mid-stream disconnect & reconnect replay"
    } else if (next === "json-table") {
      rawInput = READING_JSON
      label = "JSON array of flat objects"
    } else if (next === "oversize") {
      rawInput = makeOversizeMarkdown(PLAIN_TABLE_LIMITS.maxSource)
      label = "Oversize payload (> 256 KiB)"
    } else {
      rawInput = MALFORMED_JSON
      label = "Malformed truncated JSON"
    }

    const compiled: PlainTableResult = compilePlainTable(rawInput, { surfaceId: "card" })
    if (!compiled.ok) {
      setTableSession(nextSession)
      setFallbackReason(`${compiled.reason}: ${compiled.message}`)
      const preview =
        typeof rawInput === "string"
          ? rawInput.length > 800
            ? `${rawInput.slice(0, 800)}\n... (${rawInput.length} characters total)`
            : rawInput
          : JSON.stringify(rawInput, null, 2)
      setFallbackText(preview)
      setReplayCounts({ applied: 0, stale: 0 })
      setStreamStatus(`${label} — refused (${compiled.reason}), showing plain text fallback.`)
      return
    }

    setFallbackText(null)
    setFallbackReason(null)

    let applied = 0
    let stale = 0
    const deliver = (event: ProtocolEvent) => {
      const res = nextSession.receive(event)
      if (res.outcome === "applied") applied += 1
      else if (res.outcome === "stale") stale += 1
    }

    const feed = createEventFeed(compiled.events)
    if (next === "markdown-replay") {
      const cut = feed.connect(0, deliver, { cutAfter: 2 })
      feed.connect(cut.cursor, deliver)
      // Extra full replay to confirm idempotent single-card rendering
      for (const ev of compiled.events) deliver(ev)
      setTableSession(nextSession)
      setReplayCounts({ applied, stale })
      setStreamStatus(`${label} — disconnected after 2 events, reconnected & replayed: ${applied} applied, ${stale} stale.`)
    } else {
      feed.connect(0, deliver)
      setTableSession(nextSession)
      setReplayCounts({ applied, stale })
      setStreamStatus(`${label} — streamed cleanly: ${applied} applied, ${stale} stale.`)
    }
  }

  useEffect(() => {
    runScenario("markdown-replay")
  }, [])

  // Rapid double-click in one task against the real surface view
  const runRapidDoubleClick = () => {
    const view = planSession.surface("plan")
    if (!view) return
    const first = view.act("add")
    const second = view.act("add")
    const secondCode = second.ok ? "ok" : second.code
    setLastClickReport(
      `Click 1: ${first.ok ? `accepted (${first.action.id})` : first.code}; Click 2 in same task: ${secondCode}.`,
    )
  }

  // Advance plan surface to revision 3, then inject late revision 1 + late failure for the succeeded action
  const injectLateStaleResponses = () => {
    const view = planSession.surface("plan")
    if (!view) return
    let rev = view.info().revision
    while (rev < 3) {
      const next = rev + 1
      planSession.receive({
        v: 2,
        type: "surface.updated",
        data: {
          surfaceId: "plan",
          epoch: "plan-v1",
          baseRevision: rev,
          nextRevision: next,
          patch: [{ op: "set", nodeId: "summary", props: { text: `Reading list synced (revision ${next})` } }],
        },
      })
      rev = next
    }

    const lateRev1 = planSession.receive({
      v: 2,
      type: "surface.updated",
      data: {
        surfaceId: "plan",
        epoch: "plan-v1",
        baseRevision: 0,
        nextRevision: 1,
        patch: [{ op: "set", nodeId: "summary", props: { text: "STALE REVISION 1 OVERWRITE" } }],
      },
    })

    const actionId = lastActionIdRef.current
    const lateFail = actionId
      ? planSession.receive({
          v: 2,
          type: "surface.action",
          data: {
            surfaceId: "plan",
            actionId,
            status: "failed",
            message: "STALE LATE FAILURE",
          },
        })
      : { outcome: "ignored" as const }

    setStaleReport(
      `Revision 1 update: ${lateRev1.outcome}; late action failure: ${lateFail.outcome}; live revision: ${view.info().revision}.`,
    )
  }

  const refreshPlan = () => {
    planSession.close("plan")
    for (const event of makePlanStartEvents()) planSession.receive(event)
  }

  return (
    <main>
      <header className="page-header">
        <div>
          <h1>Open GenUI Protocol v0.5 — End-to-End Card</h1>
          <p className="quiet">
            Plain Markdown or JSON compiled into Protocol 2 events, rendered with ComparableTableCard and Open Design System ProposalBlock.
          </p>
        </div>
      </header>

      <section className="panel" aria-labelledby="table-heading">
        <div className="panel-head">
          <h2 id="table-heading">1. Plain Table to Comparable Card</h2>
          <div className="controls" role="group" aria-label="Table scenarios">
            <button
              type="button"
              data-testid="scenario-markdown-replay"
              aria-pressed={scenario === "markdown-replay"}
              onClick={() => runScenario("markdown-replay")}
            >
              Markdown + Disconnect/Replay
            </button>
            <button
              type="button"
              data-testid="scenario-json-table"
              aria-pressed={scenario === "json-table"}
              onClick={() => runScenario("json-table")}
            >
              JSON Reading List
            </button>
            <button
              type="button"
              data-testid="scenario-oversize"
              aria-pressed={scenario === "oversize"}
              onClick={() => runScenario("oversize")}
            >
              Oversize Payload
            </button>
            <button
              type="button"
              data-testid="scenario-malformed-json"
              aria-pressed={scenario === "malformed-json"}
              onClick={() => runScenario("malformed-json")}
            >
              Malformed JSON
            </button>
          </div>
        </div>

        <p className="status-line" data-testid="stream-status">
          {streamStatus}
        </p>
        <p className="quiet" data-testid="replay-counts">
          Applied events: {replayCounts.applied} · Stale replays ignored: {replayCounts.stale}
        </p>

        <div className="stage" data-testid="card-stage">
          {fallbackText !== null ? (
            <div className="fallback-box" data-testid="plain-text-fallback">
              <p className="problem" data-testid="fallback-reason">
                Fallback to plain text ({fallbackReason})
              </p>
              <pre>{fallbackText}</pre>
            </div>
          ) : (
            <ComparableTableCard session={tableSession} surfaceId="card" />
          )}
        </div>
      </section>

      <section className="panel" id="reading-list" aria-labelledby="proposal-heading">
        <div className="panel-head">
          <h2 id="proposal-heading">2. Idempotent Action &amp; Stale Response Guard</h2>
          <div className="controls">
            <button type="button" data-testid="trigger-double-click" onClick={runRapidDoubleClick}>
              Simulate Rapid Double-Click
            </button>
            <button type="button" data-testid="inject-stale" onClick={injectLateStaleResponses}>
              Advance to Rev 3 &amp; Inject Late Stale
            </button>
          </div>
        </div>

        <PlanProposal
          session={planSession}
          surfaceId="plan"
          parts={READING_PARTS}
          onRefresh={refreshPlan}
        />

        <div className="metrics-grid">
          <p data-testid="service-calls">
            Service executions: <strong>{serviceCalls}</strong>
          </p>
          <p data-testid="double-click-report">{lastClickReport}</p>
          <p data-testid="stale-report">{staleReport}</p>
          {serviceById.length > 0 && (
            <ul className="quiet" data-testid="service-ledger">
              {serviceById.map((entry) => (
                <li key={entry.id}>
                  <code>{entry.id}</code> ({entry.name}): {entry.executions} execution(s)
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </main>
  )
}

createRoot(document.getElementById("app")!).render(<App />)
