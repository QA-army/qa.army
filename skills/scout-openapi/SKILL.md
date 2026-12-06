---
name: scout-openapi
description: Execute @testerarmy/scout OpenAPI sweeps and track API operation coverage alongside UI AppMap coverage.
---

# `scout-openapi` — OpenAPI Contract & Endpoint Coverage

1. Pass `openApiSpecUrl` on `POST /v1/projects/{projectId}/explore-runs` to run read-only `GET`/`HEAD`/`OPTIONS` contract sweeps first.
2. Require explicit Workspace authorization before enabling mutating verbs (`POST`, `PUT`, `PATCH`, `DELETE`), and clean up synthetic test data.
3. Prioritize uncovered operations from `qa.scout-coverage.v1` (`uncovered[]`) and cross-check tenant-isolation boundaries (`401`/`403` vs `200`).
