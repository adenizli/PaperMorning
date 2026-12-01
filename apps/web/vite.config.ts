import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL('../..', import.meta.url)), 'PAPERMORNING_');
  const proxy = {
    '^/api(?:/|$)': {
      target: process.env.PAPERMORNING_API || env.PAPERMORNING_API || 'http://127.0.0.1:3000',
      changeOrigin: false,
    },
  };
  return {
    plugins: [react()],
    server: { proxy },
    preview: { proxy },
    test: { environment: 'jsdom', include: ['tests/unit/**/*.test.{ts,tsx}'] },
  };
});
