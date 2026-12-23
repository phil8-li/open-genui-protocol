// The core catalog: component intent, not appearance. Plain JSON, so a producer or another language can read it.
import type { Catalog, PropRule } from "./surface-types.ts"

const string: PropRule = { type: "string" }
const label: PropRule = { type: "string", required: true }
const flag: PropRule = { type: "boolean" }
const number: PropRule = { type: "number" }
const choice = (...values: string[]): PropRule => ({ type: "string", enum: values })
/** `args` values may be literals, { $bind: pointer } or { $input: nodeId }. */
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

export const coreCatalog: Catalog = {
  id: "core",
  version: 1,
  components: {
    group: { children: true, props: {
      title: string, layout: choice("stack", "row", "grid"), columns: { type: "number", min: 1, max: 12 },
      gap: choice("none", "small", "medium", "large"), role: choice("group", "form", "list", "region"), scroll: flag } },
    heading: { props: { text: label, level: { type: "number", min: 1, max: 6 } } },
    text: { props: { text: label, tone: choice("neutral", "positive", "negative", "warning") } },
    notice: { props: { text: label, tone: choice("info", "success", "warning", "error") } },
    button: { emits: "press", props: {
      text: label, action, tone: choice("neutral", "primary", "danger"), disabled: flag, liveAction: flag } },
    field: { owns: "value", emits: "change", props: {
      label, value: { type: "any" }, kind: choice("text", "multiline", "number", "email", "url", "date", "password"),
      placeholder: string, required: flag, disabled: flag, error: string, min: number, max: number, maxLength: number,
      options: { type: "array", items: { type: "object", fields: { value: label, label, disabled: flag } } }, action } },
    checkbox: { owns: "checked", emits: "change", props: { label, checked: flag, required: flag, disabled: flag, error: string, action } },
    disclosure: { children: true, owns: "open", props: { label, open: flag } },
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
  },
}
