/** Control, format (zero-width, bidi overrides, BOM) and line/paragraph separator characters. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * Third-party or model-generated text made safe to store and quote: invisible and control
 * characters become spaces and whitespace is collapsed. Content is never interpreted.
 */
export function collapseUntrusted(text: string): string {
  return text.replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim();
}
