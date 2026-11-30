#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Exercise a customer install without rebuilding the qualified source or images.
set -euo pipefail
root="$PWD"
repo="$GITHUB_WORKSPACE/product"
proof="$GITHUB_WORKSPACE/proof"
job="$RUNNER_TEMP/agent-job"
helper="$GITHUB_WORKSPACE/helper/.github/qualification"
umask 022
mkdir -p "$proof" "$job/contexts" "$job/git/bin" "$job/git/lib" "$job/git/native"
chmod 700 "$job/contexts"

python3 load-offline.py
test "$(jq -r .source_revision runtime-manifest.json)" = "$CANDIDATE_SHA"
test "$(git -C "$repo" rev-parse HEAD)" = "$CANDIDATE_SHA"
diff -qr --exclude=.git "$root/candidate" "$repo"
git -C "$repo" diff --binary --no-ext-diff --no-textconv "$BASE_SHA" "$CANDIDATE_SHA" -- > "$job/change.patch"
cp "$job/change.patch" "$proof/"
export QA_ARMY_WORKSPACE_ID=local QA_ARMY_REVISION="$CANDIDATE_SHA"
QA_ARMY_PR_UID="$(id -u)"
QA_ARMY_PR_GID="$(id -g)"
export QA_ARMY_PR_UID QA_ARMY_PR_GID QA_ARMY_PR_CONTEXT_DIR="$job/contexts"
export QA_ARMY_LOOPBACK_FORWARDS="8080=ui:8080"
export COMPOSE_PROJECT_NAME=installed-agent
jq '{services:(.services|with_entries(.value={dns:["127.0.0.1"]})),networks:{default:{internal:true}}}' compose.offline.json > isolated-network.json
export COMPOSE_FILE="$root/candidate/compose.yaml:$root/compose.offline.json:$root/isolated-network.json:$root/candidate/compose.pr-agent.yaml"
trap 'docker compose down -v --remove-orphans' EXIT
docker compose up --pull never --no-build -d --wait
ui="$(docker compose ps -q ui)"
QA_ARMY_PR_LOOPBACK_PROXY_IP="$(docker inspect "$ui" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')"
export QA_ARMY_PR_LOOPBACK_PROXY_IP
docker compose up --no-deps --pull never --no-build -d --wait api
runtime="$(jq -er '.services.api as $id | .images[$id].transport_tag' runtime-manifest.json)"
test "$(docker network inspect "${COMPOSE_PROJECT_NAME}_default" --format '{{.Internal}}')" = true
docker inspect "$(docker compose ps -q api)" | jq -e --arg ctx "$job/contexts" '.[0].Mounts|any(.Source==$ctx and .Destination=="/var/lib/qa-army/pr-context" and .RW==false)' >/dev/null
for service in ui worker api; do
  id="$(docker compose ps -q "$service")"
  test "$(docker inspect "$id" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$CANDIDATE_SHA"
  test "$(docker inspect "$id" --format '{{len .NetworkSettings.Networks}}')" = 1
done
docker compose exec -T worker sh -ec 'if command -v hermes; then exit 1; fi; test ! -d "$HOME/.hermes"'
docker compose exec -T worker node -e 'const env=process.env; if (Object.keys(env).some(k=>/^(QA_ARMY_(?:TOKEN|API_KEY)|AWS_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN)|OPENAI_API_KEY|ANTHROPIC_API_KEY)$/.test(k) && env[k])) process.exit(1)'
docker compose ps --all > "$proof/services.txt"
for id in "$ui" "$(docker compose ps -q worker)"; do
  docker exec "$id" cat /proc/net/route | awk 'NR>1 { print $2; if ($2=="00000000") exit 1 }' >> "$proof/internal-routes.txt"
  docker exec "$id" cat /proc/net/ipv6_route | awk '$1~/^0+$/ && $2=="00" && $NF!="lo"{exit 1}'
done
docker cp "$ui:/usr/share/nginx/qa-army" "$job/installed-ui"
(
  cd "$job/installed-ui"
  find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum
) > "$proof/ui-files.sha256"
while read -r expected path; do
  served="$(docker exec "$ui" wget -qO- "http://127.0.0.1:8080/${path#./}" | sha256sum | cut -d' ' -f1)"
  test "$expected" = "$served"
done < "$proof/ui-files.sha256"
artifact="$(sha256sum "$proof/ui-files.sha256" | cut -d' ' -f1)"
jq -n --arg sha "$CANDIDATE_SHA" --arg digest "$artifact" --arg diff "$(sha256sum "$job/change.patch" | cut -d' ' -f1)" '{revision:$sha,artifactDigest:$digest,diffDigest:$diff,previewUrl:"http://127.0.0.1:8080/"}' > "$job/build.json"
jq -n --arg base "$BASE_SHA" '{pr:"QA-army/qa.army#7",repository:"/repo",baseRevision:$base,candidate:"/job/build.json",coverage:"/job/coverage.json",contextDirectory:"/job/contexts"}' > "$job/job.json"
cp "$job/build.json" "$job/job.json" "$proof/"

# A developer supplies Git with their coding agent. Stage that read-only executable
# and its linked libraries for the client without downloading another image or package.
gitbin="$(command -v git)"
cp "$gitbin" "$job/git/native/git"
ldd "$gitbin" | awk '/=> \// {print $3} /^\s*\// {print $1}' | while read -r lib; do cp -L "$lib" "$job/git/lib/"; done
cp -L /lib64/ld-linux-x86-64.so.2 "$job/git/lib/"
cat > "$job/git/bin/git" <<'GIT'
#!/bin/sh
exec /tools/lib/ld-linux-x86-64.so.2 --library-path /tools/lib /tools/native/git "$@"
GIT
chmod +x "$job/git/bin/git"
agent_client() {
  docker run --rm --pull never --network "container:$ui" --user "$QA_ARMY_PR_UID:$QA_ARMY_PR_GID" \
  -v "$root/candidate/apps/cli:/srv/qa-army/apps/cli:ro" -v "$repo:/repo:ro" -v "$job/git:/tools:ro" \
  -v "$job:/job" -v "$proof:/proof" -v "$helper/product-diff.mjs:/qualification/product-diff.mjs:ro" \
  -e HOME=/job -e PATH=/tools/bin:/usr/local/bin:/usr/bin:/bin -e CANDIDATE_SHA -e BASE_SHA \
  -e QA_ARMY_API=http://127.0.0.1:8080 -e QA_ARMY_PR_JOB=/job/job.json \
  "$runtime" node /qualification/product-diff.mjs "$@"
}
agent_client
docker compose restart api worker
docker compose up --no-deps --no-build --pull never -d --wait api worker
agent_client --readback

cp "$job/coverage.json" "$proof/"
mapfile -t receipts < <(find "$proof" -mindepth 2 -maxdepth 2 -name receipt.json | sort)
test "${#receipts[@]}" -eq 2
for receipt in "${receipts[@]}"; do
  path="${receipt#"$proof/"}"
  dir="${path%/receipt.json}"
  docker run --rm --pull never --network none --user "$QA_ARMY_PR_UID:$QA_ARMY_PR_GID" -v "$proof:/proof:ro" "$runtime" node packages/receipt/cli.js \
    --receipt "/proof/$path" --evidence "/proof/$dir/evidence" --revision "$CANDIDATE_SHA" --artifact-digest "$artifact" > "$proof/$dir/offline.json"
  jq -e '.integrity=="verified" and .artifacts==4' "$proof/$dir/offline.json" >/dev/null
done
