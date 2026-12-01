import type { INestApplication } from '@nestjs/common';
import { DateTime } from 'luxon';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import type { App } from 'supertest/types';
import { KnowledgeLevel, TopicPriority } from '../../src/domain/account';
import { PublicationService } from '../../src/domain/publication/service/publication.service';
import { PublicationRunStatus } from '../../src/domain/publication/model/publication-run.model';
import { FakeAnthropic } from '../support/fake-anthropic';
import {
  FakeDocumentFetcher,
  FakeMailTransport,
  InMemoryFileStorage,
} from '../support/fake-integrations';
import { registerAndLogin } from '../support/auth-helpers';
import { routingHandler, seedAnalyzedPaper, taskOf } from '../support/publication-fixtures';
import { createResearchApp } from '../support/research-app';

jest.setTimeout(120_000);

const firstPath = '/api/issues/first';
const topic = (topicKey: string) => ({
  topicKey,
  priority: TopicPriority.HIGH,
  knowledgeLevel: KnowledgeLevel.INTERMEDIATE,
});

describe('First issue on demand (authenticated HTTP, PostgreSQL and Chromium)', () => {
  let app: INestApplication<App>;
  let fake: FakeAnthropic;
  let mail: FakeMailTransport;
  let unblock: () => void;
  const http = () => request(app.getHttpServer());

  beforeEach(async () => {
    const article = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const route = routingHandler();
    fake = new FakeAnthropic(async (params) => {
      if (taskOf(params) === 'ARTICLE') await article;
      return route(params);
    });
    mail = new FakeMailTransport();
    app = (await createResearchApp({
      anthropic: fake,
      sources: { search: jest.fn().mockResolvedValue({ records: [], failures: [] }) },
      documents: new FakeDocumentFetcher(() => new Error('No fixture full text')),
      storage: new InMemoryFileStorage(),
      mail,
      env: { SCHEDULER_ENABLED: 'false', RESEARCH_HAIKU_SCREENING: 'false' },
    })) as INestApplication<App>;
    await app.listen(0, '127.0.0.1');
  });

  afterEach(async () => {
    unblock();
    await app.close();
  });

  function saveTopics(cookie: string, topics: ReturnType<typeof topic>[]) {
    return http()
      .put('/api/preferences')
      .set('Cookie', cookie)
      .send({ language: 'tr', timezone: 'UTC', dailyEmailEnabled: false, topics })
      .expect(200);
  }

  async function waitUntil<T>(read: () => Promise<T>, condition: (value: T) => boolean) {
    const deadline = Date.now() + 40_000;
    let value = await read();
    while (!condition(value) && Date.now() < deadline) {
      await delay(100);
      value = await read();
    }
    return value;
  }

  it('registers from scratch, prepares once, opens and downloads issue 1 without email or a schedule', async () => {
    const newReader = await registerAndLogin(app, 'first_issue_reader');
    const observer = await registerAndLogin(app, 'first_issue_other_reader');
    const getStatus = () => http().get(firstPath).set('Cookie', newReader.cookie);
    const start = () => http().post(firstPath).set('Cookie', newReader.cookie);

    expect((await getStatus().expect(200)).body).toEqual({ state: 'SELECT_TOPICS' });
    expect((await start().expect(202)).body).toEqual({ state: 'SELECT_TOPICS' });
    await saveTopics(newReader.cookie, [topic('radio-frequency'), topic('computer-vision')]);

    const date = DateTime.utc().toISODate();
    await seedAnalyzedPaper(app, 'radio-frequency', { publishedAt: date });
    await seedAnalyzedPaper(app, 'computer-vision', { publishedAt: date });
    expect((await getStatus().expect(200)).body).toEqual({ state: 'AVAILABLE' });

    const starts = await Promise.all([start().expect(202), start().expect(202)]);
    expect(starts.map(({ body }) => body as unknown)).toEqual([
      { state: 'PREPARING' },
      { state: 'PREPARING' },
    ]);
    expect((await getStatus().expect(200)).body).toEqual({ state: 'PREPARING' });
    expect(
      (await http().get('/api/issues').set('Cookie', newReader.cookie).expect(200)).body,
    ).toEqual([]);
    unblock();

    const readRun = () => app.get(PublicationService).findRun(newReader.userId, date);
    const completed = await waitUntil(readRun, (run) =>
      Boolean(run && run.status !== PublicationRunStatus.RUNNING),
    );
    expect(completed).toMatchObject({ status: PublicationRunStatus.COMPLETED, attemptCount: 1 });
    const id = completed!.issueId!;

    expect((await getStatus().expect(200)).body).toEqual({ state: 'READY', issueId: id });
    expect((await start().expect(202)).body).toEqual({ state: 'READY', issueId: id });
    const issue = await http().get(`/api/issues/${id}`).set('Cookie', newReader.cookie).expect(200);
    expect(issue.body.content.issueNumber).toBe(1);
    expect(
      issue.body.content.articles.map(({ topicKey }: { topicKey: string }) => topicKey).sort(),
    ).toEqual(['computer-vision', 'radio-frequency']);
    expect(issue.body.content.outlook.title).toBeTruthy();
    const pdf = await http()
      .get(`/api/issues/${id}/pdf`)
      .set('Cookie', newReader.cookie)
      .buffer(true)
      .expect(200)
      .expect('Content-Type', /^application\/pdf/);
    expect(Buffer.isBuffer(pdf.body)).toBe(true);
    expect((pdf.body as Buffer).subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(
      (await http().get('/api/issues').set('Cookie', newReader.cookie).expect(200)).body,
    ).toHaveLength(1);
    expect((await http().get(firstPath).set('Cookie', observer.cookie).expect(200)).body).toEqual({
      state: 'SELECT_TOPICS',
    });
    await http().get(`/api/issues/${id}/pdf`).set('Cookie', observer.cookie).expect(404);
    expect(mail.sent).toEqual([]);
    expect(fake.calls.filter((params) => taskOf(params) === 'ARTICLE')).toHaveLength(2);
  });

  it('reports no eligible research and holds a retry until the existing back-off expires', async () => {
    const reader = await registerAndLogin(app, 'first_issue_empty_reader');
    await saveTopics(reader.cookie, [topic('control-systems')]);
    const start = () => http().post(firstPath).set('Cookie', reader.cookie);
    await start().expect(202);
    const failed = await waitUntil(
      () => http().get(firstPath).set('Cookie', reader.cookie).expect(200),
      ({ body }) => body.state === 'FAILED',
    );
    expect(failed.body).toMatchObject({
      state: 'FAILED',
      failure: 'NO_ELIGIBLE_RESEARCH',
      canRetry: true,
    });
    expect(Date.parse(failed.body.retryAt)).toBeGreaterThan(Date.now());
    expect((await start().expect(202)).body).toEqual(failed.body);
    expect(fake.calls).toHaveLength(0);
  });
});
