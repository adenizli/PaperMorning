import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * The app calls the API same-origin (`/api/...`, session cookie). In development the Vite server
 * proxies /api to the local NestJS server, so the browser still sees one origin.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { '/api': { target: process.env.PAPERMORNING_API ?? 'http://127.0.0.1:3000' } },
  },
});
