# QA.army Run contract v1

The canonical API description is [openapi.json](openapi.json). It generates the JSON Schema 2020-12 definitions and TypeScript bindings. Consumers can import `paths` and `components` as types from `@qa-army/contracts`. Node hosts use `validateContract(name, unknownValue)` at trust boundaries. Browser clients should use type-only imports.

## Local service boundary

The API listens on port 4400 in the `api` service. The UI uses a same-origin proxy for `/v1` and has a stable `/run/:runId` deep link. Resolve the Run's authorized Workspace and Project via `resolveLocalRun`, then fetch the scoped Run. Call `getRunEvents` with the exclusive `after` cursor, refresh the Run snapshot on reconnect, and deduplicate by attempt and sequence. The UI branches on separate Run, evidence, replay, receipt and cleanup states. Optional live and replay capabilities can expire. Scope checks belong on the server.

The `api` and `worker` services share Postgres and a Temporal task queue. Suggested internal endpoints are `postgres:5432` and `temporal:7233`. Fetch `GET /v1/engines` for the configured engine and adapter descriptors. Readiness is established by execution. Only the API accepts admissions. One idempotency key maps to one frozen request per project. A different request reusing the key conflicts. Save Workspace, Project, approved Memory and immutable Test versions before admitting a Run. Admission resolves and verifies these versions against stored data. Provider support and authorization are runtime decisions.

## Validation

From a workspace root use `npm run verify:contracts --workspace @qa-army/contracts`. Standalone bootstrap from this folder uses `npm install --ignore-scripts --no-package-lock` followed by `npm run verify:contracts`. After editing the OpenAPI document run `npm run generate`. Check in both generated outputs.

[Examples](examples/) are synthetic fixtures for interface development. Their origin uses the reserved `.test` domain. Monetary units are zero in the local fixture. A SHA-256 manifest proves integrity relative to a trusted expected manifest. A producer signature and trusted identity are distinct capabilities. Interpret missing legacy data as unknown. Treat a real Run as verified only with its bound candidate, observed steps and evidence.
