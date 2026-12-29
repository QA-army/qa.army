#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${QA_ARMY_MACOS_ENV_FILE:-/etc/qa-army/macos-runner.env}"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

if [[ -z "${DATABASE_URL:-}" && -n "${QA_ARMY_MACOS_STATE_DIR:-}" && -f "${QA_ARMY_MACOS_STATE_DIR}/database-url" ]]; then
  DATABASE_URL="$(cat "${QA_ARMY_MACOS_STATE_DIR}/database-url")"
  export DATABASE_URL
fi

: "${DATABASE_URL:?DATABASE_URL is required (set it in ${ENV_FILE} or ${QA_ARMY_MACOS_STATE_DIR:-/var/lib/qa-army/macos-runner}/database-url).}"
: "${TEMPORAL_ADDRESS:?TEMPORAL_ADDRESS is required (set it in ${ENV_FILE} or com.qa-army.macos-runner.plist).}"

exec "${QA_ARMY_NODE_BIN:-/usr/local/bin/node}" "${QA_ARMY_WORKER_ENTRY:-/opt/qa-army/source/apps/worker/main.js}"
