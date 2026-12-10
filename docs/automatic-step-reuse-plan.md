# Delivery plan for automatic Step reuse

**Approved delivery plan.** The first release proves one Web journey with one saved source Test, one dependent Step and one verified `projectId` (and binding `workspaceId`). The author supplies **Open Project Integrations**, the intended PR Preview, and a Test Account. QA.army owns prerequisite inference, source selection, the cutoff, and the binding. The [specification](automatic-step-reuse.md) defines what the author sees.

## Inventory the existing contracts

Existing saved-Step proposals preserve source Test revision and Step IDs and can retain a prefix for a new draft Test. Versioned fragment discovery already provides scoped citations, neighbor context and account or entity bindings. These author-time capabilities supply provenance and retrieval patterns for the plan. Reusing a verified prefix inside an executing parent requires a durable Run-specific handoff and continuation. Before implementation, map the saved Test, Memory and graph contracts to those needs, including how stale or unauthorized results are excluded. No deployment of automatic planning is asserted here.

### Qualify the installed e2e interfaces

Previously, the OSS runner pinned `e2e` and `@e2e-dev/core` at `0.25.0` and `@e2e-dev/web` at `0.17.0`, where `test.step` was `undefined` and `openHost()` did not report nested named Steps. Upstream **`e2e@0.26.1`**, **`@e2e-dev/core@0.26.1`**, **`@e2e-dev/web@0.17.2`**, and **`@e2e-dev/mobile@0.13.1`** now ship native `test.step<T>(title, fn)` (nested report steps and typed return values) alongside `test.extend()`, `test.setup()` + `session.save()`, `agent.extract()`, and `request`. [Runner dependencies](../packages/runner/package.json) · [Runner registry](../packages/runner/registry.js) · [e2e named Steps](https://e2e.com/docs/reference/test#test-step)

As the first implementation gate (Wave 0), upgrade `packages/runner/package.json`, `packages/runner/registry.js`, `packages/workflow/e2e/web/package.json`, and `infra/soldier/tools/package.json` to `e2e@0.26.1` / `@e2e-dev/web@0.17.2` / `@e2e-dev/mobile@0.13.1` and qualify them via `packages/workflow/verify-e2e-handoff-primitives.mjs`. Verify nested Step return values and report hierarchy, test-scoped fixture yielding and reverse teardown (on pass and assertion failure), named-session isolation (`test.setup` / `session.save`), exact live assertions, and authenticated API readback (`request`). Interpret validated `step-handoff-mapping.v1` data strictly through trusted predeclared operations (`0` generated code evaluated). [Fixtures](https://e2e.com/docs/fixtures) · [Authentication](https://e2e.com/docs/authentication) · [Assertions](https://e2e.com/docs/reference/expect) · [API testing](https://e2e.com/docs/api-testing)

## 1. Prove selection and one real handoff in OSS

Use the normal saved-Test and Run entry points. Ground prerequisite inference in the dependent action and assertion. Find eligible revisions using source Steps, effects and verifying assertions. Use the existing revisioned contracts, Run admission, worker and evidence path. Keep target checks in place for both setup and the dependent Step. Start with the Web adapter and actions needed to create and read back a Project. Define the validated mapping envelope and local execution first. Run an authorized mapping from local configuration with hosted Hermes disconnected. Include provenance, source and consumer revisions, ordered Step IDs, verification point, typed binding and compatibility rules. Store each Run’s output and evidence separately.

Exercise a local application with real browser interactions and persistent application records. Save **Open Project Integrations** and **Onboard a new Project** in the same owning QA.army Project. Start with an empty application Workspace. Submit the parent through the normal Run API. Capture the chosen immutable revision, which Steps ran, the current Run's creation and verification evidence, and the parent assertion on that same ID. Verify cleanup independently by observing the target. Give the source's fifth Step an observable effect and prove it never happened. Repeat with the four-Step **Create a Project** source. Bind a source revision at admission, edit the saved Test before execution, and prove the Run used its original revision.

**Expected successful trace.** The account session is verified. The Project fixture enters the named source Step, executes Steps 1–4, obtains the Project ID, and verifies the Project and Workspace on the current preview. It records the hard assertion and yields the two IDs. The dependent named Step opens the exact Project and proves the Integrations heading. The application receives zero requests to generate a first Test. Fixture teardown removes the temporary Project and verifies its absence.

**Expected failure trace.** If Step 4 observes another Workspace, capture the failing source assertion. No verified output is yielded, Integrations remains untested, and ownership reconciliation accounts for any temporary record. If the worker stops after a verified yield but before the dependent Step begins, Temporal recovers the same binding. It resumes once if still authorized, or cancels and reconciles cleanup if cancellation was requested. Capture an actual restart witness in milestone 2.

**Exit evidence.** There is one parent Run, an inspectable source prefix, one verified handoff, one completed dependent Step, and zero remaining temporary Projects. Record the candidate revision and artifact, receipt and evidence links. Existing saved Tests without a missing prerequisite still use their ordinary Run path. A local receipt proves local execution. The hosted witness is a separate gate.

## 2. Prove truthful failures, isolation and recovery

Use saved end-to-end Tests and real target observations at the following boundaries. Check both the recorded outcome and the application's records. A skipped assertion contributes no passing coverage.

| Scenario | Acceptance evidence |
| --- | --- |
| Required Project already exists | Verify scope, identity and access, run the parent once, and show that the original Project still exists after cleanup. |
| Right and wrong sign-in sessions | Reuse only a current, matching, authorized lease. An incompatible session is discarded or a fresh authorized sign-in is performed. A missing permission prevents setup. |
| Missing or ambiguous supplier | A same-title Test with only a click, two incompatible sources or an inaccessible revision yield a specific unmet starting condition. No temporary Project or parent assertion exists. |
| Wrong target or cyclic source | Reject cross-Workspace, owning-Project, Environment, candidate or account bindings and cycles before execution. Observe no target mutation and no disclosure of out-of-scope Test details. |
| Setup fails or cannot verify its output | The failed source Step has evidence. The parent Integrations assertion never executes. Clean up a created resource only when ownership is established. |
| Integrations is broken after successful setup | The source verifies the exact Project ID. The parent fails its own heading or identity assertion. The receipt retains both observations. |
| Retry at each handoff boundary | Interrupt after target creation but before ownership is recorded, after verification but before continuation delivery, and during parent execution. With duplicate delivery, observe one created Project and one logical parent Step and verdict. Explicitly report any unreconciled external outcome. |
| Cancel or run concurrently | Cancel around creation, handoff and parent execution. Restart a worker during cleanup. Run two parents concurrently on the same preview. Each Run can claim and delete only its own Project. Receipts retain cancellation and cleanup outcomes. |
| Cleanup cannot complete | The assertion result remains visible, the exact outstanding owned Project is attributable, and retrying cleanup removes only that resource. |

**Exit evidence.** Preserve the good and deliberately broken Run receipts plus restart, cancellation, concurrency and cleanup records. The witness identifies which negative case reached the Integrations assertion and which left it untested. Review projection and evidence redaction alongside shared OSS behavior.

## 3. Qualify hosted consumption on an exact PR Preview

Pin the qualified OSS release in the hosted adapter. Keep target admission, Workspace authorization, account leasing and wallet policy in their existing hosted layers. Reuse OSS resolution, handoff and continuation semantics. Verify the target actually supports reconciling interrupted Project creation and cleaning up owned Projects, with Run-owned evidence. Where reconciliation or ownership cannot be established, surface the blocker before enabling that creation path.

Connect Hermes Soldier to the existing knowledge graph’s built-in vector search and approved Memory. Verify that the API validates every proposal before persistence and that the Temporal workflow and runner validate the mapping and execute it against the current artifact. Capture these ordinary end-to-end planning cases, with separate counts for actual Hermes planning calls, e2e action-cache hits, action-model calls and fresh assertions. Zero Hermes calls establishes planning reuse. A verified action recording can save additional model calls where it matches. Report evidence for every outcome. [e2e replay cache](https://e2e.com/docs/cache)

| Case | Acceptance evidence |
| --- | --- |
| First compatible source | An empty Workspace and “I need an existing Project” retrieve “Add your first website” through Step/outcome similarity. Include a competing signup flow that creates a different Workspace. One Hermes planning call proposes the correct source and earliest verified prefix. The API accepts the typed binding, and the current Run proves the created Project and parent assertion. |
| Next compatible PR Preview | Zero Hermes planning calls. Revalidate the saved mapping. Admit the new revision and artifact. Capture a distinct newly created Project ID, current Run evidence, a fresh Integrations assertion and cleanup. |
| Source assertion or output changes | Invalidate the prior mapping before execution. With a compatible replacement available, observe one new planning call and the new source revision and Step IDs. With no verified replacement, record the missing prerequisite and the untested parent assertion. |
| Permission or target changes | Reject the old mapping on revalidation. Search only within current authority if a new plan is possible. An unauthorized source must never execute. |
| Broken preview with valid mapping | The mapping is reusable and the current target still fails its own Integrations assertion. Previous green evidence and a cache hit cannot change that verdict. |

Start the parent Run using the normal QA.army API or CLI on the intended PR Preview in the empty PR Testing Workspace, with the Staging Sign-in Account. Record both the owning QA.army Project and the application Workspace. Retain the preview SHA and artifact, parent and source Test revisions, Run and Replay links, verified Project ID, Integrations assertion, and independently checked cleanup. Repeat on a deliberately broken Integrations preview. The successful and failing Runs together demonstrate that source success cannot hide a regression. A flat Test that spells out the entire onboarding journey cannot qualify automatic discovery.

**Exit evidence.** Release has passing required CI and the genuine QA.army check on each exact delivery head. Verify the released journey against the intended revision. Record expected and actual hosted wallet treatment using the policy approved before rollout.

## 4. Make the same decision inspectable in every client

Expose the Run's prerequisite decision, selected prefix and evidence through the shared contract, then project it consistently into the Run UI, API, CLI and MCP. An author can identify a missing prerequisite, inspect why a source was selected, verify where it stopped, and open the failing Step's evidence. Clients read one Run record. Refreshing, expanding or reading it twice produces zero new executions or wallet entries. Authoring an ordinary source Test still works independently of reuse.

**Exit evidence.** An author submits the example through an ordinary product interface and diagnoses both failure cases without manually choosing setup, mapping an output or seeding a Project. Check the same Run identifiers and assertions through each client.

## Approved decisions

- **Hosted wallet (`ADR-003`):** Meter the parent Test and its reused 1-hop source prefix together as **`1 Web Run`** inside the unified 5-rung wallet (`1 Web Run = 1 Run`, subject to the disclosed per-Run timeout cap). Mapping revalidation, authoring previews (`POST .../handoff-preview`), and reading Run handoff receipts burn **`0` Runs**. Before a hosted Run starts, disclose the applicable cap and record the actual charge.
- **Authoring and inference UX:** Support **both** proactive authoring preview (`POST /v1/workspaces/{workspaceId}/projects/{projectId}/tests/{testId}/handoff-preview` in the Compact Test Editor and `qa-army tests handoff-preview` CLI) **and** fail-closed runtime status (`PREREQUISITE_AMBIGUOUS` / `PREREQUISITE_UNMET` with `0` target mutations and dependent assertions left `UNTESTED`). An unverified match never supplies an output.
- **Unified two-mode handoff contract (`step-handoff-mapping.v1`):** Support both **`REUSED_EXISTING_STATE`** (`0` mutations, `0` teardown when verified compatible state already exists on target) and **`EXECUTED_SOURCE_PREFIX`** (durable `creation_intent_id` before create, `test.extend()` + `test.step<T>()`, live `assert` + `agent.extract`/`request`, `ownership_confirmed_at`, and Run-owned reverse teardown with Temporal `CancellationScope.nonCancellable` crash recovery) under one schema across `ODR → OSS → Closed`. Broader output types, multi-hop suppliers, and Step extraction into saved Tests remain out of scope for the first handoff release.
