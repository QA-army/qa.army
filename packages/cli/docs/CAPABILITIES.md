# CLI capabilities

QA.army implements the command names that map to its current production API and
keeps recognized gaps visible as `[request capability]`.

| Surface | Available now | [request capability] |
| --- | --- | --- |
| Identity | WorkOS agent registration, status, logout | Agent skill auto-install |
| Projects | Workspace-scoped list/create, star/unstar | Get/update/delete, environments, credentials, files |
| Tests | List/get/create/update/archive/delete, handoff-preview, handoff-mappings, repeating schedules, authored steps, remote single/Group/Project/Regression-Suite run (`--parallel`), `--platform` `web` `ios` `android` `desktop` `mac` on create and a single Run | Enable/disable shortcuts, local/environment variants |
| Test Groups | List/get/create/update, many-to-many membership (`add-test`/`remove-test`), explicit versioned selection run | Delete |
| Runs | List/create/get/start/watch/wait/cancel, finalized evidence metadata, optional `--platform` on `runs create` | Cross-Project aggregate queries |
| Screen graph | `screen-graph crawl`, `get`, and `journeys` (release validation pending) | Local device execution of a crawled graph |
| Context | — | Memories |
| Mobile & Desktop | Mobile/Desktop Projects (`desktop-macos-arm64`, `desktop-linux-1440x900`, iOS, Android), immutable build `list`/`reserve`/`complete`, and Firebase App Distribution / Apple TestFlight `sources`/`releases`/`import` | Interactive local binary selection shortcuts |
| Automation | Durable cloud Run primitives; live per-PR dynamic + regression via GitHub App; CLI `prs configure` / `prs list` / `prs get` / `prs watch` / `prs watch-update` | `ci`, `pr run-dynamic` (App-owned execution, not a CLI workflow command) |

Run `qa-army capabilities --json` for the exact versioned inventory. A missing
command returns a stable `REQUEST_CAPABILITY` receipt and exit code `2` before
authentication or mutation.

`prs approval-links --project prj_...` is a read-only adapter in source, pending
server and client release validation. Its MCP equivalent is `prs.approval_links`.
It returns server-owned review links and evidence for at most 10 QA-observed PRs,
with server QA state, freshness and truncation. Observed checks do not establish
the repository's required branch rules. Use an authorized Cognito user session
or governed claimed WorkOS agent; API keys and setup-only credentials are denied.
It does not list all assigned reviews or establish approval/merge readiness.
Unavailable or unauthorized responses remain errors, without identity fallback.

This mapping is based on TesterArmy CLI `0.9.0` and its public `cli` repository,
observed on 2026-09-09. It records command parity only; QA.army retains its own
WorkOS identity, Workspace authorization, API, Test, Run, evidence, and billing
model.

Product memory commands use the authorized Project memory API. Setup-only agent credentials cannot manage memory.
