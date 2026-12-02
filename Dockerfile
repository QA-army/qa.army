# syntax=docker/dockerfile:1.7
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
#
# Targets:
#   runtime  API and worker (Node 24, pinned Chromium headless shell and replay encoder)
#   ui       Static web UI behind nginx, proxying /v1 to the API, plus the quickstart sample app

ARG NODE_IMAGE=node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
ARG NGINX_IMAGE=nginx:1.30.0-alpine@sha256:0272e4604ed93c1792f03695a033a6e8546840f86e0de20a884bb17d2c924883

FROM ${NODE_IMAGE} AS manifests
WORKDIR /srv/qa-army
COPY package.json package-lock.json ./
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
COPY packages/workflow ./packages/workflow
RUN npm run build:packages

FROM runtime-deps AS runtime
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/opt/qa-army/browsers \
    QA_ARMY_RUNNER_SCRATCH_ROOT=/var/lib/qa-army/scratch
# Install the Chromium build and replay encoder that the pinned Playwright expects.
RUN ./node_modules/.bin/playwright install --with-deps --only-shell chromium \
    && ./node_modules/.bin/playwright install ffmpeg \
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
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.revision="${QA_ARMY_REVISION}"
USER node
EXPOSE 4400
CMD ["npm", "start", "--workspace", "@qa-army/api"]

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
ARG QA_ARMY_REVISION=unknown
LABEL org.opencontainers.image.title="QA.army web UI" \
      org.opencontainers.image.source="https://github.com/QA-army/qa.army" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.revision="${QA_ARMY_REVISION}"
EXPOSE 8080 8081
