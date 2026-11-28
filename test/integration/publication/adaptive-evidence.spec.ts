import { INestApplication } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { DataSource } from 'typeorm';
import { ContentCoverage } from '../../../src/common/enum/research.enum';
import { KnowledgeLevel, TopicPriority } from '../../../src/domain/account';
import type { IssueContentModel } from '../../../src/domain/publication/model/issue-content.model';
import { ARTICLE_PROMPT_VERSION } from '../../../src/domain/publication/service/article-writing.service';
import { PublicationService } from '../../../src/domain/publication/service/publication.service';
import { DocumentFetchError } from '../../../src/service/document/document.types';
import { syntheticPaperPdf } from '../../../src/service/document/synthetic-pdf';
import { cannedAnalysis, FakeAnthropic } from '../../support/fake-anthropic';
import {
  FakeDocumentFetcher,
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
import { cliCommands } from '../../../src/bootstrap/cli';
import { REJECTED_UNTESTED } from '../../fixtures/evidence.fixture';

jest.setTimeout(180_000);

const DATE = '2026-11-24';
/**
 * Long enough (with the seeded sentence) for a FULL_PAGE; no numbers, and the canned analysis
 * stays thin (one unquantified finding, a one-line method): every paper has an evidence gap.
 */
const LONG = ` ${'The authors describe the setting, the data collection and the evaluation protocol in prose without further detail in this abstract. '.repeat(5)}`;
const topics = [
  { topicKey: 'robotics', priority: TopicPriority.HIGH, knowledgeLevel: KnowledgeLevel.BEGINNER },
];
const promptOf = (params: Anthropic.MessageCreateParamsNonStreaming): string => {
  const content = params.messages[0]?.content;
  return typeof content === 'string' ? content : JSON.stringify(content);
};
/** A sufficient abstract-level analysis: detailed method, two quantified findings. */
const RICH_ANALYSIS = cannedAnalysis({
  methods:
    'One shared policy is trained on twelve simulated manipulation tasks and compared with a strong per-task baseline under the same compute budget, measuring training compute and task success rates.',
  findings: [
    {
      statement: 'Training compute drops by 35% compared with a strong baseline.',
      evidence: 'Abstract.',
    },
    { statement: 'Success rates match on 12 tasks.', evidence: 'Abstract.' },
  ],
});

/**
 * Adaptive evidence end to end: real PostgreSQL, real local PDF extraction (pdf.js worker), the
 * real budget ledger; Claude, the downloader and the PDF renderer are fakes. Proves: no
 * retrieval when the abstract suffices, passages only inside the existing writing call, shared
 * caches across readers, fallback, the edition token limit, and recovery of a run that failed
 * under article-v5.
 */
describe('adaptive evidence (PostgreSQL)', () => {
  let app: INestApplication;
  let fake: FakeAnthropic;
  let fetcher: FakeDocumentFetcher;
  let db: DataSource;
  const sources = { search: jest.fn().mockResolvedValue({ records: [], failures: [] }) };
  const articlePrompts = () =>
    fake.calls.filter((c) => taskOf(c) === 'ARTICLE').map((c) => promptOf(c));
  const calls = (task: string) => fake.calls.filter((c) => taskOf(c) === task).length;

  async function boot(env: Record<string, string> = {}, keepData = false) {
    app = await createResearchApp({
      anthropic: fake,
      sources,
      pdf: new FakePdfRenderer(),
      storage: new InMemoryFileStorage(),
      mail: new FakeMailTransport(),
      documents: fetcher,
      keepData,
      env: { RESEARCH_HAIKU_SCREENING: 'false', EVIDENCE_RETRIEVAL_ENABLED: 'true', ...env },
    });
    db = app.get(DataSource);
  }

  beforeEach(() => {
    fake = new FakeAnthropic(routingHandler());
    fetcher = new FakeDocumentFetcher(() => ({ bytes: syntheticPaperPdf() }));
  });
  afterEach(() => app.close());

  const prepare = (userId: string) => app.get(PublicationService).prepareIssue(userId, DATE);

  it('no retrieval and no extra input when the abstract-level evidence is sufficient', async () => {
    fake = new FakeAnthropic(routingHandler({ ANALYSIS: () => ({ data: RICH_ANALYSIS }) }));
    await boot();
    for (let i = 0; i < 2; i++) await seedAnalyzedPaper(app, 'robotics');
    const result = await prepare(await createReader(app, 'reader_rich', topics));
    expect(result.outcome).toBe('READY');
    expect(fetcher.calls).toEqual([]);
    expect(articlePrompts().every((p) => !p.includes('<<<E'))).toBe(true);
    expect(calls('ARTICLE')).toBe(result.issue!.content.articles.length); // one call per article
    expect(Object.values(result.run!.checkpoint.evidence!).map((d) => d.reason)).toEqual([
      'Abstract evidence sufficient',
      'Abstract evidence sufficient',
    ]);
    expect(
      result.issue!.content.articles.every(
        (a) => a.source.coverage === ContentCoverage.ABSTRACT_ONLY,
      ),
    ).toBe(true);
  });

  it('adds selected passages to the existing writing call; caches are shared across readers', async () => {
    await boot();
    for (let i = 0; i < 3; i++) await seedAnalyzedPaper(app, 'robotics', { abstractSuffix: LONG });
    const a = await prepare(await createReader(app, 'reader_a', topics));
    expect(a.outcome).toBe('READY');
    const articles = a.issue!.content.articles;

    // At most two papers retrieved (thin abstract-level analyses everywhere), lead first.
    expect(fetcher.calls).toHaveLength(2);
    expect(
      fetcher.calls.every((u) => /^https:\/\/export\.arxiv\.org\/pdf\/2611\.\d+v1$/.test(u)),
    ).toBe(true);
    const withPassages = articlePrompts().filter((p) => p.includes('<<<E1 | Bölüm:'));
    expect(withPassages).toHaveLength(2);
    expect(calls('ARTICLE')).toBe(articles.length); // zero additional LLM calls
    expect(articles[0].source.coverage).toBe(ContentCoverage.ABSTRACT_AND_EXCERPTS);
    expect(
      articles.filter((x) => x.source.coverage === ContentCoverage.ABSTRACT_AND_EXCERPTS),
    ).toHaveLength(2);
    expect(articles.some((x) => x.source.coverage === ('FULL_TEXT' as ContentCoverage))).toBe(
      false,
    );
    expect(articles[0].source.excerpts!.length).toBeGreaterThan(0);
    expect(articles[0].source.excerpts!.every((e) => e.page !== null && e.section)).toBe(true);
    // The Ufuk Raporu works from the abstract-level analyses only.
    const outlookPrompt = promptOf(fake.calls.find((c) => taskOf(c) === 'OUTLOOK')!);
    expect(outlookPrompt).not.toContain('<<<E');

    // Checkpointed decision with its passages; the token limits held.
    const decisions = Object.values(a.run!.checkpoint.evidence!);
    const attached = decisions.filter((d) => d.status === 'ATTACHED');
    expect(attached).toHaveLength(2);
    expect(attached.reduce((sum, d) => sum + d.pack!.tokens, 0)).toBeLessThanOrEqual(5000);
    expect(attached.every((d) => d.pack!.tokens <= 2500)).toBe(true);
    expect(decisions.find((d) => d.status === 'NONE')!.reason).toMatch(
      /limit of 2 retrieved paper/,
    );

    // Caches: one extraction per document hash (both downloads were the same bytes).
    const [counts] = await db.query(
      `SELECT (SELECT count(*) FROM paper_document WHERE status = 'READY')::int AS docs,
              (SELECT count(*) FROM document_extraction)::int AS extractions,
              (SELECT count(*) FROM evidence_selection)::int AS selections`,
    );
    expect(counts).toEqual({ docs: 2, extractions: 1, selections: 2 });

    // Reader B, same interests and level: no download, no extraction, no new article.
    const readyBefore = await db.query(`SELECT id, content_hash FROM issue WHERE status = 'READY'`);
    const writes = calls('ARTICLE');
    const b = await prepare(await createReader(app, 'reader_b', topics));
    expect(b.outcome).toBe('READY');
    expect(fetcher.calls).toHaveLength(2);
    expect(calls('ARTICLE')).toBe(writes);
    expect(b.issue!.content.articles.map((x) => x.provenance.variantId)).toEqual(
      articles.map((x) => x.provenance.variantId),
    );
    // Reader A's published issue is untouched.
    const readyAfter = await db.query(
      `SELECT id, content_hash FROM issue WHERE status = 'READY' AND id = $1`,
      [a.issue!.id],
    );
    expect(readyAfter).toEqual(readyBefore);
  });

  it('falls back to the abstract when the full text is unavailable, and caches the failure', async () => {
    fetcher = new FakeDocumentFetcher(
      () => new DocumentFetchError('HTTP', 'HTTP 404 from export.arxiv.org', 404),
    );
    await boot();
    for (let i = 0; i < 2; i++) await seedAnalyzedPaper(app, 'robotics');
    const a = await prepare(await createReader(app, 'reader_404', topics));
    expect(a.outcome).toBe('READY');
    expect(
      a.issue!.content.articles.every((x) => x.source.coverage === ContentCoverage.ABSTRACT_ONLY),
    ).toBe(true);
    expect(articlePrompts().every((p) => !p.includes('<<<E'))).toBe(true);
    const tried = fetcher.calls.length;
    expect(tried).toBeGreaterThan(0);
    const failed = await db.query(`SELECT status, error_kind, retry_after FROM paper_document`);
    expect(
      failed.every(
        (r: { status: string; retry_after: Date }) => r.status === 'FAILED' && r.retry_after,
      ),
    ).toBe(true);
    // Within the retry window another reader does not download again.
    const b = await prepare(await createReader(app, 'reader_404b', topics));
    expect(b.outcome).toBe('READY');
    expect(fetcher.calls).toHaveLength(tried);
  });

  it('failed downloads count against the edition limit, across retries of the run', async () => {
    fetcher = new FakeDocumentFetcher(
      () => new DocumentFetchError('TIMEOUT', 'Download timed out'),
    );
    await boot();
    for (let i = 0; i < 3; i++) await seedAnalyzedPaper(app, 'robotics', { abstractSuffix: LONG });
    const result = await prepare(await createReader(app, 'reader_limit', topics));
    expect(result.outcome).toBe('READY');
    expect(fetcher.calls).toHaveLength(2); // three papers with a gap, limit 2, both attempts failed
    const decisions = Object.values(result.run!.checkpoint.evidence!);
    expect(decisions.filter((d) => d.attempted)).toHaveLength(2);
    expect(decisions.find((d) => !d.attempted)!.reason).toMatch(/limit of 2 retrieved paper/);
  });

  it('a document that is not a usable paper (no text layer / landing page) is never sent', async () => {
    fetcher = new FakeDocumentFetcher(() => ({
      bytes: Buffer.from('<html><body><h1>Sign in</h1><p>Abstract only.</p></body></html>'),
      contentType: 'HTML',
    }));
    await boot();
    await seedAnalyzedPaper(app, 'robotics');
    const a = await prepare(await createReader(app, 'reader_landing', topics));
    expect(a.outcome).toBe('READY');
    expect(articlePrompts().every((p) => !p.includes('<<<E'))).toBe(true);
    const [doc] = await db.query(`SELECT status, error_kind FROM paper_document`);
    expect(doc).toEqual({ status: 'UNAVAILABLE', error_kind: 'NOT_FULL_TEXT' });
  });

  it('respects the edition token limit', async () => {
    await boot({ EVIDENCE_MAX_TOKENS_PER_ARTICLE: '250', EVIDENCE_MAX_TOKENS_PER_EDITION: '300' });
    for (let i = 0; i < 3; i++) await seedAnalyzedPaper(app, 'robotics', { abstractSuffix: LONG });
    const a = await prepare(await createReader(app, 'reader_tokens', topics));
    expect(a.outcome).toBe('READY');
    const decisions = Object.values(a.run!.checkpoint.evidence!);
    const attached = decisions.filter((d) => d.status === 'ATTACHED');
    expect(attached).toHaveLength(1);
    expect(attached[0].pack!.tokens).toBeLessThanOrEqual(250);
    expect(
      decisions.some((d) => /Edition evidence budget of 300 tokens/.test(d.reason ?? '')),
    ).toBe(true);
  });

  it('an article that fails a grounding check in the run gets passages on its retry', async () => {
    // The minor half page is not prioritised at first; its first draft turns silence into
    // "not tested". The retry learns the rule AND gets passages; the lead's passages are kept.
    let rejected = false;
    fake = new FakeAnthropic(
      routingHandler({
        ARTICLE: (params) => {
          const format = formatOfPrompt(params);
          const reject = format === 'HALF_PAGE' && !rejected;
          if (reject) rejected = true;
          return {
            data: {
              ...cannedArticle('Yazı', format),
              ...(reject ? { limitations: REJECTED_UNTESTED } : {}),
            },
          };
        },
      }),
    );
    await boot();
    await seedAnalyzedPaper(app, 'robotics', { abstractSuffix: LONG, publishedAt: '2026-11-23' });
    await seedAnalyzedPaper(app, 'robotics', { publishedAt: '2026-11-18' });
    const reader = await createReader(app, 'reader_refresh', topics);
    const failed = await prepare(reader);
    expect(failed.outcome).toBe('FAILED');
    const planned = failed.run!.checkpoint.evidence!;
    const [leadId, halfId] = failed.run!.checkpoint.selection!.map((s) => s.analysisId);
    expect(planned[leadId].status).toBe('ATTACHED');
    expect(planned[halfId]).toMatchObject({
      status: 'NONE',
      reason: 'Not prioritised for full text',
    });

    await db.query(`UPDATE publication_run SET next_attempt_at = now() - interval '1 second'`);
    const ready = await prepare(reader);
    expect(ready.outcome).toBe('READY');
    const refreshed = ready.run!.checkpoint.evidence!;
    expect(refreshed[leadId].pack!.fingerprint).toBe(planned[leadId].pack!.fingerprint);
    expect(refreshed[halfId].status).toBe('ATTACHED');
    expect(refreshed[halfId].gaps).toContain('GROUNDING_FAILURE');
    const retry = articlePrompts().at(-1)!;
    expect(retry).toContain('[STUDY_SCOPE]');
    expect(retry).toContain('<<<E1 | Bölüm:');
  });

  it('operator commands: article:check and evidence:inspect make no Claude call', async () => {
    await boot({ EVIDENCE_RETRIEVAL_ENABLED: 'false' });
    const { analysisId } = await seedAnalyzedPaper(app, 'robotics');
    const before = fake.calls.length;
    const check = await cliCommands['article:check'](app, {
      analysis: analysisId,
      text: REJECTED_UNTESTED,
    });
    expect(check).toMatchObject({ outcome: 'OK', accepted: false, llmCalls: 0 });
    expect((check.problems as { rule: string }[]).map((p) => p.rule)).toEqual(['STUDY_SCOPE']);
    const ok = await cliCommands['article:check'](app, {
      analysis: analysisId,
      text: 'Aday denklemlerin uygulanabilirliği özette belirtilmiyor.',
    });
    expect(ok).toMatchObject({ accepted: true, problems: [] });

    // Explicit operator fetch works with the switch off; nothing is written by Claude.
    const inspect = await cliCommands['evidence:inspect'](app, {
      analysis: analysisId,
      fetch: 'true',
    });
    expect(inspect).toMatchObject({
      outcome: 'OK',
      retrievalEnabled: false,
      llmCalls: 0,
      selection: { status: 'ATTACHED' },
    });
    expect(fetcher.calls).toHaveLength(1);
    expect(fake.calls.length).toBe(before);
    // A second inspection is served from the caches.
    await cliCommands['evidence:inspect'](app, { analysis: analysisId, fetch: 'true' });
    expect(fetcher.calls).toHaveLength(1);
  });

  it('resumes the run that failed under article-v5 without any manual reset', async () => {
    // Attempt under the previous release: no evidence, the second article is rejected for
    // turning the abstract's silence into "not tested" (the 2026-11-29 sentence).
    let reject = true;
    fake = new FakeAnthropic(
      routingHandler({
        ARTICLE: (params) => {
          const format = formatOfPrompt(params);
          const second = /Makale başlığı: Robotics study 2/.test(promptOf(params));
          return {
            data: {
              ...cannedArticle(second ? 'İkinci yazı' : 'Birinci yazı', format),
              ...(second && reject ? { limitations: REJECTED_UNTESTED } : {}),
            },
          };
        },
      }),
    );
    await boot({ EVIDENCE_RETRIEVAL_ENABLED: 'false' });
    // The more recent paper leads, so the first article is written before the second fails.
    const first = await seedAnalyzedPaper(app, 'robotics', {
      title: 'Robotics study 1',
      publishedAt: '2026-11-23',
    });
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Robotics study 2',
      publishedAt: '2026-11-18',
    });
    const reader = await createReader(app, 'reader_resume', topics);
    const failed = await prepare(reader);
    expect(failed.outcome).toBe('FAILED');
    expect(failed.reason).toMatch(/absence in the abstract stated as absence in the study/);

    // Make the stored state exactly what article-v5 left behind: variants under the old version
    // (other fingerprints), the run's attempts used up, no writerVersion/evidence in the checkpoint.
    await db.query(
      `UPDATE article_variant SET prompt_version = 'article-v5',
              generation_fingerprint = md5(generation_fingerprint) || md5(id::text),
              attempt_count = CASE WHEN status = 'FAILED' THEN 3 ELSE attempt_count END`,
    );
    await db.query(
      `UPDATE publication_run SET attempt_count = 5, next_attempt_at = now() - interval '1 second',
              checkpoint = checkpoint - 'writerVersion' - 'evidence'`,
    );
    const [before] = await db.query(`SELECT checkpoint FROM publication_run`);
    const finishedVariant = before.checkpoint.variantIds[first.analysisId];
    await app.close();

    // The new release: article-v6 with evidence enabled; the writer now writes a correct sentence.
    reject = false;
    const callsBefore = calls('ARTICLE');
    await boot({}, true);
    const ready = await prepare(reader);
    expect(ready.outcome).toBe('READY');

    // Same selection, the finished article reused as checkpointed, one new writing call.
    expect(ready.run!.checkpoint.selection).toEqual(before.checkpoint.selection);
    expect(ready.run!.attemptCount).toBe(1); // fresh budget under the new version
    expect(ready.run!.checkpoint.writerVersion).toBe(ARTICLE_PROMPT_VERSION);
    expect(calls('ARTICLE') - callsBefore).toBe(1);
    const content: IssueContentModel = ready.issue!.content;
    expect(content.articles[0].provenance.variantId).toBe(finishedVariant);

    // The retry learned from the old rejection and got passages for the failed grounding.
    const retry = articlePrompts().at(-1)!;
    expect(retry).toContain('Önceki deneme otomatik kanıt denetiminden geçmedi');
    expect(retry).toContain('[STUDY_SCOPE]');
    expect(retry).toContain('<<<E1 | Bölüm:');
    const decision = ready.run!.checkpoint.evidence![content.articles[1].provenance.analysisId];
    expect(decision.gaps).toContain('GROUNDING_FAILURE');

    // Nothing of the old release was deleted.
    const [{ n }] = await db.query(
      `SELECT count(*)::int AS n FROM article_variant WHERE prompt_version = 'article-v5'`,
    );
    expect(n).toBe(2);
  });
});
