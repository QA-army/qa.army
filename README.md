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
<a href="#-benchmarks" title="Self-run dashboard track, not official leaderboard"><img src="https://img.shields.io/badge/e2e_bench-75.0%25_(self--run_dashboard)-ca8a04.svg" alt="e2e bench: 75.0% (self-run dashboard track, not official leaderboard)"></a><br><sub>e2e-bench: self-run dashboard track, not official leaderboard</sub>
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
    Self-hosted QA platform with a local web UI, durable Temporal workflows, deterministic <code>e2e</code> and Midscene runners, and SHA-256 Run receipts you can verify offline.
  </strong>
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

### 1. Docker-free receipt verification fixture (Node.js 24.8+ & Git)

Verify a committed Run receipt and confirm tampering is rejected:

```sh
git clone https://github.com/QA-army/qa.army.git
cd qa.army
npm ci
npm run verify:receipt
```

Measured on macOS 27.0 (`arm64`, Node `v26.8.1`, warm `~/.npm` cache): `git clone` `1.48 s`, `npm ci` `5.08 s`, `npm run verify:receipt` `1.22 s` (`7.78 s` total). This is a Docker-free fixture check, not a live browser run.

Expected output:

```text
Offline receipt CLI accepted the bound candidate and rejected missing, additional, tampered, symlinked and wrong-candidate evidence.
Installed hosted verifier authenticated the signed fixture, retained its failed verdict, and rejected invalid inputs and changed evidence.
```

Example 1-byte tamper rejection on `packages/contracts/examples/evidence/observation.txt` (`byte[0] 0x41 -> 0x40`):

```text
Hash or size mismatch for observation.txt
```

Trust boundary: `qa-army-verify-receipt` checks SHA-256 artifact integrity and candidate binding (`"producerAuthenticated": false`). It does not authenticate who ran the browser unless paired with a trusted signature or attestation.

### 2. Full self-hosted stack with Docker Compose (Docker Engine 27+ / Desktop + Compose 2.24+)

```sh
docker compose up -d --build --wait
QA_ARMY_OUT=first-run npm run quickstart
```

Open `http://127.0.0.1:4300` (Workspace UI), `http://127.0.0.1:4400` (API OpenAPI), or `http://127.0.0.1:8233` (Temporal UI).

Verify the downloaded Run receipt and evidence offline:

```sh
CANDIDATE_SHA=$(git rev-parse HEAD)
CANDIDATE_DIGEST=$(shasum -a 256 docs/quickstart/sample-app/index.html | cut -d' ' -f1)
./node_modules/.bin/qa-army-verify-receipt \
  --receipt first-run/receipt.json \
  --evidence first-run/evidence \
  --revision "$CANDIDATE_SHA" \
  --artifact-digest "$CANDIDATE_DIGEST"
```

Flipping 1 bit in a copy of `first-run/evidence/step-1-screenshot.png` (`byte[-1] 0x82 -> 0x83`) exits `1` with:

```text
Hash or size mismatch for step-1-screenshot.png
```

Trigger an intentional failure (`?break=1`) and verify the failed Run receipt offline:

```sh
QA_ARMY_BREAK=1 QA_ARMY_OUT=broken-run npm run quickstart
```

You can also open `http://127.0.0.1:4301/?break=1` directly or click **Simulate failure (?break=1)** on the sample checklist page. `npm run quickstart` exits `1` with `verdict: "failed"`, captures the failure screenshot and replay, and saves a receipt that still verifies offline with `qa-army-verify-receipt`.

Measured timings:

- **macOS `arm64` (Docker Desktop 4.47.0, cached base images + BuildKit cache, cold npm cache):** `git clone` `1.41 s`, `npm ci` `8.34 s`, `docker compose up -d --build --wait` `21.64 s`, passing `first-run` `2.37 s` (`33.77 s` total); `?break=1` failing Run `5.25 s`; `docker compose restart` + `--wait` `7.83 s` with byte-identical receipt.
- **Linux CI runners (GitHub Actions on commit `8d3299b`, separate from local runs):** `npm ci` + `docker compose up -d --build --wait` + `first-run` took `106 s` on `amd64` (`13 s` + `91 s` + `2.0 s`) and `81 s` on `arm64` (`7 s` + `73 s` + `1.0 s`). The full CI qualification step (tamper checks, restart, 5 down/up cycles, and parallel Runs) took `482 s` on `amd64` and `431 s` on `arm64`.

### Troubleshooting & teardown

- If `docker compose` fails to connect, verify Docker Desktop or Docker Engine is running (`docker info`).
- If ports `4300`, `4301`, `4400`, or `8233` are busy, override `QA_ARMY_UI_PORT`, `QA_ARMY_SAMPLE_PORT`, `QA_ARMY_API_PORT`, and `QA_ARMY_TEMPORAL_UI_PORT` in `.env`.
- Tear down cleanly and remove local Postgres volumes:

```sh
docker compose down -v
```

### Optional model keys & managed Cloud (not required for quickstart)

