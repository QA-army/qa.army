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

- **Comparable grading.** The published leaderboard was graded with the labels and grader at
  qa-bench commit `e77c72b` (1,396 labels). Run and grade at that commit for numbers that compare with
  it; later commits carry more labels.
- **What is submitted.** Only confirmed bugs: a repro test failed on the reported defect. Set
  `QA_ARMY_REPORT=all` to also submit unverified findings (higher recall, lower precision).
- **Model.** `QA_ARMY_MODEL` (default `openai/gpt-6.1-sol`, medium effort) drives the planner, the
  explorers and the repro runs. The closest published row is "Codex, GPT-6.1 Sol, e2e" (the same e2e
  explorer, orchestrated by Codex instead of QA.army's hunt).
- **Cost.** e2e's own estimate of explorer and repro model spend, plus planner tokens at the list
  prices in the harness's `model-pricing.ts`. A local browser adds no browser cost. E2B and grading
  are excluded, as for every agent.
- **Web access.** QA.army's explorers drive only the fixture and have no search tool. Run with
  `--prevent-cheating` as the harness recommends.
- **Runs.** The leaderboard runs each area three times per budget.

## Run it

```sh
git clone https://github.com/momentic-ai/qa-bench && cd qa-bench && git checkout e77c72b
pnpm install
# The harness's own variables: E2B_API_KEY, and OPENAI_API_KEY (or GRADING_BASE_URL) for the judge.
export OPENAI_API_KEY=...            # the judge, and QA.army's default model
npm ci --prefix /path/to/qa.army/packages/workflow/e2e/web

QA_BENCH_DIR=$PWD pnpm exec tsx /path/to/qa.army/bench/qa-bench/eval.mts \
  --agent qa-army --prevent-cheating --fixtures gitea/areas/labels --minutes 60
pnpm merge --fixtures gitea/areas/labels
```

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
