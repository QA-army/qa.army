#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
set -euo pipefail
ip -brief link show
if [[ "$(ip -j link show | jq -r 'map(.ifname) | join(",")')" != lo ]]; then
  echo "Expected only the namespace loopback interface." >&2
  exit 1
fi
if command -v hermes; then exit 1; fi
test ! -d "$HOME/.hermes"
test ! -d "$HOME/.aws"
export TEMPORAL_ADDRESS=127.0.0.1:7233
export QA_ARMY_E2E_TEMPORAL_ADDRESS="$TEMPORAL_ADDRESS"
temporal server start-dev --ip 127.0.0.1 --port 7233 --db-filename "$QA_PROOF/local-temporal.sqlite" --headless > "$QA_PROOF/local-temporal.log" 2>&1 &
temporal_pid=$!
trap 'kill "$temporal_pid" 2>/dev/null || true; wait "$temporal_pid" || true' EXIT
for _ in $(seq 1 90); do
  if temporal operator cluster health >/dev/null 2>&1; then break; fi
  kill -0 "$temporal_pid"
  sleep 1
done
temporal operator cluster health
export QA_ARMY_E2E_ARTIFACT_DIR="$QA_PROOF/accounts" QA_ARMY_MEMORY_OUT="$QA_PROOF/memory"
QA_ARMY_E2E_ARTIFACT_DIR="$QA_PROOF/workspace" npm run verify:workspace-submit
npm run verify:test-accounts
node apps/worker/verify-memory.mjs
QA_ARMY_E2E_ARTIFACT_DIR="$QA_PROOF/seek" node apps/worker/verify-replay-seek.mjs
QA_ARMY_MEMORY_OUT="$QA_PROOF/skills" node apps/worker/verify-memory.mjs --skills
QA_ARMY_E2E_ARTIFACT_DIR="$QA_PROOF/pr-diff" node apps/cli/verify-pr-diff.mjs
python3 - <<'PY'
from pathlib import Path
import json, os, subprocess
interfaces = sorted(link['ifname'] for link in json.loads(subprocess.check_output(['ip','-j','link','show'])))
assert interfaces == ['lo']
receipt = dict(revision=subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip(),
               interfaces=interfaces, ipv4Routes=json.loads(subprocess.check_output(['ip','-j','route'])),
               ipv6Routes=json.loads(subprocess.check_output(['ip','-6','-j','route'])),
               hermesExecutable=False, cleanHome=True, inheritedCredentials=False)
Path(os.environ['QA_PROOF'],'local-network.json').write_text(json.dumps(receipt,indent=2))
PY
