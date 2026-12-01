import { FileText } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useDocumentTitle } from '../../app/route-effects';
import { Citations } from '../../components/citations';
import { List, Paragraphs, SectionTitle, TextLink } from '../../components/editorial';
import type { Issue, IssueArticle } from '@papermorning/api-client';
import { coverageDate, formatDate, pluralResearch } from '../../lib/dates';
import { articlePublication, formatLabel, orderedArticles, topicRole } from '../../lib/edition';
import { articlePath, outlookPath, researchAnchor } from '../../lib/routes';
import { IssueUnavailable } from './issue-state';
import { PdfButton } from './pdf-button';

function ArticleNote({ article }: { article: IssueArticle }) {
  const format = formatLabel[article.format ?? ''];
  return (
    <p className="metadata story-note">
      {[articlePublication(article.source.publicationStatus), format].filter(Boolean).join(' · ')}
    </p>
  );
}

function Cover({ issue }: { issue: Issue }) {
  const { content } = issue;
  const { frontPage, cover, outlook, edition } = content;
  const articles = orderedArticles(content);
  const lead =
    articles.find(({ key }) => key === frontPage?.lead.articleKey) ??
    articles.find(({ key }) => key === cover.articleKey) ??
    articles[0];
  const supporting = articles.filter(({ key }) => key !== lead?.key);
  const coverage = edition?.coverage;
  const figures = frontPage?.figures.length
    ? frontPage.figures
    : articles
        .flatMap((article) =>
          (article.keyFigures ?? []).map((figure) => ({
            ...figure,
            articleKey: article.key,
            paperKey: article.paperKey,
          })),
        )
        .slice(0, 3);
  const leadHeadline = frontPage?.lead.headline || lead?.headline || cover.headline;
  const issueHeadline = cover.headline || leadHeadline;
  const duplicateHeadline = issueHeadline === leadHeadline;
  const preview = frontPage?.outlookTeaser || outlook.teaser;
  useDocumentTitle(
    `Sayı ${edition?.number ?? content.issueNumber} · ${formatDate(issue.issueDate)}`,
  );

  return (
    <div className="issue-cover">
      <header className="edition-heading">
        <div>
          <p className="kicker">
            <time dateTime={issue.issueDate}>{formatDate(issue.issueDate)}</time> · Sayı{' '}
            {edition?.number ?? content.issueNumber}
          </p>
          {!duplicateHeadline && <h1>{issueHeadline}</h1>}
        </div>
        <div className="edition-facts">
          {coverage && (
            <p>
              <span>Araştırma dönemi</span> {coverageDate(coverage.from, coverage.until)}
            </p>
          )}
          <p>{pluralResearch(articles.length)}</p>
        </div>
      </header>
      <div className="cover-grid">
        <section className="cover-lead" aria-labelledby="cover-lead">
          <p className="kicker">
            {lead
              ? `${topicRole[lead.role] ?? 'Kapak dosyası'} · ${lead.topicLabel}`
              : 'Kapak dosyası'}
          </p>
          {duplicateHeadline ? (
            <h1 id="cover-lead">
              {lead ? (
                <Link to={articlePath(issue.id, lead.key)}>{leadHeadline}</Link>
              ) : (
                leadHeadline
              )}
            </h1>
          ) : (
            <h2 id="cover-lead">
              {lead ? (
                <Link to={articlePath(issue.id, lead.key)}>{leadHeadline}</Link>
              ) : (
                leadHeadline
              )}
            </h2>
          )}
          <p className="cover-dek">
            {frontPage?.lead.teaser || lead?.teaser || cover.dek || lead?.dek}
          </p>
          {lead && (
            <>
              <ArticleNote article={lead} />
              <TextLink to={articlePath(issue.id, lead.key)}>Kapak dosyasını oku</TextLink>
            </>
          )}
        </section>
        <aside className="cover-side">
          {figures.length ? (
            <>
              <h2>Öne çıkan ölçümler</h2>
              <ul className="cover-figures">
                {figures.map((figure, index) => (
                  <li key={index}>
                    <Link to={articlePath(issue.id, figure.articleKey)}>
                      <strong>{figure.value}</strong>
                      <span>{figure.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="metadata">Kaynakların bildirdiği değerler</p>
            </>
          ) : (
            <>
              <h2>Bu sayıda</h2>
              <ul className="cover-contents">
                {articles.map((article) => (
                  <li key={article.key}>
                    <Link to={articlePath(issue.id, article.key)}>
                      <span className="kicker">{article.topicLabel}</span>
                      {article.headline}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </aside>
      </div>
      {(content.intro || frontPage?.overview.statement) && (
        <section className="edition-intro editorial-copy" aria-labelledby="editor-intro">
          <h2 id="editor-intro">Editörden</h2>
          <div>
            {content.intro && <Paragraphs text={content.intro} />}
            {frontPage?.overview.statement && (
              <>
                {frontPage.overview.statement.trim() !== content.intro.trim() && (
                  <Paragraphs text={frontPage.overview.statement} />
                )}
                <Citations
                  issueId={issue.id}
                  papers={articles}
                  keys={frontPage.overview.paperKeys}
                />
              </>
            )}
          </div>
        </section>
      )}
      <section
        className="research-agenda"
        id={researchAnchor}
        tabIndex={-1}
        aria-labelledby="agenda-title"
      >
        <SectionTitle id="agenda-title">Araştırma gündemi</SectionTitle>
        <div className="story-grid">
          {(supporting.length ? supporting : articles).map((article) => {
            const story = frontPage?.stories.find(({ articleKey }) => articleKey === article.key);
            return (
              <article className="story" key={article.key}>
                <p className="kicker">
                  {article.topicLabel} · {article.paperKey}
                </p>
                <h3>
                  <Link to={articlePath(issue.id, article.key)}>
                    {story?.headline || article.headline}
                  </Link>
                </h3>
                <p className="story-dek">{story?.teaser || article.teaser || article.dek}</p>
                <ArticleNote article={article} />
              </article>
            );
          })}
        </div>
      </section>
      <section className="outlook-preview" aria-labelledby="outlook-preview">
        <div>
          <p className="kicker">Sayı analizi</p>
          <h2 id="outlook-preview">Ufuk Raporu</h2>
        </div>
        <div>
          {outlook.title && outlook.title !== 'Ufuk Raporu' && <h3>{outlook.title}</h3>}
          {preview && <p>{preview}</p>}
          <TextLink to={outlookPath(issue.id)}>Ufuk Raporu’nu oku</TextLink>
        </div>
      </section>
      {content.editorialNotes.length > 0 && (
        <section className="edition-notes" aria-labelledby="edition-notes">
          <h2 id="edition-notes">Editoryal notlar</h2>
          <List items={content.editorialNotes} />
        </section>
      )}
      <div className="print-strip">
        <div>
          <FileText aria-hidden="true" />
          <div>
            <h2>Baskı sürümü</h2>
            <p className="metadata">
              Sayı {edition?.number ?? content.issueNumber} · {formatDate(issue.issueDate)}
            </p>
          </div>
        </div>
        <PdfButton issueId={issue.id} issueDate={issue.issueDate} />
      </div>
    </div>
  );
}

export function IssueCoverPage({ home = false }: { home?: boolean }) {
  useDocumentTitle(home ? 'Son Sayı' : 'Sayı');
  return <IssueUnavailable home={home}>{(issue) => <Cover issue={issue} />}</IssueUnavailable>;
}
