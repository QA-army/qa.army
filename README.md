# QA.army OSS

**QA.army OSS is The Agentic QA Platform.**

Built by [Perirun](https://perirun.com) · Cloud platform: [www.qa.army](https://www.qa.army/) · Device router: [opendevicerouter.com](https://opendevicerouter.com) · Docs: [docs.qa.army](https://docs.qa.army)

> **Status (`v0.1` pre-release):** The local API, durable Temporal worker, OpenAPI contracts, e2e and Midscene Web adapters, offline receipt verifier and web UI run together with Docker Compose. Follow the quickstart below. [Verified at this revision](#verified-at-this-revision) lists exactly what has been proven. Looking for hosted cloud Runs today? Install [`QA-army/cli`](https://github.com/QA-army/cli) and [`QA-army/skills`](https://github.com/QA-army/skills) (`10` saved Tests and `100` one-time Cloud Runs free, no credit card).

Tell your existing coding agent “test this diff” and give it the candidate’s build record and the Project’s coverage rules. The agent reads the checkout, selects applicable saved Tests and uses approved Project Memory to create a Test for changed behavior. It submits them through QA.army OSS using its local CLI, HTTP API or stdio MCP server. The QA Soldier worker runs them in a local Chromium session allocated by OpenDeviceRouter. In Run detail, open Evidence to read the step transcript and `local-browser-lease.txt`, which records how the browser session ended. Open the Run to compare the assertion, screenshot and replay, or verify its receipt offline. [Connect your coding agent](#test-this-diff-from-your-coding-agent)

For a signed-in journey, reference a Project Test Account by ID in the Test revision. The worker resolves the password from your local secret store. Account-bound Runs retain redacted assertion transcripts and can capture a developer-approved post-login assertion. [Configure Test Accounts](docs/test-accounts.md)

## Prerequisites

- Docker Engine 27 or later with Compose 2.24 or later, or a current Docker Desktop. Allow about 4 GB of disk for images. Both `arm64` and `amd64` hosts work.
- Node.js 24.8 or later with npm 11. Node runs the quickstart script and the offline receipt verifier on your machine.
- Git.

The deterministic Web journey runs on your machine with local Temporal and Chromium. It requires no Hermes installation, QA.army Cloud account or EC2 instance. Your coding agent uses its own model configuration.

## Start QA.army OSS

```bash
git clone https://github.com/QA-army/qa.army.git
```

```bash
cd qa.army
```

```bash
npm ci
```

```bash
docker compose up -d --build --wait
```

The first build takes a few minutes. `--wait` returns when every service is healthy and both setup jobs have finished. Open **http://127.0.0.1:4300**.

| Service | Purpose | Host address |
| :-- | :-- | :-- |
| `ui` | Web UI. It proxies same-origin `/v1` to the API and also serves the quickstart sample app. | http://127.0.0.1:4300 (sample app at http://127.0.0.1:4301) |
| `api` | Local QA.army HTTP API ([OpenAPI](packages/contracts/openapi.json)) | http://127.0.0.1:4400 |
| `worker` | QA Soldier, the Temporal worker that runs Chromium with the e2e and Midscene adapters. | not published |
| `postgres` | PostgreSQL 17 for Workspaces, Memory, Tests, Runs, evidence and Temporal | not published |
| `temporal` | Temporal server 1.32 | not published |
| `temporal-ui` | Read-only Temporal UI | http://127.0.0.1:8233 |

The `temporal-schema` and `temporal-namespace` one-shot jobs create or upgrade Temporal's schema and the `default` namespace. They run on every start and are safe to rerun. Every published port binds to `127.0.0.1` only. This is a single-operator install: anyone who can reach these ports can use QA.army. See [docs/configuration.md](docs/configuration.md) to change ports, passwords and scope.

## Run your first Test

```bash
QA_ARMY_OUT=first-run npm run quickstart
```

The [quickstart script](docs/quickstart/first-run.mjs) uses the public API and does the following:

1. Identifies the candidate: this checkout's Git commit and the SHA-256 of the sample page it serves (`docs/quickstart/sample-app/index.html`).
2. Observes the sample app and checks that it shows **All checks passed**.
3. Saves a Workspace (`local`), a Project (`sample-app`), an approved Memory revision and a saved Test revision grounded in that observation.
4. Reads `GET /v1/engines` and selects the deterministic **e2e Web** adapter.
5. Admits a Run against the candidate revision and digest, then waits for the verdict.
6. Downloads the receipt and every evidence file into `first-run/`.

The sample app has two addresses:

| Who | Address | Why |
| :-- | :-- | :-- |
| Your browser | http://127.0.0.1:4301/ | Port published on your machine |
| The worker's browser | http://127.0.0.1:8081/ | The e2e adapter accepts plain HTTP only on loopback. Inside the worker, a loopback relay forwards port 8081 to the `ui` container. |

The Project origin is `http://127.0.0.1:8081`, the address the worker's browser uses. You get output like this:

```text
Admitted Run 1b2f…
Open http://127.0.0.1:4300/run/1b2f…
Step 1 passed: expected "All checks passed" observed "Expected text was visible."
Run passed in 1.0s · evidence ready · replay ready · receipt available
```

### Save and run a Test in the Workspace

Open a Project in the Workspace and select a Test Group. Use **New Test** to save an assertion grounded in an observation of your target. Choose **Run Test**, enter the matching build revision, artifact digest and preview URL, then select **Start Run**. Each Test in the group shows its latest Run result. Open that Run to inspect what passed or failed.

## Inspect the Run

Open the printed `/run/<runId>` link. The Run page shows:

- the verdict, evidence, replay, receipt and cleanup states,
- each step's **Expected** and **Observed** text,
- the step's actual screenshot and transcript,
- the recorded replay video,
- the event log.

The same data is available from the API under `/v1/workspaces/local/projects/sample-app/runs/<runId>`, including `/receipt` and `/evidence/<evidenceId>`.

## Verify the receipt offline

The receipt lists each evidence file with its size and SHA-256 and binds the Run to the candidate revision and artifact digest. Take the expected values from the candidate's build record, not from the receipt. For the sample app, compute them from your checkout:

```bash
CANDIDATE_SHA=$(git rev-parse HEAD)
```

```bash
CANDIDATE_DIGEST=$(shasum -a 256 docs/quickstart/sample-app/index.html | cut -d' ' -f1)
```

```bash
./node_modules/.bin/qa-army-verify-receipt --receipt first-run/receipt.json --evidence first-run/evidence --revision "$CANDIDATE_SHA" --artifact-digest "$CANDIDATE_DIGEST"
```

On success, the verifier exits with code 0 and prints `"integrity":"verified"`. Any changed, missing or extra evidence file, or a different revision or digest, makes it exit with code 1. To see this, change a byte in a copy of the evidence and verify the copy:

```bash
cp -R first-run tampered && printf x >> tampered/evidence/step-1-transcript.txt
```

```bash
./node_modules/.bin/qa-army-verify-receipt --receipt tampered/receipt.json --evidence tampered/evidence --revision "$CANDIDATE_SHA" --artifact-digest "$CANDIDATE_DIGEST"
```

Offline verification checks integrity and candidate binding. It does not authenticate the producer. That requires a separate trusted signature or attestation, and the verifier output says so (`"producerAuthenticated":false`).

## Restart, stop and remove

All state lives in the `postgres-data` volume, including Tests, Memory, Runs, evidence and receipts.

```bash
docker compose restart
```

```bash
docker compose up -d --wait
```

`docker compose restart` doesn't wait for health, so run `up -d --wait` afterward to confirm. Then reopen the same `/run/<runId>` link, play its replay, and verify its receipt again with the same command.

```bash
docker compose down
```

`docker compose down` stops the stack and keeps your data. `docker compose down -v` also **permanently deletes** every Test, Run and receipt in the volumes.

## Test your own app

- **A public HTTPS site:** register its origin, for example `https://staging.example.com`, as the Project origin. The worker opens HTTPS origins directly.
- **A dev server on this machine:** the worker reaches it through a loopback relay. For an app on port 3000, start Compose with `QA_ARMY_LOOPBACK_FORWARDS=8081=sample-app:8081,3000=host.docker.internal:3000`, or put that line in `.env`. Then register `http://127.0.0.1:3000` as the Project origin. That address is the same in your browser and in the worker. On Linux, the dev server must listen on an address the Docker bridge can reach, such as `0.0.0.0`.

Test steps and the candidate URL must stay inside the Project origin. The adapter is read-only: it allows only GET and HEAD, and it fails the step on redirects.

Copy [`docs/quickstart/first-run.mjs`](docs/quickstart/first-run.mjs) as a starting point, or follow the [/qa skill](skills/qa/SKILL.md). It describes the same flow for coding agents.

## Optional adapters

- **Midscene visual assertions** need a locally served, OpenAI-compatible vision model. See [docs/midscene.md](docs/midscene.md).
- **OpenDeviceRouter device leases** run on a macOS host with Xcode simulators and are outside Compose. See [docs/devices.md](docs/devices.md).

## Develop

```bash
npm run verify:contracts
```

```bash
npm run verify:receipt
```

The workspaces are `apps/{api,worker,ui}` and `packages/{contracts,receipt,runner}`. See the README in each package. Runtime pins: Node 24.22.3, e2e 0.25.0, @midscene/web 1.14.0, Playwright 1.65.1 with its Chromium headless shell and replay encoder, Temporal TypeScript SDK 1.24.0, and OpenDeviceRouter at commit `3b5feff`. Compose pins every image by digest.

## Verified at this revision

The [self-host verification record](docs/verification.md) lists the exact commands and results.

- From a fresh public clone, `npm ci`, the contract and receipt checks, and `docker compose up -d --build --wait` all pass on a clean volume and on an existing installation.
- One real e2e Web Run passes against the sample app. It records a screenshot, a transcript and a playable 800×450 WebM replay in the UI.
- The downloaded receipt verifies offline. A modified evidence file and a wrong artifact digest both fail.
- After `docker compose restart`, the same Run reopens, its replay plays, and its receipt is byte-identical and verifies again.
- With `QA_ARMY_LOOPBACK_FORWARDS`, the worker reaches a model endpoint on the host at its own loopback address, and `GET /v1/engines` lists the Midscene adapter.

Not verified here: Midscene inference with a real vision model, native mobile device leases inside Compose, and multi-user or remote deployment.

## The self-hosted platform

Teams adopting coding agents write features faster than selector-based test suites can keep up. Existing plain-language QA tools force a bad trade: source-available/FSL local restrictions, per-seat CLI fees, fragile single-process scripts that lose evidence on crash, or $500/month entry minimums.

`QA-army/qa.army` brings these open-source components together for local verification.

| Layer | Open-source stack in `QA-army/qa.army` | What it solves |
| --- | --- | --- |
| **Interface & Workspace** | Local Web UI + REST/OpenAPI server | Author plain-language Tests, watch live Run steps, and inspect step-by-step screenshots locally |
| **Durable Orchestration** | [Temporal](https://temporal.io/) workflows | Survives runner crashes, browser restarts, and bounded retries without corrupting Run state |
| **Run & App Memory** | `PGlite` (zero-config local) or `PostgreSQL` | Stores selector/plan caches, run history, and app context locally |
| **Web & Mobile Runners** | Apache-2.0 `e2e` + [Midscene](https://midscenejs.com/) + `Alumnium` patterns | Executes plain-language `act` and observable `assert` steps across real browsers and mobile screens |
| **`$0` Device Routing** | First-class [OpenDeviceRouter](https://github.com/QA-army/open-device-router) (`odr`) | Allocates local iOS Simulators, Android emulators, GitHub runners, or free-tier device clouds with verified closure (`odr.receipt/v1`) |
| **Verifiable Evidence** | Canonical Run & Receipt schema (`packages/contracts`, `packages/receipt`) | Produces hash-checked screenshots, timings, and terminal verdicts verifiable offline |

## One contract from your laptop to Cloud and Air-Gapped Edge

`QA-army/qa.army` shares the same core Test, Run, and Receipt mental model as our standalone agent tools — so your coding agent workflows never need a rewrite as your team scales:

- **Agent Skills (`SKILL.md`):** [`QA-army/skills`](https://github.com/QA-army/skills) — `gh skill install QA-army/skills` for Claude Code, Codex, Cursor, and GitHub Copilot
- **CLI (`qa-army` / `qa`):** [`QA-army/cli`](https://github.com/QA-army/cli) — terminal setup, Test Group runs, and evidence downloads (`https://api.qa.army` today; local `qa.army` `--api-url` target planned)
- **Hosted MCP server:** [`QA-army/mcp`](https://github.com/QA-army/mcp) connects a coding agent to QA.army Cloud. The [source-local stdio MCP server](#test-this-diff-from-your-coding-agent) connects to this self-hosted installation.
- **Device Router (`odr`):** [`QA-army/open-device-router`](https://github.com/QA-army/open-device-router) — standalone `$0` browser and mobile session router

| Rung | Surface | Included | Price |
| --- | --- | --- | --- |
| **Rung 0 — Open Source** | **`QA-army/qa.army`** + **`open-device-router`** | Full local UI, Temporal durability, local memory, `e2e`/`Midscene` runners, `odr` `$0` device routing, unlimited local tests & runs (bring your own model key) | **$0 forever** |
| **Rung 1 — Cloud Free** | [qa.army](https://www.qa.army/pricing) Free | **10 saved Tests + 100 one-time Cloud Runs** (no card, pauses cleanly at `0`), GitHub PR checks, `@qa.army` signup/verification test inboxes | **$0** |
| **Rung 2 — Cloud Team** | [qa.army](https://www.qa.army/pricing) Starter / Pro | Unlimited saved Tests & unlimited seats (`$0` seat tax), `100` or `500` shared Runs/mo, protected Vercel preview checks, memory triage, human-reviewed draft fix PRs (rollout) | **$39/mo** · **$149/mo** |
| **Rung 3 — Dedicated Agent** | [qa.army](https://www.qa.army/pricing) Dedicated | `2,000` Runs/mo + isolated 24/7 cloud agent host, production-signal scout loop, dedicated SMS/OTP numbers, SSO | **$499/mo** |
| **Rung 4 — Sovereign Edge** | [Perirun (`perirun.com`)](https://perirun.com) | Sealed on-prem / private-VPC verification appliance with local models and object-locked audit receipts (`0` bytes leave your perimeter) | **Talk to us** |

## Repository layout

```text
qa.army/
├── apps/
│   ├── api/          # Local HTTP/OpenAPI server, Postgres store, scoped evidence and media
│   ├── worker/       # Durable Temporal workflows and browser activities
│   └── ui/           # Self-hosted Workspace and Run evidence UI (Svelte 5)
├── packages/
│   ├── contracts/    # Canonical OpenAPI spec, JSON Schemas, and generated TypeScript types
│   ├── runner/       # Web adapters (e2e, Midscene) and OpenDeviceRouter device sessions
│   └── receipt/      # Offline receipt verification CLI (qa-army-verify-receipt)
├── docker/           # Worker entrypoint and loopback relay
├── docs/             # Configuration, quickstart, Midscene, devices, notices
├── skills/qa/        # /qa agent skill for this stack
├── compose.yaml      # Single-host stack
├── Dockerfile        # Runtime (API + worker) and UI images
├── SOUL.md           # Mission and judgment contract
├── AGENTS.md         # Coding-agent and contributor engineering rules
└── LICENSE           # GNU AGPL version 3
```

## Contributing & agent rules

Read [SOUL.md](SOUL.md) and [AGENTS.md](AGENTS.md) before opening a pull request. Runtime dependencies must carry a permissive license (`MIT`, `Apache-2.0`, `BSD`, `ISC`, or `PostgreSQL`).

## License

Copyright © 2026 QA.army. The self-hosted platform is licensed under the [GNU Affero General Public License version 3 only](LICENSE) (`AGPL-3.0-only`). OpenDeviceRouter is licensed separately under MIT. Individually licensed files and dependencies retain their notices. See the [third-party notices](docs/third-party-notices.md).

Built by [Perirun](https://perirun.com) and maintained by [QA.army](https://www.qa.army/).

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

A rule can also include a `skills` array of approved Project skill pins in the same `{id, revision}` format. Review a proposal in **Memory → Skill review** before adding its approved revision. The local planner reads the selected skill as planning data and records its version on the dynamic Run. The browser assertion comes from the selected fact’s observed source. Redelivering an already admitted plan reopens its Runs after archival. A new candidate needs eligible pins.

Supply a build record with the canonical `revision` (full Git SHA), `artifactDigest` (SHA-256), `previewUrl` on the approved Project origin, and `diffDigest` (SHA-256 of the exact patch bytes). Bind these to the artifact actually served by the preview. Keep the build record and coverage file outside the candidate's control.

```sh
git diff --binary --no-ext-diff "$BASE_SHA" "$HEAD_SHA" > changes.patch
npm run --silent pr:test -- --pr 'owner/repository#42' \
  --diff changes.patch --candidate build.json --coverage coverage.json
```

The API defaults to `http://127.0.0.1:4400`. Set `QA_ARMY_API` for another loopback port. Each result includes the Run and attempt IDs and its canonical Run path. The command reports admission; follow each Run to its receipt to obtain the browser verdict. A retry on the same PR, candidate, diff and coverage reuses admitted Runs, including after a partial submission while the selected revisions remain eligible. If eligibility changes after a partial submission, the command reports the admitted Run paths and stops. A new head or a verified change to the diff produces fresh Runs.

### Test this diff from your coding agent

This is how you test a diff with your coding agent on QA.army OSS. The local stdio MCP server `qa-army-oss` (`apps/cli/local-mcp.mjs`) and the `pr:test` CLI talk only to your loopback API. The hosted [`QA-army/cli`](https://github.com/QA-army/cli) and [`QA-army/mcp`](https://github.com/QA-army/mcp) connect to QA.army Cloud and do not reach a self-hosted installation.

Point your agent's stdio MCP client at `apps/cli/local-mcp.mjs` in this QA.army OSS checkout after `npm ci`. The agent reads the developer-configured Git checkout, selects saved Tests and approved Project Memory, and submits to the loopback QA.army API. The ordinary local Temporal worker runs the browser. Your editor or coding agent can use its existing model.

Keep the job, build record, coverage file, and context directory outside the PR checkout's control. The build record and coverage file use the formats above. A build record must be refreshed for a different candidate. If a path has no specific rule, an optional top-level `unmatched` object in the trusted coverage file can select approved `memory` pins to create a dynamic Test for those paths. Its assertions still come from the approved sources. Without a fallback, a completely unmatched diff stops for coverage review.

For a host-process API, create a private directory and set `QA_ARMY_PR_CONTEXT_DIR` to its absolute path in the API's environment. For a Compose API, start the ordinary stack first, then enable its read-only context mount. On Linux Docker, the proxy IP below is the exact local bridge gateway for the published loopback API port.

```sh
export QA_ARMY_PR_CONTEXT_DIR="$HOME/.local/share/qa-army/pr-context"
mkdir -p -m 700 "$QA_ARMY_PR_CONTEXT_DIR"
export QA_ARMY_PR_UID="$(id -u)" QA_ARMY_PR_GID="$(id -g)"
export QA_ARMY_PR_LOOPBACK_PROXY_IP="$(docker inspect "$(docker compose ps -q api)" --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}')"
docker compose -f compose.yaml -f compose.pr-agent.yaml up -d --wait api
```

Create a local job JSON. Set the absolute paths, repository-relative PR identity, and full base commit for your Project. The build record supplies the exact head and patch digest.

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

Add this entry to your MCP client's local configuration and ask it to **test this diff**. Set `QA_ARMY_API` to the local API port. The server exposes `inspect_current_diff`, `test_current_diff`, and `read_diff_run`. Inspection lists the applicable saved Tests and returns the selected approved Memory text to your coding agent, so choose the revisions you intend the agent to see. Test Accounts are opaque IDs. `read_diff_run` follows each Run to its verdict and returns its receipt path. Fetch the evidence and receipt from the API and verify them offline. CI runs this exact agent journey on every pull request.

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

For direct HTTP, prepare the same diff with the CLI. The command writes only the PR identity, immutable candidate, patch digest, counts and selected revision IDs to the private directory. The API accepts the resulting content digest and checks eligibility again before admission.

```sh
node apps/cli/pr-diff.mjs --pr team/app#7 --diff changes.patch \
  --candidate build.json --coverage coverage.json --prepare "$QA_ARMY_PR_CONTEXT_DIR" > prepared.json
jq '{deliveryId}' prepared.json | curl --fail-with-body -sS -H 'Content-Type: application/json' \
  --data-binary @- "http://127.0.0.1:4400/v1/workspaces/$(jq -r .workspaceId prepared.json)/projects/$(jq -r .projectId prepared.json)/pr-diff-runs"
```
