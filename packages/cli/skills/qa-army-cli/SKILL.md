---
name: qa-army-cli
description: Use the QA.army CLI to create or reuse Projects and durable plain-language Tests, run them in QA.army cloud, configure and read live per-PR dynamic and regression Runs, and report typed terminal outcomes. Trigger for app QA setup, PR verification, regression coverage, or remote Test runs on web, mobile, desktop, and Mac.
license: MIT
metadata:
  author: QA.army
  tags: qa-army, qa, cli, agent-testing, regression, pull-request
---

# QA.army CLI

Use `qa-army` (or the short `qa` binary) as the control plane for durable
QA.army Projects, Tests, cloud Runs, and live per-PR verification.

## Start

1. Run `qa-army status --json`.
2. If no credential is available, follow `https://qa.army/auth.md` and run
   `qa-army auth agent-register --email <login-email>`. Give the user only the
   claim link; read the one-time code from hidden stdin. When the user is not at
   this machine (remote, CI or sandboxed agent), run
   `qa-army auth agent-register --email <login-email> --print-link`, send them the
   printed `verification_uri`, then run `qa-army auth agent-claim` and pipe in the
   code they relay. If `expires_at` passes first, `qa-army auth agent-claim
   --new-link true` prints a fresh link for the same registration.
3. Run `qa-army capabilities --json` before assuming an operation exists.
4. Prefer `qa-army setup` for first-time Project/Test creation and
   `qa-army tests run --test tst_... --wait` for durable regression coverage.

If setup reports that multiple Projects match the application URL, list the
accessible Workspaces, resolve the Workspace the user named or the repository
clearly identifies, and retry with `--workspace <workspaceId>`. Ask the user
when the intended Workspace remains ambiguous. Never choose a different
Workspace merely because it contains the same application URL.

The CLI defaults to `https://api.qa.army`; do not synthesize Test Run URLs.
Return the server-owned URL from the immediate `RUN_STARTED` receipt. Continue
waiting and report the terminal receipt when it arrives.

## Credential boundary

- Never put an API key, WorkOS user code, claim token, assertion, refresh token,
  or access token in a command argument, file, log, or response.
- Use the native credential store. An injected `QA_ARMY_ACCESS_TOKEN` or
  `QA_ARMY_API_KEY` is acceptable only through the caller's secret mechanism,
  and both work with `qa-army setup` as well as Workspace, Project, Test, Run,
  and Group A integration/PR operations.
- The same claimed WorkOS agent identity supports Test Group management, full
  versioned Test updates, Test archive (soft and Workspace-scoped; the Test and
  its history are kept) and Run cancellation. No second credential is needed.
  Credential and admin operations remain outside that capability. Archive a
  Test only when the user asked for it.
- A claimed agent identity (or native keyring profile key) may be sent only to
  `https://api.qa.army`.
- On `401`, let the CLI re-exchange once. On `403`, follow the returned
  machine-actionable remediation; do not broaden scope or substitute a user
  credential silently.

## Durable coverage

Write Tests as 3–10 plain-language steps with one intent per step. Separate
actions from assertions and describe visible user outcomes, not selectors or
implementation details. Use `screenshot` only for a meaningful checkpoint.

Write `test.json` with the complete `SaveTestRequest` from
https://qa.army/skill.md. Include all Test settings, ordered step types,
instructions, and enabled flags. Setup requires `--input "$(cat test.json)"`;
never call internal generation endpoints.

Typical flow:

```bash
qa-army workspaces list --json
qa-army projects list --workspace <workspaceId> --json
qa-army tests create --project <projectId> --input "$(cat test.json)" --json
qa-army tests run --test tst_... --wait --json
```

Report the Project ID, Test ID, Run ID, terminal status, outcome summary, and
live Test Run URL when present.

## Per-PR dynamic and regression runs

QA.army runs dynamic tests and regression tests on qualifying pull requests with a matching Vercel preview when the GitHub App
and Project integration are connected and both suites are configured. The App posts a `QA.army`
check (not a CLI GitHub Action). Both suites must pass with complete Runs,
finalized evidence, and cleanup. Free is $0 with 10 Tests and 100 Cloud Runs/mo
(renews monthly, 30-day retention, 2 managed concurrent, uncapped BYOK), no card required. Web, mobile, desktop, and Mac are on every plan. For more capacity, Upgrade or Get started.

### Set up

1. Confirm the QA.army GitHub App is installed and the Project links the GitHub
   repository plus Vercel Project in the product UI. The CLI does not create
   that install.
