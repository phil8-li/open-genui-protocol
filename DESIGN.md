---
name: Open GenUI Protocol
tokens:
  --bg: '#fafafc'
  --surface: '#ffffff'
  --text: '#111318'
  --text-2: '#525866'
  --accent: '#6d28d9'
  --violet: '#6d28d9'
  --accent-text: '#5b21b6'
  --accent-fill: '#5b21b6'
  --accent-on: '#ffffff'
  --blue: '#164cc7'
  --teal: '#00685c'
  --ice: '#659dfa'
  --alert: '#ac2337'
  --line: 'color-mix(in srgb, var(--text) 13%, transparent)'
  --line-strong: 'color-mix(in srgb, var(--text) 32%, transparent)'
  --tint: 'color-mix(in srgb, var(--accent) 7%, var(--surface))'
  --nav-frost: 'color-mix(in srgb, var(--bg) 82%, transparent)'
  --font: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif'
  --display: '"Instrument Sans", var(--font)'
  --mono: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace'
  --h1: 'clamp(2.125rem, 5.2vw, 4.125rem)'
  --h2: 'clamp(1.8rem, 3.4vw, 3rem)'
  --stat: 'clamp(1.8rem, 3.2vw, 2.75rem)'
  --wrap: '1120px'
  --wrap-wide: '1240px'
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
# One price, one path

Draw the checkout as a branching circuit on a studio ground. The saturated glass path identifies the objects replaced in a transaction. A steady field beside it lets the visitor test that the rest of the interface stayed put.

| Rule | Why | Scope | Escape |
| --- | --- | --- | --- |
| Use the two self-hosted variable fonts and tabular prices. | Labels and numbers should stay put between ticks. | Landing page and comparison | Use monospace for event IDs, byte counts and commands. |
| Show the live surface and its copy-on-write path together. | The user can check drafts against actual changes. | Hero and closing frame | Stack on phones and offer a text rendering in the studio. |
| Reserve shaders for the opening and closing screens. | Keep text, errors and commands easy to read. | Landing page | Use a CSS lattice without WebGL. No timed playback. |
| Keep the nav inert outside the reading area. | The two interactive scenes own their screens. | Fixed navigation | Skip link and normal document links work without it. |
| Use only the inspector shadow and a single accent per view. | The controls have a distinct foreground plane. | Closing screen | Use the error token and an alert for failures. |
| Never infer a successful update from animation. | A rejected batch cannot change state. | All demos | Diff the real snapshots, display error codes and measure draft identity. |

Light is the default; the nav selects dark mode before subsequent paints. Accent selection is page-wide, while the inspector's time, view and transition controls belong to its specimen. The standalone replay keeps its own example styling. The runtime, executable tests, public checkout fixture and benchmark are the product references; there is no Figma frame to verify.
