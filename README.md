<p align="center">
  <a href="https://www.qa.army/" target="_blank">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img alt="QA.army Logo" src=".github/assets/logo-light.svg" width="280"/>
  </picture>
  </a>
</p>

<p align="center">
<a href="LICENSE">
  <img src="https://img.shields.io/badge/License-AGPL%203.0-blue.svg" alt="License: AGPL-3.0-only">
</a>
<a href="NOTICE">
  <img src="https://img.shields.io/badge/Workspace_Packages-MIT-111111.svg" alt="Workspace Packages: MIT">
</a>
<!-- E2E_BENCH_BADGE:START -->
<a href="#-benchmarks" title="Self-run dashboard track, not official leaderboard"><img src="https://img.shields.io/badge/e2e_bench-77.5%25_(self--run_dashboard)-ca8a04.svg" alt="e2e bench: 77.5% (self-run dashboard track, not official leaderboard)"></a><br><sub>e2e-bench: self-run dashboard track, not official leaderboard</sub>
<!-- E2E_BENCH_BADGE:END -->
</p>

<p align="center">
  <a href="bench/runner.mjs" title="qa-bench 12-scenario scorecard (bench/results/qa-bench.json)"><img src="bench/badges/qa-bench.svg" alt="qa-bench F1"></a>
  <a href="bench/suites/chromium-e2e-run.mjs" title="Headless Chromium e2e Run + WebM replay (bench/results/chromium-e2e-run.json)"><img src="bench/badges/chromium-e2e-run.svg" alt="Chromium e2e Run"></a>
  <a href="bench/suites/cdp-multi-bug.mjs" title="CDP passive perf/memory multi-bug capture (bench/results/cdp-multi-bug.json)"><img src="bench/badges/cdp-multi-bug.svg" alt="CDP Multi-Bug"></a>
  <a href="bench/suites/e2e-cache-replay.mjs" title=".e2e/cache/ 0-LLM pack/unpack & secret scrub (bench/results/e2e-cache-replay.json)"><img src="bench/badges/e2e-cache-replay.svg" alt="0-LLM Cache"></a>
  <a href="bench/suites/receipt-verify.mjs" title="Offline SHA-256 receipt verification & tamper rejection (bench/results/receipt-verify.json)"><img src="bench/badges/receipt-verify.svg" alt="Receipt Verify"></a>
  <a href="bench/suites/temporal-durable-run.mjs" title="Temporal + PGlite + Chromium durable Run (bench/results/temporal-durable-run.json)"><img src="bench/badges/temporal-durable-run.svg" alt="Temporal + PGlite"></a>
  <a href="bench/macos-boot-bench.mjs" title="Apple Silicon stack boot benchmark (bench/macos-boot-bench.results.json)"><img src="bench/badges/macos-boot.svg" alt="macOS Stack p50"></a>
  <br />
  <sub>Reproducible <code>$0</code>-infra benchmarks: <a href="bench/OPEN_BENCHMARKS.md"><strong>Scorecard</strong></a> · <a href="bench/results/summary.json"><strong>Measured JSON</strong></a> · <a href=".github/workflows/benchmarks.yml"><strong>CI Workflow</strong></a></sub>
</p>

<div align="center">
  <strong>
    Self-hosted QA platform that verifies your app and coding-agent diffs in real browsers — with video replays and offline-verifiable SHA-256 receipts.
  </strong>
  <br />
  <sub>
    Local web UI, durable Temporal workflows, Playwright/<code>e2e</code> + Midscene vision runners, and MCP for Claude Code, Codex, and Cursor. One <code>docker compose up</code> — no account or API key required.
  </sub>
</div>

<p align="center">
  <br />
  <a href="#try-locally-no-account-no-api-key"><strong>Try locally »</strong></a>
  ·
  <a href="https://docs.qa.army" rel="dofollow"><strong>Explore the docs »</strong></a>
  ·
  <a href="https://www.qa.army/benchmarks"><strong>Benchmarks Observatory »</strong></a>
  <br />
