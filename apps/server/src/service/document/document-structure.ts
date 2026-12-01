import { collapseUntrusted } from '../../common/text/untrusted-text';
import { htmlParagraphs } from './html-text';
import type { PdfPageText } from './pdf-text';
import type { DocumentBlock, SectionKind } from './document.types';

/**
 * Deterministic structure for extracted scientific text: lines -> paragraphs -> sections. No
 * model, no embeddings. Headings are recognised by numbering ("3 Methods", "4.2 Ablation",
 * "III. RESULTS"), by well-known section names, or by a clearly larger font; each paragraph keeps
 * its page and the heading it appeared under.
 */

export interface Paragraph {
  page: number | null;
  text: string;
  /** Recognised as a heading line (by numbering, name or font size). */
  heading: boolean;
}

const SECTION_NAMES: [RegExp, SectionKind][] = [
  [/^abstract$/, 'ABSTRACT'],
  [/^(?:introduction|motivation)\b/, 'INTRODUCTION'],
  [/^(?:related work|prior work|background|literature review|preliminaries)\b/, 'RELATED'],
  [/^(?:limitations?|threats to validity|limitations and future work)\b/, 'LIMITATIONS'],
  [/^(?:discussion|results and discussion)\b/, 'DISCUSSION'],
  [/^(?:conclusions?|concluding remarks|summary and outlook|outlook)\b/, 'CONCLUSION'],
  [/^(?:references|bibliography|works cited)$/, 'REFERENCES'],
  [/^(?:appendix|appendices|supplementary)\b/, 'APPENDIX'],
  [
    /^(?:acknowledg(?:e)?ments?|funding|author contributions|data availability|competing interests|ethics)\b/,
    'OTHER',
  ],
  [
    /^(?:methods?|methodology|materials and methods|approach|our approach|proposed method|model|framework|system design|problem formulation|theory|theoretical framework|setup)\b/,
    'METHODS',
  ],
  [
    /^(?:results?|experiments?|experimental (?:setup|results|evaluation)|evaluation|empirical (?:evaluation|results|study)|case stud(?:y|ies)|ablations?|validation)\b/,
    'RESULTS',
  ],
];

/** Words inside a heading that reveal its kind ("4.2 Ablation study" -> RESULTS). */
const HEADING_KEYWORDS: [RegExp, SectionKind][] = [
  [/limitation|threats to validity/, 'LIMITATIONS'],
  [/discussion/, 'DISCUSSION'],
  [/conclusion/, 'CONCLUSION'],
  [/experiment|evaluation|result|benchmark|ablation|performance|case stud|validation/, 'RESULTS'],
  [
    /method|approach|architecture|model|dataset|data set|implementation|algorithm|formulation|setup|design|derivation|protocol|participants|materials/,
    'METHODS',
  ],
  [/related|prior work|background/, 'RELATED'],
];

const NUMBERED = /^(?:(\d{1,2}(?:\.\d{1,2}){0,3})\.?|([IVX]{1,5})\.|([A-H])\.)\s+(\S.*)$/u;
const LIGATURES: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'st',
  '\uFB06': 'st',
};

/** Control characters out, ligatures resolved, whitespace collapsed. */
export function cleanText(text: string): string {
  return collapseUntrusted(
    text.replace(/[\uFB00-\uFB06]/g, (c) => LIGATURES[c] ?? c).replace(/\u00AD/g, ''),
  );
}

function headingName(text: string): string {
  const m = NUMBERED.exec(text);
  return (m ? m[4] : text)
    .toLowerCase()
    .replace(/[.:]+$/, '')
    .trim();
}

/** Kind for a heading; null when it names nothing known (then it inherits its parent's kind). */
export function classifyHeading(text: string): SectionKind | null {
  const name = headingName(text);
  for (const [re, kind] of SECTION_NAMES) if (re.test(name)) return kind;
  for (const [re, kind] of HEADING_KEYWORDS) if (re.test(name)) return kind;
  return null;
}

function looksLikeHeading(text: string, size: number, bodySize: number): boolean {
  if (text.length < 3 || text.length > 90) return false;
  const words = text.split(/\s+/).length;
  if (words > 12 || (/[.,;]$/.test(text) && !/^\S+\.$/.test(text))) return false;
  if (!/\p{L}{3}/u.test(text)) return false;
  const known = SECTION_NAMES.some(([re]) => re.test(headingName(text)));
  const numbered = NUMBERED.test(text) && words <= 10 && /^\P{Ll}/u.test(NUMBERED.exec(text)![4]);
  const larger = size >= bodySize * 1.15;
  if (known && (words <= 6 || numbered)) return true;
  if (numbered && size >= bodySize * 0.98 && !/\d{3,}/.test(NUMBERED.exec(text)![4])) return true;
  return larger && words <= 12 && !/[.;]/.test(text);
}

