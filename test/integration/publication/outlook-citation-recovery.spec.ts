import { INestApplication } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { DataSource } from 'typeorm';
import { cliCommands } from '../../../src/bootstrap/cli';
import { envelope } from '../../../src/bootstrap/cli-outcome';
import { KnowledgeLevel, TopicPriority } from '../../../src/domain/account';
import { OutlookGenerationRepositoryService } from '../../../src/domain/publication/repository/outlook-generation-repository.service';
import {
  OBSOLETE_OUTLOOK_CONTRACTS,
  OUTLOOK_VALIDATION_VERSION,
  OutlookService,
  POOLED_VALIDATION_CONTRACT,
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
import { P2_SENTENCE } from '../../fixtures/outlook-citation.fixture';

jest.setTimeout(180_000);

const DATE = '2026-11-24';
const USER = 'adenizli_citation';
const topics = [
  { topicKey: 'robotics', priority: TopicPriority.HIGH, knowledgeLevel: KnowledgeLevel.BEGINNER },
];
const GRAMMAR = 'The compiled grammar is too large, which would cause performance issues.';
/** The production outlook-v5 trial's local rejection, as recorded (pooled grounding). */
const POOLED_REJECTION = `Outlook output invalid: absence in an abstract stated as absence in the study (write "özette ..."): "${P2_SENTENCE}"`;
const promptOf = (params: Anthropic.MessageCreateParamsNonStreaming): string => {
  const content = params.messages[0]?.content;
  return typeof content === 'string' ? content : JSON.stringify(content);
};

/**
 * The 2026-11-29 production recovery path with fake Claude (PostgreSQL): written articles and an
 * omission; the outlook-v4 grammar rejection; the outlook-v5 trial rejected by POOLED grounding
 * for a sentence its cited paper (P2) states; the corrected, citation-aware validation; a valid
 * cached trial; and the audited resume. Fake-provider CI verifies orchestration and validation,
 * not provider behaviour.
 */
describe('citation-aware outlook recovery (PostgreSQL)', () => {
  let app: INestApplication;
  let fake: FakeAnthropic;
  let db: DataSource;
  let outlookMode: 'GRAMMAR' | 'VALID';
  const calls = (task: string) => fake.calls.filter((c) => taskOf(c) === task);
  const cli = (command: string, args: Record<string, string>) =>
    cliCommands[command](app, args).then((r) => envelope(command, r));

  beforeEach(async () => {
    outlookMode = 'GRAMMAR';
    fake = new FakeAnthropic(
      routingHandler({
        ARTICLE: (params): FakeResponse => {
          const article = cannedArticle('Yazı', formatOfPrompt(params));
          return /Makale başlığı: Study C/.test(promptOf(params))
            ? { data: { ...article, limitations: REJECTED_UNTESTED } }
            : { data: article };
        },
        OUTLOOK: (): FakeResponse => {
          if (outlookMode === 'GRAMMAR') {
            throw new Anthropic.BadRequestError(
              400,
              { type: 'error', error: { type: 'invalid_request_error', message: GRAMMAR } },
              GRAMMAR,
              new Headers(),
            );
          }
          // The production report: its first EVIDENCE claim is the P2 sentence, cited to P2.
          const report = cannedOutlook(['P1', 'P2']) as { evidence: object[] };
          report.evidence = [{ statement: P2_SENTENCE, paperKeys: ['P2'] }, ...report.evidence];
          return { data: outlookResponse(report) };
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

  it('recovers through a citation-aware trial and the audited resume, writing no article', async () => {
    // Edition: an empirical paper (P1), the non-empirical proposal (P2), one omitted article.
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Study A',
      publishedAt: '2026-11-23',
      abstractSuffix: ' Results show a 12% gain; we evaluate on two benchmarks.',
    });
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Study B',
      publishedAt: '2026-11-21',
      abstractSuffix:
        ' Prospective, nonclinical research proposals. No therapeutic efficacy, functional recovery or quantum advantage is established. These are prospective extensions of the master blueprint, not experimental findings.',
    });
    await seedAnalyzedPaper(app, 'robotics', { title: 'Study C', publishedAt: '2026-11-18' });
    const reader = await createReader(app, USER, topics);
    const service = app.get(PublicationService);
    await service.prepareIssue(reader, DATE);
    await service.prepareIssue(reader, DATE, { force: true });
    const blocked = await service.prepareIssue(reader, DATE, { force: true });
    expect(blocked.run).toMatchObject({
      stage: 'OUTLOOK',
      retryable: false,
      errorKind: 'REQUEST_REJECTED',
    });
    const { omitted, variantIds } = blocked.run!.checkpoint;
    expect(omitted).toHaveLength(1);
    const articleCalls = calls('ARTICLE').length;
    const variantsBefore = await db.query(
      `SELECT id, status, attempt_count, updated_at FROM article_variant ORDER BY id`,
    );

    // Production history: the rejection was of outlook-v4; the outlook-v5 trial then failed on
    // pooled grounding (recorded through the real generation repository: claim + fail).
    const ids = blocked
      .run!.checkpoint.selection!.map((s) => s.analysisId)
      .filter((id) => !omitted!.some((o) => o.analysisId === id));
    const views = await app.get(ResearchQueryService).getByAnalysisIds(ids, ['robotics']);
    const papers = ids.map((id, i) => ({
      paperKey: `P${i + 1}`,
      view: views.find((v) => v.analysisId === id)!,
    }));
    const outlook = app.get(OutlookService);
    const fp = (contract?: { promptVersion: string; schemaVersion: number }) =>
      outlook.fingerprintFor(papers, 'tr', KnowledgeLevel.BEGINNER, contract);
    await db.query(
      `UPDATE outlook_generation SET fingerprint = $1, prompt_version = 'outlook-v4' WHERE fingerprint = $2`,
      [fp(OBSOLETE_OUTLOOK_CONTRACTS[0]), fp()],
    );
    const generations = app.get(OutlookGenerationRepositoryService);
    const trial = await generations.claim({
      fingerprint: fp(POOLED_VALIDATION_CONTRACT),
      model: 'claude-sonnet-5-5',
      promptVersion: 'outlook-v5',
      leaseSeconds: 900,
    });
    if (trial.outcome !== 'CLAIMED') throw new Error('not claimed');
    await generations.fail(trial.record.id, trial.claimToken, {
      kind: 'VALIDATION_FAILED',
      message: POOLED_REJECTION,
      retryable: true,
    });
    const history = () =>
      db.query(
        `SELECT fingerprint, status, prompt_version, error_kind, attempt_count FROM outlook_generation
          WHERE status = 'FAILED' ORDER BY prompt_version`,
      );
    const failedBefore = await history();
    expect(
      failedBefore.map((r: { prompt_version: string; error_kind: string }) => [
        r.prompt_version,
        r.error_kind,
      ]),
    ).toEqual([
      ['outlook-v4', 'REQUEST_REJECTED'],
      ['outlook-v5', 'VALIDATION_FAILED'],
    ]);

    // Read-only plan: resumable, zero articles to write.
    const plan = await cli('publication:resume-outlook', { user: USER, date: DATE });
    expect(plan).toMatchObject({
      outcome: 'OK',
      resumable: true,
      articleCallsIfExecuted: 0,
      rejected: { promptVersion: 'outlook-v4' },
      current: { status: null },
    });

    // The corrected validation, verified by a cached trial (the pooled rejection is fed back).
    const dry = await cli('outlook:trial', { user: USER, date: DATE });
    expect(dry).toMatchObject({
      contract: {
        promptVersion: 'outlook-v5',
        schemaVersion: 4,
        validationVersion: OUTLOOK_VALIDATION_VERSION,
      },
      effort: 'medium',
      feedbackIncluded: true,
      schema: { enums: 0, unions: 0 },
    });
    outlookMode = 'VALID';
    const outlooks = calls('OUTLOOK').length;
    const verified = await cli('outlook:trial', { user: USER, date: DATE, execute: 'true' });
    expect(verified).toMatchObject({
      outcome: 'OK',
      result: { outcome: 'VALID', storedForReuse: true },
    });
    const sent = calls('OUTLOOK').slice(outlooks);
    expect(sent).toHaveLength(1);
    expect(promptOf(sent[0])).toContain('Önceki deneme otomatik kanıt denetiminden geçmedi');
    expect(promptOf(sent[0])).toContain('[STUDY_SCOPE]');

    // Audited resume: the cached report, no Claude call of any kind.
    const done = await cli('publication:resume-outlook', {
      user: USER,
      date: DATE,
      execute: 'true',
      reason: 'test: citation-aware outlook validation',
    });
    expect(done).toMatchObject({
      outcome: 'READY',
      omitted,
      outlookResume: { contract: { validationVersion: OUTLOOK_VALIDATION_VERSION } },
    });
    expect(calls('OUTLOOK')).toHaveLength(outlooks + 1);
    expect(calls('ARTICLE')).toHaveLength(articleCalls); // zero additional article calls

    const [run] = await db.query(`SELECT checkpoint FROM publication_run`);
    expect(run.checkpoint.variantIds).toEqual(variantIds);
    expect(run.checkpoint.omitted).toEqual(omitted);
    expect(
      await db.query(
        `SELECT id, status, attempt_count, updated_at FROM article_variant ORDER BY id`,
      ),
    ).toEqual(variantsBefore); // completed variants untouched
    expect(await history()).toEqual(failedBefore); // failed attempts and their audit kept
    const [issue] = await db.query(`SELECT content FROM issue WHERE status = 'READY'`);
    expect(issue.content.outlook.evidence[0]).toEqual({
      statement: P2_SENTENCE,
      paperKeys: ['P2'],
    });
  });
});
