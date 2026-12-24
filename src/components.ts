// What a component accepts, what it shows when this consumer does not know it, and what is wrong with a user's value.
import { commonProps } from "./catalog.ts"
import { isBinding } from "./live-tree.ts"
import { isRecord, lookup, put } from "./protocol.ts"
import type { Catalog, ComponentDefinition, InputProblem, InputValue, Json, JsonObject, PropRule, ViewNode } from "./surface-types.ts"

export type Component = { definition: ComponentDefinition; rules: ReadonlyMap<string, PropRule>; required: readonly string[] }
export type Components = {
  get(type: string): Component | undefined
  /** Rules of an unknown component: only what every component accepts. */
  common: ReadonlyMap<string, PropRule>
  names: readonly string[]
  meets(requirement: string): boolean
}

const compiled = new WeakMap<Catalog, Components>()

export function readCatalog(catalog: Catalog): Components {
  const known = compiled.get(catalog)
  if (known) return known
  const common = new Map<string, PropRule>(Object.entries(commonProps)), all = new Map<string, Component>()
  for (const [type, definition] of Object.entries(catalog.components)) {
    const rules = new Map([...common, ...Object.entries(definition.props)])
    all.set(type, { definition, rules, required: [...rules].filter(([, rule]) => rule.required).map(([key]) => key) })
  }
  if (!all.has("text") || !all.get("group")?.definition.children) {
    throw new TypeError(`A catalog needs the components "text" and "group": unknown content is shown with them. Start from { ...coreCatalog.components }.`)
  }
  const result: Components = {
    get: (type) => all.get(type), common,
    names: [...all].map(([type, { definition }]) => `${type}@${definition.version ?? 1}`),
    meets(requirement) {
      const at = requirement.lastIndexOf("@"), name = at < 0 ? requirement : requirement.slice(0, at)
      const version = at < 0 ? 1 : /^\d{1,9}$/.test(requirement.slice(at + 1)) ? Number(requirement.slice(at + 1)) : Infinity
      return (all.get(name)?.definition.version ?? (all.has(name) ? 1 : 0)) >= version
    },
  }
  compiled.set(catalog, result)
  return result
}

/** `raw` accepts a binding in place of any value, because its value is not known yet. */
export function accepts(rule: PropRule, value: Json | undefined, raw = false): boolean {
  if (raw && isBinding(value)) return true
  if (rule.enum && !rule.enum.includes(value as string | number)) return false
  switch (rule.type) {
    case "any": return value !== undefined
    case "string": return typeof value === "string" && (rule.maxLength === undefined || value.length <= rule.maxLength)
    case "number": return typeof value === "number" && value >= (rule.min ?? -Infinity) && value <= (rule.max ?? Infinity)
    case "boolean": return typeof value === "boolean"
    case "array": return Array.isArray(value) && (!rule.items || value.every((item) => accepts(rule.items!, item, raw)))
    case "object": return isRecord(value) && Object.entries(rule.fields ?? {}).every(([key, field]) =>
      Object.hasOwn(value, key) ? accepts(field, (value as JsonObject)[key], raw) : !field.required)
  }
}

/** Data often holds a number where a component shows text. */
const convert = (value: Json, rule: PropRule | undefined): Json =>
  rule?.type === "string" && (typeof value === "number" || typeof value === "boolean") ? String(value) : value

const NONE: readonly string[] = Object.freeze([])

export type Resolved = { props: JsonObject; invalid: readonly string[] }

/** Follows the bindings and leaves out what the component cannot use. Returns the same object when there is nothing to do. */
export function resolve(props: JsonObject, data: Json | undefined, rules: ReadonlyMap<string, PropRule>): Resolved {
  let out: Record<string, Json> | undefined, invalid: string[] | undefined
  for (const key in props) {
    const raw = props[key], rule = rules.get(key)
    let value: Json | undefined = raw
    if (isBinding(raw)) {
      value = lookup(data, raw.$bind)
      if (value !== undefined) value = convert(value, rule)
    } else if (isRecord(raw) && Object.values(raw).some(isBinding)) {
      const copy: Record<string, Json> = {}
      for (const [name, inner] of Object.entries(raw as JsonObject)) {
        const found = isBinding(inner) ? lookup(data, inner.$bind) : inner
        if (found !== undefined) put(copy, name, isBinding(inner) ? convert(found, rule?.fields?.[name]) : found)
      }
      value = Object.freeze(copy)
    }
    if (value !== undefined && rule && !accepts(rule, value)) {
      (invalid ??= []).push(key)
      value = undefined
    }
    if (value === raw) continue
    out ??= { ...props }
    if (value === undefined) delete out[key]
    else put(out, key, value)
  }
  return { props: out ? Object.freeze(out) : props, invalid: invalid ?? NONE }
}

const textOf = (props: JsonObject, keys: readonly string[]): string | undefined => {
  for (const key of keys) if (Object.hasOwn(props, key) && typeof props[key] === "string") return props[key] as string
  return undefined
}

export type Shown = Pick<ViewNode, "type" | "props" | "degraded"> & { component: Component; invalid: readonly string[] }

