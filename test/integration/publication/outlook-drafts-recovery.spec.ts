import { INestApplication } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { DataSource } from 'typeorm';
import { cliCommands } from '../../../src/bootstrap/cli';
import { envelope } from '../../../src/bootstrap/cli-outcome';
import { KnowledgeLevel, TopicPriority } from '../../../src/domain/account';
import { OutlookGenerationRepositoryService } from '../../../src/domain/publication/repository/outlook-generation-repository.service';
import {
  OBSOLETE_OUTLOOK_CONTRACTS,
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
import {
  CONDITIONAL_SENTENCE,
  P2_FREE_SENTENCE,
  UNNAMED_NEGATIVE,
} from '../../fixtures/outlook-drafts.fixture';

jest.setTimeout(240_000);

const DATE = '2026-11-24';
const USER = 'adenizli_drafts';
const topics = [
  { topicKey: 'robotics', priority: TopicPriority.HIGH, knowledgeLevel: KnowledgeLevel.BEGINNER },
];
const GRAMMAR = 'The compiled grammar is too large, which would cause performance issues.';
const rejection = (sentence: string) =>
  `Outlook output invalid: absence in an abstract stated as absence in the study (write "özette ..."): "${sentence}"`;
const promptOf = (params: Anthropic.MessageCreateParamsNonStreaming): string => {
  const content = params.messages[0]?.content;
  return typeof content === 'string' ? content : JSON.stringify(content);
};
const REPAIRED_GAP = 'Saha doğrulaması özette belirtilmiyor.';

/**
 * The 2026-11-29 production recovery path with persistent drafts (PostgreSQL, fake Claude):
 * four written articles and one omission; the outlook-v4 grammar rejection; the pooled outlook-v5
 * failure; two citation-1 failures (the conditional sentence, then the P2 sentence), whose
 * provider outputs were never stored; then ONE generation whose single failing sentence is
 * repaired by ONE small call, inspected, and published by the audited resume with no further
 * call. READY issues stay immutable. Fake-provider CI verifies orchestration and validation, not
 * provider behaviour.
 */
describe('Ufuk Raporu recovery through drafts and targeted repair (PostgreSQL)', () => {
  let app: INestApplication;
  let fake: FakeAnthropic;
  let db: DataSource;
  let outlookMode: 'GRAMMAR' | 'DRAFT';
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
        OUTLOOK: (params): FakeResponse => {
          if (outlookMode === 'GRAMMAR') {
            throw new Anthropic.BadRequestError(
              400,
              { type: 'error', error: { type: 'invalid_request_error', message: GRAMMAR } },
              GRAMMAR,
              new Headers(),
            );
          }
          // What the production attempts contained: the conditional sentence, the P2 sentence in
          // a free field, plus one genuinely unsupported unattributed negative.
          const prompt = promptOf(params);
          const keys = [...new Set([...prompt.matchAll(/"paperKey": "(P\d+)"/g)].map((m) => m[1]))];
          // The non-empirical proposal (Study B), whatever its position in the edition.
          const proposal = /"paperKey": "(P\d+)",\s*"title": "Study B"/.exec(prompt)![1];
          const response = outlookResponse(cannedOutlook(keys));
          response.uncertainties = [CONDITIONAL_SENTENCE, UNNAMED_NEGATIVE];
          response.gapSynthesis = P2_FREE_SENTENCE.replace('P2', proposal);
          return { data: response };
        },
        OUTLOOK_REPAIR: (): FakeResponse => ({
          data: { edits: [{ path: 'uncertainties[1]', text: REPAIRED_GAP, items: [] }] },
        }),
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

  it('inspects, repairs once and resumes; nothing is regenerated and READY stays immutable', async () => {
    const empirical = ' Results show a 12% gain; we evaluate on two benchmarks.';
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Study A',
      publishedAt: '2026-11-23',
      abstractSuffix: empirical,
    });
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Study B',
      publishedAt: '2026-11-21',
      abstractSuffix:
        ' Prospective, nonclinical research proposals. No therapeutic efficacy, functional recovery or quantum advantage is established. These are prospective extensions of the master blueprint, not experimental findings.',
    });
    await seedAnalyzedPaper(app, 'robotics', { title: 'Study C', publishedAt: '2026-11-20' });
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Study D',
      publishedAt: '2026-11-19',
      abstractSuffix: empirical,
    });
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Study E',
      publishedAt: '2026-11-18',
      abstractSuffix: empirical,
    });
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
    const ids = blocked
      .run!.checkpoint.selection!.map((s) => s.analysisId)
      .filter((id) => !omitted!.some((o) => o.analysisId === id));
    expect(ids).toHaveLength(4); // four written articles, as in production
    const articleCalls = calls('ARTICLE').length;
    const variantsBefore = await db.query(
      `SELECT id, status, attempt_count, updated_at FROM article_variant ORDER BY id`,
    );

    // Production history (recorded through the real repository: claim + fail).
    const views = await app.get(ResearchQueryService).getByAnalysisIds(ids, ['robotics']);
    const papers = ids.map((id, i) => ({
      paperKey: `P${i + 1}`,
      view: views.find((v) => v.analysisId === id)!,
    }));
    const proposalKey = papers.find((p) => p.view.title === 'Study B')!.paperKey;
    const proposalGap = P2_FREE_SENTENCE.replace('P2', proposalKey);
    const outlook = app.get(OutlookService);
    const fp = (contract?: { promptVersion: string; schemaVersion: number }) =>
      outlook.fingerprintFor(papers, 'tr', KnowledgeLevel.BEGINNER, contract);
    await db.query(
      `UPDATE outlook_generation SET fingerprint = $1, prompt_version = 'outlook-v4' WHERE fingerprint = $2`,
      [fp(OBSOLETE_OUTLOOK_CONTRACTS[0]), fp()],
    );
    const generations = app.get(OutlookGenerationRepositoryService);
    const failAttempt = async (fingerprint: string, message: string) => {
      const claim = await generations.claim({
        fingerprint,
        model: 'claude-sonnet-5-5',
        promptVersion: 'outlook-v5',
        leaseSeconds: 900,
      });
      if (claim.outcome !== 'CLAIMED') throw new Error('not claimed');
      await generations.fail(claim.record.id, claim.claimToken, {
        kind: 'VALIDATION_FAILED',
        message,
        retryable: true,
      });
    };
    await failAttempt(fp(POOLED_VALIDATION_CONTRACT), rejection(P2_SENTENCE));
    await failAttempt(fp(), rejection(CONDITIONAL_SENTENCE.replace(/\.$/, '')));
    await failAttempt(fp(), rejection(P2_FREE_SENTENCE));
    const history = () =>
      db.query(
        `SELECT fingerprint, status, prompt_version, error_kind, attempt_count FROM outlook_generation
          WHERE fingerprint <> $1 ORDER BY prompt_version`,
        [fp()],
      );
    const historyBefore = await history();

    // 1. Inspect: the earlier provider outputs were never stored; one generation remains.
    const inspected = await cli('outlook:drafts', { user: USER, date: DATE });
    expect(inspected).toMatchObject({
      outcome: 'OK',
      generation: { status: 'FAILED', attempts: 2, maxAttempts: 3, retryable: true },
      drafts: [],
      latestDraft: null,
      plannedAction: 'GENERATE',
      callsIfExecuted: { min: 1, max: 2 },
    });
    expect(await cli('outlook:repair', { user: USER, date: DATE })).toMatchObject({
      outcome: 'NOT_RECOVERABLE',
      refusal: expect.stringContaining('GENERATE'),
      exitCode: 3,
    });
    const resumePlan = await cli('publication:resume-outlook', { user: USER, date: DATE });
    expect(resumePlan).toMatchObject({
      outcome: 'OK',
      resumable: true,
      articleCallsIfExecuted: 0,
      outlookCallsIfExecuted: 2,
      current: { status: 'FAILED', attempts: 2, maxAttempts: 3, plannedAction: 'GENERATE' },
    });

    // 2. One attempt: a generation whose single failing sentence is repaired by one call.
    outlookMode = 'DRAFT';
    const outlookBefore = calls('OUTLOOK').length; // the grammar-rejected call of the blocked run
    const trial = await cli('outlook:trial', { user: USER, date: DATE, execute: 'true' });
    expect(trial).toMatchObject({
      outcome: 'OK',
      plannedAction: 'GENERATE',
      result: {
        outcome: 'VALID',
        action: 'REPAIR',
        draftRevision: 2,
        repair: { outcome: 'APPLIED', fields: 1, evidenceKeys: [] },
      },
    });
    expect((trial.result as { calls: { kind: string }[] }).calls.map((c) => c.kind)).toEqual([
      'GENERATION',
      'REPAIR',
    ]);
    expect([calls('OUTLOOK').length - outlookBefore, calls('OUTLOOK_REPAIR').length]).toEqual([
      1, 1,
    ]);
    // The generation prompt carried the last recorded rejection as feedback.
    expect(promptOf(calls('OUTLOOK').at(-1)!)).toContain('[STUDY_SCOPE]');

    // 3. Inspect the drafts before consuming the audited resume.
    const after = await cli('outlook:drafts', { user: USER, date: DATE });
    expect(after).toMatchObject({
      generation: { status: 'COMPLETED', attempts: 3 },
      plannedAction: 'REUSE',
      callsIfExecuted: { min: 0, max: 0 },
      drafts: [
        {
          revision: 2,
          parentRevision: 1,
          kind: 'REPAIR',
          status: 'VALID',
          attempt: 3,
          patchedPaths: ['uncertainties[1]'],
        },
        {
          revision: 1,
          kind: 'GENERATION',
          status: 'INVALID',
          attempt: 3,
          responseStored: true,
          diagnostics: {
            validatorRevision: 'citation-1.r2',
            repairable: true,
            violations: [
              expect.objectContaining({
                rule: 'outlook.grounding.study-scope',
                field: 'development.uncertainties[1]',
                path: 'uncertainties[1]',
                sentence: UNNAMED_NEGATIVE,
                evidence: { basis: 'UNATTRIBUTED', papers: [] },
              }),
            ],
          },
        },
      ],
    });
    // Inspection prints diagnostics and usage, never a full draft.
    expect(JSON.stringify(after)).not.toContain('Hesaplama açısından verimli eğitim');

    // 4. The audited resume reuses the stored report: no call of any kind.
    const before = fake.calls.length;
    const done = await cli('publication:resume-outlook', {
      user: USER,
      date: DATE,
      execute: 'true',
      reason: 'test: repaired Ufuk Raporu draft',
    });
    expect(done).toMatchObject({ outcome: 'READY', omitted });
    expect(fake.calls.length).toBe(before);
    expect(calls('ARTICLE')).toHaveLength(articleCalls); // zero additional article calls
    const [run] = await db.query(`SELECT checkpoint FROM publication_run`);
    expect(run.checkpoint.variantIds).toEqual(variantIds);
    expect(run.checkpoint.omitted).toEqual(omitted);
    expect(
      await db.query(
        `SELECT id, status, attempt_count, updated_at FROM article_variant ORDER BY id`,
      ),
    ).toEqual(variantsBefore);
    expect(await history()).toEqual(historyBefore); // earlier failures and their audit kept
    const [issue] = await db.query<{ id: string; content: { outlook: Record<string, unknown> } }[]>(
      `SELECT id, content FROM issue WHERE status = 'READY'`,
    );
    expect(issue.content.outlook).toMatchObject({
      development: { uncertainties: [CONDITIONAL_SENTENCE, REPAIRED_GAP] },
      insufficientEvidence: { synthesis: proposalGap },
    });

    // 5. READY is immutable: nothing re-runs, nothing is written.
    const frozen = await db.query(`SELECT content, pdf_sha256 FROM issue WHERE id = $1`, [
      issue.id,
    ]);
    expect(await cli('outlook:repair', { user: USER, date: DATE, execute: 'true' })).toMatchObject({
      outcome: 'NOT_RECOVERABLE',
      executed: false,
    });
    expect(
      await cli('publication:resume-outlook', { user: USER, date: DATE, execute: 'true' }),
    ).toMatchObject({ outcome: 'NOT_RECOVERABLE' });
    expect(await cli('outlook:trial', { user: USER, date: DATE, execute: 'true' })).toMatchObject({
      outcome: 'OK',
      result: { action: 'REUSE', calls: [] },
    });
    expect(fake.calls.length).toBe(before);
    expect(
      await db.query(`SELECT content, pdf_sha256 FROM issue WHERE id = $1`, [issue.id]),
    ).toEqual(frozen);
  });
});
