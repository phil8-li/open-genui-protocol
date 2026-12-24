import type { Catalog, ComponentDefinition, InputProblem, InputValue, Json, JsonObject, PropRule, ViewNode } from "./surface-types.ts";
export type Component = {
    definition: ComponentDefinition;
    rules: ReadonlyMap<string, PropRule>;
    required: readonly string[];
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
export type Resolved = {
    props: JsonObject;
    invalid: readonly string[];
};
/** Follows the bindings and leaves out what the component cannot use. Returns the same object when there is nothing to do. */
export declare function resolve(props: JsonObject, data: Json | undefined, rules: ReadonlyMap<string, PropRule>): Resolved;
export type Shown = Pick<ViewNode, "type" | "props" | "degraded"> & {
    component: Component;
    invalid: readonly string[];
};
/** The component and the properties to show. Unknown or unusable content becomes something that this consumer knows. */
export declare function show(type: string, raw: JsonObject, hasChildren: boolean, data: Json | undefined, components: Components): Shown;
/** The producer's value of the property that the user controls, in the form that a control holds. */
export declare function ownedValue(component: Component, props: JsonObject): InputValue | null;
export declare const holds: (component: Component, value: unknown) => value is InputValue;
export declare function problemOf(props: JsonObject, value: InputValue | null): InputProblem["code"] | undefined;
/** A table offers its rows and a chart its points. A choice that is gone is not what the user sees, so it must not be sent. */
export declare function isOffered({ type, component: { definition }, props }: Shown, value: InputValue | null, isRow: (id: string) => boolean): boolean;
/** What an action sends for a control: what the user sees, as a number when the field is a number. */
export declare function inputArgument(value: InputValue | null, asNumber: boolean, asBoolean: boolean): Json;
