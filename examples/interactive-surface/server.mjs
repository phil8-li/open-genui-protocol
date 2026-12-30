// A small server on the loopback address: the built page, the event streams and the requests. All state is in memory.
import { realpathSync } from 'node:fs'
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { json } from "node:stream/consumers"
import { pipeline } from "node:stream/promises"
import { createFairSender, parseStreamRequest } from "@phil8-li/open-resumable-chat-stream/sender"
import { agentIds } from "./src/agents.ts"
import { createWorkspace } from "./src/workspace.ts"

const TYPES = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", svg: "image/svg+xml", webp: "image/webp", png: "image/png", json: "application/json" }
const MAX_BODY = 64 << 10

function seeded(seed) {
  let a = seed >>> 0
  return () => {
    a = a + 0x6d2b79f5 | 0
    let t = Math.imul(a ^ a >>> 15, 1 | a)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

export async function serve({ port = 5183, seed = 1, rows = 12, unreadable = [], root = new URL("dist/", import.meta.url) } = {}) {
  // The time makes each start a new process for the pages, also with the same seed.
  const workspace = createWorkspace({
    id: `s${seed}-${Date.now().toString(36)}`, random: seeded(seed), rows, unreadable,
    later: (ms, run) => void setTimeout(run, ms).unref(), // a waiting agent does not keep a closed server alive
  })
  const senders = new Map(), streams = new Set()
  let loseAnswer = false
  const known = agent => { if (!agentIds.includes(agent)) throw new Error("unknown agent"); return agent }

  /** Requests of a page. A result is sent as JSON. The service itself checks what an action may do. */
  const calls = {
    "/snapshot": ({ stream }) => workspace.snapshot(stream) ?? null,
    "/start": ({ agent }) => workspace.start(known(agent)),
    "/resend": ({ agent }) => workspace.resend(known(agent)),
    "/outcome": ({ id }) => workspace.service.outcome(id),
    "/actions"(action) {
      if (typeof action?.id !== "string" || typeof action.name !== "string" || typeof action.args !== "object" || !Number.isInteger(action.revision)) throw new Error("bad action")
      workspace.service.act(action)
    },
    // Only for this example: the menu "Test a failure".
    "/fault"({ kind, agent }) {
      if (kind === "cut") for (const response of streams) response.destroy()
      else if (kind === "lose-answer") loseAnswer = true
      else if (["normal", "slow", "silent"].includes(kind)) workspace.service.setMode(kind)
      else workspace.fault(known(agent), kind)
    },
  }

  async function stream(link, requests, response) {
    const sender = createFairSender({ resolve: workspace.resolve, onCancel: agent => { if (agentIds.includes(agent)) workspace.cancel(agent) } })
    senders.set(link, sender)
    streams.add(response)
    for (const request of requests) sender.request(request)
    response.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" }).flushHeaders()
    response.write("\n") // the page knows at once that the connection works
    response.on("close", () => sender.close())
    await pipeline(sender, response).catch(() => {})
    senders.delete(link)
    streams.delete(response)
  }

  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://localhost"), link = searchParams.get("link")
    try {
      if (request.method === "GET") {
        const name = pathname === "/" ? "index.html" : pathname.slice(1)
        if (!/^[\w-]+(\/[\w-]+)*\.\w+$/.test(name)) return response.writeHead(404).end()
        const body = await readFile(new URL(name, root)).catch(() => undefined)
        return response.writeHead(body ? 200 : 404, { "content-type": TYPES[name.split(".").at(-1)] ?? "text/plain", "cache-control": "no-cache" }).end(body)
      }
      // Another site can send a form to this address, but not JSON.
      if (!/^application\/json *(;|$)/i.test(request.headers["content-type"] ?? "") || Number(request.headers["content-length"] ?? Infinity) > MAX_BODY) return response.writeHead(415).end()
      const body = await json(request)
      if (pathname === "/streams") return await stream(link, body.map(parseStreamRequest), response)
      if (pathname === "/requests") {
        senders.get(link)?.request(parseStreamRequest(body))
        return response.writeHead(senders.has(link) ? 204 : 404).end()
      }
      if (!Object.hasOwn(calls, pathname)) return response.writeHead(404).end()
      const result = calls[pathname](body)
      if (pathname === "/actions" && loseAnswer) { loseAnswer = false; return response.destroy() }
      response.writeHead(result === undefined ? 204 : 200, { "content-type": "application/json" }).end(result === undefined ? undefined : JSON.stringify(result))
    } catch {
      if (!response.headersSent) response.writeHead(400)
      response.end()
    }
  })
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve))
  return { workspace, url: `http://127.0.0.1:${server.address().port}/`, cut: () => calls["/fault"]({ kind: "cut" }), close() { for (const agent of workspace.agents()) workspace.cancel(agent); server.closeAllConnections(); server.close() } }
}

if (realpathSync(process.argv[1] || '.') === import.meta.filename) {
  const option = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? fallback : process.argv[at + 1] }
  const { url } = await serve({ seed: Number(option("seed", 1)), rows: Number(option("rows", 12)), unreadable: option("unreadable", "").split(",").filter(Boolean) })
  console.log(`Open ${url}`)
}
