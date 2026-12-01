#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
#
# The self-host acceptance journey from docs/verification.md, run in a fresh public clone of
# the exact candidate commit after `npm ci`:
#   compose up --build --wait → first Run through the public API → offline receipt (pass, wrong
#   digest, changed transcript, changed screenshot) → Run page with replay, transcript and
#   screenshot → restart → the same Run, replay and byte-identical receipt → down/up of the
#   existing installation → a second Run → 2 Runs at once with the default worker → 5 Runs at
#   once with QA_ARMY_PARALLEL_RUNS=5, each receipt verified offline.
# Inputs: CANDIDATE_SHA, QA_ARMY_PROOF (empty output directory), QA_ARMY_HARNESS (this directory).
set -euo pipefail
: "${CANDIDATE_SHA:?}" "${QA_ARMY_PROOF:?}" "${QA_ARMY_HARNESS:?}"
test "$(git rev-parse HEAD)" = "$CANDIDATE_SHA"
git diff --quiet HEAD
export QA_ARMY_PROJECT=qa-army-ci QA_ARMY_IMAGE_TAG="${CANDIDATE_SHA:0:12}" QA_ARMY_REVISION="$CANDIDATE_SHA"
proof="$QA_ARMY_PROOF"
harness="$QA_ARMY_HARNESS"
mkdir -p "$proof"
python3 "$harness/profile.py" "$proof" &
profile_pid=$!
finish() {
  touch "$proof/.profile-done"
  wait "$profile_pid" || printf '%s\n' "Resource sampler did not complete" >&2
  docker compose logs --no-color --timestamps > "$proof/compose.log" 2>&1 || true
  docker compose down -v --remove-orphans
}
trap finish EXIT
phase() { echo "$1" > "$proof/.phase"; printf '\n== %s\n' "$1"; }

phase package-checks
npm run verify:contracts --workspace @qa-army/contracts
npm run verify:receipt --workspace @qa-army/receipt

phase build-and-start
started=$(date +%s)
docker compose config --quiet
docker compose up -d --build --wait
echo "$(( $(date +%s) - started ))" > "$proof/build-start-to-ready-seconds.txt"
docker compose ps --all > "$proof/services.txt"
python3 "$harness/image-manifest.py" "$proof" "$CANDIDATE_SHA"
for image in qa-army-runtime qa-army-ui; do
  test "$(docker image inspect "$image:$QA_ARMY_IMAGE_TAG" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$CANDIDATE_SHA"
  docker image inspect "$image:$QA_ARMY_IMAGE_TAG" --format '{{.Id}} {{.Os}}/{{.Architecture}} {{json .RepoTags}}' >> "$proof/images.txt"
done
phase booted-idle
sleep 3

phase first-run
QA_ARMY_OUT="$proof/run" npm run quickstart | tee "$proof/first-run.log"
digest=$(sha256sum docs/quickstart/sample-app/index.html | cut -d' ' -f1)
verify() {
  ./node_modules/.bin/qa-army-verify-receipt --receipt "$1/receipt.json" --evidence "$1/evidence" --revision "$CANDIDATE_SHA" --artifact-digest "$2"
}
refuse() {
  local name="$1"; shift
  if "$@" > "$proof/$name.txt" 2>&1; then
    echo "The offline verifier accepted $name" >&2
    exit 1
  fi
  echo "refused: $name"
}
verify "$proof/run" "$digest" | tee "$proof/offline.json"
grep -F '"integrity":"verified"' "$proof/offline.json"

phase tamper
refuse wrong-artifact-digest verify "$proof/run" "$(printf '%064d' 0)"
grep -Fx 'Candidate binding mismatch' "$proof/wrong-artifact-digest.txt"
refuse wrong-revision ./node_modules/.bin/qa-army-verify-receipt --receipt "$proof/run/receipt.json" --evidence "$proof/run/evidence" --revision "$(printf '%040d' 0)" --artifact-digest "$digest"
grep -Fx 'Candidate binding mismatch' "$proof/wrong-revision.txt"
cp -R "$proof/run" "$proof/tampered-transcript"
printf x >> "$proof/tampered-transcript/evidence/step-1-transcript.txt"
refuse changed-transcript verify "$proof/tampered-transcript" "$digest"
grep -Fx 'Unexpected evidence file size or type' "$proof/changed-transcript.txt"
cp -R "$proof/run" "$proof/tampered-screenshot"
python3 - "$proof/tampered-screenshot/evidence/step-1-screenshot.png" <<'PY'
from pathlib import Path
import sys
image = Path(sys.argv[1])
data = bytearray(image.read_bytes())
data[-1] ^= 1
image.write_bytes(data)
PY
refuse changed-screenshot verify "$proof/tampered-screenshot" "$digest"
grep -Fx 'Hash or size mismatch for step-1-screenshot.png' "$proof/changed-screenshot.txt"
verify "$proof/run" "$digest" > /dev/null

