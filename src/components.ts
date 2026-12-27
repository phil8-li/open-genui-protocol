// What a component accepts, what it shows when this consumer does not know it, and what is wrong with a user's value.
import { commonProps } from "./catalog.ts"
import { isBinding, seen, stateRef, type Cell } from "./live-tree.ts"
import { isRecord, isStateName, lookup, put } from "./protocol.ts"
import type { Catalog, ComponentDefinition, InputProblem, InputValue, Json, JsonObject, LocalVerb, PropRule, ViewNode } from "./surface-types.ts"

export type Component = {
  definition: ComponentDefinition; rules: ReadonlyMap<string, PropRule>; required: readonly string[]
  /** The kind of value that the control holds, and whether `stateKey` can connect it to a local value. */
  boolean: boolean; number: boolean; keyed: boolean
}
/** What references read. The store of a surface is one. */
export type Scope = { readonly data: Json | undefined; local(name: string): Cell | undefined }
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
    const { owns } = definition, owned = owns === undefined ? undefined : rules.get(owns)?.type
    all.set(type, { definition, rules, required: [...rules].filter(([, rule]) => rule.required).map(([key]) => key),
      boolean: owned === "boolean", number: owned === "number", keyed: owns !== undefined && rules.has("stateKey") })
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
  if (raw && typeof value === "object" && (isBinding(value) || stateRef(value) !== undefined)) return true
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

/** The value as the component shows it, or undefined when it cannot use it. */
export function fit(rule: PropRule | undefined, value: Json | undefined): Json | undefined {
  if (value === undefined) return undefined
  const shown = convert(value, rule)
  return rule && !accepts(rule, shown) ? undefined : shown
}

const NONE: readonly string[] = Object.freeze([])

/** `flat`: no property is an object or a list, so freezing needs no second walk. */
export type Resolved = { props: JsonObject; invalid: readonly string[]; flat: boolean }

const CONTENT = Symbol()
/** The value behind a reference, undefined when it has none yet, or CONTENT when `raw` is no reference. */
export function follow(raw: Json, scope: Scope): Json | undefined | typeof CONTENT {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return CONTENT
  if (isBinding(raw)) return lookup(scope.data, raw.$bind)
  const name = stateRef(raw), cell = name === undefined ? undefined : scope.local(name)
  // Nothing but the compiler makes a calculated name. Without a value, as after a restore, it is empty and no content.
  return cell ? seen(name!, cell) : name !== undefined && /^=\d+$/.test(name) ? undefined : CONTENT
}
export const isContent = (value: unknown): boolean => value === CONTENT

