import type { ReceiveResult, Scalar, SurfaceSession } from "./surface-types.ts";
export type TableWindowColumn = Readonly<{
    key: string;
    label: string;
    align?: "start" | "end";
    /** Pixels. Default 140. */
    width?: number;
}>;
export type TableWindowOptions = Readonly<{
    session: SurfaceSession;
    surfaceId: string;
    epoch?: string;
    /** The name of the grid. */
    label: string;
    /** 1 to 50. */
    columns: readonly TableWindowColumn[];
    /** 0 to 300,000. */
    rowCount: number;
    /** Rows from `start` up to `end`, without `end`. The cells are in the order of `columns`. undefined for a row that is not there yet. It must answer at
     * once: load in the background and call `refresh`. A text that is longer than `maxTextLength` of the session is cut and ends with "…". */
    readRows: (start: number, end: number) => readonly (readonly Scalar[] | undefined)[];
}>;
export type TableWindow = {
    readonly session: SurfaceSession;
    readonly surfaceId: string;
    readonly columns: readonly TableWindowColumn[];
    readonly rowCount: number;
    /** The first row in the surface, and the one after the last. Pinned rows are not counted. */
    readonly start: number;
    readonly end: number;
    /** The answer of the session to the last event, when the session refused it. Then the surface keeps its last good rows, or does not exist when the first
     * event was refused. undefined after a call that worked. Read it after `createTableWindow`, and when a method returns false. */
    readonly lastError: ReceiveResult | undefined;
    /** Makes these rows the content of the surface with one event. At most 120 rows. `pinned` names up to 2 rows that stay outside of them. */
    show(first: number, count: number, pinned?: readonly number[]): boolean;
    /** Rows of the host changed or arrived. Reads only those that the surface has now. */
    refresh(start?: number, end?: number): boolean;
    /** The list grew or shrank. */
    setRowCount(rowCount: number): boolean;
    /** Closes the surface. */
    dispose(): void;
};
export declare function windowCellKeys(columns: readonly TableWindowColumn[]): string[];
export declare function createTableWindow(options: TableWindowOptions): TableWindow;