- **BYO model keys:** required only for plain-language planning or Midscene vision steps (`docs/midscene.md`).
- **QA.army Cloud (optional):** managed hosting at [app.qa.army](https://app.qa.army) with GitHub PR gates.

For custom ports, mobile device routing, test accounts, and full Compose proof checks, see [docs.qa.army](https://docs.qa.army), [docs/configuration.md](docs/configuration.md), [docs/devices.md](docs/devices.md), [docs/midscene.md](docs/midscene.md), [docs/test-accounts.md](docs/test-accounts.md), and [docs/verification.md](docs/verification.md).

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

See [Try locally (no account, no API key)](#try-locally-no-account-no-api-key) above for the Docker-free receipt fixture check, full Docker Compose stack setup, offline verification command, troubleshooting, and teardown.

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
| **Live `e2e-bench`** | Dashboard (10 cases) | `qa.army` (`e2e@0.26.1`, `gpt-6.3-astra:high`) | **75.0%** (32.0%–100.0%) | 70.0% | 80.0% | 80.0% | 90 (3×3) | [Report](bench/E2E_BENCH.md) · [JSON](bench/e2e-bench.results.json) |
<!-- E2E_BENCH:END -->

- **Live `$0`-Infra Execution & Verification (`bench/OPEN_BENCHMARKS.md`):**
  - **Chromium `e2e` Run + WebM Replay ([script](bench/suites/chromium-e2e-run.mjs) · [JSON](bench/results/chromium-e2e-run.json)):** `308.1 ms` warm p50 (`735.6 ms` cold), `14,031` bytes WebM decoded (`800x450`), origin isolation & cleanup verified.
  - **CDP Multi-Bug Passive Sensor ([script](bench/suites/cdp-multi-bug.mjs) · [JSON](bench/results/cdp-multi-bug.json)):** `3/3` seeded bug kinds (`HTTP_5XX`, `MEMORY_REGRESSION`, `ASSERTION_FAILED`) caught in 1 Run (`4,043 ms`), `2/2` multi-fail captured, `0` clean false positives.
  - **`.e2e/cache/` 0-LLM Pack/Unpack ([script](bench/suites/e2e-cache-replay.mjs) · [JSON](bench/results/e2e-cache-replay.json)):** `254.6 ops/s` (`3.86 ms` p50), `256`-file LRU cap verified, `6/6` credential leaks blocked, `0` repeat LLM calls.
  - **Offline SHA-256 Receipt Verification ([script](bench/suites/receipt-verify.mjs) · [JSON](bench/results/receipt-verify.json)):** `3,333 ops/s` directory verification (`116,279 ops/s` in-memory), `6/6` tamper vectors rejected.
  - **Temporal + `PGlite` Durable Run ([script](bench/suites/temporal-durable-run.mjs) · [JSON](bench/results/temporal-durable-run.json)):** `432.8 ms` warm p50 (`535.5 ms` cold) end-to-end `testRunWorkflow` + Chromium + receipt verification + `PGlite` persistence.
- **Deterministic Capability Model (`qa-bench`):** Reproducible 12-scenario matrix ([`bench/runner.mjs`](bench/runner.mjs) · [JSON](bench/results/qa-bench.json)) comparing `qa-army-adr007` (`1.000` F1, `0` FP, `100%` 0-LLM repeat replay savings, `1`-wave 5,000-slot burst model, `Pinned + Receipt + Scrub`, Verified Fix) against `e2e-vanilla` and `vostride-agent-qa`. See [bench/README.md](bench/README.md).
- **Hardware-Measured (`desktop-macos-arm64` Boot):** Recorded on Apple Silicon (`darwin/arm64`) across Temporal, Hermes Agent, `e2e` + Chromium, Midscene, and `odr sweep` — cutting stack iteration from `1,401.95 ms` cold to `774.70 ms` warm median p50 (`-44.7%`). See [bench/MACOS_BOOT_BENCH.md](bench/MACOS_BOOT_BENCH.md).
- **CI-Verified Live Runs (`OpenDeviceRouter`):** `85` public GitHub Actions samples across mobile sessions (`48.0 s` Android, `162.4 s` iOS median to first frame, `0` dropped / `0` missed screenshots across `303` frames) and cold boots (`33.2 s` Android, `89.3 s` iOS). See [opendevicerouter.com/bench](https://opendevicerouter.com/bench).

## Support QA.army

- **Star the repository** to follow releases and help other engineering teams discover QA.army.
- **Community & Support:** join our [Discord](https://discord.gg/8RVerm2eF) to ask questions, share setups, and discuss QA.army.
- **Contribute:** read [AGENTS.md](AGENTS.md), run `npm run verify:contracts && npm run verify:receipt && npm run check:ui`, and open a pull request.
- **Sponsorship & Sovereign Deployments:** reach out at [hello@qa.army](mailto:hello@qa.army) or explore air-gapped on-prem / private-VPC deployments by [Perirun](https://perirun.com).

<br />
<br />

## QA.army Cloud vs. Open-source

Choose [QA.army Cloud](https://www.qa.army/) for a fully managed experience, or deploy QA.army Open-source on your own infrastructure. Both share the same core Test, Run, Memory, and Receipt contract.

| Area | QA.army Cloud | QA.army Open-source (self-hosted) |
|---|---|---|
| **Cost** | **Free** (`10` saved Tests + `100` Cloud Runs/mo renewing monthly, no credit card) · **Hobby** `$39/mo` (`150` Runs/mo) · **Startup** `$149/mo` (`750` Runs/mo) · **Boost** `$499/mo` (`3,000` Runs/mo) | Free forever (`AGPL-3.0-only` root, `MIT` workspace packages per `NOTICE`); you pay only for your own infra |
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
