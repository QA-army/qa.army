# `qa-bench`

Reproducible benchmark harness comparing `e2e-vanilla`, `vostride-agent-qa`, and `qa-army-adr007` across the core scenario matrix (`suites/core-scenarios.json`):

- **`web-benchmark`**: adversarial DOM surfaces (shadow DOM, nested iframes, native dialogs).
- **`bug-garden`**: planted defects requiring AppMap frontier reachability, skeptical personas, and false-positive trap rejection.
- **`explore-bench`**: explorer artifact traps vs real regressions.
- **`mobile-benchmark`**: Android permission sheets and iOS payment sheets.
- **`self-healing` & `memory-learning`**: `.e2e/cache/` 0-LLM repeat replay, session-start pinned `RunContext`, mandatory session-end `qa.hermes-memory-receipt.v1`, and secret scrubbing.
- **`api-contract`**: read-only OpenAPI coverage and tenant-isolation checks.

## Commands

```sh
npm test --workspace @qa-army/bench
npm run bench --workspace @qa-army/bench
node bench/runner.mjs --markdown
node bench/runner.mjs --out /tmp/qa-bench-out
```
