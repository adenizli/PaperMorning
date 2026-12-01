import { INestApplication, Logger } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { DataSource } from 'typeorm';
import { cliCommands } from '../../../src/bootstrap/cli';
import { envelope } from '../../../src/bootstrap/cli-outcome';
import { KnowledgeLevel, TopicPriority } from '../../../src/domain/account';
import { ARTICLE_WRITER_VERSION } from '../../../src/domain/publication/service/article-writing.service';
import { PublicationService } from '../../../src/domain/publication/service/publication.service';
import { FakeAnthropic, FakeResponse } from '../../support/fake-anthropic';
import {
  FakeMailTransport,
  FakePdfRenderer,
  InMemoryFileStorage,
} from '../../support/fake-integrations';
import {
  cannedArticle,
  createReader,
  formatOfPrompt,
  routingHandler,
  seedAnalyzedPaper,
  taskOf,
} from '../../support/publication-fixtures';
import { createResearchApp } from '../../support/research-app';

jest.setTimeout(180_000);

const DATE = '2026-11-24';
const topics = [
  { topicKey: 'robotics', priority: TopicPriority.HIGH, knowledgeLevel: KnowledgeLevel.BEGINNER },
];
const promptOf = (params: Anthropic.MessageCreateParamsNonStreaming): string => {
  const content = params.messages[0]?.content;
  return typeof content === 'string' ? content : JSON.stringify(content);
};
const FINEDEX = /Makale başlığı: FineDex/;
const TRUNCATED: FakeResponse = { rawText: '{"headline": "Yarım kal', stopReason: 'max_tokens' };

/**
 * Article generation config gen-2 (PostgreSQL, fake Claude): the request each article call
 * sends, the usage log, recovery of an edition blocked under gen-1 through the existing
 * version-aware re-arm, and the isolated single-article trial.
 */
