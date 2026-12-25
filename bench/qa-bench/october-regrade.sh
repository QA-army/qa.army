#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Regrades QA.army's saved QA Bench runs with the leaderboard's own grader and labels (qa-bench commit
# e77c72b, judge gpt-6.1-sol at high reasoning), so its numbers sit beside Mo's and Codex's rows.
#   october-regrade.sh <current qa-bench checkout> <qa-bench checkout at e77c72b, patched and installed>
# Needs OPENAI_API_KEY. Copies each run's report.json, cost.json and duration.json; changes nothing else.
set -euo pipefail
current=$(cd "$1" && pwd)
october=$(cd "$2" && pwd)
shopt -s nullglob
runs=0
while IFS= read -r -d '' report; do
  run_dir=$(dirname "$report")
  rel=${run_dir#"$current/reports/qa-army/"}
  run_id=$(basename "$rel")
  fixture=$(dirname "$rel")
  fixture=${fixture#oss/}
  dest="$october/reports/qa-army/$fixture/$run_id"
  mkdir -p "$dest"
  for file in report.json cost.json duration.json; do
    [ -f "$run_dir/$file" ] && cp "$run_dir/$file" "$dest/$file"
  done
  echo "regrading $fixture $run_id"
  (cd "$october" && pnpm eval --agent qa-army --fixtures "$fixture" --grade-only --run-id "$run_id") || echo "::warning::regrade of $fixture $run_id failed"
  runs=$((runs + 1))
done < <(find "$current/reports/qa-army" -name report.json -print0)
echo "$runs runs regraded"
(cd "$october" && pnpm merge) || true
