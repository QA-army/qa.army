# Self-host verification

This is the release acceptance journey for the self-hosted stack. Run it from a fresh public clone of the candidate commit, on a machine that meets the [prerequisites](../README.md#prerequisites). The pull request that publishes a candidate records its commit, image IDs, Run ID and receipt digest.

## Journey

```bash
git clone https://github.com/QA-army/qa.army.git && cd qa.army && git checkout <candidate-sha>
```

```bash
npm ci
```

```bash
npm run verify:contracts --workspace @qa-army/contracts
```

```bash
npm run verify:receipt --workspace @qa-army/receipt
```

```bash
docker compose config --quiet
```

```bash
docker compose up -d --build --wait
```

```bash
docker compose ps
```

```bash
QA_ARMY_OUT=first-run npm run quickstart
```

```bash
CANDIDATE_SHA=$(git rev-parse HEAD)
```

```bash
CANDIDATE_DIGEST=$(shasum -a 256 docs/quickstart/sample-app/index.html | cut -d' ' -f1)
```

```bash
./node_modules/.bin/qa-army-verify-receipt --receipt first-run/receipt.json --evidence first-run/evidence --revision "$CANDIDATE_SHA" --artifact-digest "$CANDIDATE_DIGEST"
```

Then complete these checks:

1. Open the printed `/run/<runId>` link. Confirm the verdict, each step's expected and observed text, the screenshot, and that the replay plays.
2. Change a copy of one evidence file and confirm the verifier exits with code 1. Do the same with a wrong `--artifact-digest`.
3. Run `docker compose restart`, then `docker compose up -d --wait`. Keep the volumes. Reopen the same Run, play the replay, download the receipt and evidence again, and verify them. The receipt bytes must not change.
4. Run `docker compose down`, then `docker compose up -d --wait`. This starts the existing installation. Confirm earlier Runs are still listed, and admit a new Run.

## Results on the publishing candidate

Recorded on macOS with Docker Desktop on `linux/arm64`, Node 24 on the host and Node 24.22.3 in the images.

| Check | Result |
| :-- | :-- |
| `npm ci` from a fresh clone | Pass in about 6 s, including the OpenDeviceRouter Git dependency fetched over public HTTPS |
| `npm ci` in a clean `node:24.22.3-bookworm-slim` container with no git binary, SSH or npm cache | Pass. The UI also builds there. |
| Contract and receipt checks | Pass |
| `docker compose config --quiet` | Pass |
| `docker compose up -d --build --wait` on a new volume | All six services healthy. Both one-shot jobs exited 0. |
| Worker image | Chromium headless shell 159.0.8154.6 launches. The replay encoder produces playable WebM. |
| First Run, e2e Web adapter, sample app | `passed`. Evidence: a 1280×720 PNG screenshot, a transcript, and an 800×450 WebM replay. The receipt is available. |
| Time from `git clone` to first passing Run | About 40 s with Docker's layer cache warm. A cold first build takes a few more minutes to download images, Chromium and npm packages. |
| Offline receipt verification | `integrity: verified`, 3 artifacts |
| Evidence with an appended byte, a flipped byte, or a wrong artifact digest | Each rejected with exit code 1 |
| `docker compose restart`, then `up -d --wait` | Healthy in about 8 s. The same Run reopens and its replay plays. The receipt is byte-identical and verifies again. A new Run passes. |
| `down`, then `up -d --wait` on the existing installation | Healthy. Earlier Runs are retained. |
| `docker compose restart postgres` | The API and worker restart once automatically, then the next Run passes. |
| Midscene network path | The worker reached a host endpoint through `QA_ARMY_LOOPBACK_FORWARDS`. `/v1/engines` lists `midscene`. No inference was run. |

Not verified: Midscene inference with a real vision model, device leases (they're outside Compose), `linux/amd64` hosts, and remote or multi-user deployment.
