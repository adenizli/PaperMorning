import { ARTICLE_LOCAL_FAILURES } from '../../../src/domain/publication/service/article-writing.service';

describe('which exhausted failures may omit an article', () => {
  it.each(['VALIDATION_FAILED', 'TRUNCATED', 'INVALID_OUTPUT', 'REFUSAL'])(
    '%s is article-local',
    (kind) => {
      expect(ARTICLE_LOCAL_FAILURES.has(kind)).toBe(true);
    },
  );

  it.each([
    'BUDGET_EXCEEDED',
    'RATE_LIMITED',
    'UNAVAILABLE',
    'NOT_CONFIGURED',
    'REQUEST_REJECTED',
    'UNEXPECTED',
    'IN_PROGRESS',
    'RESEARCH_MISSING',
  ])('%s is shared or infrastructure: never omits an article', (kind) => {
    expect(ARTICLE_LOCAL_FAILURES.has(kind)).toBe(false);
  });
});
