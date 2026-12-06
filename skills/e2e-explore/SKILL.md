---
name: e2e-explore
description: Drive live goal- and persona-scoped exploration via QA.army Explore Runs and AppMap frontier queries.
---

# `e2e-explore` — Live Goal & Persona Exploration

1. Query `GET /v1/projects/{projectId}/app-map/frontier` first so every new charter targets unvisited or under-tested screens instead of re-walking already covered routes.
2. Launch bounded explorations via `POST /v1/projects/{projectId}/explore-runs` (`mode: "read-only"` by default; one flow/route per charter, `maxSteps: 6`).
3. Never report unverified model claims as confirmed bugs: convert high-severity candidate findings into saved `e2e` repro Tests (`POST /v1/projects/{projectId}/tests`) and run them (`POST /v1/runs`) to verify deterministic `ASSERTION_FAILED`.
