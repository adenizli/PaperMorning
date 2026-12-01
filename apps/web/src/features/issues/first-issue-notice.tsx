import { useGetFirstIssueStatus } from '@papermorning/api-client';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useReaderData } from '../../app/reader-layout';
import { Notice, Retry, TextLink } from '../../components/editorial';
import { issuePath } from '../../lib/routes';
import { useBeginFirstIssue } from './use-start-first-issue';

export function FirstIssueNotice() {
  const status = useGetFirstIssueStatus({
    query: {
      refetchInterval: ({ state: { data } }) => {
        if (data?.state === 'PREPARING') return 3_000;
        const remaining = data?.retryAt ? Date.parse(data.retryAt) - Date.now() : 0;
        return remaining > 0 ? remaining : false;
      },
    },
  });
  const begin = useBeginFirstIssue();
  const {
    issueList: { refetch: refreshIssues },
  } = useReaderData();
  const first = status.data;
  useEffect(() => {
    if (first?.state === 'READY') void refreshIssues();
  }, [first?.state, refreshIssues]);

  if (!first) {
    if (status.isPending) return <Notice title="İlk sayı kontrol ediliyor" pending />;
    return (
      <Notice
        title="İlk sayı durumu yüklenemedi"
        error
        action={<Retry onClick={() => void status.refetch()} />}
      />
    );
  }

  if (first.state === 'READY' && first.issueId)
    return (
      <Notice
        title="İlk sayınız hazır"
        action={<TextLink to={issuePath(first.issueId)}>Sayıyı aç</TextLink>}
      />
    );

  if (first.state === 'SELECT_TOPICS') {
    return (
      <Notice
        title="İlk sayınız henüz yayımlanmadı"
        action={
          <Link className="button" to="/settings" state={{ onboarding: true }}>
            Araştırma konularını seç
          </Link>
        }
      >
        İlk derginizi hazırlamak için en az bir ilgi alanı seçin.
      </Notice>
    );
  }

  if (first.state === 'PREPARING' || begin.isPending) {
    return (
      <Notice title="İlk sayınız hazırlanıyor" pending>
        Bu işlem birkaç dakika sürebilir. Geri döndüğünüzde durumu burada görebilirsiniz.
      </Notice>
    );
  }

  const failed = first.state === 'FAILED';
  const coolingDown = Boolean(first.retryAt && Date.parse(first.retryAt) > Date.now());
  const message =
    first.failure === 'NO_ELIGIBLE_RESEARCH'
      ? 'Seçili konularda bu sayı için uygun araştırma bulunamadı.'
      : first.failure === 'BUDGET_EXCEEDED'
        ? 'Yayın bütçesi şu anda ilk sayıyı hazırlamaya yetmiyor.'
        : failed
          ? 'Sayı hazırlanırken bir sorun oluştu.'
          : 'Kaydettiğiniz ilgi alanlarına göre ilk derginizi hazırlayın.';
  return (
    <Notice
      title={failed ? 'İlk sayınız hazırlanamadı' : 'İlk sayınızı hazırlayın'}
      action={
        <>
          {(!failed || first.canRetry) && (
            <button
              className="button"
              type="button"
              disabled={coolingDown}
              onClick={() => begin.mutate()}
            >
              {coolingDown
                ? 'Biraz sonra yeniden deneyin'
                : failed
                  ? 'Yeniden dene'
                  : 'İlk sayımı hazırla'}
            </button>
          )}
          {begin.isError && (
            <p className="inline-error" role="alert">
              İlk sayı başlatılamadı. Yeniden deneyin.
            </p>
          )}
        </>
      }
    >
      {message} <TextLink to="/settings">Tercihleri düzenle</TextLink>
    </Notice>
  );
}
