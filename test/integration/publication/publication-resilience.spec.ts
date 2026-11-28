import { INestApplication } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { KnowledgeLevel, TopicPriority } from '../../../src/domain/account';
import { ARTICLE_PROMPT_VERSION } from '../../../src/domain/publication/service/article-writing.service';
import { PublicationService } from '../../../src/domain/publication/service/publication.service';
import { PublicationRunRepositoryService } from '../../../src/domain/publication/repository/publication-run-repository.service';
import { FakeAnthropic } from '../../support/fake-anthropic';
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
import { PRODUCTION_REJECTED_SENTENCE } from '../../fixtures/production-2026-11-29.fixture';

jest.setTimeout(180_000);

const DATE = '2026-11-24';
const topics = [
  { topicKey: 'robotics', priority: TopicPriority.HIGH, knowledgeLevel: KnowledgeLevel.BEGINNER },
];
const promptOf = (params: Anthropic.MessageCreateParamsNonStreaming): string => {
  const content = params.messages[0]?.content;
  return typeof content === 'string' ? content : JSON.stringify(content);
};
const SECOND = /Makale başlığı: Robotics study B/;

/**
 * Publication resilience with deterministic fake Claude responses and the real checkpoint
 * structure (PostgreSQL): recovery of a 2026-11-29-style failure, `--force` (back-off only), and
 * omission of a persistently invalid article.
 */