runtime="qa-army-runtime:$QA_ARMY_IMAGE_TAG"
user="$(id -u):$(id -g)"
browser() {
  docker run --rm --network host --user "$user" -v "$harness:/acceptance:ro" -v "$proof:/proof" "$runtime" node /acceptance/browser.mjs "$1"
}
phase browser
browser before-restart

phase restart
docker compose restart
docker compose up -d --wait
phase reopened
browser after-restart
verify "$proof/run" "$digest" > "$proof/offline-after.json"
cmp "$proof/offline.json" "$proof/offline-after.json"

phase local-agent-overlay
bash "$harness/verify-agent-overlay.sh" "$proof"

phase existing-installation
run_id=$(jq -er .runId "$proof/run/receipt.json")
docker compose down
docker compose up -d --wait
curl -fsS http://127.0.0.1:4400/v1/workspaces/local/projects/sample-app/runs > "$proof/runs-before-second.json"
jq -e --arg id "$run_id" 'map(.runId) | index($id) != null' "$proof/runs-before-second.json"
QA_ARMY_OUT="$proof/run-2" npm run quickstart | tee "$proof/second-run.log"
verify "$proof/run-2" "$digest" | tee "$proof/offline-second.json"
test "$(jq -er .runId "$proof/run-2/receipt.json")" != "$run_id"

phase down-up-cycles
# Each cycle starts the existing installation and admits a Run immediately after
# `up --wait` returns. Every Run must pass. The worker healthcheck makes this safe.
for cycle in 1 2 3 4 5; do
  docker compose down
  docker compose up -d --wait
  docker compose ps --format '{{.Service}} {{.Health}}' worker | grep -Fx 'worker healthy'
  QA_ARMY_OUT="$proof/cycle-$cycle" npm run quickstart | tee "$proof/cycle-$cycle.log"
  verify "$proof/cycle-$cycle" "$digest" > "$proof/cycle-$cycle/offline.json"
  test "$(jq -er .verdict "$proof/cycle-$cycle/receipt.json")" = passed
done

parallel() {
  node "$harness/parallel-runs.mjs" "$1" "$proof/parallel-$1" | tee "$proof/parallel-$1.log"
  for dir in "$proof/parallel-$1"/*/; do verify "${dir%/}" "$digest" > "${dir%/}/offline.json"; done
  test "$(find "$proof/parallel-$1" -name offline.json | wc -l)" -eq "$1"
}
phase parallel-default
docker compose exec -T worker printenv QA_ARMY_PARALLEL_RUNS | grep -Fx 2
parallel 2
phase parallel-five
QA_ARMY_PARALLEL_RUNS=5 docker compose up -d --wait worker
docker compose exec -T worker printenv QA_ARMY_PARALLEL_RUNS | grep -Fx 5
parallel 5

touch "$proof/.profile-done"
wait "$profile_pid"
test -s "$proof/resource-profile.json"
jq -n --arg revision "$CANDIDATE_SHA" --arg runId "$run_id" --arg second "$(jq -er .runId "$proof/run-2/receipt.json")" \
  --arg receipt "$(sha256sum "$proof/run/receipt.json" | cut -d' ' -f1)" --arg digest "$digest" \
  '{revision:$revision, artifactDigest:$digest, runId:$runId, receiptSha256:$receipt, secondRunId:$second,
    refused:["wrong-artifact-digest","wrong-revision","changed-transcript","changed-screenshot"],
    restart:"same Run reopened; replay decoded; receipt byte-identical", existingInstallation:"Run listed after down/up; second Run verified", downUpCycles:5,
    parallelRuns:[2,5]}' \
  > "$proof/journey.json"
cat "$proof/journey.json"
trap 'docker compose logs --no-color --timestamps > "$proof/compose.log" 2>&1 || true; docker compose down -v --remove-orphans' EXIT
