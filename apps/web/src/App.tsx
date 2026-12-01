import { ApiError, useGetHealth, useGetMe } from '@papermorning/api-client';

/**
 * Placeholder shell for the upcoming UI (docs/frontend-reference holds the approved design).
 * It shows the wiring only: generated hooks, same-origin /api, session cookie.
 */
export function App() {
  const health = useGetHealth();
  const me = useGetMe({ query: { retry: false } });
  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  return (
    <main>
      <h1>PaperMorning</h1>
      <p>
        Sunucu:{' '}
        {health.isPending ? '…' : health.data?.status === 'ok' ? 'çalışıyor' : 'erişilemiyor'}
      </p>
      <p>{me.data ? `Okur: ${me.data.username}` : signedOut ? 'Giriş yapılmadı' : '…'}</p>
    </main>
  );
}
