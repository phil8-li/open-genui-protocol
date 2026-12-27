// The core catalog: component intent, not appearance. Plain JSON, so a producer or another language can read it.
import type { Catalog, PropRule } from "./surface-types.ts"

const string: PropRule = { type: "string" }
const label: PropRule = { type: "string", required: true }
const flag: PropRule = { type: "boolean" }
const number: PropRule = { type: "number" }
const choice = (...values: string[]): PropRule => ({ type: "string", enum: values })
/** The name of a local value that the control reads and writes. */
const stateKey: PropRule = string
const size = (min: number, max: number): PropRule => ({ type: "number", min, max })
const tone = choice("neutral", "positive", "negative", "warning")
/** Each item has one of the four verbs. The session checks the rest. */
const localAction: PropRule = { type: "array", items: { type: "object", fields: {
  $set: string, $inc: string, $toggle: string, $select: string, value: { type: "any" }, by: number, min: number, max: number } } }
/** `args` values may be literals, { $bind: pointer }, { $state: name } or { $input: nodeId }. */
const action: PropRule = { type: "object", fields: { name: label, args: { type: "object" }, key: string, repeat: flag } }

/** Properties that every component accepts. */
export const commonProps = {
  hidden: flag,
  busy: flag,
  description: string,
  live: choice("off", "polite", "assertive"),
  transition: choice("none", "fade", "slide", "morph"),
  requires: { type: "array", items: string },
  fallback: { type: "any" },
} as const satisfies Record<string, PropRule>

const range = { label, value: number, min: number, max: number, step: { type: "number", min: Number.MIN_VALUE } satisfies PropRule as PropRule, unit: string, stateKey, disabled: flag, error: string, action }

export const coreCatalog: Catalog = {
  id: "core",
  version: 1,
  components: {
    group: { children: true, props: {
      title: string, layout: choice("stack", "row", "grid"), columns: { type: "number", min: 1, max: 12 },
      gap: choice("none", "small", "medium", "large"), role: choice("group", "form", "list", "region"), scroll: flag } },
    heading: { props: { text: label, level: { type: "number", min: 1, max: 6 } } },
    text: { props: { text: label, tone } },
    notice: { props: { text: label, tone: choice("info", "success", "warning", "error") } },
    button: { emits: "press", props: {
      text: label, action, tone: choice("neutral", "primary", "danger"), disabled: flag, liveAction: flag, localAction } },
    field: { owns: "value", emits: "change", props: {
      label, value: { type: "any" }, kind: choice("text", "multiline", "number", "email", "url", "date", "password"),
      placeholder: string, required: flag, disabled: flag, error: string, min: number, max: number, maxLength: number,
      options: { type: "array", items: { type: "object", fields: { value: label, label, disabled: flag } } }, action, stateKey } },
    checkbox: { owns: "checked", emits: "change", props: { label, checked: flag, required: flag, disabled: flag, error: string, action, stateKey } },
    disclosure: { children: true, owns: "open", props: { label, open: flag, stateKey } },
    progress: { props: { label, value: { type: "number", min: 0, max: 1 }, status: choice("waiting", "running", "done", "failed"), detail: string } },
    table: { children: true, owns: "selected", emits: "change", props: {
      label, columns: { type: "array", required: true, items: { type: "object", fields: { key: label, label, align: choice("start", "end") } } },
      selectable: flag, selected: string, action } },
    row: { props: { cells: { type: "object", required: true } } },
    chart: { owns: "selected", emits: "change", props: {
      label, kind: choice("bar", "line"), points: { type: "array", items: string },
      series: { type: "array", required: true, items: { type: "object", fields: { name: label, values: { type: "array", required: true, items: number } } } },
      summary: string, selected: string, action } },
    asset: { props: {
      label, uri: label, mediaType: label, bytes: number, digest: string } },
    // Since 0.4.0. Each one works with the bold properties of the documentation alone.
    card: { children: true, props: { title: string, subtitle: string, footer: string, tone } },
    metric: { props: { label, value: { type: "any", required: true }, unit: string, delta: string, caption: string, tone } },
    badge: { props: { text: label, tone: choice("neutral", "positive", "negative", "warning", "info") } },
    tabs: { children: true, owns: "selected", emits: "change", props: { label: string, selected: string, stateKey, action } },
    tab: { children: true, props: { label, value: string } },
    slider: { owns: "value", emits: "change", props: range },
    stepper: { owns: "value", emits: "change", props: range },
    diff: { props: { before: label, after: label, label: string, beforeLabel: string, afterLabel: string, kind: choice("words", "lines") } },
    timeline: { props: { label, items: { type: "array", required: true, items: { type: "object", fields: {
      label, detail: string, time: string, status: choice("waiting", "running", "done", "failed") } } } } },
    markdown: { props: { text: label } },
    diagram: { props: { label, kind: { ...choice("bar", "arc", "horizon", "rhythm", "shapes"), required: true }, values: { type: "object" },
      shapes: { type: "array", items: { type: "object", fields: {
        shape: { ...choice("circle", "line", "rect", "arc", "label"), required: true }, x: number, y: number, x2: number, y2: number, r: number, w: number, h: number,
        from: number, to: number, text: string, tone: choice("neutral", "positive", "negative", "warning", "info") } } },
      width: size(40, 1000), height: size(40, 1000), unit: string } },
    sandbox: { props: { label, html: { type: "string", required: true, maxLength: 65_536 }, height: size(40, 1200) } },
  },
}
