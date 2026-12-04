#!/usr/bin/env bash
set -euo pipefail
# ODR stores bearer-bearing daemon handles under sessions/. Check the actual mount
# inside *each* service's namespace before allowing any session code to run.
case "$(stat -f -c %T "${ODR_HOME:?}/sessions")" in
  tmpfs|ramfs) ;;
  *) echo 'ODR private session handles require a memory-backed mount' >&2; exit 78 ;;
esac
if awk 'NR > 1 && $1 !~ "^/dev/zram[0-9]+$" { found = 1 } END { exit !found }' /proc/swaps; then
  echo 'Soldier requires memory-only swap' >&2
  exit 78
fi