describe('article generation gen-2 (PostgreSQL)', () => {
  let app: INestApplication;
  let fake: FakeAnthropic;
  let db: DataSource;
  let truncateFineDex = true;
  const articleCalls = () => fake.calls.filter((c) => taskOf(c) === 'ARTICLE');
  const cli = (command: string, args: Record<string, string>) =>
    cliCommands[command](app, args).then((r) => envelope(command, r));

  beforeEach(async () => {
    truncateFineDex = true;
    fake = new FakeAnthropic(
      routingHandler({
        ARTICLE: (params) =>
          FINEDEX.test(promptOf(params)) && truncateFineDex
            ? TRUNCATED
            : { data: cannedArticle('Yazı', formatOfPrompt(params)) },
      }),
    );
    app = await createResearchApp({
      anthropic: fake,
      sources: { search: jest.fn().mockResolvedValue({ records: [], failures: [] }) },
      pdf: new FakePdfRenderer(),
      storage: new InMemoryFileStorage(),
      mail: new FakeMailTransport(),
      env: { RESEARCH_HAIKU_SCREENING: 'false' },
    });
    db = app.get(DataSource);
  });
  afterEach(() => app.close());

  /** Lead (full page), FineDex (half page), a third paper (half page), in this order. */
  async function edition() {
    const lead = await seedAnalyzedPaper(app, 'robotics', {
      title: 'Robotics lead study',
      publishedAt: '2026-11-23',
    });
    const finedex = await seedAnalyzedPaper(app, 'robotics', {
      title: 'FineDex dexterous grasping',
      publishedAt: '2026-11-21',
    });
    const third = await seedAnalyzedPaper(app, 'robotics', {
      title: 'Third robotics study',
      publishedAt: '2026-11-18',
    });
    const reader = await createReader(app, 'adenizli_gen2', topics);
    return { lead, finedex, third, reader };
  }

  it('sends the gen-2 limits and low effort, logs usage without content, keeps analysis settings', async () => {
    const logs: string[] = [];
    const spy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation((message: unknown) => void logs.push(String(message)));
    try {
      truncateFineDex = false;
      const { reader } = await edition();
      const ready = await app.get(PublicationService).prepareIssue(reader, DATE);
      expect(ready.outcome).toBe('READY');
    } finally {
      spy.mockRestore();
    }
    const configs = articleCalls().map((c) => ({
      format: formatOfPrompt(c),
      maxTokens: c.max_tokens,
      effort: (c as unknown as { output_config?: { effort?: string } }).output_config?.effort,
    }));
    expect(configs).toEqual([
      { format: 'FULL_PAGE', maxTokens: 6000, effort: 'low' },
      { format: 'HALF_PAGE', maxTokens: 3500, effort: 'low' },
      { format: 'HALF_PAGE', maxTokens: 3500, effort: 'low' },
    ]);
    // Research analysis keeps its own settings (no effort was configured there).
    const analysis = fake.calls.filter((c) => taskOf(c) === 'ANALYSIS');
    expect(analysis.length).toBeGreaterThan(0);
    for (const c of analysis) {
      expect((c as unknown as { output_config?: { effort?: string } }).output_config?.effort).toBe(
        undefined,
      );
    }
    const usage = logs.filter((l) => l.startsWith('ARTICLE_WRITING '));
    expect(usage).toHaveLength(3);
    expect(usage[1]).toMatch(
      /^ARTICLE_WRITING claude-sonnet-5-5: max_tokens=3500 effort=low input_tokens=1000 output_tokens=500 stop_reason=end_turn visible_chars=\d+$/,
    );
    expect(logs.join('\n')).not.toMatch(/Makale başlığı|sk-ant|x-api-key/);
  });

  it('recovers an edition blocked under gen-1 through the version-aware re-arm', async () => {
    const { lead, finedex, third, reader } = await edition();
    const service = app.get(PublicationService);
    const first = await service.prepareIssue(reader, DATE);
    expect(first.reason).toMatch(/^TRUNCATED/); // FineDex cut at its token limit
    const leadVariant = first.run!.checkpoint.variantIds![lead.analysisId];

    // The stored gen-1 state of production: FineDex used its 3 attempts on TRUNCATED, an earlier
    // article was omitted, the run is at 5/5, all written by article-v6 with the gen-1 config.
    await db.query(
      `UPDATE article_variant
          SET prompt_version = 'article-v6',
              generation_fingerprint = md5(generation_fingerprint) || md5(id::text),
              attempt_count = CASE WHEN status = 'FAILED' THEN 3 ELSE attempt_count END,
              error_kind = CASE WHEN status = 'FAILED' THEN 'TRUNCATED' ELSE error_kind END`,
    );
    const omission = {
      analysisId: third.analysisId,
      paperId: third.paperId,
      role: 'BRIEF',
      format: 'HALF_PAGE',
      attempts: 3,
      errorKind: 'TRUNCATED',
      reason: 'Claude output hit max_tokens before completing',
      at: '2026-11-29T05:40:00.000Z',
    };
    await db.query(
      `UPDATE publication_run
          SET attempt_count = 5, next_attempt_at = now() - interval '1 second',
              checkpoint = jsonb_set(jsonb_set(checkpoint, '{writerVersion}', '"article-v6"'),
                                     '{omitted}', $1::jsonb)`,
      [JSON.stringify([omission])],
    );
    const gen1Rows = () =>
      db.query<{ id: string; status: string; attempt_count: number }[]>(
        `SELECT id, status, attempt_count FROM article_variant
          WHERE prompt_version = 'article-v6' ORDER BY id`,
      );
    const gen1Before = await gen1Rows();
    expect(gen1Before.length).toBeGreaterThanOrEqual(2); // the lead (completed) and FineDex (failed)

    // With the gen-2 request FineDex now completes (the fake no longer cuts it off).
    truncateFineDex = false;
    const resumed = await service.prepareIssue(reader, DATE); // re-armed, not EXHAUSTED
    expect({ outcome: resumed.outcome, reason: resumed.reason }).toEqual({
      outcome: 'READY',
      reason: undefined,
    });

    const [run] = await db.query(`SELECT attempt_count, checkpoint FROM publication_run`);
    expect(run.attempt_count).toBe(1); // a fresh budget for the new writer version
    expect(run.checkpoint.writerVersion).toBe(ARTICLE_WRITER_VERSION);
    expect(run.checkpoint.omitted).toEqual([omission]); // preserved
    const [issue] = await db.query(`SELECT content FROM issue WHERE status = 'READY'`);
    const ids = issue.content.articles.map(
      (a: { provenance: { analysisId: string } }) => a.provenance.analysisId,
    );
    expect(ids).toEqual([lead.analysisId, finedex.analysisId]);
    expect(issue.content.articles[0].provenance.variantId).toBe(leadVariant); // not regenerated
    // One new article call (FineDex, gen-2 config); the old gen-1 rows are kept.
    const retried = articleCalls().filter((c) => FINEDEX.test(promptOf(c)));
    expect(retried.at(-1)).toMatchObject({ max_tokens: 3500, output_config: { effort: 'low' } });
    expect(await gen1Rows()).toEqual(gen1Before); // every gen-1 row kept as it was
  });

  it('article:trial: exact production inputs for one article, no state written', async () => {
    const { reader, finedex } = await edition();
    await app.get(PublicationService).prepareIssue(reader, DATE); // FineDex truncated once
    expect(reader).toBeTruthy();
    const count = async (): Promise<{ variants: number; issues: number }> => {
      const [row] = await db.query<{ variants: number; issues: number }[]>(
        `SELECT (SELECT count(*) FROM article_variant)::int AS variants,
                (SELECT count(*) FROM issue)::int AS issues`,
      );
      return row;
    };
    const before = await count();
    const calls = fake.calls.length;

    const dry = await cli('article:trial', { user: 'adenizli_gen2', date: DATE, match: 'FineDex' });
    expect(dry).toMatchObject({
      outcome: 'OK',
      mode: 'DRY_RUN',
      analysisId: finedex.analysisId,
      writerVersion: ARTICLE_WRITER_VERSION,
      model: 'claude-sonnet-5-5',
      format: 'HALF_PAGE',
      effort: 'low',
      maxTokens: 3500,
      variantStatus: 'FAILED',
      executed: false,
    });
    expect(fake.calls.length).toBe(calls);

    const failed = await cli('article:trial', {
      user: 'adenizli_gen2',
      date: DATE,
      match: 'FineDex',
      execute: 'true',
    });
    expect(failed).toMatchObject({
      outcome: 'FAILED',
      result: { outcome: 'TRUNCATED', outputTokens: 500, stopReason: 'max_tokens' },
    });

    truncateFineDex = false;
    const ok = await cli('article:trial', {
      user: 'adenizli_gen2',
      date: DATE,
      analysis: finedex.analysisId,
      execute: 'true',
    });
    expect(ok).toMatchObject({
      outcome: 'OK',
      mode: 'EXECUTE',
      result: { outcome: 'VALID', stopReason: 'end_turn', validationError: null, wordLimit: 300 },
    });
    expect(fake.calls.length).toBe(calls + 2); // one call per execution
    expect(await count()).toEqual(before); // no variant, no issue
  });
});
