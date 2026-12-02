import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { KnowledgeLevel, TopicPriority } from '../../src/domain/account';
import { PublicationService } from '../../src/domain/publication/service/publication.service';
import { FakeAnthropic } from '../support/fake-anthropic';
import {
  FakeMailTransport,
  FakePdfRenderer,
  InMemoryFileStorage,
} from '../support/fake-integrations';
import { contractValidator, loadContract } from '../support/openapi-validator';
import { routingHandler, seedAnalyzedPaper } from '../support/publication-fixtures';
import { createResearchApp } from '../support/research-app';

jest.setTimeout(180_000);

const DATE = '2026-11-22';
const MISSING = '00000000-0000-4000-8000-000000000000';

/**
 * The running application against the committed contract (PostgreSQL, fake Claude and renderer):
 * every documented operation is called, success and error paths, and every JSON body is checked
 * strictly (no undeclared, missing or mistyped field) against contracts/openapi.json. The served
 * /api/openapi.json must be the committed file.
 */
describe('HTTP API conforms to contracts/openapi.json (e2e)', () => {
  let app: INestApplication<App>;
  const contract = loadContract();
  const validator = contractValidator(contract);
  const called = new Set<string>();
  const http = () => request(app.getHttpServer());

  /** Asserts the status, then the body against the documented response (strict). */
  function conforms(
    method: string,
    template: string,
    response: request.Response,
    status: number,
  ): void {
    expect({ status: response.status, body: response.body as unknown }).toMatchObject({ status });
    called.add(`${method} ${template} ${status}`);
    if (status === 204) return;
    expect(validator.response(method, template, status, response.body)).toEqual([]);
  }

  beforeAll(async () => {
    app = (await createResearchApp({
      anthropic: new FakeAnthropic(routingHandler()),
      sources: { search: jest.fn().mockResolvedValue({ records: [], failures: [] }) },
      pdf: new FakePdfRenderer(),
      storage: new InMemoryFileStorage(),
      mail: new FakeMailTransport(),
      env: { RESEARCH_HAIKU_SCREENING: 'false', PAPERMORNING_STUDIO_USERNAME: 'contract_reader' },
    })) as INestApplication<App>;
    await seedAnalyzedPaper(app, 'robotics');
  });
  afterAll(() => app.close());

  it('serves the committed contract and the documentation UI', async () => {
    const served = await http().get('/api/openapi.json').expect(200);
    expect(served.body).toEqual(contract);
    const ui = await http().get('/api/docs/').expect(200);
    expect(ui.headers['content-type']).toMatch(/text\/html/);
  });

  it('every operation, success and error responses, matches the contract', async () => {
    conforms('GET', '/api/health', await http().get('/api/health'), 200);

    const register = (body: object) => http().post('/api/auth/register').send(body);
    const user = {
      username: 'contract_reader',
      email: 'contract@example.org',
      password: 'long-enough-password',
    };
    conforms('POST', '/api/auth/register', await register(user), 201);
    conforms('POST', '/api/auth/register', await register(user), 409);
    conforms('POST', '/api/auth/register', await register({ username: 'x' }), 400);

    const login = (body: object, desktop = false) => {
      const req = http().post('/api/auth/login');
      if (desktop) void req.set('X-PaperMorning-Client', 'desktop');
      return req.send(body);
    };
    const browser = await login({ identifier: user.username, password: user.password });
    conforms('POST', '/api/auth/login', browser, 200);
    expect(browser.body.accessToken).toBeUndefined();
    const cookie = (browser.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    expect(cookie).toMatch(/^pm_session=/);
    const desktop = await login({ identifier: user.email, password: user.password }, true);
    conforms('POST', '/api/auth/login', desktop, 200);
    const bearer = `Bearer ${desktop.body.accessToken as string}`;
    conforms(
      'POST',
      '/api/auth/login',
      await login({ identifier: user.username, password: 'wrong-password' }),
      401,
    );
    conforms('POST', '/api/auth/login', await login({}), 400);

    conforms('GET', '/api/me', await http().get('/api/me').set('Cookie', cookie), 200);
    conforms('GET', '/api/me', await http().get('/api/me').set('Authorization', bearer), 200);
    conforms('GET', '/api/me', await http().get('/api/me'), 401);

    const studioPath = '/api/presentation/run';
    const studio = await http().get(studioPath).set('Cookie', cookie);
    conforms('GET', studioPath, studio, 200);
    expect(studio.body).toMatchObject({ status: 'IDLE', research: [], issueId: null });
    conforms('GET', studioPath, await http().get(studioPath), 401);
    const other = {
      username: 'studio_other',
      email: 'studio-other@example.org',
      password: user.password,
    };
    await register(other).expect(201);
    const otherLogin = await login({ identifier: other.username, password: other.password });
    const otherCookie = (otherLogin.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    conforms('GET', studioPath, await http().get(studioPath).set('Cookie', otherCookie), 404);

    conforms(
      'GET',
      '/api/preferences',
      await http().get('/api/preferences').set('Cookie', cookie),
      200,
    );
    conforms('GET', '/api/preferences/catalog', await http().get('/api/preferences/catalog'), 401);
    conforms(
      'GET',
      '/api/preferences/catalog',
      await http().get('/api/preferences/catalog').set('Cookie', cookie),
      200,
    );
    const preferences = {
      language: 'tr',
      timezone: 'Europe/Istanbul',
      dailyEmailEnabled: false,
      topics: [
        {
          topicKey: 'robotics',
          priority: TopicPriority.HIGH,
          knowledgeLevel: KnowledgeLevel.BEGINNER,
        },
      ],
    };
    const put = () => http().put('/api/preferences').set('Cookie', cookie);
    conforms('PUT', '/api/preferences', await put().send(preferences), 200);
    conforms(
      'PUT',
      '/api/preferences',
      await put().query({ preserveEmail: true }).send(preferences),
      200,
    );
    conforms(
      'PUT',
      '/api/preferences',
      await put().send({ ...preferences, timezone: 'Not/AZone' }),
      400,
    );
    conforms(
      'PUT',
      '/api/preferences',
      await put().set('Origin', 'https://evil.example').send(preferences),
      403,
    );
    conforms('GET', '/api/preferences', await http().get('/api/preferences'), 401);

    // A real issue from the publication pipeline (fake Claude): the frozen snapshot is current.
    const userId = (await http().get('/api/me').set('Cookie', cookie)).body.id as string;
    const prepared = await app.get(PublicationService).prepareIssue(userId, DATE);
    const publishedStudio = await http().get(studioPath).set('Cookie', cookie);
    conforms('GET', studioPath, publishedStudio, 200);
    expect(publishedStudio.body).toMatchObject({ status: 'READY', currentStep: 5, selected: 1 });
    expect(prepared.outcome).toBe('READY');
    const id = prepared.issue!.id;

    const list = await http().get('/api/issues').set('Cookie', cookie);
    conforms('GET', '/api/issues', list, 200);
    expect(list.body).toHaveLength(1);
    conforms('GET', '/api/issues', await http().get('/api/issues'), 401);

    const firstPath = '/api/issues/first';
    const first = await http().get(firstPath).set('Cookie', cookie);
    conforms('GET', firstPath, first, 200);
    expect(first.body).toEqual({ state: 'READY', issueId: id });
    conforms('GET', firstPath, await http().get(firstPath), 401);
    const start = await http().post(firstPath).set('Cookie', cookie);
    conforms('POST', firstPath, start, 202);
    expect(start.body).toEqual({ state: 'READY', issueId: id });
    conforms('POST', firstPath, await http().post(firstPath), 401);
    conforms(
      'POST',
      firstPath,
      await http().post(firstPath).set('Cookie', cookie).set('Origin', 'https://evil.example'),
      403,
    );

    const issue = await http().get(`/api/issues/${id}`).set('Authorization', bearer);
    conforms('GET', '/api/issues/{id}', issue, 200);
    expect(issue.body.content.schemaVersion).toBe(4);
    conforms(
      'GET',
      '/api/issues/{id}',
      await http().get('/api/issues/not-a-uuid').set('Cookie', cookie),
      400,
    );
    conforms(
      'GET',
      '/api/issues/{id}',
      await http().get(`/api/issues/${MISSING}`).set('Cookie', cookie),
      404,
    );
    conforms('GET', '/api/issues/{id}', await http().get(`/api/issues/${id}`), 401);

    const pdf = await http().get(`/api/issues/${id}/pdf`).set('Cookie', cookie).buffer(true);
    expect(pdf.status).toBe(200);
    called.add('GET /api/issues/{id}/pdf 200');
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toBe(
      `attachment; filename="PaperMorning-${DATE}.pdf"`,
    );
    conforms(
      'GET',
      '/api/issues/{id}/pdf',
      await http().get(`/api/issues/${MISSING}/pdf`).set('Cookie', cookie),
      404,
    );
    conforms(
      'GET',
      '/api/issues/{id}/pdf',
      await http().get('/api/issues/x/pdf').set('Cookie', cookie),
      400,
    );
    conforms('GET', '/api/issues/{id}/pdf', await http().get(`/api/issues/${id}/pdf`), 401);

    const vote = (key: string, value: unknown) =>
      http().put(`/api/issues/${id}/feedback/${key}`).set('Cookie', cookie).send({ value });
    const template = '/api/issues/{id}/feedback/{contentKey}';
    conforms('PUT', template, await vote('a1', 1), 200);
    conforms('PUT', template, await vote('outlook', -1), 200);
    conforms('PUT', template, await vote('a1', 5), 400);
    conforms('PUT', template, await vote('nope', 1), 400);
    conforms(
      'PUT',
      template,
      await http()
        .put(`/api/issues/${MISSING}/feedback/a1`)
        .set('Cookie', cookie)
        .send({ value: 1 }),
      404,
    );
    conforms(
      'PUT',
      template,
      await http()
        .put(`/api/issues/${id}/feedback/a1`)
        .set('Cookie', cookie)
        .set('Origin', 'https://evil.example')
        .send({ value: 1 }),
      403,
    );
    conforms(
      'PUT',
      template,
      await http().put(`/api/issues/${id}/feedback/a1`).send({ value: 1 }),
      401,
    );
    const voted = await http().get(`/api/issues/${id}`).set('Cookie', cookie);
    conforms('GET', '/api/issues/{id}', voted, 200);
    expect(voted.body.feedback).toEqual({ a1: 1, outlook: -1 });

    conforms('POST', '/api/auth/logout', await http().post('/api/auth/logout'), 204);
    for (const action of ['login', 'logout']) {
      const path = `/api/auth/${action}`;
      conforms('POST', path, await http().post(path).set('Origin', 'https://evil.example'), 403);
    }

    // Every documented operation was exercised with its success status.
    const documented = Object.entries(contract.paths).flatMap(([path, item]) =>
      Object.entries(item).map(([method, op]) => {
        const success = Object.keys((op as { responses: object }).responses).find((s) =>
          s.startsWith('2'),
        );
        return `${method.toUpperCase()} ${path} ${success}`;
      }),
    );
    expect(documented.filter((op) => !called.has(op))).toEqual([]);
  });
});

describe('API documentation switched off (production default)', () => {
  let app: INestApplication<App>;
  beforeAll(async () => {
    app = (await createResearchApp({
      anthropic: null,
      sources: { search: jest.fn().mockResolvedValue({ records: [], failures: [] }) },
      env: { API_DOCS_ENABLED: 'false' },
    })) as INestApplication<App>;
  });
  afterAll(() => app.close());

  it('serves neither the UI nor the JSON', async () => {
    await request(app.getHttpServer()).get('/api/openapi.json').expect(404);
    await request(app.getHttpServer()).get('/api/docs/').expect(404);
    await request(app.getHttpServer()).get('/api/health').expect(200);
  });
});
