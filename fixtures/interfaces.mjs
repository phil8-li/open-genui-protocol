// Synthetic protocol 2 fixtures for nine agent-generated interfaces.
// Each entry exports { id, title, events, steps, outline }.

const start = (surfaceId, root, meta) => ({
  v: 2,
  type: "surface.started",
  ...(meta ? { meta } : {}),
  data: { surfaceId, epoch: "e1", revision: 0, root },
})

const update = (surfaceId, baseRevision, patch, meta) => ({
  v: 2,
  type: "surface.updated",
  ...(meta ? { meta } : {}),
  data: { surfaceId, epoch: "e1", baseRevision, nextRevision: baseRevision + 1, patch },
})

const complete = (surfaceId, revision, meta) => ({
  v: 2,
  type: "surface.completed",
  ...(meta ? { meta } : {}),
  data: { surfaceId, epoch: "e1", revision },
})

export const interfaces = Object.freeze([
  Object.freeze({
    id: "streaming-form",
    title: "Streaming form",
    events: [
      start("streaming-form", {
        requires: ["field", "checkbox", "button"],
        data: { summary: "Total: $120", amount: 120 },
        children: [
          { id: "h", type: "heading", text: "Booking", level: 2 },
          {
            id: "form",
            type: "group",
            title: "Guest details",
            role: "form",
            layout: "stack",
            children: [
              { id: "name", type: "field", label: "Full name", kind: "text", required: true, placeholder: "Ada Lovelace" },
            ],
          },
          { id: "sum", type: "text", text: { $bind: "/summary" } },
          {
            id: "submit",
            type: "button",
            text: "Confirm booking",
            tone: "primary",
            action: { name: "book", args: { name: { $input: "name" }, amount: { $bind: "/amount" } } },
          },
        ],
      }),
      update("streaming-form", 0, [
        { op: "insert", parentId: "form", index: 1, node: { id: "email", type: "field", label: "Email", kind: "email", required: true } },
        { op: "insert", parentId: "form", index: 2, node: { id: "agree", type: "checkbox", label: "Accept terms", checked: false, required: true } },
        { op: "data", path: "/summary", value: "Total: $115" },
        { op: "data", path: "/amount", value: 115 },
      ]),
      complete("streaming-form", 1),
    ],
    steps: [
      { after: 0, input: ["name", "Ada Lovelace"] },
      { after: 1, input: ["email", "ada@example.org"] },
      { after: 1, input: ["agree", true] },
      { after: 2, act: "submit" },
    ],
    outline: [
      'heading #h "Booking"',
      'group #form "Guest details"',
      '  field #name "Full name" value="Ada Lovelace"',
      '  field #email "Email" value="ada@example.org"',
      '  checkbox #agree "Accept terms" value=true',
      'text #sum "Total: $115"',
      'button #submit "Confirm booking" action=book:done',
    ].join("\n"),
  }),

  Object.freeze({
    id: "interactive-chart",
    title: "Interactive chart",
    events: [
      start("interactive-chart", {
        requires: ["chart"],
        children: [
          { id: "h", type: "heading", text: "Weekly latency", level: 2 },
          {
            id: "lat",
            type: "chart",
            label: "p95 latency (ms)",
            kind: "bar",
            points: ["Mon", "Tue", "Wed", "Thu"],
            series: [{ name: "API", values: [12, 18, 14, 11] }],
            summary: "Peak on Tue at 18 ms",
            action: { name: "inspect_day", args: { point: { $input: "lat" } } },
          },
          { id: "note", type: "text", text: "Select a day to inspect." },
        ],
      }),
      update("interactive-chart", 0, [
        { op: "set", nodeId: "lat", props: { points: ["Mon", "Tue", "Wed", "Thu", "Fri"], series: [{ name: "API", values: [12, 18, 14, 11, 9] }], summary: "Lowest on Fri at 9 ms" } },
        { op: "set", nodeId: "note", props: { text: "Five days loaded." } },
      ]),
      complete("interactive-chart", 1),
    ],
    steps: [
      { after: 1, input: ["lat", "1"] },
    ],
    outline: [
      'heading #h "Weekly latency"',
      'chart #lat "p95 latency (ms)" value="1" action=inspect_day:ready',
      'text #note "Five days loaded."',
    ].join("\n"),
  }),

  Object.freeze({
    id: "dynamic-table",
    title: "Dynamic table",
    events: [
      start("dynamic-table", {
        requires: ["table", "row"],
        data: { r2Status: "Running" },
        children: [
          { id: "h", type: "heading", text: "Build jobs", level: 2 },
          {
            id: "jobs",
            type: "table",
            label: "Recent jobs",
            selectable: true,
            columns: [
              { key: "name", label: "Job", align: "start" },
              { key: "status", label: "Status", align: "end" },
            ],
            children: [
              { id: "r1", type: "row", cells: { name: "lint", status: "Passed" } },
              { id: "r2", type: "row", cells: { name: "test", status: { $bind: "/r2Status" } } },
            ],
          },
        ],
      }),
      update("dynamic-table", 0, [
        { op: "data", path: "/r2Status", value: "Passed" },
        { op: "insert", parentId: "jobs", index: 2, node: { id: "r3", type: "row", cells: { name: "pack", status: "Queued" } } },
      ]),
      complete("dynamic-table", 1),
    ],
    steps: [
      { after: 1, input: ["jobs", "r2"] },
    ],
    outline: [
      'heading #h "Build jobs"',
      'table #jobs "Recent jobs" value="r2"',
      '  row #r1 "lint | Passed"',
      '  row #r2 "test | Passed"',
      '  row #r3 "pack | Queued"',
    ].join("\n"),
  }),

  Object.freeze({
    id: "approval",
    title: "Approval",
    events: [
      start("approval", {
        requires: ["notice", "button"],
        children: [
          { id: "h", type: "heading", text: "Release approval", level: 2 },
          { id: "warn", type: "notice", text: "This promotes build 42 to staging.", tone: "warning" },
          {
            id: "actions",
            type: "group",
            layout: "row",
            gap: "small",
            children: [
              { id: "ok", type: "button", text: "Approve", tone: "primary", action: { name: "approve", key: "rel-42", args: { build: 42 } } },
              { id: "no", type: "button", text: "Reject", tone: "danger", action: { name: "reject", key: "rel-42-no", args: { build: 42 } } },
            ],
          },
        ],
      }),
      complete("approval", 0),
    ],
    steps: [
      { after: 1, act: "ok" },
    ],
    outline: [
      'heading #h "Release approval"',
      'notice #warn "This promotes build 42 to staging."',
      "group #actions",
      '  button #ok "Approve" action=approve:done',
      '  button #no "Reject" action=reject:ready',
    ].join("\n"),
  }),

  Object.freeze({
    id: "multi-step-workflow",
    title: "Multi-step workflow",
    events: [
      start("multi-step-workflow", {
        requires: ["progress", "field", "button"],
        children: [
          { id: "h", type: "heading", text: "Setup wizard", level: 2 },
          { id: "prog", type: "progress", label: "Step 1 of 2", value: 0.5, status: "running" },
          {
            id: "step",
            type: "group",
            title: "Project name",
            children: [
              { id: "proj", type: "field", label: "Name", kind: "text", required: true },
              { id: "next", type: "button", text: "Continue", tone: "primary", liveAction: true, action: { name: "next_step", args: { name: { $input: "proj" } } } },
            ],
          },
        ],
      }),
      update("multi-step-workflow", 0, [
        { op: "set", nodeId: "prog", props: { label: "Step 2 of 2", value: 1, status: "done" } },
        { op: "set", nodeId: "step", props: { title: "Review" } },
        { op: "remove", nodeId: "next" },
        { op: "insert", parentId: "step", index: 1, node: { id: "finish", type: "button", text: "Create", tone: "primary", action: { name: "create", args: { name: { $input: "proj" } } } } },
      ]),
      complete("multi-step-workflow", 1),
    ],
    steps: [
      { after: 0, input: ["proj", "demo-app"] },
      { after: 0, act: "next" },
    ],
    outline: [
      'heading #h "Setup wizard"',
      'progress #prog "Step 2 of 2"',
      'group #step "Review"',
      '  field #proj "Name" value="demo-app"',
      '  button #finish "Create" action=create:ready',
    ].join("\n"),
  }),

  Object.freeze({
    id: "live-dashboard",
    title: "Live dashboard",
    events: [
      start("live-dashboard", {
        requires: ["progress", "chart"],
        data: { rps: "1,240 req/s", err: "0.02% errors" },
        children: [
          { id: "h", type: "heading", text: "Service health", level: 2 },
          {
            id: "cards",
            type: "group",
            layout: "grid",
            columns: 2,
            gap: "medium",
            children: [
              { id: "m1", type: "text", text: { $bind: "/rps" }, tone: "positive" },
              { id: "m2", type: "text", text: { $bind: "/err" }, tone: "neutral" },
            ],
          },
          { id: "trend", type: "chart", label: "Throughput", kind: "line", points: ["t0", "t1", "t2"], series: [{ name: "RPS", values: [1100, 1200, 1240] }] },
          { id: "log", type: "text", text: "Started monitor." },
          { id: "refresh", type: "button", text: "Refresh", liveAction: true, action: { name: "refresh", repeat: true } },
        ],
      }),
      update("live-dashboard", 0, [
        { op: "data", path: "/rps", value: "1,310 req/s" },
        { op: "append", nodeId: "log", text: " Sample 2 ok." },
      ]),
    ],
    steps: [],
    outline: [
      'heading #h "Service health"',
      "group #cards",
      '  text #m1 "1,310 req/s"',
      '  text #m2 "0.02% errors"',
      'chart #trend "Throughput"',
      'text #log "Started monitor. Sample 2 ok."',
      'button #refresh "Refresh" action=refresh:ready',
    ].join("\n"),
  }),

  Object.freeze({
    id: "task-monitor",
    title: "Task monitor with two agents",
    events: [
      start("task-monitor", {
        requires: ["progress"],
        children: [
          { id: "h", type: "heading", text: "Parallel agents", level: 2 },
          {
            id: "agent-a",
            type: "group",
            title: "Planner",
            children: [
              { id: "pa", type: "progress", label: "Plan", value: 0.2, status: "running" },
              { id: "ta", type: "text", text: "Drafting" },
            ],
          },
          {
            id: "agent-b",
            type: "group",
            title: "Verifier",
            children: [
              { id: "pb", type: "progress", label: "Checks", value: 0.1, status: "running" },
              { id: "tb", type: "text", text: "Queued" },
            ],
          },
        ],
      }, { source: "coordinator", task: "run-9" }),
      update("task-monitor", 0, [
        { op: "set", nodeId: "pa", props: { value: 1, status: "done" } },
        { op: "append", nodeId: "ta", text: " complete" },
      ], { source: "agent-a", task: "t-plan" }),
      update("task-monitor", 1, [
        { op: "set", nodeId: "pb", props: { value: 1, status: "done" } },
        { op: "set", nodeId: "tb", props: { text: "All checks passed" } },
      ], { source: "agent-b", task: "t-verify" }),
      complete("task-monitor", 2, { source: "coordinator", task: "run-9" }),
    ],
    steps: [],
    outline: [
      'heading #h "Parallel agents"',
      'group #agent-a "Planner"',
      '  progress #pa "Plan"',
      '  text #ta "Drafting complete"',
      'group #agent-b "Verifier"',
      '  progress #pb "Checks"',
      '  text #tb "All checks passed"',
    ].join("\n"),
  }),

  Object.freeze({
    id: "comparison",
    title: "Comparison",
    events: [
      start("comparison", {
        requires: ["table", "row", "button"],
        children: [
          { id: "h", type: "heading", text: "Compare options", level: 2 },
          {
            id: "cols",
            type: "group",
            layout: "row",
            gap: "medium",
            children: [
              { id: "opt-a", type: "group", title: "Standard", children: [{ id: "a-desc", type: "text", text: "$10 / month" }] },
              { id: "opt-b", type: "group", title: "Fast", children: [{ id: "b-desc", type: "text", text: "$25 / month" }] },
            ],
          },
          {
            id: "matrix",
            type: "table",
            label: "Feature comparison",
            columns: [
              { key: "metric", label: "Metric", align: "start" },
              { key: "standard", label: "Standard", align: "end" },
              { key: "fast", label: "Fast", align: "end" },
            ],
            children: [
              { id: "m-lat", type: "row", cells: { metric: "Latency", standard: "120 ms", fast: "30 ms" } },
            ],
          },
          { id: "pick-b", type: "button", text: "Choose Fast", tone: "primary", action: { name: "select_plan", args: { plan: "fast" } } },
        ],
      }),
      complete("comparison", 0),
    ],
    steps: [],
    outline: [
      'heading #h "Compare options"',
      "group #cols",
      '  group #opt-a "Standard"',
      '    text #a-desc "$10 / month"',
      '  group #opt-b "Fast"',
      '    text #b-desc "$25 / month"',
      'table #matrix "Feature comparison"',
      '  row #m-lat "Latency | 120 ms | 30 ms"',
      'button #pick-b "Choose Fast" action=select_plan:ready',
    ].join("\n"),
  }),

  Object.freeze({
    id: "structured-result",
    title: "Structured result exploration",
    events: [
      start("structured-result", {
        requires: ["disclosure", "asset"],
        children: [
          { id: "h", type: "heading", text: "Analysis summary", level: 2 },
          { id: "ans", type: "text", text: "Found 2 anomalies" },
          {
            id: "details",
            type: "disclosure",
            label: "Raw evidence",
            open: false,
            children: [
              { id: "ev1", type: "text", text: "Spike at 14:02 UTC" },
              { id: "file", type: "asset", label: "Trace archive", uri: "https://example.org/traces/run-42.json", mediaType: "application/json", bytes: 4096, digest: "sha256:0123456789abcdef" },
            ],
          },
        ],
      }),
      update("structured-result", 0, [
        { op: "append", nodeId: "ans", text: " in region west." },
      ]),
      complete("structured-result", 1),
    ],
    steps: [
      { after: 2, input: ["details", true] },
    ],
    outline: [
      'heading #h "Analysis summary"',
      'text #ans "Found 2 anomalies in region west."',
      'disclosure #details "Raw evidence" value=true',
      '  text #ev1 "Spike at 14:02 UTC"',
      '  asset #file "Trace archive"',
    ].join("\n"),
  }),
])
