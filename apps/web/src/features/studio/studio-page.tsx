import { apiFetch, getStudioRun, useGetIssue, useListIssues } from '@papermorning/api-client';
import type { Issue, StudioRun } from '@papermorning/api-client';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, CircleCheck, Radio, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useDocumentTitle } from '../../app/route-effects';
import { Notice, Retry, Wordmark } from '../../components/editorial';
import { apiStatus } from '../../lib/api';
import { formatDate } from '../../lib/dates';
import { readyEditions } from '../../lib/edition';
import { issuePath, outlookPath, safeSourceUrl } from '../../lib/routes';
import { useSession } from '../auth/session';
import './studio.css';

const stops = [
  {
    title: 'Keşif',
    actor: 'arXiv · OpenAlex',
    question: 'Hangi araştırmayı bulduk?',
    explanation: 'Uygulama, seçili konularda yeni araştırma kayıtlarını toplar.',
  },
  {
    title: 'Eleme',
    actor: 'Kurallar · gerektiğinde Haiku',
    question: 'Hangi adaylar uygun?',
    explanation:
      'Kurallar tekrarları ve açıkça ilgisiz adayları ayıklar. Belirsiz adayda konu ilgisini Haiku değerlendirebilir.',
  },
  {
    title: 'Analiz',
    actor: 'Claude Sonnet',
    question: 'Çalışma ne bildiriyor?',
    explanation:
      'Claude, yöntem, bulgu ve sınırlılıkları yapılandırılmış bir analiz olarak çıkarır. Uygun kayıt varsa analiz yeniden kullanılır.',
  },
  {
    title: 'Seçki ve yazım',
    actor: 'Editör · Claude Sonnet',
    question: 'Bu araştırmayı okura nasıl anlattık?',
    explanation:
      'Editör araştırmaları sıralar. Claude, seçilen yazıları okurun bilgi düzeyine göre hazırlar ve uygulama kaynakla denetler.',
  },
  {
    title: 'Ufuk Raporu',
    actor: 'Claude Sonnet',
    question: 'Çalışmalar birlikte ne söylüyor?',
    explanation:
      'Claude, araştırmaların ortak bulgularını, belirsizliklerini ve uygulama fırsatlarını bir araya getirir.',
  },
  {
    title: 'Yayın',
    actor: 'Uygulama · Chromium',
    question: 'Okura hangi çıktı ulaştı?',
    explanation: 'Uygulama sayıyı arşivler ve aynı içerikten okur arayüzünü ve PDF’yi sunar.',
  },
] as const;

const stateLabel = {
  IDLE: 'Üretim bekleniyor',
  RUNNING: 'Üretim sürüyor',
  READY: 'Sayı hazır',
  FAILED: 'Üretim hata verdi',
  INTERRUPTED: 'Üretim kesildi',
};

async function observe(signal: AbortSignal): Promise<{ trace: StudioRun | null }> {
  try {
    return { trace: await getStudioRun({ signal }) };
  } catch (error) {
    if (apiStatus(error) !== 404) throw error;
    await apiFetch<void>('/api/presentation/rehearsal', { signal });
    return { trace: null };
  }
}

function RunData({ trace, step }: { trace: StudioRun; step: number }) {
  if (step < 3) {
    const sample = step === 0 ? trace.discoveredTitle : step === 2 ? trace.analysis?.title : null;
    return (
      <>
        {sample && <h3>{sample}</h3>}
        {step === 2 && trace.analysis && (
          <>
            <p>{trace.analysis.output}</p>
            <p className="metadata">{trace.analysis.model}</p>
          </>
        )}
        {trace.research.length > 0 && (
          <ul className="studio-totals">
            {trace.research.map((job) => (
              <li key={job.topic}>
                <strong>{job.topic}</strong>
                <span>
                  {step === 0
                    ? `${job.discovered} bulundu`
                    : step === 1
                      ? `${job.screened} tarandı · ${job.accepted} uygun`
                      : `${job.analyzed} yeni analiz · ${job.reused} kayıtlı analiz`}
                </span>
              </li>
            ))}
          </ul>
        )}
        {trace.research.length === 0 && <p>Bu durak için kaydedilmiş araştırma verisi yok.</p>}
      </>
    );
  }
  if (step === 3 && trace.selected !== null) {
    return (
      <p>
        <strong>{trace.selected}</strong> araştırma seçildi · <strong>{trace.written ?? 0}</strong>{' '}
        yazı tamamlandı.
      </p>
    );
  }
  if (step === 4 && trace.outlook) return <p>{trace.outlook}</p>;
  if (step === 5 && trace.issueId) return <EditionLinks issueId={trace.issueId} />;
  return <p>Bu durağın çıktısı henüz hazır değil.</p>;
}

