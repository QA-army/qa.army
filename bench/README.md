# `qa-bench` & QA.army Benchmarks

Reproducible benchmark suites for QA.army, published at the [QA.army Benchmarks Observatory](https://www.qa.army/benchmarks) ([Documentation](https://docs.qa.army/reference/benchmarks) · [Raw JSON](https://www.qa.army/proof/benchmarks.json)).

## Evidence Tiers (Never Mixed)

| Tier | Suite | Samples | Scope |
| --- | --- | --- | --- |
| **Deterministic Capability Model** | `qa-bench` (`runner.mjs`) | 12 scenarios (`suites/core-scenarios.json`) | Multi-screen defect recall, false-positive suppression, 0-LLM repeat replay, memory contract, burst slot model |
| **Hardware-Measured** | `macos-boot-bench` (`macos-boot-bench.mjs`) | 1 cold + 3 warm on `darwin/arm64` | Physical Apple Silicon startup across Temporal, Hermes, `e2e` + Chromium, Midscene, and `odr sweep` |
| **CI-Verified Live Runs** | `OpenDeviceRouter` (`odr`) | 85 GitHub Actions samples | Full mobile SDK session latency and cold boot times on `ubuntu-24.04` & `macos-15` ([opendevicerouter.com/bench](https://opendevicerouter.com/bench)) |

## 1. `qa-bench` Scorecard (Deterministic Capability Model)

Compares `e2e-vanilla`, `vostride-agent-qa`, and `qa-army-adr007` across the core scenario matrix (`suites/core-scenarios.json`: `9` web, `1` Android, `1` iOS, `1` API):

- **`web-benchmark`**: adversarial DOM surfaces (shadow DOM, nested iframes, native dialogs).
- **`bug-garden`**: planted defects requiring AppMap frontier reachability, skeptical personas, and false-positive trap rejection.
- **`explore-bench`**: explorer artifact traps vs real regressions.
- **`mobile-benchmark`**: Android permission sheets and iOS payment sheets.
- **`self-healing` & `memory-learning`**: `.e2e/cache/` 0-LLM repeat replay, session-start pinned `RunContext`, mandatory session-end `qa.hermes-memory-receipt.v1`, and secret scrubbing.
- **`api-contract`**: read-only OpenAPI coverage and tenant-isolation checks.

| Harness | F1 (P / R) | FP | 0-LLM Repeat Savings | 5,000-Run Burst P95 | Memory Contract | Verified Fix |
| :--- | ---: | ---: | ---: | ---: | :--- | :--- |
| `e2e-vanilla` | 0.000 (0.00 / 0.00) | 3 | 100% (`strict-0-llm`) | 840s (`20w`) | None | No |
| `vostride-agent-qa` | 0.000 (0.00 / 0.00) | 1 | 68% (`healing-llm`) | 13146s (`313w`) | Read-only (unverified) | No |
| `qa-army-adr007` | 1.000 (1.00 / 1.00) | 0 | 100% (`strict-0-llm`) | 42s (`1w`) | Pinned + Receipt + Scrub | Yes |

## 2. Apple Silicon (`desktop-macos-arm64`) Stack Boot-Up (Hardware-Measured)

See [MACOS_BOOT_BENCH.md](MACOS_BOOT_BENCH.md) and [macos-boot-bench.results.json](macos-boot-bench.results.json) (recorded `2026-12-14T11:54:03.100Z` on `darwin/arm64`, macOS `27.0`, Node `v26.8.1`):

- One-time cold bootstrap: **448.01 ms** local Temporal server, **348.93 ms** workflow bundle compile (**2,198.89 ms** total full cold boot).
- Total stack iteration (Worker + Workflow + `odr sweep`): **1,401.95 ms** cold → **774.70 ms** warm median p50 (**794.07 ms** p95, `-44.7%`).

## Commands

```sh
npm run build:packages
npm run bench
npm run bench:summarize
npm test --workspace @qa-army/bench
npm run bench --workspace @qa-army/bench
node bench/runner.mjs --markdown
node bench/runner.mjs --out /tmp/qa-bench-out
node bench/runner.mjs --compare /tmp/qa-bench-out/report.json --markdown
node bench/macos-boot-bench.mjs --out /tmp/macos-boot.json
```

See [OPEN_BENCHMARKS.md](OPEN_BENCHMARKS.md) for the live `$0`-infra measured scorecard, [results/](results/) for raw JSON outputs, and [badges/](badges/) for the generated SVG badges.
