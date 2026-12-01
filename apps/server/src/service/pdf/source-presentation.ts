import type { IssueArticle } from '../../domain/publication/model/issue-content.model';

/**
 * Print presentation of externally supplied source metadata (issue-print-v6). Titles, author
 * lists, venues, reference labels and URLs come from bibliographic sources and can be malformed
 * (2026-11-29: a 4,733-character "title" that was really the abstract). In print they get
 * deterministic, Unicode-safe display limits so they can never decide the layout. Abbreviation is
 * always marked; hyperlinks keep the complete URL; the frozen snapshot and the API keep the
 * complete metadata. Article text, findings, limitations and the Outlook are never shortened.
 */
export const SOURCE_DISPLAY_LIMITS = {
  title: 240,
  author: 60,
  authors: 6,
  venue: 100,
  referenceLabel: 60,
  url: 72,
  sections: 4,
  section: 60,
} as const;

const segmenter = new Intl.Segmenter('tr', { granularity: 'grapheme' });
const graphemes = (text: string): string[] => Array.from(segmenter.segment(text), (s) => s.segment);
/** Whitespace (including line breaks and other separators) collapsed to single spaces. */
const collapse = (text: string): string => text.replace(/[\s\u2028\u2029]+/gu, ' ').trim();

export interface Clipped {
  text: string;
  clipped: boolean;
}

/**
 * At most `max` grapheme clusters (never splits a combined character or emoji), cut at a word
 * boundary when one is close, followed by "…" when shortened.
 */
export function clipText(text: string, max: number): Clipped {
  const clean = collapse(text);
  const chars = graphemes(clean);
  if (chars.length <= max) return { text: clean, clipped: false };
  const head = chars.slice(0, max - 1);
  const lastSpace = head.lastIndexOf(' ');
  const cut = lastSpace >= max - 1 - 30 && lastSpace > 0 ? head.slice(0, lastSpace) : head;
  return { text: `${cut.join('').replace(/[\s.,;:·–—-]+$/u, '')}…`, clipped: true };
}

/** A URL for display: scheme dropped, shortened in the middle (host and tail stay visible). */
export function displayUrl(url: string, max: number = SOURCE_DISPLAY_LIMITS.url): Clipped {
  const shown = graphemes(url.replace(/^https?:\/\//i, ''));
  if (shown.length <= max) return { text: shown.join(''), clipped: false };
  const head = Math.ceil((max - 1) * 0.6);
  const tail = max - 1 - head;
  return { text: `${shown.slice(0, head).join('')}…${shown.slice(-tail).join('')}`, clipped: true };
}

export interface PresentedSource {
  title: Clipped;
  authors: Clipped;
  venue: Clipped | null;
  references: { href: string; label: string; display: string }[];
  /** Distinct inspected sections ("3. Method, s. 3"), at most SOURCE_DISPLAY_LIMITS.sections. */
  sections: string[];
  moreSections: number;
  /** Any of the above was shortened for print. */
  abbreviated: boolean;
}

export function presentSource(source: IssueArticle['source']): PresentedSource {
  const L = SOURCE_DISPLAY_LIMITS;
  const title = clipText(source.title, L.title);
  const names = source.authors.slice(0, L.authors).map((a) => clipText(a, L.author));
  const extra = source.authors.length - names.length;
  const authors: Clipped = {
    text: names.map((n) => n.text).join(', ') + (extra > 0 ? ` ve ${extra} yazar daha` : ''),
    clipped: names.some((n) => n.clipped),
  };
  const venue = source.venue ? clipText(source.venue, L.venue) : null;
  let urlClipped = false;
  const references = source.references.map((r) => {
    const label = clipText(r.label, L.referenceLabel);
    const display = displayUrl(r.url);
    urlClipped ||= label.clipped || display.clipped;
    return { href: r.url, label: label.text, display: display.text };
  });
  const parts = [
    ...new Set(
      (source.excerpts ?? [])
        .map((x) => [x.section, x.page ? `s. ${x.page}` : null].filter(Boolean).join(', '))
        .filter(Boolean),
    ),
  ];
  const sectionTexts = parts.slice(0, L.sections).map((p) => clipText(p, L.section));
  return {
    title,
    authors,
    venue,
    references,
    sections: sectionTexts.map((s) => s.text),
    moreSections: parts.length - sectionTexts.length,
    abbreviated:
      title.clipped ||
      authors.clipped ||
      Boolean(venue?.clipped) ||
      urlClipped ||
      sectionTexts.some((s) => s.clipped),
  };
}