/** Follows the references and leaves out what the component cannot use. Returns the same object when there is nothing to do. */
export function resolve(props: JsonObject, scope: Scope, rules: ReadonlyMap<string, PropRule>): Resolved {
  let out: Record<string, Json> | undefined, invalid: string[] | undefined, flat = true
  for (const key in props) {
    const raw = props[key], rule = rules.get(key)
    let value: Json | undefined = raw
    if (typeof raw === "object" && raw !== null) flat = false
    if (!flat && isRecord(raw)) {
      const found = follow(raw, scope)
      if (found !== CONTENT) value = found === undefined ? undefined : convert(found as Json, rule)
      else {
        let copy: Record<string, Json> | undefined
        for (const name in raw) {
          const inner = (raw as JsonObject)[name], read = follow(inner, scope)
          if (read === CONTENT) continue
          copy ??= { ...raw as JsonObject }
          if (read === undefined) delete copy[name]
          else put(copy, name, convert(read as Json, rule?.fields?.[name]))
        }
        if (copy) value = copy
      }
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
  return { props: out ?? props, invalid: invalid ?? NONE, flat }
}

const textOf = (props: JsonObject, keys: readonly string[]): string | undefined => {
  for (const key of keys) if (Object.hasOwn(props, key) && typeof props[key] === "string") return props[key] as string
  return undefined
}

export type Shown = Pick<ViewNode, "type" | "props" | "degraded"> & { component: Component; invalid: readonly string[]; flat?: boolean }

/** The component and the properties to show. Unknown or unusable content becomes something that this consumer knows. */
export function show(type: string, raw: JsonObject, hasChildren: boolean, scope: Scope, components: Components): Shown {
  const component = components.get(type), { props, invalid, flat } = resolve(raw, scope, component?.rules ?? components.common)
  const requires = props.requires as readonly string[] | undefined
  const reason = requires?.some((name) => !components.meets(name)) ? "missing_requirement" : !component ? "unknown_component"
    // A binding without data yet is not an error: the value can still come. Data that is there and does not fit is one.
    : component.required.some((key) => !Object.hasOwn(props, key) && (invalid.includes(key) || !Object.hasOwn(raw, key))) ? "missing_property"
    : undefined
  if (!reason) return { type, props, component: component!, invalid, flat }

  const kept: Record<string, Json> = {}, fallback = Object.hasOwn(props, "fallback") ? props.fallback : undefined
  for (const key of components.common.keys()) {
    if (key !== "requires" && key !== "fallback" && Object.hasOwn(props, key)) kept[key] = props[key]
  }
  const degraded = Object.freeze({ type, reason })
  if (isRecord(fallback) && typeof fallback.type === "string") {
    const known = components.get(fallback.type)
    if (known) {
      const { id: _id, type: _type, children: _children, ...own } = fallback as JsonObject
      const result = resolve(own, scope, known.rules)
      if (known.required.every((key) => Object.hasOwn(result.props, key))) {
        return { type: fallback.type, props: { ...kept, ...result.props }, degraded, component: known, invalid }
      }
    }
  }
  const told = typeof fallback === "string" ? fallback : isRecord(fallback) ? textOf(fallback as JsonObject, ["text", "label", "title", "summary"]) : undefined
  // Children that this consumer knows stay visible, except when the producer named a replacement for the whole node.
  if (hasChildren && !(reason === "missing_requirement" && told !== undefined)) {
    const title = told ?? textOf(props, ["title", "label", "text", "summary"])
    return { type: "group", props: title === undefined ? kept : { ...kept, title }, degraded, component: components.get("group")!, invalid }
  }
  const text = told ?? textOf(props, ["text", "label", "title", "summary"]) ?? `[${type}]`
  return { type: "text", props: { ...kept, text }, degraded, component: components.get("text")!, invalid }
}

// ---------------------------------------------------------------- user values

/** A value in the form that a control holds. */
export function heldValue(component: Component, value: Json | undefined): InputValue | null {
  if (component.boolean) return typeof value === "boolean" ? value : null
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : null
}
/** The producer's value of the property that the user controls, in that form. */
export function ownedValue(component: Component, props: JsonObject): InputValue | null {
  const { owns } = component.definition
  return owns === undefined || !Object.hasOwn(props, owns) ? null : heldValue(component, props[owns])
}

export const holds = (component: Component, value: unknown): value is InputValue => typeof value === (component.boolean ? "boolean" : "string")

/** The control holds a number and shows it as text. */
export const isNumeric = (component: Component, props: JsonObject): boolean => component.number || props.kind === "number"

/** The local value that this control reads and writes. A password never becomes one: an expression could show it. */
export const stateKeyOf = (component: Component, props: JsonObject): string | undefined =>
  component.keyed && props.kind !== "password" && isStateName(props.stateKey) ? props.stateKey : undefined

export const isNumber = (value: string): boolean => /^[\d.eE+-]+$/.test(value) && Number.isFinite(Number(value))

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

export function problemOf(props: JsonObject, value: InputValue | null, numeric: boolean): InputProblem["code"] | undefined {
  if (value === null || value === "" || value === false) return props.required === true ? "required" : undefined
  if (typeof value !== "string") return undefined
  const { kind, min, max, maxLength, options } = props
  if (typeof maxLength === "number" && value.length > maxLength) return "too_long"
  if (Array.isArray(options)) {
    return options.some((option) => option === value || (isRecord(option) && option.value === value && option.disabled !== true)) ? undefined : "not_an_option"
  }
  if (numeric) {
    if (!isNumber(value)) return "bad_number"
    if (typeof min === "number" && Number(value) < min) return "too_small"
    if (typeof max === "number" && Number(value) > max) return "too_large"
  } else if (typeof kind === "string" && Object.hasOwn(FORMATS, kind) && !FORMATS[kind](value)) return "bad_format"
  return undefined
}

/** The components that offer their children as choices, and the component of such a child. */
export const PICKED: Readonly<Record<string, string>> = { table: "row", tabs: "tab" }
/** A table offers its rows, tabs their tabs and a chart its points. A choice that is gone is not what the user sees, so it must not be sent. */
export function isOffered({ type, component: { definition }, props }: Shown, value: InputValue | null, isChild: (id: string) => boolean): boolean {
  if (definition.owns !== "selected" || typeof value !== "string" || !value) return true
  if (Object.hasOwn(PICKED, type) && definition.children) return isChild(value)
  const { points, series } = props
  if (type !== "chart" || !Array.isArray(series)) return true
  const holdsPoint = (list: unknown) => Array.isArray(list) && list.length > Number(value)
  return /^(0|[1-9]\d*)$/.test(value) && (holdsPoint(points) || series.some((one) => isRecord(one) && holdsPoint(one.values)))
}

/** Checks the list of a button. undefined when an item has not exactly one verb with a legal name: such a button does nothing. */
export function readVerbs(value: unknown): readonly LocalVerb[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 8) return undefined
  const isBound = (bound: unknown) => bound === undefined || typeof bound === "number"
  return value.every((item) => {
    if (!isRecord(item)) return false
    const verbs = VERBS.filter((verb) => Object.hasOwn(item, verb)), [verb] = verbs
    return verbs.length === 1 && isStateName(item[verb]) && (verb === "$inc" ? isBound(item.by) && isBound(item.min) && isBound(item.max)
      : verb === "$select" ? typeof item.value === "string" : verb === "$toggle" || (item.value !== undefined && (typeof item.value !== "object" || item.value === null)))
  }) ? value as readonly LocalVerb[] : undefined
}
const VERBS = ["$set", "$inc", "$toggle", "$select"]

/** The value after one verb. The same value when the verb does not fit it. */
export function runVerb(verb: LocalVerb, now: Json | undefined): Json | undefined {
  if ("$toggle" in verb) return typeof now === "boolean" ? !now : now
  if ("$inc" in verb) {
    if (typeof now !== "number") return now
    const exact = now + (verb.by ?? 1)
    // Fifteen digits: 0.1 and 0.2 make 0.3.
    const sum = Number.isInteger(exact) ? exact : Number(exact.toPrecision(15)), next = Math.max(verb.min ?? -Infinity, Math.min(verb.max ?? Infinity, sum))
    return Number.isFinite(next) ? next + 0 : now
  }
  if ("$select" in verb) return now === null || typeof now === "string" ? verb.value : now
  return now === null || verb.value === null || typeof now === typeof verb.value ? verb.value : now
}

/** What an action sends for a control: what the user sees, as a number when the field is a number. */
export function inputArgument(value: InputValue | null, asNumber: boolean, asBoolean: boolean): Json {
  if (asBoolean) return value ?? false
  if (!asNumber || typeof value !== "string") return value
  return value === "" ? null : isNumber(value) ? Number(value) + 0 : value // JSON has no negative zero
}
