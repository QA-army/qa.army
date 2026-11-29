# qa.army

The Agentic QA Platform for everyone — self-host plain-language web and mobile tests with a web UI, run memory, Temporal durability, e2e/Midscene runners, and OpenDeviceRouter. MIT-licensed.

This repository runs QA.army on one machine with Docker Compose. You save a grounded Test and run it in a real browser. Each Run records its expected and observed result, a screenshot, a replay video and a receipt, and you can verify the receipt offline.

## Prerequisites

- Docker Engine 27 or later with Compose 2.24 or later, or a current Docker Desktop. Allow about 4 GB of disk for images. Both `arm64` and `amd64` hosts work.
- Node.js 24.8 or later with npm 11. Node runs the quickstart script and the offline receipt verifier on your machine.
- Git.

No model key, paid service or mobile device is required.

## Start QA.army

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
| `worker` | Temporal worker. It runs Chromium with the e2e and Midscene adapters. | not published |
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

The workspaces are `apps/{api,worker,ui}` and `packages/{contracts,receipt,runner}`. See the README in each package. Runtime pins: Node 24.22.3, e2e 0.25.0, @midscene/web 1.14.0, Playwright 1.65.1 with its Chromium headless shell and replay encoder, Temporal TypeScript SDK 1.24.0, and OpenDeviceRouter at commit `e43e4a2`. Compose pins every image by digest.

## Verified at this revision

The [self-host verification record](docs/verification.md) lists the exact commands and results.

- From a fresh public clone, `npm ci`, the contract and receipt checks, and `docker compose up -d --build --wait` all pass on a clean volume and on an existing installation.
- One real e2e Web Run passes against the sample app. It records a screenshot, a transcript and a playable 800×450 WebM replay in the UI.
- The downloaded receipt verifies offline. A modified evidence file and a wrong artifact digest both fail.
- After `docker compose restart`, the same Run reopens, its replay plays, and its receipt is byte-identical and verifies again.
- With `QA_ARMY_LOOPBACK_FORWARDS`, the worker reaches a model endpoint on the host at its own loopback address, and `GET /v1/engines` lists the Midscene adapter.

Not verified here: Midscene inference with a real vision model, device leases inside Compose, and multi-user or remote deployment.

## License

QA.army's own code is [MIT](LICENSE). Third-party components keep their own licenses. See [docs/third-party-notices.md](docs/third-party-notices.md).
