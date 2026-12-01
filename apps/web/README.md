# @papermorning/web

React + Vite + TypeScript client. It reaches the server only through the generated
`@papermorning/api-client` (same-origin `/api`, HttpOnly session cookie) and never imports
server code. `npm run web:dev` proxies `/api` to the local server (`PAPERMORNING_API`, default
`http://127.0.0.1:3000`); `npm run web:build` writes `apps/web/dist`. The approved design
reference is `docs/frontend-reference/`.
