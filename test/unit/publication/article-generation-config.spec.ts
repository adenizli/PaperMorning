import { fingerprint } from '../../../src/common/text/fingerprint';
import { KnowledgeLevel } from '../../../src/domain/account';
import {
  ARTICLE_GENERATION_CONFIG,
  ARTICLE_PROMPT_VERSION,
  ARTICLE_SCHEMA_VERSION,
  ARTICLE_WRITER_VERSION,
  ArticleWritingService,
  FORMAT_RULES,
} from '../../../src/domain/publication/service/article-writing.service';
import { FEEDBACK_WORST_CASE } from '../../../src/domain/publication/service/validation-feedback';
import { LlmService } from '../../../src/service/llm/llm.service';
import { LlmTask } from '../../../src/service/llm/llm.types';
import { productionView } from '../../fixtures/production-2026-11-29.fixture';
import { testConfig } from '../../support/test-config';

const view = productionView();
const sonnet = testConfig();
const llm = new LlmService(sonnet, null, {} as never);
const writer = new ArticleWritingService(sonnet, llm, {} as never);

describe('article generation config gen-2 (production truncations, 2026-11-29)', () => {
  it('raises the output ceilings: FULL 6000, HALF 3500 tokens', () => {
    expect(writer.request(view, KnowledgeLevel.BEGINNER, 'FULL_PAGE').maxTokens).toBe(6000);
    expect(writer.request(view, KnowledgeLevel.BEGINNER, 'HALF_PAGE').maxTokens).toBe(3500);
  });

  it('keeps the editorial word limits and the validation caps unchanged', () => {
    expect(FORMAT_RULES.FULL_PAGE).toMatchObject({ words: [300, 450], maxWords: 600 });
    expect(FORMAT_RULES.HALF_PAGE).toMatchObject({ words: [150, 220], maxWords: 300 });
  });

  it('asks the writing model for low effort when it supports effort', () => {
    expect(llm.modelFor(LlmTask.ARTICLE_WRITING)).toBe('claude-sonnet-5-5');
    expect(writer.request(view, KnowledgeLevel.BEGINNER, 'HALF_PAGE').effort).toBe('low');
  });

  it('sends no effort to a writing model that does not accept it; analysis is unaffected', () => {
    const older = testConfig({
      LLM_MODEL_WRITING: 'claude-haiku-4-5',
      LLM_PRICING_JSON: '{"claude-haiku-4-5":{"inputPerMTokUsd":1,"outputPerMTokUsd":5}}',
    });
    const olderLlm = new LlmService(older, null, {} as never);
    const request = new ArticleWritingService(older, olderLlm, {} as never).request(
      view,
      KnowledgeLevel.BEGINNER,
      'HALF_PAGE',
    );
    expect(request).not.toHaveProperty('effort');
    expect(olderLlm.supportsEffort(LlmTask.PAPER_ANALYSIS)).toBe(true); // capability only
  });

  it.each([
    ['claude-sonnet-5-5', true],
    ['claude-sonnet-5', true],
    ['claude-opus-5-5', true],
    ['claude-haiku-5-5', true],
    ['claude-sonnet-4-6', true],
    ['claude-opus-4-5', true],
    ['claude-haiku-4-5', false],
    ['claude-sonnet-4-5', false],
  ])('effort support for %s: %s', (model, supported) => {
    const config = testConfig({
      LLM_MODEL_WRITING: model,
      LLM_OPUS_ENABLED: 'true',
      LLM_PRICING_JSON: JSON.stringify({ [model]: { inputPerMTokUsd: 1, outputPerMTokUsd: 5 } }),
    });
    expect(new LlmService(config, null, {} as never).supportsEffort(LlmTask.ARTICLE_WRITING)).toBe(
      supported,
    );
  });

  it('reserves budget for exactly the request sent (new ceilings included)', () => {
    for (const format of ['FULL_PAGE', 'HALF_PAGE'] as const) {
      const sent = writer.request(view, KnowledgeLevel.BEGINNER, format, null, FEEDBACK_WORST_CASE);
      expect(writer.worstCaseCostUsd(view, KnowledgeLevel.BEGINNER, format)).toBe(
        llm.worstCaseCostUsd(sent),
      );
    }
    // Sonnet 5.5 output $10/M: the HALF_PAGE ceiling alone reserves $0.035 (was $0.020).
    const half = writer.worstCaseCostUsd(view, KnowledgeLevel.BEGINNER, 'HALF_PAGE');
    expect(half).toBeGreaterThan(0.035);
  });

  it('is a new writer version: gen-1 variants are never reused by fingerprint', () => {
    expect(ARTICLE_PROMPT_VERSION).toBe('article-v6'); // the prompt text did not change
    expect(ARTICLE_GENERATION_CONFIG).toBe('gen-2');
    expect(ARTICLE_WRITER_VERSION).toBe('article-v6+gen-2');
    const gen1 = fingerprint({
      analysisId: view.analysisId,
      analysisFingerprint: view.analysisFingerprint,
      language: 'tr',
      knowledgeLevel: KnowledgeLevel.BEGINNER,
      format: 'HALF_PAGE',
      evidence: null,
      model: 'claude-sonnet-5-5',
      promptVersion: ARTICLE_PROMPT_VERSION,
      schemaVersion: ARTICLE_SCHEMA_VERSION,
    });
    expect(writer.fingerprintFor(view, 'tr', KnowledgeLevel.BEGINNER, 'HALF_PAGE')).not.toBe(gen1);
  });
});
