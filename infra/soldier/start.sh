#!/usr/bin/env bash
set -euo pipefail
: "${TEMPORAL_ADDRESS:?}" "${TEMPORAL_NAMESPACE:?}" "${CREDENTIALS_DIRECTORY:?}"
# systemd reads the instance identity broker's AF_UNIX sockets into a private credentials mount.
# Reject a disk-backed mount before loading any value.
case "$(stat -f -c %T "$CREDENTIALS_DIRECTORY")" in
  tmpfs|ramfs) ;;
  *) exit 78 ;;
esac
# A host may use compressed RAM swap. Refuse any disk-backed swap before loading credentials.
if awk 'NR > 1 && $1 !~ "^/dev/zram[0-9]+$" { found = 1 } END { exit !found }' /proc/swaps; then
  echo 'Soldier requires memory-only swap' >&2
  exit 78
fi
TEMPORAL_API_KEY=$(cat "$CREDENTIALS_DIRECTORY/temporal-api-key")
DATABASE_URL=$(cat "$CREDENTIALS_DIRECTORY/database-url")
: "${TEMPORAL_API_KEY:?}" "${DATABASE_URL:?}"
export TEMPORAL_API_KEY DATABASE_URL
install -d -m 0700 "$HERMES_HOME"
ln -sfn /opt/qa-army/scout-skills "$HERMES_HOME/skills"
echo 'Starting the QA.army Temporal worker' >&2
exec /usr/local/bin/node /opt/qa-army/source/apps/worker/main.js 2>/dev/null
