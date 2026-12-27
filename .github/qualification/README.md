# CI acceptance harness

[`ci.yml`](../workflows/ci.yml) runs on every pull request and on `main`. Every job checks out the exact candidate commit from a fresh public clone: the PR head, not GitHub's merge preview. Require the `required` check on `main`. It passes only when every job below passes on that commit.

| Job | What it proves |
| :-- | :-- |
| `packages` | `npm ci` resolves each `@qa-army/*` package to its workspace. The contract, receipt, API, runner and UI checks pass. A real Temporal dev server and PostgreSQL survive a worker interruption and restart. |
| `install` | [`verify.sh`](verify.sh) follows [docs/verification.md](../../docs/verification.md): `docker compose up -d --build --wait`, a first Run through the public API, then offline receipt verification. A wrong digest, a wrong revision, a changed transcript and a changed screenshot must all be refused. [`browser.mjs`](browser.mjs) opens the Run page, decodes a replay frame, and checks the screenshot and the receipt check in the browser. After `docker compose restart` the same Run reopens and its receipt is byte-identical. An agent-style client then uses the local stdio MCP server to list the applicable Tests, submit the diff, follow each Run to its verdict, fetch its evidence and receipt, and verify the receipt offline; the CLI and HTTP redeliveries reuse the same Runs. After `down` and `up`, the earlier Run is still listed and a second Run verifies. Five more `down`/`up` cycles each admit a Run as soon as `up --wait` returns, and every Run must pass. |
| `receive` | A fresh runner downloads only the exported build. It checks the SHA-256, loads the six images, pulls nothing, and repeats the journey with a screenshot tamper check. |
| `project-tabs` | With loopback-only networking and no inherited credentials: Workspace Test submission and Test Groups, scoped Test Accounts with approved post-login pixels, versioned Project Memory, skill review, a local PR diff through the CLI, and seeking the Run page replay to each step (`verify-replay-seek.mjs`). |

Update `browser.mjs` in the same pull request as any Workspace or Run page change it exercises.

## QA.army check

CI never reports the QA.army check. The genuine check comes only from the QA.army GitHub App, on the exact head, against the matching build.

1. `install` runs on amd64 and arm64 and uploads `qa-army-candidate-<sha>-linux-<arch>` for each. It contains `qa-army-compose-linux-<arch>.tar.zst`, `SHA256SUMS` and `runtime-manifest.json` with `source_revision`, image IDs and the service mapping.
2. Release independently approves the artifact and stages its six linux/arm64 images. The receiver starts the genuine OSS services with a fixed host-owned profile. The ZIP, bundle, head and installed images are bound together. Candidate scripts and Compose configuration stay outside the host control path.
3. A trusted public quickstart and offline receipt check run on the live TLS origin. The protected publisher creates the ordinary, nonproduction GitHub Deployment carrying the artifact and Run receipt. The QA.army Project watching this repository then evaluates the candidate and reports the App check on that same SHA.

When a pull request closes, [`pull-request-closed.yml`](../workflows/pull-request-closed.yml) runs without permissions. Its completion starts the `cleanup` job in [`qualification-publish.yml`](../workflows/qualification-publish.yml) from `main`, which removes the preview and marks its Deployments inactive. GitHub does not start `pull_request` workflows for a pull request with merge conflicts; that preview is left to the receiver's own time limit.

The receiver powers itself off when idle. `receiver-command.sh` starts it and waits for it to accept commands before publishing or cleaning up. Starting the receiver does not approve a build: step 2 still applies to every head.

A missing artifact, a mismatched SHA-256 or revision, or a missing Deployment leaves the check absent, and the pull request does not merge.
