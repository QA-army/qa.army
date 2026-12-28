# QA.army worker

The worker picks up admitted Runs from the API’s PostgreSQL outbox. Each Run attempt has a stable Temporal workflow ID. The workflow carries the Run ID and attempt ID. The activity loads the pinned Test revision, Project and candidate from PostgreSQL.

## Start

Use Node 22.22.3 or later in the 22.x line, or Node 24.8.0 or later. Install the workspace dependencies and the runner’s Chromium browser. The worker uses the Temporal TypeScript SDK 1.24.0.

```sh
npm start --workspace @qa-army/worker
```

Set `DATABASE_URL` to the API’s PostgreSQL database. Set `TEMPORAL_ADDRESS` to the Temporal service accessible from the worker. The defaults are `temporal:7233`, namespace `default` and task queue `qa-army-runs`. Override the latter two with `TEMPORAL_NAMESPACE` and `TEMPORAL_TASK_QUEUE`. Use one Temporal deployment and queue for a shared admission database.

The e2e web adapter runs locally. To configure Midscene, set the same `QA_ARMY_LOCAL_MODEL_URL`, `QA_ARMY_LOCAL_MODEL_NAME` and `QA_ARMY_LOCAL_MODEL_FAMILY` on the API and worker. The model server must be reachable at a loopback HTTP address from the worker. Use `GET /v1/engines` to discover configured descriptors.

## Outcomes and recovery

The worker runs one browser activity at a time per process. A Run waiting for its turn in that process keeps heartbeating to Temporal. The worker stores validated step observations and evidence bytes in PostgreSQL. Once the runner releases its resources, the worker verifies the receipt once and commits the outcome, finalized Run snapshot, and receipt in a single transaction inside the same activity, so the verdict does not wait for other queued Runs. A separate, idempotent activity finalizes the Run if execution was interrupted. Cancellation and the outcome checkpoint use the same row lock. Cancellation accepted before the checkpoint wins. A later request leaves the recorded outcome intact.

After an interruption, the replacement worker finalizes any committed outcome without revisiting the target. A missing outcome after execution started produces an error with unobserved steps marked unknown and unconfirmed cleanup reported explicitly. Recovery can remove scratch owned by the interrupted attempt on the same host. `QA_ARMY_RUNNER_SCRATCH_ROOT` accepts an absolute, private directory when an operator needs a stable location for that purpose. Outside Docker, that directory (or the default under the system temporary directory) must be owned by the worker's user with mode `700`. When a step errors, the worker logs a `runner_step_error` JSON line with a redacted reason, and the step transcript adds the same reason for Runs without a Test Account.

Once verified WebM bytes are present, the Run exposes the scoped evidence URL in `replay.url`. Clients can play it through the API. The receipt binds the artifact digest and evidence hashes. Producer authentication and the QA.army PR check use their own trusted provenance.

## Verify restart behavior

Use a disposable PostgreSQL database and a Temporal test namespace on loopback. The PostgreSQL user needs permission to create and drop the uniquely named schema used by this journey. Set `QA_ARMY_E2E_DATABASE_URL`, `TEMPORAL_ADDRESS` and, if needed, `TEMPORAL_NAMESPACE`. Install Chromium in the environment accessible to Playwright. Set `QA_ARMY_E2E_ARTIFACT_DIR` to retain the synthetic receipts, event streams and evidence.

```sh
npm run verify:restart --workspace @qa-army/worker
```

The journey admits saved Tests through HTTP, terminates a worker at an observed boundary and starts its replacement on the same queue. It checks a passing assertion, a caught mismatch, malformed adapter output and interruption during navigation. It also exercises late cancellation, duplicate dispatch, byte verification and browser replay through the scoped Run URL.

Newly dispatched Tests use Temporal workflow type `testRunWorkflow`. The worker also registers `qaRun` to finish existing histories. Both use the original Run/attempt workflow ID and the same execution and finalization activities. An unacknowledged dispatch recovers the original execution. On a shared queue, finish replacing older pollers before dispatching the new type. The single-worker Compose service replaces its old container during upgrade. Drain active work before rolling back to a worker that only registers `qaRun`.

## Verify a busy queue

This journey uses the same PostgreSQL and Temporal variables as the restart journey, and needs no browser. It starts two worker processes with a runner that takes a fixed time per Run.

```sh
npm run verify:queue --workspace @qa-army/worker
```

It checks that a finished Run shows its verdict while other Runs are still queued, that Midscene Runs survive waiting behind a long e2e Run, that the `finalizeAttempt` activity publishes the verdict when the immediate write fails, that finalizing twice changes nothing, and that cancelling a waiting Run frees its place. It takes about two minutes. Pass `queue <Runs> <milliseconds>` or `mixed <milliseconds>` to print measurements for one scenario.
