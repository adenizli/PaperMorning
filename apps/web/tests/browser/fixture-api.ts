import type { Page } from '@playwright/test';
import type {
  Issue,
  FeedbackValue,
  LoginRequest,
  Preferences,
  UpdatePreferencesRequest,
  RegisterUserRequest,
  StudioRun,
} from '@papermorning/api-client';
import {
  alice,
  bob,
  current,
  historical,
  localCatalog,
  readyList,
  startingPreferences,
  summarize,
} from '../fixtures';

export const storedPdf = Buffer.from('%PDF-1.7\n% PaperMorning download test fixture\n%%EOF\n');

export async function fixtureApi(page: Page) {
  const users = new Map([
    [alice.username, alice],
    [bob.username, bob],
  ]);
  const preferences = new Map<string, Preferences>([
    [alice.id, structuredClone(startingPreferences)],
  ]);
  const feedback = new Map<string, FeedbackValue>();
  const firstRequested = new Set<string>();
  const state = {
    expired: false,
    issueFailure: false,
    sessionFailure: false,
    pdfFailure: false,
    firstIssueReady: false,
    firstIssueStarts: 0,
    studio: undefined as StudioRun | undefined,
  };
  let nextId = 100;

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const method = request.method();
    const cookie = (await request.headerValue('cookie'))?.match(/(?:^|; )pm_session=([^;]+)/)?.[1];
    const account = cookie && !state.expired ? users.get(cookie) : undefined;
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, json: data, headers: { 'Cache-Control': 'no-store' } });
    const unauthorized = () => json({ statusCode: 401, message: 'Unauthorized' }, 401);
    const missing = () => json({ statusCode: 404, message: 'Not Found' }, 404);

    if (pathname === '/api/auth/register' && method === 'POST') {
      const { username, email } = request.postDataJSON() as RegisterUserRequest;
      if (users.has(username)) return json({ statusCode: 409, message: 'Conflict' }, 409);
      const user = {
        id: `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`,
        username,
        email,
        createdAt: new Date().toISOString(),
      };
      users.set(username, user);
      return json(user, 201);
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const { identifier, password } = request.postDataJSON() as LoginRequest;
      const user = [...users.values()].find(
        ({ username, email }) => username === identifier || email === identifier,
      );
      if (!user || password !== 'dogru-parola') return unauthorized();
      state.expired = false;
      return route.fulfill({
        json: { user, expiresAt: new Date(Date.now() + 3 * 3600_000).toISOString() },
        headers: {
          'Set-Cookie': `pm_session=${user.username}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=10800`,
          'Cache-Control': 'no-store',
        },
      });
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      return route.fulfill({
        status: 204,
        headers: {
          'Set-Cookie': 'pm_session=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (pathname === '/api/me' && state.sessionFailure) return route.abort();
    if (!account) return unauthorized();
    if (pathname === '/api/me') return json(account);
    if (pathname === '/api/presentation/run')
      return account.id === alice.id && state.studio ? json(state.studio) : missing();
    if (pathname === '/api/presentation/rehearsal')
      return account.id === alice.id ? route.fulfill({ status: 204 }) : missing();
    if (pathname === '/api/preferences/catalog') return json(localCatalog);

    if (pathname === '/api/preferences') {
      const initial: Preferences = preferences.get(account.id) ?? {
        reader: {
          userId: account.id,
          language: 'tr',
          timezone: 'Europe/Istanbul',
          dailyEmailEnabled: false,
        },
        topics: [],
        deliveryLocalTime: '08:00',
      };
      if (method === 'GET') return json(initial);
      const { topics, ...reader } = request.postDataJSON() as UpdatePreferencesRequest;
      const updated: Preferences = {
        ...initial,
        reader: {
          ...reader,
          userId: account.id,
          dailyEmailEnabled:
            searchParams.get('preserveEmail') === 'true'
              ? initial.reader.dailyEmailEnabled
              : reader.dailyEmailEnabled,
        },
        topics: topics.map((topic) => ({ ...topic, userId: account.id })),
      };
      preferences.set(account.id, updated);
      return json(updated);
    }

    const firstIssue: Issue | undefined =
      state.firstIssueReady && firstRequested.has(account.id)
        ? {
            ...current,
            id: account.id,
            content: {
              ...current.content,
              issueNumber: 1,
              edition: current.content.edition && { ...current.content.edition, number: 1 },
            },
          }
        : undefined;
    if (pathname === '/api/issues/first') {
      const status = method === 'POST' ? 202 : 200;
      if (firstIssue) return json({ state: 'READY', issueId: firstIssue.id }, status);
      if (firstRequested.has(account.id)) return json({ state: 'PREPARING' }, status);
      if (!preferences.get(account.id)?.topics.length)
        return json({ state: 'SELECT_TOPICS' }, status);
      if (method === 'POST') {
        firstRequested.add(account.id);
        state.firstIssueStarts++;
        return json({ state: 'PREPARING' }, status);
      }
      return json({ state: 'AVAILABLE' });
    }
    const editions =
      account.id === alice.id ? [current, historical] : firstIssue ? [firstIssue] : [];
    if (pathname === '/api/issues')
      return state.issueFailure
        ? route.abort()
        : json(account.id === alice.id ? readyList : editions.map(summarize));
    if (!pathname.startsWith('/api/issues/')) return missing();
    const [id, action, key] = pathname.slice('/api/issues/'.length).split('/');
    const issue = editions.find((edition) => edition.id === id);
    if (!issue) return missing();

    if (action === 'pdf') {
      if (state.pdfFailure) return json({ statusCode: 503, message: 'Unavailable' }, 503);
      return route.fulfill({
        body: storedPdf,
        contentType: 'application/pdf',
        headers: {
          'Content-Disposition': `attachment; filename="PaperMorning-${issue.issueDate}.pdf"`,
        },
      });
    }
    if (action === 'feedback' && method === 'PUT') {
      const { value } = request.postDataJSON() as { value: FeedbackValue };
      feedback.set(`${id}:${key}`, value);
      return json({
        issueId: id,
        contentKey: key,
        value,
        userId: account.id,
        id: current.id,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
    const issueFeedback: Issue['feedback'] = Object.fromEntries(
      [...feedback]
        .filter(([item]) => item.startsWith(`${id}:`))
        .map(([item, value]) => [item.slice(id.length + 1), value]),
    );
    return json({ ...issue, feedback: issueFeedback });
  });
  return { state, preferences };
}
