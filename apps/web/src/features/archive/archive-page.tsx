import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { useReaderData } from '../../app/reader-layout';
import { useDocumentTitle } from '../../app/route-effects';
import { Notice, Retry, TextLink } from '../../components/editorial';
import { formatDate, monthLabel, pluralResearch } from '../../lib/dates';
import { issuePath } from '../../lib/routes';
import { PdfButton } from '../issues/pdf-button';

export function ArchivePage() {
  const { issueList, issues } = useReaderData();
  const [params, setParams] = useSearchParams();
  const selected = params.get('ay') ?? '';
  const months = [...new Set(issues.map(({ issueDate }) => issueDate.slice(0, 7)))];
  const monthIndex = months.indexOf(selected);
  const filtered = selected
    ? issues.filter(({ issueDate }) => issueDate.startsWith(`${selected}-`))
    : issues;
  useDocumentTitle('Arşiv');
  const selectMonth = (value: string) => setParams(value ? { ay: value } : {});
  return (
    <>
      <header className="page-heading">
        <h1>Arşiv</h1>
        <p>Yayımlanmış sayılarınızı tarihe göre okuyun ve baskı sürümlerini indirin.</p>
      </header>
      {issueList.isPending ? (
        <Notice title="Arşiv yükleniyor" pending />
      ) : issueList.isError && !issues.length ? (
        <Notice
          title="Arşiv yüklenemedi"
          error
          action={
            <Retry
              onClick={() => {
                void issueList.refetch();
              }}
            />
          }
        >
          Bağlantınızı kontrol edip yeniden deneyin.
        </Notice>
      ) : !issues.length ? (
        <Notice
          title="Arşiviniz henüz boş"
          action={
            <TextLink to="/" back>
              Son sayı sayfasına dön
            </TextLink>
          }
        >
          İlk sayınız yayımlandığında onu burada bulabilirsiniz.
        </Notice>
      ) : (
        <>
          <div className="archive-toolbar">
            <label className="field">
              <span>Yayın ayı</span>
              <select
                value={selected}
                onChange={(event) => {
                  void selectMonth(event.target.value);
                }}
              >
                <option value="">Tüm sayılar</option>
                {selected && monthIndex < 0 && (
                  <option value={selected}>
                    {/^\d{4}-\d{2}$/.test(selected) ? monthLabel(selected) : 'Seçili ay'}
                  </option>
                )}
                {months.map((value) => (
                  <option value={value} key={value}>
                    {monthLabel(value)}
                  </option>
                ))}
              </select>
            </label>
            <div className="pagination">
              <button
                className="button secondary"
                disabled={monthIndex <= 0}
                onClick={() => {
                  void selectMonth(months[monthIndex - 1]);
                }}
                aria-label="Daha yeni ay"
                type="button"
              >
                <ChevronLeft aria-hidden="true" />
              </button>
              <button
                className="button secondary"
                disabled={monthIndex < 0 || monthIndex >= months.length - 1}
                onClick={() => {
                  void selectMonth(months[monthIndex + 1]);
                }}
                aria-label="Daha eski ay"
                type="button"
              >
                <ChevronRight aria-hidden="true" />
              </button>
            </div>
          </div>
          {filtered.length === 0 && (
            <Notice
              title="Bu ay için sayı yok"
              action={
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => {
                    void selectMonth('');
                  }}
                >
                  Tüm sayıları göster
                </button>
              }
            />
          )}
          <ol className="archive-list">
            {filtered.map((issue) => (
              <li key={issue.id} className="archive-entry">
                <div className="archive-date">
                  <time dateTime={issue.issueDate}>{formatDate(issue.issueDate)}</time>
                  <span className="metadata">Sayı {issue.issueNumber}</span>
                </div>
                <div className="archive-story">
                  <h2>
                    <Link to={issuePath(issue.id)}>{issue.coverHeadline}</Link>
                  </h2>
                  <p className="metadata">{pluralResearch(issue.articleCount)}</p>
                </div>
                <div className="archive-actions">
                  <Link className="text-link" to={issuePath(issue.id)}>
                    Sayıyı aç
                    <ArrowRight aria-hidden="true" />
                  </Link>
                  <PdfButton issueId={issue.id} issueDate={issue.issueDate} compact />
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
    </>
  );
}
