import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ClaimLostError } from '../../../src/common/persistence/claim-lost.error';
import { cliCommands } from '../../../src/bootstrap/cli';
import { envelope, UsageError } from '../../../src/bootstrap/cli-outcome';
import { KnowledgeLevel, TopicPriority } from '../../../src/domain/account';
import { PublicationRunRepositoryService } from '../../../src/domain/publication/repository/publication-run-repository.service';
import {
  MAX_RENDER_RECOVERIES,
  PublicationService,
} from '../../../src/domain/publication/service/publication.service';
import { ISSUE_TEMPLATE_VERSION } from '../../../src/service/pdf/issue-html.template';
import { PdfRenderError } from '../../../src/service/pdf/pdf-renderer';
import { FakeAnthropic } from '../../support/fake-anthropic';
import {
  FakeMailTransport,
  FakePdfRenderer,
  InMemoryFileStorage,
} from '../../support/fake-integrations';
import {
  createReader,
  routingHandler,
  seedAnalyzedPaper,
} from '../../support/publication-fixtures';
import { createResearchApp } from '../../support/research-app';

jest.setTimeout(180_000);

const EARLIER = '2026-11-23';
const DATE = '2026-11-24';
const USER = 'adenizli_render';
const topics = [
  { topicKey: 'robotics', priority: TopicPriority.HIGH, knowledgeLevel: KnowledgeLevel.BEGINNER },
];
const UNFIT = () => new PdfRenderError('Content cannot fit its print slot: a2', false);

/**
 * Render-only recovery of a FROZEN issue whose PDF failed (`publication:resume-render`,
 * PostgreSQL, fake Claude, fake renderer): the production 2026-11-29 state (FAILED at RENDERING,
 * PDF_RENDER_FAILED, non-retryable). The recovery renders the existing frozen snapshot only:
 * zero provider calls, no research, no article, evidence or Ufuk Raporu work.
 */
