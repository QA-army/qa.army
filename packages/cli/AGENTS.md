# AGENTS.md — `QA-army/cli`

## End-to-end engineering ownership

- Own the change from acceptance criteria and QA.army E2E coverage through implementation, review, merge, release, and live verification. Coordinate with the designated reviewers and release owner, and follow through until the outcome is verified. Fix and rerun failed checks within scope. Report any blocker and keep the work open.
- Merge on green required CI for the exact PR head, an approved commit identity (`engineering@qa.army` or `coding@qa.army`) and review. The QA.army App check is required only in `platform`, `qa.army` and `landing-marketing`. Founder approval is required before anything publishes publicly.
- Call engineering work finished only after the PR is merged, the intended changes are live in production or the intended release channel, and the affected journey is verified against the live revision. Record the merged PR, the deployment or publication, and the verification evidence.

Operating contract for coding agents and maintainers working in `QA-army/cli` (built by [Perirun](https://perirun.com) for [QA.army](https://www.qa.army/)). Read [SOUL.md](SOUL.md) first.

## Scope and role in the stack

`QA-army/cli` (`cli/`) is the **single canonical source** for `@qa-army/cli` — `qa.army/packages/cli/` in [`QA-army/qa.army`](https://github.com/QA-army/qa.army) mirrors from this repository. Keep this package lightweight, fast to install in ephemeral CI and agent sandboxes, and strictly decoupled from browser binaries, Temporal workers, or device drivers:

1. **Canonical API adapter:** Targets `https://api.qa.army` today across Rung 1 (`$0` Free: `10` Tests and `100` Cloud Runs/mo, renews monthly, `2` managed concurrent, `30d` retention), Rung 2 (`$39/mo` Hobby: `150` Runs/mo, `2` managed concurrent, `90d`; `$249/mo` (`$2,490/yr` list; `$149/mo` launch offer locked 12 mo, first 20 teams, monthly billing) Startup: `750` Runs/mo, `5` managed concurrent, `180d`), and Rung 3 (`$499/mo` Boost: `3,000` Runs/mo, `15` managed concurrent, `365d`; BYOK concurrency uncapped across all plans). Web, mobile, desktop, and Mac are on every plan. Planned local OpenAPI target support remains for Rung 0 self-hosted [`QA-army/qa.army`](https://github.com/QA-army/qa.army) (`AGPL-3.0-only`, with `MIT` subpackages per `NOTICE`) and Rung 4 [Perirun](https://perirun.com) sealed perimeters. Community Discord: https://discord.gg/8RVerm2eF.
2. **Shared native auth source of truth:** Owns the native keyring, claimed WorkOS agent assertion exchange, refresh rotation, and process lock modules mirrored into [`QA-army/mcp`](https://github.com/QA-army/mcp) (`src/cli-auth/provenance.json`).
3. **Device routing boundary:** Raw `$0` simulator/emulator/cloud session routing belongs to [`QA-army/open-device-router`](https://github.com/QA-army/open-device-router) (`odr`), not `qa-army` CLI.

## Non-negotiable engineering rules

1. **Never fabricate capabilities or passes.** Unsupported surfaces must exit with status `2` and return a typed `REQUEST_CAPABILITY` receipt (`docs/CAPABILITIES.md`). Missing, interrupted, stale, or screenshot-free Runs remain errors/failures, never passing checks.
2. **Strict credential hygiene.** Store secrets only in the native OS keyring (`@napi-rs/keyring`) or read governed runtime environment variables (`QA_ARMY_API_KEY`, `QA_ARMY_ACCESS_TOKEN`). Never accept secrets in CLI flags or Test steps, never log bearer tokens or signed storage URLs, and never send claimed WorkOS cloud credentials to non-canonical origins (including local Rung 0 servers).
3. **Preserve `403` and idempotency boundaries.** On `401`, allow at most one token re-exchange; on `403`, surface the server's remediation without switching identities. Mutating batch/PR commands must preserve caller `request_key` values and never auto-retry ambiguous mutations with fresh selections.
4. **Cross-repo contract parity.** When CLI source, flags, auth modules, or Test schemas change, keep [`QA-army/qa.army`](https://github.com/QA-army/qa.army) (`packages/cli/`), [`QA-army/mcp`](https://github.com/QA-army/mcp) (`src/cli-auth/provenance.json`), [`QA-army/skills`](https://github.com/QA-army/skills) (`skills/qa-army-cli/SKILL.md`), and bundled `skills/qa-army-cli/` synchronized.
5. **Tarball allowlist discipline.** `scripts/verify-public.mjs` enforces the exact `package.json` `files` allowlist (`dist/src/`, `docs/`, `examples/`, `skills/`, `LICENSE`, `README.md`, `package.json`). Never pack credentials, build caches, internal workstation paths, customer names, or private operational notes.
6. **Honest availability labels.** Clearly mark features in assisted rollout as `release validation pending` or `planned`.

## Validation before completion

```sh
npm ci
npm run validate
npm run verify:public
```

All three OS targets (`ubuntu-24.04`, `macos-14`, `windows-2022`) must pass in CI before merging to `main`.
