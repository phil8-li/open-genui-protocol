export type ThemeTokens = Readonly<Record<`--genui-${string}`, string>>;
export type ThemeTokenSet = Readonly<{
    light: ThemeTokens;
    dark: ThemeTokens;
    shared: ThemeTokens;
}>;
export type ThemeOverrides = Readonly<{
    light?: Partial<ThemeTokens>;
    dark?: Partial<ThemeTokens>;
    shared?: Partial<ThemeTokens>;
}>;
export declare const themeTokens: ThemeTokenSet;
export declare const GENUI_THEME_TOKENS: ThemeTokenSet;
export declare function createThemeCss(overrides?: ThemeOverrides): string;
export declare const GENUI_THEME_CSS: string;
/** Builds a strictly validated CSS block for an isolated sandbox iframe using only closed token names and safe values. */
export declare function getSandboxThemeCss(overrides?: Readonly<Record<string, string>>): string;
/** Installs GENUI_THEME_CSS once per target (ref-counted). Returns an idempotent removal function. */
export declare function installGenUITheme(target?: Document | ShadowRoot, options?: Readonly<{
    nonce?: string;
}>): () => void;
