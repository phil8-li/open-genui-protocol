export * from "./events.ts";
export type Item = {
    id: string;
    type: "heading" | "text" | "button";
    text: string;
};
export type State = {
    id: string;
    revision: number;
    status: "streaming" | "completed" | "failed";
    items: readonly Item[];
};
/** Apply a complete event atomically. One root list per surface. */
export declare function apply(previous: State | undefined, raw: unknown): State;
export declare function render(root: HTMLElement, state: State, onSelect: (id: string) => void): void;
