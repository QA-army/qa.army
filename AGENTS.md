# AGENTS.md — `QA-army/qa.army`

Operating contract for coding agents and contributors working in the MIT self-hosted `QA-army/qa.army` platform (built by [Perirun](https://perirun.com)). Read [SOUL.md](SOUL.md) first.

For the UI https://svelte.dev/llms.txt is non-negotiable.

## Scope

This repository owns the **Rung 0 (`$0` MIT)** self-hosted Agentic QA Platform:

1. **Canonical local contracts (`packages/contracts`):** OpenAPI specification, JSON Schemas, and TypeScript types aligned with [`QA-army/cli`](https://github.com/QA-army/cli), [`QA-army/mcp`](https://github.com/QA-army/mcp), and [`QA-army/skills`](https://github.com/QA-army/skills).
2. **Local API & memory (`apps/api`):** Workspace, Project, Test, Run, Memory, and Evidence endpoints backed by zero-config `PGlite` or self-hosted `PostgreSQL`.
3. **Durable execution (`apps/worker`):** `Temporal` workflows and activities so interrupted or crashed browsers/emulators recover cleanly without orphaned sessions or fabricated passes.
4. **Execution adapters (`packages/runner`):** Web and mobile adapters built over permissive upstream tools (`e2e` Apache-2.0, `Midscene` MIT, `agent-device` MIT) plus first-class session allocation through [`QA-army/open-device-router`](https://github.com/QA-army/open-device-router) (`odr`).
5. **Offline receipts (`packages/receipt`):** Deterministic SHA-256 artifact and Run receipt verification (`qa-army-verify-receipt`) that requires zero cloud connectivity.
6. **Self-hosted UI (`apps/ui` (`@qa-army/ui`)):** Local workspace and Run evidence viewer (`border-radius: 0` square-corner geometry across UI components).

## Non-negotiable engineering rules

1. **100% MIT permissive dependency bar.** Only add runtime dependencies under `MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, or `PostgreSQL` licenses. Never introduce `AGPL`, `GPL`, `SSPL`, `BSL`, `FSL`, or proprietary SDKs into this repository.
2. **Adopt, do not rebuild.** Delegate device/browser session routing and free-tier spend locks to `open-device-router` (`odr`), durability to `Temporal`, and vision/DOM step actuation to `e2e` / `Midscene` adapters instead of writing bespoke drivers from scratch.
3. **Evidence is the only pass condition.** A dispatched click or navigation never proves an outcome. Every passing Run requires verified observable assertions, finalized screenshot/artifact hashes, and a valid terminal receipt. Missing, interrupted, or screenshot-free attempts fail closed (`ERROR` or `FAILED`).
4. **Always release browser and device handles.** Every code path that boots a browser, simulator, emulator, or `odr` session must release it in `finally` and record closure status in the receipt.
5. **Zero secrets in tests, logs, or receipts.** Model keys and test account secrets enter exclusively through runtime environment variables or local secret stores. Never serialize credentials, bearer tokens, or session handles into Test JSON, database rows, logs, or receipts.
6. **Strict public/cloud boundary.** Keep multi-tenant billing, hosted WorkOS/Cognito auth, `@qa.army` managed SES/SMS pools, cloud PR fleet schedulers, and Perirun air-gapped appliance packaging out of this MIT repository. Never commit internal paths, customer names, or cloud account identifiers.
7. **Opt-in or zero telemetry.** Local runs make zero unrequested phone-home network calls to QA.army Cloud.
8. **Truthful documentation.** Clearly separate built and verified packages from `planned` or `pre-release` surfaces in `README.md` and package docs.

## Delivery

- Own each change through acceptance criteria, implementation, review, merge, release, and live verification of the affected journey. Report blockers and keep the work open until the released revision is verified.
- Every pull request requires a genuine passing QA.army check on the exact PR head and its matching candidate artifact, alongside all other required CI. A missing, skipped, pending, stale, or failed result blocks merge and release. Never bypass the QA.army check or substitute another check for it.
- Author and commit only as `engineering@qa.army` or `coding@qa.army`. Verify both identities before pushing.
- Root `package.json` and `package-lock.json` have one writer per change. Change dependencies in the `apps/*` and `packages/*` manifests, then reconcile the lockfile with `npm install`.

## Validation before completion

Run every workspace package check (`contracts`, `receipt`, `runner`, `api`, `worker`, `ui`). Then, on a fresh checkout, follow the self-host journey in [README.md](README.md): `npm ci`, `docker compose up -d --build --wait`, a first Run, offline receipt verification, `docker compose restart`, and reopening the same Run. Do this before you mark a task or pull request ready. Use the [/qa skill](skills/qa/SKILL.md) to write and run Tests against the stack.

## Founder launch rules (2026-12-02)
- Copy private-research word for word; no rewriting, only minimal glue listed in the PR. No invention.
- The e2e docs (https://e2e.com/docs) are the reference: e2e is the default runner, Midscene a specialist.
- Route: ODR → OSS → Closed. The code that runs Tests and the UI ship once in OSS; Closed pins and wraps them.
- Operations go through the qa-army CLI/API, never the browser; add missing operations to the CLI/API.
- The QA.army check becomes required on platform first, then OSS. Never bypass it.
- Do not upgrade Hyperbrowser; exhaust free capacity first via ODR and e2e integrations.
