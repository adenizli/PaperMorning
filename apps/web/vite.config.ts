import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { loadEnv, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

function privateRehearsal(api: string, owner: string): Plugin {
  return {
    name: 'papermorning-private-rehearsal',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (request.url !== '/api/presentation/rehearsal' || request.method !== 'GET') {
          next();
          return;
        }
        const finish = (status: number) => {
          response.statusCode = status;
          response.setHeader('Cache-Control', 'private, no-store');
          response.end();
        };
        if (
          !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '')
        ) {
          finish(404);
          return;
        }
        const cookie = request.headers.cookie;
        if (!cookie) {
          finish(401);
          return;
        }
        try {
          const signedIn = await fetch(new URL('/api/me', api), {
            headers: { cookie },
            redirect: 'error',
            signal: AbortSignal.timeout(4000),
          });
          if (signedIn.status === 401) {
            finish(401);
            return;
          }
          if (!signedIn.ok) {
            finish(502);
            return;
          }
          const reader = (await signedIn.json()) as { username?: string };
          finish(reader.username === owner ? 204 : 404);
        } catch {
          finish(502);
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL('../..', import.meta.url)), 'PAPERMORNING_');
  const api = process.env.PAPERMORNING_API || env.PAPERMORNING_API || 'http://127.0.0.1:3000';
  const owner = (process.env.PAPERMORNING_STUDIO_USERNAME || env.PAPERMORNING_STUDIO_USERNAME)
    ?.trim()
    .toLowerCase();
  const proxy = {
    '^/api(?:/|$)': {
      target: api,
      changeOrigin: false,
    },
  };
  return {
    plugins: [react(), ...(owner ? [privateRehearsal(api, owner)] : [])],
    server: { proxy },
    preview: { proxy },
    test: { environment: 'jsdom', include: ['tests/unit/**/*.test.{ts,tsx}'] },
  };
});
