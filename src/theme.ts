import { isSafeCssValue, SANDBOX_BASE_CSS, SANDBOX_TOKENS } from "./sandbox-css.ts"

export type ThemeTokens = Readonly<Record<`--genui-${string}`, string>>

export type ThemeTokenSet = Readonly<{
  light: ThemeTokens
  dark: ThemeTokens
  shared: ThemeTokens
}>

export type ThemeOverrides = Readonly<{
  light?: Partial<ThemeTokens>
  dark?: Partial<ThemeTokens>
  shared?: Partial<ThemeTokens>
}>

const freeze = Object.freeze

const SHARED_TOKENS: ThemeTokens = freeze({
  "--genui-font": 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  "--genui-font-mono": 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  "--genui-space-1": "4px",
  "--genui-space-2": "8px",
  "--genui-space-3": "12px",
  "--genui-space-4": "16px",
  "--genui-space-5": "24px",
  "--genui-space-6": "32px",
  "--genui-radius-sm": "6px",
  "--genui-radius": "8px",
  "--genui-radius-lg": "12px",
  "--genui-radius-pill": "999px",
  "--genui-touch": "44px",
  "--genui-text-sm": "13px",
  "--genui-text-md": "15px",
  "--genui-text-lg": "17px",
  "--genui-text-xl": "22px",
  "--genui-text-metric": "28px",
  "--genui-ease": "cubic-bezier(0.2, 0, 0, 1)",
  "--genui-duration-state": "140ms",
  "--genui-duration-panel": "220ms",
})

const LIGHT_TOKENS: ThemeTokens = freeze({
  "--genui-surface": "#ffffff",
  "--genui-sunken": "#f3f4f7",
  "--genui-ink": "#111318",
  "--genui-ink-soft": "#525866",
  "--genui-line": "rgba(17, 19, 24, 0.12)",
  "--genui-control": "#7a8090",
  "--genui-accent": "#5b21b6",
  "--genui-on-accent": "#ffffff",
  "--genui-accent-soft": "#ede9fe",
  "--genui-positive": "#00685c",
  "--genui-positive-soft": "#e6f5f2",
  "--genui-negative": "#ac2337",
  "--genui-negative-soft": "#fcecef",
  "--genui-warning": "#8a4b00",
  "--genui-warning-soft": "#fdf3e3",
  "--genui-info": "#164cc7",
  "--genui-info-soft": "#eaf1ff",
  "--genui-shadow": "0 1px 2px rgba(17, 19, 24, 0.05), 0 4px 12px rgba(17, 19, 24, 0.04)",
})

const DARK_TOKENS: ThemeTokens = freeze({
  "--genui-surface": "#171a21",
  "--genui-sunken": "#1f232c",
  "--genui-ink": "#f2f3f7",
  "--genui-ink-soft": "#a9b0be",
  "--genui-line": "rgba(242, 243, 247, 0.14)",
  "--genui-control": "#767e8e",
  "--genui-accent": "#b79cf7",
  "--genui-on-accent": "#1b1033",
  "--genui-accent-soft": "#2b2147",
  "--genui-positive": "#5fd0bd",
  "--genui-positive-soft": "#15332f",
  "--genui-negative": "#ff8f9c",
  "--genui-negative-soft": "#3a1c24",
  "--genui-warning": "#f0b35e",
  "--genui-warning-soft": "#382814",
  "--genui-info": "#8fb4ff",
  "--genui-info-soft": "#192847",
  "--genui-shadow": "none",
})

export const themeTokens: ThemeTokenSet = freeze({
  light: LIGHT_TOKENS,
  dark: DARK_TOKENS,
  shared: SHARED_TOKENS,
})

export const GENUI_THEME_TOKENS: ThemeTokenSet = themeTokens

function mergeTokens(base: ThemeTokens, extra?: Partial<ThemeTokens>): Record<string, string> {
  const out: Record<string, string> = { ...base }
  if (!extra) return out
  for (const key of Object.keys(extra)) {
    if (!Object.hasOwn(base, key)) continue
    const val = extra[key as `--genui-${string}`]
    if (isSafeCssValue(val)) out[key] = val.trim()
  }
  return out
}

function serializeDecls(map: Record<string, string>): string {
  let out = ""
  for (const key of Object.keys(map)) out += `${key}:${map[key]};`
  return out
}