describe('render-only recovery (PostgreSQL)', () => {
  let app: INestApplication;
  let fake: FakeAnthropic;
  let db: DataSource;
  let renderer: FakePdfRenderer;
  let storage: InMemoryFileStorage;
  let search: jest.Mock;
  let reader: string;
  const service = () => app.get(PublicationService);
  const cli = (command: string, args: Record<string, string>) =>
    cliCommands[command](app, args).then((r) => envelope(command, r));
  const issueRow = async (date: string) =>
    (
      await db.query<
        {
          id: string;
          status: string;
          content: { issueNumber: number };
          content_hash: string;
          pdf_sha256: string | null;
          pdf_storage_key: string | null;
        }[]
      >(
        `SELECT i.id, i.status, i.content, i.content_hash, i.pdf_sha256, i.pdf_storage_key
           FROM issue i JOIN users u ON u.id = i.user_id
          WHERE u.username = $1 AND i.issue_date = $2`,
        [USER, date],
      )
    )[0];
  const runRow = async () =>
    (
      await db.query<
        {
          id: string;
          status: string;
          stage: string;
          attempt_count: number;
          retryable: boolean;
          error_kind: string | null;
          error_message: string | null;
          updated_at: Date;
          checkpoint: Record<string, unknown> & { renderRecoveries?: Record<string, unknown>[] };
        }[]
      >(
        `SELECT r.id, r.status, r.stage, r.attempt_count, r.retryable, r.error_kind,
                r.error_message, r.updated_at, r.checkpoint
           FROM publication_run r WHERE r.issue_date = $1`,
        [DATE],
      )
    )[0];
  const generationState = () =>
    db.query(
      `SELECT (SELECT json_agg(v ORDER BY v.id) FROM (SELECT id, status, attempt_count, updated_at FROM article_variant) v) AS variants,
              (SELECT json_agg(g ORDER BY g.id) FROM (SELECT id, status, attempt_count, updated_at FROM outlook_generation) g) AS outlooks,
              (SELECT count(*)::int FROM paper_analysis) AS analyses`,
    );

  beforeEach(async () => {
    fake = new FakeAnthropic(routingHandler());
    renderer = new FakePdfRenderer();
    storage = new InMemoryFileStorage();
    search = jest.fn().mockResolvedValue({ records: [], failures: [] });
    app = await createResearchApp({
      anthropic: fake,
      sources: { search },
      pdf: renderer,
      storage,
      mail: new FakeMailTransport(),
      env: { RESEARCH_HAIKU_SCREENING: 'false' },
    });
    db = app.get(DataSource);

    // An earlier, published issue (its PDF must never change) ...
    for (const title of ['Earlier one', 'Earlier two'])
      await seedAnalyzedPaper(app, 'robotics', { title, publishedAt: '2026-11-21' });
    reader = await createReader(app, USER, topics);
    expect((await service().prepareIssue(reader, EARLIER)).outcome).toBe('READY');
    // ... and the production state: the edition frozen, its PDF rejected by the layout.
    for (const title of ['Study A', 'Study B', 'Study C'])
      await seedAnalyzedPaper(app, 'robotics', { title, publishedAt: '2026-11-23' });
    renderer.outcomes = [UNFIT()];
    const failed = await service().prepareIssue(reader, DATE);
    expect(failed.run).toMatchObject({
      status: 'FAILED',
      stage: 'RENDERING',
      errorKind: 'PDF_RENDER_FAILED',
      retryable: false,
    });
    expect((await issueRow(DATE)).status).toBe('FROZEN');
  });
  afterEach(() => app.close());

  it('finishes the frozen snapshot with zero provider calls; audited; idempotent', async () => {
    const earlier = await issueRow(EARLIER);
    const earlierBytes = storage.files.get(earlier.pdf_storage_key!)!;
    const frozen = await issueRow(DATE);
    const runBefore = await runRow();
    const generationsBefore = await generationState();
    const calls = fake.calls.length;
    const searches = search.mock.calls.length;
    const renders = renderer.rendered.length;

    // Dry run: a real preflight render of the frozen snapshot, nothing written.
    const dry = await cli('publication:resume-render', { user: USER, date: DATE });
    expect(dry).toMatchObject({
      outcome: 'OK',
      mode: 'DRY_RUN',
      recoverable: true,
      refusals: [],
      databaseWrites: 0,
      issue: {
        id: frozen.id,
        status: 'FROZEN',
        issueNumber: frozen.content.issueNumber,
        contentHash: frozen.content_hash,
        pdfSha256: null,
      },
      templateVersion: ISSUE_TEMPLATE_VERSION,
      run: {
        status: 'FAILED',
        stage: 'RENDERING',
        errorKind: 'PDF_RENDER_FAILED',
        renderRecoveries: 0,
        maxRenderRecoveries: MAX_RENDER_RECOVERIES,
      },
      preflight: { outcome: 'OK' },
      articleCalls: 0,
      outlookCalls: 0,
      llmCalls: 0,
      exitCode: 0,
    });
    expect(renderer.rendered.length).toBe(renders + 1); // the preflight
    expect(await runRow()).toEqual(runBefore);
    expect(await issueRow(DATE)).toEqual(frozen);

    // Execution needs an explicit reason.
    await expect(
      cliCommands['publication:resume-render'](app, { user: USER, date: DATE, execute: 'true' }),
    ).rejects.toBeInstanceOf(UsageError);

    const done = await cli('publication:resume-render', {
      user: USER,
      date: DATE,
      execute: 'true',
      reason: 'test: issue-print-v6 render recovery',
    });
    expect(done).toMatchObject({
      outcome: 'READY',
      issueId: frozen.id,
      issueStatus: 'READY',
      contentHash: frozen.content_hash,
      articleCalls: 0,
      outlookCalls: 0,
      llmCalls: 0,
      exitCode: 0,
    });
    // Render only: no provider call, no research, no generation state touched.
    expect(fake.calls.length).toBe(calls);
    expect(search.mock.calls.length).toBe(searches);
    expect(await generationState()).toEqual(generationsBefore);

    const ready = await issueRow(DATE);
    expect(ready).toMatchObject({
      id: frozen.id,
      status: 'READY',
      content_hash: frozen.content_hash,
      content: frozen.content, // the same frozen snapshot: number, variants, outlook unchanged
    });
    expect(storage.files.get(ready.pdf_storage_key!)).toBeDefined();
    expect(renderer.rendered.at(-1)).toEqual(frozen.content); // rendered from the snapshot

    const run = await runRow();
    expect(run).toMatchObject({
      status: 'COMPLETED',
      stage: 'READY',
      attempt_count: runBefore.attempt_count + 1, // counted, never reset
    });
    expect(run.checkpoint.selection).toEqual(runBefore.checkpoint.selection);
    expect(run.checkpoint.variantIds).toEqual(runBefore.checkpoint.variantIds);
    expect(run.checkpoint.omitted).toEqual(runBefore.checkpoint.omitted);
    expect(run.checkpoint.outlook).toEqual(runBefore.checkpoint.outlook);
    expect(run.checkpoint.renderRecoveries).toEqual([
      expect.objectContaining({
        reason: 'test: issue-print-v6 render recovery',
        attemptCountBefore: runBefore.attempt_count,
        failure: {
          stage: 'RENDERING',
          errorKind: 'PDF_RENDER_FAILED',
          errorMessage: 'Content cannot fit its print slot: a2',
        },
        templateVersion: ISSUE_TEMPLATE_VERSION,
        issue: {
          id: frozen.id,
          issueNumber: frozen.content.issueNumber,
          contentHash: frozen.content_hash,
        },
      }),
    ]);

    // Idempotent on READY: nothing rendered, nothing written.
    const rendersAfter = renderer.rendered.length;
    const again = await cli('publication:resume-render', {
      user: USER,
      date: DATE,
      execute: 'true',
      reason: 'test: repeated',
    });
    expect(again).toMatchObject({ outcome: 'READY', issueStatus: 'READY', exitCode: 0 });
    expect(await cli('publication:resume-render', { user: USER, date: DATE })).toMatchObject({
      outcome: 'READY',
      alreadyReady: true,
      preflight: null,
    });
    expect(renderer.rendered.length).toBe(rendersAfter);
    expect(await issueRow(DATE)).toEqual(ready);
    expect(await runRow()).toEqual(run);

    // The earlier published issue and its PDF bytes are unchanged.
    expect(await issueRow(EARLIER)).toEqual(earlier);
    expect(storage.files.get(earlier.pdf_storage_key!)).toEqual(earlierBytes);
  });

  it('a failed recovery keeps the frozen snapshot and its audit; recoveries are bounded', async () => {
    const frozen = await issueRow(DATE);
    const before = await runRow();

    // A failed preflight refuses before any claim.
    renderer.outcomes = [UNFIT()];
    const refused = await cli('publication:resume-render', { user: USER, date: DATE });
    expect(refused).toMatchObject({
      outcome: 'NOT_RECOVERABLE',
      preflight: { outcome: 'FAILED' },
      refusals: [expect.stringMatching(/^Render preflight failed/)],
      exitCode: 3,
    });
    expect(await runRow()).toEqual(before);

    // Preflight passes, the final render fails: FAILED again, nothing published, audit kept.
    for (let i = 1; i <= MAX_RENDER_RECOVERIES; i++) {
      renderer.outcomes = [null, UNFIT()];
      const failed = await service().resumeRender(reader, DATE, `test: attempt ${i}`);
      expect(failed.outcome).toBe('FAILED');
      const run = await runRow();
      expect(run).toMatchObject({
        status: 'FAILED',
        stage: 'RENDERING',
        error_kind: 'PDF_RENDER_FAILED',
        retryable: false,
        attempt_count: before.attempt_count + i,
      });
      expect(run.checkpoint.renderRecoveries).toHaveLength(i);
      expect(run.checkpoint.renderRecoveries![0]).toMatchObject({
        reason: 'test: attempt 1',
        failure: { errorMessage: 'Content cannot fit its print slot: a2' },
      });
      const issue = await issueRow(DATE);
      expect(issue).toMatchObject({ status: 'FROZEN', pdf_sha256: null });
      expect(issue.content).toEqual(frozen.content);
      expect(issue.content_hash).toBe(frozen.content_hash);
    }
    const exhausted = await cli('publication:resume-render', { user: USER, date: DATE });
    expect(exhausted).toMatchObject({
      outcome: 'NOT_RECOVERABLE',
      refusals: [
        `Render recovery already used ${MAX_RENDER_RECOVERIES}/${MAX_RENDER_RECOVERIES} times`,
      ],
    });
  });

  it('an active render lease refuses; concurrent recoveries claim once; stale claims are fenced', async () => {
    const frozen = await issueRow(DATE);
    // Someone is rendering this issue right now.
    await db.query(
      `UPDATE issue SET render_token = gen_random_uuid(), render_lease_expires_at = now() + interval '5 minutes' WHERE id = $1`,
      [frozen.id],
    );
    expect(await cli('publication:resume-render', { user: USER, date: DATE })).toMatchObject({
      outcome: 'NOT_RECOVERABLE',
      refusals: ['Another worker holds the render lease of this issue'],
    });
    await db.query(
      `UPDATE issue SET render_token = NULL, render_lease_expires_at = NULL WHERE id = $1`,
      [frozen.id],
    );

    // A stale plan (attempt count or recovery count moved on) cannot claim.
    const runs = app.get(PublicationRunRepositoryService);
    const before = await runRow();
    expect(
      await runs.claimRenderRecovery(
        before.id,
        { attemptCount: before.attempt_count - 1, recoveries: 0 },
        MAX_RENDER_RECOVERIES,
        60,
        {},
      ),
    ).toBeNull();
    expect(
      await runs.claimRenderRecovery(
        before.id,
        { attemptCount: before.attempt_count, recoveries: 1 },
        MAX_RENDER_RECOVERIES,
        60,
        {},
      ),
    ).toBeNull();

    // Two operators at once: one claim, one audit, one READY issue.
    const results = await Promise.all([
      service().resumeRender(reader, DATE, 'test: operator one'),
      service().resumeRender(reader, DATE, 'test: operator two'),
    ]);
    expect(results.map((r) => r.outcome)).toContain('READY');
    for (const r of results) expect(['READY', 'NOT_RECOVERABLE']).toContain(r.outcome);
    const run = await runRow();
    expect(run.status).toBe('COMPLETED');
    expect(run.checkpoint.renderRecoveries).toHaveLength(1);
    expect(run.attempt_count).toBe(before.attempt_count + 1);
    expect((await issueRow(DATE)).status).toBe('READY');

    // The losing operator's (or any stale) token cannot touch the completed run.
    await expect(
      runs.complete(run.id, '00000000-0000-4000-8000-000000000000', frozen.id),
    ).rejects.toBeInstanceOf(ClaimLostError);
  });
});
