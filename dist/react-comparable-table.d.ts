import { type ReactElement, type ReactNode } from "react";
import type { PlainTableModel } from "./plain-table-types.ts";
import type { SurfaceInfo, SurfaceSession } from "./surface-types.ts";
export type ComparableTableCardProps = Readonly<{
    /** What a screen reader hears after a sort. Default: English. `sort` is "none" for the original order. */
    announce?: (column: string, sort: "ascending" | "descending" | "none") => string;
    /** Draws the message of a failed surface in place of the default alert. Return null when the page says it already. */
    renderAlert?: (info: SurfaceInfo) => ReactNode;
}> & (Readonly<{
    table: PlainTableModel;
    session?: undefined;
    surfaceId?: undefined;
    nodeId?: undefined;
}>
/** Follows the surface. `nodeId` names the table. Default: the first `table` in document order. */
 | Readonly<{
    session: SurfaceSession;
    surfaceId: string;
    nodeId?: string;
    table?: undefined;
}>);
export declare function ComparableTableCard(props: ComparableTableCardProps): ReactElement | null;
