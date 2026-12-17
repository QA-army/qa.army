#!/usr/bin/env bash
# Run as root in a fresh Ubuntu 24.04 Arm image, from an exact checkout.
set -euo pipefail
source_dir=/opt/qa-army/source
cd "$source_dir"
# shellcheck source=/dev/null
. /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" == 24.04 && "$(uname -m)" == aarch64 ]]
[[ "$(git rev-parse HEAD)" == "${1:?expected full QA.army source revision}" ]]
[[ -z "$(git status --porcelain)" ]]

export DEBIAN_FRONTEND=noninteractive PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 PUPPETEER_SKIP_DOWNLOAD=true
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_0=ssh://git@github.com/
apt-get update
apt-get install -y --no-install-recommends ca-certificates curl git xz-utils python3.12-venv build-essential ffmpeg
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

node_archive=node-v22.23.5-linux-arm64.tar.xz
curl --fail --silent --show-error --location "https://nodejs.org/dist/v22.23.5/$node_archive" -o "$scratch/$node_archive"
(cd "$scratch" && echo "2babb9eb5264860d540849f4b064a6fbdebcdc323657d9d382ce23d313fd5e09  $node_archive" | sha256sum --check)
tar xJf "$scratch/$node_archive" -C /usr/local --strip-components=1
# Install the worker and its build-time dependencies exactly as pinned by the OSS revision.
npm ci --workspace @qa-army/worker --include-workspace-root=false --no-audit --no-fund
npm run build:packages
npm ci --prefix infra/soldier/tools --include=dev --no-audit --no-fund
node infra/soldier/tools/verify-transport.mjs
npm ci --prefix infra/soldier/tools --omit=dev --no-audit --no-fund
bash infra/soldier/install-hermes.sh
/opt/qa-army/hermes/bin/python -c 'from run_agent import AIAgent'
node_modules/.bin/odr validate
infra/soldier/tools/node_modules/.bin/e2e --version

# Fetch just the skills and upstream license files, retaining their exact contents.
fetch_skills() {
  local repo=$1 revision=$2 subtree=$3 checkout=$4
  git init -q "$checkout"
  git -C "$checkout" remote add origin "https://github.com/$repo.git"
  git -C "$checkout" sparse-checkout init --cone
  git -C "$checkout" sparse-checkout set "$subtree"
  git -C "$checkout" fetch -q --depth=1 --filter=blob:none origin "$revision"
  git -C "$checkout" checkout -q --detach FETCH_HEAD
  [[ "$(git -C "$checkout" rev-parse HEAD)" == "$revision" ]]
}
fetch_skills e2e-inc/e2e 6feccdf50f3dc38da7960f0df93a843a7ebc6565 skills/e2e "$scratch/e2e"
fetch_skills PostHog/posthog c767a2777379f3666a068af348f2add6d067dd73 products/signals/skills "$scratch/posthog"
skills=/opt/qa-army/scout-skills
install -d "$skills" /opt/qa-army/licenses
for skill in "$scratch/e2e/skills/e2e" "$scratch/posthog/products/signals/skills/"{signals-scout-*,exploring-scouts,authoring-scouts}; do
  test -s "$skill/SKILL.md"
  cp -R "$skill" "$skills/"
done
install -m 0644 "$scratch/e2e/LICENSE" /opt/qa-army/licenses/e2e
install -m 0644 "$scratch/posthog/LICENSE" /opt/qa-army/licenses/posthog

useradd --system --user-group --no-create-home --shell /usr/sbin/nologin qa-army-soldier
install -d -m 0755 /etc/qa-army
install -m 0644 infra/soldier/odr-sessions.conf /etc/tmpfiles.d/qa-army-odr-sessions.conf
systemd-tmpfiles --create /etc/tmpfiles.d/qa-army-odr-sessions.conf
install -m 0644 infra/soldier/*.service /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/qa-army-{odr-sweep,soldier,control}.service
systemctl enable qa-army-soldier.service
npm cache clean --force
rm -rf /root/.cache/pip
apt-get clean
rm -rf /var/lib/apt/lists/*
bash infra/soldier/verify-image.sh
