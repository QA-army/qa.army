#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
set -euo pipefail
export QA_ARMY_PROJECT=qa-public-qualification
export QA_ARMY_IMAGE_TAG="${CANDIDATE_SHA:0:12}"
export QA_ARMY_REVISION="$CANDIDATE_SHA"
proof="$GITHUB_WORKSPACE/proof"
harness="$GITHUB_WORKSPACE/acceptance/.github/qualification"
mkdir -p "$proof"
trap 'docker compose down -v --remove-orphans' EXIT

docker compose config --quiet
docker compose up --detach --build --wait
docker compose ps --all > "$proof/services.txt"
for image in qa-army-runtime qa-army-ui; do
  revision=$(docker image inspect "$image:$QA_ARMY_IMAGE_TAG" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
  test "$revision" = "$CANDIDATE_SHA"
  docker image inspect "$image:$QA_ARMY_IMAGE_TAG" --format '{{.Id}} {{.Os}}/{{.Architecture}} {{json .RepoTags}}' >> "$proof/images.txt"
done
sample_digest=$(sha256sum docs/quickstart/sample-app/index.html | cut -d' ' -f1)
image="qa-army-runtime:$QA_ARMY_IMAGE_TAG"
user="$(id -u):$(id -g)"
docker run --rm --network host --user "$user" -v "$PWD:/candidate:ro" -v "$proof:/proof" -e CANDIDATE_SHA -e CANDIDATE_DIGEST="$sample_digest" -e QA_ARMY_OUT=/proof/run "$image" node /candidate/docs/quickstart/first-run.mjs
verify_receipt() {
  docker run --rm --network none -v "$proof:/proof:ro" "$image" node packages/receipt/cli.js --receipt /proof/run/receipt.json --evidence /proof/run/evidence --revision "$CANDIDATE_SHA" --artifact-digest "$1"
}
verify_browser() {
  docker run --rm --network host --user "$user" -v "$harness:/acceptance:ro" -v "$proof:/proof" "$image" node /acceptance/browser.mjs "$1"
}
verify_receipt "$sample_digest" | tee "$proof/offline.json"
if verify_receipt "$(printf '%064d' 0)"; then exit 1; fi
verify_browser before-restart

docker compose restart
docker compose up --detach --wait
verify_browser after-restart
verify_receipt "$sample_digest" | tee "$proof/offline-after.json"
cmp "$proof/offline.json" "$proof/offline-after.json"
