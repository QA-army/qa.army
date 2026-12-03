# Automatic reuse of Steps from saved Tests

**Proposed behavior for founder review.** A Test author writes **Open Project Integrations** and defines what proves it passed. When a required Project is missing, QA.army finds Steps in an authorized saved Test that can create and verify one. It runs only through the first verified handoff. The author can inspect how QA.army reached Integrations without selecting a setup Test, mapping an output, or preparing a Project by hand.

The first release covers one saved Web Test supplying one Project ID to one dependent Step. A **Test** is the saved object. A **Step** performs an action or assertion. A **handoff** carries a value established by an assertion in this Run. The QA.army Project that owns both saved Tests and the Project created inside the application under test have different IDs and roles. This specification uses **source Test** for the Test whose Steps supply the handoff.

## What happens on the PR Preview

The parent Run starts on the admitted PR revision and preview artifact with the Staging Sign-in Account. Its **Open Integrations** Step requires a specific Project that this user can open in the PR Testing Workspace. The final assertion checks both that Project's identity and the Integrations heading.

| Source Step in **Onboard a new Project** | Behavior in this Run |
| --- | --- |
| 1. Sign in | Verify the current session is for the required user, target and active account lease. Reuse it if they match. Otherwise execute the source sign-in Step with the authorized Test Account. |
| 2. Open the Workspace | Verify the application Workspace identity. A matching display name alone cannot establish it. |
| 3. Create a Project | Record the Run's creation intent, execute this Step, and capture the returned or observed Project ID provisionally. |
| 4. Verify the new Project is visible | Read the created record back in the intended Workspace. Match its identity to the captured ID and this Run's creation, then publish the verified `projectId`. |
| 5. Generate the first Test | Record that this Step was outside the selected prefix. It does not execute. |

The parent opens Integrations for the exact verified ID. A heading on another Project fails the parent assertion. The Run records the cleanup outcome for its temporary Project. If the source is **Create a Project** and ends at Step 4, QA.army runs the whole four-Step Test with the same handoff rule. If the parent already has one verified, compatible Project that satisfies the request, it can proceed directly, recording how it established that fact. A request for a *new* Project still requires creation.

## How QA.army chooses the Steps

1. Infer the required record, scope and observable condition from the dependent Step and its assertion. For this example the required value is a Project ID for a Project the signed-in user can open in the intended Workspace. If the Step gives insufficient information to establish that requirement, report what is missing.
2. At Run admission, freeze the parent Test revision, candidate and eligible source revisions. Resolve within the caller-authorized QA.army Workspace and owning Project. Evaluate eligibility for this Environment, preview revision, artifact, application Workspace and Test Account permissions. A later Test edit cannot change the Steps in this Run. Permissions and account lease validity still apply when Steps execute.
3. Search the **Steps and their observable outcomes** in those revisions. Titles can help find candidates. A Test named **Create a Project** whose last Step only clicks **Create** cannot supply a verified Project ID. Previous passing Runs can help identify candidates. Only evidence collected against this Run's target can establish the value it uses.
4. For each compatible source, choose the earliest prefix whose assertion identifies the required record and supports a typed output. An earlier click, toast or heading shared by all Projects is insufficient. Inputs and the binding from the verified `projectId` to the parent's Project are resolved by QA.army. Show why the selected assertion establishes that binding.
5. Check the current state before starting side effects. If several Projects are visible and the parent requires a particular one, establish its identity from the Test's requirement. If compatible sources imply materially different records, permissions or effects and the requirement cannot distinguish them, report the ambiguity before creating anything. For sources that establish the same outcome with equivalent effects, choose the shortest admissible prefix and record a stable tie-break using the source Test ID. Reject self-reference and cycles. The first release supports one source level.
6. Execute the selected prefix against the current target. Earlier Steps may be satisfied by a fresh, attributable observation, as with sign-in. Populate the parent's input only after the verification Step succeeds. A missing ID, wrong Workspace or revoked permission leaves the dependent assertion untested.

## Who proposes a handoff and who executes it

On a first request, the proposed planner uses the existing knowledge graph’s built-in vector search. For **“I need an existing Project”**, it can retrieve **“Add your first website”** even when neither the title nor the Step text uses the word *Project*. The graph supplies the source Test, neighboring Steps and prior scoped evidence. Hermes Soldier reasons over authorized saved Tests and approved Memory. It inspects surrounding Steps to find the earliest assertion that verifies the requested record. A signup journey that creates a different Workspace is an attractive text match and an incompatible source for this request.

