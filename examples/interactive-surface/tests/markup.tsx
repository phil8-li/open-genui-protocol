// Draws one interface of a session as text, with the components of the page and without a browser.
import { renderToStaticMarkup } from "react-dom/server"
import { Surface } from "@phil8-li/open-genui-protocol/react"
import { components, HostContext } from "../src/components.tsx"
import type { Host } from "../src/host.ts"

export const render = (host: Pick<Host, "session" | "lastAction">, surfaceId: string) => renderToStaticMarkup(
  <HostContext value={host}><Surface session={host.session} surfaceId={surfaceId} components={components} /></HostContext>)
