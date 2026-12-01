# Configuration

Compose reads optional overrides from `.env` in the repository root. [`.env.example`](../.env.example) lists every setting. Changes take effect after `docker compose up -d --wait`.

## Ports and isolation

| Setting | Default | Notes |
| :-- | :-- | :-- |
| `QA_ARMY_UI_PORT` | `4300` | Web UI. `/v1` is proxied to the API on the same origin. |
| `QA_ARMY_SAMPLE_PORT` | `4301` | Quickstart sample app |
| `QA_ARMY_API_PORT` | `4400` | API for scripts and agents |
| `QA_ARMY_TEMPORAL_UI_PORT` | `8233` | Read-only Temporal UI |
| `QA_ARMY_PROJECT` | `qa-army` | Compose project name. A different name runs a separate stack with its own volumes. |

Every port binds to `127.0.0.1`. PostgreSQL and Temporal gRPC are reachable only inside the Compose network. QA.army has no login at this revision. Treat each install as a single operator. For remote or multi-user access, put an authenticating gateway in front that enforces Workspace scope. Set `QA_ARMY_WORKSPACE_ID` to limit the deployment to one Workspace.

The API accepts requests whose `Host` is a loopback name, or `api` inside the network. A browser `Origin` must match the host it called. Use `http://127.0.0.1:4300` or `http://localhost:4300` as-is. If a gateway serves the UI under another hostname, set `QA_ARMY_PUBLIC_ORIGIN` to that browser origin.

## Parallel Runs

| Setting | Default | Notes |
| :-- | :-- | :-- |
| `QA_ARMY_PARALLEL_RUNS` | `2` | Runs that execute at the same time, from `1` to `5`. The worker container starts this many worker processes. Each runs one Run at a time in its own Chromium session from OpenDeviceRouter. Further Runs wait in the queue. |

The worker container's shared memory is 1 GB. The worker is healthy only after every process polls Temporal. If one process exits, the container restarts and interrupted attempts are recovered as after any restart.

## Data

| Volume | Contents |
| :-- | :-- |
| `postgres-data` | QA.army database (`qa_army`): Workspaces, Projects, Memory, Tests, Runs, events, evidence bytes and receipts. It also holds Temporal's `temporal` and `temporal_visibility` databases. |
| `worker-scratch` | Per-attempt browser scratch space. The worker removes it after each attempt and reclaims it after an interruption. |

Back up the stack with `docker compose exec postgres pg_dumpall -U qa_army > backup.sql`. `QA_ARMY_POSTGRES_PASSWORD` sets the database password only when a volume is first created. To change it later, update the role in PostgreSQL as well.

## Reaching the app under test

The e2e Web adapter opens HTTPS origins directly. It accepts plain HTTP only on loopback hosts. The worker container therefore runs a small TCP relay, [`docker/loopback-forward.mjs`](../docker/loopback-forward.mjs). It listens on `127.0.0.1` inside the worker and forwards each port to a target:

```text
QA_ARMY_LOOPBACK_FORWARDS=8081=sample-app:8081,3000=host.docker.internal:3000
```

- `8081=sample-app:8081` is the bundled sample app. Keep this entry for the quickstart.
- `3000=host.docker.internal:3000` forwards to a dev server on your machine. Register `http://127.0.0.1:3000` as the Project origin.
- On Linux, `host.docker.internal` maps to the Docker host gateway through `extra_hosts`. The dev server must listen on an interface that the bridge can reach.

The Run receipt records the URL that the worker observed. The Project origin and Test step URLs must use the worker's address.

## Temporal

| Setting | Default |
| :-- | :-- |
| `TEMPORAL_NAMESPACE` | `default` |
| `TEMPORAL_TASK_QUEUE` | `qa-army-runs` |

The `temporal-namespace` job creates the namespace with 7-day retention if it is missing. The worker waits for the Temporal frontend before it starts polling, which keeps `docker compose restart` clean. Run history in QA.army does not depend on Temporal retention. Receipts and evidence stay in the `qa_army` database.

## Images

| Image | Pin |
| :-- | :-- |
| `postgres:17.12-bookworm` | `sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7` |
| `temporalio/server:1.32.2` | `sha256:7bf69188a6232fea14869b9cef3d94aa82a1601d99517f7e86c71f22da4e0670` |
| `temporalio/admin-tools:1.32.2` | `sha256:4a95866efba29d7e17ab012df5232795e8b0ad0f7d5f9d1ec4df321f7792a754` |
| `temporalio/ui:2.56.1` | `sha256:584dd3408ab8333888d50b12d4a683e550e963409bf95fa2c9159d40d7cb825f` |
| `node:24.22.3-bookworm-slim` (build base) | `sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530` |
| `nginx:1.30.0-alpine` (UI base) | `sha256:0272e4604ed93c1792f03695a033a6e8546840f86e0de20a884bb17d2c924883` |

Each digest is a multi-architecture index that covers `linux/amd64` and `linux/arm64`. The [`Dockerfile`](../Dockerfile) builds two local images. `qa-army-runtime` runs the API and worker and contains Chromium headless shell and the Playwright replay encoder. `qa-army-ui` contains the static UI behind nginx.
