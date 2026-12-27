// The stylesheet inside a `sandbox` frame. `./dom` reads the values from the page, and `./theme` makes the same sheet from its own tokens.

/** The only names that reach a frame, with the value of each one for a page without tokens. */
export const SANDBOX_TOKENS: readonly (readonly [`--genui-${string}`, string])[] = Object.freeze([
  ["--genui-surface", "#ffffff"], ["--genui-sunken", "#f3f4f7"], ["--genui-ink", "#111318"], ["--genui-ink-soft", "#525866"],
  ["--genui-line", "rgba(17, 19, 24, 0.12)"], ["--genui-control", "#7a8090"], ["--genui-accent", "#5b21b6"], ["--genui-on-accent", "#ffffff"],
  ["--genui-accent-soft", "#ede9fe"], ["--genui-positive", "#00685c"], ["--genui-negative", "#ac2337"], ["--genui-warning", "#8a4b00"], ["--genui-info", "#164cc7"],
  ["--genui-font", 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'], ["--genui-font-mono", "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"],
  ["--genui-radius", "8px"], ["--genui-radius-lg", "12px"], ["--genui-space-2", "8px"], ["--genui-space-3", "12px"], ["--genui-space-4", "16px"],
])

const UNSAFE_CSS = /[<>{};\\@\r\n]|\/\*|\*\/|url\s*\(|import|expression/i
const SAFE_CSS_VALUE = /^[#a-zA-Z0-9.,%()/"' -]{1,160}$/
/** A value that cannot end its declaration, load something or close the `<style>` element. */
export function isSafeCssValue(raw: unknown): raw is string {
  if (typeof raw !== "string") return false
  const v = raw.trim()
  return v.length > 0 && !UNSAFE_CSS.test(v) && SAFE_CSS_VALUE.test(v)
}

/** Only `body` has the space around the content. On both elements it would count twice. */
export const SANDBOX_BASE_CSS =
  `*{box-sizing:border-box;}html{margin:0;background:var(--genui-surface,#ffffff);}` +
  `body{margin:0;padding:var(--genui-space-3,12px);color:var(--genui-ink,#111318);font-family:var(--genui-font,system-ui,sans-serif);font-size:15px;line-height:1.55;}`
