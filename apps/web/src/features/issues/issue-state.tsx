import { useParams } from 'react-router-dom';
import { isIssueId } from '../../lib/routes';
import type { ReactNode } from 'react';
import { useReaderData } from '../../app/reader-layout';
import { Missing, Notice, Retry, TextLink } from '../../components/editorial';
import { apiStatus } from '../../lib/api';
import type { Issue } from '@papermorning/api-client';

export function IssueUnavailable({
  home = false,
  children,
}: {
  home?: boolean;
  children: (issue: Issue) => ReactNode;
}) {
  const { issueList, latest, issueQuery } = useReaderData();
  const { issueId } = useParams();
  if (!home && !isIssueId(issueId)) return <Missing title="Bu sayı bulunamadı" />;
  if (home && !latest) {
    if (issueList.isPending) return <Notice title="Son sayı aranıyor" pending />;
    if (issueList.isError)
      return (
        <Notice
          title="Son sayı yüklenemedi"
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
      );
    return (
      <Notice
        title="İlk sayınız henüz yayımlanmadı"
        action={<TextLink to="/settings">Araştırma tercihlerinizi gözden geçirin</TextLink>}
      >
        İlgi alanlarınıza göre hazırlanan ilk sayı yayımlandığında burada yer alacak.
      </Notice>
    );
  }
  const status = apiStatus(issueQuery.error);
  if (status === 400 || status === 404) return <Missing title="Bu sayı bulunamadı" />;
  if (issueQuery.data) return children(issueQuery.data);
  if (issueQuery.isPending) return <Notice title="Sayı yükleniyor" pending />;
  return (
    <Notice
      title="Sayı yüklenemedi"
      error
      action={
        <Retry
          onClick={() => {
            void issueQuery.refetch();
          }}
        />
      }
    >
      Bağlantınızı kontrol edip yeniden deneyin.
    </Notice>
  );
}
