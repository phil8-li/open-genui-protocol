// The real workspace and the real host, joined in memory, with a seeded network between them and a clock that the test moves.
import { createFairSender } from "@phil8-li/open-resumable-chat-stream/sender"
import { createWorkspace } from "../src/workspace.ts"
import { createHost } from "../src/host.ts"
import { agentIds } from "../src/agents.ts"

export function seeded(seed) {
  let a = seed >>> 0
  return () => {
    a = a + 0x6d2b79f5 | 0
    let t = Math.imul(a ^ a >>> 15, 1 | a)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}
export const turn = () => new Promise(resolve => setImmediate(resolve))

export function createWorld({ seed = 1, rows = 12, unreadable } = {}) {
  let now = 0, order = 0
  const timers = []
  let events = 0
  const later = (ms, run) => { const timer = { at: now + ms, order: order++, run }; timers.push(timer); return timer }
  const workspace = createWorkspace({ id: `w${seed}`, random: seeded(seed), rows, unreadable, later })
  const net = { offline: false, loseAnswers: 0, loseRequests: 0, doubleRequests: 0, calls: 0 }
  const links = new Set()
  const pages = new Set()

  /** Without a network nobody tries again, so the world comes to rest. */
  const online = async () => { do await turn(); while (net.offline && pages.size > 0) }

  async function call(run, { lossy = false } = {}) {
    if (net.offline) throw new Error("offline")
    net.calls++
    try {
      await turn()
      if (net.offline || (lossy && net.loseRequests > 0 && net.loseRequests--)) throw new Error("not sent")
      const result = run()
      if (lossy && net.doubleRequests > 0 && net.doubleRequests--) run()
      await turn()
      if (net.offline || (lossy && net.loseAnswers > 0 && net.loseAnswers--)) throw new Error("no answer")
      return structuredClone(result)
    } finally { net.calls-- }
  }

  const api = {
    async connect(requests, signal) {
      await turn()
      if (net.offline) throw new Error("offline")
      const sender = createFairSender({ resolve: workspace.resolve, onCancel: workspace.cancel, signal, heartbeatMs: 0 })
      for (const request of requests) sender.request(request)
      const link = { cutAfter: Infinity, cut: () => { link.cutAfter = 0; sender.close() } }
      links.add(link)
      async function* source() {
        try {
          yield new Uint8Array([10])
          for await (const page of sender) {
            await turn()
            if (page.length >= link.cutAfter) {
              yield page.slice(0, link.cutAfter)
              throw new Error("cut")
            }
            link.cutAfter -= page.length
            yield page
          }
          throw new Error("cut")
        } finally { links.delete(link); sender.close() }
      }
      return { source: source(), send: async request => { if (net.offline) throw new Error("offline"); sender.request(request) } }
    },
    snapshot: stream => call(() => workspace.snapshot(stream)),
    start: agent => call(() => workspace.start(agent, false)),
    resend: agent => call(() => workspace.resend(agent)),
    act: action => call(() => workspace.service.act(structuredClone(action)), { lossy: true }),
    outcome: id => call(() => workspace.service.outcome(id)),
  }

  const world = {
    workspace, net, links, pages, agentIds,
    /** Opens a page. Pass the storage of a closed page to reload it. */
    open(storage = new Map(), options = {}) {
      const host = createHost({
        api, saveMs: 0, pauseMs: 0,
        storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => void storage.set(key, value) },
        retry: { next: () => 0, progress() {}, wait: online },
        pace: () => ++events % 32 ? undefined : turn(),
        clock: { now: () => now, schedule(run, ms) { const timer = later(ms, run); return () => { timer.run = () => {} } } },
        ...options,
      })
      const page = { host, storage, spoken: [] }
      let count = 0
      host.subscribe(() => {
        const { message } = host.status()
        if (message.count !== count) { count = message.count; page.spoken.push(message.text) }
      })
      pages.add(page)
      return page
    },
    close(page, { save = true } = {}) {
      if (save) page.host.save()
      page.host.close()
      pages.delete(page)
      return page.storage
    },
    async advance(ms) {
      await world.settle()
      const end = now + ms
      for (;;) {
        timers.sort((a, b) => a.at - b.at || a.order - b.order)
        if (!timers.length || timers[0].at > end) break
        const timer = timers.shift()
        now = timer.at
        timer.run()
        await world.settle()
      }
      now = end
      await world.settle()
    },
    /** Waits until nothing moves without the clock. */
    async settle() {
      let last = "", same = 0
      for (let i = 0; i < 20_000; i++) {
        await turn()
        const state = [net.calls, links.size]
        for (const { host } of pages) {
          const { framesDelivered, bytesDecoded, queuedFrames, reconnects } = host.streams.stats()
          state.push(framesDelivered, bytesDecoded, queuedFrames, reconnects)
        }
        const next = state.join()
        same = next === last && net.calls === 0 ? same + 1 : 0
        last = next
        if (same >= 8) return
      }
      throw new Error("The world does not come to rest")
    },
    dispose() { for (const page of [...pages]) world.close(page, { save: false }) },
  }
  return world
}