</p>

<p align="center">
  <a href="https://github.com/QA-army/qa.army/issues">GitHub Issues</a>
  ·
  <a href="packages/contracts/openapi.json">OpenAPI Spec</a>
  ·
  <a href="https://discord.gg/8RVerm2eF">Join Our Discord</a>
  ·
  <a href="https://app.qa.army">Optional Cloud</a><br />
</p>
<p align="center">
  <a href="https://github.com/QA-army/cli">CLI (qa-army)</a>
  ·
  <a href="https://github.com/QA-army/mcp">MCP Server</a>
  ·
  <a href="https://github.com/QA-army/skills">Agent Skills</a>
  ·
  <a href="https://github.com/QA-army/open-device-router">OpenDeviceRouter</a>
</p>

## Try locally (no account, no API key)

Requires **Git**, **Node.js 24.8+**, and **Docker** (Engine 27+ or Desktop with Compose 2.24+).

### 1. Boot the stack and run your first browser test

```sh
git clone https://github.com/QA-army/qa.army.git
cd qa.army
npm ci
docker compose up -d --build --wait
QA_ARMY_OUT=first-run npm run quickstart
```

Open `http://127.0.0.1:4300` (Workspace UI), `http://127.0.0.1:4400` (API / OpenAPI), or `http://127.0.0.1:8233` (Temporal UI).

### 2. Verify the Run receipt offline

```sh
./node_modules/.bin/qa-army-verify-receipt \
  --receipt first-run/receipt.json \
  --evidence first-run/evidence \
  --revision "$(git rev-parse HEAD)" \
  --artifact-digest "$(shasum -a 256 docs/quickstart/sample-app/index.html | cut -d' ' -f1)"
```

Changing even 1 byte in `first-run/evidence/` fails verification with exit code `1`.

To trigger an intentional failure (`?break=1`), capture the failure screenshot and WebM replay, and verify the failed receipt:

```sh
QA_ARMY_BREAK=1 QA_ARMY_OUT=broken-run npm run quickstart
```

### No Docker? Run the offline receipt check only

```sh
git clone https://github.com/QA-army/qa.army.git && cd qa.army
npm ci
npm run verify:receipt
```

### Teardown & next steps

