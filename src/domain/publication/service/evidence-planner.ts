import { ContentCoverage } from '../../../common/enum/research.enum';
import { contentTerms } from '../../research';
import type { EvidenceRequest, ResearchPaperView, SectionKind } from '../../research';
import { formatOf, SelectedArticle } from '../model/publication-run.model';
import { GROUNDING_RULES, ValidationIssue } from './validation-feedback';

/**
 * Deterministic evidence-gap detection after editorial selection (no LLM call decides anything
 * here). Full text is considered only for a selected article whose abstract-level analysis is
 * thin where the article needs substance, or whose earlier writing attempt failed a grounding
 * check (numbers, unreported cases, study scope). Formatting and wording failures (length,
 * empty fields) never trigger retrieval. The lead story and scientifically significant papers
 * come first.
 */
export type EvidenceGap =
  'THIN_METHODS' | 'NO_QUANTIFIED_FINDINGS' | 'FEW_FINDINGS' | 'GROUNDING_FAILURE';

const GAP_WEIGHT: Record<EvidenceGap, number> = {
  THIN_METHODS: 1,
  NO_QUANTIFIED_FINDINGS: 1,
  FEW_FINDINGS: 1,
  GROUNDING_FAILURE: 2,
};

/** Below this many words the method description cannot explain how a result was obtained. */
const THIN_METHOD_WORDS = 25;
/** Scientifically significant enough to be worth extra evidence even as a half page. */
const SIGNIFICANT = 0.5;
const MAX_TERMS = 40;

export interface EvidenceCandidate {
  item: SelectedArticle;
  gaps: EvidenceGap[];
  weight: number;
  request: EvidenceRequest;
}

export function evidenceGaps(
  view: ResearchPaperView,
  priorIssues: ValidationIssue[],
): EvidenceGap[] {
  // Only abstract-level analyses can be thin for lack of the full text.
  if (view.coverage !== ContentCoverage.ABSTRACT_ONLY) return [];
  const gaps: EvidenceGap[] = [];
  const { methods, findings } = view.analysis;
  if ((methods ?? '').split(/\s+/).filter(Boolean).length < THIN_METHOD_WORDS)
    gaps.push('THIN_METHODS');
  if (!findings.some((f) => /\d/.test(f.statement))) gaps.push('NO_QUANTIFIED_FINDINGS');
  if (findings.length < 2) gaps.push('FEW_FINDINGS');
  if (priorIssues.some((i) => GROUNDING_RULES.has(i.rule))) gaps.push('GROUNDING_FAILURE');
  return gaps;
}

/** Sections that answer the gaps, most wanted first. */
function focusFor(gaps: EvidenceGap[], issues: ValidationIssue[]): SectionKind[] {
  const focus: SectionKind[] = [];
  const add = (...kinds: SectionKind[]) =>
    kinds.forEach((k) => (focus.includes(k) ? undefined : focus.push(k)));
  if (gaps.includes('GROUNDING_FAILURE')) {
    for (const issue of issues) {
      if (issue.rule === 'STUDY_SCOPE') add('LIMITATIONS', 'DISCUSSION', 'RESULTS');
      if (issue.rule === 'NUMERIC' || issue.rule === 'ABSENCE_INFERENCE') add('RESULTS');
    }
  }
  if (gaps.includes('NO_QUANTIFIED_FINDINGS') || gaps.includes('FEW_FINDINGS')) add('RESULTS');
  if (gaps.includes('THIN_METHODS')) add('METHODS');
  add('RESULTS', 'METHODS');
  return focus;
}

/** The deterministic request for a paper's passages (sections wanted, terms, token cap). */
export function evidenceRequestFor(
  view: ResearchPaperView,
  gaps: EvidenceGap[],
  issues: ValidationIssue[],
  maxTokens: number,
): EvidenceRequest {
  return { focus: focusFor(gaps, issues), terms: evidenceTerms(view), maxTokens };
}

/** What the passages should be about: the paper's own method and finding vocabulary. */
export function evidenceTerms(view: ResearchPaperView): string[] {
  const a = view.analysis;
  const text = [
    view.title,
    a.methods,
    a.contribution,
    ...a.findings.map((f) => f.statement),
    ...a.limitations,
    ...a.keyTerms.map((k) => k.term),
  ].join(' ');
  return [...new Set(contentTerms(text))].slice(0, MAX_TERMS);
}

/**
 * Selected articles that would benefit from full-text passages, in priority order: lead story
 * first, then heavier gaps, then editorial significance. Half pages qualify only when significant
 * or after a grounding failure. The caller stops at the paper/token limits and skips papers
 * whose full text turns out to be unavailable.
 */
export function planEvidence(
  selection: SelectedArticle[],
  views: Map<string, ResearchPaperView>,
  issuesByAnalysis: Map<string, ValidationIssue[]>,
  maxTokensPerArticle: number,
): EvidenceCandidate[] {
  const candidates: (EvidenceCandidate & { order: number })[] = [];
  selection.forEach((item, order) => {
    const view = views.get(item.analysisId);
    if (!view) return;
    const issues = issuesByAnalysis.get(item.analysisId) ?? [];
    const gaps = evidenceGaps(view, issues);
    const weight = gaps.reduce((sum, g) => sum + GAP_WEIGHT[g], 0);
    if (weight === 0) return;
    const full = formatOf(item) === 'FULL_PAGE';
    const significant = (item.scores?.significance ?? 0) >= SIGNIFICANT;
    if (!(item.role === 'COVER' || full || significant || gaps.includes('GROUNDING_FAILURE')))
      return;
    candidates.push({
      item,
      gaps,
      weight,
      order,
      request: evidenceRequestFor(
        view,
        gaps,
        issues,
        full ? maxTokensPerArticle : Math.floor(maxTokensPerArticle / 2),
      ),
    });
  });
  return candidates
    .sort(
      (a, b) =>
        Number(b.item.role === 'COVER') - Number(a.item.role === 'COVER') ||
        b.weight - a.weight ||
        (b.item.scores?.significance ?? 0) - (a.item.scores?.significance ?? 0) ||
        a.order - b.order,
    )
    .map(({ order: _order, ...candidate }) => candidate);
}
