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
# Keep the local services and browser clients on one network with no external route.
python3 - "$root/compose.offline.json" "$root/local-network.json" <<'PYNET'
import json, sys
from pathlib import Path
services = json.loads(Path(sys.argv[1]).read_text())["services"]
Path(sys.argv[2]).write_text(json.dumps({
    "services": {name: {"dns": ["127.0.0.1"]} for name in services},
    "networks": {"default": {"internal": True}}
}))
PYNET
export COMPOSE_FILE="$COMPOSE_FILE:$root/local-network.json"
docker compose up --detach --no-build --pull never --wait
docker compose ps --all > "$proof/services.txt"
ui_id="$(docker compose ps -q ui)"
network="${COMPOSE_PROJECT_NAME}_default"
test "$(docker network inspect "$network" --format '{{.Internal}}')" = true
while read -r container; do
  test "$(docker inspect "$container" --format '{{len .NetworkSettings.Networks}}')" = 1
  test "$(docker inspect "$container" --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}')" = "$network"
  test "$(docker inspect "$container" --format '{{json .HostConfig.Dns}}')" = '["127.0.0.1"]'
done < <(docker compose ps -q)
docker compose exec -T worker sh -ec 'if command -v hermes; then exit 1; fi; test ! -d "$HOME/.hermes"'
docker compose exec -T worker node -e '
const { readFileSync } = require("node:fs");
const routes = readFileSync("/proc/net/route","utf8").trim().split("\n").slice(1).map(line=>line.trim().split(/\s+/)[1]);
if (routes.includes("00000000")) throw Error("Worker has an IPv4 default route");
const ipv6 = readFileSync("/proc/net/ipv6_route","utf8").trim().split("\n").filter(Boolean).map(line=>line.split(/\s+/));
if (ipv6.some(row => /^0+$/.test(row[0]) && row[1] === "00" && row.at(-1) !== "lo")) throw Error("Worker has an IPv6 default route");
const credentialNames = ["AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_SESSION_TOKEN","QA_ARMY_API_KEY","QA_ARMY_TOKEN","OPENAI_API_KEY","ANTHROPIC_API_KEY"];
if (credentialNames.some(name => process.env[name])) throw Error("Unexpected provider credential");
console.log(JSON.stringify({network:"internal", defaultExternalRoute:false, hermesOnWorkerPath:false, checkedWorkerCredentialVariables:credentialNames, configuredCredentialCount:0, workerIpv4Destinations:routes}));
' > "$proof/runtime-network.json"
# The helper shares the UI network namespace so its loopback URLs work without host networking.
client_network="container:$ui_id"
digest="$(sha256sum "$root/candidate/docs/quickstart/sample-app/index.html" | cut -d' ' -f1)"
user="$(id -u):$(id -g)"
docker run --pull never --rm --network "$client_network" --user "$user" -v "$root/candidate:/candidate:ro" -v "$proof:/proof" -e CANDIDATE_SHA -e CANDIDATE_DIGEST="$digest" -e QA_ARMY_API=http://127.0.0.1:8080 -e QA_ARMY_UI=http://127.0.0.1:8080 -e QA_ARMY_SAMPLE_URL=http://127.0.0.1:8081/ -e QA_ARMY_OUT=/proof/run "$runtime" node /candidate/docs/quickstart/first-run.mjs
verify_stage() {
  local stage="$1"
  docker run --pull never --rm --network "$client_network" --user "$user" -e QA_ARMY_UI=http://127.0.0.1:8080 -v "$root:/acceptance:ro" -v "$proof:/proof" "$runtime" node /acceptance/browser.mjs "$stage"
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
