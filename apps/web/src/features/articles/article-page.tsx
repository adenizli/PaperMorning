import { useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useDocumentTitle } from '../../app/route-effects';
import { List, Missing, Paragraphs, SourceLink, TextLink } from '../../components/editorial';
import type { Issue, IssueArticle } from '@papermorning/api-client';
import { formatDate } from '../../lib/dates';
import {
  articleCoverage,
  articlePublication,
  bodySections,
  formatLabel,
  orderedArticles,
} from '../../lib/edition';
import { articlePath, issuePath } from '../../lib/routes';
import { Feedback } from '../feedback/feedback';
import { IssueUnavailable } from '../issues/issue-state';
import { ReadingProgress, TextSize } from './reading-controls';

function Sources({ source }: { source: IssueArticle['source'] }) {
  const authors = source.authors.join(', ');
  return (
    <section
      id="kaynaklar"
      tabIndex={-1}
      className="original-source reader-section"
      aria-labelledby="source-heading"
    >
      <h2 id="source-heading">Özgün kaynak</h2>
      <details className="source-details">
        <summary>Kaynak künyesinin tamamı</summary>
        <dl>
          <div>
            <dt>Başlık</dt>
            <dd lang="und">{source.title}</dd>
          </div>
          {authors && (
            <div>
              <dt>Yazarlar</dt>
              <dd>{authors}</dd>
            </div>
          )}
          {source.venue && (
            <div>
              <dt>Yayın yeri</dt>
              <dd>{source.venue}</dd>
            </div>
          )}
          {source.publishedAt && (
            <div>
              <dt>Yayın tarihi</dt>
              <dd>
                <time dateTime={source.publishedAt}>{formatDate(source.publishedAt)}</time>
              </dd>
            </div>
          )}
          <div>
            <dt>Durum</dt>
            <dd>{articlePublication(source.publicationStatus)}</dd>
          </div>
          <div>
            <dt>Kanıt kapsamı</dt>
            <dd>{articleCoverage(source.coverage)}</dd>
          </div>
        </dl>
      </details>
      <p className="source-title" lang="und">
        {source.title}
      </p>
      {authors && <p className="metadata source-authors">{authors}</p>}
      {source.references.length > 0 && (
        <>
          <h3>Kaynak bağlantıları</h3>
          <ul>
            {source.references.map((reference, index) => (
              <li key={index}>
                <SourceLink url={reference.url}>{reference.label || reference.url}</SourceLink>
              </li>
            ))}
          </ul>
        </>
      )}
      {Boolean(source.excerpts?.length) && (
        <div className="source-excerpts">
          <h3>İncelenen pasajlar</h3>
          <ul>
            {source.excerpts?.map((excerpt, index) => (
              <li key={index}>
                {[
                  excerpt.ref,
                  excerpt.section,
                  excerpt.page !== null ? `Sayfa ${excerpt.page}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function ArticleReader({ issue, article }: { issue: Issue; article: IssueArticle }) {
  const [size, setSize] = useState(1);
  const reading = useRef<HTMLElement>(null);
  const sections = bodySections(article);
  const figures = article.keyFigures ?? [];
  const unreported = article.notReported ?? [];
  const order = orderedArticles(issue.content);
  const index = order.findIndex(({ key }) => key === article.key);
  const previous = order[index - 1];
  const next = order[index + 1];
  useDocumentTitle(article.headline);
  return (
    <>
      <ReadingProgress content={reading} />
      <article ref={reading} className="article-reader">
        <header className="article-header">
          <div className="reader-toolbar">
            <TextLink to={issuePath(issue.id)} back>
              Sayıya dön
            </TextLink>
            <TextSize size={size} setSize={setSize} />
          </div>
          <p className="kicker">
            {article.topicLabel} · {article.paperKey}
            {article.format ? ` · ${formatLabel[article.format]}` : ''}
          </p>
          <h1>{article.headline}</h1>
          <p className="article-dek">{article.dek}</p>
          <div className="reading-labels">
            <span>{articlePublication(article.source.publicationStatus)}</span>
            <span>Kanıt kapsamı · {articleCoverage(article.source.coverage)}</span>
          </div>
        </header>
        <div className="article-grid">
          <div className="article-text editorial-copy" data-size={size}>
            {sections.map(({ key, heading, body, kind }) => (
              <section
                id={`bolum-${key}`}
                tabIndex={-1}
                key={key}
                className={`reader-section reader-section-${kind}`}
              >
                {kind === 'source' && <p className="kicker">Kaynağın bildirdiği</p>}
                <h2>{heading}</h2>
                <Paragraphs text={body} />
              </section>
            ))}
            {figures.length > 0 && (
              <section id="olcumler" tabIndex={-1} className="reader-section reader-section-source">
                <p className="kicker">Kaynağın bildirdiği</p>
                <h2>Öne çıkan ölçümler</h2>
                <dl className="article-figures">
                  {figures.map((figure, index) => (
                    <div key={index}>
                      <dt>{figure.label}</dt>
                      <dd>{figure.value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
            {article.whyItMatters && (
              <section id="onem" tabIndex={-1} className="reader-section reader-section-commentary">
                <p className="kicker">PaperMorning yorumu</p>
                <h2>Neden önemli?</h2>
                <Paragraphs text={article.whyItMatters} />
              </section>
            )}
            {unreported.length > 0 && (
              <section id="bilinmeyenler" tabIndex={-1} className="reader-section">
                <h2>Kaynakta bildirilmeyenler</h2>
                <List items={unreported} />
              </section>
            )}
            {article.glossary.length > 0 && (
              <section id="terimler" tabIndex={-1} className="reader-section">
                <h2>Terimler</h2>
                <dl className="glossary">
                  {article.glossary.map(({ term, explanation }, index) => (
                    <div key={index}>
                      <dt>{term}</dt>
                      <dd>{explanation}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
          </div>
          <aside className="article-side">
            <nav className="reader-index" aria-label="Yazının bölümleri">
              <h2>Bu yazıda</h2>
              <ul>
                {sections.map(({ key, heading }) => (
                  <li key={key}>
                    <a href={`#bolum-${key}`}>{heading}</a>
                  </li>
                ))}
                {figures.length > 0 && (
                  <li>
                    <a href="#olcumler">Öne çıkan ölçümler</a>
                  </li>
                )}
                {article.whyItMatters && (
                  <li>
                    <a href="#onem">Neden önemli?</a>
                  </li>
                )}
                {unreported.length > 0 && (
                  <li>
                    <a href="#bilinmeyenler">Kaynakta bildirilmeyenler</a>
                  </li>
                )}
                {article.glossary.length > 0 && (
                  <li>
                    <a href="#terimler">Terimler</a>
                  </li>
                )}
                <li>
                  <a href="#kaynaklar">Özgün kaynak</a>
                </li>
              </ul>
            </nav>
            <Sources source={article.source} />
          </aside>
        </div>
      </article>
      <div className="reader-bottom">
        <Feedback issue={issue} contentKey={article.key} subject="Bu yazı" />
        <nav className="article-navigation" aria-label="Sayıdaki diğer yazılar">
          <div>
            {previous && (
              <>
                <p className="kicker">Önceki yazı</p>
                <TextLink to={articlePath(issue.id, previous.key)} back>
                  {previous.headline}
                </TextLink>
              </>
            )}
          </div>
          <div>
            {next ? (
              <>
                <p className="kicker">Sonraki yazı</p>
                <TextLink to={articlePath(issue.id, next.key)}>{next.headline}</TextLink>
              </>
            ) : (
              <TextLink to={issuePath(issue.id)} back>
                Sayıya dön
              </TextLink>
            )}
          </div>
        </nav>
      </div>
    </>
  );
}

export function ArticlePage() {
  const { articleKey } = useParams();
  useDocumentTitle('Araştırma');
  return (
    <IssueUnavailable>
      {(issue) => {
        const article = issue.content.articles.find(({ key }) => key === articleKey);
        return article ? (
          <ArticleReader issue={issue} article={article} key={`${issue.id}/${article.key}`} />
        ) : (
          <Missing title="Bu yazı bulunamadı" />
        );
      }}
    </IssueUnavailable>
  );
}
