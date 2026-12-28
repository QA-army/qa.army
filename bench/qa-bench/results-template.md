<!--
Results write-up for QA.army on QA Bench. fill-results.mjs fills every {placeholder} from the graded
runs and the published CSV, so no number here is typed by hand. Read it through before it goes
anywhere: publishing needs Niranjan's yes.
-->

# QA.army on QA Bench: {headline}

QA.army, the open-source QA agent, found **{correct} of {scope}** in Momentic's QA Bench at
**{precision}% precision**, with 60 minutes per product area. On the same areas, the best published
entry, Mo, found {mo_correct} at {mo_precision}%.

| Agent | Matched bugs (of {ground_truth}) | Recall | Precision | Wrong findings | Cost per pass | Cost per matched bug |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **QA.army OSS** ({model}) | {qa_army_row} |
| Mo (Momentic) | {mo_row} |
| Codex, GPT-6.1 Sol, e2e | {codex_e2e_row} |
| Codex, GPT-6.1 Sol, Playwright MCP | {codex_mcp_row} |

Published rows: QA Bench `results/2026-11-02.csv`, 60-minute budget, average of 3 runs per area.
QA.army: {runs} run(s) per area, run {run_date}.

## How it was measured

- **Same bugs and same judge as the published rows.** QA.army ran on the leaderboard's own October
  fixtures (qa-bench commit `e77c72b`: the same apps, seed data, briefs and labels). Its reports were
  graded by that commit's grader, the same judge and model that scored Mo and Codex.
- **Same budget.** 60 minutes of wall-clock time per product area, started and stopped by the
  harness. The app runs on Docker on a GitHub runner.
- **What counts.** A finding is correct when the judge matches it to a labeled bug, and wrong when it
  matches a known non-bug. Findings that match neither do not change precision, for any agent.
- **Cost.** Model spend for exploring, reproducing and planning, at list prices. Grading is excluded,
  as for every agent. Each run was capped at ${max_usd}.
- **Everything is public.** The harness patch, the driver and the workflow are in `bench/qa-bench` of
  the QA.army repo. Raw reports for every area: {artifact_link}.

## What differs from the published runs

- QA.army ran {runs} time(s) per area; the leaderboard averages 3.
- The October apps ran on the current harness code (`b6dbcee`), which has the hook that adds an
  agent. The apps, seeds, briefs, labels and grader are the October ones.
- {other_differences}

## Per area

| App | Area | QA.army matched | QA.army precision | Mo matched | Mo precision |
| --- | --- | ---: | ---: | ---: | ---: |
{per_area_rows}

## Reproduce it

```sh
gh workflow run qa-bench.yml -f fixtures=oss-areas -f minutes=60 -f runs={runs} -f max_usd={max_usd}
```

Or locally with Docker: see `bench/qa-bench/README.md`.
