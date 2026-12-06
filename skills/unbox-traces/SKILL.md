---
name: unbox-traces
description: Diagnose AI step decisions, cache replay hits, and locator drift using qa.unbox-trace.v1 artifacts.
---

# `unbox-traces` — AI Trace & Cache Replay Diagnostics

1. Open the Run's `qa.unbox-trace.v1` artifact via `view_evidence` / `qa_api_call` before proposing any test edit or code patch.
2. Distinguish **0-LLM cached steps (`fromCache: true`)** from live model steps (`fromCache: false`). If a cached locator broke after an intentional UI rename, refresh the Test's `.e2e/cache/` rather than filing a product bug.
3. Verify `summary.modelCalls` matches step-level metrics and confirm zero credentials appear in `turns[].instruction` or `toolCalls`.
