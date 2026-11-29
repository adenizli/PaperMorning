import { INestApplication } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { DataSource } from 'typeorm';
import { ClaimLostError } from '../../../src/common/persistence/claim-lost.error';
import { KnowledgeLevel } from '../../../src/domain/account';
import { OutlookDraftRepositoryService } from '../../../src/domain/publication/repository/outlook-draft-repository.service';
import { OutlookGenerationRepositoryService } from '../../../src/domain/publication/repository/outlook-generation-repository.service';
import {
  OUTLOOK_PROMPT_VERSION,
  OUTLOOK_SCHEMA_VERSION,
  OUTLOOK_VALIDATION_VERSION,
  OutlookService,
  OutlookTrace,
  parseOutlookResponse,
} from '../../../src/domain/publication/service/outlook.service';
import { FakeAnthropic, FakeResponse } from '../../support/fake-anthropic';
import {
  FakeMailTransport,
  FakePdfRenderer,
  InMemoryFileStorage,
} from '../../support/fake-integrations';
import { routingHandler, taskOf } from '../../support/publication-fixtures';
import { createResearchApp } from '../../support/research-app';
import { EMPIRICAL_ABSTRACT } from '../../fixtures/outlook-citation.fixture';
import {
  CONDITIONAL_SENTENCE,
  draftResponse,
  FlatResponse,
  productionEdition,
  UNNAMED_NEGATIVE,
} from '../../fixtures/outlook-drafts.fixture';

jest.setTimeout(180_000);

const LEVEL = KnowledgeLevel.BEGINNER;
const promptOf = (params: Anthropic.MessageCreateParamsNonStreaming): string => {
  const content = params.messages[0]?.content;
  return typeof content === 'string' ? content : JSON.stringify(content);
};
/** One unattributed negative and one P2 claim the P2 abstract does not state. */
const invalidDraft = () =>
  draftResponse((r) => {
    r.uncertainties = ['Ölçek belirsiz.', UNNAMED_NEGATIVE];
    r.claims.push({
      section: 'EVIDENCE',
      statement: 'P2 sahada test edilmedi.',
      paperKeys: ['P2'],
      kind: '',
      evidenceStrength: '',
    } as never);
  });
const GOOD_PATCH = {
  edits: [
    {
      path: 'claims[6].statement',
      text: 'P2 yazarları çalışmanın deneysel bulgu içermediğini belirtiyor.',
      items: [],
    },
    { path: 'uncertainties[1]', text: 'Saha doğrulaması özette belirtilmiyor.', items: [] },
  ],
};
const repaired = (): FlatResponse => {
  const r = invalidDraft();
  r.claims[6].statement = GOOD_PATCH.edits[0].text;
  r.uncertainties[1] = GOOD_PATCH.edits[1].text;
  return r;
};

/**
 * Persistent Ufuk Raporu drafts and targeted repair (PostgreSQL, fake Claude): what is stored,
 * how many calls each path makes, fencing, crash recovery, concurrency, retry limits and budget.
 * Fake-provider CI verifies orchestration and validation, not provider behaviour.
 */
