import type { Paragraph } from './document-structure';

/**
 * Minimal, deterministic HTML-to-paragraphs conversion for open-access full-text pages. It never
 * executes or fetches anything: scripts, styles, forms, navigation, embedded SVG/MathML and
 * comments are dropped, block elements become paragraph breaks and h1-h6 become headings.
 * Pages carry no physical page numbers (page = null).
 */
const DROP =
  /<(script|style|noscript|template|svg|math|nav|header|footer|form|button|select|iframe|object|head)\b[\s\S]*?<\/\1\s*>/gi;
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  minus: '−',
  times: '×',
  plusmn: '±',
  deg: '°',
  micro: 'µ',
  le: '≤',
  ge: '≥',
  asymp: '≈',
  hellip: '…',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code =
        name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const HEADING_MARK = '\u0001H\u0001';
const BREAK_MARK = '\u0001B\u0001';

export function htmlParagraphs(html: string): Paragraph[] {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(DROP, ' ')
    .replace(
      /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]\s*>/gi,
      (_, inner: string) =>
        `${BREAK_MARK}${HEADING_MARK}${inner.replace(/<[^>]*>/g, ' ')}${BREAK_MARK}`,
    )
    .replace(
      /<\/?(?:p|div|section|article|li|ul|ol|table|tr|blockquote|figure|figcaption|br|dd|dt|dl|caption|pre)\b[^>]*>/gi,
      BREAK_MARK,
    )
    .replace(/<[^>]*>/g, ' ');
  return body
    .split(BREAK_MARK)
    .map((chunk) => {
      const heading = chunk.startsWith(HEADING_MARK);
      const text = decodeEntities(chunk.replace(HEADING_MARK, '')).replace(/\s+/g, ' ').trim();
      return { page: null, text, heading };
    })
    .filter((p) => p.text.length > 0);
}
