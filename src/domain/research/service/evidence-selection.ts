import { collapseUntrusted } from '../../../common/text/untrusted-text';
import type { DocumentBlock, SectionKind } from '../../../service/document/document.types';
import type { EvidenceExcerpt, EvidenceRequest } from '../model/paper-evidence.model';

/**
 * Deterministic passage selection from an extracted paper: section detection (done at
 * extraction), keyword matching and paragraph ranking. No embeddings, no vector store, no LLM.
 * Bump the version whenever the same document and request could yield different excerpts: it is
 * part of the evidence fingerprint, which is part of the article fingerprint.
 */
export const EVIDENCE_SELECTION_VERSION = 'select-v1';

/** Longest passage handed to the writer; longer paragraphs are cut into sentence windows. */
const MAX_UNIT_CHARS = 900;
const WINDOW_CHARS = 700;
const MIN_UNIT_CHARS = 60;
const MAX_EXCERPTS = 8;
/** Passages this similar to an already chosen one add nothing. */
const MAX_OVERLAP = 0.5;
/**
 * The token limit covers everything the passages add to the writing prompt, not only their text:
 * the section heading line (upper bound) and each passage's delimiters and location label.
 */
export const EVIDENCE_HEADER_TOKENS = 100;
export function excerptLabelTokens(section: string | null): number {
  return 25 + estimateTokens(section ?? '');
}

/** Estimated tokens the given passages add to a prompt (header + labels + text). */
export function evidenceTokens(excerpts: { section: string | null; tokens: number }[]): number {
  if (excerpts.length === 0) return 0;
  return (
    EVIDENCE_HEADER_TOKENS +
    excerpts.reduce((sum, e) => sum + e.tokens + excerptLabelTokens(e.section), 0)
  );
}

/** Sections that can carry evidence about THIS paper (prior work, references, front matter can't). */
const ELIGIBLE: ReadonlySet<SectionKind> = new Set([
  'INTRODUCTION',
  'METHODS',
  'RESULTS',
  'DISCUSSION',
  'LIMITATIONS',
  'CONCLUSION',
]);
const BASE_WEIGHT: Partial<Record<SectionKind, number>> = {
  METHODS: 0.45,
  RESULTS: 0.45,
  DISCUSSION: 0.4,
  LIMITATIONS: 0.4,
  CONCLUSION: 0.3,
  INTRODUCTION: 0.1,
};

/**
 * Conservative token estimate: one token per 3 UTF-8 bytes (Claude averages ~3.5-4.5 characters
 * per token on English prose; digits and symbols are denser). Budget reservations stay stricter
 * still: they count one token per byte of the whole prompt.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3);
}

const STOP = new Set(
  'about above after again against also among and any are because been before being below between both but can could did does doing down during each few for from further had has have having here how into its itself just more most much must not now off once only other our out over own same should some such than that the their them then there these they this those through too under until very was were what when where which while who whom why will with would your using used use based show shows shown paper study work method approach propose proposed results result new two one three'.split(
    ' ',
  ),
);

/** Lower-cased content words (4+ letters, not stop words) and numbers of a text. */
export function contentTerms(text: string): string[] {
  const words = (text.toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? []).filter((w) => !STOP.has(w));
  const numbers = text.match(/\d+(?:[.,]\d+)?%?/g) ?? [];
  return [...words, ...numbers];
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=[A-Z(\d])/).filter(Boolean);
}

interface Unit {
  order: number;
  block: DocumentBlock;
  text: string;
}

/** Paragraphs, long ones as sentence windows; a sentence with a number keeps its predecessor. */
function units(blocks: DocumentBlock[]): Unit[] {
  const out: Unit[] = [];
  blocks.forEach((block) => {
    if (!ELIGIBLE.has(block.kind)) return;
    const text = sanitizeExcerpt(block.text);
    if (text.length < MIN_UNIT_CHARS) return;
    if (text.length <= MAX_UNIT_CHARS) {
      out.push({ order: out.length, block, text });
      return;
    }
    const parts = sentences(text);
    let window: string[] = [];
    const push = () => {
      if (window.length)
        out.push({ order: out.length, block, text: window.join(' ').slice(0, MAX_UNIT_CHARS) });
    };
    for (const sentence of parts) {
      if (window.length && window.join(' ').length + sentence.length > WINDOW_CHARS) {
        const previous = window[window.length - 1];
        push();
        // Numbers are interpreted with the sentence that sets them up.
        window = /\d/.test(sentence) && previous.length < WINDOW_CHARS / 2 ? [previous] : [];
      }
      window.push(sentence);
    }
    push();
  });
  return out;
}

