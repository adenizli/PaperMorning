import { createBrowserRouter, Outlet, RouterProvider } from 'react-router-dom';
import { Missing, Notice, Retry } from '../components/editorial';
import { AuthPage } from '../features/auth/auth-page';
import { RequireSession, SessionGate, SessionProvider } from '../features/auth/session';
import { IssueCoverPage } from '../features/issues/issue-cover';
import { ReaderLayout } from './reader-layout';
import { RouteEffects } from './route-effects';

function Root() {
  return (
    <SessionProvider>
      <RouteEffects />
      <Outlet />
    </SessionProvider>
  );
}

function RouterError() {
  return (
    <main className="shell" id="icerik" tabIndex={-1}>
      <Notice
        title="Sayfa açılırken sorun oluştu"
        error
        action={<Retry onClick={() => window.location.reload()} />}
      >
        Bu sayfayı yeniden yükleyin.
      </Notice>
    </main>
  );
}

const router = createBrowserRouter([
  {
    element: <Root />,
    errorElement: <RouterError />,
    hydrateFallbackElement: (
      <main className="shell">
        <Notice title="Sayfa yükleniyor" pending />
      </main>
    ),
    children: [
      {
        element: <SessionGate />,
        children: [
          { path: '/login', element: <AuthPage mode="login" /> },
          { path: '/register', element: <AuthPage mode="register" /> },
          {
            element: <RequireSession />,
            children: [
              {
                path: '/sunum/akis',
                lazy: async () => ({
                  Component: (await import('../features/studio/studio-page')).StudioPage,
                }),
              },
              {
                element: <ReaderLayout />,
                children: [
                  { index: true, element: <IssueCoverPage home /> },
                  {
                    path: '/archive',
                    lazy: async () => ({
                      Component: (await import('../features/archive/archive-page')).ArchivePage,
                    }),
                  },
                  { path: '/issues/:issueId', element: <IssueCoverPage /> },
                  {
                    path: '/issues/:issueId/articles/:articleKey',
                    lazy: async () => ({
                      Component: (await import('../features/articles/article-page')).ArticlePage,
                    }),
                  },
                  {
                    path: '/issues/:issueId/outlook',
                    lazy: async () => ({
                      Component: (await import('../features/outlook/outlook-page')).OutlookPage,
                    }),
                  },
                  {
                    path: '/settings',
                    lazy: async () => ({
                      Component: (await import('../features/preferences/preferences-page'))
                        .PreferencesPage,
                    }),
                  },
                  { path: '*', element: <Missing /> },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}