/** The component and the properties to show. Unknown or unusable content becomes something that this consumer knows. */
export function show(type: string, raw: JsonObject, hasChildren: boolean, data: Json | undefined, components: Components): Shown {
  const component = components.get(type), { props, invalid } = resolve(raw, data, component?.rules ?? components.common)
  const requires = props.requires as readonly string[] | undefined
  const reason = requires?.some((name) => !components.meets(name)) ? "missing_requirement" : !component ? "unknown_component"
    // A binding without data yet is not an error: the value can still come. Data that is there and does not fit is one.
    : component.required.some((key) => !Object.hasOwn(props, key) && (invalid.includes(key) || !Object.hasOwn(raw, key))) ? "missing_property"
    : undefined
  if (!reason) return { type, props, component: component!, invalid }

  const kept: Record<string, Json> = {}, fallback = Object.hasOwn(props, "fallback") ? props.fallback : undefined
  for (const key of components.common.keys()) {
    if (key !== "requires" && key !== "fallback" && Object.hasOwn(props, key)) kept[key] = props[key]
  }
  const degraded = Object.freeze({ type, reason })
  if (isRecord(fallback) && typeof fallback.type === "string") {
    const known = components.get(fallback.type)
    if (known) {
      const { id: _id, type: _type, children: _children, ...own } = fallback as JsonObject
      const result = resolve(Object.freeze(own), data, known.rules)
      if (known.required.every((key) => Object.hasOwn(result.props, key))) {
        return { type: fallback.type, props: Object.freeze({ ...kept, ...result.props }), degraded, component: known, invalid }
      }
    }
  }
  const told = typeof fallback === "string" ? fallback : isRecord(fallback) ? textOf(fallback as JsonObject, ["text", "label", "title", "summary"]) : undefined
  // Children that this consumer knows stay visible, except when the producer named a replacement for the whole node.
  if (hasChildren && !(reason === "missing_requirement" && told !== undefined)) {
    const title = told ?? textOf(props, ["title", "label", "text", "summary"])
    return { type: "group", props: Object.freeze(title === undefined ? kept : { ...kept, title }), degraded, component: components.get("group")!, invalid }
  }
  const text = told ?? textOf(props, ["text", "label", "title", "summary"]) ?? `[${type}]`
  return { type: "text", props: Object.freeze({ ...kept, text }), degraded, component: components.get("text")!, invalid }
}

// ---------------------------------------------------------------- user values

/** The producer's value of the property that the user controls, in the form that a control holds. */
export function ownedValue(component: Component, props: JsonObject): InputValue | null {
  const { owns } = component.definition
  if (owns === undefined || !Object.hasOwn(props, owns)) return null
  const value = props[owns]
  if (component.rules.get(owns)?.type === "boolean") return typeof value === "boolean" ? value : null
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : null
}

export const holds = (component: Component, value: unknown): value is InputValue =>
  typeof value === (component.rules.get(component.definition.owns!)?.type === "boolean" ? "boolean" : "string")

const isNumber = (value: string): boolean => /^[\d.eE+-]+$/.test(value) && Number.isFinite(Number(value))

// Linear checks only. A pattern from a producer could hang the page, so the protocol has none.
const FORMATS: Readonly<Record<string, (value: string) => boolean>> = {
  email(value) {
    const at = value.indexOf("@")
    return at > 0 && at === value.lastIndexOf("@") && at < value.length - 1 && !/\s/.test(value)
  },
  url(value) {
    try {
      return !!new URL(value)
    } catch {
      return false
    }
  },
  date(value) {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : undefined
    return !!day && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value)
  },
}

export function problemOf(props: JsonObject, value: InputValue | null): InputProblem["code"] | undefined {
  if (value === null || value === "" || value === false) return props.required === true ? "required" : undefined
  if (typeof value !== "string") return undefined
  const { kind, min, max, maxLength, options } = props
  if (typeof maxLength === "number" && value.length > maxLength) return "too_long"
  if (Array.isArray(options)) {
    return options.some((option) => option === value || (isRecord(option) && option.value === value && option.disabled !== true)) ? undefined : "not_an_option"
  }
  if (kind === "number") {
    if (!isNumber(value)) return "bad_number"
    if (typeof min === "number" && Number(value) < min) return "too_small"
    if (typeof max === "number" && Number(value) > max) return "too_large"
  } else if (typeof kind === "string" && Object.hasOwn(FORMATS, kind) && !FORMATS[kind](value)) return "bad_format"
  return undefined
}

/** A table offers its rows and a chart its points. A choice that is gone is not what the user sees, so it must not be sent. */
export function isOffered({ type, component: { definition }, props }: Shown, value: InputValue | null, isRow: (id: string) => boolean): boolean {
  if (definition.owns !== "selected" || typeof value !== "string" || !value) return true
  if (type === "table" && definition.children) return isRow(value)
  const { points, series } = props
  if (type !== "chart" || !Array.isArray(series)) return true
  const holdsPoint = (list: unknown) => Array.isArray(list) && list.length > Number(value)
  return /^(0|[1-9]\d*)$/.test(value) && (holdsPoint(points) || series.some((one) => isRecord(one) && holdsPoint(one.values)))
}

/** What an action sends for a control: what the user sees, as a number when the field is a number. */
export function inputArgument(value: InputValue | null, asNumber: boolean, asBoolean: boolean): Json {
  if (asBoolean) return value ?? false
  if (!asNumber || typeof value !== "string") return value
  return value === "" ? null : isNumber(value) ? Number(value) + 0 : value // JSON has no negative zero
}