function tokenSet(text: string): Set<string> {
  return new Set(contentTerms(text));
}

function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / Math.max(1, Math.min(a.size, b.size));
}

/**
 * Untrusted document text, made safe to quote: no control characters, none of the prompt's own
 * delimiters, whitespace collapsed. The content itself is never interpreted.
 */
export function sanitizeExcerpt(text: string): string {
  return collapseUntrusted(text.replace(/<{2,}|>{2,}|`{3,}/g, ' '));
}

/** Ranked, de-duplicated passages within `request.maxTokens`, returned in document order. */
export function selectEvidence(
  blocks: DocumentBlock[],
  request: EvidenceRequest,
): EvidenceExcerpt[] {
  const candidates = units(blocks);
  if (candidates.length === 0 || request.maxTokens <= 0) return [];
  const terms = [...new Set(request.terms.map((t) => t.toLowerCase()).filter(Boolean))];
  const sets = candidates.map((u) => tokenSet(u.text));
  const idf = new Map(
    terms.map((t) => {
      const df = sets.filter((s) => s.has(t)).length;
      return [t, df === 0 ? 0 : Math.log(1 + candidates.length / df)];
    }),
  );
  const totalIdf = [...idf.values()].reduce((a, b) => a + b, 0) || 1;
  const scored = candidates.map((unit, i) => {
    const focus = request.focus.indexOf(unit.block.kind);
    const section =
      focus >= 0 ? Math.max(0.6, 1 - 0.15 * focus) : (BASE_WEIGHT[unit.block.kind] ?? 0);
    const matched = terms.reduce((sum, t) => sum + (sets[i].has(t) ? idf.get(t)! : 0), 0);
    const numeric = /\d/.test(unit.text) ? 1 : 0;
    return {
      unit,
      set: sets[i],
      score: 0.5 * section + 0.4 * Math.min(1, (2 * matched) / totalIdf) + 0.1 * numeric,
    };
  });
  scored.sort((a, b) => b.score - a.score || a.unit.order - b.unit.order);

  const chosen: typeof scored = [];
  let remaining = request.maxTokens - EVIDENCE_HEADER_TOKENS;
  for (const candidate of scored) {
    if (chosen.length >= MAX_EXCERPTS) break;
    const tokens =
      estimateTokens(candidate.unit.text) + excerptLabelTokens(candidate.unit.block.heading);
    if (tokens > remaining) continue;
    if (chosen.some((c) => overlap(c.set, candidate.set) >= MAX_OVERLAP)) continue;
    chosen.push(candidate);
    remaining -= tokens;
  }
  return chosen
    .sort((a, b) => a.unit.order - b.unit.order)
    .map(({ unit }, i) => ({
      ref: `E${i + 1}`,
      section: unit.block.heading,
      sectionKind: unit.block.kind,
      page: unit.block.page,
      text: unit.text,
      tokens: estimateTokens(unit.text),
    }));
}

/** Share of the analysed abstract's terms a document's opening must contain to be the same text. */
const IDENTITY_THRESHOLD = 0.7;
const MIN_IDENTITY_TERMS = 8;

/**
 * Whether a document is the analysed paper: its abstract (or, without an "Abstract" heading, its
 * opening text) contains most of the analysed abstract's content terms. Used for copies that are
 * not pinned to the analysed revision; a different paper or a substantially revised abstract fails.
 */
export function documentMatchesAbstract(blocks: DocumentBlock[], abstract: string): boolean {
  const wanted = [...new Set(contentTerms(abstract))];
  if (wanted.length < MIN_IDENTITY_TERMS) return false;
  const abstractBlocks = blocks.filter((b) => b.kind === 'ABSTRACT');
  const opening = (abstractBlocks.length > 0 ? abstractBlocks : blocks)
    .map((b) => b.text)
    .join(' ')
    .slice(0, 6000);
  const present = new Set(contentTerms(opening));
  return wanted.filter((t) => present.has(t)).length / wanted.length >= IDENTITY_THRESHOLD;
}
