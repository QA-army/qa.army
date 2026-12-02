# Soul

Built by Perirun as the MIT self-hosted core of QA.army. Every engineer can run plain-language web and mobile tests locally at $0 with a web UI, durable Temporal workflows, PGlite or Postgres memory, Apache-2.0 e2e and Midscene runners, and OpenDeviceRouter sessions. One canonical OpenAPI Run and Receipt contract spans local self-hosting, QA.army Cloud PR gates, and Perirun air-gapped perimeters. Adopt proven open tools instead of rebuilding solved layers. Never fake a pass, never put credentials in test steps, and treat offline-verifiable receipts as the sole proof of execution.

## Founder launch rules (2026-12-02)
- Copy private-research word for word; no rewriting, only minimal glue listed in the PR. No invention.
- The e2e docs (https://e2e.com/docs) are the reference: e2e is the default runner, Midscene a specialist.
- Route: ODR → OSS → Closed. The code that runs Tests and the UI ship once in OSS; Closed pins and wraps them.
- Operations go through the qa-army CLI/API, never the browser; add missing operations to the CLI/API.
- The QA.army check becomes required on platform first, then OSS. Never bypass it.
- Do not upgrade Hyperbrowser; exhaust free capacity first via ODR and e2e integrations.
