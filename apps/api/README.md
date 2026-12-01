# QA.army local API

The trusted single-operator API listens on `127.0.0.1:4400` by default. Set `DATABASE_URL` to a PostgreSQL database. Start it from the workspace root with `npm start --workspace @qa-army/api`. The API and worker initialize the same SQL schema on startup.

For a container, set `HOST=0.0.0.0` and publish the UI or API on the host’s loopback interface. Set `QA_ARMY_PUBLIC_ORIGIN` to the browser UI origin when using a proxy. Set `QA_ARMY_WORKSPACE_ID` to scope the deployment, including Run deep-link resolution, to one Workspace. Without that setting the operator can access all local Workspaces. Remote multi-user deployments require an authenticating gateway that enforces tenant scope.

Use the versioned [HTTP contract](../../packages/contracts/openapi.json). PUT a Workspace, Project, immutable Memory revisions and immutable Test revisions before Run admission. Targets and sources must share the Project’s registered HTTP(S) origin. Read `GET /v1/engines` and send one returned descriptor in the admission. The list describes configured adapters and their read-only capabilities. Execution and observation establish readiness. To enable Midscene discovery, configure `QA_ARMY_LOCAL_MODEL_URL`, `QA_ARMY_LOCAL_MODEL_NAME`, and `QA_ARMY_LOCAL_MODEL_FAMILY` identically on the API and worker before starting them. The model endpoint must be an HTTP loopback IP reachable from the worker. Local Runs use zero spend units. Submitting the same key with the same input returns the existing Run and attempt. A different payload returns 409. Cancellation recorded before the worker checkpoints its verdict wins. A cancellation arriving after that checkpoint returns the current snapshot and preserves the recorded verdict, including while receipt finalization is pending.

Run `npm test --workspace @qa-army/api` for the HTTP admission-to-cancellation journey using PGlite. Set `QA_ARMY_E2E_DATABASE_URL` to a disposable PostgreSQL database to run the same journey with real connection concurrency.


Scoped evidence URLs serve recorded WebM video and PNG screenshots inline when the stored descriptor and file signature agree. Players can seek with a single HTTP byte range. Other evidence downloads as an attachment.
