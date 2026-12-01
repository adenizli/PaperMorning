import { Link } from 'react-router-dom';
import type { IssueArticle } from '@papermorning/api-client';
import { articlePath } from '../lib/routes';

export function Citations({
  issueId,
  papers,
  keys,
}: {
  issueId: string;
  papers: readonly IssueArticle[];
  keys: readonly string[];
}) {
  if (!keys.length) return null;
  return (
    <span className="citations" aria-label="Atıflar">
      {[...new Set(keys)].map((key) => {
        const paper = papers.find((article) => article.paperKey === key);
        return paper ? (
          <Link
            key={key}
            to={articlePath(issueId, paper.key)}
            aria-label={`${key} · ${paper.headline}`}
          >
            {key}
          </Link>
        ) : (
          <span className="unlinked-citation" key={key}>
            {key}
          </span>
        );
      })}
    </span>
  );
}
