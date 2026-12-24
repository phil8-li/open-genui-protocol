// The server calls of the page over HTTP: one long answer with events, and short requests beside it.
import type { StreamRequest } from "@phil8-li/open-resumable-chat-stream"
import { fromReadableStream } from "@phil8-li/open-resumable-chat-stream/adapters"
import type { Api } from "./host.ts"

export async function post(path: string, body: unknown, signal?: AbortSignal) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response
}
const ask = async (path: string, body: unknown) => (await post(path, body)).json()

export const httpApi: Api = {
  async connect(requests, signal) {
    const link = crypto.randomUUID()
    const { body } = await post(`/streams?link=${link}`, requests, signal)
    return { source: fromReadableStream(body!), send: async (request: StreamRequest) => { await post(`/requests?link=${link}`, request, signal) } }
  },
  snapshot: async stream => await ask("/snapshot", { stream }) ?? undefined,
  start: async agent => { await post("/start", { agent }) },
  resend: async agent => { await post("/resend", { agent }) },
  act: async (action, signal) => { await post("/actions", action, signal) },
  outcome: id => ask("/outcome", { id }),
}