const COMPONENT_RULES = [
  // Surface root and core box sizing
  `:where([data-surface-id]:not([data-node-id])){container-type:inline-size;display:flex;flex-direction:column;gap:var(--genui-space-4);color:var(--genui-ink);font-family:var(--genui-font);font-size:var(--genui-text-md);line-height:1.55;box-sizing:border-box;-webkit-font-smoothing:antialiased;}`,
  `:where([data-surface-id]) :where(*,*::before,*::after){box-sizing:border-box;}`,
  `:where([data-surface-id][hidden]),:where([data-surface-id]) :where([hidden]){display:none;}`,
  `:where([data-surface-id]) :where(:focus-visible){outline:2px solid var(--genui-accent);outline-offset:2px;}`,
  `:where([data-surface-id]) :where([data-surface-alert]){padding:var(--genui-space-3) var(--genui-space-4);border-radius:var(--genui-radius);border:1px solid var(--genui-negative);background:var(--genui-negative-soft);color:var(--genui-negative);font-size:var(--genui-text-sm);}`,
  `:where([data-surface-id]) :where([data-surface-fallback]),:where([data-surface-id]) :where([data-fallback="true"]){margin:0;color:var(--genui-ink-soft);font-size:var(--genui-text-sm);}`,

  // group (stack, row, grid, scroll)
  `:where([data-node-type="group"]){display:flex;flex-direction:column;gap:var(--genui-space-2);min-width:0;container-type:inline-size;}`,
  `:where([data-node-type="group"]>[data-part="title"]){font-size:var(--genui-text-lg);line-height:1.4;font-weight:600;color:var(--genui-ink);margin:0;}`,
  `:where([data-node-type="group"]>[data-slot]){display:flex;flex-direction:column;gap:var(--genui-space-3);min-width:0;}`,
  `:where([data-node-type="group"][data-layout="row"]>[data-slot]){flex-direction:row;flex-wrap:wrap;align-items:baseline;}`,
  // A control with its label above it stands on the same line as the buttons beside it.
  `:where([data-node-type="group"][data-layout="row"]>[data-slot]:has(>:is([data-node-type="stepper"],[data-node-type="field"],[data-node-type="slider"]))){align-items:flex-end;}`,
  `:where([data-node-type="group"][data-layout="grid"]>[data-slot]){display:grid;grid-template-columns:repeat(var(--genui-columns,2),minmax(0,1fr));align-items:start;}`,
  `:where([data-node-type="group"][data-gap="none"]>[data-slot]){gap:0;}`,
  `:where([data-node-type="group"][data-gap="small"]>[data-slot]){gap:var(--genui-space-2);}`,
  `:where([data-node-type="group"][data-gap="large"]>[data-slot]){gap:var(--genui-space-5);}`,
  `:where([data-node-type="group"][data-scroll="true"]){overflow:auto;max-height:280px;padding:var(--genui-space-3);border:1px solid var(--genui-line);border-radius:var(--genui-radius);background:var(--genui-surface);}`,
  `@container (max-width:440px){:where([data-node-type="group"][data-layout="grid"]>[data-slot]){grid-template-columns:minmax(0,1fr);}}`,

  // heading & text
  `:where([data-node-type="heading"]){margin:0;color:var(--genui-ink);font-weight:600;text-wrap:balance;letter-spacing:-0.015em;}`,
  `:where([data-node-type="heading"]:is(h1,h2)){font-size:var(--genui-text-xl);line-height:1.25;}`,
  `:where([data-node-type="heading"]:is(h3)){font-size:var(--genui-text-lg);line-height:1.4;}`,
  `:where([data-node-type="heading"]:is(h4,h5,h6)){font-size:var(--genui-text-md);line-height:1.45;}`,
  `:where([data-node-type="text"]){margin:0;color:var(--genui-ink);font-size:var(--genui-text-md);line-height:1.55;text-wrap:pretty;}`,
  `:where([data-node-type="text"][data-tone="muted"]),:where([data-node-type="text"][data-tone="soft"]){color:var(--genui-ink-soft);}`,
  `:where([data-node-type="text"][data-tone="positive"]){color:var(--genui-positive);}`,
  `:where([data-node-type="text"][data-tone="negative"]){color:var(--genui-negative);}`,
  `:where([data-node-type="text"][data-tone="warning"]){color:var(--genui-warning);}`,
  `:where([data-node-type="text"][data-tone="info"]){color:var(--genui-info);}`,

  // notice
  `:where([data-node-type="notice"]){padding:var(--genui-space-3) var(--genui-space-4);border-radius:var(--genui-radius);border:1px solid var(--genui-line);border-inline-start:3px solid var(--genui-info);background:var(--genui-surface);color:var(--genui-ink);font-size:var(--genui-text-sm);line-height:1.5;}`,
  `:where([data-node-type="notice"][data-tone="success"]){border-inline-start-color:var(--genui-positive);}`,
  `:where([data-node-type="notice"][data-tone="warning"]){border-inline-start-color:var(--genui-warning);}`,
  `:where([data-node-type="notice"][data-tone="error"]){border-inline-start-color:var(--genui-negative);border-color:var(--genui-negative);color:var(--genui-negative);}`,

  // button
  `:where([data-node-type="button"]){display:inline-flex;flex-wrap:wrap;align-items:center;gap:var(--genui-space-2);}`,
  `:where([data-surface-id]) :where(button){display:inline-flex;align-items:center;justify-content:center;gap:var(--genui-space-2);min-height:var(--genui-touch);min-width:var(--genui-touch);padding:0 var(--genui-space-4);font:inherit;font-size:var(--genui-text-md);font-weight:500;line-height:1.2;border-radius:var(--genui-radius);border:1px solid var(--genui-control);background:var(--genui-surface);color:var(--genui-ink);cursor:pointer;transition:transform var(--genui-duration-state) var(--genui-ease),opacity var(--genui-duration-state) var(--genui-ease);}`,
  `:where([data-surface-id]) :where(button[data-tone="primary"]){background:var(--genui-accent);border-color:var(--genui-accent);color:var(--genui-on-accent);}`,
  `:where([data-surface-id]) :where(button[data-tone="danger"]){background:var(--genui-negative);border-color:var(--genui-negative);color:var(--genui-on-accent);}`,
  `:where([data-surface-id]) :where(button:not(:disabled):not([aria-disabled="true"]):active){transform:scale(0.97);}`,
  `:where([data-surface-id]) :where(button:disabled),:where([data-surface-id]) :where(button[aria-disabled="true"]){opacity:0.52;cursor:not-allowed;}`,

  // field, checkbox, disclosure, progress
  `:where([data-node-type="field"]),:where([data-node-type="checkbox"]),:where([data-node-type="progress"]),:where([data-node-type="slider"]),:where([data-node-type="stepper"]){display:flex;flex-direction:column;gap:var(--genui-space-1);min-width:0;}`,
  `:where([data-surface-id]) :where(label){font-size:var(--genui-text-sm);line-height:1.45;font-weight:500;color:var(--genui-ink);}`,
  `:where([data-surface-id]) :where([data-field-control]:not([type="range"])){min-height:var(--genui-touch);width:100%;padding:var(--genui-space-2) var(--genui-space-3);font:inherit;font-size:var(--genui-text-md);line-height:1.45;border-radius:var(--genui-radius);border:1px solid var(--genui-control);background:var(--genui-surface);color:var(--genui-ink);}`,
  `:where([data-surface-id]) :where(textarea[data-field-control]){min-height:88px;resize:vertical;}`,
  `:where([data-surface-id]) :where([data-field-control][aria-invalid="true"]){border-color:var(--genui-negative);}`,
  `:where([data-surface-id]) :where([data-field-control]:disabled){background:var(--genui-sunken);color:var(--genui-ink-soft);cursor:not-allowed;}`,
  `:where([data-node-type="checkbox"]>[data-part="row"]){display:flex;align-items:center;gap:var(--genui-space-2);min-height:var(--genui-touch);}`,
  `:where([data-node-type="checkbox"]>[data-part="row"]>label){display:inline-flex;align-items:center;min-height:var(--genui-touch);}`,
  `:where([data-node-type="checkbox"]) :where(input[type="checkbox"]){width:18px;height:18px;margin:0;accent-color:var(--genui-accent);cursor:pointer;}`,
  `:where([data-node-type="disclosure"]){display:flex;flex-direction:column;gap:var(--genui-space-2);}`,
  `:where([data-node-type="disclosure"]>button){justify-content:flex-start;width:fit-content;max-width:100%;}`,
  `:where([data-node-type="disclosure"]>[data-slot]){padding-inline-start:var(--genui-space-4);border-inline-start:2px solid var(--genui-line);display:flex;flex-direction:column;gap:var(--genui-space-3);}`,
  `:where([data-node-type="progress"]) :where(progress){width:100%;height:8px;border:0;border-radius:var(--genui-radius-pill);background:var(--genui-sunken);accent-color:var(--genui-accent);overflow:hidden;}`,
  `:where([data-node-type="progress"][data-status="done"]) :where(progress){accent-color:var(--genui-positive);}`,
  `:where([data-node-type="progress"][data-status="failed"]) :where(progress){accent-color:var(--genui-negative);}`,
  // A bar with its own background is not native any more, so its parts need their colors. Without a value the browser draws the movement.
  `:where([data-node-type="progress"]) :where(progress[value]){appearance:none;}`,
  `:where([data-node-type="progress"]) :where(progress[value])::-webkit-progress-bar{background:var(--genui-sunken);}`,
  `:where([data-node-type="progress"]) :where(progress[value])::-webkit-progress-value{background:var(--genui-accent);}`,
  `:where([data-node-type="progress"]) :where(progress[value])::-moz-progress-bar{background:var(--genui-accent);}`,
  `:where([data-node-type="progress"][data-status="done"]) :where(progress[value])::-webkit-progress-value{background:var(--genui-positive);}`,
  `:where([data-node-type="progress"][data-status="done"]) :where(progress[value])::-moz-progress-bar{background:var(--genui-positive);}`,
  `:where([data-node-type="progress"][data-status="failed"]) :where(progress[value])::-webkit-progress-value{background:var(--genui-negative);}`,
  `:where([data-node-type="progress"][data-status="failed"]) :where(progress[value])::-moz-progress-bar{background:var(--genui-negative);}`,

  // shared parts: description, error, conflict, message, limit, detail
  `:where([data-surface-id]) :where([data-part="description"]),:where([data-surface-id]) :where([data-part="summary"]),:where([data-surface-id]) :where([data-part="detail"]),:where([data-surface-id]) :where([data-part="message"]),:where([data-surface-id]) :where([data-part="limit"]){margin:0;color:var(--genui-ink-soft);font-size:var(--genui-text-sm);line-height:1.45;font-weight:400;}`,
  `:where([data-surface-id]) :where([data-part="message"]:empty){display:none;}`,
  `:where([data-surface-id]) :where([data-part="error"]){margin:0;color:var(--genui-negative);font-size:var(--genui-text-sm);line-height:1.45;font-weight:400;}`,
  `:where([data-surface-id]) :where([data-part="conflict"]){display:flex;flex-wrap:wrap;align-items:center;gap:var(--genui-space-2);padding:var(--genui-space-2) var(--genui-space-3);border:1px solid var(--genui-accent);border-radius:var(--genui-radius);background:var(--genui-accent-soft);color:var(--genui-ink);font-size:var(--genui-text-sm);}`,

  // table & row
  `:where([data-node-type="table"]){width:100%;border-collapse:collapse;background:var(--genui-surface);font-size:var(--genui-text-sm);}`,
  `:where([data-node-type="table"]) :where(caption){text-align:start;font-size:var(--genui-text-md);font-weight:600;color:var(--genui-ink);margin-bottom:var(--genui-space-2);}`,
  // A name that nobody wrote says nothing to an eye. It stays for a screen reader.
  `:where([data-node-type="table"]) :where(caption:has(>[data-part="name"]:only-child)){position:relative;margin:0;}`,
  `:where([data-node-type="table"]) :where(caption>[data-part="name"]){position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;}`,
  `:where([data-node-type="table"]) :where(th,td){padding:var(--genui-space-2) var(--genui-space-3);text-align:start;border-bottom:1px solid var(--genui-line);vertical-align:middle;}`,
  `:where([data-node-type="table"]) :where(tbody tr:last-child td){border-bottom:0;}`,
  `:where([data-node-type="table"]) :where(th){color:var(--genui-ink-soft);font-weight:500;}`,
  `:where([data-node-type="table"]) :where([data-align="end"]){text-align:end;font-variant-numeric:tabular-nums;}`,
  // A table that is wider than its place scrolls there, and the page does not. The space around it keeps focus rings whole.
  `:where([data-surface-id]:not([data-node-id]):has(>[data-node-type="table"])){overflow-x:auto;padding-block:4px;margin-block:-4px;}`,
  `:where([data-surface-id]) :where([data-slot]:has(>[data-node-type="table"])){overflow-x:auto;padding:4px;margin:-4px;}`,
  `@container (max-width:440px){:where([data-node-type="table"]) :where(th,td){padding-inline:var(--genui-space-1);}}`,
  `:where([data-node-type="row"][data-selected="true"]){background:var(--genui-accent-soft);}`,
  `:where([data-node-type="row"]>[data-part="select"]){width:var(--genui-touch);}`,
  `:where([data-node-type="row"]) :where(input[type="radio"]){width:18px;height:18px;accent-color:var(--genui-accent);cursor:pointer;}`,

  // chart & asset
  `:where([data-node-type="chart"]){margin:0;padding:var(--genui-space-4);border:1px solid var(--genui-line);border-radius:var(--genui-radius-lg);background:var(--genui-surface);display:flex;flex-direction:column;gap:var(--genui-space-2);}`,
  `:where([data-node-type="chart"]>figcaption){font-size:var(--genui-text-md);font-weight:600;color:var(--genui-ink);}`,
  `:where([data-node-type="chart"]) :where(svg){width:100%;max-width:560px;height:auto;display:block;}`,
  `:where([data-node-type="chart"]) :where(svg text){fill:var(--genui-ink-soft);font-variant-numeric:tabular-nums;}`,
  `:where([data-node-type="chart"]) :where(rect,circle){fill:var(--genui-accent);cursor:pointer;}`,
  `:where([data-node-type="chart"]) :where(polyline){stroke:var(--genui-accent);stroke-width:2;}`,
  `:where([data-node-type="chart"]) :where([data-part="axis"]){stroke:var(--genui-line);}`,
  `:where([data-node-type="chart"]) :where([data-selected="true"]){fill:var(--genui-negative);}`,
  `:where([data-node-type="asset"]){display:flex;flex-direction:column;gap:var(--genui-space-2);}`,
  `:where([data-node-type="asset"]) :where(img){max-width:100%;height:auto;border-radius:var(--genui-radius);display:block;}`,
  `:where([data-node-type="asset"]) :where(a){color:var(--genui-accent);text-underline-offset:3px;}`,

  // v0.4: card (one raised level; card-in-card becomes sunken with no shadow)
  `:where([data-node-type="card"]){display:flex;flex-direction:column;gap:var(--genui-space-3);padding:var(--genui-space-4);border-radius:var(--genui-radius-lg);border:1px solid var(--genui-line);background:var(--genui-surface);box-shadow:var(--genui-shadow);min-width:0;container-type:inline-size;}`,
  `:where([data-node-type="card"]) :where([data-node-type="card"]){background:var(--genui-sunken);box-shadow:none;border-radius:var(--genui-radius);}`,
  `:where([data-node-type="card"][data-tone="positive"]){border-inline-start:3px solid var(--genui-positive);}`,
  `:where([data-node-type="card"][data-tone="negative"]){border-inline-start:3px solid var(--genui-negative);}`,
  `:where([data-node-type="card"][data-tone="warning"]){border-inline-start:3px solid var(--genui-warning);}`,
  `:where([data-node-type="card"]>[data-part="header"]){display:flex;flex-direction:column;gap:var(--genui-space-1);}`,
  `:where([data-node-type="card"]>[data-part="header"]>[data-part="title"]){font-size:var(--genui-text-lg);line-height:1.4;font-weight:600;color:var(--genui-ink);margin:0;}`,
  `:where([data-node-type="card"]>[data-part="header"]>[data-part="subtitle"]){font-size:var(--genui-text-sm);line-height:1.45;color:var(--genui-ink-soft);margin:0;}`,
  `:where([data-node-type="card"]>[data-slot]){display:flex;flex-direction:column;gap:var(--genui-space-3);min-width:0;}`,
  `:where([data-node-type="card"]>[data-part="footer"]){padding-top:var(--genui-space-2);border-top:1px solid var(--genui-line);font-size:var(--genui-text-sm);color:var(--genui-ink-soft);}`,

  // v0.4: metric
  `:where([data-node-type="metric"]){display:flex;flex-direction:column;gap:var(--genui-space-1);min-width:0;}`,
  `:where([data-node-type="metric"]>[data-part="label"]){font-size:var(--genui-text-sm);line-height:1.45;color:var(--genui-ink-soft);font-weight:500;}`,
  `:where([data-node-type="metric"]>[data-part="value-row"]){display:flex;align-items:baseline;flex-wrap:wrap;gap:var(--genui-space-1);}`,
  `:where([data-node-type="metric"]>[data-part="value-row"][data-tight="true"]){gap:0;}`,
  `:where([data-node-type="metric"]) :where([data-part="value"]){font-size:var(--genui-text-metric);line-height:1.1;font-weight:650;letter-spacing:-0.02em;font-variant-numeric:tabular-nums;color:var(--genui-ink);}`,
  `:where([data-node-type="metric"]) :where([data-part="unit"]){font-size:var(--genui-text-md);line-height:1.3;color:var(--genui-ink-soft);font-weight:500;}`,
  // A degree sign has the height of its number, or it stands at the wrong height.
  `:where([data-node-type="metric"]>[data-tight="true"]>[data-part="unit"]){font-size:var(--genui-text-metric);line-height:1.1;}`,
  `:where([data-node-type="metric"]>[data-part="delta"]){font-size:var(--genui-text-sm);line-height:1.35;font-variant-numeric:tabular-nums;color:var(--genui-ink-soft);font-weight:500;}`,
  `:where([data-node-type="metric"][data-tone="positive"]>[data-part="delta"]){color:var(--genui-positive);}`,
  `:where([data-node-type="metric"][data-tone="negative"]>[data-part="delta"]){color:var(--genui-negative);}`,
  `:where([data-node-type="metric"][data-tone="warning"]>[data-part="delta"]){color:var(--genui-warning);}`,
  `:where([data-node-type="metric"]>[data-part="caption"]){margin:0;font-size:var(--genui-text-sm);line-height:1.45;color:var(--genui-ink-soft);}`,

  // v0.4: badge
  `:where([data-node-type="badge"]){display:inline-flex;align-items:center;padding:2px 10px;border-radius:var(--genui-radius-pill);font-size:var(--genui-text-sm);line-height:1.45;font-weight:500;background:var(--genui-sunken);color:var(--genui-ink);border:1px solid var(--genui-line);width:fit-content;max-width:100%;}`,
  `:where([data-node-type="badge"][data-tone="accent"]){background:var(--genui-accent-soft);color:var(--genui-accent);border-color:transparent;}`,
  `:where([data-node-type="badge"][data-tone="positive"]){background:var(--genui-positive-soft);color:var(--genui-positive);border-color:transparent;}`,
  `:where([data-node-type="badge"][data-tone="negative"]){background:var(--genui-negative-soft);color:var(--genui-negative);border-color:transparent;}`,
  `:where([data-node-type="badge"][data-tone="warning"]){background:var(--genui-warning-soft);color:var(--genui-warning);border-color:transparent;}`,
  `:where([data-node-type="badge"][data-tone="info"]){background:var(--genui-info-soft);color:var(--genui-info);border-color:transparent;}`,

  // v0.4: tabs & tab
  `:where([data-node-type="tabs"]){display:flex;flex-direction:column;gap:var(--genui-space-3);min-width:0;}`,
  `:where([data-node-type="tabs"]>[data-part="tablist"]){display:inline-flex;flex-wrap:wrap;gap:var(--genui-space-1);padding:var(--genui-space-1);border-radius:10px;background:var(--genui-sunken);border:1px solid var(--genui-line);width:fit-content;max-width:100%;}`,
  `:where([data-node-type="tabs"]) :where([role="tab"]){min-height:var(--genui-touch);padding:0 var(--genui-space-3);border-radius:var(--genui-radius-sm);border:1px solid transparent;background:transparent;color:var(--genui-ink-soft);font-size:var(--genui-text-sm);font-weight:500;cursor:pointer;transition:opacity var(--genui-duration-state) var(--genui-ease);}`,
  `:where([data-node-type="tabs"]) :where([role="tab"][aria-selected="true"]){background:var(--genui-surface);color:var(--genui-ink);border-color:var(--genui-line);box-shadow:var(--genui-shadow);}`,
  `:where([data-node-type="tabs"]>[data-slot]){display:flex;flex-direction:column;min-width:0;}`,
  `:where([data-node-type="tab"]>[role="tabpanel"]){display:flex;flex-direction:column;gap:var(--genui-space-3);min-width:0;transition:opacity var(--genui-duration-panel) var(--genui-ease);}`,

  // v0.4: slider
  `:where([data-node-type="slider"]>[data-part="header"]){display:flex;align-items:baseline;justify-content:space-between;gap:var(--genui-space-2);}`,
  `:where([data-node-type="slider"]) :where([data-part="value"]){font-size:var(--genui-text-sm);line-height:1.45;font-weight:600;font-variant-numeric:tabular-nums;color:var(--genui-ink);}`,
  `:where([data-node-type="slider"]) :where(input[type="range"]){width:100%;min-height:var(--genui-touch);margin:0;accent-color:var(--genui-accent);background:transparent;cursor:pointer;}`,
  `:where([data-node-type="slider"]) :where(input[type="range"]:disabled){opacity:0.52;cursor:not-allowed;}`,

  // v0.4: stepper
  `:where([data-node-type="stepper"]>[data-part="controls"]){display:inline-flex;align-items:stretch;gap:0;width:fit-content;max-width:100%;border:1px solid var(--genui-control);border-radius:var(--genui-radius);background:var(--genui-surface);overflow:hidden;}`,
  `:where([data-node-type="stepper"]>[data-part="controls"]>button){border:0;border-radius:0;min-width:var(--genui-touch);min-height:var(--genui-touch);padding:0;background:transparent;font-size:var(--genui-text-lg);font-variant-numeric:tabular-nums;}`,
  `:where([data-node-type="stepper"]>[data-part="controls"]>button[data-part="dec"]){border-inline-end:1px solid var(--genui-line);}`,
  `:where([data-node-type="stepper"]>[data-part="controls"]>button[data-part="inc"]){border-inline-start:1px solid var(--genui-line);}`,
  `:where([data-node-type="stepper"]>[data-part="controls"]>input){border:0;border-radius:0;width:76px;min-width:56px;text-align:center;font-variant-numeric:tabular-nums;padding:var(--genui-space-2);background:transparent;}`,
  `:where([data-node-type="stepper"]>[data-part="controls"]>[data-part="unit"]){display:inline-flex;align-items:center;padding-inline-end:var(--genui-space-2);font-size:var(--genui-text-sm);color:var(--genui-ink-soft);}`,

  // v0.4: diff
  `:where([data-node-type="diff"]){display:flex;flex-direction:column;gap:var(--genui-space-2);padding:var(--genui-space-3) var(--genui-space-4);border-radius:var(--genui-radius);border:1px solid var(--genui-line);background:var(--genui-surface);}`,
  `:where([data-node-type="diff"]>[data-part="header"]){display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--genui-space-2);}`,
  `:where([data-node-type="diff"]) :where([data-part="label"]){font-size:var(--genui-text-sm);font-weight:600;color:var(--genui-ink);}`,
  `:where([data-node-type="diff"]) :where([data-part="legend"]){display:inline-flex;align-items:center;gap:var(--genui-space-2);font-size:var(--genui-text-sm);}`,
  `:where([data-node-type="diff"]>[data-part="body"]){font-size:var(--genui-text-md);line-height:1.6;color:var(--genui-ink);white-space:pre-wrap;word-break:break-word;}`,
  `:where([data-node-type="diff"][data-kind="lines"]>[data-part="body"]){font-family:var(--genui-font-mono);font-size:var(--genui-text-sm);display:flex;flex-direction:column;gap:2px;}`,
  `:where([data-node-type="diff"]) :where([data-diff="removed"]){background:var(--genui-negative-soft);color:var(--genui-negative);text-decoration:line-through;padding:1px 4px;border-radius:4px;}`,
  `:where([data-node-type="diff"]) :where([data-diff="added"]){background:var(--genui-positive-soft);color:var(--genui-positive);text-decoration:underline;text-underline-offset:3px;padding:1px 4px;border-radius:4px;}`,

  // v0.4: timeline
  `:where([data-node-type="timeline"]){display:flex;flex-direction:column;gap:var(--genui-space-2);min-width:0;}`,
  `:where([data-node-type="timeline"]>[data-part="label"]){font-size:var(--genui-text-md);font-weight:600;color:var(--genui-ink);}`,
  `:where([data-node-type="timeline"]>[data-part="list"]){list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:0;}`,
  `:where([data-node-type="timeline"]>[data-part="list"]>li){position:relative;display:grid;grid-template-columns:16px minmax(0,1fr);gap:var(--genui-space-3);padding-bottom:var(--genui-space-3);}`,
  `:where([data-node-type="timeline"]>[data-part="list"]>li:last-child){padding-bottom:0;}`,
  `:where([data-node-type="timeline"]>[data-part="list"]>li:not(:last-child)::before){content:"";position:absolute;inset-inline-start:7px;top:16px;bottom:0;width:2px;background:var(--genui-line);}`,
  `:where([data-node-type="timeline"]) :where([data-part="marker"]){width:12px;height:12px;margin-top:4px;margin-inline-start:2px;border-radius:var(--genui-radius-pill);border:2px solid var(--genui-control);background:var(--genui-surface);z-index:1;}`,
  `:where([data-node-type="timeline"]) :where(li[data-status="running"]>[data-part="marker"]){border-color:var(--genui-accent);background:var(--genui-accent);}`,
  `:where([data-node-type="timeline"]) :where(li[data-status="done"]>[data-part="marker"]){border-color:var(--genui-positive);background:var(--genui-positive);}`,
  `:where([data-node-type="timeline"]) :where(li[data-status="failed"]>[data-part="marker"]){border-color:var(--genui-negative);background:var(--genui-negative);}`,
  `:where([data-node-type="timeline"]) :where([data-part="content"]){display:flex;flex-direction:column;gap:2px;min-width:0;}`,
  `:where([data-node-type="timeline"]) :where([data-part="row"]){display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:var(--genui-space-2);}`,
  `:where([data-node-type="timeline"]) :where([data-part="item-label"]){font-size:var(--genui-text-md);font-weight:500;color:var(--genui-ink);}`,
  `:where([data-node-type="timeline"]) :where([data-part="meta"]){display:inline-flex;align-items:baseline;gap:var(--genui-space-2);font-size:var(--genui-text-sm);color:var(--genui-ink-soft);font-variant-numeric:tabular-nums;}`,
  `:where([data-node-type="timeline"]) :where(li[data-status="running"] [data-part="status"]){color:var(--genui-accent);}`,
  `:where([data-node-type="timeline"]) :where(li[data-status="done"] [data-part="status"]){color:var(--genui-positive);}`,
  `:where([data-node-type="timeline"]) :where(li[data-status="failed"] [data-part="status"]){color:var(--genui-negative);}`,

  // v0.4: markdown
  `:where([data-node-type="markdown"]){display:flex;flex-direction:column;gap:var(--genui-space-2);font-size:var(--genui-text-md);line-height:1.55;color:var(--genui-ink);min-width:0;}`,
  `:where([data-node-type="markdown"]) :where(p,ul,ol,blockquote,pre,h1,h2,h3,h4,h5,h6){margin:0;}`,
  `:where([data-node-type="markdown"]) :where(p){text-wrap:pretty;}`,
  `:where([data-node-type="markdown"]) :where(h1,h2){font-size:var(--genui-text-xl);line-height:1.25;font-weight:600;text-wrap:balance;}`,
  `:where([data-node-type="markdown"]) :where(h3){font-size:var(--genui-text-lg);line-height:1.4;font-weight:600;}`,
  `:where([data-node-type="markdown"]) :where(h4,h5,h6){font-size:var(--genui-text-md);line-height:1.45;font-weight:600;}`,
  `:where([data-node-type="markdown"]) :where(ul,ol){padding-inline-start:var(--genui-space-5);display:flex;flex-direction:column;gap:var(--genui-space-1);}`,
  `:where([data-node-type="markdown"]) :where(code){font-family:var(--genui-font-mono);font-size:var(--genui-text-sm);padding:1px 5px;border-radius:4px;background:var(--genui-sunken);color:var(--genui-ink);}`,
  `:where([data-node-type="markdown"]) :where(pre){padding:var(--genui-space-3);border-radius:var(--genui-radius);background:var(--genui-sunken);border:1px solid var(--genui-line);overflow-x:auto;}`,
  `:where([data-node-type="markdown"]) :where(pre>code){padding:0;background:transparent;border-radius:0;}`,
  `:where([data-node-type="markdown"]) :where(blockquote){padding-inline-start:var(--genui-space-3);border-inline-start:3px solid var(--genui-line);color:var(--genui-ink-soft);}`,
  `:where([data-node-type="markdown"]) :where(hr){border:0;border-top:1px solid var(--genui-line);margin:var(--genui-space-1) 0;}`,
  `:where([data-node-type="markdown"]) :where(a){color:var(--genui-accent);text-decoration:underline;text-underline-offset:3px;}`,

  // v0.4: diagram
  `:where([data-node-type="diagram"]){margin:0;padding:var(--genui-space-4);border-radius:var(--genui-radius-lg);border:1px solid var(--genui-line);background:var(--genui-surface);display:flex;flex-direction:column;gap:var(--genui-space-2);min-width:0;}`,
  `:where([data-node-type="diagram"]>figcaption){font-size:var(--genui-text-sm);font-weight:600;color:var(--genui-ink);}`,
  `:where([data-node-type="diagram"]) :where(svg){width:100%;height:auto;display:block;color:var(--genui-ink);}`,
  `:where([data-node-type="diagram"]) :where(svg text){fill:var(--genui-ink-soft);font-family:var(--genui-font);font-variant-numeric:tabular-nums;}`,
  `:where([data-node-type="diagram"]) :where([data-part="axis"],[data-part="grid"]){stroke:var(--genui-line);fill:none;}`,
  `:where([data-node-type="diagram"]) :where([data-tone="neutral"]){stroke:var(--genui-control);fill:var(--genui-sunken);}`,
  `:where([data-node-type="diagram"]) :where([data-tone="accent"]){stroke:var(--genui-accent);fill:var(--genui-accent);}`,
  `:where([data-node-type="diagram"]) :where([data-tone="positive"]){stroke:var(--genui-positive);fill:var(--genui-positive);}`,
  `:where([data-node-type="diagram"]) :where([data-tone="negative"]){stroke:var(--genui-negative);fill:var(--genui-negative);}`,
  `:where([data-node-type="diagram"]) :where([data-tone="warning"]){stroke:var(--genui-warning);fill:var(--genui-warning);}`,
  `:where([data-node-type="diagram"]) :where([data-tone="info"]){stroke:var(--genui-info);fill:var(--genui-info);}`,
  `:where([data-node-type="diagram"]) :where([data-stroke-only="true"]){fill:none;}`,
  `:where([data-node-type="diagram"]) :where(text[data-tone]){stroke:none;}`,
  // The fill of a neutral shape is the color of the ground, and a text on it needs ink.
  `:where([data-node-type="diagram"]) :where(text[data-tone="neutral"]){fill:var(--genui-ink-soft);}`,

  // v0.4: sandbox
  `:where([data-node-type="sandbox"]){margin:0;padding:var(--genui-space-3);border-radius:var(--genui-radius-lg);border:1px solid var(--genui-line);background:var(--genui-surface);display:flex;flex-direction:column;gap:var(--genui-space-2);min-width:0;}`,
  `:where([data-node-type="sandbox"]>figcaption){font-size:var(--genui-text-sm);font-weight:600;color:var(--genui-ink);}`,
  `:where([data-node-type="sandbox"]>iframe){width:100%;border:1px solid var(--genui-line);border-radius:var(--genui-radius);background:var(--genui-surface);display:block;}`,
  `:where([data-node-type="sandbox"]>[data-part="notice"]){margin:0;padding:var(--genui-space-3);border-radius:var(--genui-radius);background:var(--genui-sunken);color:var(--genui-ink-soft);font-size:var(--genui-text-sm);}`,

  // Pointer-fine hover cues (no sticky hover on touch)
  `@media (hover:hover) and (pointer:fine){` +
    `:where([data-surface-id]) :where(button:not(:disabled):not([aria-disabled="true"]):hover){opacity:0.9;}` +
    `:where([data-node-type="tabs"]) :where([role="tab"]:not(:disabled):not([aria-selected="true"]):hover){color:var(--genui-ink);}` +
    `}`,

  // Reduced motion
  `@media (prefers-reduced-motion:reduce){` +
    `:where([data-surface-id]) :where(button),:where([data-node-type="tabs"]) :where([role="tab"]),:where([data-node-type="tab"]>[role="tabpanel"]){transition:none;}` +
    `:where([data-surface-id]) :where(button:active){transform:none;}` +
    `}`,

  // Forced colors (high-contrast mode)
  `@media (forced-colors:active){` +
    `:where([data-surface-id]) :where(:focus-visible){outline:2px solid Highlight;}` +
    `:where([data-node-type="card"]),:where([data-node-type="badge"]),:where([data-node-type="tabs"]>[data-part="tablist"]){border:1px solid CanvasText;}` +
    `:where([data-node-type="progress"]) :where(progress){border:1px solid CanvasText;}` +
    `:where([data-node-type="progress"]) :where(progress[value])::-webkit-progress-value{background:Highlight;}` +
    `}`,
].join("\n")