2. With a user session or profile API key (not a setup-only agent credential):
   ```bash
   qa-army prs settings --integration int_...
   qa-army prs configure --integration int_... --request-key configure-pr-001 \
     --input '{"enabled":true,"max_tests":3,"test_account_ids":[],"sandbox_confirmed":true}'
   qa-army prs usage --workspace wsp_...
   ```
3. Attach saved Test Groups for regression on preview deploys (user session, profile API key, or OWNER claim):
   ```bash
   qa-army prs watch --integration int_...
   qa-army prs watch-update --integration int_... --input \
     '{"repository_id":"<github-repo-id>","test_group_ids":["tgr_..."],"enabled":true}'
   ```
4. Open a PR with a Vercel preview. Wait for the `QA.army` check. Do not invent
   `qa-army pr run-dynamic` or `qa-army ci`; those are capability requests.

### Read results

```bash
qa-army prs list --project prj_...
qa-army prs get --verification prv_...
qa-army prs approval-links --project prj_... --json
qa-army runs list --test tst_... --trigger deploy
```

`qa-army prs get --verification prv_...` preserves `verification.check_run_id`
and `verification.a2ui` when present, and `qa-army runs get --run run_...`
preserves `charge` (`{ state, units } | null`).

### Intent System of Record & Policy Amendments

```bash
qa-army memories list --project prj_... --layer business --json
qa-army memories code-map --project prj_... --json
qa-army memories sla --project prj_... --json
qa-army memories sla-update --project prj_... --input '{"target_screen_coverage_pct":80,"target_transition_coverage_pct":80,"freshness_window_hours":168,"block_pr_on_sla_breach":false}'
qa-army memories refresh-summary --project prj_... --json
qa-army memories ingest-signal --project prj_... --request-key sig-001 --input '{"source_provider":"POSTHOG","external_id":"drop-1","title":"Checkout drop","content":"Users abandon step 2","detected_drift":true}'
qa-army prs amend-intent --verification prv_... --request-key amend-001 --input '{"head_sha":"<40-hex-sha>","decision":"AMEND_INTENT","rationale":"Approved checkout intent change."}'
```

A claimed WorkOS agent may use `prs list`, `prs get`, and explicit
`prs rerun --verification prv_... --request-key rerun-pr-001`. Explain that a
rerun may consume up to three new Runs. Never auto-retry an ambiguous mutation.
Missing coverage, infrastructure errors, or absent evidence are not passes.

To run one saved Test yourself (agent or CI secret injection), use
`qa-army tests run --test tst_... --wait --json` — the same durable cloud path.

## Missing operations

Recognized competitor-parity commands that lack a production QA.army API return
`REQUEST_CAPABILITY` and exit code `2`. This is not a test failure and not a
successful operation. Provide the receipt's `request_url` to the user or run:

```bash
qa-army request capability "<command or feature>"
```

Read [references/capabilities.md](references/capabilities.md) when selecting a
command or mapping an unavailable operation. Read
[references/reporting-template.md](references/reporting-template.md) when
preparing the final QA result.

## Organize and inspect E2E evidence

Use `groups list/create/get/update` for native Test Groups and
`groups add-test/remove-test` for many-to-many Group memberships. Use
`tests handoff-preview --test <testId> [--source-test <sourceTestId>]` and
`tests handoff-mappings --test <testId>` to preview and inspect 1-hop verified
step reuse (consuming zero Runs), and `runs get --run <runId>` to inspect any
recorded `handoff` receipt. Use `tests schedule-set --test <testId> --every-minutes N`
to repeat a Test, `tests schedules --project <projectId>` to list schedules and
`tests schedule-clear --test <testId>` to stop one. The first scheduled Run starts
one interval after you set it. Move a Test or
change its enabled state with the current version and full `tests update`
definition, preserving steps, settings and journey metadata. Use
`tests list --include-archived --group <groupId> --limit <n> --before <ts>` for
pagination and archive filtering, `tests run --group <groupId> [--parallel <n>]`
to execute a Group, `tests run --project <projectId> [--integration <integrationId>] [--parallel <n>] [--wait]`
to execute all enabled Project Tests or the watched Regression Suite concurrently across Test Groups,
`projects integrations/test-accounts/archive/unarchive` and
`workspaces archive/unarchive/delete/star/unstar` for workspace and project
lifecycle (passwords/secrets are never exposed), and `<command> --help` or
`docs <topic>` for per-command JSON documentation.

