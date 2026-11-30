import { INestApplication } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { DataSource } from 'typeorm';
import { cliCommands } from '../../../src/bootstrap/cli';
import { envelope } from '../../../src/bootstrap/cli-outcome';
import { KnowledgeLevel, TopicPriority } from '../../../src/domain/account';
import {
  OBSOLETE_OUTLOOK_CONTRACTS,
  OutlookService,
} from '../../../src/domain/publication/service/outlook.service';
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
  cannedOutlook,
  createReader,
  formatOfPrompt,
  outlookResponse,
  routingHandler,
  seedAnalyzedPaper,
  taskOf,
} from '../../support/publication-fixtures';
import { createResearchApp } from '../../support/research-app';
import { REJECTED_UNTESTED } from '../../fixtures/evidence.fixture';

jest.setTimeout(180_000);

const DATE = '2026-11-24';
const USER = 'adenizli_outlook';
const topics = [
  { topicKey: 'robotics', priority: TopicPriority.HIGH, knowledgeLevel: KnowledgeLevel.BEGINNER },
];
const GRAMMAR =
  'The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools.';
const promptOf = (params: Anthropic.MessageCreateParamsNonStreaming): string => {
  const content = params.messages[0]?.content;
  return typeof content === 'string' ? content : JSON.stringify(content);
};

type OutlookMode = 'GRAMMAR' | 'OTHER_400' | 'VALID';

/**
 * The 2026-11-29 OUTLOOK blocker with fake Claude (PostgreSQL): every article is written (one
 * omitted after its bounded retries), then the provider permanently rejects the Ufuk Raporu
 * schema for grammar size. The narrow, audited resume writes the report under the flat contract
 * with zero additional article calls. NOTE: the fake provider does not compile grammars; this
 * proves the orchestration, not that Anthropic accepts the new schema (see outlook:trial).
 */
