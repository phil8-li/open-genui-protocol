import { commonProps } from "./catalog.js";
import { isBinding, seen, stateRef } from "./live-tree.js";
import { isRecord, isStateName, lookup, put } from "./protocol.js";
const compiled = new WeakMap();
export function readCatalog(catalog) {
    const known = compiled.get(catalog);
    if (known)
        return known;
    const common = new Map(Object.entries(commonProps)), all = new Map();
    for (const [type, definition] of Object.entries(catalog.components)) {
        const rules = new Map([...common, ...Object.entries(definition.props)]);
        const { owns } = definition, owned = owns === undefined ? undefined : rules.get(owns)?.type;
        all.set(type, { definition, rules, required: [...rules].filter(([, rule]) => rule.required).map(([key]) => key),
            boolean: owned === "boolean", number: owned === "number", keyed: owns !== undefined && rules.has("stateKey") });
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
export function accepts(rule, value, raw = false) {
    if (raw && typeof value === "object" && (isBinding(value) || stateRef(value) !== undefined))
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
const convert = (value, rule) => rule?.type === "string" && (typeof value === "number" || typeof value === "boolean") ? String(value) : value;
export function fit(rule, value) {
    if (value === undefined)
        return undefined;
    const shown = convert(value, rule);
    return rule && !accepts(rule, shown) ? undefined : shown;
}
const NONE = Object.freeze([]);
const CONTENT = Symbol();
export function follow(raw, scope) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        return CONTENT;
    if (isBinding(raw))
        return lookup(scope.data, raw.$bind);
    const name = stateRef(raw), cell = name === undefined ? undefined : scope.local(name);
    return cell ? seen(name, cell) : name !== undefined && /^=\d+$/.test(name) ? undefined : CONTENT;
}
export const isContent = (value) => value === CONTENT;
export function resolve(props, scope, rules) {
    let out, invalid, flat = true;
    for (const key in props) {
        const raw = props[key], rule = rules.get(key);
        let value = raw;
        if (typeof raw === "object" && raw !== null)
            flat = false;
        if (!flat && isRecord(raw)) {
            const found = follow(raw, scope);
            if (found !== CONTENT)
                value = found === undefined ? undefined : convert(found, rule);
            else {
                let copy;
                for (const name in raw) {
                    const inner = raw[name], read = follow(inner, scope);
                    if (read === CONTENT)
                        continue;
                    copy ??= { ...raw };
                    if (read === undefined)
                        delete copy[name];
                    else
                        put(copy, name, convert(read, rule?.fields?.[name]));
                }
                if (copy)
                    value = copy;
            }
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
    return { props: out ?? props, invalid: invalid ?? NONE, flat };
}
const textOf = (props, keys) => {
    for (const key of keys)
        if (Object.hasOwn(props, key) && typeof props[key] === "string")
            return props[key];
    return undefined;
};
export function show(type, raw, hasChildren, scope, components) {
    const component = components.get(type), { props, invalid, flat } = resolve(raw, scope, component?.rules ?? components.common);
    const requires = props.requires;
    const reason = requires?.some((name) => !components.meets(name)) ? "missing_requirement" : !component ? "unknown_component"
        : component.required.some((key) => !Object.hasOwn(props, key) && (invalid.includes(key) || !Object.hasOwn(raw, key))) ? "missing_property"
            : undefined;
    if (!reason)
        return { type, props, component: component, invalid, flat };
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
            const result = resolve(own, scope, known.rules);
            if (known.required.every((key) => Object.hasOwn(result.props, key))) {
                return { type: fallback.type, props: { ...kept, ...result.props }, degraded, component: known, invalid };
            }
        }
    }
    const told = typeof fallback === "string" ? fallback : isRecord(fallback) ? textOf(fallback, ["text", "label", "title", "summary"]) : undefined;
    if (hasChildren && !(reason === "missing_requirement" && told !== undefined)) {
        const title = told ?? textOf(props, ["title", "label", "text", "summary"]);
        return { type: "group", props: title === undefined ? kept : { ...kept, title }, degraded, component: components.get("group"), invalid };
    }
    const text = told ?? textOf(props, ["text", "label", "title", "summary"]) ?? `[${type}]`;
    return { type: "text", props: { ...kept, text }, degraded, component: components.get("text"), invalid };
}
export function heldValue(component, value) {
    if (component.boolean)
        return typeof value === "boolean" ? value : null;
    return typeof value === "string" ? value : typeof value === "number" ? String(value) : null;
}
export function ownedValue(component, props) {
    const { owns } = component.definition;
    return owns === undefined || !Object.hasOwn(props, owns) ? null : heldValue(component, props[owns]);
}
export const holds = (component, value) => typeof value === (component.boolean ? "boolean" : "string");
export const isNumeric = (component, props) => component.number || props.kind === "number";
export const stateKeyOf = (component, props) => component.keyed && props.kind !== "password" && isStateName(props.stateKey) ? props.stateKey : undefined;
export const isNumber = (value) => /^[\d.eE+-]+$/.test(value) && Number.isFinite(Number(value));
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
export function problemOf(props, value, numeric) {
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
    if (numeric) {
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
export const PICKED = { table: "row", tabs: "tab" };
export function isOffered({ type, component: { definition }, props }, value, isChild) {
    if (definition.owns !== "selected" || typeof value !== "string" || !value)
        return true;
    if (Object.hasOwn(PICKED, type) && definition.children)
        return isChild(value);
    const { points, series } = props;
    if (type !== "chart" || !Array.isArray(series))
        return true;
    const holdsPoint = (list) => Array.isArray(list) && list.length > Number(value);
    return /^(0|[1-9]\d*)$/.test(value) && (holdsPoint(points) || series.some((one) => isRecord(one) && holdsPoint(one.values)));
}
export function readVerbs(value) {
    if (!Array.isArray(value) || !value.length || value.length > 8)
        return undefined;
    const isBound = (bound) => bound === undefined || typeof bound === "number";
    return value.every((item) => {
        if (!isRecord(item))
            return false;
        const verbs = VERBS.filter((verb) => Object.hasOwn(item, verb)), [verb] = verbs;
        return verbs.length === 1 && isStateName(item[verb]) && (verb === "$inc" ? isBound(item.by) && isBound(item.min) && isBound(item.max)
            : verb === "$select" ? typeof item.value === "string" : verb === "$toggle" || (item.value !== undefined && (typeof item.value !== "object" || item.value === null)));
    }) ? value : undefined;
}
const VERBS = ["$set", "$inc", "$toggle", "$select"];
export function runVerb(verb, now) {
    if ("$toggle" in verb)
        return typeof now === "boolean" ? !now : now;
    if ("$inc" in verb) {
        if (typeof now !== "number")
            return now;
        const exact = now + (verb.by ?? 1);
        const sum = Number.isInteger(exact) ? exact : Number(exact.toPrecision(15)), next = Math.max(verb.min ?? -Infinity, Math.min(verb.max ?? Infinity, sum));
        return Number.isFinite(next) ? next + 0 : now;
    }
    if ("$select" in verb)
        return now === null || typeof now === "string" ? verb.value : now;
    return now === null || verb.value === null || typeof now === typeof verb.value ? verb.value : now;
}
export function inputArgument(value, asNumber, asBoolean) {
    if (asBoolean)
        return value ?? false;
    if (!asNumber || typeof value !== "string")
        return value;
    return value === "" ? null : isNumber(value) ? Number(value) + 0 : value;
}