`screen-graph crawl <url> --project <projectId> [--depth 0-4] [--budget 1-12] [--request-key <key>] [--wait]` creates a web screen graph (release validation pending). `screen-graph get <id> [--screen <screenId>]` reads it. `screen-graph journeys <id>` lists journey names and step paths. These are not metered Test Runs and do not identify ICP or Personas. `tests create`, `tests run` for one Test, and `runs create` accept `--platform web|ios|android|desktop|mac`. Web, mobile, desktop, and Mac are on every plan. Non-web platforms currently return `platform runner not yet available`. Do not pass `--platform` on a Group or Project run, and do not use `--local`.

CLI 0.2.10+ provides `runs evidence --run <runId>` (and `--open` /
`evidence open --evidence <evidenceId>`) for finalized artifact metadata and
inline SHA-256 verified text/JSON inspection, and
`evidence download --evidence <evidenceId> --output <new-file>` for
integrity-verified bytes. Signed access URLs must never enter logs or reports.
MCP provides `runs.evidence`; use CLI for artifact downloads.

`runs share --run <runId> [--days 1-30]` creates a link that opens one Run
without signing in. Anyone with the link can view that Run, so create one only
when the user asks to share it. `runs unshare --link <shareLinkId>` turns it off.

`groups run` (and `tests run --group`) takes explicit Project/Group IDs, a stable
`--request-key` and `--input` JSON containing `selection` (1–20 `{test_id,
version}` entries). Each enabled selected Test creates a normal Run; explain
that consumption. Missing immutable version proof blocks start. Inspect partial
receipts and reconcile known Run IDs before retrying with the same
selection/key; do not silently resnapshot or retry uncertain mutations. A
dispatch receipt is never a pass.

## Project Bugs & Verified Fix Workflows

Every completed Run ingests deduplicated bugs (functional failures, INP/blocking latency regressions, retained heap/DOM memory growth, HTTP 5xx, and uncaught exceptions) per Project:

```bash
qa-army bugs list --project prj_... [--state-group TRIAGE] [--category LATENCY_CPU] --json
qa-army bugs show --project prj_... --bug QAW-12 --json
qa-army bugs triage --project prj_... --bug QAW-12 --action accept --json
qa-army bugs fix --project prj_... --bug QAW-12 --request-key fix-qaw-12-001 --target-mode PR_HEAD --json
qa-army bugs settings --project prj_... --continue-on-assertion-failure false --auto-fix-p0-p1-pr-regressions false --json
```

`bugs fix` starts a Temporal `DraftFixPrWorkflow` (`workflowId`) and returns immediately; wait on the returned fix job/draft PR before reporting completion.

## Native Builds, macOS (`desktop-macos-arm64`), Firebase & TestFlight

- Supported build formats: `.apk` (Android), `.ipa` / `.app.zip` / `.app.tar.gz` / `.app.tgz` (iOS), and `.dmg` / `.app.zip` / `.pkg` / `.html` / `.zip` (`desktop-macos-arm64` macOS Apple Silicon & `desktop-linux-1440x900`).
- Never pass Firebase service accounts, `FIREBASE_TOKEN`, App Store Connect `.p8` keys, or signed URLs in CLI flags or Test steps; connect build sources via `--secret-env`:

```bash
qa-army builds sources --project prj_... --json
QA_ARMY_BUILD_SOURCE_SECRET="..." qa-army builds sources-connect --project prj_... --provider firebase_app_distribution --fad-app-id 1:1234567890:ios:abcdef12 --project-number 1234567890
qa-army builds releases --project prj_... --provider firebase_app_distribution --json
qa-army builds import --project prj_... --source firebase_app_distribution --app-id 1:1234567890:ios:abcdef12 --platform ios --request-key import-fad-001 --json
```

## Cloud plan limits

| Plan | Price | Included Cloud Runs | Saved Tests | Managed Concurrent | BYOK Concurrent | Evidence Retention |
| --- | --- | --- | --- | --- | --- | --- |
| Free | $0 (no card) | 100/mo (renews monthly) | 10 | 2 | Uncapped | 30 days |
| Hobby | $39/month ($390/year) | 150/month | Unlimited | 2 | Uncapped | 90 days |
| Startup | $249/month ($2,490/year) list; $149/month launch offer locked 12 mo (first 20 teams, monthly billing) | 750/month | Unlimited | 5 | Uncapped | 180 days |
| Boost | $499/month ($4,990/year) | 3,000/month | Unlimited | 15 | Uncapped | 365 days |

Authoring and editing saved Tests do not consume Runs. Never exhaust the remaining allowance automatically without an explicit Run request. Free is $0 with 10 Tests and 100 Cloud Runs/mo (renews monthly). Web, mobile, desktop, and Mac are on every plan. For more capacity, Upgrade or Get started.
