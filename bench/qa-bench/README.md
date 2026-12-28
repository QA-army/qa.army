# QA.army on Momentic's QA Bench

[QA Bench](https://github.com/momentic-ai/qa-bench) grades QA agents' bug reports against
human-reviewed bugs in product areas of Gitea, Metabase, Twenty and Saleor. Its published
leaderboard (1,396 bugs in 20 areas, 60 minutes per area) is the public benchmark behind a
bug-detection claim: recall, precision, and cost per correct finding. The number to beat is Mo:
269 matched bugs, 84% precision, about $719 per pass of all 20 areas.

[`qa-army-agent.mts`](qa-army-agent.mts) adds QA.army to the harness as an extra agent, through
the harness's own `runFullAppCli(argv, { agents })` hook. For each run the harness starts the
fixture and the clock; the agent runs one self-hosted bug hunt ([`packages/hunt`](../../packages/hunt))
with the brief's inputs (URL, accounts, area scope and entry points, responsive widths when the area
asks for them) and saves its findings as `report.json` in the format the harness's Codex reader grades.

Status: **not yet run**. No QA.army result on QA Bench has been measured.

## Method

- **Same bugs, same judge as the leaderboard.** The extra-agent hook only exists in qa-bench
  `b6dbcee` (Dec 23, 2026), whose label set has since grown to 1,797 bugs in 24 areas with a new
  judge. To compare with the published rows, runs use the leaderboard's own fixtures:
  [`october-fixtures.mjs`](october-fixtures.mjs) converts the apps, briefs and 1,396 labels of
  `e77c72b` (the commit the leaderboard was graded at) into the layout `b6dbcee` reads, and the
  harness runs them with `--fixtures-dir`. Each run is then graded a second time by the `e77c72b`
  grader, the same judge and model that scored Mo and Codex:
  [`october-regrade.patch`](october-regrade.patch) registers `qa-army` as a grade-only agent there,
  and [`october-regrade.sh`](october-regrade.sh) copies the reports across and grades them. The
  `e77c72b` grade is the one to publish. Known difference: the October apps run on `b6dbcee`'s
  harness code, not the October harness code.
- **Fixtures on local Docker.** [`local-docker.patch`](local-docker.patch) adds
  `QA_BENCH_FIXTURE_HOST=local-docker` to the harness: the same compose files, seed and environment
  that it sends to E2B run on the local Docker host instead, served at `http://127.0.0.1:<port>`.
  Nothing else in the harness changes.
- **What is submitted.** `QA_ARMY_REPORT=not-rejected` (default): every finding except the ones a
  repro test showed were not bugs. QA Bench counts a finding that matches no label as unmatched,
  which does not lower precision; only a match to a known-invalid label does. `confirmed` submits only
  bugs whose repro test failed on the defect; `all` also submits rejected ones.
