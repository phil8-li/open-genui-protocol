// Copy to the clean consumer directory after installing the packed tarball. Tests ./compile, ./theme, ReactiveSurfaceSession, and ./inspect describeSurface without React.
import {
  COMPILE_LIMITS,
  EXPR_LIMITS,
  compileDocument,
  createStreamCompiler,
  evaluateExpr,
  parseExpr,
  type CompileStep,
  type StreamCompiler,
} from "@phil8-li/open-genui-protocol/compile"
import { describeSurface, type NativeNode } from "@phil8-li/open-genui-protocol/inspect"
import { createSurfaceSession, type ReactiveSurfaceSession } from "@phil8-li/open-genui-protocol/surface"
import {
  GENUI_THEME_CSS,
  createThemeCss,
  themeTokens,
  type ThemeTokens,
} from "@phil8-li/open-genui-protocol/theme"

const session: ReactiveSurfaceSession = createSurfaceSession()
const compiler: StreamCompiler = createStreamCompiler({ surfaceId: "bake" })
const stop = compiler.pipe(session)
const step1: CompileStep = compiler.write(
  '<state cookies={2} total={cookies * 3} />\n<card title="Sale"><metric label="Raised" value={total} unit="USD" /><button onPress={$inc("cookies")}>Sell</button></card>',
)
const step2: CompileStep = compiler.end()
if (!step1.ok || !step2.ok) throw new Error("Expected compile steps to succeed")

const view = session.surface("bake")
if (!view || session.getState("bake")?.cookies !== 2) throw new Error("Expected initial state")
if (!view.act("c-3").ok || session.getState("bake")?.cookies !== 3) throw new Error("Expected local action increment")

const nativeNodes: readonly NativeNode[] = describeSurface(view)
if (nativeNodes.length === 0) throw new Error("Expected native description")
stop()
compiler.dispose()

const parsed = parseExpr("money(12.5)")
if (!parsed.ok) throw new Error("Expected parsed expression")
const evaluated = evaluateExpr(parsed.expr, {})
if (!evaluated.ok || evaluated.value !== "$12.50") throw new Error("Expected formatted currency")

const doc = compileDocument("<badge text=\"Ready\" tone=\"positive\" />")
if (doc.root.children.length !== 1 || COMPILE_LIMITS.maxNodes <= 0 || EXPR_LIMITS.maxSteps <= 0) {
  throw new Error("Expected compiled document and limits")
}

const light: ThemeTokens = themeTokens.light
if (!light["--genui-surface"] || !GENUI_THEME_CSS.includes(":where([data-surface-id])")) {
  throw new Error("Expected theme tokens and CSS")
}
if (!createThemeCss({ light: { "--genui-accent": "#2244aa" } }).includes("#2244aa")) {
  throw new Error("Expected theme CSS override")
}
