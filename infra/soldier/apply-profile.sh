#!/usr/bin/env bash
# Applies one declarative Soldier Capability Profile (`free` | `starter` | `pro` | `dedicated`)
# onto the single Golden Ubuntu 24.04 arm64 Base AMI without rebuilding OS images.
set -euo pipefail

TIER="${1:-}"
OUT_DIR="${2:-/etc/qa-army/active-profile}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
PROFILE_FILE="$SCRIPT_DIR/profiles/${TIER}.json"

if [[ -z "$TIER" || ! -f "$PROFILE_FILE" ]]; then
  echo "Usage: apply-profile.sh <free|starter|pro|dedicated> [output-dir]" >&2
  exit 1
fi

mkdir -p "$OUT_DIR/skills"
rm -rf "$OUT_DIR/skills"/*

node - "$PROFILE_FILE" "$REPO_ROOT/skills" "$OUT_DIR" <<'NODE'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const [, , profilePath, skillsRoot, outDir] = process.argv;
const profile = JSON.parse(readFileSync(profilePath, "utf8"));
if (profile.schema !== "qa.soldier-profile.v1" || !Array.isArray(profile.skills)) {
  throw new Error(`Invalid profile manifest: ${profilePath}`);
}

const resolvedSkills = [];
for (const slug of profile.skills) {
  const src = join(skillsRoot, slug, "SKILL.md");
  if (!existsSync(src)) {
    throw new Error(`Profile "${profile.tier}" references missing skill "${slug}" (${src})`);
  }
  const destDir = join(outDir, "skills", slug);
  mkdirSync(destDir, { recursive: true });
  copyFileSync(src, join(destDir, "SKILL.md"));
  const sha256 = createHash("sha256").update(readFileSync(src)).digest("hex");
  resolvedSkills.push({ slug, sha256 });
}

const activeManifest = {
  ...profile,
  resolvedSkills,
  activatedAt: new Date().toISOString(),
};
writeFileSync(join(outDir, "active-profile.json"), JSON.stringify(activeManifest, null, 2) + "\n");
NODE

chmod 0755 "$SCRIPT_DIR/apply-profile.sh" 2>/dev/null || true
echo "Applied Soldier profile '$TIER' -> $OUT_DIR/active-profile.json"
