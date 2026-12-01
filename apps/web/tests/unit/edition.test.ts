import { describe, expect, it } from 'vitest';
import { coverageDate, formatDate } from '../../src/lib/dates';
import {
  articleCoverage,
  bodySections,
  orderedArticles,
  readyEditions,
} from '../../src/lib/edition';
import { intendedPath, safeSourceUrl } from '../../src/lib/routes';
import { current, historical, readyList } from '../fixtures';

describe('frozen issues', () => {
  it('uses the most recent READY reader-local date', () => {
    expect(readyEditions(readyList).map(({ id }) => id)).toEqual([current.id, historical.id]);
    expect(formatDate(current.issueDate)).toBe('28 Kasım 2026');
    expect(coverageDate('2026-11-22', '2026-11-28')).toBe('22–28 Kasım 2026');
    expect(coverageDate('2026-10-30', '2026-11-02')).toBe('30 Ekim 2026 – 2 Kasım 2026');
  });
  it('uses the table of contents rather than the array to order articles', () => {
    const content = current.content;
    expect(
      orderedArticles({ ...content, articles: [...content.articles].reverse() }).map(
        ({ key }) => key,
      ),
    ).toEqual(content.toc.filter(({ kind }) => kind === 'ARTICLE').map(({ key }) => key));
  });
  it('renders the structured article once and falls back to historical sections', () => {
    expect(bodySections(current.content.articles[0]).map(({ key }) => key)).toEqual([
      'context',
      'contribution',
      'findings',
      'limitations',
    ]);
    expect(bodySections(historical.content.articles[0]).map(({ key }) => key)).toEqual([
      'evidence',
    ]);
    expect(articleCoverage('FUTURE_COVERAGE')).toBe('Kanıt kapsamı belirtilmemiş');
  });
});

describe('reader links', () => {
  it.each([
    '//another.example/path',
    '/\\another.example',
    'https://another.example',
    '/login',
    '/a/../register',
    '/api/me',
    '/\u0009/another.example',
  ])('rejects %s as an intended route', (path) => {
    expect(intendedPath(path)).toBe('/');
  });
  it('preserves internal path, search and anchor', () => {
    expect(intendedPath('/issues/issue-1/outlook#buyuk-resim')).toBe(
      '/issues/issue-1/outlook#buyuk-resim',
    );
    expect(intendedPath('/archive?ay=2026-11')).toBe('/archive?ay=2026-11');
  });
  it('accepts only HTTP(S) source navigation without embedded credentials', () => {
    expect(safeSourceUrl('https://doi.org/10.1234/a')).toBe('https://doi.org/10.1234/a');
    expect(safeSourceUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeSourceUrl('https://reader@untrusted.example')).toBeUndefined();
  });
});
