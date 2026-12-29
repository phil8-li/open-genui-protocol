import { DocumentLink } from "@phil8-li/open-design-system/react/document-link"
import { ProposalBlock, type ProposalPart, type ProposalState } from "@phil8-li/open-design-system/react/proposal-block"
import { useSurface, useSurfaceNode } from "@phil8-li/open-genui-protocol/react"
import type { ActionView, SurfaceInfo, SurfaceSession } from "@phil8-li/open-genui-protocol/surface"

export type PlanProposalProps = Readonly<{
  session: SurfaceSession
  surfaceId: string
  parts: readonly ProposalPart[]
  onRefresh: () => void
  onTriggerAdd?: () => void
}>

function mapState(action: ActionView | undefined, info: SurfaceInfo | undefined): ProposalState {
  if (info?.waiting === "snapshot") return "conflict"
  if (!action) return "unavailable"
  switch (action.state) {
    case "ready":
      return "ready"
    case "pending":
      return "working"
    case "done":
      return "done"
    case "failed":
      return "failed"
    case "unknown":
      return "conflict"
    case "off":
    default:
      return "unavailable"
  }
}

export function PlanProposal({ session, surfaceId, parts, onRefresh, onTriggerAdd }: PlanProposalProps) {
  const info = useSurface(session, surfaceId)
  const summaryNode = useSurfaceNode(session, surfaceId, "summary")
  const addNode = useSurfaceNode(session, surfaceId, "add")
  const undoNode = useSurfaceNode(session, surfaceId, "undo")
  const view = session.surface(surfaceId)

  if (!info || !view || !addNode) return null

  const state = mapState(addNode.action, info)
  const summaryText = typeof summaryNode?.props.text === "string" ? summaryNode.props.text : "Reading list update"
  const statusText = addNode.action?.message ?? summaryText

  const triggerAdd = () => {
    if (onTriggerAdd) {
      onTriggerAdd()
    } else {
      view.act("add")
    }
  }

  const triggerUndo = () => {
    if (undoNode) view.act("undo")
  }

  return (
    <div className="proposal-stack" data-proposal-surface={surfaceId}>
      <div className="proposal-header">
        <span className="quiet" data-testid="plan-summary">{summaryText}</span>
        <DocumentLink
          documents={[{ href: "#reading-list", title: "Reading list" }]}
          header
        />
      </div>
      <ProposalBlock
        label="Proposed reading list update"
        parts={parts}
        state={state}
        status={statusText}
        primary={{
          label: typeof addNode.props.text === "string" ? addNode.props.text : "Add to reading list",
          onSelect: triggerAdd,
        }}
        onUndo={triggerUndo}
        onRetry={triggerAdd}
        onRefresh={onRefresh}
        link={{ href: "#reading-list", label: "Open reading list" }}
      />
    </div>
  )
}
