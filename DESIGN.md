---
name: Open GenUI Protocol
hero_archetype: H6-editorial-interactive-stage
footer_archetype: F8-specimen-and-columns
closing_device: live-revision-specimen
tokens:
  --bg: '#fafafc'
  --surface: '#ffffff'
  --sunken: '#f3f4f7'
  --text: '#111318'
  --text-2: '#525866'
  --control: '#7a8090'
  --accent: '#6d28d9'
  --violet: '#6d28d9'
  --accent-text: '#5b21b6'
  --accent-fill: '#5b21b6'
  --accent-on: '#ffffff'
  --blue: '#164cc7'
  --teal: '#00685c'
  --ice: '#659dfa'
  --alert: '#ac2337'
  --positive: '#00685c'
  --negative: '#ac2337'
  --warning: '#8a4b00'
  --info: '#164cc7'
  --line: 'color-mix(in srgb, var(--text) 13%, transparent)'
  --line-strong: 'color-mix(in srgb, var(--text) 32%, transparent)'
  --tint: 'color-mix(in srgb, var(--accent) 7%, var(--surface))'
  --code-bg: 'color-mix(in srgb, var(--text) 4%, var(--surface))'
  --nav-frost: 'color-mix(in srgb, var(--bg) 82%, transparent)'
  --shadow-card: '0 1px 2px color-mix(in srgb, var(--text) 6%, transparent), 0 12px 32px -20px color-mix(in srgb, var(--text) 14%, transparent)'
  --font: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif'
  --display: '"Instrument Sans", var(--font)'
  --mono: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace'
  --h1: 'clamp(2.125rem, 5.2vw, 4.125rem)'
  --h2: 'clamp(1.8rem, 3.4vw, 3rem)'
  --h3: 'clamp(1.1875rem, 1.5vw, 1.375rem)'
  --stat: 'clamp(1.8rem, 3.2vw, 2.75rem)'
  --wrap: '1120px'
  --wrap-wide: '1240px'
  --wrap-editorial: '740px'
  --gutter: 'clamp(16px, 4vw, 40px)'
  --section: 'clamp(72px, 9vw, 128px)'
  --head-gap: 'clamp(28px, 3.6vw, 44px)'
  --tabs-gap: 'clamp(18px, 2vw, 26px)'
  --radius-control: '10px'
  --radius-shot: '14px'
  --frame-inset: '6px'
  --radius-frame: '20px'
  --radius-tab-rail: '12px'
  --radius-tab: '9px'
  --radius-track: '8px'
  --radius-thumb: '4px'
  --frost: 'blur(18px) saturate(1.6)'
  --ease-out: 'cubic-bezier(0.23, 1, 0.32, 1)'
  --ease-in-out: 'cubic-bezier(0.77, 0, 0.175, 1)'
  --ease-hover: 'cubic-bezier(0.4, 0, 0.2, 1)'
---
# Editorial clarity, live surfaces

Present Open GenUI Protocol v0.4.0 as a calm engineering essay where every claim is backed by a live interactive surface running on `./compile`, `./surface`, `./dom`, and `./theme`. Calm prose flows down a narrow reading column (`740px`), interrupted by wide (`1120px`) live demonstrations whose components inherit the page's exact theme and accent grammar.

| Rule | Why | Scope | Escape |
| --- | --- | --- | --- |
| Use the two self-hosted variable fonts and tabular numerals. | Prices, metrics, bearings, and benchmark ratios stay aligned between updates. | Entire site and mounted surfaces | Use monospace for source blocks, event IDs, byte counts, and commands. |
| Power every interactive showcase on the real runtime. | Never fake interactivity with static screenshots or hand-coded one-off widgets. | Hero, 6 showcases, comparisons, and studio | Provide concise `<noscript>` fallback prose and Markdown guides. |
| Bridge page tokens directly into `--genui-*` inside `.genui-stage`. | Mounted Open GenUI surfaces automatically harmonize with light/dark mode and accent swatches. | All live `.genui-stage` mounts | Hosts outside the site can use `./theme` standalone defaults. |
| Reserve shaders for the opening hero and closing specimen. | Keep editorial prose, tables, code blocks, and live controls crisp and readable. | Landing page | CSS lattice fallback when WebGL is unavailable; zero timed playback under reduced motion. |
| Keep the nav inert outside the reading area. | The hero and closing specimen own their full viewports without chrome clutter. | Fixed navigation | Skip link and in-page links remain reachable via keyboard at all times. |
| Use one subtle elevation shadow in light mode and hairlines in dark mode. | Nested cards stay quiet; controls keep at least 3:1 border definition against their ground. | Cards, stages, and controls | Use `--negative` / `--alert` and `role="alert"` for rejected batches or errors. |
| In a drawing, no shape hides another one that carries meaning, and a cursor over colored bars has a light core with a dark edge. | One color cannot have 3:1 against a pale track and a dark bar at once. | `diagram` shapes | Place a mark beside the bars, not over them. |
| Never infer a successful update from animation. | A rejected batch leaves revision, tree, focus, and user input intact. | Studio and all interactive surfaces | Diff real snapshots, print `SurfaceError` codes, and inspect user draft identity. |

Light is the default, also for a visitor whose system is dark: `<html data-theme="light">` says so to the page and to every live surface. The header toggle switches to dark mode before paint without transition flash. Accent selection (`violet`, `blue`, `teal`) updates both page chrome and live `.genui-stage` surfaces. The compiler, headless session, DOM renderer, theme stylesheet, executable tests, and `bench-v04.mjs` output are the product references; there is no separate Figma frame to verify.
