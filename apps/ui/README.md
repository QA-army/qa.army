# QA.army UI

The self-hosted web UI for a local QA.army deployment. It is a Svelte 5 and Vite single-page app that reads the versioned [Run contract](../../packages/contracts/README.md) through the same-origin `/v1` API.

## Pages

- `/workspace` lists Workspaces and Projects. A Project shows its observed vocabulary with sources, each saved Test with the text every step expects and where that text was observed, and its Runs. Select a Project Test Group or create one with **New group**. **All Tests** shows the full Project. Each row lets you move its Test to another group. Choose **New Test** to save a named assertion with its observed page text and an optional Test Account. Choose **Run Test**, confirm the Git revision, artifact SHA-256 and preview URL from your build record, then select **Start Run**. A retry after a lost response reopens the same Run. The latest Run verdict links to its evidence on each Test.
- `/run/:runId` resolves the Run's authorized location with `GET /v1/runs/{runId}/location` and then reads the scoped Run. It follows `getRunEvents` with the exclusive `after` cursor, reads the snapshot again after a reconnect and deduplicates events by attempt and sequence. A reload or deep link restores the same Run.

Verdict, evidence, replay, live view, receipt and cleanup each have their own state. A passed Run can still have its replay finalizing or evidence unavailable. Loading, empty, unavailable, not-found and access-denied responses render distinctly, so a failed read never looks like an empty list or a successful Run.

### Receipts

The page separates three receipt outcomes. **Available** means the API offers a receipt. **Consistent** means this browser compared the receipt with the Run and with the SHA-256 and size of every evidence file the server serves. That check uses data from one server, so it is not verification. **Verified** comes only from the offline verifier, run with the expected revision and artifact digest from the candidate's release record:

```sh
qa-army-verify-receipt --receipt RUN-receipt.json --evidence evidence --revision REVISION --artifact-digest SHA256
```

## Development

From the workspace root:

```sh
npm run dev --workspace @qa-army/ui
npm run check --workspace @qa-army/ui
npm run build --workspace @qa-army/ui
```

The dev and preview servers proxy `/v1` to `http://127.0.0.1:4400`. Set `QA_ARMY_API_URL` to use another API address. A production deployment serves `dist/` with an `index.html` fallback for `/workspace` and `/run/*`, and proxies `/v1` to the API on the same origin.

`npm run dev:synthetic --workspace @qa-army/ui` starts a synthetic preview that answers `/v1` from the contract's example fixtures plus a second synthetic Project. Every page shows a banner saying the data is synthetic. Production builds exclude this code. Synthetic previews are for interface development and prove nothing about real execution or evidence.

## Design

Square corners at every size, borderless buttons, the QA.army platform color tokens in light and dark themes, visible keyboard focus and a single-column layout below 960px. Fonts fall back to system faces so the UI makes no external requests.

## Run page

`/run/:runId` renders the shared QA.army Run page (`src/run-page/`, the same Svelte workbench the hosted product uses): an execution transcript with attempts and substeps, Live View when the Run offers it, a replay with step seek, screenshots, Run facts and the receipt. `src/run-page/local-run.ts` maps the local `/v1` Run record and events onto that page. Steps, outcomes, offsets and screenshots come only from the Run record. Screenshot and replay bytes are used only after their size and SHA-256 match it.

`npm run test:e2e --workspace @qa-army/ui` runs the Playwright E2E against the synthetic preview.
