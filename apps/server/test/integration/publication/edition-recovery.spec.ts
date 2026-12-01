import { INestApplication } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { DataSource } from 'typeorm';
import { cliCommands } from '../../../src/bootstrap/cli';
import { envelope } from '../../../src/bootstrap/cli-outcome';
import { KnowledgeLevel, TopicPriority } from '../../../src/domain/account';
import { formatOf } from '../../../src/domain/publication/model/publication-run.model';
import { PublicationRunRepositoryService } from '../../../src/domain/publication/repository/publication-run-repository.service';
import {
  ARTICLE_WRITER_VERSION,
  ArticleWritingService,
} from '../../../src/domain/publication/service/article-writing.service';
import { PublicationService } from '../../../src/domain/publication/service/publication.service';
import { ResearchQueryService } from '../../../src/domain/research';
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
import { REJECTED_UNTESTED } from '../../fixtures/evidence.fixture';

jest.setTimeout(180_000);

const DATE = '2026-11-24';
const topics = [
  { topicKey: 'robotics', priority: TopicPriority.HIGH, knowledgeLevel: KnowledgeLevel.BEGINNER },
];
const promptOf = (params: Anthropic.MessageCreateParamsNonStreaming): string => {
  const content = params.messages[0]?.content;
  return typeof content === 'string' ? content : JSON.stringify(content);
};
const PAPER_B = /Makale başlığı: Robotics study B/;

/**
 * The 2026-11-29 production sequence (PostgreSQL, fake Claude): article B is rejected twice by
 * validation, then its third and last attempt is TRUNCATED; the publication run reaches attempt
 * 5/5 with TRUNCATED and the edition stays blocked. Recovery: the read-only dry run, then one
 * audited execution that omits B, reuses the finished lead and writes only the Ufuk Raporu.
 */
