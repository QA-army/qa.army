#!/usr/bin/env bash
set -euo pipefail
cd /opt/qa-army/source
test "$(uname -m)" = aarch64
test "$(node -p 'process.versions.node.split(".")[0]')" = 22
systemctl is-enabled --quiet qa-army-soldier.service
systemd-analyze verify /etc/systemd/system/qa-army-{soldier,control,odr-sweep}.service
# The AMI contains SDKs for controlling remote browsers, but no local runtimes.
roots=(/opt /usr /root /home)
[[ ! -d /snap ]] || roots+=(/snap)
browser=$(find "${roots[@]}" -type f -executable \
  \( -name chrome -o -name headless_shell -o -name chrome-headless-shell -o -name firefox \
  -o -name chromium -o -name emulator -o -name 'qemu-system-*' \) -print -quit)
[[ -z "$browser" ]] || { echo 'Local browser or emulator executable found' >&2; exit 1; }
# Runs the installed oneshot, including its guard on the actual private session mount.
systemctl start qa-army-odr-sweep.service
test -s /opt/qa-army/scout-skills/e2e/SKILL.md
test -s /opt/qa-army/scout-skills/exploring-scouts/SKILL.md
test -s /opt/qa-army/scout-skills/authoring-scouts/SKILL.md
# A real invocation with a separate empty ledger, without credentials or network.
ledger=$(mktemp -d)
trap 'rm -rf "$ledger"' EXIT
unshare --net env ODR_HOME="$ledger" node_modules/.bin/odr sweep
