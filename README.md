# QA.army

**Self-hosted agentic QA platform — a free, open-source alternative to TestMu and Momentic.**

Run plain-language tests across web, mobile, desktop, and macOS with a web UI, testing memory, a test management guide, and Screengraph analysis — while claiming thousands of free device minutes across web browsers and mobile devices through [OpenDeviceRouter](https://github.com/QA-army/open-device-router).

Built by [Perirun](https://perirun.com) · Cloud platform: [www.qa.army](https://www.qa.army/) · Device router: [opendevicerouter.com](https://opendevicerouter.com) · Docs: [docs.qa.army](https://docs.qa.army)

> **Status (`v0.1` pre-release):** The local API, durable Temporal worker, OpenAPI contracts, `e2e` and `Midscene` Web adapters, testing memory, Workspace & Run UI, and offline receipt verifier run together today with Docker Compose. See [Capability status](#capability-status) and [Verified at this revision](#verified-at-this-revision) for what is proven vs. host-side or planned. Want hosted cloud Runs instead? Install [`QA-army/cli`](https://github.com/QA-army/cli) and [`QA-army/skills`](https://github.com/QA-army/skills).

---

## Why QA.army

Teams shipping with coding agents break UI flows faster than selector-based suites can keep up. Commercial agentic QA platforms such as **TestMu** (formerly LambdaTest) and **Momentic** bundle plain-language execution into paid cloud subscriptions and proprietary device grids.

**QA.army** gives you the self-hosted agentic QA stack on your own infrastructure, backed by durable [Temporal](https://temporal.io/) workflows, Apache-2.0 `e2e` and MIT [Midscene](https://midscenejs.com/) adapters, offline SHA-256 Run receipts, and zero-cost session pooling via [OpenDeviceRouter](https://github.com/QA-army/open-device-router).

| Capability | QA.army (Self-Hosted) | TestMu / Momentic |
| :--- | :--- | :--- |
| **Deployment & cost** | Free, self-hosted via Docker Compose (`$0` forever, bring your own model key) | Paid hosted SaaS tiers and commercial device clouds |
| **Source & license** | Open source (`AGPL-3.0-only` root distribution; `MIT` packages & `OpenDeviceRouter`) | Proprietary commercial platforms |
| **Browser & device minutes** | Claim thousands of free minutes across your laptop, public GitHub runners, and your own free-tier browser/device accounts via `odr` (refuses to bill in free-only mode) | Metered commercial grids and hosted environments |
| **Execution durability** | Temporal workflows survive worker crashes and browser restarts without fabricating passes | Managed cloud orchestration |
| **Testing memory** | Approved, revision-pinned Workspace & Project Memory + Skill review in local Postgres | Platform-hosted knowledge bases |
| **Screengraph analysis** | Observed screen-transition graphs, AppMap build coverage, frontier discovery, and cross-build diffs (`packages/workflow/src/appmap`, `apps/ui`) | Vendor-specific reporting |
| **Verifiable evidence** | Offline SHA-256 receipt CLI (`qa-army-verify-receipt`) bound to Git revision & artifact digest | Hosted dashboard logs & recordings |

---

## Capability status

QA.army separates what is verified in Docker Compose today from host-side integrations and roadmap surfaces:

| Surface / Capability | Status at this revision | Where it lives |
| :--- | :--- | :--- |
| **Web testing (`e2e` + `Midscene`)** | **Verified in Compose** — deterministic `e2e` Web adapter with screenshots, transcripts, WebM replay, and offline receipts; optional `Midscene` visual assertions with a local OpenAI-compatible vision model | `packages/runner`, `apps/worker`, `docs/midscene.md` |
| **Mobile testing (iOS & Android)** | **Available on host** — local iOS Simulator and Android Emulator leases via `@e2e-dev/mobile` + OpenDeviceRouter (`withNativeDeviceEngine`); outside Compose | `packages/runner/devices.js`, `docs/devices.md` |
| **Desktop & macOS testing** | **Target / roadmap** — architecture targets `@e2e-dev/desktop` (experimental macOS accessibility driver) and Midscene desktop/RDP adapters; not yet verified in Compose | `docs/research/qa-army-platform-architecture-research.md` |
| **Web UI** | **Verified in Compose** — Svelte 5 Workspace, Test Groups, Test Composer, Run detail (steps, screenshots, replay, receipts), Memory, Test Accounts, and Project Bugs workbench | `apps/ui` |
| **Testing Memory** | **Verified in Compose** — Workspace & Project approved Memory revisions, Skill review, Test Accounts, and PR diff coverage pinning | `apps/api`, `apps/ui/src/routes/MemoryPanel.svelte` |
| **Test Management & Bug Triage** | **Built** — Projects, Test Groups, immutable Test revisions, PR coverage rules, Project Bugs workbench, and coding-agent skills | `apps/ui/src/routes/ProjectPanel.svelte`, `apps/ui/src/bugs/`, `skills/` |
| **Screengraph Analysis** | **Built** — Run Screengraph view, AppMap build coverage panel, and pure query engine (`pathOf`, `frontierOf`, `sightingsOf`, `coverageOf`, `diffOf`) | `packages/workflow/src/appmap/queries.ts`, `apps/ui/src/run-page/run/RunScreengraph.svelte`, `apps/ui/src/components/AppMapCoveragePanel.svelte` |
| **Free Device Minutes (`odr`)** | **Integrated** — local Chromium in Compose, host iOS/Android simulators, GitHub runners, and multi-cloud free-tier browser pool (`hyperbrowser`, `kernel`, `browserbase`, `steel`) with free-only spend lock | `packages/runner/devices.js`, `packages/runner/odr-cloud-pool.js`, `QA-army/open-device-router` |

---

## Claim thousands of free device minutes with OpenDeviceRouter

Every local Web Run in QA.army leases its browser through [OpenDeviceRouter](https://github.com/QA-army/open-device-router) (`odr`) and records the lifecycle log (`local-browser-lease.txt`) inside the verifiable Run receipt.

Outside Compose, `odr` pools eligible free capacity you already control — so your agents run tests across web browsers and mobile devices without a device-cloud bill:

1. **Your own hardware first:** local Chromium, macOS Xcode iOS Simulators, and Android SDK Emulators.
2. **Public CI runners:** GitHub-hosted Ubuntu Android emulators and macOS iOS simulators.
3. **Free-tier browser & device clouds (your own accounts):** multi-cloud browser pooling (`packages/runner/odr-cloud-pool.js` supports Hyperbrowser, Kernel, Browserbase, and Steel) plus ODR's provider registry for free-tier mobile device allowances.
4. **Hard spend guardrails:** one account per provider per organization (no pooled or rotated trials), quota reservation under a file lock, verified session closure (`odr.receipt/v1`), and strict free-only refusal whenever remaining free quota cannot be confirmed.

See [docs/devices.md](docs/devices.md) and [`QA-army/open-device-router`](https://github.com/QA-army/open-device-router) for setup and provider verification.

---

## Core platform features

### Web UI & verifiable Run evidence

The self-hosted Svelte 5 Web UI (`http://127.0.0.1:4300`) organizes Workspaces, Projects, Test Groups, saved Tests, Runs, Memory, Test Accounts, and Project Bugs. Every Run page (`/run/<runId>`) keeps verdict, evidence, replay, receipt, and session cleanup as independent states — showing each step's **Expected** vs. **Observed** text, actual PNG screenshot, transcript, WebM/MP4 replay, event log, and offline-verifiable SHA-256 receipt.

### Testing Memory

Testing Memory stores approved, revision-pinned context about your app so coding agents and dynamic PR tests stop re-guessing vocabulary, routes, and credentials:

- **Workspace & Project Memory:** author, review, and correct facts grounded in observed Runs without rewriting historical evidence (`Memory` tab in the UI).
- **Skill review:** review and approve Project skill revisions under **Memory → Skill review** before pinning them in PR coverage rules.
- **Test Accounts:** reference a Project Test Account by opaque ID in any Test revision; the worker resolves passwords from your local secret store and keeps secrets out of Tests, logs, and receipts ([docs/test-accounts.md](docs/test-accounts.md)).

### Test Management Guide

Use this workflow to organize and scale plain-language QA inside a self-hosted QA.army instance:

1. **Create a Workspace and Project:** register your app's canonical origin (for example `https://staging.example.com` or a loopback dev server via `QA_ARMY_LOOPBACK_FORWARDS`).
2. **Ground Testing Memory first:** save observed routes, UI vocabulary, and approved skills so both humans and coding agents work from verified facts.
3. **Organize Tests into Test Groups:** open a Project's **Overview** tab, create Test Groups (e.g., `Checkout`, `Auth`, `Smoke`), and save plain-language Tests using **New Test**. Every edit creates an immutable revision (`<testId>@<revision>`), keeping historical Runs reproducible.
4. **Configure Test Accounts for signed-in flows:** attach a Project Test Account ID instead of hardcoding credentials ([docs/test-accounts.md](docs/test-accounts.md)).
5. **Bind Runs to exact builds:** run Tests from the UI (**Run Test**), CLI, or local stdio MCP server with the candidate's Git revision, artifact SHA-256 digest, and preview URL.
6. **Pin PR coverage rules:** map repository paths to pinned `{id, revision}` Tests, Memory facts, and approved Skills in `coverage.json` so your coding agent runs regression + dynamic diff checks on every change ([Local pull request Tests](#local-pull-request-tests)).
7. **Triage defects in Project Bugs:** inspect failures, screenshots, and replays in the Project **Bugs** tab (`ProjectBugsWorkbench`), update triage status, and link bugs directly back to their Run evidence.

For agent-authored workflows, see the built-in skills under [`skills/`](skills/) (including [`skills/qa/SKILL.md`](skills/qa/SKILL.md), `e2e-explore`, `scout-openapi`, `security-skeptic`, `step-handoff`, `unbox-traces`, and `ux-accessibility`).

### Screengraph Analysis

Every Run can record observed screens and transitions into a **Screengraph** and roll them up into a Project **AppMap**:

- **Run Screengraph viewer** (`apps/ui/src/run-page/run/RunScreengraph.svelte`): inspect the visual sequence of screens and transitions taken during a Run alongside step evidence.
- **AppMap coverage & frontier panel** (`apps/ui/src/components/AppMapCoveragePanel.svelte`): track live screens reached per build and highlight **Frontier Screens** (under-tested screens with the highest discovery value).
- **Read-only AppMap query engine** (`packages/workflow/src/appmap/queries.ts`): query shortest paths (`pathOf`), discovery frontiers (`frontierOf`), build sightings (`sightingsOf`), per-build coverage (`coverageOf`), and cross-build diffs (`diffOf`) without mutating historical Run graphs.

---

## Coding agent workflow ("test this diff")

Tell your existing coding agent **"test this diff"** and give it the candidate's build record and the Project's coverage rules. The agent reads the checkout, selects applicable saved Tests, and uses approved Project Memory to create a dynamic Test for changed behavior. It submits them through QA.army OSS using its local CLI, HTTP API, or stdio MCP server. The QA Soldier worker runs them in a local Chromium session allocated by OpenDeviceRouter. In Run detail, open **Evidence** to read the step transcript and `local-browser-lease.txt`, compare the assertion, screenshot, and replay, or verify its receipt offline. [Connect your coding agent](#test-this-diff-from-your-coding-agent)

---

## Prerequisites

- Docker Engine 27 or later with Compose 2.24 or later, or a current Docker Desktop. Allow about 4 GB of disk for images. Both `arm64` and `amd64` hosts work.
- Node.js 24.8 or later with npm 11. Node runs the quickstart script and the offline receipt verifier on your machine.
- Git.

The deterministic Web journey runs on your machine with local Temporal and Chromium. It requires no Hermes installation, QA.army Cloud account, or EC2 instance. Your coding agent uses its own model configuration.

## Start QA.army OSS

```bash
git clone https://github.com/QA-army/qa.army.git
cd qa.army
npm ci
docker compose up -d --build --wait
```

The first build takes a few minutes. `--wait` returns when every service is healthy and both setup jobs have finished. Open **http://127.0.0.1:4300**.

| Service | Purpose | Host address |
| :-- | :-- | :-- |
| `ui` | Web UI. Proxies same-origin `/v1` to the API and serves the quickstart sample app. | http://127.0.0.1:4300 (sample app at http://127.0.0.1:4301) |
| `api` | Local QA.army HTTP API ([OpenAPI](packages/contracts/openapi.json)) | http://127.0.0.1:4400 |
| `worker` | QA Soldier, the Temporal worker that runs Chromium with the `e2e` and `Midscene` adapters. | not published |
| `postgres` | PostgreSQL 17 for Workspaces, Memory, Tests, Runs, evidence, and Temporal | not published |
| `temporal` | Temporal server 1.32 | not published |
| `temporal-ui` | Read-only Temporal UI | http://127.0.0.1:8233 |

The `temporal-schema` and `temporal-namespace` one-shot jobs create or upgrade Temporal's schema and the `default` namespace. They run on every start and are safe to rerun. Every published port binds to `127.0.0.1` only. This is a single-operator install: anyone who can reach these ports can use QA.army. See [docs/configuration.md](docs/configuration.md) to change ports, passwords, and scope.

## Run your first Test

```bash
QA_ARMY_OUT=first-run npm run quickstart
```

The [quickstart script](docs/quickstart/first-run.mjs) uses the public API and does the following:

1. Identifies the candidate: this checkout's Git commit and the SHA-256 of the sample page it serves (`docs/quickstart/sample-app/index.html`).
2. Observes the sample app and checks that it shows **All checks passed**.
3. Saves a Workspace (`local`), a Project (`sample-app`), an approved Memory revision, and a saved Test revision grounded in that observation.
4. Reads `GET /v1/engines` and selects the deterministic **e2e Web** adapter.
5. Admits a Run against the candidate revision and digest, then waits for the verdict.
6. Downloads the receipt and every evidence file into `first-run/`.

The sample app has two addresses:

| Who | Address | Why |
| :-- | :-- | :-- |
| Your browser | http://127.0.0.1:4301/ | Port published on your machine |
| The worker's browser | http://127.0.0.1:8081/ | The `e2e` adapter accepts plain HTTP only on loopback. Inside the worker, a loopback relay forwards port 8081 to the `ui` container. |

The Project origin is `http://127.0.0.1:8081`, the address the worker's browser uses. You get output like this:

```text
Admitted Run 1b2f…
Open http://127.0.0.1:4300/run/1b2f…
Step 1 passed: expected "All checks passed" observed "Expected text was visible."
Run passed in 1.0s · evidence ready · replay ready · receipt available
```

## Inspect the Run

Open the printed `/run/<runId>` link. The Run page shows:

- the verdict, evidence, replay, receipt, and cleanup states,
- each step's **Expected** and **Observed** text,
- the step's actual screenshot and transcript,
- the recorded replay video,
- the Screengraph view (when screen transitions are recorded) and event log.

The same data is available from the API under `/v1/workspaces/local/projects/sample-app/runs/<runId>`, including `/receipt` and `/evidence/<evidenceId>`.

## Verify the receipt offline

The receipt lists each evidence file with its size and SHA-256 and binds the Run to the candidate revision and artifact digest. Take the expected values from the candidate's build record, not from the receipt. For the sample app, compute them from your checkout:

```bash
CANDIDATE_SHA=$(git rev-parse HEAD)
CANDIDATE_DIGEST=$(shasum -a 256 docs/quickstart/sample-app/index.html | cut -d' ' -f1)
./node_modules/.bin/qa-army-verify-receipt \
  --receipt first-run/receipt.json \
  --evidence first-run/evidence \
  --revision "$CANDIDATE_SHA" \
  --artifact-digest "$CANDIDATE_DIGEST"
```

On success, the verifier exits with code 0 and prints `"integrity":"verified"`. Any changed, missing, or extra evidence file, or a different revision or digest, makes it exit with code 1. To see this, change a byte in a copy of the evidence and verify the copy:

```bash
cp -R first-run tampered && printf x >> tampered/evidence/step-1-transcript.txt
./node_modules/.bin/qa-army-verify-receipt \
  --receipt tampered/receipt.json \
  --evidence tampered/evidence \
  --revision "$CANDIDATE_SHA" \
  --artifact-digest "$CANDIDATE_DIGEST"
```

Offline verification checks integrity and candidate binding. It does not authenticate the producer. That requires a separate trusted signature or attestation, and the verifier output says so (`"producerAuthenticated":false`).

## Restart, stop, and remove

All state lives in the `postgres-data` volume, including Tests, Memory, Runs, evidence, and receipts.

```bash
docker compose restart
docker compose up -d --wait
```

`docker compose restart` does not wait for health, so run `up -d --wait` afterward to confirm. Then reopen the same `/run/<runId>` link, play its replay, and verify its receipt again with the same command.

```bash
docker compose down
```

`docker compose down` stops the stack and keeps your data. `docker compose down -v` **permanently deletes** every Test, Run, and receipt in the volumes.

## Test your own app

- **A public HTTPS site:** register its origin, for example `https://staging.example.com`, as the Project origin. The worker opens HTTPS origins directly.
- **A dev server on this machine:** the worker reaches it through a loopback relay. For an app on port 3000, start Compose with `QA_ARMY_LOOPBACK_FORWARDS=8081=sample-app:8081,3000=host.docker.internal:3000`, or put that line in `.env`. Then register `http://127.0.0.1:3000` as the Project origin. That address is the same in your browser and in the worker. On Linux, the dev server must listen on an address the Docker bridge can reach, such as `0.0.0.0`.

Test steps and the candidate URL must stay inside the Project origin. The deterministic Web adapter is read-only: it allows only GET and HEAD, and it fails the step on redirects.

Copy [`docs/quickstart/first-run.mjs`](docs/quickstart/first-run.mjs) as a starting point, or follow the [/qa skill](skills/qa/SKILL.md).

## Optional adapters

- **Midscene visual assertions** require a locally served, OpenAI-compatible vision model. See [docs/midscene.md](docs/midscene.md).
- **OpenDeviceRouter mobile device leases** run on a macOS or Linux host with Xcode simulators, Android emulators, or free-tier cloud providers and sit outside Compose. See [docs/devices.md](docs/devices.md).

## Local pull request Tests

Use a Git patch from the PR base to the candidate head, its trusted build record, and coverage rules from the trusted base checkout. The local CLI asks the API to run pinned saved Tests and saves a separate dynamic Test for the affected paths. Its assertions use the visible text excerpts and URLs from approved Project Memory sources. Choose Memory sources whose excerpts are suitable exact-text checks. The diff supplies filenames only. Rules can match exact files or directory prefixes ending in a slash.

For example, after the quickstart, a coverage file can select its first Test and Memory revisions:

```json
{
  "workspaceId": "local",
  "projectId": "sample-app",
  "rules": [{
    "paths": ["docs/quickstart/sample-app/"],
    "tests": [{"id": "release-checklist", "revision": 1}],
    "memory": [{"id": "release-vocabulary", "revision": 1}]
  }]
}
```

A rule can also include a `skills` array of approved Project skill pins in the same `{id, revision}` format. Review a proposal in **Memory → Skill review** before adding its approved revision. The local planner reads the selected skill as planning data and records its version on the dynamic Run. The browser assertion comes from the selected fact's observed source. Redelivering an already admitted plan reopens its Runs after archival. A new candidate needs eligible pins.

Supply a build record with the canonical `revision` (full Git SHA), `artifactDigest` (SHA-256), `previewUrl` on the approved Project origin, and `diffDigest` (SHA-256 of the exact patch bytes). Bind these to the artifact actually served by the preview. Keep the build record and coverage file outside the candidate's control.

```sh
git diff --binary --no-ext-diff "$BASE_SHA" "$HEAD_SHA" > changes.patch
npm run --silent pr:test -- --pr 'owner/repository#42' \
  --diff changes.patch --candidate build.json --coverage coverage.json
```

The API defaults to `http://127.0.0.1:4400`. Set `QA_ARMY_API` for another loopback port. Each result includes the Run and attempt IDs and its canonical Run path. The command reports admission; follow each Run to its receipt to obtain the browser verdict. A retry on the same PR, candidate, diff, and coverage reuses admitted Runs, including after a partial submission while the selected revisions remain eligible. If eligibility changes after a partial submission, the command reports the admitted Run paths and stops. A new head or a verified change to the diff produces fresh Runs.

### Test this diff from your coding agent

The local stdio MCP server `qa-army-oss` (`apps/cli/local-mcp.mjs`) and the `pr:test` CLI talk only to your loopback API. The hosted [`QA-army/cli`](https://github.com/QA-army/cli) and [`QA-army/mcp`](https://github.com/QA-army/mcp) connect to QA.army Cloud and do not reach a self-hosted installation.

Point your agent's stdio MCP client at `apps/cli/local-mcp.mjs` in this QA.army OSS checkout after `npm ci`. The agent reads the developer-configured Git checkout, selects saved Tests and approved Project Memory, and submits to the loopback QA.army API. The ordinary local Temporal worker runs the browser. Your editor or coding agent uses its existing model.

Keep the job, build record, coverage file, and context directory outside the PR checkout's control. If a path has no specific rule, an optional top-level `unmatched` object in the trusted coverage file can select approved `memory` pins to create a dynamic Test for those paths. Without a fallback, a completely unmatched diff stops for coverage review.

For a host-process API, create a private directory and set `QA_ARMY_PR_CONTEXT_DIR` to its absolute path in the API's environment. For a Compose API, start the ordinary stack first, then enable its read-only context mount:

```sh
export QA_ARMY_PR_CONTEXT_DIR="$HOME/.local/share/qa-army/pr-context"
mkdir -p -m 700 "$QA_ARMY_PR_CONTEXT_DIR"
export QA_ARMY_PR_UID="$(id -u)" QA_ARMY_PR_GID="$(id -g)"
export QA_ARMY_PR_LOOPBACK_PROXY_IP="$(docker inspect "$(docker compose ps -q api)" --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}')"
docker compose -f compose.yaml -f compose.pr-agent.yaml up -d --wait api
```

Create a local job JSON:

```json
{
  "repository": "/absolute/path/to/app",
  "pr": "team/app#7",
  "baseRevision": "0123456789abcdef0123456789abcdef01234567",
  "candidate": "/absolute/path/to/trusted/build.json",
  "coverage": "/absolute/path/to/trusted/coverage.json",
  "contextDirectory": "/absolute/path/to/private/pr-context"
}
```

Add this entry to your MCP client's local configuration and ask it to **test this diff**. The server exposes `inspect_current_diff`, `test_current_diff`, and `read_diff_run`. CI runs this exact agent journey on every pull request.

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

For direct HTTP, prepare the same diff with the CLI:

```sh
node apps/cli/pr-diff.mjs --pr team/app#7 --diff changes.patch \
  --candidate build.json --coverage coverage.json --prepare "$QA_ARMY_PR_CONTEXT_DIR" > prepared.json
jq '{deliveryId}' prepared.json | curl --fail-with-body -sS -H 'Content-Type: application/json' \
  --data-binary @- "http://127.0.0.1:4400/v1/workspaces/$(jq -r .workspaceId prepared.json)/projects/$(jq -r .projectId prepared.json)/pr-diff-runs"
```

---

## Verified at this revision

The [self-host verification record](docs/verification.md) lists the exact commands and results.

- From a fresh clone, `npm ci`, the contract and receipt checks, and `docker compose up -d --build --wait` all pass on a clean volume and on an existing installation.
- One real `e2e` Web Run passes against the sample app. It records a screenshot, a transcript, and a playable 800×450 WebM replay in the UI.
- The downloaded receipt verifies offline. A modified evidence file and a wrong artifact digest both fail.
- After `docker compose restart`, the same Run reopens, its replay plays, and its receipt is byte-identical and verifies again.
- With `QA_ARMY_LOOPBACK_FORWARDS`, the worker reaches a model endpoint on the host at its own loopback address, and `GET /v1/engines` lists the Midscene adapter.

Not verified in Compose: Midscene inference with a real vision model, native mobile device leases inside Compose (run on host per `docs/devices.md`), desktop/macOS native adapters, and multi-user or remote deployment.

---

## One contract from your laptop to Cloud and Air-Gapped Edge

`QA-army/qa.army` shares the same core Test, Run, and Receipt model across the QA.army ecosystem:

- **Agent Skills (`SKILL.md`):** [`QA-army/skills`](https://github.com/QA-army/skills) — `gh skill install QA-army/skills` for Claude Code, Codex, Cursor, and GitHub Copilot
- **CLI (`qa-army` / `qa`):** [`QA-army/cli`](https://github.com/QA-army/cli) — terminal setup, Test Group runs, and evidence downloads
- **Hosted MCP server:** [`QA-army/mcp`](https://github.com/QA-army/mcp) connects a coding agent to QA.army Cloud; the [local stdio MCP server](#test-this-diff-from-your-coding-agent) connects to this self-hosted stack
- **Device Router (`odr`):** [`QA-army/open-device-router`](https://github.com/QA-army/open-device-router) — standalone `$0` browser and mobile session router

For managed hosted Cloud plans (Free, Team, Dedicated) and air-gapped sovereign deployments by [Perirun](https://perirun.com), see [www.qa.army/pricing](https://www.qa.army/pricing).

---

## Repository layout

```text
qa.army/
├── apps/
│   ├── api/          # Local HTTP/OpenAPI server, Postgres store, Memory, Bugs, evidence & media
│   ├── cli/          # Local PR diff CLI and stdio MCP server (qa-army-oss)
│   ├── worker/       # Durable Temporal workflows and browser activities
│   └── ui/           # Self-hosted Workspace, Memory, Bugs, Screengraph, and Run UI (Svelte 5)
├── packages/
│   ├── contracts/    # Canonical OpenAPI spec, JSON Schemas, and generated TypeScript types
│   ├── runner/       # Web adapters (e2e, Midscene), ODR device sessions & cloud browser pool
│   ├── workflow/     # Temporal PR-check workflows, Screengraph/AppMap queries, fix worker
│   ├── receipt/      # Offline receipt verification CLI (qa-army-verify-receipt)
│   ├── cli/          # Shared CLI package
│   └── hermes/       # Soldier planning helpers
├── docker/           # Worker entrypoint and loopback relay
├── docs/             # Configuration, quickstart, Midscene, devices, architecture, notices
├── skills/           # Coding-agent skills (/qa, e2e-explore, scout-openapi, etc.)
├── compose.yaml      # Single-host stack
├── Dockerfile        # Runtime (API + worker) and UI images
├── SOUL.md           # Mission and judgment contract
├── AGENTS.md         # Coding-agent and contributor engineering rules
└── LICENSE           # GNU AGPL version 3 (root); MIT on individually licensed packages (see NOTICE)
```

## Develop & contribute

```bash
npm run verify:contracts
npm run verify:receipt
```

Runtime pins: Node 24.22.3, `e2e` 0.26.1, `@midscene/web` 1.14.0, Playwright 1.65.1 with Chromium headless shell and replay encoder, Temporal TypeScript SDK 1.24.0, and OpenDeviceRouter at commit `3b5feff`. Compose pins every image by digest.

Read [SOUL.md](SOUL.md) and [AGENTS.md](AGENTS.md) before opening a pull request. Runtime dependencies must carry a permissive license (`MIT`, `Apache-2.0`, `BSD`, `ISC`, or `PostgreSQL`).

## License

Copyright © 2026 QA.army. First-party code in the root self-hosted distribution (`QA-army/qa.army`), `bench/`, and `packages/hermes/` is licensed under the [GNU Affero General Public License version 3 only](LICENSE) (`AGPL-3.0-only`). Individually licensed workspace subpackages (`apps/*`, `packages/cli`, `packages/contracts`, `packages/platform-contracts`, `packages/receipt`, `packages/runner`, `packages/workflow`) and [OpenDeviceRouter](https://github.com/QA-army/open-device-router) retain the **MIT License**. See [NOTICE](NOTICE) and [docs/third-party-notices.md](docs/third-party-notices.md).

Built by [Perirun](https://perirun.com) and maintained by [QA.army](https://www.qa.army/).