Hermes Soldier proposes the source revision, ordered Step IDs through the verification Step, typed output and parent binding. Its proposal has no execution authority. The QA.army API independently resolves those IDs against the authoritative saved revisions, checks permissions, scope, target compatibility, declared output and consumer input types, and records the validated mapping. The Temporal workflow and runner recheck the admitted candidate, current lease and pinned mapping, then execute the Steps and collect fresh red or green assertion evidence. A proposal or stored Memory cannot produce a passing assertion.

**Plan once, verify every Run.** Keep the validated mapping and its compatibility conditions. On a subsequent compatible PR Preview, revalidate authorization, revisions, Step identities, assertions, output type and target relationship. Pin the new preview artifact for that Run. Reuse the mapping with zero Hermes planning calls when those checks pass. A changed assertion, output contract, requirement, source revision or permissions invalidates the affected mapping. Replan only against currently authorized sources when possible. An incompatible boundary cannot be crossed by replanning. Every Run still verifies a fresh Project ID on its own target and gathers its own evidence. The reusable mapping contains no Project IDs from past Runs, session tokens or passwords.

The OSS workflow can execute a valid authorized mapping from local configuration or local storage offline with locally available dependencies. It performs the same validation and obtains a fresh output. Hosted Hermes is an optional planning provider from the OSS runner’s perspective. The graph, versioned Step discovery and approved Memory are existing building blocks. Automatic planning and verified resume described here are proposed behavior.

## Resuming, interruption and cleanup

The Run durably identifies the parent Step occurrence, selected source revision and prefix, scope, output verification and evidence. Before a create, persist a unique creation intent scoped to this Run and occurrence. Record ownership as soon as the target confirms creation. An interruption between creation and ownership recording requires reconciliation against the original intent. The target must support an idempotent create or an unambiguous, verifiable means to find that same creation. When the result is uncertain, stop and expose the uncertainty instead of guessing which Project to create or delete.

Publish the verified output and authorize one parent continuation as a durable state change. Retrying delivery uses the same continuation identity. A restart before verification can reconcile the existing Project and verify it. A restart after handoff must recover the recorded value and continuation. The parent has exactly one logical execution and verdict for that Step. If an interrupted external action has an unknown outcome, prove its result or report it as unverified. Duplicate deliveries do not authorize replaying an unknown side effect.

On success, failure or cancellation, wait for dependent work to stop using the record, then clean up only the application Project demonstrably created by this Run. Cleanup is retryable, including after worker restart. Never delete pre-existing test data. Overlapping Runs hold distinct ownership records and cannot read each other's handoffs or delete each other's Projects. Failed cleanup records the outstanding resource for reconciliation. Preserve the actual assertion and cleanup results separately.

## What the author can inspect

A Run can summarize **“Used Onboard a new Project, Steps 1–4. Continued with Open Integrations.”** Expansion shows the source and parent revisions, candidate, source Step range, why existing state was reused or setup was necessary, the verifying assertion, the safe named output, the parent Step that consumed it, and the cleanup result. The report distinguishes Steps that ran, Steps satisfied by verified current state, suffix Steps omitted by design, and dependent assertions left untested. Expanding evidence or refreshing the page is read-only.

If setup Step 4 fails, link to its assertion evidence and identify the missing verified Project ID. If setup passes and Integrations is broken, report the parent assertion failure and retain the successful setup evidence. If there is no compatible source, name the required starting condition. Preserve the ordinary Run verdict and attach the reason at the relevant Step. A CLI authentication error from a separate operation establishes nothing about the Test Account's UI permissions.

Authentication material stays in the existing governed credential path. A session can establish **who** is acting. The verified Project ID identifies **what** they are acting on. The Run retains redacted evidence under the existing access policy. Passwords, cookies and session tokens are never Step outputs. The existing account guidance and upstream named-session behavior describe the authentication boundary. [QA.army Test Accounts](test-accounts.md) · [e2e authentication](https://e2e.com/docs/authentication)

The delivery plan defines the evidence required to ship and the wallet and authoring decisions still open for review. [Delivery plan](automatic-step-reuse-plan.md)
