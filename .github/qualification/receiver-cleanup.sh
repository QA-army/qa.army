#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
# Trusted SSM entry point for the same stack cleanup used by the TTL watchdog.
set -euo pipefail
: "${PR_NUMBER:?}"
[[ "$PR_NUMBER" =~ ^[1-9][0-9]*$ ]]

cleanup=/opt/qa-oss-receiver/bin/clean-stack.sh
[ -x "$cleanup" ]
exec 200>/var/lock/qa-oss-receiver.lock
flock -w 120 200

for dir in "/opt/qa-oss-receiver/stacks/qual-pr-${PR_NUMBER}-"*; do
  [ -d "$dir" ] || continue
  "$cleanup" "$(basename "$dir")"
done

# Detect an orphan even when an older publisher already removed its inventory.
label=com.docker.compose.project
projects="$(docker container ls -a --filter "label=$label" --format '{{.Label "com.docker.compose.project"}}')"
networks="$(docker network ls --filter "label=$label" --format '{{.ID}}')"
for id in $networks; do
  projects+=$'\n'"$(docker network inspect --format '{{index .Labels "com.docker.compose.project"}}' "$id")"
done
volumes="$(docker volume ls --filter "label=$label" --format '{{.Name}}')"
for name in $volumes; do
  projects+=$'\n'"$(docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "$name")"
done
if grep -Eq "^qual-pr-${PR_NUMBER}-[0-9a-f]{12}$" <<< "$projects"; then
  echo "Residual receiver resources for PR #$PR_NUMBER" >&2
  exit 1
fi
echo "Verified zero containers, networks and volumes for PR #$PR_NUMBER"