function EditionLinks({ issueId }: { issueId: string }) {
  return (
    <div className="studio-links">
      <Link className="button secondary" to={issuePath(issueId)}>
        Sayıyı aç
      </Link>
      <Link className="button secondary" to={outlookPath(issueId)}>
        Ufuk Raporu
      </Link>
      <a className="button secondary" href={`/api/issues/${encodeURIComponent(issueId)}/pdf`}>
        PDF indir
      </a>
    </div>
  );
}

function RecordedData({ issue, step }: { issue: Issue; step: number }) {
  const articles = issue.content.articles;
  const lead = articles.find(({ key }) => key === issue.content.cover.articleKey) ?? articles[0];
  if (step === 0 && lead) {
    const url = lead.source.references
      .map((reference) => safeSourceUrl(reference.url))
      .find(Boolean);
    return (
      <>
        <h3>{lead.source.title}</h3>
        <p>{lead.source.authors.slice(0, 4).join(', ')}</p>
        {url && (
          <a href={url} target="_blank" rel="noreferrer">
            Özgün kaynağı aç
          </a>
        )}
      </>
    );
  }
  if (step === 1) {
    return (
      <>
        <p>Yayımlanan seçkide {articles.length} araştırma var.</p>
        <ul className="studio-totals">
          {articles.map((article) => (
            <li key={article.key}>
              <strong>{article.paperKey}</strong>
              <span>{article.source.title}</span>
            </li>
          ))}
        </ul>
      </>
    );
  }
  if (step === 2 && lead) {
    return (
      <>
        <h3>Yayımlanan bulgu</h3>
        <p>{lead.body?.findings ?? lead.dek}</p>
        {lead.body?.limitations && (
          <p>
            <strong>Sınırlılık</strong> {lead.body.limitations}
          </p>
        )}
      </>
    );
  }
  if (step === 3)
    return (
      <>
        <h3>{issue.content.cover.headline}</h3>
        <p>{issue.content.cover.dek}</p>
      </>
    );
  if (step === 4)
    return (
      <>
        <h3>{issue.content.outlook.title}</h3>
        <p>{issue.content.outlook.synthesis.statement}</p>
      </>
    );
  if (step === 5)
    return (
      <>
        <p>
          {formatDate(issue.issueDate)} · Sayı {issue.content.issueNumber}
        </p>
        <EditionLinks issueId={issue.id} />
      </>
    );
  return <p>Bu durağın çıktısı sayı kaydında bulunamadı.</p>;
}

