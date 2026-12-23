// What a component accepts, what it shows when this consumer does not know it, and what is wrong with a user's value.
import { commonProps } from "./catalog.js";
import { isBinding } from "./live-tree.js";
import { isRecord, lookup, put } from "./protocol.js";
const compiled = new WeakMap();
export function readCatalog(catalog) {
    const known = compiled.get(catalog);
    if (known)
        return known;
    const common = new Map(Object.entries(commonProps)), all = new Map();
    for (const [type, definition] of Object.entries(catalog.components)) {
        const rules = new Map([...common, ...Object.entries(definition.props)]);
        all.set(type, { definition, rules, required: [...rules].filter(([, rule]) => rule.required).map(([key]) => key) });
    }
    if (!all.has("text") || !all.get("group")?.definition.children) {
        throw new TypeError(`A catalog needs the components "text" and "group": unknown content is shown with them. Start from { ...coreCatalog.components }.`);
    }
    const result = {
        get: (type) => all.get(type), common,
        names: [...all].map(([type, { definition }]) => `${type}@${definition.version ?? 1}`),
        meets(requirement) {
            const at = requirement.lastIndexOf("@"), name = at < 0 ? requirement : requirement.slice(0, at);
            const version = at < 0 ? 1 : /^\d{1,9}$/.test(requirement.slice(at + 1)) ? Number(requirement.slice(at + 1)) : Infinity;
            return (all.get(name)?.definition.version ?? (all.has(name) ? 1 : 0)) >= version;
        },
    };
    compiled.set(catalog, result);
    return result;
}
/** `raw` accepts a binding in place of any value, because its value is not known yet. */
export function accepts(rule, value, raw = false) {
    if (raw && isBinding(value))
        return true;
    if (rule.enum && !rule.enum.includes(value))
        return false;
    switch (rule.type) {
        case "any": return value !== undefined;
        case "string": return typeof value === "string" && (rule.maxLength === undefined || value.length <= rule.maxLength);
        case "number": return typeof value === "number" && value >= (rule.min ?? -Infinity) && value <= (rule.max ?? Infinity);
        case "boolean": return typeof value === "boolean";
        case "array": return Array.isArray(value) && (!rule.items || value.every((item) => accepts(rule.items, item, raw)));
        case "object": return isRecord(value) && Object.entries(rule.fields ?? {}).every(([key, field]) => Object.hasOwn(value, key) ? accepts(field, value[key], raw) : !field.required);
    }
}
/** Data often holds a number where a component shows text. */
const convert = (value, rule) => rule?.type === "string" && (typeof value === "number" || typeof value === "boolean") ? String(value) : value;
const NONE = Object.freeze([]);
/** Follows the bindings and leaves out what the component cannot use. Returns the same object when there is nothing to do. */
export function resolve(props, data, rules) {
    let out, invalid;
    for (const key in props) {
        const raw = props[key], rule = rules.get(key);
        let value = raw;
        if (isBinding(raw)) {
            value = lookup(data, raw.$bind);
            if (value !== undefined)
                value = convert(value, rule);
        }
        else if (isRecord(raw) && Object.values(raw).some(isBinding)) {
            const copy = {};
            for (const [name, inner] of Object.entries(raw)) {
                const found = isBinding(inner) ? lookup(data, inner.$bind) : inner;
                if (found !== undefined)
                    put(copy, name, isBinding(inner) ? convert(found, rule?.fields?.[name]) : found);
            }
            value = Object.freeze(copy);
        }
        if (value !== undefined && rule && !accepts(rule, value)) {
            (invalid ??= []).push(key);
            value = undefined;
        }
        if (value === raw)
            continue;
        out ??= { ...props };
        if (value === undefined)
            delete out[key];
        else
            put(out, key, value);
    }
    return { props: out ? Object.freeze(out) : props, invalid: invalid ?? NONE };
}
const textOf = (props, keys) => {
    for (const key of keys)
        if (Object.hasOwn(props, key) && typeof props[key] === "string")
            return props[key];
    return undefined;
};
/** The component and the properties to show. Unknown or unusable content becomes something that this consumer knows. */
export function show(type, raw, hasChildren, data, components) {
    const component = components.get(type), { props, invalid } = resolve(raw, data, component?.rules ?? components.common);
    const requires = props.requires;
    const reason = requires?.some((name) => !components.meets(name)) ? "missing_requirement" : !component ? "unknown_component"
        // A binding without data yet is not an error: the value can still come. Data that is there and does not fit is one.
        : component.required.some((key) => !Object.hasOwn(props, key) && (invalid.includes(key) || !Object.hasOwn(raw, key))) ? "missing_property"
            : undefined;
    if (!reason)
        return { type, props, component: component, invalid };
    const kept = {}, fallback = Object.hasOwn(props, "fallback") ? props.fallback : undefined;
    for (const key of components.common.keys()) {
        if (key !== "requires" && key !== "fallback" && Object.hasOwn(props, key))
            kept[key] = props[key];
    }
    const degraded = Object.freeze({ type, reason });
    if (isRecord(fallback) && typeof fallback.type === "string") {
        const known = components.get(fallback.type);
        if (known) {
            const { id: _id, type: _type, children: _children, ...own } = fallback;
            const result = resolve(Object.freeze(own), data, known.rules);
            if (known.required.every((key) => Object.hasOwn(result.props, key))) {
                return { type: fallback.type, props: Object.freeze({ ...kept, ...result.props }), degraded, component: known, invalid };
            }
        }
    }
    const told = typeof fallback === "string" ? fallback : isRecord(fallback) ? textOf(fallback, ["text", "label", "title", "summary"]) : undefined;
    // Children that this consumer knows stay visible, except when the producer named a replacement for the whole node.
    if (hasChildren && !(reason === "missing_requirement" && told !== undefined)) {
        const title = told ?? textOf(props, ["title", "label", "text", "summary"]);
        return { type: "group", props: Object.freeze(title === undefined ? kept : { ...kept, title }), degraded, component: components.get("group"), invalid };
    }
    const text = told ?? textOf(props, ["text", "label", "title", "summary"]) ?? `[${type}]`;
    return { type: "text", props: Object.freeze({ ...kept, text }), degraded, component: components.get("text"), invalid };
}
// ---------------------------------------------------------------- user values
/** The producer's value of the property that the user controls, in the form that a control holds. */
export function ownedValue(component, props) {
    const { owns } = component.definition;
    if (owns === undefined || !Object.hasOwn(props, owns))
        return null;
    const value = props[owns];
    if (component.rules.get(owns)?.type === "boolean")
        return typeof value === "boolean" ? value : null;
    return typeof value === "string" ? value : typeof value === "number" ? String(value) : null;
}
export const holds = (component, value) => typeof value === (component.rules.get(component.definition.owns)?.type === "boolean" ? "boolean" : "string");
const isNumber = (value) => /^[\d.eE+-]+$/.test(value) && Number.isFinite(Number(value));
// Linear checks only. A pattern from a producer could hang the page, so the protocol has none.
const FORMATS = {
    email(value) {
        const at = value.indexOf("@");
        return at > 0 && at === value.lastIndexOf("@") && at < value.length - 1 && !/\s/.test(value);
    },
    url(value) {
        try {
            return !!new URL(value);
        }
        catch {
            return false;
        }
    },
    date(value) {
        const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : undefined;
        return !!day && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
    },
};
export function problemOf(props, value) {
    if (value === null || value === "" || value === false)
        return props.required === true ? "required" : undefined;
    if (typeof value !== "string")
        return undefined;
    const { kind, min, max, maxLength, options } = props;
    if (typeof maxLength === "number" && value.length > maxLength)
        return "too_long";
    if (Array.isArray(options)) {
        return options.some((option) => option === value || (isRecord(option) && option.value === value && option.disabled !== true)) ? undefined : "not_an_option";
    }
    if (kind === "number") {
        if (!isNumber(value))
            return "bad_number";
        if (typeof min === "number" && Number(value) < min)
            return "too_small";
        if (typeof max === "number" && Number(value) > max)
            return "too_large";
    }
    else if (typeof kind === "string" && Object.hasOwn(FORMATS, kind) && !FORMATS[kind](value))
        return "bad_format";
    return undefined;
}
/** What an action sends for a control: what the user sees, as a number when the field is a number. */
export function inputArgument(value, asNumber, asBoolean) {
    if (asBoolean)
        return value ?? false;
    if (!asNumber || typeof value !== "string")
        return value;
    return value === "" ? null : isNumber(value) ? Number(value) + 0 : value; // JSON has no negative zero
}