describe('outlook grammar rejection and resume (PostgreSQL)', () => {
  let app: INestApplication;
  let fake: FakeAnthropic;
  let db: DataSource;
  let outlookMode: OutlookMode;
  const calls = (task: string) => fake.calls.filter((c) => taskOf(c) === task);
  const cli = (command: string, args: Record<string, string>) =>
    cliCommands[command](app, args).then((r) => envelope(command, r));

  beforeEach(async () => {
    outlookMode = 'GRAMMAR';
    fake = new FakeAnthropic(
      routingHandler({
        ARTICLE: (params): FakeResponse => {
          const article = cannedArticle('Yazı', formatOfPrompt(params));
          return /Makale başlığı: Robotics study C/.test(promptOf(params))
            ? { data: { ...article, limitations: REJECTED_UNTESTED } } // always invalid
            : { data: article };
        },
        OUTLOOK: (params): FakeResponse => {
          if (outlookMode === 'GRAMMAR' || outlookMode === 'OTHER_400') {
            const message = outlookMode === 'GRAMMAR' ? GRAMMAR : 'messages: field required';
            throw new Anthropic.BadRequestError(
              400,
              { type: 'error', error: { type: 'invalid_request_error', message } },
              message,
              new Headers(),
            );
          }
          const keys = [
            ...new Set([...promptOf(params).matchAll(/"paperKey": "(P\d+)"/g)].map((m) => m[1])),
          ];
          return { data: outlookResponse(cannedOutlook(keys)) };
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

  /**
   * A and B written, C omitted after 3 rejected attempts, then OUTLOOK rejected (permanent).
   * `obsolete`: the stored rejection is moved to the obsolete outlook-v4 contract, as in
   * production (the rejected request was the schema-3 one).
   */
  async function blockedAtOutlook(obsolete = true) {
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Robotics study A',
      publishedAt: '2026-11-23',
    });
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Robotics study B',
      publishedAt: '2026-11-21',
    });
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Robotics study C',
      publishedAt: '2026-11-18',
    });
    const reader = await createReader(app, USER, topics);
    const service = app.get(PublicationService);
    await service.prepareIssue(reader, DATE); // C rejected (1)
    await service.prepareIssue(reader, DATE, { force: true }); // C rejected (2)
    const blocked = await service.prepareIssue(reader, DATE, { force: true }); // C omitted; OUTLOOK 400
    expect(blocked.run).toMatchObject({
      status: 'FAILED',
      stage: 'OUTLOOK',
      retryable: false,
      errorKind: 'REQUEST_REJECTED',
    });
    expect(blocked.run!.errorMessage).toMatch(/compiled grammar is too large/);
    if (obsolete) {
      const run = blocked.run!;
      const omitted = new Set(run.checkpoint.omitted!.map((o) => o.analysisId));
      const ids = run.checkpoint
        .selection!.map((s) => s.analysisId)
        .filter((id) => !omitted.has(id));
      const views = await app.get(ResearchQueryService).getByAnalysisIds(ids, ['robotics']);
      const papers = ids.map((id, i) => ({
        paperKey: `P${i + 1}`,
        view: views.find((v) => v.analysisId === id)!,
      }));
      const outlook = app.get(OutlookService);
      const current = outlook.fingerprintFor(papers, 'tr', KnowledgeLevel.BEGINNER);
      const legacy = outlook.fingerprintFor(
        papers,
        'tr',
        KnowledgeLevel.BEGINNER,
        OBSOLETE_OUTLOOK_CONTRACTS[0],
      );
      await db.query(
        `UPDATE outlook_generation SET fingerprint = $1, prompt_version = 'outlook-v4' WHERE fingerprint = $2`,
        [legacy, current],
      );
    }
    return { reader, run: blocked.run! };
  }

  it('resumes once under the flat contract: zero article calls, omissions and articles kept', async () => {
    const { reader, run } = await blockedAtOutlook();
    const articleCalls = calls('ARTICLE').length;
    expect(articleCalls).toBe(5); // A, B, and C three times
    const omitted = run.checkpoint.omitted;
    expect(omitted).toHaveLength(1);
    const variantsBefore = run.checkpoint.variantIds;

    // Blocked: a permanent failure, even with --force; no call.
    const forced = await app.get(PublicationService).prepareIssue(reader, DATE, { force: true });
    expect(forced.outcome).toBe('FAILED');
    expect(fake.calls.length).toBe(
      articleCalls + calls('OUTLOOK').length + calls('ANALYSIS').length,
    );

    const [before] = await db.query(
      `SELECT status, attempt_count, updated_at FROM publication_run`,
    );
    const plan = await cli('publication:resume-outlook', { user: USER, date: DATE });
    expect(plan).toMatchObject({
      outcome: 'OK',
      mode: 'DRY_RUN',
      resumable: true,
      databaseWrites: 0,
      articleCallsIfExecuted: 0,
      outlookCallsIfExecuted: 2, // upper bound: one generation and at most one targeted repair
      papers: [{ paperKey: 'P1' }, { paperKey: 'P2' }],
      rejected: { promptVersion: 'outlook-v4' },
      run: { stage: 'OUTLOOK', errorKind: 'REQUEST_REJECTED', retryable: false, attempts: 3 },
    });
    expect(await db.query(`SELECT status, attempt_count, updated_at FROM publication_run`)).toEqual(
      [before],
    );

    outlookMode = 'VALID';
    const outlooks = calls('OUTLOOK').length;
    const done = await cli('publication:resume-outlook', {
      user: USER,
      date: DATE,
      execute: 'true',
      reason: 'test: obsolete outlook schema',
    });
    expect(done).toMatchObject({
      outcome: 'READY',
      attempts: 4, // counted on, never reset
      omitted,
      outlookResume: {
        reason: 'test: obsolete outlook schema',
        attemptCountBefore: 3,
        rejected: { promptVersion: 'outlook-v4' },
        contract: { promptVersion: 'outlook-v5', schemaVersion: 4 },
      },
      edition: [{ paperKey: 'P1', role: 'COVER' }, { paperKey: 'P2' }],
    });
    expect(calls('ARTICLE')).toHaveLength(articleCalls); // zero additional article calls
    const resumed = calls('OUTLOOK').slice(outlooks);
    expect(resumed).toHaveLength(1);
    const request = resumed[0] as unknown as {
      output_config: { effort?: string; format: { schema: unknown } };
    };
    expect(request.output_config.effort).toBe('medium');
    expect(JSON.stringify(request.output_config.format.schema)).not.toMatch(/"enum"|"anyOf"/);

    const [row] = await db.query(`SELECT checkpoint FROM publication_run`);
    expect(row.checkpoint.variantIds).toEqual(variantsBefore); // finished articles reused
    const again = await cli('publication:resume-outlook', {
      user: USER,
      date: DATE,
      execute: 'true',
    });
    expect(again).toMatchObject({ outcome: 'NOT_RECOVERABLE', exitCode: 3 });
  });

  it('refuses anything narrower than the obsolete-contract grammar rejection', async () => {
    // Rejected under the CURRENT contract: nothing obsolete to resume from.
    await blockedAtOutlook(false);
    const current = await cli('publication:resume-outlook', { user: USER, date: DATE });
    expect(current).toMatchObject({ outcome: 'NOT_RECOVERABLE', resumable: false });
    expect(current.refusals).toEqual([
      expect.stringMatching(/No recorded grammar rejection of an obsolete outlook contract/),
    ]);
  });

  it('refuses another HTTP 400 at OUTLOOK (stays permanent)', async () => {
    outlookMode = 'OTHER_400';
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Robotics study A',
      publishedAt: '2026-11-23',
    });
    const reader = await createReader(app, USER, topics);
    const failed = await app.get(PublicationService).prepareIssue(reader, DATE);
    expect(failed.run).toMatchObject({
      stage: 'OUTLOOK',
      retryable: false,
      errorKind: 'REQUEST_REJECTED',
    });
    const plan = await cli('publication:resume-outlook', { user: USER, date: DATE });
    expect(plan.refusals).toEqual([expect.stringMatching(/not the grammar-size rejection/)]);
  });

  it('outlook:trial: one verification call whose valid report preparation then reuses', async () => {
    await blockedAtOutlook();
    const dry = await cli('outlook:trial', { user: USER, date: DATE });
    expect(dry).toMatchObject({
      outcome: 'OK',
      mode: 'DRY_RUN',
      contract: { promptVersion: 'outlook-v5', schemaVersion: 4 },
      effort: 'medium',
      schema: { enums: 0, unions: 0, objects: 3 },
      papers: [{ paperKey: 'P1' }, { paperKey: 'P2' }],
      executed: false,
    });
    outlookMode = 'VALID';
    const outlooks = calls('OUTLOOK').length;
    const trial = await cli('outlook:trial', { user: USER, date: DATE, execute: 'true' });
    expect(trial).toMatchObject({
      outcome: 'OK',
      result: { outcome: 'VALID', mode: 'CROSS_STUDY', storedForReuse: true },
    });
    expect(calls('OUTLOOK')).toHaveLength(outlooks + 1);

    const articles = calls('ARTICLE').length;
    const done = await cli('publication:resume-outlook', {
      user: USER,
      date: DATE,
      execute: 'true',
    });
    expect(done.outcome).toBe('READY');
    expect(calls('OUTLOOK')).toHaveLength(outlooks + 1); // reused: not paid twice
    expect(calls('ARTICLE')).toHaveLength(articles);
  });
});