export function createThemeCss(overrides?: ThemeOverrides): string {
  const shared = mergeTokens(SHARED_TOKENS, overrides?.shared)
  const light = mergeTokens(LIGHT_TOKENS, overrides?.light)
  const dark = mergeTokens(DARK_TOKENS, overrides?.dark)
  const baseDecls = serializeDecls({ ...shared, ...light })
  const lightDecls = serializeDecls(light)
  const darkDecls = serializeDecls(dark)

  return [
    `:where([data-surface-id]){${baseDecls}}`,
    `@media (prefers-color-scheme:dark){:where([data-surface-id]){${darkDecls}}}`,
    `:where([data-surface-id]):where([data-theme="light"],[data-theme="light"] *){${lightDecls}}`,
    `:where([data-surface-id]):where([data-theme="dark"],[data-theme="dark"] *,.dark,.dark *){${darkDecls}}`,
    COMPONENT_RULES,
  ].join("\n")
}

export const GENUI_THEME_CSS: string = createThemeCss()

/** Builds a strictly validated CSS block for an isolated sandbox iframe using only closed token names and safe values. */
export function getSandboxThemeCss(overrides?: Readonly<Record<string, string>>): string {
  const lightDecls: string[] = []
  const darkDecls: string[] = []
  for (const [name] of SANDBOX_TOKENS) {
    const custom = overrides && Object.hasOwn(overrides, name) ? overrides[name] : undefined
    if (custom !== undefined) {
      if (isSafeCssValue(custom)) lightDecls.push(`${name}:${custom.trim()};`)
      continue
    }
    const baseVal = SHARED_TOKENS[name] ?? LIGHT_TOKENS[name]
    if (baseVal && isSafeCssValue(baseVal)) lightDecls.push(`${name}:${baseVal};`)
    const darkVal = DARK_TOKENS[name]
    if (darkVal && isSafeCssValue(darkVal)) darkDecls.push(`${name}:${darkVal};`)
  }
  const hasOverrides = overrides !== undefined && Object.keys(overrides).length > 0
  const darkBlock = !hasOverrides && darkDecls.length ? `@media (prefers-color-scheme:dark){:root{${darkDecls.join("")}}}` : ""
  return [
    `:root{${lightDecls.join("")}}`,
    darkBlock,
    SANDBOX_BASE_CSS,
  ]
    .filter(Boolean)
    .join("\n")
}