describe('publication resilience (PostgreSQL)', () => {
  let app: INestApplication;
  let fake: FakeAnthropic;
  const articleCalls = (match?: RegExp) =>
    fake.calls.filter((c) => taskOf(c) === 'ARTICLE' && (!match || match.test(promptOf(c)))).length;

  async function boot(article: (params: Anthropic.MessageCreateParamsNonStreaming) => unknown) {
    fake = new FakeAnthropic(routingHandler({ ARTICLE: (params) => ({ data: article(params) }) }));
    app = await createResearchApp({
      anthropic: fake,
      sources: { search: jest.fn().mockResolvedValue({ records: [], failures: [] }) },
      pdf: new FakePdfRenderer(),
      storage: new InMemoryFileStorage(),
      mail: new FakeMailTransport(),
      env: { RESEARCH_HAIKU_SCREENING: 'false' },
    });
  }
  afterEach(() => app.close());

  /** Lead A (more recent, full page) and B; B's abstract optionally self-describes. */
  async function seedEdition(bSuffix = '') {
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Robotics study A',
      publishedAt: '2026-11-23',
    });
    await seedAnalyzedPaper(app, 'robotics', {
      title: 'Robotics study B',
      publishedAt: '2026-11-18',
      abstractSuffix: bSuffix,
    });
    return createReader(app, `reader_${Math.random().toString(36).slice(2, 8)}`, topics);
  }
  const prepare = (user: string, force = false) =>
    app.get(PublicationService).prepareIssue(user, DATE, { force });

  it('recovers a 2026-11-29-style failure: --force skips only the back-off, the production sentence is accepted', async () => {
    let first = true;
    await boot((params) => {
      const article = cannedArticle('Yazı', formatOfPrompt(params));
      if (!SECOND.test(promptOf(params))) return article;
      const limitations = first ? REJECTED_UNTESTED : PRODUCTION_REJECTED_SENTENCE;
      first = false;
      return { ...article, limitations };
    });
    const reader = await seedEdition(
      ' The working edition is prospective rather than experimental.',
    );

    const failed = await prepare(reader);
    expect(failed).toMatchObject({ outcome: 'FAILED', run: { retryable: true } });
    expect(failed.run!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    const calls = articleCalls();

    // Without --force the back-off holds: no Claude call.
    expect((await prepare(reader)).outcome).toBe('FAILED');
    expect(articleCalls()).toBe(calls);

    // With --force: the same checkpoint resumes; the finished lead is not rewritten.
    const ready = await prepare(reader, true);
    expect(ready.outcome).toBe('READY');
    expect(articleCalls()).toBe(calls + 1);
    expect(ready.run!.attemptCount).toBe(2);
    expect(ready.run!.checkpoint.selection).toEqual(failed.run!.checkpoint.selection);
    const b = ready.issue!.content.articles.find((a) => a.headline === 'Yazı' && a.key === 'a2')!;
    expect(b.body!.limitations).toBe(PRODUCTION_REJECTED_SENTENCE);
  });

  it('omits a persistently invalid article after its bounded retries; Outlook and layout use the rest', async () => {
    await boot((params) => {
      const article = cannedArticle('Yazı', formatOfPrompt(params));
      return SECOND.test(promptOf(params))
        ? { ...article, limitations: REJECTED_UNTESTED }
        : article;
    });
    const reader = await seedEdition();

    expect((await prepare(reader)).outcome).toBe('FAILED'); // B: attempt 1
    expect((await prepare(reader, true)).outcome).toBe('FAILED'); // B: attempt 2
    const ready = await prepare(reader, true); // B: attempt 3 -> retries used up -> omitted
    expect(ready.outcome).toBe('READY');
    expect(articleCalls(SECOND)).toBe(3); // never more than the bounded retries

    const content = ready.issue!.content;
    expect(content.articles).toHaveLength(1);
    expect(content.articles[0]).toMatchObject({ key: 'a1', paperKey: 'P1', role: 'COVER' });
    expect(content.outlook.mode).toBe('SINGLE_STUDY');
    const outlookPrompt = promptOf(fake.calls.filter((c) => taskOf(c) === 'OUTLOOK').at(-1)!);
    expect(outlookPrompt).not.toContain('Robotics study B');

    const [omission] = ready.run!.checkpoint.omitted!;
    expect(omission).toMatchObject({
      format: 'HALF_PAGE',
      attempts: 3,
      errorKind: 'VALIDATION_FAILED',
      reason: expect.stringMatching(/stated as absence in the study/),
    });
    expect(ready.run!.checkpoint.selection).toHaveLength(2); // the selection itself is kept
  });

  it('never omits the lead when no full page is left to lead the edition', async () => {
    await boot((params) => {
      const article = cannedArticle('Yazı', formatOfPrompt(params));
      return SECOND.test(promptOf(params))
        ? article
        : { ...article, limitations: REJECTED_UNTESTED };
    });
    const reader = await seedEdition();
    await prepare(reader);
    await prepare(reader, true);
    await prepare(reader, true);
    const after = await prepare(reader, true); // lead retries used up; B is a half page
    expect(after.outcome).toBe('FAILED');
    expect(after.run!.checkpoint.omitted ?? []).toEqual([]);
    expect(articleCalls(/Makale başlığı: Robotics study A/)).toBe(3);
  });

  it('--force never bypasses an active lease, the attempt limit or a permanent failure', async () => {
    await boot((params) => cannedArticle('Yazı', formatOfPrompt(params)));
    const user = await createReader(app, 'reader_force', topics);
    const runs = app.get(PublicationRunRepositoryService);
    const claim = (force: boolean) => runs.claim(user, DATE, 900, 3, ARTICLE_PROMPT_VERSION, force);
    const later = new Date(Date.now() + 3_600_000);

    const first = await claim(false);
    expect(first.outcome).toBe('CLAIMED');
    expect((await claim(true)).outcome).toBe('BUSY'); // active lease

    const fail = async (c: Awaited<ReturnType<typeof claim>>, retryable = true) => {
      if (c.outcome !== 'CLAIMED') throw new Error(`not claimed: ${c.outcome}`);
      await runs.fail(c.run.id, c.claimToken, {
        kind: 'VALIDATION_FAILED',
        message: 'x',
        retryable,
        nextAttemptAt: later,
      });
    };
    await fail(first);
    expect((await claim(false)).outcome).toBe('BACKOFF');
    const second = await claim(true); // back-off skipped
    expect(second).toMatchObject({ outcome: 'CLAIMED', run: { attemptCount: 2 } });
    await fail(second);
    const third = await claim(true);
    expect(third).toMatchObject({ outcome: 'CLAIMED', run: { attemptCount: 3 } });
    await fail(third);
    expect((await claim(true)).outcome).toBe('EXHAUSTED'); // the attempt limit holds

    const other = await createReader(app, 'reader_force_permanent', topics);
    const permanent = await runs.claim(other, DATE, 900, 3, ARTICLE_PROMPT_VERSION, false);
    if (permanent.outcome !== 'CLAIMED') throw new Error('not claimed');
    await runs.fail(permanent.run.id, permanent.claimToken, {
      kind: 'RESEARCH_MISSING',
      message: 'x',
      retryable: false,
      nextAttemptAt: null,
    });
    expect((await runs.claim(other, DATE, 900, 3, ARTICLE_PROMPT_VERSION, true)).outcome).toBe(
      'EXHAUSTED',
    );
  });
});
