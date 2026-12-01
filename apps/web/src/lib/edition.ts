import type { Issue, IssueArticle, IssueSummary } from '@papermorning/api-client';

export const publicationLabel: Record<string, string> = {
  PREPRINT: 'Ön baskı',
  PEER_REVIEWED: 'Hakemli yayın',
  UNKNOWN: 'Yayın durumu belirsiz',
};
export const coverageLabel: Record<string, string> = {
  ABSTRACT_ONLY: 'Yalnızca özet',
  ABSTRACT_AND_EXCERPTS: 'Özet ve seçilmiş tam metin pasajları',
  FULL_TEXT: 'Tam metin',
};
export const topicRole: Record<string, string> = {
  COVER: 'Kapak dosyası',
  FEATURE: 'Araştırma',
  BRIEF: 'Kısa araştırma',
};
export const formatLabel: Record<string, string> = {
  FULL_PAGE: 'Tam sayfa',
  HALF_PAGE: 'Yarım sayfa',
};

export const articleCoverage = (value: string) =>
  coverageLabel[value] ?? 'Kanıt kapsamı belirtilmemiş';
export const articlePublication = (value: string) =>
  publicationLabel[value] ?? 'Yayın durumu belirsiz';

export function readyEditions(issues: IssueSummary[]) {
  return issues
    .filter((issue) => issue.status === 'READY')
    .sort(
      (first, second) =>
        second.issueDate.localeCompare(first.issueDate) || second.issueNumber - first.issueNumber,
    );
}

export function orderedArticles(content: Issue['content']): IssueArticle[] {
  const articles = new Map(content.articles.map((article) => [article.key, article]));
  const ordered = content.toc.flatMap((entry) => {
    if (entry.kind !== 'ARTICLE') return [];
    const article = articles.get(entry.key);
    if (!article) return [];
    articles.delete(entry.key);
    return [article];
  });
  return [...ordered, ...articles.values()];
}

export function bodySections(article: IssueArticle) {
  if (!article.body)
    return article.sections.map((section) => ({
      ...section,
      kind: section.key === 'evidence' ? 'source' : section.key === 'limits' ? 'limits' : 'context',
    }));
  const { context, contribution, findings, limitations } = article.body;
  return [
    { key: 'context', heading: 'Bilimsel bağlam', body: context, kind: 'context' },
    { key: 'contribution', heading: 'Çalışmanın katkısı', body: contribution, kind: 'context' },
    { key: 'findings', heading: 'Bulgular', body: findings, kind: 'source' },
    { key: 'limitations', heading: 'Sınırlılıklar', body: limitations, kind: 'limits' },
  ].flatMap((section) => (section.body?.trim() ? [{ ...section, body: section.body }] : []));
}
