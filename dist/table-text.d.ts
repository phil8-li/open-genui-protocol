export declare const ENTITIES: Readonly<Record<string, string>>;
export declare const decode: (text: string) => string;
export declare const titled: (name: string) => string;
/** The cells of a line with pipes. `\|` is a pipe in a cell. */
export declare function cellsOf(line: string): string[];
/** `| --- | ---: |`, or undefined for any other line. */
export declare function readRule(line: string): ("start" | "end")[] | undefined;
/** A cell shows text, so the marks around words go, and of a link its label stays. */
export declare const plainText: (text: string) => string;
