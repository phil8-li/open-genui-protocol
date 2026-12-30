import { type ReactElement } from "react";
import { type TableWindow } from "./table-window.ts";
export type VirtualizedTableProps = Readonly<{
    window: TableWindow;
    /** Pixels of the whole grid. Default 480. */
    height?: number;
    /** Pixels, 24 to 48. Default 36. */
    rowHeight?: number;
    /** Default: English. */
    announce?: (first: number, last: number, total: number) => string;
}>;
export declare function defaultAnnounce(first: number, last: number, total: number): string;
export declare function VirtualizedTable(props: VirtualizedTableProps): ReactElement;
