# Interactive surface

Four agents update one page over one connection while a person works in it. A trip planner adds hotels to a form while you type, a cost watcher changes a table and a chart, an approval desk waits for an answer, and a route guide asks for a map that this page does not have.

It shows how five packages work together through their public entries. It is an example, not a dependency of any of them. All content is invented, and nothing leaves your machine.

## Run it

You need Node.js 24 or newer.

```sh
npm ci
npm start
```

Open `http://127.0.0.1:5183/` and press **Start the agents**. Type a name, choose a hotel, and reload the page in the middle. **Test a failure** at the end of the page cuts the connection, loses an answer, or floods the page.

| Command | What it does |
| --- | --- |
| `npm start -- --seed 7 --rows 1000 --unreadable route` | Other prices, a longer table, and an agent that sends nothing readable |
| `npm test` | Every fault on its own, the page in Chromium, and 150 random schedules |
| `npm run stress -- --rounds 5000 --seed 1` | The invariants over many random schedules, without a browser |
| `npm run bench` | Times from an event to the painted frame, and the bytes of the first load |

`npm test` looks for a Chromium of Playwright on macOS, then for `/usr/bin/google-chrome`. Set `CHROME_BIN` for another one.

## How data flows

```text
 agents.ts ──▶ workspace.ts ──▶ one log per agent ──▶ fair sender ─┐
 (what they say)     ▲                                             │ one connection
                     │ result event                                ▼
               service.ts ◀── request with an id ◀── host.ts ◀── stream session
               (checks, ledger)                        │
                                                       ▼
                                     surface session ──▶ components.tsx ──▶ page.tsx
```

Read `src/host.ts` first. It has the connection, the saved state and the requests, and no React.

| File | Content |
| --- | --- |
| `src/host.ts` | The page without a screen. The tests run it as it is. |
| `src/components.tsx` | Which design-system component draws each component that an agent may use |
| `src/page.tsx`, `src/page.css` | The strip of agents, the cards, the empty and the error state |
| `src/workspace.ts`, `src/agents.ts` | The agents, their logs, snapshots and faults |
| `src/service.ts` | The service that checks and runs requests |
| `server.mjs`, `src/http.ts` | The same calls over HTTP on the loopback address |

| Package | What it does here |
| --- | --- |
| Open Resumable Chat Stream | One log per agent, a fair sender, one session that reconnects, cursors |
| Open GenUI Protocol | Order, interfaces, the person's values, conflicts, action ids, checkpoint |
| Open Design System | Button, Input, Textarea, Collapsible, the task strip, tokens |
| Open Icon Library | A sprite with only the icons that the source names |
| Open Illustration | Two scenes, chosen by meaning in `build.mjs`. No drawing means failure, so the error state asks for one about going on. |

## Who owns which state

| State | Owner | After a reload |
| --- | --- | --- |
| Content of an interface | The agent. The page has a copy. | From the checkpoint, then the events after the saved place |
| What the person typed, chose and opened | The surface session | From the checkpoint |
| Focus, selection, scroll positions | The page | Saved beside the checkpoint |
| The place in each stream | `host.ts` | In the same write as the checkpoint, so no event is lost or counted twice |
| A cancel that the server does not know yet | `host.ts` | Saved in that write, and sent again |
| Which request ran | The ledger of the service | The page asks for the outcome of each open request |
| Prices | The service compares each answer with the present offer | |

Saved state is in `sessionStorage`: each tab has its own, and a copied tab starts with the same one. Two such pages make the same id for the same request, so the service runs it once.

## What must always hold

`npm test` and `npm run stress` print one line for each, with the number of checks.

1. What the person typed, chose and opened stays. The browser test adds focus, selection and scroll positions.
2. When the agent proposes another value, the page shows both and asks.
3. The service runs each accepted request once, only after a press, and one for each offer. It refuses wrong values, also when they did not come from this page.
4. Each request shows the answer of the service, or that there is none yet.
5. An answer to an old offer is refused with a reason, and the page keeps showing that reason after the new offer.
6. The tree equals the state of the agent, and a fresh render of it. A component that the page does not have shows its words.
7. The strip shows the state that the agent has.
8. An agent that fails, floods or is cancelled does not hold back the others.

## What each fault does

| Fault | What the person sees |
| --- | --- |
| The connection breaks at any event | "Reconnecting. Your input is kept". The page continues after the last event. |
| An event comes twice or late | Nothing. The session puts events in order. |
| An agent never stops | The others go on. The page works on events for 6 ms in a frame, and the rest waits on the server. When the log is too short, the page loads a snapshot. |
| An agent sends an invalid event | The last good state stays, and the page asks for the present state. After more than four such requests in a short time, the agent is stopped with a reason and can start again. |
| An agent sends nothing readable | An error scene with one button |
| The answer of the service is lost | The page asks the service what happened to that id |
| The request itself is lost | The same as for no answer. "The service has not seen it" is no proof, because another page can send the same request. |
| The service never answers | After 10 seconds "No answer yet. You can send it again: it runs only once." |
| The offer changed on the way | A refusal with the price that the person agreed to, beside the new one |
| Two pages with one session | One request runs, and both show the result |
| The service has no room for more requests | "The service takes no new requests now. Nothing was done." The old answers stay. |
| The tab crashes | After the reload, all is there except what the person did in the last quarter of a second. A request is saved before it is sent. |
| The browser blocks or fills its storage | The page works, and says that a reload loses the input |
| The server starts again | New runs of the agents. The person's values stay. |

## What a real host still has to do

- **Know who asks.** The service checks the name, the values and the offer. It does not check a person or a right.
- **Store the ledger and the logs.** They are in memory here. The ledger must live as long as a page can send an id again. This one refuses new requests with a reason when it has 5,000 ids, and never forgets one.
- **Protect the saved state.** It has what the person typed.
- **Limit its clients.** This server listens on the loopback address only, and accepts 64 KiB for each request.
- Remove the menu "Test a failure" and the call behind it.

## Limits

- Tested in Chromium. Firefox, Safari, phones and screen readers are not tested. The tests check names, contrast and announcements with a script, not with a person.
- The table is not virtualized, and a table with many columns can be wider than a phone.
- With twice the text size nothing leaves its card. The buttons and fields follow the text size of the browser, but the other text only follows its zoom or `--native-text-scale`, because the design system gives that text in pixels.
- The chart draws one series.
- The design system has no select, table, checkbox or chart. `page.css` gives the native elements its tokens.
