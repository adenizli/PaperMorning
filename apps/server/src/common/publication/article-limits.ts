export const DEFAULT_ARTICLE_LIMIT = 8;
export const MIN_CUSTOM_ARTICLE_LIMIT = 10;
export const MAX_ARTICLE_LIMIT = 15;

export function effectiveArticleLimit(serverMax: number, readerLimit?: number | null): number {
  return Math.min(serverMax, readerLimit ?? DEFAULT_ARTICLE_LIMIT);
}
