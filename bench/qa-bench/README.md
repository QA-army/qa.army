# QA.army on Momentic's QA Bench

[QA Bench](https://github.com/momentic-ai/qa-bench) grades QA agents' bug reports against 1,396
human-reviewed bugs in 20 areas of Gitea, Metabase, Twenty and Saleor. It is the public benchmark
that backs a bug-detection claim: recall at 60 minutes, precision, and cost per correct finding.

[`qa-army-agent.mts`](qa-army-agent.mts) adds QA.army to the harness as an extra agent, through
the harness's own `runFullAppCli(argv, { agents })` hook. The harness, its fixtures, its brief and its
grader are not modified. For each run the harness starts the fixture and the clock; the agent runs
one self-hosted bug hunt ([`packages/hunt`](../../packages/hunt)) with the brief's inputs (URL,
accounts, area scope and entry points, responsive widths when the area asks for them) and saves the
confirmed bugs as `report.json` in the format the harness's Codex reader grades.

Status: **not yet run**. No QA.army result on QA Bench has been measured.

## Method

- **Which harness.** The driver needs the harness's extra-agent hook, which arrived after the
  leaderboard's grading commit `e77c72b`. Runs use qa-bench `b6dbcee` (Dec 23, 2026). Its labels have
  been reviewed further since `e77c72b` (the Gitea labels area has 30 labels there, against 32 at
  `e77c72b`), so a number from it compares with the leaderboard only approximately. A publishable
  comparison needs the baselines regraded on the same labels, or the driver ported to `e77c72b`.
- **Fixtures on local Docker.** [`local-docker.patch`](local-docker.patch) adds
  `QA_BENCH_FIXTURE_HOST=local-docker` to the harness: the same compose files, seed and environment
  that it sends to E2B run on the local Docker host instead, served at `http://127.0.0.1:<port>`.
  Nothing else in the harness changes. This avoids E2B, whose free tier stops sessions at one hour.
- **What is submitted.** Only confirmed bugs: a repro test failed on the reported defect. Set
  `QA_ARMY_REPORT=all` to also submit unverified findings (higher recall, lower precision).
- **Model.** `QA_ARMY_MODEL` (default `openai/gpt-6.1-sol`, medium effort) drives the planner, the
  explorers and the repro runs. The closest published row is "Codex, GPT-6.1 Sol, e2e" (the same e2e
  explorer, orchestrated by Codex instead of QA.army's hunt).
- **Cost.** e2e's own estimate of explorer and repro model spend, plus planner tokens at the list
  prices in the harness's `model-pricing.ts`. A local browser adds no browser cost. E2B and grading
  are excluded, as for every agent.
- **Web access.** QA.army's explorers drive only the fixture and have no search tool. The harness's
  `--prevent-cheating` flag applies only to its coding agents.
- **Runs.** The leaderboard runs each area three times per budget.

## Run it

On GitHub: push to a `bench/qa-bench-*` branch, or dispatch
[`qa-bench.yml`](../../.github/workflows/qa-bench.yml) by hand. It reads `OPENAI_API_KEY` (required,
for the judge) and the key for `QA_ARMY_MODEL` from the repository's secrets, runs on a GitHub runner,
writes the comparison to the job summary and keeps every raw output as an artifact for 30 days.

Locally:

```sh
git clone https://github.com/momentic-ai/qa-bench && cd qa-bench && git checkout b6dbcee
git apply /path/to/qa.army/bench/qa-bench/local-docker.patch
pnpm install
npm ci --prefix /path/to/qa.army/packages/workflow/e2e/web
npx --prefix /path/to/qa.army/packages/workflow/e2e/web @e2e-dev/web install chromium
export OPENAI_API_KEY=...            # the judge, and QA.army's default model

QA_BENCH_DIR=$PWD QA_BENCH_FIXTURE_HOST=local-docker pnpm exec tsx /path/to/qa.army/bench/qa-bench/eval.mts \
  --agent qa-army --fixtures gitea/areas/labels --minutes 60
pnpm merge --fixtures gitea/areas/labels
```

`QA_BENCH_DOCKER="sudo docker"` runs Docker through sudo. The harness's `--prevent-cheating` flag is
for coding agents only; QA.army's explorers have no search tool and drive only the fixture.

| Variable | Default | Meaning |
| --- | --- | --- |
| `QA_ARMY_MODEL` | `openai/gpt-6.1-sol` | Model for planner, explorers and repro runs |
| `QA_ARMY_EFFORT` | `medium` for OpenAI | Reasoning effort |
| `QA_ARMY_PLANNER_MODEL` | `QA_ARMY_MODEL` | A different model for charters and repro plans |
| `QA_ARMY_CONCURRENCY` | `4` | Explorers and repro runs at once |
| `QA_ARMY_REPORT` | `confirmed` | `all` also submits unverified findings |
| `QA_ARMY_VIDEO` | `1` | `0` records no videos (needs no ffmpeg) |
| `QA_ARMY_CDP_ENDPOINT` | none | Drive a hosted browser instead of local Chromium |

Raw outputs stay in each run's report directory: `qa-army-hunt-input.json` (no passwords),
`hunt/hunt-report.json`, `report.json` and `cost.json`, beside the harness's own grading files.
