// Bare Protocol 2 event feed with a cursor, mid-stream cut, and reconnect replay.
// No custom chat envelope is invented here; when open-resumable-chat-stream PR #1
// merges examples/reply-profile/ to main, this single module can be swapped for it.

export function createEventFeed(events) {
  const log = [...events]
  let dropped = false

  return {
    get length() {
      return log.length
    },
    /**
     * Streams events from `from` (inclusive).
     * When `cutAfter` is provided, disconnects immediately after delivering that many events
     * and returns `{ connected: false, cursor }` where `cursor` intentionally rewinds by 1
     * so the subsequent reconnect replays the last delivered event (proving idempotency).
     */
    connect(from, onEvent, { cutAfter } = {}) {
      let delivered = 0
      let index = Math.max(0, from)
      while (index < log.length) {
        onEvent(log[index], index)
        delivered += 1
        index += 1
        if (typeof cutAfter === "number" && !dropped && delivered >= cutAfter) {
          dropped = true
          // Rewind cursor by 1 so reconnect replays the last event on purpose.
          return { connected: false, cursor: Math.max(0, index - 1), delivered }
        }
      }
      return { connected: true, cursor: index, delivered }
    },
    resetCut() {
      dropped = false
    },
  }
}
