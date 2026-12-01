#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
set -euo pipefail
# Run inside the extracted, hash-verified public bundle on a fresh, ordinary Linux host of the bundle's architecture (QA_ARMY_ARCH, default amd64).
root="$PWD"
proof="${1:?absolute path to an empty proof directory}"
[[ "$proof" = /* ]]
mkdir -p "$proof"
[[ -z "$(ls -A "$proof")" ]]
python3 load-offline.py
CANDIDATE_SHA="$(jq -er .source_revision runtime-manifest.json)"
export CANDIDATE_SHA
export QA_ARMY_REVISION="$CANDIDATE_SHA" QA_ARMY_PROJECT=qa-offline-qualification
export QA_ARMY_IMAGE_TAG="${CANDIDATE_SHA:0:12}" QA_ARMY_WORKSPACE_ID=local
export COMPOSE_FILE="$root/candidate/compose.yaml:$root/compose.offline.json"
export COMPOSE_PROJECT_NAME="$QA_ARMY_PROJECT"
runtime="$(jq -er '.services.api as $id | .images[$id].transport_tag' runtime-manifest.json)"
cleanup() { docker compose down -v --remove-orphans; }
trap cleanup EXIT
docker compose up --detach --no-build --pull never --wait
docker compose ps --all > "$proof/services.txt"
digest="$(sha256sum "$root/candidate/docs/quickstart/sample-app/index.html" | cut -d' ' -f1)"
user="$(id -u):$(id -g)"
docker run --pull never --rm --network host --user "$user" -v "$root/candidate:/candidate:ro" -v "$proof:/proof" -e CANDIDATE_SHA -e CANDIDATE_DIGEST="$digest" -e QA_ARMY_OUT=/proof/run "$runtime" node /candidate/docs/quickstart/first-run.mjs
verify_stage() {
  local stage="$1"
  docker run --pull never --rm --network host --user "$user" -v "$root:/acceptance:ro" -v "$proof:/proof" "$runtime" node /acceptance/browser.mjs "$stage"
  docker run --pull never --rm --network none -v "$proof:/proof:ro" "$runtime" node packages/receipt/cli.js --receipt /proof/run/receipt.json --evidence /proof/run/evidence --revision "$CANDIDATE_SHA" --artifact-digest "$digest" > "$proof/$stage-offline.json"
}
verify_stage before-restart
docker compose restart
docker compose up --detach --no-build --pull never --wait
verify_stage after-restart
cmp "$proof/before-restart-offline.json" "$proof/after-restart-offline.json"

# Change one screenshot byte in a copy and require a specific integrity rejection.
cp -R "$proof/run/evidence" "$proof/tampered"
python3 - "$proof/tampered/step-1-screenshot.png" <<'PYTAMPER'
from pathlib import Path
import sys
image = Path(sys.argv[1])
data = bytearray(image.read_bytes())
data[-1] ^= 1
image.write_bytes(data)
PYTAMPER
if docker run --pull never --rm --network none -v "$proof:/proof:ro" "$runtime" node packages/receipt/cli.js --receipt /proof/run/receipt.json --evidence /proof/tampered --revision "$CANDIDATE_SHA" --artifact-digest "$digest" > "$proof/tamper.txt" 2>&1; then
  echo "Verifier accepted changed screenshot" >&2
  exit 1
fi
grep -Fx 'Hash or size mismatch for step-1-screenshot.png' "$proof/tamper.txt"