interface Line {
  page: number;
  text: string;
  x: number;
  y: number;
  size: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 10;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Lines in content-stream order (keeps two-column layouts column by column). */
function pdfLines(pages: PdfPageText[]): Line[] {
  const lines: Line[] = [];
  for (const { page, items } of pages) {
    let current: Line | null = null;
    let lastEnd = 0;
    let lastEol = false;
    for (const item of items) {
      const size = item.h || 10;
      const newLine =
        current === null ||
        lastEol ||
        Math.abs(item.y - current.y) > 0.6 * Math.max(size, current.size);
      if (newLine) {
        if (current && current.text.trim()) lines.push(current);
        current = { page, text: item.s, x: item.x, y: item.y, size };
      } else if (current) {
        const gap = item.x - lastEnd;
        const glue = /\s$/.test(current.text) || /^\s/.test(item.s) || gap < 0.12 * size ? '' : ' ';
        current.text += glue + item.s;
        current.size = Math.max(current.size, size);
      }
      lastEnd = item.x + item.w;
      lastEol = item.eol;
    }
    if (current && current.text.trim()) lines.push(current);
  }
  return lines.map((l) => ({ ...l, text: cleanText(l.text) })).filter((l) => l.text.length > 0);
}

/** Running headers/footers, page numbers and arXiv side stamps. */
function dropFurniture(lines: Line[]): Line[] {
  const pagesByText = new Map<string, Set<number>>();
  for (const l of lines) {
    const key = l.text.replace(/\d+/g, '#');
    if (!pagesByText.has(key)) pagesByText.set(key, new Set());
    pagesByText.get(key)!.add(l.page);
  }
  const pageCount = new Set(lines.map((l) => l.page)).size;
  return lines.filter((l) => {
    if (/^\(?\d{1,4}\)?$/.test(l.text) || /^page \d+( of \d+)?$/i.test(l.text)) return false;
    if (/^arxiv:\d{4}\.\d{4,5}(v\d+)?/i.test(l.text)) return false;
    const repeats = pagesByText.get(l.text.replace(/\d+/g, '#'))!.size;
    return !(
      pageCount >= 3 &&
      repeats >= Math.max(3, Math.ceil(pageCount / 2)) &&
      l.text.length < 120
    );
  });
}

/** PDF text layer -> paragraphs (hyphenation repaired, headings on their own). */
export function pdfParagraphs(pages: PdfPageText[]): Paragraph[] {
  const lines = dropFurniture(pdfLines(pages));
  const bodySize = median(lines.map((l) => l.size));
  const paragraphs: Paragraph[] = [];
  let current: { page: number; text: string; last: Line } | null = null;
  const flush = () => {
    if (current) paragraphs.push({ page: current.page, text: current.text, heading: false });
    current = null;
  };
  for (const line of lines) {
    if (looksLikeHeading(line.text, line.size, bodySize)) {
      flush();
      paragraphs.push({ page: line.page, text: line.text, heading: true });
      continue;
    }
    const prev: Line | undefined = current ? (current as { last: Line }).last : undefined;
    const breaks =
      !current ||
      !prev ||
      prev.page !== line.page ||
      prev.y - line.y > 1.75 * Math.max(prev.size, line.size) || // blank space between paragraphs
      line.y > prev.y + prev.size; // jumped up: next column
    if (breaks) {
      flush();
      current = { page: line.page, text: line.text, last: line };
      continue;
    }
    const c = current!;
    c.text =
      /\p{L}-$/u.test(c.text) && /^\p{Ll}/u.test(line.text)
        ? c.text.slice(0, -1) + line.text
        : `${c.text} ${line.text}`;
    c.last = line;
  }
  flush();
  return paragraphs;
}

/** Paragraphs -> blocks with section kinds; stops at the references. */
export function structureParagraphs(
  paragraphs: Paragraph[],
  maxChars: number,
): {
  blocks: DocumentBlock[];
  charCount: number;
  truncated: boolean;
} {
  const blocks: DocumentBlock[] = [];
  let kind: SectionKind = 'FRONT';
  let major: SectionKind = 'FRONT';
  let heading: string | null = null;
  let charCount = 0;
  for (const p of paragraphs) {
    const text = cleanText(p.text);
    if (!text) continue;
    if (p.heading) {
      const known = classifyHeading(text);
      const sub = /^\d{1,2}\.\d/.test(text);
      kind = known ?? (sub ? major : 'OTHER');
      if (!sub || known) major = kind;
      heading = text.slice(0, 120);
      if (kind === 'REFERENCES') break;
      continue;
    }
    if (charCount + text.length > maxChars) return { blocks, charCount, truncated: true };
    charCount += text.length;
    blocks.push({ page: p.page, heading, kind, text });
  }
  return { blocks, charCount, truncated: false };
}

/** Enough recognisable body sections to be a paper's full text (not a landing page). */
export function looksLikeFullText(blocks: DocumentBlock[], charCount: number): boolean {
  const kinds = new Set(blocks.map((b) => b.kind));
  const body = ['INTRODUCTION', 'METHODS', 'RESULTS', 'DISCUSSION', 'CONCLUSION', 'LIMITATIONS'];
  return charCount >= 600 && body.filter((k) => kinds.has(k as SectionKind)).length >= 2;
}

/** HTML bytes -> paragraphs; oversized pages are cut before any parsing work. */
export function htmlParagraphsFor(bytes: Buffer, maxBytes = 5_000_000): Paragraph[] {
  return htmlParagraphs(bytes.subarray(0, maxBytes).toString('utf8'));
}