function Studio({ trace }: { trace: StudioRun | null }) {
  const [mode, setMode] = useState<'live' | 'rehearsal' | null>(null);
  const [selectedIssue, setSelectedIssue] = useState<string>();
  const [cursor, setCursor] = useState<number | null>(null);
  const live =
    Boolean(trace) && (mode ?? (trace?.status === 'RUNNING' ? 'live' : 'rehearsal')) === 'live';
  const archive = useListIssues({ query: { enabled: !live } });
  const editions = readyEditions(archive.data ?? []);
  const issueId = selectedIssue ?? editions[0]?.id;
  const issue = useGetIssue(issueId ?? '', { query: { enabled: !live && Boolean(issueId) } });
  const current = live ? (trace?.currentStep ?? 0) : (cursor ?? 0);
  const shown = cursor ?? current;
  const active = stops[shown];

  function switchMode(next: 'live' | 'rehearsal') {
    setMode(next);
    setCursor(next === 'live' ? null : 0);
  }

  return (
    <main className="studio" id="icerik" tabIndex={-1}>
      <div className="studio-top">
        <Wordmark />
        <Link to="/">
          Okura dön <ArrowRight size={15} aria-hidden="true" />
        </Link>
      </div>
      <header className="studio-heading">
        <div>
          <p>PaperMorning · Sunum</p>
          <h1>Bir sayının yolculuğu</h1>
        </div>
        <div className="studio-modes" aria-label="Görünüm">
          <button
            className="button secondary"
            type="button"
            aria-pressed={!live}
            onClick={() => switchMode('rehearsal')}
          >
            Sayı provası
          </button>
          {trace && (
            <button
              className="button secondary"
              type="button"
              aria-pressed={live}
              onClick={() => switchMode('live')}
            >
              <Radio size={17} aria-hidden="true" />
              Canlı izle
            </button>
          )}
        </div>
      </header>
      <div className="studio-context">
        {live && trace ? (
          <p role="status">
            <strong>{stateLabel[trace.status]}</strong>
            {trace.date && ` · ${formatDate(trace.date)}`}
          </p>
        ) : (
          <>
            <label htmlFor="studio-edition">Yayımlanmış sayı</label>
            <select
              id="studio-edition"
              value={issueId ?? ''}
              disabled={!editions.length}
              onChange={(event) => {
                setSelectedIssue(event.target.value);
                setCursor(0);
              }}
            >
              {!editions.length && <option value="">Sayı bekleniyor</option>}
              {editions.map((edition) => (
                <option key={edition.id} value={edition.id}>
                  {formatDate(edition.issueDate)} · Sayı {edition.issueNumber}
                </option>
              ))}
            </select>
            {!trace && <p>Bu bağlantıda arşiv provası kullanılabilir.</p>}
          </>
        )}
      </div>
      <ol className="studio-graph" aria-label="Yayın akışının adımları">
        {stops.map((stop, index) => (
          <li key={stop.title} data-done={index < current || (live && trace?.status === 'READY')}>
            <button
              type="button"
              aria-current={index === shown ? 'step' : undefined}
              onClick={() => setCursor(index)}
            >
              <span className="studio-node">
                {index < current || (live && trace?.status === 'READY') ? (
                  <CircleCheck size={21} aria-hidden="true" />
                ) : (
                  index + 1
                )}
              </span>
              <span>{stop.title}</span>
            </button>
          </li>
        ))}
      </ol>
      <section className="studio-detail" aria-labelledby="studio-question">
        <div className="studio-explain">
          <p>{active.actor}</p>
          <h2 id="studio-question">{active.question}</h2>
          <div>{active.explanation}</div>
        </div>
        <div className="studio-output">
          <p className="studio-output-label">{live ? 'Kaydedilen durum' : 'Yayımlanmış sayıdan'}</p>
          {live && trace ? (
            <RunData trace={trace} step={shown} />
          ) : issue.isError || archive.isError ? (
            <Retry
              onClick={() => {
                if (archive.isError) void archive.refetch();
                else void issue.refetch();
              }}
            />
          ) : issue.data ? (
            <RecordedData issue={issue.data} step={shown} />
          ) : (
            <p>
              {archive.isPending || (issueId && issue.isPending)
                ? 'Sayı yükleniyor…'
                : 'Arşivde yayımlanmış sayı bulunamadı.'}
            </p>
          )}
        </div>
      </section>
      <div className="studio-controls">
        <button className="button secondary" type="button" onClick={() => setCursor(0)}>
          <RotateCcw size={16} aria-hidden="true" />
          Başa dön
        </button>
        {live && (
          <button
            className="button secondary"
            type="button"
            aria-pressed={cursor === null}
            onClick={() => setCursor(cursor === null ? shown : null)}
          >
            <Radio size={17} aria-hidden="true" />
            {cursor === null ? 'Görünümü sabitle' : 'Canlı adımı takip et'}
          </button>
        )}
        <span className="studio-spacer" />
        <button
          className="button secondary"
          type="button"
          disabled={shown === 0}
          onClick={() => setCursor(shown - 1)}
        >
          <ArrowLeft size={17} aria-hidden="true" />
          Önceki
        </button>
        <button
          className="button"
          type="button"
          disabled={shown === stops.length - 1}
          onClick={() => setCursor(shown + 1)}
        >
          Sonraki adım
          <ArrowRight size={17} aria-hidden="true" />
        </button>
      </div>
    </main>
  );
}

export function StudioPage() {
  useDocumentTitle('Sunum akışı');
  const { user } = useSession();
  const access = useQuery({
    queryKey: ['studio-observation', user?.id],
    queryFn: ({ signal }) => observe(signal),
    retry: false,
    refetchInterval: (query) => (query.state.data?.trace ? 2_500 : false),
  });
  if (access.isPending)
    return (
      <main className="shell" id="icerik">
        <Notice title="Sunum akışı açılıyor" pending />
      </main>
    );
  if (access.isError || !access.data) {
    const missing = apiStatus(access.error) === 404;
    return (
      <main className="shell" id="icerik">
        <Notice
          title={missing ? 'Sayfa bulunamadı' : 'Sunum akışı açılamadı'}
          action={
            missing ? (
              <Link to="/">Okura dön</Link>
            ) : (
              <Retry onClick={() => void access.refetch()} />
            )
          }
        />
      </main>
    );
  }
  return <Studio trace={access.data.trace} />;
}
