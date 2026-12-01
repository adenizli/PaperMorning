import { existsSync, readFileSync } from 'fs';
import {
  checkArticleText,
  groundingSourcesOf,
  validateArticle,
} from '../../../src/domain/publication/service/article-writing.service';
import { issuesFromFailure } from '../../../src/domain/publication/service/validation-feedback';
import type { ResearchPaperView } from '../../../src/domain/research';
import {
  PRODUCTION_ERROR_MESSAGE,
  PRODUCTION_REJECTED_SENTENCE,
  productionView,
} from '../../fixtures/production-2026-11-29.fixture';
import { cannedArticle } from '../../support/publication-fixtures';

/**
 * 2026-11-29 production false positive. The source says "The working edition is prospective
 * rather than experimental." and "Prospective, nonclinical research proposals."; the article
 * reported exactly that and was rejected as STUDY_SCOPE. Runs the production validator
 * (validateArticle with the production grounding sources), not a re-implementation.
 */
const write = (view: ResearchPaperView, sentence: string) =>
  validateArticle({ ...cannedArticle('Başlık'), limitations: sentence }, groundingSourcesOf(view));

function assertAcceptsSelfDescription(view: ResearchPaperView) {
  expect(() => write(view, PRODUCTION_REJECTED_SENTENCE)).not.toThrow();
  expect(checkArticleText(view, [PRODUCTION_REJECTED_SENTENCE])).toEqual([]);
}

/** Specific negatives this source never states: still rejected. */
const UNSUPPORTED = [
  'Yöntemin Alzheimer hastalarına uygulanabilirliği sınanmamış.',
  'Mikroakışkan platformların maliyet avantajı laboratuvarda test edilmemiş.',
  'Dijital ikiz modelleri bağımsız veri kümelerinde doğrulanmamış.',
  'Yazarlar, kuantum algılamanın sinir dokusunda henüz denenmediğini belirtiyor.',
];

describe('production regression 2026-11-29: a self-described prospective, non-experimental work', () => {
  it('the production error is the STUDY_SCOPE rejection of exactly this sentence', () => {
    expect(issuesFromFailure('VALIDATION_FAILED', PRODUCTION_ERROR_MESSAGE)).toEqual([
      { rule: 'STUDY_SCOPE', quote: PRODUCTION_REJECTED_SENTENCE },
    ]);
  });

  it('accepts the rejected sentence against the stored record (repository fixture)', () => {
    assertAcceptsSelfDescription(productionView());
  });

  it.each(UNSUPPORTED)('still rejects the unsupported specific claim %j', (sentence) => {
    expect(() => write(productionView(), sentence)).toThrow(/stated as absence in the study/);
  });

  it('still rejects the same characterisation when the source does not state it', () => {
    const silent = productionView({
      title: 'Regenerative microenvironments',
      abstract:
        'We describe a framework of ten studies on neural regeneration data and provenance.',
    });
    expect(() => write(silent, PRODUCTION_REJECTED_SENTENCE)).toThrow(
      /stated as absence in the study/,
    );
  });

  // The exact exported record (title, full stored abstract, analysis), when available locally:
  // PM_REGRESSION_FILE=~/Downloads/papermorning-regression.json. Never committed.
  const file = process.env.PM_REGRESSION_FILE;
  (file && existsSync(file) ? it : it.skip)('the full exported production record', () => {
    const record = JSON.parse(readFileSync(file!, 'utf8')) as {
      title: string;
      abstract: string;
      errorMessage: string;
      analysisRecord: { content: ResearchPaperView['analysis'] };
    };
    const view = productionView({
      title: record.title,
      abstract: record.abstract,
      analysis: record.analysisRecord.content,
    });
    expect(record.errorMessage).toBe(PRODUCTION_ERROR_MESSAGE);
    assertAcceptsSelfDescription(view);
    for (const sentence of UNSUPPORTED) {
      expect(() => write(view, sentence)).toThrow(/stated as absence in the study/);
    }
  });
});
