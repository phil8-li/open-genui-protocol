// The host's side of the protocol: which design-system component draws each component that an agent may use.
// Agents say what a thing means. Nothing here takes a style, a class or markup from an agent.
import { createContext, use, useEffect, useId, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react"
import { Button } from "@phil8-li/open-design-system/react/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@phil8-li/open-design-system/react/collapsible"
import { Input } from "@phil8-li/open-design-system/react/input"
import { Textarea } from "@phil8-li/open-design-system/react/textarea"
import type { SurfaceComponentProps } from "@phil8-li/open-genui-protocol/react"
import type { Host } from "./host.ts"

/** What a component needs beside its node: the last request of a button. */
export const HostContext = createContext<Pick<Host, "lastAction"> & { session: Pick<Host["session"], "subscribe"> } | null>(null)

/** Pass a whole literal address, so that the sprite command finds each name in the source. */
export const Icon = ({ href }: { href: string }) => (
  <svg className="icon" width="16" height="16" aria-hidden="true" focusable="false"><use href={"icons.svg" + href} /></svg>
)

const PROBLEMS = {
  required: "Fill in this field.", too_long: "This is too long.", bad_number: "Enter a number.", too_small: "This is too small.",
  too_large: "This is too large.", bad_format: "Enter a complete value.", not_an_option: "This is no longer offered. Choose another one.",
}
type Option = { value: string; label: string; disabled?: boolean }
const words = (value: unknown) => typeof value === "string" ? value : ""
const shown = (value: unknown, options?: Option[]) => typeof value === "boolean" ? (value ? "Yes" : "No") : options?.find(option => option.value === value)?.label ?? String(value || "Empty")

/** Both values, and the question. The person's own value stays until they answer. */
function Conflict({ node, view }: SurfaceComponentProps) {
  const conflict = node.input?.conflict, label = words(node.props.label), options = node.props.options as Option[] | undefined
  if (!conflict) return null
  const decide = (keep: "mine" | "theirs") => {
    view.resolveConflict(node.id, keep)
    // The two buttons go away, so the focus moves to the control that they were about.
    document.querySelector<HTMLElement>(`[data-control="${view.id}/${node.id}"]`)?.focus()
  }
  return (
    <div className="conflict" role="group" aria-label={`Two values for ${label}`}>
      <span>Suggested: <strong>{shown(conflict.value, options)}</strong></span>
      <Button size="sm" variant="outline" onClick={() => decide("mine")} aria-label={`Keep mine for ${label}`}>Keep mine</Button>
      <Button size="sm" variant="outline" onClick={() => decide("theirs")} aria-label={`Use this for ${label}`}>Use this</Button>
    </div>
  )
}

function Field({ node, view }: SurfaceComponentProps) {
  const id = useId(), [touched, setTouched] = useState(false)
  const { label, kind, options, placeholder, required, disabled, maxLength } = node.props as { label: string; kind?: string; options?: Option[]; placeholder?: string; required?: boolean; disabled?: boolean; maxLength?: number }
  const value = String(node.input?.value ?? "")
  const problem = node.input?.problem && (touched || node.input.source === "user") ? PROBLEMS[node.input.problem] : words(node.props.error)
  const common = {
    id, value, required, disabled: disabled || !node.input, "aria-invalid": problem ? true : undefined, "aria-describedby": problem ? `${id}-problem` : undefined, "data-control": `${view.id}/${node.id}`,
    onBlur: () => setTouched(true), onChange: (event: { target: { value: string } }) => void view.setInput(node.id, event.target.value),
  }
  return (
    <div className="field">
      <label htmlFor={id}>{label}{required && <span className="quiet"> (required)</span>}</label>
      {options ? (
        <select className="select" {...common}>
          {!options.some(option => option.value === value) && <option value={value}>{value ? `${value} (not offered)` : "Choose"}</option>}
          {options.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
        </select>
      ) : kind === "multiline" ? <Textarea {...common} placeholder={placeholder} maxLength={maxLength} />
        : <Input {...common} placeholder={placeholder} maxLength={maxLength} type={node.input?.secret ? "password" : kind === "date" || kind === "email" || kind === "url" || kind === "password" ? kind : "text"} />}
      {problem && <p id={`${id}-problem`} className="problem">{problem}</p>}
      <Conflict node={node} view={view} />
    </div>
  )
}

const Check = ({ node, view }: SurfaceComponentProps) => (
  <div className="field">
    <label className="check">
      <input type="checkbox" data-control={`${view.id}/${node.id}`} checked={node.input?.value === true} disabled={!node.input || node.props.disabled === true} onChange={event => void view.setInput(node.id, event.target.checked)} />
      {words(node.props.label)}
    </label>
    <Conflict node={node} view={view} />
  </div>
)

const isInside = (view: SurfaceComponentProps["view"], id: string | undefined, group: string): boolean => id !== undefined && (id === group || isInside(view, view.getParentId(id), group))

function Disclosure({ node, view, children }: SurfaceComponentProps) {
  // A question in a closed part must not wait unseen.
  const asks = () => node.input?.value !== true && view.inputs().some(({ nodeId, conflict }) => conflict && isInside(view, nodeId, node.id))
  const asking = useSyncExternalStore(use(HostContext)!.session.subscribe, asks, asks)
  return <Collapsible open={node.input?.value === true} onOpenChange={open => void view.setInput(node.id, open)}>
    <CollapsibleTrigger asChild>
      <Button multiline variant="ghost" size="sm" className="disclose" data-control={`${view.id}/${node.id}`}><Icon href="#icon-chevron-right" />{words(node.props.label)}</Button>
    </CollapsibleTrigger>
    {asking && <p className="quiet">Open this part: another value is suggested.</p>}
    <CollapsibleContent className="stack inset">{children}</CollapsibleContent>
  </Collapsible>
}

function Action({ node, view }: SurfaceComponentProps) {
  const host = use(HostContext)!, last = useSyncExternalStore(host.session.subscribe, () => host.lastAction(view.id, node.id), () => host.lastAction(view.id, node.id))
  // A press can also be refused here, before a request exists.
  const id = useId(), [reason, setReason] = useState(""), state = node.action?.state ?? "off"
  const pending = last?.status === "pending", off = state === "off" || state === "done" || state === "waiting"
  function press() {
    if (pending || off) return
    const result = view.act(node.id), first = result.ok ? undefined : result.problems?.[0]
    setReason(result.ok ? "" : first ? `${words(view.getNode(first.nodeId)?.props.label)}: ${PROBLEMS[first.code]}` : result.message)
    if (first) document.querySelector<HTMLElement>(`[data-control="${view.id}/${first.nodeId}"]`)?.focus()
  }
  useEffect(() => setReason(""), [last])
  const text = reason || (pending ? "Sent. Waiting for the answer." : last?.status === "unknown" ? "No answer yet. You can send it again: it runs only once." : last?.status === "succeeded" && node.props.disabled ? "" /* the agent shows the result to every page */ : last?.message ?? "")
  return (
    <div className="action" data-state={reason ? "rejected" : last?.status}>
      <Button multiline variant={node.props.tone === "primary" ? "default" : node.props.tone === "danger" ? "destructive" : "outline"} aria-disabled={pending || off || undefined} aria-busy={pending || undefined} aria-describedby={text ? id : undefined} data-control={`${view.id}/${node.id}`} onClick={press}>
        {pending ? <Icon href="#icon-loader-circle" /> : last?.status === "succeeded" ? <Icon href="#icon-check" /> : null}
        {state === "unknown" ? `Send again: ${words(node.props.text)}` : words(node.props.text)}
      </Button>
      {text && <p id={id}>{text}</p>}
    </div>
  )
}

const Value = ({ node }: SurfaceComponentProps) => (
  <div className={node.props.description ? "value" : undefined} data-tone={node.props.tone}>
    <p>{words(node.props.text)}</p>
    {node.props.description ? <p className="quiet">{words(node.props.description)}</p> : null}
  </div>
)

function Group({ node, children }: SurfaceComponentProps) {
  const id = useId(), title = words(node.props.title), layout = words(node.props.layout) || "stack"
  if (!node.props.scroll) return <div role={title ? "group" : undefined} aria-label={title || undefined} className={layout}>{children}</div>
  return (
    <div className="stack">
      <h3 id={id}>{title}</h3>
      <div className="scroll" role="region" aria-labelledby={id} tabIndex={0} data-control={`${node.id}/scroll`} data-scroll={node.id}>{children}</div>
    </div>
  )
}

const Table = ({ node, children }: SurfaceComponentProps) => (
  <table>
    <caption className="sr-only">{words(node.props.label)}</caption>
    <thead><tr>{(node.props.columns as { key: string; label: string; align?: string }[]).map(column => <th key={column.key} scope="col" data-align={column.align}>{column.label}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table>
)

/** A row reads the columns of its table, because a cell belongs to a column key. */
function Row({ node, view }: SurfaceComponentProps) {
  const cells = node.props.cells as Record<string, unknown>
  const columns = view.getNode(view.getParentId(node.id)!)?.props.columns as { key: string; align?: string }[] | undefined
  return <tr>{(columns ?? []).map(({ key, align }) => <td key={key} data-align={align}>{Object.hasOwn(cells, key) ? String(cells[key] ?? "") : ""}</td>)}</tr>
}

function Chart({ node }: SurfaceComponentProps) {
  const [series] = node.props.series as { name: string; values: number[] }[], values = series?.values ?? [], points = (node.props.points ?? []) as string[], most = Math.max(1, ...values)
  // A list of bars with its numbers as text: the same content for the eye and for a screen reader.
  return (
    <div role="group" aria-label={words(node.props.label)}>
      <h3 aria-hidden="true">{words(node.props.label)}</h3>
      {values.length === 0 ? <p className="quiet">No values yet.</p> : <ul className="chart">
        {values.map((value, i) => (
          <li key={i}><span>{points[i]}</span><span className="bar" aria-hidden="true"><i style={{ inlineSize: `${Math.max(2, value / most * 100)}%` }} /></span><span className="number">${value}</span></li>
        ))}
      </ul>}
    </div>
  )
}

/** Something that this page cannot draw. The agent sent words for that case. */
const Unknown = ({ node }: SurfaceComponentProps) => (
  <div className="notice" data-degraded={node.degraded!.type}>
    <Icon href="#icon-info" />
    <div><p>{words(node.props.text)}</p><p className="quiet">This page cannot show the {node.degraded!.type}, so you see the text version.</p></div>
  </div>
)

const known: Record<string, ComponentType<SurfaceComponentProps>> = {
  heading: ({ node }) => <h2>{words(node.props.text)}</h2>,
  text: Value, group: Group, field: Field, checkbox: Check, disclosure: Disclosure, button: Action, table: Table, row: Row, chart: Chart,
  notice: ({ node }) => <div className="notice" data-tone={node.props.tone}><Icon href="#icon-circle-check" /><p>{words(node.props.text)}</p></div>,
}
export const components = Object.fromEntries(Object.entries(known).map(([type, Known]) => [type,
  (props: SurfaceComponentProps): ReactNode => props.node.props.hidden ? null : props.node.degraded ? <Unknown {...props} /> : <Known {...props} />]))
