import { ContentCoverage, PublicationStatus } from '../../src/common/enum/research.enum';
import type { EvidenceExcerpt, EvidencePack, ResearchPaperView } from '../../src/domain/research';
import { evidenceTokens } from '../../src/domain/research/service/evidence-selection';

/**
 * The two article sentences rejected in the 2026-11-29 edition (production, article-v5). The
 * abstracts below are deterministic stand-ins: the production abstracts are not in this
 * repository. They cover the cases the validator must tell apart.
 */
export const REJECTED_EMPIRICAL =
  'Ampirik bulgu bildirilmiyor; çalışma açıkça deneysel değil, ileriye dönük.';
export const REJECTED_UNTESTED =
  'Aday denklemlerin nörorejenerasyona uygulanabilirliği sınanmamış.';

/** The work presents itself as non-empirical: an explicitly reported negative. */
export const PERSPECTIVE_ABSTRACT =
  'In this perspective, we argue that regeneration biology needs quantitative theory. We outline candidate equations for axon growth and a research agenda for neuroregeneration. No experimental data are presented.';
/** Says explicitly that the applicability remains untested: a reported negative about X. */
export const UNTESTED_ABSTRACT =
  'We derive candidate governing equations for axon growth from published measurements. Their applicability to neuroregeneration remains to be tested experimentally.';
/** Silent about testing: "untested" would be an inference from missing evidence. */
export const SILENT_ABSTRACT =
  'We derive candidate governing equations for axon growth that may be relevant to neuroregeneration.';
/** An empirical paper that also uses the word "perspective": the marker does not apply. */
export const EMPIRICAL_ABSTRACT =
  'From a systems perspective, we evaluate the equations on 3 datasets of regenerating axons; results show a 12% lower prediction error than a diffusion baseline.';

let n = 0;

export function evidenceView(
  overrides: Partial<ResearchPaperView> & { methods?: string; findings?: string[] } = {},
): ResearchPaperView {
  n++;
  const { methods, findings, ...rest } = overrides;
  return {
    analysisId: `ev-analysis-${n}`,
    analysisFingerprint: `ev-fp-${n}`,
    paperId: `ev-paper-${n}`,
    paperVersionId: `ev-version-${n}`,
    topicKey: 'robotics',
    topicKeys: ['robotics'],
    relevanceScore: 0.8,
    title: 'Scalable Robot Learning with Shared Policies',
    authors: ['A. Researcher'],
    doi: null,
    arxivId: '2611.00001',
    publicationStatus: PublicationStatus.PREPRINT,
    publishedAt: '2026-11-27',
    venue: 'arXiv',
    abstract:
      'We train one shared policy for robotic manipulation and report that it reduces training compute compared with per-task policies.',
    coverage: ContentCoverage.ABSTRACT_ONLY,
    analysis: {
      summary: 'A shared policy reduces training compute.',
      problem: 'Per-task policies are expensive.',
      priorApproach: 'One policy per task.',
      contribution: 'A shared transformer policy.',
      methods: methods ?? 'A shared policy is trained.',
      findings: (findings ?? ['Training compute is reduced compared with per-task policies.']).map(
        (statement) => ({ statement, evidence: 'Abstract.' }),
      ),
      limitations: ['Only the abstract was read.'],
      keyTerms: [{ term: 'transformer policy', explanation: 'A neural policy.' }],
      openQuestions: [],
    },
    sourceReferences: [{ kind: 'ARXIV', label: 'arXiv', url: 'https://arxiv.org/abs/2611.00001' }],
    analyzedAt: new Date('2026-11-27T00:00:00Z'),
    ...rest,
  };
}

export function excerpt(
  ref: string,
  text: string,
  extra: Partial<EvidenceExcerpt> = {},
): EvidenceExcerpt {
  return {
    ref,
    section: '3 Results',
    sectionKind: 'RESULTS',
    page: 2,
    text,
    tokens: Math.ceil(Buffer.byteLength(text) / 3),
    ...extra,
  };
}

export function evidencePack(
  excerpts: EvidenceExcerpt[],
  fingerprint = 'e'.repeat(64),
): EvidencePack {
  return {
    fingerprint,
    paperVersionId: 'ev-version',
    documentSha256: 'd'.repeat(64),
    extractionVersion: 'extract-v1',
    selectionVersion: 'select-v1',
    sourceUrl: 'https://export.arxiv.org/pdf/2611.00001v1',
    contentType: 'PDF',
    documentTruncated: false,
    excerpts,
    tokens: evidenceTokens(excerpts),
  };
}

/** Passages of the synthetic paper (src/service/document/synthetic-pdf.ts), as selected. */
export const SYNTHETIC_EXCERPTS = [
  excerpt(
    'E1',
    'We train one transformer policy on 12 manipulation tasks in simulation. Each task uses 470,000 simulated trials; the baseline trains one policy per task with the same budget.',
    { section: '2 Methods', sectionKind: 'METHODS', page: 1 },
  ),
  excerpt(
    'E2',
    'Compared with the per-task baseline, the shared policy reduces training compute by 35% while matching success rates within 2 percentage points on 11 of 12 tasks.',
  ),
  excerpt('E3', 'On the remaining task, the insertion task, success drops from 81% to 64%.'),
];
