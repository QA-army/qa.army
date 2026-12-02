#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
#
# Trusted deployment script executed via AWS SSM on the OSS qualification receiver host.
# Downloads and verifies a candidate bundle, loads its six arm64 images offline, boots
# Compose on an isolated local slot, registers Caddy HTTPS, and checks health.
set -euo pipefail

: "${PR_NUMBER:?}" "${HEAD_SHA:?}" "${BUNDLE_SHA256:?}" "${BUNDLE_URL:?}" "${RECEIVER_DOMAIN:?}"

[[ "$PR_NUMBER" =~ ^[1-9][0-9]*$ ]] || { echo "Invalid PR_NUMBER" >&2; exit 1; }
[[ "$HEAD_SHA" =~ ^[a-f0-9]{40}$ ]] || { echo "Invalid HEAD_SHA" >&2; exit 1; }
[[ "$BUNDLE_SHA256" =~ ^[a-f0-9]{64}$ ]] || { echo "Invalid BUNDLE_SHA256" >&2; exit 1; }
[[ "$RECEIVER_DOMAIN" =~ ^[a-z0-9.-]+$ ]] || { echo "Invalid RECEIVER_DOMAIN" >&2; exit 1; }
[[ "$BUNDLE_URL" == https://* ]] || { echo "Invalid BUNDLE_URL" >&2; exit 1; }

SHA12="${HEAD_SHA:0:12}"
STACK_NAME="qual-pr-${PR_NUMBER}-${SHA12}"
HOST="pr-${PR_NUMBER}-${SHA12}.${RECEIVER_DOMAIN}"
STACKS_ROOT="/opt/qa-oss-receiver/stacks"
SITES_ROOT="/etc/caddy/sites"
STACK_DIR="${STACKS_ROOT}/${STACK_NAME}"
CADDY_FILE="${SITES_ROOT}/${STACK_NAME}.caddy"

mkdir -p "$STACKS_ROOT" "$SITES_ROOT" /var/lock

TMP_DIR="$(mktemp -d "/tmp/qa-qual-${STACK_NAME}.XXXXXX")"
BOOTED=0
cleanup() {
  local rc=$?
  rm -rf "$TMP_DIR"
  if [ "$rc" -ne 0 ] && [ "$BOOTED" -eq 1 ]; then
    if [ -f "$STACK_DIR/candidate/compose.yaml" ] && [ -f "$STACK_DIR/compose.offline.json" ]; then
      docker compose --project-name "$STACK_NAME" \
        -f "$STACK_DIR/candidate/compose.yaml" \
        -f "$STACK_DIR/compose.offline.json" \
        down -v --remove-orphans >/dev/null 2>&1 || true
    fi
    rm -f "$CADDY_FILE"
    rm -rf "$STACK_DIR"
    systemctl reload caddy >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

curl -fsSL --retry 3 --max-time 300 "$BUNDLE_URL" -o "$TMP_DIR/bundle.tar.zst"
printf '%s  %s\n' "$BUNDLE_SHA256" "$TMP_DIR/bundle.tar.zst" | sha256sum --check -

mkdir -p "$TMP_DIR/extracted"
tar --zstd -xf "$TMP_DIR/bundle.tar.zst" -C "$TMP_DIR/extracted"
rm -f "$TMP_DIR/bundle.tar.zst"

(
  cd "$TMP_DIR/extracted"
  sha256sum --check SHA256SUMS
  test "$(jq -er .source_revision runtime-manifest.json)" = "$HEAD_SHA"
  QA_ARMY_ARCH=arm64 python3 load-offline.py
)

exec 200>/var/lock/qa-oss-receiver.lock
flock -w 180 200

# Replace any existing stack for this PR or SHA so a single PR never leaks old slots.
for old_dir in "${STACKS_ROOT}/qual-pr-${PR_NUMBER}-"*; do
  [ -d "$old_dir" ] || continue
  old_stack="$(basename "$old_dir")"
  if [ -f "$old_dir/candidate/compose.yaml" ] && [ -f "$old_dir/compose.offline.json" ]; then
    docker compose --project-name "$old_stack" \
      -f "$old_dir/candidate/compose.yaml" \
      -f "$old_dir/compose.offline.json" \
      down -v --remove-orphans || true
  fi
  rm -f "${SITES_ROOT}/${old_stack}.caddy"
  rm -rf "$old_dir"
done

slot=""
for candidate_slot in $(seq 0 19); do
  in_use=0
  for slot_file in "${STACKS_ROOT}"/*/slot; do
    [ -f "$slot_file" ] || continue
    if [ "$(cat "$slot_file" 2>/dev/null || true)" = "$candidate_slot" ]; then
      in_use=1
      break
    fi
  done
  [ "$in_use" -eq 0 ] || continue

  ui_p=$((14300 + candidate_slot))
  sample_p=$((14400 + candidate_slot))
  api_p=$((14500 + candidate_slot))
  temporal_p=$((14600 + candidate_slot))
  if ss -ltn | awk '{print $4}' | grep -Eq ":(${ui_p}|${sample_p}|${api_p}|${temporal_p})$"; then
    continue
  fi
  slot="$candidate_slot"
  break
done

if [ -z "$slot" ]; then
  echo "No free receiver slot available (0..19 occupied)" >&2
  exit 1
fi

mv "$TMP_DIR/extracted" "$STACK_DIR"
date +%s > "$STACK_DIR/created_at"
echo "$slot" > "$STACK_DIR/slot"

export QA_ARMY_PROJECT="$STACK_NAME"
export COMPOSE_PROJECT_NAME="$STACK_NAME"
export QA_ARMY_REVISION="$HEAD_SHA"
export QA_ARMY_IMAGE_TAG="$SHA12"
export QA_ARMY_WORKSPACE_ID="local"
export QA_ARMY_PUBLIC_ORIGIN="https://${HOST}"
export QA_ARMY_PARALLEL_RUNS="1"
export QA_ARMY_UI_PORT="$((14300 + slot))"
export QA_ARMY_SAMPLE_PORT="$((14400 + slot))"
export QA_ARMY_API_PORT="$((14500 + slot))"
export QA_ARMY_TEMPORAL_UI_PORT="$((14600 + slot))"
export COMPOSE_FILE="${STACK_DIR}/candidate/compose.yaml:${STACK_DIR}/compose.offline.json"

BOOTED=1
docker compose up --detach --no-build --pull never --wait

cat <<CADDY > "$CADDY_FILE"
${HOST} {
  reverse_proxy 127.0.0.1:${QA_ARMY_UI_PORT}
}
CADDY
systemctl reload caddy
flock -u 200

curl -fsS --max-time 10 "http://127.0.0.1:${QA_ARMY_UI_PORT}/v1/workspaces/local/projects/sample-app/tests" >/dev/null

ready=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 10 "https://${HOST}/v1/workspaces/local/projects/sample-app/tests" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 3
done
if [ "$ready" -ne 1 ]; then
  curl -fsS --max-time 10 "https://${HOST}/v1/workspaces/local/projects/sample-app/tests" >/dev/null
fi

echo "Published ${STACK_NAME} at https://${HOST}/ (slot ${slot}, ui port ${QA_ARMY_UI_PORT})"
