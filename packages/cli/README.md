# QA.army CLI

> **Canonical source notice:** [`QA-army/cli`](https://github.com/QA-army/cli) (`cli/`) is the single canonical source for `@qa-army/cli`.
> Do not edit mirrored files under `packages/cli/` directly; update `QA-army/cli` first and sync via `node scripts/sync-from-cli.mjs --from <path-to-cli>`.
> CI verifies provenance and zero local drift via `node scripts/verify-cli-parity.mjs`.

`qa-army` (also `qa`) is the lightweight command-line control plane for [QA.army](https://www.qa.army/) (built by [Perirun](https://perirun.com)): author durable plain-language Tests for web, mobile, desktop, and Mac, run PR and manual checks, and inspect verifiable JSON Run receipts. Requires Node.js 22+; MIT licensed.

## Start

```sh
npm install -g @qa-army/cli@0.2.16
# or install directly from the GitHub Release archive:
# npm install -g https://github.com/QA-army/cli/releases/download/v0.2.16/qa-army-cli-0.2.16.tgz
qa-army auth agent-register --email you@example.com
qa-army status --json
qa-army capabilities
```

Working from Claude Code, Codex, Cursor, or GitHub Copilot? Install the companion skills repository first (`gh skill install QA-army/skills` or [QA-army/skills](https://github.com/QA-army/skills)), then author typed steps with an enabled assertion using the [Test example](examples/signup.test.json) and [test-writing skill](https://qa.army/skill.md):

```sh
qa-army setup --app-url https://example.com --project-name Example --input "$(cat test.json)"
```

`setup` creates or reuses the selected Workspace/Project/Test, starts **one Run**, prints its live URL, and waits for the result. Use `--workspace wsp_...` when the target is ambiguous. Credentials belong in the native keyring or governed runtime injection, never Test text or command arguments.

## Where `cli` fits in the QA.army & Perirun stack

`QA-army/cli` stays a fast, standalone zero-browser package (`@napi-rs/keyring` only) so CI jobs and coding-agent sandboxes can install it in seconds without pulling worker or browser runtimes:

| Target | Surface | Role of `qa-army` CLI | Status |
| --- | --- | --- | --- |
| **Rung 1–3 — QA.army Cloud** | `https://api.qa.army` ([www.qa.army](https://www.qa.army/pricing)) | Default target today. `$0` Free includes **10 Tests and 100 Cloud Runs/mo (renews monthly)** (`2` managed concurrent, `30d` retention, no card). Web, mobile, desktop, and Mac are on every plan. Paid tiers (`$39/mo` Hobby: `150` Runs/mo, `2` managed concurrent, `90d`; `$249/mo` (`$2,490/yr` list; `$149/mo` launch offer locked 12 mo, first 20 teams, monthly billing) Startup: `750` Runs/mo, `5` managed concurrent, `180d`; `$499/mo` Boost: `3,000` Runs/mo, `15` managed concurrent, `365d`; **BYOK concurrency uncapped across all plans**) add monthly Run pools, PR gates, and human-reviewed Verified Fix Draft PRs. | **Available** |
| **Rung 0 — Self-Hosted (`AGPL-3.0-only`)** | [`QA-army/qa.army`](https://github.com/QA-army/qa.army) (`localhost`) | Same canonical OpenAPI Test/Run/Receipt contract against a local `AGPL-3.0-only` `qa.army` server (`MIT` subpackages per `NOTICE`; `Temporal` + `PGlite`/Postgres + `e2e`/`Midscene` + `odr`), without sending cloud WorkOS credentials off canonical HTTPS origins. | **Planned (`v0.1` bootstrap)** |
| **Standalone `$0` Device Routing** | [`QA-army/open-device-router`](https://github.com/QA-army/open-device-router) (`odr`) | Direct `$0` `MIT` iOS Simulator, Android emulator, and free-tier device-cloud sessions (`odr.receipt/v1`). `qa-army` manages Tests and Runs; `odr` routes raw device sessions. | **Available (`odr` repo)** |
| **Rung 4 — Sovereign Edge** | [Perirun (`perirun.com`)](https://perirun.com) | Sealed private-VPC or on-prem verification perimeter speaking the canonical QA.army API (`0` bytes leave the boundary). | **Talk to us** |

Community & support: [QA.army Discord](https://discord.gg/8RVerm2eF).

## Develop

```sh
npm ci
npm run validate
```

Packaging changes also require `npm run verify:public`. Keep Linux, macOS, and Windows CI green. Read [SOUL.md](SOUL.md), [AGENTS.md](AGENTS.md), the [capability map](docs/CAPABILITIES.md), and [surface map](docs/REPOSITORY_PARITY.md). Unsupported operations return `REQUEST_CAPABILITY`, never a fabricated success.

Codex: open this repo folder as the project and select Worktree from `main`. `.codex/environments/environment.toml` provides setup, cleanup, and actions; dependency installation is explicit.

## Run evidence history

Use `qa-army runs list --test tst_... --trigger manual` for manual Run evidence and `--trigger deploy` for deployment/PR evidence. Omit `--trigger` to retain the all-Runs history. Use `--before` with the returned `next_before` and preserve `--trigger` when paging; `--limit` accepts 1–50 (default 20). The server applies the filter before pagination and retains Workspace authorization. A filtered response with a missing or different Run trigger is rejected, including during a backend rollout. Filtering reads evidence; it never changes Run outcomes or establishes a passing PR check.

## PR review links with QA.army evidence (release validation pending)

```sh
qa-army prs approval-links --project prj_... --json
```

This command and MCP `prs.approval_links({ project_id })` call the same
authenticated `GET /v1/projects/{projectId}/pr-approval-links` endpoint.
QA.army's proprietary cloud service owns authorization, GitHub observations and
evidence aggregation; the public CLI remains a thin adapter.

Use an authorized Cognito user session or a governed claimed WorkOS agent.
Profile API keys and setup-only credentials are denied. Preserve `403` as an
error; never switch identities or substitute credentials to bypass it.

The response covers at most 10 QA-observed PRs for the Project, not all PRs
assigned to the user. Show the returned review links and server `qa_state`,
freshness and evidence reasons; preserve any truncation warning. Selected Run
attempts, evidence finalization and cleanup affect evidence readiness. Observed
checks are not the repository's required branch rules. Preserve missing, stale,
failed and blocked evidence.

Review links navigate to human review; this command does not approve, merge,
start Runs or establish merge readiness. API errors remain errors. Availability
requires the matching server endpoint, an authorized credential and a released
client; this source addition alone does not establish live availability.

## Product memory

Memory management is undergoing release validation. Use a user session or profile API key; claimed WorkOS credentials do not authorize Memory management. Review evidence before approving proposals and keep credentials in Test Accounts. Published memory assists Test creation and individual Run actions; saved assertions still verify current behavior.

## Native build registration & macOS / Firebase / TestFlight (`v0.2.15+`)

`builds list --project prj_...`, `builds reserve --project prj_... --input JSON --request-key KEY`, `builds complete --build nbd_...`, `builds sources --project prj_...`, `builds sources-connect --project prj_... --provider firebase_app_distribution|apple_testflight --secret-env ENV`, `builds sources-disconnect --project prj_... --provider ...`, `builds releases --project prj_... --provider ...`, and `builds import --project prj_... --request-key KEY --source ...` use the canonical Product API. Supported build formats include Android `.apk`, iOS `.ipa` / `.app.zip` / `.app.tar.gz` / `.app.tgz`, and Desktop (macOS Apple Silicon `desktop-macos-arm64` & Linux `desktop-linux-1440x900`) `.dmg` / `.app.zip` / `.pkg` / `.html` / `.zip` up to 512 MiB. Reserve metadata is `{ "filename": "Example.app.zip", "platform": "ios", "size": 123, "sha256": "<64 lowercase hex characters>" }`.

For `builds sources-connect`, store credentials (`FIREBASE_TOKEN` / GCP service-account JSON or App Store Connect `.p8` key) in an environment variable (`--secret-env`, default `QA_ARMY_BUILD_SOURCE_SECRET`) — never pass secrets in CLI flags or Test steps. Use a user session or profile API key; claimed WorkOS credentials can read sources/releases and run `builds import`, while connect/disconnect/reserve require a user session or profile API key. PUT direct uploads to the reservation's short-lived upload URL with its supplied headers, without your Product bearer token. Keep the same request key for an ambiguous reserve or import retry. Registered files are immutable and do not prove native execution or a passing Run.

### Per-PR dynamic and regression runs

QA.army runs **dynamic tests** and **regression tests** on qualifying pull requests with a matching Vercel preview when the QA.army GitHub App is installed, the Project's integration is connected, and both suites are configured. Proven live on [QA-army/landing-marketing#37](https://github.com/QA-army/landing-marketing/pull/37) and [#38](https://github.com/QA-army/landing-marketing/pull/38): the App posted a `QA.army` check against the Vercel preview URL for the PR head revision, reported both suites as `PASSED (COMPLETE_EXECUTION)`, and linked dashboard verification `prv_...` plus individual Run attempts. Success requires complete passing Runs, finalized evidence, and confirmed cleanup for both suites. No applicable tests is not a passing Run.

Those per-PR Runs are **server-owned**. They are not started by a repository GitHub Actions workflow calling the CLI. Landing-marketing's `validate` workflow only runs marketing/package checks; the `QA.army` check comes from the GitHub App ([qa-army](https://github.com/apps/qa-army)).

Use the CLI to configure and read that live path:

```sh
# Dynamic PR Tests — owner/user session or profile API key
qa-army prs settings --integration int_...
qa-army prs configure --integration int_... --request-key configure-pr-001 --input '{"enabled":true,"max_tests":3,"test_account_ids":[],"sandbox_confirmed":true}'
qa-army prs usage --workspace wsp_...

# Regression via deployment watch (saved Test Groups on preview deploys)
qa-army prs watch --integration int_...
qa-army prs watch-update --integration int_... --input '{"repository_id":"123456789","test_group_ids":["tgr_00000000000000000000000000000001"],"enabled":true}'

# Read a PR verification after the App posts the check
qa-army prs list --project prj_...
qa-army prs get --verification prv_...
qa-army prs approval-links --project prj_... --json
qa-army runs list --test tst_... --trigger deploy

# Explicit rerun / cancel / promote (reuse --request-key after an uncertain response)
qa-army prs rerun --verification prv_... --request-key rerun-pr-001
qa-army prs cancel --verification prv_... --request-key cancel-pr-001
qa-army prs promote --verification prv_... --test tst_... --group tgr_... --request-key promote-pr-001
```

A governed claimed WorkOS agent can use `prs list`, `prs get`, and explicit `prs rerun` within the claiming user's authorized Workspace. Dynamic settings, configuration, usage, cancellation, and promotion require a supported user session or profile API key. Project integration listing (`projects integrations`) and deployment-watch management (`prs watch`, `prs watch-update`) accept a user session or profile API key; deployment-watch updates also accept a claiming user who is a current Workspace OWNER. `prs get --verification prv_...` returns `verification.check_run_id` and `verification.a2ui` when available, and `runs get --run run_...` preserves `charge` (`{ state, units } | null`). The server retains preview qualification, current-revision checks, idempotency, and Run limits.

Enable dynamic tests only after configuring the matching Vercel Project and confirming sandbox safety. Planning is included; each completed generated Test consumes one shared Workspace Run. `prs rerun` may consume up to three new Runs. Do not automatically rerun ambiguous mutations.

There is no `qa-army pr run-dynamic` or `qa-army ci` command (`REQUEST_CAPABILITY`). To run a saved Test yourself from CI or an agent, use the existing cloud path:

```sh
qa-army tests run --test tst_... --wait --json
# Concurrent Project or Regression Suite runs across Test Groups (v0.2.14+):
qa-army tests run --project prj_... --parallel 5 --wait --json
qa-army tests run --project prj_... --integration int_... --parallel 5 --wait --json
```

### Step handoffs, System of Record memory, and Project bugs (`v0.2.14+`)

```sh
# 1-hop verified step handoffs (0 Runs charged)
qa-army tests handoff-preview --test tst_... [--source-test tst_...] --json
qa-army tests handoff-mappings --test tst_... --json
qa-army tests schedule-set --test tst_... --every-minutes 1440 --json
qa-army tests schedules --project prj_... --json
qa-army tests schedule-clear --test tst_... --json

# System of Record memory & PR intent amendments
qa-army memories list --project prj_... --layer business --json
qa-army memories code-map --project prj_... --json
qa-army memories sla --project prj_... --json
qa-army memories sla-update --project prj_... --input '{"target_screen_coverage_pct":80,"target_transition_coverage_pct":80,"freshness_window_hours":168,"block_pr_on_sla_breach":false}'
qa-army memories refresh-summary --project prj_... --json
qa-army memories ingest-signal --project prj_... --request-key sig-001 --input '{"source_provider":"POSTHOG","external_id":"drop-1","title":"Checkout drop","content":"Users abandon step 2","detected_drift":true}'
qa-army prs amend-intent --verification prv_... --request-key amend-001 --input '{"head_sha":"<40-hex-sha>","decision":"AMEND_INTENT","rationale":"Approved checkout intent change."}'

# Project bug tracking & Verified Fix Draft PRs
qa-army bugs list --project prj_... [--state-group TRIAGE] [--category LATENCY_CPU] --json
qa-army bugs show --project prj_... --bug QAW-12 --json
qa-army bugs triage --project prj_... --bug QAW-12 --action accept --json
qa-army bugs fix --project prj_... --bug QAW-12 --request-key fix-qaw-12-001 --target-mode PR_HEAD --json
qa-army bugs settings --project prj_... --continue-on-assertion-failure false --auto-fix-p0-p1-pr-regressions false --json
```

Inject `QA_ARMY_API_KEY` or a governed access token through your secret mechanism; never put credentials in process arguments. The Free plan is $0 with 10 Tests and 100 Cloud Runs/mo (renews monthly, 30-day retention, 2 managed concurrent, uncapped BYOK), no credit card required. Web, mobile, desktop, and Mac are on every plan. For more capacity, Upgrade or Get started.

## Screen graph and execution platforms

`qa screen-graph crawl <url> --project prj_... [--depth 0-4] [--budget 1-12] [--wait] [--json]` creates a screen graph (`release validation pending`). v0 sends `platform: "web"`. `--depth` defaults to 2 and `--budget` defaults to 8. The command generates an idempotency key, or sends `--request-key`. `qa screen-graph get <id> [--screen scr_...]` reads a graph or one screen. `qa screen-graph journeys <id>` lists journeys and the step path from each edge chain. These calls are not metered Test Runs. The product route returns HTTP 503 until screen-graph storage is applied.

`qa tests create`, `qa tests run --test`, and `qa runs create` accept `--platform web|ios|android|desktop|mac`. Web, mobile, desktop, and Mac are on every plan. The CLI sends the value and prints the server's plan or runner error. `ios`, `android`, `desktop`, and `mac` currently return `platform runner not yet available`. `--platform` applies to one Test. `--local` stays a capability request. See [docs/local-runner.md](docs/local-runner.md) and [docs/personas.md](docs/personas.md).

## ACT outcomes

Saved ACT steps accept an optional `verification` object: `expectation` (text), `timeout_ms` (1000–120000, default 30000), and `checks` (up to eight `{ "query": "Visible value to read", "equals": "Exact value" }` entries). `equals` can be text, a number, or a boolean. The server freezes inferred expectations when omitted; ambiguous outcomes error before mutation. A dispatched action alone cannot pass. Explicit Assert and Screenshot steps keep their independent roles and order; screenshot-only Tests remain valid. Run receipts support context versions 1 through 5, including historical Runs.


## Generated journey metadata

Focused generation in the QA.army app can compose one ordinary Test from versioned steps in existing Tests when journey discovery is enabled. Generation itself is not execution evidence. CLI and MCP continue to save supplied steps directly.

Preserve the optional `journey` object when editing a generated Test. It records source Test/step IDs and versions, inferred transitions, unresolved prerequisites, and observed identity bindings. References such as `{{binding.game}}` use a value captured from a fresh earlier ACT or Verify observation; the final independent Verify compares the actual identity again. Never replace these with a guessed ID or an instruction to “remember” a game/account. RunContext v5 freezes the composition for that Run. Explicit Verify and Screenshot remain ordinary steps.

A source changing during generation requires generating again. A missing or ambiguous identity produces `ERROR`; an observed identity mismatch produces `FAILED`. Graph retrieval and past receipts cannot make a new Run pass. Disabling journey generation leaves existing manual Tests and ACT verification available.

## Daily product clarifications (release validation pending)

Read the stable Project/UTC-day set with `qa-army memories questions --project prj_...` or MCP `memories.questions`. A set has three context-grounded questions with three choices each, or an exhausted empty state. Answer with `qa-army memories answer --project prj_... --input JSON` or `memories.answer`. The body contains `day`, `question_id`, expected `revision` (initially 0), zero-based `choice` (0–2), `skipped`, and optional `elaboration`. For a skip use `choice: null` and `skipped: true`.

Answers are customer-declared intent and require owner review before publication, even when an owner answers. Corrections append history; stale concurrent answers return a conflict. Never infer customer intent or submit a suggested choice automatically. Published answers may be supplied to future generation; supply does not prove influence or improved results.

To revisit a saved set, select its date in Memory, use CLI `memories questions --project prj_... --day YYYY-MM-DD`, or pass `day` to MCP `memories.questions`. The historical API is `GET /v1/projects/{projectId}/memory/clarifications/{day}`. Only existing sets are returned; prior answers remain correctable with revision checks.

## Test management and credentials

Remote, CI or sandboxed agents whose user is not at the machine run
`qa-army auth agent-register --email you@example.com --print-link`, send the
printed `verification_uri`, then run `qa-army auth agent-claim` and enter the
relayed code on stdin. The claim attempt is short-lived (see `expires_at`);
`qa-army auth agent-claim --new-link true` prints a fresh link for the same
registration until `claim_expires_at`.

Group and Test management use the same claimed WorkOS agent identity as setup.
Run `qa-army auth agent-register` once; the server binds that identity to the
claiming user's current Workspace membership. It can create/read/update Tests,
manage Test Groups, archive Tests (`tests archive`: a soft archive scoped to the
Workspace; the Test, steps and Run history are kept, and recovery goes through
support), and create/start/cancel Runs and inspect evidence. It does not grant
Test Account secrets, billing, member administration or other owner-only
operations. Never copy browser session credentials or put
secrets in Test instructions.

Each agent identity lives in its own native keyring slot (service `qa.army.cli`).
The default slot is `agent-identity`; set `QA_ARMY_PROFILE=<name>` (lowercase
letters, digits, `-`, `_`) to use `agent-identity.<name>` for a second agent or
project on the same machine. Registration never overwrites a slot that already
holds an identity; use another profile or `qa-army auth logout` first.

QA.army's own automated tests can target a separate WorkOS environment and API
so they never use production registrations. Set `QA_ARMY_TEST_ENV=1` together
with `QA_ARMY_TEST_WORKOS_ISSUER` (a `*.authkit.app` origin),
`QA_ARMY_TEST_API_ORIGIN` and `QA_ARMY_TEST_APP_ORIGIN`. All three are required,
none may be a production origin, and the identity uses its own keyring slot
`agent-identity.test-env`. Without `QA_ARMY_TEST_ENV=1` any `QA_ARMY_TEST_*`
variable is an error, so production endpoints can never be redirected.

`qa-army status --json` reports the selected credential source without printing
its secret. Existing governed `QA_ARMY_API_KEY`, `QA_ARMY_ACCESS_TOKEN` /
`VENKAT_ACCESS_TOKEN` injection and native profile keys remain supported across
`setup`, Tests, Groups, Runs, and `projects integrations`; no
second credential is needed for the claimed agent's Test management workflow.

| Operation | Command |
| --- | --- |
| List/create Groups | `groups list --project prj_...` / `groups create --project prj_... --input JSON` |
| Read/update Group | `groups get --group tgr_...` / `groups update --group tgr_... --version N --input JSON` |
| Read/update Test | `tests get --test tst_...` / `tests update --test tst_... --version N --input JSON` |
| Run saved Test | `tests run --test tst_... --wait` |
| Inspect result/events | `runs get --run run_...` / `runs watch --run run_...` |
| Inspect finalized evidence | `runs evidence --run run_...` |
| Share a Run / turn the link off | `runs share --run run_...` / `runs unshare --link shl_...` |

Group create/update input is `{ "name": "Onboarding", "description": null }`.
To move or enable/disable a Test, get its latest version, then submit its **full
editable definition** with `group_id` or `enabled` changed. Preserve all steps,
settings and journey metadata; do not send the entire GET envelope or a partial
patch. The server rejects stale versions. Each Test has one Group, and `null`
selects the Project's Default group. There is no separate membership collection. `groups run` dispatches an explicit
selection using the canonical Run API; see the selection contract below.

A Web Test can choose its runtime with `"execution_runtime": "e2e"` in that
definition: its manual and scheduled Runs then execute the saved steps with
[e2e](https://e2e.com) on the same browser, live view and evidence. `null`
restores the default; omitting the field keeps the current value. PR and
deployment Runs always use the default runtime.

Evidence output contains stable metadata only. Download an artifact with
`qa-army evidence download --evidence evd_... --output new-file.png`. The command
creates a private file without overwriting an existing file, verifies SHA-256
and size (up to 128 MiB), and returns a receipt without the signed URL. On failure
the created file is emptied. It never forwards the Product bearer to storage.
A completed Run without the required screenshots is not an accepted journey.

### Explicit Group Run selection

Read Group and Test metadata first, then freeze 1–20 unique enabled Tests as
`selection: [{"test_id":"tst_...","version":3}]`. CLI accepts this object through
`groups run --project prj_... --group tgr_... --request-key unique-batch-001 --input JSON`;
MCP takes `groups.run({project_id, group_id, request_key, selection})`. Each Test
is a separate canonical Run and may consume the normal Run allowance.

All selected Tests are checked for the same Project/Group, enabled state and
current version before any Run is created. Every created Run must expose the
matching immutable `test_version` from RunContext (schema 2–5) and context hash
before any child is started. Omitted/null versions never authorize dispatch.
Older servers without that proof are blocked. A response is `DISPATCHED` or
`INCOMPLETE`, never an aggregate Test pass. Use returned Run IDs to watch results
and inspect evidence. A replayed child already beyond READY is reported without
starting it again. The operation is not atomic: an interruption can leave READY
or started children, identified in the partial receipt. Reconcile those IDs
before retrying; keep the same selection and request key. Preparation failures
attempt to cancel known READY children before any start; inspect cancellation
receipts and explicitly cancel any remaining unused READY Runs. Never replace the selection with a fresh list on retry.

## Deployment watch Test Groups

Deployment watch selects the saved Test Groups that feed **regression** on
preview deployments in the live per-PR path above. Use
`qa-army prs watch --integration int_...` or MCP
`prs.watch({integration_id})` to read an existing connected GitHub deployment
watch. Update its full selection with `qa-army prs watch-update --integration
int_... --input JSON` or `prs.watch_update({integration_id, ...body})`:

```json
{"repository_id":"123456789","test_group_ids":["tgr_00000000000000000000000000000001"],"enabled":true}
```

Use the repository ID and actual Group IDs returned by the API. Read first and
include every Group you intend to keep; this replaces the selection, with no
hidden merge. At most 50 unique same-Project Groups are allowed; an enabled
watch needs at least one. The same claimed WorkOS identity can manage the watch
when its claiming user is a current Workspace OWNER. Profile API keys and user
sessions also authorize these watch operations; provisional setup credentials do not.

The receipt contains `deployment_watch`, including its new `version`. PUT has
no `If-Match` or idempotency-key contract: after an uncertain response, read back
and reconcile rather than retrying blindly. Changes affect subsequent matching
deployments; they do not start a manual Run or establish a passing PR check.
Keep unrelated selected Groups and integration settings intact. Inspect the
canonical exact-head Runs and screenshots after the next qualified deployment.
