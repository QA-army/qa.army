#!/usr/bin/env bash
# Run on a Docker host with a clean checkout. Reuse the repository's real UI and offline receipt checks.
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
[[ -z "$(git status --porcelain --untracked-files=normal)" ]] || { echo 'Use a clean candidate checkout.' >&2; exit 1; }
proof_dir=${1:?Pass an empty absolute directory for the screenshots, replay and receipts.}
[[ "$proof_dir" = /* ]]
mkdir -p "$proof_dir"
[[ -z "$(ls -A "$proof_dir")" ]]
CANDIDATE_SHA="$(git rev-parse HEAD)"
QA_ARMY_PROJECT="qa-pglite-$(python3 -c 'from uuid import uuid4; print(uuid4().hex)')"
export CANDIDATE_SHA QA_ARMY_PROJECT
export COMPOSE_PROJECT_NAME="$QA_ARMY_PROJECT"
export COMPOSE_DISABLE_ENV_FILE=1
export QA_ARMY_REVISION="$CANDIDATE_SHA" QA_ARMY_IMAGE_TAG="$QA_ARMY_PROJECT" QA_ARMY_WORKSPACE_ID=local
export QA_ARMY_API_PORT=0 QA_ARMY_UI_PORT=0 QA_ARMY_TEMPORAL_UI_PORT=0 QA_ARMY_SAMPLE_PORT=0
export COMPOSE_FILE="$PWD/compose.yaml:$PWD/infra/local-pglite/compose.yaml"
# Docker's embedded DNS still resolves service aliases. Upstream DNS and the external route are disabled.
docker compose config --format json | python3 -c '
import json, sys
services = json.load(sys.stdin)["services"]
json.dump({"services": {name: {"dns": ["127.0.0.1"]} for name in services},
           "networks": {"default": {"internal": True}}}, sys.stdout)
' > "$proof_dir/isolated.json"
export COMPOSE_FILE="$COMPOSE_FILE:$proof_dir/isolated.json"
cleanup() {
  docker compose down --volumes --remove-orphans
  for repository in qa-army-runtime qa-army-ui qa-army-pglite; do
    if docker image inspect "$repository:$QA_ARMY_IMAGE_TAG" >/dev/null 2>&1; then
      docker image rm "$repository:$QA_ARMY_IMAGE_TAG" >/dev/null
    fi
  done
}
trap cleanup EXIT
docker compose up --detach --build --wait
docker compose ps --all > "$proof_dir/services.txt"

# Every running service must have only private networks and no forwarding DNS resolver.
for id in $(docker compose ps -q); do
  [[ "$(docker inspect "$id" --format '{{json .HostConfig.Dns}}')" = '["127.0.0.1"]' ]]
  for net in $(docker inspect "$id" --format '{{range .NetworkSettings.Networks}}{{println .NetworkID}}{{end}}'); do
    [[ "$(docker network inspect "$net" --format '{{.Internal}}')" = true ]]
  done
done
# Query through each service's own configured connection before admitting the Run.
for service in api worker; do
  docker compose exec -T "$service" node --input-type=module -e '
    import pg from "pg";
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      const {rows: [{build}]} = await client.query("SELECT version() AS build");
      if (!build.includes("(PGlite 0.6.1)") || !build.includes("wasm32-")) {
        throw new Error("Expected a PGlite 0.6.1 application store");
      }
      console.log(build);
    } finally { await client.end(); }
  ' > "$proof_dir/$service-database.txt"
done
image="qa-army-runtime:$QA_ARMY_IMAGE_TAG"
user="$(id -u):$(id -g)"
client() {
  docker run --rm --pull never --network "container:$(docker compose ps -q ui)" --user "$user" \
    -v "$PWD/docs/quickstart:/quickstart:ro" -v "$PWD/.github/qualification/browser.mjs:/check.mjs:ro" \
    -v "$proof_dir:/proof" -e CANDIDATE_SHA -e QA_ARMY_API=http://127.0.0.1:8080 -e QA_ARMY_UI=http://127.0.0.1:8080 \
    -e QA_ARMY_SAMPLE_URL=http://127.0.0.1:8081/ -e QA_ARMY_OUT=/proof/run "$image" node "$@"
}
client /quickstart/first-run.mjs
digest="$(python3 -c 'import hashlib, pathlib; print(hashlib.sha256(pathlib.Path("docs/quickstart/sample-app/index.html").read_bytes()).hexdigest())')"
verify_run() {
  client /check.mjs "$1"
  docker run --rm --pull never --network none -v "$proof_dir:/proof:ro" "$image" node packages/receipt/cli.js \
    --receipt /proof/run/receipt.json --evidence /proof/run/evidence --revision "$CANDIDATE_SHA" \
    --artifact-digest "$digest" > "$proof_dir/$1-offline.json"
}
verify_run before-restart
docker compose restart
docker compose up --detach --no-build --pull never --wait
verify_run after-restart
cmp "$proof_dir/before-restart-offline.json" "$proof_dir/after-restart-offline.json"
