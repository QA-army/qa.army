#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
# The caller checks out trusted main/approved harness code. The candidate only supplies HTTP responses.
set -euo pipefail
[[ "$PR_NUMBER" =~ ^[1-9][0-9]{0,9}$ && "$HEAD_SHA" =~ ^[0-9a-f]{40}$ ]]
origin="https://pr-$PR_NUMBER-${HEAD_SHA:0:12}.oss-preview.qa.army"
[[ "${PREVIEW_URL%/}" == "$origin" ]]
[[ "$BUNDLE_SHA256" =~ ^[0-9a-f]{64}$ ]]
curl --fail --silent --max-time 15 "$origin/.well-known/qa-army-receiver" \
  | jq -e --arg sha "$HEAD_SHA" --arg bundle "$BUNDLE_SHA256" --arg url "$origin/" \
      '.head_sha==$sha and .bundle_sha256==$bundle and .preview_url==$url and (.expires_at > now) and (.services | length==8)' >/dev/null
root=$(git rev-parse --show-toplevel)
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
mkdir "$stage/source" "$stage/home"
git -C "$root" archive HEAD -- package.json package-lock.json packages apps/api/package.json apps/worker/package.json apps/ui/package.json docs/quickstart | tar -x -C "$stage/source"
# Use the candidate revision's static sample-app HTML bytes (never executed) while keeping
# all witness scripts, dependencies, and receipt verification code strictly from trusted HEAD.
sample_dest="$stage/source/docs/quickstart/sample-app/index.html"
if [[ -n "${CANDIDATE_SAMPLE_HTML:-}" ]]; then
  [[ -f "$CANDIDATE_SAMPLE_HTML" && ! -L "$CANDIDATE_SAMPLE_HTML" ]] || { echo "Invalid CANDIDATE_SAMPLE_HTML" >&2; exit 1; }
  sample_size=$(wc -c < "$CANDIDATE_SAMPLE_HTML")
  (( sample_size > 0 && sample_size <= 1048576 )) || { echo "CANDIDATE_SAMPLE_HTML size out of bounds" >&2; exit 1; }
  cp -- "$CANDIDATE_SAMPLE_HTML" "$sample_dest"
elif [[ "$HEAD_SHA" != "$(git -C "$root" rev-parse HEAD)" ]]; then
  tree_entry=$(git -C "$root" ls-tree "$HEAD_SHA" -- docs/quickstart/sample-app/index.html 2>/dev/null || true)
  [[ "$tree_entry" == 100644\ blob\ * ]] || { echo "Cannot resolve candidate docs/quickstart/sample-app/index.html for $HEAD_SHA" >&2; exit 1; }
  git -C "$root" show "${HEAD_SHA}:docs/quickstart/sample-app/index.html" > "$sample_dest"
  sample_size=$(wc -c < "$sample_dest")
  (( sample_size > 0 && sample_size <= 1048576 )) || { echo "Candidate sample-app size out of bounds" >&2; exit 1; }
fi
(cd "$stage/source" && env -i HOME="$stage/home" PATH="$PATH" npm ci --ignore-scripts --omit=dev --no-audit --no-fund --workspace @qa-army/receipt) >&2
cat > "$stage/source/qualification-fetch.mjs" <<'JS'
const trustedOrigin = new URL(process.env.QA_ARMY_API).origin;
const fetchCandidate = globalThis.fetch;
globalThis.fetch = (input, options={}) => {
  const url = new URL(input);
  if (url.origin !== trustedOrigin || url.username || url.password) throw new Error("Unexpected receiver origin");
  return fetchCandidate(url, { ...options, redirect:"error", signal: AbortSignal.timeout(15000) });
};
JS
# Writable output is exclusively in a fresh, bounded container tmpfs. No host secrets, runtime socket,
# or writable host mount are passed to the witness; candidate evidence cannot name host files.
summary=$(docker run --rm --read-only --user 65534:65534 --cap-drop ALL --security-opt no-new-privileges \
  --memory 768m --pids-limit 80 --tmpfs /tmp:rw,noexec,nosuid,nodev,size=96m,mode=1777 \
  --mount "type=bind,src=$stage/source,dst=/work,readonly" --workdir /work \
  -e QA_ARMY_API="$origin" -e QA_ARMY_UI="$origin" -e QA_ARMY_SAMPLE_URL="$origin/_qa/sample/" \
  -e CANDIDATE_SHA="$HEAD_SHA" -e QA_ARMY_OUT=/tmp/run \
  node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 \
  sh -ec '
    digest=$(sha256sum docs/quickstart/sample-app/index.html | cut -d" " -f1)
    if ! node --import ./qualification-fetch.mjs docs/quickstart/first-run.mjs >/tmp/driver.log 2>&1; then
      cat /tmp/driver.log >&2
      exit 1
    fi
    node packages/receipt/cli.js --receipt /tmp/run/receipt.json --evidence /tmp/run/evidence --revision "$CANDIDATE_SHA" --artifact-digest "$digest" >/tmp/verified.json
    node --input-type=module -e '\''import fs from "node:fs"; import {createHash} from "node:crypto";
      const raw=fs.readFileSync("/tmp/run/receipt.json"), receipt=JSON.parse(raw);
      const checked=JSON.parse(fs.readFileSync("/tmp/verified.json"));
      if (checked.integrity !== "verified" || receipt.verdict !== "passed" || !/^[0-9a-f-]{36}$/.test(receipt.runId)) process.exit(1);
      console.log(JSON.stringify({run_id:receipt.runId,receipt_sha256:createHash("sha256").update(raw).digest("hex"),head_sha:process.env.CANDIDATE_SHA,verdict:"passed"}));'\''
  ')
jq -ce 'select(.verdict=="passed")' <<< "$summary"
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  jq -r '"run_id="+.run_id+"\nreceipt_sha256="+.receipt_sha256' <<< "$summary" >> "$GITHUB_OUTPUT"
fi
