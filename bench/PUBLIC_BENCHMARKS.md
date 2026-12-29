# QA.army on Public Benchmarks

The public leaderboards QA.army is measured against, with the bar to beat, who holds it, and where QA.army stands today. Every figure below was checked at its source on **2026-12-25** (e2e-bench and the reliability numbers on 2026-12-28); read dates are listed per source because leaderboards move.

**Ground rules**

- A cell reads **not yet measured** until a run has finished and its results file is committed. We never put a projected or modeled number in a QA.army cell.
- Self-reported and self-run results are labeled as such, including ours.
- Benchmarks are grouped by what they actually prove. Only the first group is evidence that QA.army catches bugs. The device-layer group proves that [OpenDeviceRouter](https://github.com/QA-army/open-device-router) can drive real apps reliably, which is a precondition for QA, not QA itself.

## 1. Bug detection (QA value)

| Benchmark | Metric | Bar to beat | Held by | QA.army today | Caveat |
| :--- | :--- | ---: | :--- | :--- | :--- |
| [Momentic QA-Bench](https://github.com/momentic-ai/qa-bench) | Recall @ 60 min | **19.3%** (269.3 of 1,396 bugs) | Momentic Mo | not yet measured | Maintained by Momentic, who also build Mo. Model-judged matching. No documented outside-submission path, so a QA.army entry would be self-run with the published harness. |
| Momentic QA-Bench | Precision @ 60 min | **86.0%** | Codex + GPT-6.1 Sol + Playwright MCP | not yet measured | Mo is at 84.2%, Devin at 84.4%. |
| Momentic QA-Bench | Cost per matched bug @ 60 min | **$0.27** | Codex + GPT-6.1 Terra + agent-browser | not yet measured | Corrected from $0.80: that is GPT-6.1 Sol + Playwright MCP, the precision leader. Mo is $2.67. |
| [E2EBench](https://arxiv.org/abs/2408.01894) (ICSE 2025) | Feature coverage of generated E2E tests | **79%** average | AutoE2E | not yet measured | Measures how many app features a generated suite covers, not bugs caught. |
| [TestSprite benchmark](https://testsprite.com/) | "Bug-finding accuracy" | 94% (Claude Code Opus 5.5 and Codex GPT-6.1 Sol at 86%) | TestSprite | not comparable | Self-run, November 2026. No published dataset, metric definition or methodology, so it cannot be reproduced. Cited for context only; not a target. |

| Benchmark | Metric | Bar to beat | Held by | QA.army today | Caveat |
| :--- | :--- | ---: | :--- | :--- | :--- |
| [e2e-bench](https://github.com/e2e-inc/e2e-bench) ([leaderboard](https://e2e.com/bench)) | Balanced accuracy: buggy variants caught and clean/decoy variants passed, a variant counting only if all 3 attempts are right | **97.5%** overall | Gemini Helium (medium); GPT-6.3 Astra (high) is 93.7% | **77.5%** balanced accuracy (**80.0%** bugs caught), 95% CI 34.5–100.0%, Dashboard track (10 cases × 3 variants × 3 repeats = 90 attempts), Claude Opus 4.6, recorded 2026-12-29. See [E2E_BENCH.md](E2E_BENCH.md). | Not a like-for-like comparison: the leaderboard scores all tracks in upstream's E2B sandboxes, ours is the Dashboard track only, run on local loopback through QA.army's runtime against Amazon Bedrock. The interval is wide with 10 cases. Leaderboard read 2026-12-28 (generated 2026-12-21). |

e2e-bench is not comparable to QA-Bench recall or precision.

## 2. Web task execution

| Benchmark | Metric | Bar to beat | Held by | QA.army today | Caveat |
| :--- | :--- | ---: | :--- | :--- | :--- |
| [WebArena](https://leaderboard.steel.dev/leaderboards/webarena) | Task success (812 tasks) | **74.3%** (594 of 799 scored tasks) | WebTactix + DeepSeek V3.2 | not yet measured | Human baseline is 78.24%. WebTactix excludes 13 tasks as N/A. An 86.1% "top closed" figure circulating elsewhere could not be found on the leaderboard or in the papers we checked, so it is left out. (86.1% matches the top OSWorld-Verified score, which may be where the mix-up came from.) |
| [Online-Mind2Web](https://github.com/OSU-NLP-Group/Online-Mind2Web) | Task success on live websites (300 tasks, 136 sites) | **78.7%** human-evaluated; 97.0% best self-judged | Yutori Navigator (human eval); Browser Use Cloud bu-max (custom judge) | not yet measured | Scores depend heavily on the judge. Human evaluation is the cleanest comparison; most top rows use their own or an unstated judge and are self-reported. Steel board last updated 2026-10-11. |

## 3. Desktop computer use

| Benchmark | Metric | Bar to beat | Held by | QA.army today | Caveat |
| :--- | :--- | ---: | :--- | :--- | :--- |
| [OSWorld-Verified](https://leaderboard.steel.dev/leaderboards/osworld) | Task success, 369 desktop tasks | **86.1%** | Qwen3.8-Max (self-reported) | not yet measured | Human baseline 72.36% (original paper). Top rows are self-reported model results with differing step budgets. A newer OSWorld 2.0 with partial-credit scoring also exists. Only worth a run if QA.army tests desktop software. |

## 4. Device-layer reliability (OpenDeviceRouter)

These measure whether an agent can drive a real mobile app to finish a task. They do not measure regression detection, so results here are reported as OpenDeviceRouter reliability, never as a QA score.

| Benchmark | Metric | Bar to beat | Held by | QA.army today | Status |
| :--- | :--- | ---: | :--- | :--- | :--- |
| [MobileWorld](https://tongyi-mai.github.io/MobileWorld/) | Success rate, 201 tasks / 20 apps, 50-step cap | **82.1%** self-reported; on the board, Kimi K3 74.4% (GUI-only split, 117 tasks) | Qwen-UI-Agent (tech report) | not yet measured | **Target.** Live and accepting trajectory submissions. The paper's own best agentic framework was 51.7% (GPT-5 + UI-Ins-7B) and best end-to-end model 20.9% (Doubao-1.5-UI-TARS). No QA-agent entry exists yet. |
| [AndroidWorld](https://benchmarkingagents.com/androidworld/) | pass@1, 116 task templates / 20 apps | **100%** | Five self-reported entries, including Vostride agent-qa (gpt-6-sol); Artemis 99.1% | not yet measured | **Regression floor only.** Board archived in November 2026 as saturated and no longer accepts entries. |
| [AppControlBench](https://github.com/software-mansion/app-control-bench) | Completion, 60 iOS tasks (Bluesky, Element) | **97.5%** published best | haiku-4.5 (high) + argent | not yet measured | **Cite with caution.** The published benchmark is iOS-only. Vostride agent-qa claims 99.6% (114.5 of 115) by adding 55 Android tasks that are not part of the published benchmark, so that number is self-run and has no public board to check against. |

## 5. QA.army run reliability (our own numbers)

No public leaderboard covers this, so we publish our own: the same Test suite run many times on a pinned revision, reported with the raw results.

| Metric | Definition | QA.army today |
| :--- | :--- | :--- |
| Pass rate across repeats | Share of case variants that reach the expected verdict on every one of k repeats of an unchanged suite (pass^k) | **76.7%** at k=3 (23 of 30 variants), **87.8%** of single attempts right (79 of 90), **0 of 30** variants always wrong |
| Flake rate | Share of case variants whose verdict changes across repeats with no code change | **23.3%** (7 of 30: `invoice-sort` clean, `date-filter` clean/decoy, `audit-revoke` buggy, `mention` buggy/clean/decoy), 0 of 30 always wrong |
| Time per Run | p50 and p95 wall-clock time from dispatch to verified receipt | 65 s mean per attempt; p50 and p95 not recorded in summary JSON |
| Cost per Run | Model spend per Run, reported with the model and provider used | 376,997 tokens mean per attempt (374,781 cached), Claude Opus 4.6 on Amazon Bedrock; billed costUsd not reported by Bedrock adapter |

Source: [`e2e-bench.results.json`](e2e-bench.results.json) from the e2e-bench Dashboard run recorded 2026-12-29 (10 cases × clean/buggy/decoy × 3 repeats, local loopback). Only 3 of the 90 attempts ended with no verdict (down from 11 on 2026-12-19).

The `$0`-infra suites in [OPEN_BENCHMARKS.md](OPEN_BENCHMARKS.md) already measure single-component latency (for example the Chromium `e2e` Run at 319.7 ms warm p50). They are not end-to-end Run reliability and are not counted here.

## Sources and read dates

| Source | What it backs | Read |
| :--- | :--- | :--- |
| [e2e.com/bench](https://e2e.com/bench) and [e2e-inc/e2e-bench](https://github.com/e2e-inc/e2e-bench) | e2e-bench leaderboard and scoring rule | 2026-12-28 (generated 2026-12-21) |
| [momentic-ai/qa-bench README](https://github.com/momentic-ai/qa-bench) | QA-Bench leaderboard, 1,396 bugs across Gitea (476), Metabase (464), Twenty (374), Saleor (82) | 2026-11-04 copy |
| [Feature-Driven End-To-End Test Generation, ICSE 2025](https://conf.researchr.org/details/icse-2025/icse-2025-research-track/61/Feature-Driven-End-To-End-Test-Generation) | AutoE2E 79% feature coverage on E2EBench | 2026-12-25 |
| [testsprite.com](https://testsprite.com/) | TestSprite 94% claim and its 86% comparison | 2026-12-25 |
| [Steel WebArena leaderboard](https://leaderboard.steel.dev/leaderboards/webarena) | WebArena standings, human baseline | updated 2026-10-11 |
| [MobileWorld site](https://tongyi-mai.github.io/MobileWorld/) and [paper](https://arxiv.org/abs/2512.19432) | Task count, step cap, submission path, paper baselines | 2026-12-25 |
| [Qwen-UI-Agent technical report](https://huggingface.co/papers/2607.28227) | 82.1% on MobileWorld (self-reported) | 2026-11-18 copy |
| [benchmarkingagents.com AndroidWorld](https://benchmarkingagents.com/androidworld/) | Archive notice, 100% entries, Artemis, Midscene | 2026-11-18 |
| [vostride.com AndroidWorld page](https://vostride.com/benchmark/android-world) and [vostride/agent-qa](https://github.com/vostride/agent-qa) | agent-qa's AndroidWorld and AppControlBench claims | 2026-12-25 |
| [Steel Online-Mind2Web leaderboard](https://leaderboard.steel.dev/leaderboards/online-mind2web) | Online-Mind2Web standings and judge methods | updated 2026-10-11 |
| [Steel OSWorld leaderboard](https://leaderboard.steel.dev/leaderboards/osworld) and [Yutori OSWorld 2.0](https://yutori.com/leaderboards/osworld-2) | OSWorld-Verified standings, human baseline, OSWorld 2.0 | updated 2026-10-11 |
| [software-mansion/app-control-bench](https://github.com/software-mansion/app-control-bench) | AppControlBench scope and published matrix | 2026-11-09 copy |