- **Model.** `QA_ARMY_MODEL` (default `openai/gpt-6.1-sol`, medium effort) drives the planner, the
  explorers and the repro runs. The closest published row is "Codex, GPT-6.1 Sol, e2e" (the same e2e
  explorer, orchestrated by Codex instead of QA.army's hunt).
- **Cost.** e2e's own estimate of explorer and repro model spend, plus planner tokens at the list
  prices in the harness's `model-pricing.ts`. A local browser adds no browser cost. E2B and grading
  are excluded, as for every agent. `QA_ARMY_MAX_USD` caps each run: the hunt starts no new
  explorer or repro run once the spend so far plus the running jobs would pass it.
- **Web access.** QA.army's explorers drive only the fixture and have no search tool. The harness's
  `--prevent-cheating` flag applies only to its coding agents.
- **Runs.** The leaderboard runs each area three times per budget.

## Run it

On GitHub: push to a `bench/qa-bench-*` branch, or dispatch
[`qa-bench.yml`](../../.github/workflows/qa-bench.yml) by hand. It reads `OPENAI_API_KEY` (required,
for the judge) and the key for `QA_ARMY_MODEL` from the repository's secrets and builds the October
fixtures. Each area then runs on its own GitHub runner with local Docker, up to 20 at once, so a full
pass of all 20 areas takes about as long as one area. A last job merges the areas, grades them with
both graders, writes the comparison to the job summary and keeps every raw output as an artifact for
30 days. `fixtures` takes `oss-areas` for all 20 areas, an app such as `gitea`, or a comma-separated
list. [`list-fixtures.mjs`](list-fixtures.mjs) expands it.

The 269 to beat is Mo's 60-minute total in the harness's `results/2026-11-02.csv` (Momentic's v2
rerun, graded on the same fixtures and labels as `e77c72b`). That file gives Mo's score and cost for
every area, so a run on part of the benchmark can be compared area by area.

Locally:

```sh
git clone https://github.com/momentic-ai/qa-bench && cd qa-bench
git worktree add ../qa-bench-e77 e77c72b
git checkout b6dbcee && git apply /path/to/qa.army/bench/qa-bench/local-docker.patch && pnpm install
(cd ../qa-bench-e77 && git apply /path/to/qa.army/bench/qa-bench/october-regrade.patch && pnpm install)
node /path/to/qa.army/bench/qa-bench/october-fixtures.mjs ../qa-bench-e77/fixtures/oss /tmp/october-fixtures
npm ci --prefix /path/to/qa.army/packages/workflow/e2e/web
(cd /path/to/qa.army/packages/workflow/e2e/web && npx --no-install playwright-core install --with-deps --only-shell chromium ffmpeg)
export OPENAI_API_KEY=...            # the judge, and QA.army's default model

QA_BENCH_DIR=$PWD QA_BENCH_FIXTURE_HOST=local-docker QA_ARMY_MAX_USD=10 \
  pnpm exec tsx /path/to/qa.army/bench/qa-bench/eval.mts \
  --agent qa-army --fixtures-dir /tmp/october-fixtures --fixtures gitea/areas/labels --minutes 60
/path/to/qa.army/bench/qa-bench/october-regrade.sh $PWD ../qa-bench-e77
```

`QA_BENCH_DOCKER="sudo docker"` runs Docker through sudo.

| Variable | Default | Meaning |
| --- | --- | --- |
| `QA_ARMY_MODEL` | `openai/gpt-6.1-sol` | Model for planner, explorers and repro runs |
| `QA_ARMY_EFFORT` | `medium` for OpenAI | Reasoning effort |
| `QA_ARMY_PLANNER_MODEL` | `QA_ARMY_MODEL` | A different model for charters and repro plans |
| `QA_ARMY_CONCURRENCY` | `4` | Explorers and repro runs at once |
| `QA_ARMY_REPORT` | `not-rejected` | `confirmed` or `all` (see Method) |
| `QA_ARMY_MAX_USD` | none | Spending cap per run, in US dollars |
| `QA_ARMY_VIDEO` | `1` | `0` records no videos (needs no ffmpeg) |
| `QA_ARMY_CDP_ENDPOINT` | none | Drive a hosted browser instead of local Chromium |

Raw outputs stay in each run's report directory: `qa-army-hunt-input.json` (no passwords),
`hunt/hunt-report.json`, `report.json` and `cost.json`, beside the harness's own grading files.

## Write up the result

[`fill-results.mjs`](fill-results.mjs) fills [`results-template.md`](results-template.md) from the
graded runs (the October grader's `scores.csv` files) and the published `results/2026-11-02.csv`.
The published rows are recomputed for exactly the areas QA.army ran, so a partial run is compared with
Mo and Codex on the same areas. No number in the write-up is typed by hand.

```sh
node bench/qa-bench/fill-results.mjs --reports qa-bench-october/reports/qa-army \
  --fixtures qa-bench-october/fixtures/oss --published qa-bench/results/2026-11-02.csv \
  --artifact <workflow run URL> --out results.md
```

A push to a `bench/qa-bench-dryrun-*` branch runs the whole workflow with a fake key and a dead model
address: one area of each app boots, hunts, saves and merges, and nothing is spent.