- Stop containers and remove local Postgres volumes with `docker compose down -v`.
- If ports `4300`, `4301`, `4400`, or `8233` are busy, override `QA_ARMY_UI_PORT`, `QA_ARMY_SAMPLE_PORT`, `QA_ARMY_API_PORT`, or `QA_ARMY_TEMPORAL_UI_PORT` in `.env`.
- Model keys are optional. Add your own LLM or vision keys only for plain-language planning or Midscene vision steps ([`docs/midscene.md`](docs/midscene.md)), or use [QA.army Cloud](https://app.qa.army) for managed runs and GitHub PR checks.

Guides: [docs.qa.army](https://docs.qa.army) · [Configuration](docs/configuration.md) · [Devices](docs/devices.md) · [Test Accounts](docs/test-accounts.md) · [Verification](docs/verification.md)

<br />

<p align="center"><strong>Test across:</strong></p>
<div class="flex" align="center">
  <img alt="Web Browsers" title="Web Browsers" src=".github/platforms/web.svg" width="32">
  <img alt="iOS Simulator" title="iOS Simulator" src=".github/platforms/ios.svg" width="32">
  <img alt="Android Emulator" title="Android Emulator" src=".github/platforms/android.svg" width="32">
  <img alt="Desktop" title="Desktop" src=".github/platforms/desktop.svg" width="32">
  <img alt="GitHub Pull Requests" title="GitHub Pull Requests" src=".github/platforms/github-pr.svg" width="32">
  <img alt="Vercel Previews" title="Vercel Previews" src=".github/platforms/vercel.svg" width="32">
  <img alt="Localhost Dev Servers" title="Localhost Dev Servers" src=".github/platforms/localhost.svg" width="32">
  <img alt="Temporal Workflows" title="Temporal Workflows" src=".github/platforms/temporal.svg" width="32">
  <img alt="e2e Runner" title="e2e Runner" src=".github/platforms/e2e.svg" width="32">
  <img alt="Midscene Vision" title="Midscene Vision" src=".github/platforms/midscene.svg" width="32">
  <img alt="OpenDeviceRouter" title="OpenDeviceRouter" src=".github/platforms/odr.svg" width="32">
</div>

<p align="center"><strong>With your favorite AI agent:</strong></p>
<div class="flex" align="center">
  <a href="#test-this-diff-from-your-coding-agent" title="Claude Code"><img alt="Claude Code" src=".github/agents/claude-code.svg" width="32"></a>
  <a href="#test-this-diff-from-your-coding-agent" title="Codex"><img alt="Codex" src=".github/agents/codex.svg" width="32"></a>
  <a href="#test-this-diff-from-your-coding-agent" title="Cursor"><img alt="Cursor" src=".github/agents/cursor.svg" width="32"></a>
  <a href="https://github.com/QA-army/skills" title="GitHub Copilot"><img alt="GitHub Copilot" src=".github/agents/copilot.svg" width="32"></a>
  <a href="#test-this-diff-from-your-coding-agent" title="Hermes Agent"><img alt="Hermes Agent" src=".github/agents/hermes.svg" width="32"></a>
  <a href="https://github.com/QA-army/skills" title="OpenClaw"><img alt="OpenClaw" src=".github/agents/openclaw.svg" width="32"></a>
  <a href="https://mcp.qa.army/mcp" title="MCP Server"><img alt="MCP Server" src=".github/agents/mcp-server.svg" width="32"></a>
  <a href="https://github.com/QA-army/cli" title="qa-army CLI"><img alt="qa-army CLI" src=".github/agents/qa-army-cli.svg" width="32"></a>
</div>

<br />

## 🔌 See the leading QA.army features

https://github.com/user-attachments/assets/bb749132-b69f-4361-a49c-48ae956f197c

## ✨ Features

| ![Projects & Flows — Saved Tests & Groups](.github/assets/features/project-flows.png) | ![Run Detail — Live Execution Transcript](.github/assets/features/run-live.png) |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| ![Product Memory — Approved Facts & Clarifications](.github/assets/features/product-memory.png) | ![GitHub PR Check — Verifiable Evidence Comment](.github/assets/features/github-pr-check.jpg) |

<br />

# Intro

- **Plain-language end-to-end tests across Web, Mobile, and Desktop** — write readable steps powered by deterministic [`e2e`](https://e2e.com/docs) and [`Midscene`](https://midscenejs.com/) visual runners instead of brittle CSS/XPath selectors.
- **Verifiable Run evidence & offline receipts** — every Run records step screenshots, transcripts, console/network logs, WebM/MP4 replays, and a SHA-256 receipt you can verify offline with `qa-army-verify-receipt`.
- **Testing Memory & Screengraph AppMap** — pin approved workspace facts, test-account bindings, and skills per revision so agents stop re-guessing routes, and inspect observed screen coverage and frontier gaps.
- **Optional device routing via OpenDeviceRouter (`odr`, MIT):** route across local Chromium, Xcode iOS Simulators, Android Emulators, public CI runners, and configured cloud accounts.
- **Built for coding agents** — trigger PR diff regression + dynamic checks straight from Claude Code, Codex, Cursor, or CI using the local CLI, OpenAPI server, or stdio MCP server.

## Tech Stack

- **Monorepo:** npm workspaces (Node.js 24)
- **Web UI:** Svelte 5 + Vite (`apps/ui`)
- **API & Storage:** Node.js HTTP / OpenAPI server + PostgreSQL 17 (`apps/api`, `packages/contracts`)
- **Durable Orchestration:** Temporal (`apps/worker`, `packages/workflow`)
- **Runners & Device Routing:** `e2e` (Apache-2.0), `Midscene` (MIT), Playwright, and `OpenDeviceRouter` (`odr`, MIT)
- **Offline Verification:** Standalone SHA-256 receipt verifier (`packages/receipt`)

## Quick Start

See [Try locally (no account, no API key)](#try-locally-no-account-no-api-key) above.

<details id="test-this-diff-from-your-coding-agent">
<summary><strong>Connect your coding agent ("test this diff" via local CLI / stdio MCP)</strong></summary>

The local stdio MCP server (`apps/cli/local-mcp.mjs`) and `npm run pr:test` CLI talk only to your loopback API (`http://127.0.0.1:4400`).

1. Export a private context directory and enable the read-only context mount on Compose:

   ```sh
   export QA_ARMY_PR_CONTEXT_DIR="$HOME/.local/share/qa-army/pr-context"
   mkdir -p -m 700 "$QA_ARMY_PR_CONTEXT_DIR"
   export QA_ARMY_PR_UID="$(id -u)" QA_ARMY_PR_GID="$(id -g)"
   export QA_ARMY_PR_LOOPBACK_PROXY_IP="$(docker inspect "$(docker compose ps -q api)" --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}')"
   docker compose -f compose.yaml -f compose.pr-agent.yaml up -d --wait api
   ```

2. Point your coding agent's MCP config at `apps/cli/local-mcp.mjs` and ask it to **test this diff**:

   ```json
   {
     "mcpServers": {
       "qa-army-oss": {
         "command": "node",
         "args": ["/absolute/path/to/qa.army/apps/cli/local-mcp.mjs"],
         "env": {
           "QA_ARMY_PR_JOB": "/absolute/path/to/trusted/job.json",
           "QA_ARMY_API": "http://127.0.0.1:4400"
         }
       }
     }
   }
   ```

3. Or submit a PR diff directly from the CLI against a `coverage.json` rule file:

   ```sh
   git diff --binary --no-ext-diff "$BASE_SHA" "$HEAD_SHA" > changes.patch
   npm run --silent pr:test -- --pr 'owner/repository#42' \
     --diff changes.patch --candidate build.json --coverage coverage.json
   ```

</details>

## 📊 Benchmarks

QA.army separates benchmark evidence into distinct tiers across the [Benchmarks Observatory](https://www.qa.army/benchmarks), [Docs Reference](https://docs.qa.army/reference/benchmarks), and [Open Benchmarks Scorecard](bench/OPEN_BENCHMARKS.md) (executed on every push to `main` via [`.github/workflows/benchmarks.yml`](.github/workflows/benchmarks.yml) with `npm run bench`):

<!-- E2E_BENCH:START -->
<!-- Generated by `node bench/e2e-bench-summarize.mjs`. Do not edit by hand. -->

| Evidence Tier | Track | Runner & Model | Balanced Accuracy (95% CI) | Bugs Caught | Clean Passed | Decoys Passed | Attempts | Details |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **Live `e2e-bench`** | Dashboard (10 cases) | `qa.army` (`e2e@0.26.1`, `anthropic.claude-opus-4-6-v1`) | **77.5%** (34.5%–100.0%) | 80.0% | 70.0% | 80.0% | 90 (3×3) | [Report](bench/E2E_BENCH.md) · [JSON](bench/e2e-bench.results.json) |
<!-- E2E_BENCH:END -->

- **Live `$0`-Infra Execution & Verification (`bench/OPEN_BENCHMARKS.md`):**
  - **Chromium `e2e` Run + WebM Replay ([script](bench/suites/chromium-e2e-run.mjs) · [JSON](bench/results/chromium-e2e-run.json)):** `319.7 ms` warm p50 (`516.3 ms` cold), `13,998` bytes WebM decoded (`800x450`), origin isolation & cleanup verified.
  - **CDP Multi-Bug Passive Sensor ([script](bench/suites/cdp-multi-bug.mjs) · [JSON](bench/results/cdp-multi-bug.json)):** `3/3` seeded bug kinds (`HTTP_5XX`, `MEMORY_REGRESSION`, `ASSERTION_FAILED`) caught in 1 Run (`3,986 ms`), `2/2` multi-fail captured, `0` clean false positives.
  - **`.e2e/cache/` 0-LLM Pack/Unpack ([script](bench/suites/e2e-cache-replay.mjs) · [JSON](bench/results/e2e-cache-replay.json)):** `238.5 ops/s` (`4.10 ms` p50), `256`-file LRU cap verified, `6/6` credential leaks blocked, `0` repeat LLM calls.
  - **Offline SHA-256 Receipt Verification ([script](bench/suites/receipt-verify.mjs) · [JSON](bench/results/receipt-verify.json)):** `6,572 ops/s` directory verification (`115,207 ops/s` in-memory), `6/6` tamper vectors rejected.
  - **Temporal + `PGlite` Durable Run ([script](bench/suites/temporal-durable-run.mjs) · [JSON](bench/results/temporal-durable-run.json)):** `468.1 ms` warm p50 (`532.2 ms` cold) end-to-end `testRunWorkflow` + Chromium + receipt verification + `PGlite` persistence.
- **Deterministic Capability Model (`qa-bench`, modeled, not a live run):** Reproducible 12-scenario matrix ([`bench/runner.mjs`](bench/runner.mjs) · [JSON](bench/results/qa-bench.json)) comparing `qa-army-adr007` (`1.000` F1, `0` FP, `100%` 0-LLM repeat replay savings, `1`-wave 5,000-slot burst model, `Pinned + Receipt + Scrub`, Verified Fix) against `e2e-vanilla` and `vostride-agent-qa`. See [bench/README.md](bench/README.md).
- **Hardware-Measured (`desktop-macos-arm64` Boot):** Recorded on Apple Silicon (`darwin/arm64`) across Temporal, Hermes Agent, `e2e` + Chromium, Midscene, and `odr sweep` — cutting stack iteration from `1,401.95 ms` cold to `774.70 ms` warm median p50 (`-44.7%`). See [bench/MACOS_BOOT_BENCH.md](bench/MACOS_BOOT_BENCH.md).
- **CI-Verified Live Runs (`OpenDeviceRouter`):** `85` public GitHub Actions samples across mobile sessions (`48.0 s` Android, `162.4 s` iOS median to first frame, `0` dropped / `0` missed screenshots across `303` frames) and cold boots (`33.2 s` Android, `89.3 s` iOS). See [opendevicerouter.com/bench](https://opendevicerouter.com/bench).

### Public leaderboards

How QA.army compares on the public benchmarks a technical reader will check us against. A QA.army cell reads **not yet measured** until a finished run's results are committed; we never fill it with a modeled number. The two filled cells both come from one recorded run (2026-12-29, Claude Opus 4.6 on Amazon Bedrock, 90 attempts). Only the bug-detection rows are evidence that QA.army catches regressions. The device-layer rows measure whether [OpenDeviceRouter](https://github.com/QA-army/open-device-router) can drive real apps, which QA depends on but is not QA. Full caveats, corrections and sources: [bench/PUBLIC_BENCHMARKS.md](bench/PUBLIC_BENCHMARKS.md).

| Benchmark | What it proves | Bar to beat (holder) | QA.army |
| :--- | :--- | :--- | :--- |
| [e2e-bench](https://github.com/e2e-inc/e2e-bench) Dashboard track | Bug detection | 97.5% overall (Gemini Helium); GPT-6.3 Astra high is 93.7% overall | **77.5%** balanced accuracy (**80.0%** bugs caught), 95% CI 34.5–100.0%, 90 attempts, Dashboard track only ([report](bench/E2E_BENCH.md), 2026-12-29) |
| [QA-Bench](https://github.com/momentic-ai/qa-bench) recall @ 60 min | Bug detection | 19.3%, 269 of 1,396 bugs (Momentic Mo) | not yet measured |
| QA-Bench precision @ 60 min | Bug detection | 86.0% (Codex + GPT-6.1 Sol + Playwright MCP) | not yet measured |
| QA-Bench cost per matched bug | Bug detection | $0.27 (Codex + GPT-6.1 Terra + agent-browser) | not yet measured |
| [E2EBench](https://arxiv.org/abs/2408.01894) feature coverage | Test-suite coverage | 79% (AutoE2E, ICSE 2025) | not yet measured |
| [TestSprite](https://testsprite.com/) bug-finding accuracy | Bug detection, self-run | 94% (TestSprite's own benchmark, no public method) | not comparable |
| [WebArena](https://leaderboard.steel.dev/leaderboards/webarena) task success | Web execution | 74.3% (WebTactix + DeepSeek V3.2); human 78.24% | not yet measured |
| [Online-Mind2Web](https://github.com/OSU-NLP-Group/Online-Mind2Web) task success | Live-web execution | 78.7% human-evaluated (Yutori Navigator) | not yet measured |
| [OSWorld-Verified](https://leaderboard.steel.dev/leaderboards/osworld) task success | Desktop execution | 86.1% self-reported (Qwen3.8-Max); human 72.36% | not yet measured |
| [MobileWorld](https://tongyi-mai.github.io/MobileWorld/) success rate | Device layer (ODR), live board | 82.1% self-reported (Qwen-UI-Agent) | not yet measured |
| [AndroidWorld](https://benchmarkingagents.com/androidworld/) pass@1 | Device layer (ODR), board closed | 100%, saturated and archived Nov 2026 | not yet measured |
| [AppControlBench](https://github.com/software-mansion/app-control-bench) completion | Device layer (ODR), iOS only | 97.5% published (haiku-4.5 + argent) | not yet measured |
| QA.army run reliability | Pass rate across repeats, flake rate, time and cost per Run | our own numbers, no public board | **76.7%** of 30 case variants right on all 3 repeats (**87.8%** single-attempt `79/90`, **0/30** always wrong), 23.3% flaky, 65 s per attempt ([details](bench/PUBLIC_BENCHMARKS.md#5-qaarmy-run-reliability-our-own-numbers), from the 2026-12-29 e2e-bench run) |

## Support QA.army

- **Star the repository** to follow releases and help other engineering teams discover QA.army.
- **Community & Support:** join our [Discord](https://discord.gg/8RVerm2eF) to ask questions, share setups, and discuss QA.army.
- **Contribute:** read [AGENTS.md](AGENTS.md), run `npm run verify:contracts && npm run verify:receipt && npm run check:ui`, and open a pull request.
- **Sponsorship & Sovereign Deployments:** reach out at [hello@qa.army](mailto:hello@qa.army) or explore air-gapped on-prem / private-VPC deployments by [Perirun](https://perirun.com).

<br />
<br />

## QA.army Cloud vs. Open-source

Choose [QA.army Cloud](https://www.qa.army/) as your managed verification layer above AWS and Vercel deploys, or deploy QA.army Open-source on your own infrastructure above `e2e` and Playwright. Both share the same core Test, Run, Memory, and SHA-256 Receipt contract.

| Area | QA.army Cloud | QA.army Open-source (self-hosted) |
|---|---|---|
| **Cost** | **Free** (`10` saved Tests + `100` Cloud Runs/mo renewing monthly, no credit card) · **Hobby** `$39/mo` (`150` Runs/mo) · **Startup** `$249/mo` (`750` Runs/mo; launch offer `$149/mo` for the first 20 teams) · **Boost** `$499/mo` (`3,000` Runs/mo) | Free forever (`AGPL-3.0-only` root, `MIT` workspace packages per `NOTICE`); you pay only for your own infra |
| **Setup time** | Sign up at [app.qa.army](https://app.qa.army), connect a repo or preview URL, and run in minutes | Deploy via Docker Compose on macOS or Linux (`arm64` / `amd64`) with Postgres & Temporal |
| **Hosting & data** | Managed AWS `us-west-2` infrastructure | Runs on your own laptop, CI runner, or private server; data never leaves your environment |
| **Saved Tests & team seats** | Unlimited seats (`$0` seat tax); `10` saved Tests on Free, unlimited on Hobby / Startup / Boost | Unlimited saved Tests and unlimited local usage |
| **Monthly Cloud Runs & Retention** | `100` Runs/mo (`2` managed concurrent, `30d` retention) on Free · `150` (`2` managed, `90d`) on Hobby · `750` (`5` managed, `180d`) on Startup · `3,000` (`15` managed, `365d`) on Boost · **BYOK concurrency uncapped across all plans** | Unlimited local Runs & uncapped local concurrency |
| **GitHub PR checks & Verified Fix Draft PRs** | Automatic PR regression + diff dynamic checks, `@qa.army` signup/OTP inboxes, and Verified Fix Draft PRs | Local `pr:test` CLI and `qa-army-oss` stdio MCP server against your own checkouts |
| **Browser & mobile execution** | Managed shared warm Graviton pool or isolated 24/7 EC2 Boost agent | Local Chromium in Compose, host iOS/Android simulators, and free-tier clouds via `odr` |
| **AI models & keys** | Managed by QA.army (included per plan) | Bring your own LLM / vision model keys (`e2e` & `Midscene`); no platform markup |
| **Testing Memory & Screengraph** | Included, with flaky-vs-regression triage & PostHog prod scouting on higher tiers | Included (`apps/api`, `apps/ui`, `packages/workflow`) |
| **Offline verifiable receipts** | Full video, DOM, console, network, and receipt artifacts | Included (`qa-army-verify-receipt`) |
| **Agentic surfaces (CLI, MCP, Skills)** | Included, hosted MCP & `qa-army` CLI (`QA-army/cli`, `QA-army/mcp`, `QA-army/skills`) | Included, local `apps/cli/local-mcp.mjs` and OpenAPI server |
| **Updates, backups & uptime** | Automatic, managed by QA.army | Self-managed (`docker compose` & `postgres-data` volume) |
| **Source access & customization** | Managed SaaS | Full source code under `AGPL-3.0-only` / `MIT` packages |
| **Air-gapped / sovereign edge** | Available via [Perirun (`perirun.com`)](https://perirun.com) sealed appliances | Self-host anywhere, including offline/loopback networks |

<br />
<br />

## QA.army Security & Verification

- This GitHub repository contains the open-source, self-hosted edition of QA.army. QA.army is also available as a managed cloud platform at [www.qa.army](https://www.qa.army/) and as air-gapped sovereign deployments via [Perirun](https://perirun.com).
- **Evidence-backed verdicts only:** a Run never passes on a dispatched click alone; every pass requires verified assertions, finalized screenshot/artifact digests, and a valid terminal receipt (`ERROR` or `FAILED` on missing evidence).
- **Strict spend lock via OpenDeviceRouter:** when using `odr` in free-only mode, sessions reserve quota under lock, verify closure (`odr.receipt/v1`), and refuse to run if free capacity cannot be confirmed.
- **Zero secrets in Tests, logs, or receipts:** model keys and Test Account credentials are injected only from runtime environment variables or local secret stores and never serialized into Test definitions or receipts.
- **Zero unrequested telemetry:** self-hosted Runs make zero unrequested phone-home calls to QA.army Cloud.

## License

First-party code in the root self-hosted distribution (`QA-army/qa.army`), `bench/`, and `packages/hermes/` is licensed under the [GNU Affero General Public License version 3 only](LICENSE) (`AGPL-3.0-only`). Individually licensed workspace subpackages (`apps/*`, `packages/cli`, `packages/contracts`, `packages/platform-contracts`, `packages/receipt`, `packages/runner`, `packages/workflow`) and [OpenDeviceRouter](https://github.com/QA-army/open-device-router) retain the **MIT License**. See [NOTICE](NOTICE) and [docs/third-party-notices.md](docs/third-party-notices.md).

<br /><br />

<p align="center">
  Built by <a href="https://perirun.com"><strong>Perirun</strong></a> · Maintained by <a href="https://www.qa.army/"><strong>QA.army</strong></a>
</p>
