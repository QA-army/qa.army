#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
set -euo pipefail
proof="${1:?receiver proof directory}"
runtime_dir="$(mktemp -d "$RUNNER_TEMP/agent-overlay.XXXXXXXX")"
export QA_ARMY_PR_CONTEXT_DIR="$runtime_dir/contexts"
mkdir -m 700 "$QA_ARMY_PR_CONTEXT_DIR"
QA_ARMY_PR_UID="$(id -u)"
QA_ARMY_PR_GID="$(id -g)"
export QA_ARMY_PR_UID QA_ARMY_PR_GID
QA_ARMY_PR_LOOPBACK_PROXY_IP="$(docker inspect "$(docker compose ps -q api)" --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}')"
export QA_ARMY_PR_LOOPBACK_PROXY_IP
docker compose -f compose.yaml -f compose.pr-agent.yaml up --no-build --pull never -d --wait api
api_id="$(docker compose ps -q api)"
docker inspect --format '{{json .Mounts}}' "$api_id" | jq -e --arg from "$QA_ARMY_PR_CONTEXT_DIR" 'any(.[]; .Source==$from and .Destination=="/var/lib/qa-army/pr-context" and .RW==false)' >/dev/null
export QA_ARMY_PR_JOB="$runtime_dir/job.json"
app="$runtime_dir/catalog"
git init -q "$app"
git -C "$app" config user.name 'QA.army Engineering'
git -C "$app" config user.email engineering@qa.army
git -C "$app" commit -q --allow-empty -m 'Initialize catalog'
base="$(git -C "$app" rev-parse HEAD)"
cp docs/quickstart/sample-app/index.html "$app/index.html"
git -C "$app" add index.html
git -C "$app" commit -q -m 'Serve the release checklist'
head="$(git -C "$app" rev-parse HEAD)"
git -C "$app" diff --binary "$base" "$head" > "$runtime_dir/change.patch"
artifact="$(sha256sum "$app/index.html" | cut -d' ' -f1)"
curl --fail --silent --show-error http://127.0.0.1:4301/ -o "$runtime_dir/served.html"
cmp "$app/index.html" "$runtime_dir/served.html"
jq -n --arg sha "$head" --arg digest "$artifact" --arg diff "$(sha256sum "$runtime_dir/change.patch" | cut -d' ' -f1)" '{revision:$sha,artifactDigest:$digest,diffDigest:$diff,previewUrl:"http://127.0.0.1:8081/"}' > "$runtime_dir/build.json"
echo '{"workspaceId":"local","projectId":"sample-app","rules":[{"paths":["index.html"],"tests":[{"id":"release-checklist","revision":1}],"memory":[{"id":"release-vocabulary","revision":1}]}]}' > "$runtime_dir/coverage.json"
jq -n --arg repo "$app" --arg base "$base" --arg dir "$runtime_dir" --arg ctx "$QA_ARMY_PR_CONTEXT_DIR" '{pr:"catalog#1",repository:$repo,baseRevision:$base,candidate:($dir+"/build.json"),coverage:($dir+"/coverage.json"),contextDirectory:$ctx}' > "$QA_ARMY_PR_JOB"
node "${QA_ARMY_HARNESS:?}/verify-agent-overlay.mjs" "$runtime_dir" "$proof"