describe('Ufuk Raporu drafts and targeted repair (PostgreSQL)', () => {
  let app: INestApplication;
  let fake: FakeAnthropic;
  let db: DataSource;
  let outlookAnswer: () => FakeResponse | Promise<FakeResponse>;
  let repairAnswer: (params: Anthropic.MessageCreateParamsNonStreaming) => FakeResponse;
  const papers = productionEdition();
  const calls = (task: string) => fake.calls.filter((c) => taskOf(c) === task);
  const outlook = () => app.get(OutlookService);
  const run = (options: { trace?: OutlookTrace; waitMs?: number; pollMs?: number } = {}) =>
    outlook().getOrCreate(papers, 'tr', LEVEL, options);
  const outcome = (promise: Promise<unknown>) =>
    promise.then(
      () => 'VALID',
      (e: { kind?: string }) => e.kind ?? 'ERROR',
    );
  const drafts = () =>
    db.query<
      {
        revision: number;
        parent_revision: number | null;
        kind: string;
        status: string;
        attempt: number;
        validator_revision: string | null;
        stored: boolean;
      }[]
    >(
      `SELECT revision, parent_revision, kind, status, attempt, validator_revision,
              response IS NOT NULL AS stored
         FROM outlook_draft ORDER BY revision`,
    );
  const generation = async () =>
    (
      await db.query<
        {
          id: string;
          status: string;
          attempt_count: number;
          error_kind: string | null;
          error_message: string | null;
          report: unknown;
        }[]
      >(
        `SELECT id, status, attempt_count, error_kind, error_message, report FROM outlook_generation`,
      )
    )[0];

  async function start(env: Record<string, string> = {}) {
    fake = new FakeAnthropic(
      routingHandler({
        OUTLOOK: () => outlookAnswer(),
        OUTLOOK_REPAIR: (params) => repairAnswer(params),
      }),
    );
    app = await createResearchApp({
      anthropic: fake,
      sources: { search: jest.fn().mockResolvedValue({ records: [], failures: [] }) },
      pdf: new FakePdfRenderer(),
      storage: new InMemoryFileStorage(),
      mail: new FakeMailTransport(),
      env: { RESEARCH_HAIKU_SCREENING: 'false', ...env },
    });
    db = app.get(DataSource);
  }

  beforeEach(async () => {
    outlookAnswer = () => ({ data: draftResponse() });
    repairAnswer = () => ({ data: GOOD_PATCH });
    await start();
  });
  afterEach(() => app.close());

  it('an initially valid output: one call, one VALID draft, no repair', async () => {
    const trace: OutlookTrace = { calls: [] };
    await run({ trace });
    expect([calls('OUTLOOK').length, calls('OUTLOOK_REPAIR').length]).toEqual([1, 0]);
    expect(trace).toMatchObject({ action: 'GENERATE', draftRevision: 1 });
    expect(await drafts()).toEqual([
      expect.objectContaining({
        revision: 1,
        kind: 'GENERATION',
        status: 'VALID',
        attempt: 1,
        validator_revision: 'citation-1.r2',
        stored: true,
      }),
    ]);
    expect(await generation()).toMatchObject({ status: 'COMPLETED', attempt_count: 1 });
    const [row] = await db.query<
      { prompt_version: string; schema_version: number; validation_version: string }[]
    >(`SELECT prompt_version, schema_version, validation_version, usage FROM outlook_draft`);
    expect(row).toMatchObject({
      prompt_version: OUTLOOK_PROMPT_VERSION,
      schema_version: OUTLOOK_SCHEMA_VERSION,
      validation_version: OUTLOOK_VALIDATION_VERSION,
      usage: { inputTokens: 1000, outputTokens: 500, stopReason: 'end_turn' },
    });
  });

  it('a sentence-level failure is repaired with one small call; nothing else changes', async () => {
    outlookAnswer = () => ({ data: invalidDraft() });
    const trace: OutlookTrace = { calls: [] };
    const report = await run({ trace });
    expect([calls('OUTLOOK').length, calls('OUTLOOK_REPAIR').length]).toEqual([1, 1]);
    expect(trace).toMatchObject({
      action: 'REPAIR',
      draftRevision: 2,
      repair: { outcome: 'APPLIED', fields: 2, evidenceKeys: ['P2'] },
    });
    // The report is exactly the draft with the two failing fields replaced.
    expect(report).toEqual(
      parseOutlookResponse(repaired(), papers, {
        fingerprint: report.fingerprint,
        model: report.model,
      }),
    );
    expect(await drafts()).toEqual([
      expect.objectContaining({ revision: 1, kind: 'GENERATION', status: 'INVALID', attempt: 1 }),
      expect.objectContaining({
        revision: 2,
        parent_revision: 1,
        kind: 'REPAIR',
        status: 'VALID',
        attempt: 1,
      }),
    ]);
    expect(await generation()).toMatchObject({ status: 'COMPLETED', attempt_count: 1 });
    // The repair request carries only P2's evidence and the two failing fields.
    const request = promptOf(calls('OUTLOOK_REPAIR')[0]);
    expect(request).toContain('uncertainties[1]');
    expect(request).not.toContain(EMPIRICAL_ABSTRACT.slice(0, 40));
    expect(request).not.toContain('Depo robotlarında');
    expect(Buffer.byteLength(request)).toBeLessThan(
      Buffer.byteLength(promptOf(calls('OUTLOOK')[0])),
    );
    const [stored] = await db.query<
      { diagnostics: { violations: { rule: string; path: string }[] } }[]
    >(`SELECT diagnostics FROM outlook_draft WHERE revision = 1`);
    expect(stored.diagnostics.violations.map((v) => [v.rule, v.path])).toEqual([
      ['outlook.grounding.study-scope', 'claims[6].statement'],
      ['outlook.grounding.study-scope', 'uncertainties[1]'],
    ]);
  });

  it('a repair that is still invalid fails the attempt; the next attempt repairs the stored draft', async () => {
    outlookAnswer = () => ({ data: invalidDraft() });
    repairAnswer = () => ({
      data: {
        edits: [
          { path: 'claims[6].statement', text: 'P2 sahada sınanmadı.', items: [] },
          { path: 'uncertainties[1]', text: 'Hiçbir çalışma sahada test edilmedi.', items: [] },
        ],
      },
    });
    await expect(outcome(run())).resolves.toBe('VALIDATION_FAILED');
    expect(await generation()).toMatchObject({
      status: 'FAILED',
      attempt_count: 1,
      error_kind: 'VALIDATION_FAILED',
      report: null,
    });
    expect((await drafts()).map((d) => [d.revision, d.kind, d.status])).toEqual([
      [1, 'GENERATION', 'INVALID'],
      [2, 'REPAIR', 'INVALID'],
    ]);

    repairAnswer = () => ({ data: GOOD_PATCH });
    const trace: OutlookTrace = { calls: [] };
    await run({ trace });
    // Attempt 2: one repair of r2, no new generation.
    expect([calls('OUTLOOK').length, calls('OUTLOOK_REPAIR').length]).toEqual([1, 2]);
    expect(trace.calls.map((c) => c.kind)).toEqual(['REPAIR']);
    expect((await drafts()).at(-1)).toMatchObject({
      revision: 3,
      parent_revision: 2,
      kind: 'REPAIR',
      status: 'VALID',
      attempt: 2,
    });
    expect(await generation()).toMatchObject({ status: 'COMPLETED', attempt_count: 2 });
  });

  it('a malicious or invalid patch is rejected whole: nothing applied, nothing published', async () => {
    outlookAnswer = () => ({ data: invalidDraft() });
    repairAnswer = () => ({
      data: {
        edits: [
          { path: 'claims[0].paperKeys', text: 'P1', items: [] },
          { path: 'uncertainties[1]', text: 'Özette belirtilmiyor.', items: [] },
        ],
      },
    });
    const trace: OutlookTrace = { calls: [] };
    await expect(outcome(run({ trace }))).resolves.toBe('VALIDATION_FAILED');
    expect(trace.repair).toMatchObject({
      outcome: 'REJECTED',
      rejection: 'PATH_NOT_ALLOWED (claims[0].paperKeys)',
    });
    expect((await drafts()).map((d) => [d.revision, d.kind, d.status, d.stored])).toEqual([
      [1, 'GENERATION', 'INVALID', true],
      [2, 'REPAIR', 'REJECTED', false],
    ]);
    const failed = await generation();
    expect(failed).toMatchObject({ status: 'FAILED', report: null });
    // The recorded failure stays the draft's own validation failure (retry feedback).
    expect(failed.error_message).toMatch(/stated as absence in the study/);
  });

  it('a structural failure is not sent to repair; the next attempt regenerates with feedback', async () => {
    outlookAnswer = () => ({
      data: draftResponse((r) => (r.claims[0].paperKeys = ['P1'])), // cross-study synthesis, 1 key
    });
    await expect(outcome(run())).resolves.toBe('VALIDATION_FAILED');
    expect([calls('OUTLOOK').length, calls('OUTLOOK_REPAIR').length]).toEqual([1, 0]);
    expect(await drafts()).toEqual([expect.objectContaining({ status: 'INVALID' })]);

    outlookAnswer = () => ({ data: draftResponse() });
    await run();
    expect([calls('OUTLOOK').length, calls('OUTLOOK_REPAIR').length]).toEqual([2, 0]);
    expect(promptOf(calls('OUTLOOK')[1])).toContain(
      'Önceki deneme otomatik kanıt denetiminden geçmedi',
    );
    expect(await generation()).toMatchObject({ status: 'COMPLETED', attempt_count: 2 });
  });

  it('retry limit: after three failed attempts no call is made and the plan says EXHAUSTED', async () => {
    outlookAnswer = () => ({ data: draftResponse((r) => (r.claims[0].paperKeys = ['P1'])) });
    for (let i = 0; i < 3; i++) await expect(outcome(run())).resolves.toBe('VALIDATION_FAILED');
    expect(await generation()).toMatchObject({ status: 'FAILED', attempt_count: 3 });
    const before = fake.calls.length;
    await expect(outcome(run())).resolves.toBe('VALIDATION_FAILED');
    expect(fake.calls.length).toBe(before);
    expect(await generation()).toMatchObject({ attempt_count: 3 });
    const plan = await outlook().planFor(papers, 'tr', LEVEL);
    expect(plan).toMatchObject({ action: 'EXHAUSTED', calls: { min: 0, max: 0 } });
    expect((await drafts()).length).toBe(3);
  });

  it('budget: a shortfall is refused before the claim (no call, no attempt consumed)', async () => {
    await app.close();
    await start({ LLM_DAILY_BUDGET_USD: '0.01' });
    await expect(outcome(run())).resolves.toBe('BUDGET_EXCEEDED');
    expect(fake.calls.length).toBe(0);
    expect(await generation()).toBeUndefined();
    const plan = await outlook().planFor(papers, 'tr', LEVEL);
    expect(plan).toMatchObject({ action: 'GENERATE', calls: { min: 1, max: 2 } });
    expect(plan.worstCaseUsd).toBeGreaterThan(0.01);
  });

  it("crash recovery: the next attempt revalidates a crashed worker's draft without a call", async () => {
    const generations = app.get(OutlookGenerationRepositoryService);
    const repo = app.get(OutlookDraftRepositoryService);
    const fp = outlook().fingerprintFor(papers, 'tr', LEVEL);
    const crashed = await generations.claim({
      fingerprint: fp,
      model: 'claude-sonnet-5-5',
      promptVersion: OUTLOOK_PROMPT_VERSION,
      leaseSeconds: 900,
    });
    if (crashed.outcome !== 'CLAIMED') throw new Error('not claimed');
    const fence = { generationId: crashed.record.id, claimToken: crashed.claimToken };
    // The provider answered, the draft was persisted, then the worker died before validating.
    await repo.insert(fence, {
      kind: 'GENERATION',
      parentRevision: null,
      contract: {
        promptVersion: OUTLOOK_PROMPT_VERSION,
        schemaVersion: OUTLOOK_SCHEMA_VERSION,
        validationVersion: OUTLOOK_VALIDATION_VERSION,
      },
      response: draftResponse(),
      usage: null,
    });
    await db.query(`UPDATE outlook_generation SET lease_expires_at = now() - interval '1 minute'`);

    const trace: OutlookTrace = { calls: [] };
    await run({ trace });
    expect(fake.calls.length).toBe(0);
    expect(trace).toMatchObject({ action: 'REVALIDATE', draftRevision: 1, calls: [] });
    expect(await drafts()).toEqual([expect.objectContaining({ revision: 1, status: 'VALID' })]);
    expect(await generation()).toMatchObject({ status: 'COMPLETED', attempt_count: 2 });

    // The crashed worker's fencing token is dead: it can write nothing.
    await expect(
      repo.insert(fence, {
        kind: 'REPAIR',
        parentRevision: 1,
        contract: {
          promptVersion: OUTLOOK_PROMPT_VERSION,
          schemaVersion: OUTLOOK_SCHEMA_VERSION,
          validationVersion: OUTLOOK_VALIDATION_VERSION,
        },
        response: draftResponse(),
        usage: null,
      }),
    ).rejects.toBeInstanceOf(ClaimLostError);
    const [draft] = await db.query<{ id: string }[]>(`SELECT id FROM outlook_draft`);
    await expect(
      repo.recordValidation(fence, draft.id, 'INVALID', {}, 'stale'),
    ).rejects.toBeInstanceOf(ClaimLostError);
  });

  it('concurrent workers: one generation call, one set of drafts, the same report', async () => {
    outlookAnswer = async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      return { data: invalidDraft() };
    };
    const [a, b] = await Promise.all([
      run({ waitMs: 20_000, pollMs: 50 }),
      run({ waitMs: 20_000, pollMs: 50 }),
    ]);
    expect(a).toEqual(b);
    expect([calls('OUTLOOK').length, calls('OUTLOOK_REPAIR').length]).toEqual([1, 1]);
    expect((await drafts()).map((d) => d.revision)).toEqual([1, 2]);
  });

  it('revival: a stored draft the current validator accepts completes even an exhausted generation, with no call', async () => {
    // A citation-1 r1 rejection (the conditional sentence) stored as a draft, attempts used up.
    const generations = app.get(OutlookGenerationRepositoryService);
    const repo = app.get(OutlookDraftRepositoryService);
    const fp = outlook().fingerprintFor(papers, 'tr', LEVEL);
    const claim = await generations.claim({
      fingerprint: fp,
      model: 'claude-sonnet-5-5',
      promptVersion: OUTLOOK_PROMPT_VERSION,
      leaseSeconds: 900,
    });
    if (claim.outcome !== 'CLAIMED') throw new Error('not claimed');
    const fence = { generationId: claim.record.id, claimToken: claim.claimToken };
    const draft = await repo.insert(fence, {
      kind: 'GENERATION',
      parentRevision: null,
      contract: {
        promptVersion: OUTLOOK_PROMPT_VERSION,
        schemaVersion: OUTLOOK_SCHEMA_VERSION,
        validationVersion: OUTLOOK_VALIDATION_VERSION,
      },
      response: draftResponse((r) => (r.uncertainties = [CONDITIONAL_SENTENCE])),
      usage: null,
    });
    await repo.recordValidation(fence, draft.id, 'INVALID', { violations: [] }, 'citation-1.r1');
    await generations.fail(claim.record.id, claim.claimToken, {
      kind: 'VALIDATION_FAILED',
      message: `Outlook output invalid: absence in an abstract stated as absence in the study (write "özette ..."): "${CONDITIONAL_SENTENCE}"`,
      retryable: true,
    });
    await db.query(`UPDATE outlook_generation SET attempt_count = 3`);
    expect((await outlook().planFor(papers, 'tr', LEVEL)).action).toBe('REVALIDATE');

    const trace: OutlookTrace = { calls: [] };
    const report = await run({ trace });
    expect(trace.action).toBe('REVALIDATE');
    expect(fake.calls.length).toBe(0);
    expect(report.development.uncertainties).toEqual([CONDITIONAL_SENTENCE]);
    expect(await generation()).toMatchObject({ status: 'COMPLETED', attempt_count: 3 });
    expect(await drafts()).toEqual([
      expect.objectContaining({ status: 'VALID', validator_revision: 'citation-1.r2' }),
    ]);
  });

  it('cached reuse: a completed report costs nothing afterwards', async () => {
    outlookAnswer = () => ({ data: invalidDraft() });
    const first = await run();
    const before = fake.calls.length;
    const trace: OutlookTrace = { calls: [] };
    expect(await run({ trace })).toEqual(first);
    expect(trace.action).toBe('REUSE');
    expect(fake.calls.length).toBe(before);
    expect((await outlook().planFor(papers, 'tr', LEVEL)).action).toBe('REUSE');
  });

  it('retention keeps the latest draft of an unfinished generation', async () => {
    outlookAnswer = () => ({ data: draftResponse((r) => (r.claims[0].paperKeys = ['P1'])) });
    await outcome(run());
    await outcome(run());
    await db.query(`UPDATE outlook_draft SET created_at = now() - interval '40 days'`);
    expect(await app.get(OutlookDraftRepositoryService).prune()).toBe(1);
    expect((await drafts()).map((d) => d.revision)).toEqual([2]);
  });
});
