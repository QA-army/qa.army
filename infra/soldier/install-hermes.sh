#!/usr/bin/env bash
set -euo pipefail
HERMES_VENV=/opt/qa-army/hermes
AGENT_PYTHON312=/usr/bin/python3.12
HERMES_PIN="hermes-agent==0.17.0"                                   # infra/ansible/inventory.yml:42
HERMES_DEPS=(mcp==1.26.0 boto3==1.42.89 anthropic==0.87.0)          # chunk 03 STEP 0's derivation on 0.17.0 (proof §9.3)
say() { echo "bootstrap: $*"; }
# ---- Root's own files (only ever in root-owned folders): written whole, atomically, and only when different.
new_tmp() { mktemp "$(dirname "$1")/.new.XXXXXX"; }  # a temp file next to $1, so the final mv is a rename

# put_file <dest> <mode> <owner:group> <src>: moves src over dest when their bytes differ (else removes src). The mode
# and owner are set on src before the rename.
put_file() {
  local dest="$1" mode="$2" owner="$3" src="$4"
  if [ -f "$dest" ] && [ ! -L "$dest" ] && cmp -s "$src" "$dest"; then
    rm -f "$src"
    chmod "$mode" "$dest"
    chown "$owner" "$dest"
  else
    chmod "$mode" "$src"
    chown "$owner" "$src"
    mv -f "$src" "$dest"
  fi
}

put_text() {  # <dest> <mode> <owner:group>: stdin to put_file
  local tmp
  tmp="$(new_tmp "$1")"
  cat >"$tmp"
  put_file "$1" "$2" "$3" "$tmp"
}
as_root_clean() { (cd / && env -u HERMES_HOME "$@"); }  # root, from /, with no HERMES_HOME pointing at the data disk

# Hermes' venv: proof §9.2 and §9.3's commands, run by root so the venv is root's and hermes only reads it. The pins it
# was finished with go to .agent-installed last: with that file, the same pins are not installed again; without it (a
# killed run's venv, or none) the venv is made again from nothing.
install_hermes() {
  local mark="$HERMES_VENV/.agent-installed" want
  want="$HERMES_PIN ${HERMES_DEPS[*]}"
  if [ -f "$mark" ] && [ "$(cat "$mark")" = "$want" ]; then say "Hermes is installed ($want)"; return 0; fi
  if [ ! -f "$mark" ]; then
    mkdir -p "$(dirname "$HERMES_VENV")"
    as_root_clean "$AGENT_PYTHON312" -m venv --clear "$HERMES_VENV"
  fi
  as_root_clean "$HERMES_VENV/bin/pip" install --upgrade pip
  as_root_clean "$HERMES_VENV/bin/pip" install "$HERMES_PIN"
  as_root_clean "$HERMES_VENV/bin/pip" install "${HERMES_DEPS[@]}"
  printf '%s\n' "$want" | put_text "$mark" 0644 root:root
}

install_hermes
