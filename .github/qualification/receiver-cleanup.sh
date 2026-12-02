#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
#
# Trusted cleanup script executed via AWS SSM when a pull request closes.
set -euo pipefail

: "${PR_NUMBER:?}"
[[ "$PR_NUMBER" =~ ^[1-9][0-9]*$ ]] || { echo "Invalid PR_NUMBER" >&2; exit 1; }

STACKS_ROOT="/opt/qa-oss-receiver/stacks"
SITES_ROOT="/etc/caddy/sites"
mkdir -p "$STACKS_ROOT" "$SITES_ROOT" /var/lock

exec 200>/var/lock/qa-oss-receiver.lock
flock -w 120 200

removed=0
for dir in "${STACKS_ROOT}/qual-pr-${PR_NUMBER}-"*; do
  [ -d "$dir" ] || continue
  stack="$(basename "$dir")"
  if [ -f "$dir/candidate/compose.yaml" ] && [ -f "$dir/compose.offline.json" ]; then
    docker compose --project-name "$stack" \
      -f "$dir/candidate/compose.yaml" \
      -f "$dir/compose.offline.json" \
      down -v --remove-orphans || true
  fi
  rm -f "${SITES_ROOT}/${stack}.caddy"
  rm -rf "$dir"
  removed=1
done

if [ "$removed" -eq 1 ]; then
  systemctl reload caddy || true
fi

echo "Cleaned qualification stacks for PR #${PR_NUMBER} (removed=${removed})"
