# QA.army local API

The trusted single-operator API listens on `127.0.0.1:4400` by default. Set `DATABASE_URL` to a PostgreSQL database. Start it from the workspace root with `npm start --workspace @qa-army/api`. The API and worker initialize the same SQL schema on startup.

For a container, set `HOST=0.0.0.0` and publish the UI or API on the host’s loopback interface. Set `QA_ARMY_PUBLIC_ORIGIN` to the browser UI origin when using a proxy. Set `QA_ARMY_WORKSPACE_ID` to scope the deployment, including Run deep-link resolution, to one Workspace. Without that setting the operator can access all local Workspaces. Remote multi-user deployments require an authenticating gateway that enforces tenant scope.

Use the versioned [HTTP contract](../../packages/contracts/openapi.json). PUT a Workspace, Project, immutable Memory revisions and immutable Test revisions before Run admission. Targets and sources must share the Project’s registered HTTP(S) origin. Read `GET /v1/engines` and send one returned descriptor in the admission. The list describes configured adapters and their read-only capabilities. Execution and observation establish readiness. To enable Midscene discovery, configure `QA_ARMY_LOCAL_MODEL_URL`, `QA_ARMY_LOCAL_MODEL_NAME`, and `QA_ARMY_LOCAL_MODEL_FAMILY` identically on the API and worker before starting them. The model endpoint must be an HTTP loopback IP reachable from the worker. Local Runs use zero spend units. Submitting the same key with the same input returns the existing Run and attempt. A different payload returns 409. Cancellation recorded before the worker checkpoints its verdict wins. A cancellation arriving after that checkpoint returns the current snapshot and preserves the recorded verdict, including while receipt finalization is pending.

Run `npm test --workspace @qa-army/api` for the HTTP admission-to-cancellation journey using PGlite. Set `QA_ARMY_E2E_DATABASE_URL` to a disposable PostgreSQL database to run the same journey with real connection concurrency.


Scoped evidence URLs serve recorded WebM video and PNG screenshots inline when the stored descriptor and file signature agree. Players can seek with a single HTTP byte range. Other evidence downloads as an attachment.

## Review a generated skill

A Hermes integration submits a proposal with `POST /v1/workspaces/{workspaceId}/projects/{projectId}/memory/skill-proposals`. Send a stable `id`, the generating `runId` and plain `text` up to 16,384 characters. The API records the scoped Run's Test revision and attempt. Repeating the same proposal returns revision 1. Reusing its ID for different content returns a conflict.

Open the Project’s **Memory → Skill review** to inspect the text and originating Test and Run. Approval appends a revision. A correction starts another review. Archiving ends eligibility for future admissions. Review actions use the existing Memory version API. The self-hosted operator owns review. An integration exposing tools to a generator should expose only proposal submission.

Planners can read `GET /v1/workspaces/{workspaceId}/projects/{projectId}/memory/eligible-skills`. Each entry is an approved Memory document with `kind: "hermes_skill"`. Select the relevant entries and pin their IDs and revisions in the saved Test’s `memoryRevisions`. Run admission checks the same eligibility rule. A pending correction leaves the last approval eligible. A newer approval or archive requires a fresh selection for new Runs. Historical Runs retain their original pins and worker snapshots. Treat the text as Project data during planning. It grants no tool access or execution authority.

The local PR planner queries approved facts and skills by the IDs selected in its coverage file. Each generated skill stays attached to its immutable Test revision, Run and attempt. After writing the first skill, operate the volume with a version that supports Skill records. Older binaries reject the added Memory fields during response validation. Preserve the volume and new Run evidence when rolling back application code.

## Prepared PR diff admission

`POST /v1/workspaces/{workspaceId}/projects/{projectId}/pr-diff-runs` takes a `PreparedDiff` with one SHA-256 `deliveryId` and returns a `PrDiffAdmission` with canonical Run paths. The API reads its operator-configured `QA_ARMY_PR_CONTEXT_DIR`, checks the content hash, Project scope, saved Test versions and currently approved Memory, then uses its existing admission and evidence flow. An unavailable or foreign context returns 404. A changed approval that prevents a new delivery returns a conflict. A client can replay an already admitted delivery. The API accepts direct loopback connections for this operation. The optional Compose overlay also accepts its explicitly configured local bridge peer on the loopback-published API. The CLI prepares the content-addressed descriptor on disk. HTTP and MCP accept no descriptor path, raw Test Account secret or executable command.

A prepared delivery that becomes ineligible partway returns HTTP 409. The optional `admittedRunIds` array identifies Runs already admitted in this Project. The local MCP tool returns their canonical paths in `admittedRunPaths` so the operator can recover their evidence.

Project Test Groups have a scoped catalog at `GET /v1/workspaces/{workspaceId}/projects/{projectId}/test-groups`. Each group includes its saved Test IDs. Create a named group with an idempotent PUT to `test-groups/{groupId}`. Move an existing Test with `PUT tests/{testId}/group`, supplying its current `previousGroupId`, `previousRevision` from the group’s `membershipRevisions`, and destination `groupId`. Concurrent moves with a stale origin return 409. Existing Tests acquire a persisted Default group on upgrade. A move preserves Test revisions and Run receipts.
