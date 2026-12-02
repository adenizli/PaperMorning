import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { AppRouter } from './app/router';
import './styles/base.css';
import './styles/auth.css';
import './styles/layout.css';
import './styles/reader.css';
import './styles/preferences.css';

const sessionClient = new QueryClient({
  defaultOptions: {
    queries: { networkMode: 'always' },
    mutations: { networkMode: 'always' },
  },
});
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={sessionClient}>
    <AppRouter />
  </QueryClientProvider>,
);
