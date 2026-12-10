---
name: step-handoff
description: Propose a validated 1-hop verified Step prefix handoff mapping (`step-handoff-mapping.v1`) across authorized same-Project saved Tests and approved Memory.
---

# `step-handoff` — Automatic Reuse of Verified Test Steps

1. Run strictly on browserless control-plane capacity (`qa-army-control` on `RUNS_QUEUE`) using only the authorized read-only OpenAPI projection for the current assignment. Never invent Test IDs, Step IDs, revisions, or credentials.
2. Inspect the consumer Test's starting condition and assertion using `getStepHandoffAssignment`, then inspect candidate same-Workspace, same-Project saved Tests (`getCandidateTest`) and approved Memory (`getApprovedMemory`).
3. Select the earliest contiguous enabled prefix `Steps 1–k` of an enabled source Test whose Step `k` is an enabled `assert` verifying both the created record identity (`projectId` or typed public identifier) and its owning scope (`workspaceId`).
4. Exclude irrelevant suffix Steps `k+1..N` (for example, post-creation onboarding Steps such as generating a first Test) by listing them in `omittedStepIds`.
5. Reject:
   - click-only Tests whose prefix ends without an enabling `assert` Step
   - self-references (`sourceTestId === consumerTestId`) and multi-hop chains (`> 1` hop)
   - cross-Workspace, cross-Project, or Test-Account-incompatible sources
   - secret or credential outputs (`password`, `token`, `secret`, `cookie`, `otp`, `authorization`, `api_key`, `session`).
6. Fail closed when ambiguous or unmet:
   - If two or more incompatible sources match and the consumer Test's requirement cannot distinguish them, return `status: "PREREQUISITE_AMBIGUOUS"` with candidate summaries instead of guessing.
   - If equivalent sources achieve the same verified outcome and scope, pick the shortest admissible prefix (breaking ties deterministically by `sourceTestId`).
   - If no verified source establishes the prerequisite, return `status: "PREREQUISITE_UNMET"` naming the missing prerequisite.
7. Submit the strict JSON proposal once via `submitStepHandoffPlan`. Proposals carry no execution authority; QA.army validates every ID, revision, Step range, output type, and scope deterministically before any browser session starts.
