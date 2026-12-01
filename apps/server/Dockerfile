# PaperMorning server image: NestJS + headless Chromium for PDF rendering.
# Build context: the repository root (npm workspaces; one package-lock.json). The runtime layout is
# unchanged from the single-package repository: /app/dist, /app/node_modules, /app/package.json,
# so `node dist/bootstrap/cli.js ...` and the startup command below keep working.
FROM node:22-bookworm-slim AS build
WORKDIR /repo
# Every workspace manifest, so `npm ci` can verify the single lockfile; only the server's
# dependencies are installed.
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/api-client/package.json packages/api-client/
RUN npm ci --workspace @papermorning/server --include-workspace-root=false
COPY apps/server/tsconfig.json apps/server/tsconfig.build.json apps/server/
COPY apps/server/src apps/server/src
RUN npm run build --workspace @papermorning/server

# Production dependencies of the server only.
FROM node:22-bookworm-slim AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/api-client/package.json packages/api-client/
RUN npm ci --omit=dev --workspace @papermorning/server --include-workspace-root=false \
 && mkdir -p apps/server/node_modules

FROM node:22-bookworm-slim
# PAPERMORNING_RUNTIME=container makes PDF_CHROMIUM_SANDBOX=auto (the default) resolve to "off"
# and makes an explicit PDF_CHROMIUM_SANDBOX=true a startup error instead of a render failure.
ENV NODE_ENV=production \
    PAPERMORNING_RUNTIME=container \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    DATA_DIR=/data \
    PORT=3000 \
    HOME=/tmp \
    XDG_CACHE_HOME=/tmp/.cache \
    XDG_CONFIG_HOME=/tmp/.config
WORKDIR /app
COPY --from=deps /repo/node_modules ./node_modules
# Versions npm could not hoist for the server (normally none) take precedence, as in Node resolution.
COPY --from=deps /repo/apps/server/node_modules ./node_modules
COPY --from=build /repo/apps/server/dist ./dist
COPY apps/server/package.json ./
# Chromium headless shell + required system libraries (Playwright-managed), and fonts with full
# Turkish/Unicode coverage. Fonts are installed from Debian packages, not vendored in the repo.
RUN node node_modules/playwright/cli.js install --with-deps --only-shell chromium \
 && apt-get update \
 && apt-get install -y --no-install-recommends fonts-dejavu-core fonts-noto-core \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
VOLUME ["/data"]
# Apply pending migrations explicitly, then start (schema sync is always off). Runs node directly
# (no npm), so the root filesystem can be mounted read-only; HOME/XDG point at the /tmp tmpfs.
CMD ["sh", "-c", "node node_modules/typeorm/cli.js migration:run -d dist/service/persistence/data-source.js && exec node dist/main.js"]
