#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
# Trusted SSM entry point. Only the installed receiver profile may open a
# candidate bundle. Its reviewed digest is pinned in the main-only environment.
set -euo pipefail

: "${PR_NUMBER:?}" "${HEAD_SHA:?}" "${BUNDLE_SHA256:?}" "${BUNDLE_URL:?}" "${RECEIVER_DOMAIN:?}" "${RECEIVER_PROFILE_SHA256:?}"
[[ "$PR_NUMBER" =~ ^[1-9][0-9]*$ && "$HEAD_SHA" =~ ^[0-9a-f]{40}$ ]]
[[ "$BUNDLE_SHA256" =~ ^[0-9a-f]{64}$ && "$RECEIVER_PROFILE_SHA256" =~ ^[0-9a-f]{64}$ ]]
[[ "$BUNDLE_URL" == https://* && "$RECEIVER_DOMAIN" == oss-preview.qa.army ]]

profile=/opt/qa-oss-receiver/bin/publish-candidate
if [ ! -x "$profile" ] || [ ! -f "$profile" ] || [ -L "$profile" ]; then
  echo 'The receiver has no installed, reviewed candidate isolation profile.' >&2
  exit 1
fi
# Check the file and its full directory chain. Candidate containers must never
# be able to replace the profile (or its path) between verification and use.
node="$profile"
while [ "$node" != / ]; do
  [ ! -L "$node" ] && [ "$(stat -c '%u' "$node")" = 0 ] && [ -z "$(find "$node" -maxdepth 0 -perm /022 -print)" ] || exit 1
  node="$(dirname "$node")"
done
printf '%s  %s\n' "$RECEIVER_PROFILE_SHA256" "$profile" | sha256sum --check --status

# The trusted profile receives the established deployment inputs via its
# environment and writes a receipt only after verifying the running candidate.
umask 077
receipt="$(mktemp)"
trap 'rm -f "$receipt"' EXIT
env -i PATH=/usr/bin:/bin HOME=/root PR_NUMBER="$PR_NUMBER" HEAD_SHA="$HEAD_SHA" \
  BUNDLE_URL="$BUNDLE_URL" BUNDLE_SHA256="$BUNDLE_SHA256" RECEIVER_DOMAIN="$RECEIVER_DOMAIN" \
  "$profile" >"$receipt"
host="pr-${PR_NUMBER}-${HEAD_SHA:0:12}.${RECEIVER_DOMAIN}"
jq -e --arg sha "$HEAD_SHA" --arg digest "$BUNDLE_SHA256" --arg url "https://$host/" \
  '.head_sha == $sha and .bundle_sha256 == $digest and .preview_url == $url' "$receipt" >/dev/null
curl --fail --silent --show-error --max-time 15 "https://$host/v1/workspaces/local/projects/sample-app/tests" >/dev/null
printf 'Verified receiver head %s and bundle %s\n' "$HEAD_SHA" "$BUNDLE_SHA256"
