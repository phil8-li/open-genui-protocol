import { type ComponentType, type ReactElement, type ReactNode } from "react";
import type { SurfaceInfo, SurfaceSession, SurfaceView, ViewNode } from "./surface-types.ts";
export declare function useSurface(session: SurfaceSession, surfaceId: string): SurfaceInfo | undefined;
export declare function useSurfaceNode(session: SurfaceSession, surfaceId: string, nodeId: string): ViewNode | undefined;
export declare function useSurfaceChildren(session: SurfaceSession, surfaceId: string, nodeId: string): readonly string[];
export type SurfaceComponentProps = {
    node: ViewNode;
    view: SurfaceView;
    children?: ReactNode;
};
export declare function Surface(props: {
    session: SurfaceSession;
    surfaceId: string;
    components: Readonly<Record<string, ComponentType<SurfaceComponentProps>>>;
    fallback?: ComponentType<SurfaceComponentProps>;
    /** Draws the message of a failed surface in place of the default alert. Return null when the page says it already. */
    renderAlert?: (info: SurfaceInfo) => ReactNode;
}): ReactElement | null;
export { ComparableTableCard, type ComparableTableCardProps } from "./react-comparable-table.ts";
export { VirtualizedTable, type VirtualizedTableProps } from "./react-virtual-table.ts";
export { createTableWindow, type TableWindow, type TableWindowColumn, type TableWindowOptions } from "./table-window.ts";
