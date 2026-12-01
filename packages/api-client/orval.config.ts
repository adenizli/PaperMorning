import { defineConfig } from 'orval';

/**
 * The only input is the committed contract (contracts/openapi.json, generated from the server).
 * Output in src/generated is replaced on every run and never edited by hand; requests go through
 * the hand-written mutator in src/http.ts (same-origin /api, session cookie).
 */
export default defineConfig({
  papermorning: {
    input: { target: '../../contracts/openapi.json' },
    output: {
      mode: 'tags-split',
      target: 'src/generated/endpoints',
      schemas: 'src/generated/model',
      client: 'react-query',
      httpClient: 'fetch',
      clean: true,
      override: {
        mutator: { path: 'src/http.ts', name: 'apiFetch' },
        // Functions resolve to the response body; non-2xx responses throw ApiError (src/http.ts).
        fetch: { includeHttpResponseReturnType: false },
        query: { signal: true },
      },
    },
  },
});
