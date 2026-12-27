/** The only names that reach a frame, with the value of each one for a page without tokens. */
export declare const SANDBOX_TOKENS: readonly (readonly [`--genui-${string}`, string])[];
/** A value that cannot end its declaration, load something or close the `<style>` element. */
export declare function isSafeCssValue(raw: unknown): raw is string;
/** Only `body` has the space around the content. On both elements it would count twice. */
export declare const SANDBOX_BASE_CSS: string;