describe('exhausted edition recovery (PostgreSQL)', () => {
  let app: INestApplication;
  let fake: FakeAnthropic;
  let db: DataSource;
  let bCalls = 0;
  const calls = (task: string) => fake.calls.filter((c) => taskOf(c) === task).length;
  const cli = (command: string, args: Record<string, string>) =>
    cliCommands[command](app, args).then((r) => envelope(command, r));

  beforeEach(async () => {
    bCalls = 0;
    fake = new FakeAnthropic(
      routingHandler({
        ARTICLE: (params): FakeResponse => {
          const article = cannedArticle('Yazı', formatOfPrompt(params));
          if (!PAPER_B.test(promptOf(params))) return { data: article };
          bCalls++;
          // Attempts 1-2: the output fails validation; attempt 3: cut at the token limit.
          if (bCalls <= 2) return { data: { ...article, limitations: REJECTED_UNTESTED } };
          return { rawText: '{"headline": "Yarım kal', stopReason: 'max_tokens' };
        },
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

  async function blockedEdition() {
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Robotics study A',
      publishedAt: '2026-11-23',
    });
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Robotics study B',
      publishedAt: '2026-11-18',
    });
    const reader = await createReader(app, 'adenizli_test', topics);
    const service = app.get(PublicationService);

    // Run attempts 1 and 2 (the current orchestrator): B fails validation twice.
    expect((await service.prepareIssue(reader, DATE)).reason).toMatch(/VALIDATION_FAILED/);
    expect((await service.prepareIssue(reader, DATE, { force: true })).reason).toMatch(
      /VALIDATION_FAILED/,
    );

    // A recoverable-by-prepare run is not an exhausted edition: the dry run refuses.
    const early = await cli('publication:recover', { user: 'adenizli_test', date: DATE });
    expect(early).toMatchObject({ outcome: 'NOT_RECOVERABLE', exitCode: 3, databaseWrites: 0 });
    expect(early.refusals).toEqual([expect.stringMatching(/Attempts are not exhausted \(2\/5\)/)]);

    // Run attempts 3-5 as the PR #27 orchestrator ran them in production (it could not omit a
    // TRUNCATED article): the real fenced run claim, the real writer and variant rows; only the
    // old orchestration is replayed here. Attempt 3 is B's TRUNCATED write; attempts 4 and 5
    // fail on B's exhausted variant without any Claude call.
    const runs = app.get(PublicationRunRepositoryService);
    const writer = app.get(ArticleWritingService);
    const [run] = await db.query(`SELECT checkpoint FROM publication_run`);
    const itemB = run.checkpoint.selection[1];
    const [viewB] = await app
      .get(ResearchQueryService)
      .getByAnalysisIds([itemB.analysisId], ['robotics']);
    for (let attempt = 3; attempt <= 5; attempt++) {
      const claim = await runs.claim(reader, DATE, 900, 5, ARTICLE_WRITER_VERSION, true);
      if (claim.outcome !== 'CLAIMED') throw new Error(`attempt ${attempt}: ${claim.outcome}`);
      const failure = await writer
        .getOrWrite(viewB, 'tr', itemB.knowledgeLevel, formatOf(itemB))
        .then(
          () => null,
          (error: Error & { kind: string }) => error,
        );
      expect(failure).toMatchObject({ kind: 'TRUNCATED' });
      await runs.fail(claim.run.id, claim.claimToken, {
        kind: failure!.kind,
        message: failure!.message,
        retryable: true,
        nextAttemptAt: new Date(Date.now() + 3_600_000),
      });
    }
    return { reader, itemB };
  }

  it('reproduces 5/5 with TRUNCATED, then recovers once with an audited execution', async () => {
    const { reader, itemB } = await blockedEdition();

    // The production state: run 5/5 FAILED on TRUNCATED; B's variant: 3 attempts, TRUNCATED.
    const [blocked] = await db.query(
      `SELECT status, attempt_count, retryable, error_kind, updated_at FROM publication_run`,
    );
    expect(blocked).toMatchObject({
      status: 'FAILED',
      attempt_count: 5,
      retryable: true,
      error_kind: 'TRUNCATED',
    });
    const [variantB] = await db.query(
      `SELECT generation_fingerprint, status, attempt_count, error_kind FROM article_variant
        WHERE analysis_id = $1`,
      [itemB.analysisId],
    );
    expect(variantB).toMatchObject({ status: 'FAILED', attempt_count: 3, error_kind: 'TRUNCATED' });
    expect(bCalls).toBe(3);
    const [leadBefore] = await db.query(
      `SELECT id FROM article_variant WHERE status = 'COMPLETED'`,
    );

    // Blocked: even --force cannot claim an exhausted run (no Claude call).
    const llmBefore = fake.calls.length;
    const forced = await cli('publication:prepare', {
      user: 'adenizli_test',
      date: DATE,
      force: 'true',
    });
    expect(forced).toMatchObject({ outcome: 'FAILED', exitCode: 1 });
    expect(fake.calls.length).toBe(llmBefore);

    // Dry run: read-only, names the exhausted article and the recovered edition.
    const plan = await cli('publication:recover', { user: 'adenizli_test', date: DATE });
    expect(plan).toMatchObject({
      outcome: 'OK',
      mode: 'DRY_RUN',
      recoverable: true,
      databaseWrites: 0,
      llmCalls: 0,
      llmCallsIfExecuted: 2, // the Ufuk Raporu only: a generation and at most one repair
      run: { attempts: 5, maxAttempts: 5, errorKind: 'TRUNCATED', recoveredAt: null },
      exhausted: [
        {
          analysisId: itemB.analysisId,
          errorKind: 'TRUNCATED',
          attempts: 3,
          fingerprint: variantB.generation_fingerprint,
        },
      ],
      kept: [{ role: 'COVER', format: 'FULL_PAGE', article: 'FINISHED' }],
    });
    const [afterPlan] = await db.query(
      `SELECT status, attempt_count, retryable, error_kind, updated_at FROM publication_run`,
    );
    expect(afterPlan).toEqual(blocked);
    expect(fake.calls.length).toBe(llmBefore);

    // Execute once.
    const articles = calls('ARTICLE');
    const outlooks = calls('OUTLOOK');
    const done = await cli('publication:recover', {
      user: 'adenizli_test',
      date: DATE,
      execute: 'true',
      reason: 'test: 2026-11-29 recovery',
    });
    expect(done).toMatchObject({
      outcome: 'READY',
      exitCode: 0,
      attempts: 6, // counted on, never reset
      omitted: [
        { analysisId: itemB.analysisId, errorKind: 'TRUNCATED', attempts: 3, format: 'HALF_PAGE' },
      ],
      recovery: {
        reason: 'test: 2026-11-29 recovery',
        attemptCountBefore: 5,
        lastError: { kind: 'TRUNCATED' },
        exhausted: [{ analysisId: itemB.analysisId, errorKind: 'TRUNCATED', attempts: 3 }],
      },
      edition: [{ key: 'a1', paperKey: 'P1', role: 'COVER', format: 'FULL_PAGE' }],
    });
    expect(calls('ARTICLE')).toBe(articles); // nothing rewritten, B never retried
    expect(calls('OUTLOOK')).toBe(outlooks + 1); // Ufuk Raporu for the remaining edition

    const [issue] = await db.query(`SELECT id, status, content FROM issue`);
    expect(issue.status).toBe('READY');
    expect(issue.content.articles).toHaveLength(1);
    expect(issue.content.articles[0].provenance.variantId).toBe(leadBefore.id);
    expect(issue.content.cover.articleKey).toBe('a1');
    expect(issue.content.frontPage.lead.articleKey).toBe('a1');
    expect(issue.content.outlook.mode).toBe('SINGLE_STUDY');

    // Bounded: no second recovery; READY is immutable.
    const again = await cli('publication:recover', {
      user: 'adenizli_test',
      date: DATE,
      execute: 'true',
    });
    expect(again).toMatchObject({ outcome: 'NOT_RECOVERABLE', exitCode: 3 });
    expect(again.reason).toMatch(/READY \(immutable\)/);
    const [unchanged] = await db.query(`SELECT content FROM issue WHERE id = $1`, [issue.id]);
    expect(unchanged.content).toEqual(issue.content);
    expect(reader).toBeTruthy();
  });

  it('refuses a second recovery of the same run and a concurrent claim (fencing)', async () => {
    const { reader } = await blockedEdition();
    const runs = app.get(PublicationRunRepositoryService);
    const [row] = await db.query(`SELECT id, attempt_count FROM publication_run`);
    // Another worker's recovery claim wins first; the stale plan's claim must fail.
    const first = await runs.claimRecovery(row.id, row.attempt_count, 5, 900, { by: 'other' });
    expect(first?.outcome).toBe('CLAIMED');
    expect(await runs.claimRecovery(row.id, row.attempt_count, 5, 900, { by: 'late' })).toBeNull();
    const plan = await app.get(PublicationService).planRecovery(reader, DATE);
    expect(plan.recoverable).toBe(false);
  });
});
