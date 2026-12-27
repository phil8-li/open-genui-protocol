import { type Cell } from "./live-tree.ts";
import type { Catalog, ComponentDefinition, InputProblem, InputValue, Json, JsonObject, LocalVerb, PropRule, ViewNode } from "./surface-types.ts";
export type Component = {
    definition: ComponentDefinition;
    rules: ReadonlyMap<string, PropRule>;
    required: readonly string[];
    /** The kind of value that the control holds, and whether `stateKey` can connect it to a local value. */
    boolean: boolean;
    number: boolean;
    keyed: boolean;
};
/** What references read. The store of a surface is one. */
export type Scope = {
    readonly data: Json | undefined;
    local(name: string): Cell | undefined;
};
export type Components = {
    get(type: string): Component | undefined;
    /** Rules of an unknown component: only what every component accepts. */
    common: ReadonlyMap<string, PropRule>;
    names: readonly string[];
    meets(requirement: string): boolean;
};
export declare function readCatalog(catalog: Catalog): Components;
/** `raw` accepts a binding in place of any value, because its value is not known yet. */
export declare function accepts(rule: PropRule, value: Json | undefined, raw?: boolean): boolean;
/** The value as the component shows it, or undefined when it cannot use it. */
export declare function fit(rule: PropRule | undefined, value: Json | undefined): Json | undefined;
/** `flat`: no property is an object or a list, so freezing needs no second walk. */
export type Resolved = {
    props: JsonObject;
    invalid: readonly string[];
    flat: boolean;
};
declare const CONTENT: unique symbol;
/** The value behind a reference, undefined when it has none yet, or CONTENT when `raw` is no reference. */
export declare function follow(raw: Json, scope: Scope): Json | undefined | typeof CONTENT;
export declare const isContent: (value: unknown) => boolean;
/** Follows the references and leaves out what the component cannot use. Returns the same object when there is nothing to do. */
export declare function resolve(props: JsonObject, scope: Scope, rules: ReadonlyMap<string, PropRule>): Resolved;
export type Shown = Pick<ViewNode, "type" | "props" | "degraded"> & {
    component: Component;
    invalid: readonly string[];
    flat?: boolean;
};
/** The component and the properties to show. Unknown or unusable content becomes something that this consumer knows. */
export declare function show(type: string, raw: JsonObject, hasChildren: boolean, scope: Scope, components: Components): Shown;
/** A value in the form that a control holds. */
export declare function heldValue(component: Component, value: Json | undefined): InputValue | null;
/** The producer's value of the property that the user controls, in that form. */
export declare function ownedValue(component: Component, props: JsonObject): InputValue | null;
export declare const holds: (component: Component, value: unknown) => value is InputValue;
/** The control holds a number and shows it as text. */
export declare const isNumeric: (component: Component, props: JsonObject) => boolean;
/** The local value that this control reads and writes. A password never becomes one: an expression could show it. */
export declare const stateKeyOf: (component: Component, props: JsonObject) => string | undefined;
export declare const isNumber: (value: string) => boolean;
export declare function problemOf(props: JsonObject, value: InputValue | null, numeric: boolean): InputProblem["code"] | undefined;
/** The components that offer their children as choices, and the component of such a child. */
export declare const PICKED: Readonly<Record<string, string>>;
/** A table offers its rows, tabs their tabs and a chart its points. A choice that is gone is not what the user sees, so it must not be sent. */
export declare function isOffered({ type, component: { definition }, props }: Shown, value: InputValue | null, isChild: (id: string) => boolean): boolean;
/** Checks the list of a button. undefined when an item has not exactly one verb with a legal name: such a button does nothing. */
export declare function readVerbs(value: unknown): readonly LocalVerb[] | undefined;
/** The value after one verb. The same value when the verb does not fit it. */
export declare function runVerb(verb: LocalVerb, now: Json | undefined): Json | undefined;
/** What an action sends for a control: what the user sees, as a number when the field is a number. */
export declare function inputArgument(value: InputValue | null, asNumber: boolean, asBoolean: boolean): Json;
export {};