type InstalledEntry = { style: HTMLStyleElement; count: number }
const installed = new WeakMap<Document | ShadowRoot, InstalledEntry>()

/** Installs GENUI_THEME_CSS once per target (ref-counted). Returns an idempotent removal function. */
export function installGenUITheme(
  target?: Document | ShadowRoot,
  options?: Readonly<{ nonce?: string }>,
): () => void {
  const resolved = target ?? (typeof document !== "undefined" ? document : undefined)
  if (!resolved) return () => {}

  let entry = installed.get(resolved)
  if (entry) {
    entry.count += 1
  } else {
    const isDoc = typeof (resolved as Document).createElement === "function"
    const doc = isDoc ? (resolved as Document) : (resolved as ShadowRoot).ownerDocument
    const host = isDoc ? ((resolved as Document).head ?? (resolved as Document).documentElement) : resolved
    if (!doc || !host) return () => {}
    const style = doc.createElement("style") as HTMLStyleElement
    style.setAttribute("data-genui-theme", "true")
    if (typeof options?.nonce === "string" && options.nonce.length > 0) {
      style.setAttribute("nonce", options.nonce)
      if ("nonce" in style) style.nonce = options.nonce
    }
    style.textContent = GENUI_THEME_CSS
    host.appendChild(style)
    entry = { style, count: 1 }
    installed.set(resolved, entry)
  }

  let removed = false
  return () => {
    if (removed) return
    removed = true
    const current = installed.get(resolved)
    if (!current) return
    current.count -= 1
    if (current.count <= 0) {
      current.style.parentNode?.removeChild(current.style)
      installed.delete(resolved)
    }
  }
}
