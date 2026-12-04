FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /srv/pglite
COPY package.json package-lock.json ./
# This application uses core PostgreSQL only. The socket package also lists every optional SQL extension as a peer.
RUN npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund \
    && install -d -m 0700 -o node -g node /var/lib/pglite
USER node
# The named volume has a single owner, even if a second container starts.
ENTRYPOINT ["flock", "--nonblock", "--no-fork", "/var/lib/pglite/owner.lock", "./node_modules/.bin/pglite-server"]
CMD ["--db=/var/lib/pglite/data", "--host=0.0.0.0", "--port=5432", "--max-connections=64"]
