# syntax=docker/dockerfile:1.7
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 QA.army
#
# Targets:
#   runtime  API and worker (Node 24, pinned Chromium headless shell and replay encoder)
#   ui       Static web UI behind nginx, proxying /v1 to the API, plus the quickstart sample app
#   pr-check-worker  The PR check worker (packages/workflow/src/pr-check-worker.ts): the reference runs and
#            device workers with the Web lane (e2e/web, Chromium headless shell). HOSTED=1 takes every port
#            from QA_ARMY_PORTS_MODULE (see the worker's header for the env contract)

ARG NODE_IMAGE=node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
ARG NGINX_IMAGE=nginx:1.30.0-alpine@sha256:0272e4604ed93c1792f03695a033a6e8546840f86e0de20a884bb17d2c924883

FROM ${NODE_IMAGE} AS manifests
WORKDIR /srv/qa-army
COPY package.json package-lock.json LICENSE ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/ui/package.json apps/ui/
COPY packages/contracts/package.json packages/contracts/
COPY packages/platform-contracts/package.json packages/platform-contracts/
COPY packages/receipt/package.json packages/receipt/
COPY packages/runner/package.json packages/runner/
COPY packages/workflow/package.json packages/workflow/

FROM manifests AS runtime-deps
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --omit=dev --no-audit --no-fund

FROM manifests AS packages-build
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --no-audit --no-fund
COPY packages/platform-contracts ./packages/platform-contracts
COPY packages/runner ./packages/runner
COPY packages/workflow ./packages/workflow
RUN npm run build:packages

FROM runtime-deps AS runtime
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/opt/qa-army/browsers \
    QA_ARMY_RUNNER_SCRATCH_ROOT=/var/lib/qa-army/scratch
# Install the Chromium build, Arabic/CJK/emoji system fonts, and replay encoder that the pinned Playwright expects.
RUN ./node_modules/.bin/playwright install --with-deps --only-shell chromium \
    && ./node_modules/.bin/playwright install ffmpeg \
    && apt-get update \
    && apt-get install -y --no-install-recommends fontconfig fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji \
    && fc-cache -f \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o node -g node /var/lib/qa-army/scratch
COPY packages ./packages
COPY --from=packages-build /srv/qa-army/packages/platform-contracts/dist ./packages/platform-contracts/dist
COPY --from=packages-build /srv/qa-army/packages/workflow/dist ./packages/workflow/dist
COPY apps/api ./apps/api
COPY apps/worker ./apps/worker
COPY docker/loopback-forward.mjs docker/worker-entrypoint.sh ./docker/
ARG QA_ARMY_REVISION=unknown
LABEL org.opencontainers.image.title="QA.army runtime" \
      org.opencontainers.image.source="https://github.com/QA-army/qa.army" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.revision="${QA_ARMY_REVISION}"
USER node
EXPOSE 4400
CMD ["npm", "start", "--workspace", "@qa-army/api"]

FROM manifests AS pr-check-worker
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/qa-army/browsers \
    QA_ARMY_WORK_DIR=/var/lib/qa-army/work
# The worker runs its TypeScript sources with Node's type stripping and bundles workflows at start
# (or loads QA_ARMY_WORKFLOW_BUNDLE), so it needs the workspace's full install, Temporal worker included.
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --no-audit --no-fund
# The Web lane's e2e project is standalone (its own lockfile), with the Chromium build and replay
# encoder its pinned Playwright expects.
COPY packages/workflow/e2e/web/package.json packages/workflow/e2e/web/package-lock.json ./packages/workflow/e2e/web/
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    cd packages/workflow/e2e/web && npm ci --no-audit --no-fund \
    && ./node_modules/.bin/playwright-core install --with-deps --only-shell chromium \
    && ./node_modules/.bin/playwright-core install ffmpeg \
    && apt-get update \
    && apt-get install -y --no-install-recommends fontconfig fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji \
    && fc-cache -f \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o node -g node /var/lib/qa-army/work
COPY packages ./packages
ARG QA_ARMY_REVISION=unknown
LABEL org.opencontainers.image.title="QA.army PR check worker" \
      org.opencontainers.image.source="https://github.com/QA-army/qa.army" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.revision="${QA_ARMY_REVISION}"
USER node
CMD ["node", "packages/workflow/src/pr-check-worker.ts"]

FROM manifests AS ui-build
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --no-audit --no-fund
COPY packages/contracts ./packages/contracts
COPY packages/platform-contracts ./packages/platform-contracts
COPY --from=packages-build /srv/qa-army/packages/platform-contracts/dist ./packages/platform-contracts/dist
COPY apps/ui ./apps/ui
RUN npm run build --workspace @qa-army/ui

FROM ${NGINX_IMAGE} AS ui
COPY <<'EOF' /etc/nginx/conf.d/default.conf
# QA.army web UI. Same-origin /v1 is proxied to the API service.
server {
  listen 8080;
  server_name _;
  root /usr/share/nginx/qa-army;
  absolute_redirect off;
  client_max_body_size 1m;
  resolver 127.0.0.11 valid=10s ipv6=off;
  set $qa_army_api http://api:4400;

  location /v1/ {
    proxy_pass $qa_army_api;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_read_timeout 1h;
  }
  location /assets/ {
    add_header Cache-Control "public, max-age=31536000, immutable";
    try_files $uri =404;
  }
  location / {
    add_header Cache-Control "no-store";
    try_files $uri /index.html;
  }
}

# Quickstart sample app: a static page for the first Run.
# The worker relays its own http://127.0.0.1:8081/ here (see QA_ARMY_LOOPBACK_FORWARDS).
server {
  listen 8081;
  server_name _;
  root /usr/share/nginx/sample-app;
  absolute_redirect off;
  location / {
    add_header Cache-Control "no-store";
    try_files $uri $uri/index.html =404;
  }
}
EOF
COPY --from=ui-build /srv/qa-army/apps/ui/dist /usr/share/nginx/qa-army
COPY docs/quickstart/sample-app /usr/share/nginx/sample-app
COPY LICENSE /usr/share/nginx/qa-army/LICENSE
COPY packages/receipt/LICENSE /usr/share/nginx/qa-army/LICENSE-MIT
ARG QA_ARMY_REVISION=unknown
LABEL org.opencontainers.image.title="QA.army web UI" \
      org.opencontainers.image.source="https://github.com/QA-army/qa.army" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.revision="${QA_ARMY_REVISION}"
EXPOSE 8080 8081
