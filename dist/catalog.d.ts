import type { Catalog, PropRule } from "./surface-types.ts";
/** Properties that every component accepts. */
export declare const commonProps: {
    readonly hidden: Readonly<{
        type: "string" | "number" | "boolean" | "array" | "object" | "any";
        required?: boolean;
        enum?: readonly (string | number)[];
        min?: number;
        max?: number;
        maxLength?: number;
        items?: PropRule;
        fields?: Readonly<Record<string, PropRule>>;
    }>;
    readonly busy: Readonly<{
        type: "string" | "number" | "boolean" | "array" | "object" | "any";
        required?: boolean;
        enum?: readonly (string | number)[];
        min?: number;
        max?: number;
        maxLength?: number;
        items?: PropRule;
        fields?: Readonly<Record<string, PropRule>>;
    }>;
    readonly description: Readonly<{
        type: "string" | "number" | "boolean" | "array" | "object" | "any";
        required?: boolean;
        enum?: readonly (string | number)[];
        min?: number;
        max?: number;
        maxLength?: number;
        items?: PropRule;
        fields?: Readonly<Record<string, PropRule>>;
    }>;
    readonly live: Readonly<{
        type: "string" | "number" | "boolean" | "array" | "object" | "any";
        required?: boolean;
        enum?: readonly (string | number)[];
        min?: number;
        max?: number;
        maxLength?: number;
        items?: PropRule;
        fields?: Readonly<Record<string, PropRule>>;
    }>;
    readonly transition: Readonly<{
        type: "string" | "number" | "boolean" | "array" | "object" | "any";
        required?: boolean;
        enum?: readonly (string | number)[];
        min?: number;
        max?: number;
        maxLength?: number;
        items?: PropRule;
        fields?: Readonly<Record<string, PropRule>>;
    }>;
    readonly requires: {
        readonly type: "array";
        readonly items: Readonly<{
            type: "string" | "number" | "boolean" | "array" | "object" | "any";
            required?: boolean;
            enum?: readonly (string | number)[];
            min?: number;
            max?: number;
            maxLength?: number;
            items?: PropRule;
            fields?: Readonly<Record<string, PropRule>>;
        }>;
    };
    readonly fallback: {
        readonly type: "any";
    };
};
export declare const coreCatalog: Catalog;
