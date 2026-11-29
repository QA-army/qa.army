# QA.army

**The Agentic QA Platform for everyone — self-host plain-language web and mobile tests with a web UI, run memory, durable Temporal orchestration, and offline-verifiable run evidence. MIT-licensed.**

Built by [Perirun](https://perirun.com) · Cloud platform: [www.qa.army](https://www.qa.army/) · Device router: [opendevicerouter.com](https://opendevicerouter.com) · Docs: [docs.qa.army](https://docs.qa.army)

> **Status (`v0.1` pre-release bootstrap):** The local API, durable Temporal worker, canonical OpenAPI contracts, execution adapters, and offline receipt verifier are actively landing on `main` (see [open pull requests](https://github.com/QA-army/qa.army/pulls)). Looking for hosted cloud Runs today? Install [`QA-army/cli`](https://github.com/QA-army/cli) and [`QA-army/skills`](https://github.com/QA-army/skills) (`10` saved Tests and `100` one-time Cloud Runs free, no credit card).

## Why `qa.army` is MIT

Teams adopting coding agents write features faster than selector-based test suites can keep up. Existing plain-language QA tools force a bad trade: source-available/FSL local restrictions, per-seat CLI fees, fragile single-process scripts that lose evidence on crash, or $500/month entry minimums.

`QA-army/qa.army` gives every developer a 100% MIT local verification platform assembled from battle-tested open components rather than reinvented plumbing:

| Layer | Open-source stack in `QA-army/qa.army` | What it solves |
| --- | --- | --- |
| **Interface & Workspace** | Local Web UI + REST/OpenAPI server | Author plain-language Tests, watch live Run steps, and inspect step-by-step screenshots locally |
| **Durable Orchestration** | [Temporal](https://temporal.io/) workflows | Survives runner crashes, browser restarts, and bounded retries without corrupting Run state |
| **Run & App Memory** | `PGlite` (zero-config local) or `PostgreSQL` | Stores selector/plan caches, run history, and app context locally |
| **Web & Mobile Runners** | Apache-2.0 `e2e` + [Midscene](https://midscenejs.com/) + `Alumnium` patterns | Executes plain-language `act` and observable `assert` steps across real browsers and mobile screens |
| **`$0` Device Routing** | First-class [OpenDeviceRouter](https://github.com/QA-army/open-device-router) (`odr`) | Allocates local iOS Simulators, Android emulators, GitHub runners, or free-tier device clouds with verified closure (`odr.receipt/v1`) |
| **Verifiable Evidence** | Canonical Run & Receipt schema (`packages/contracts`, `packages/receipt`) | Produces hash-checked screenshots, timings, and terminal verdicts verifiable offline |

## One contract from your laptop to Cloud and Air-Gapped Edge

`QA-army/qa.army` shares the same core Test, Run, and Receipt mental model as our standalone agent tools — so your coding agent workflows never need a rewrite as your team scales:

- **Agent Skills (`SKILL.md`):** [`QA-army/skills`](https://github.com/QA-army/skills) — `gh skill install QA-army/skills` for Claude Code, Codex, Cursor, and GitHub Copilot
- **CLI (`qa-army` / `qa`):** [`QA-army/cli`](https://github.com/QA-army/cli) — terminal setup, Test Group runs, and evidence downloads (`https://api.qa.army` today; local `qa.army` `--api-url` target planned)
- **MCP Server (`stdio`):** [`QA-army/mcp`](https://github.com/QA-army/mcp) — typed Model Context Protocol tools for coding agents
- **Device Router (`odr`):** [`QA-army/open-device-router`](https://github.com/QA-army/open-device-router) — standalone `$0` browser and mobile session router

| Rung | Surface | Included | Price |
| --- | --- | --- | --- |
| **Rung 0 — Open Source** | **`QA-army/qa.army`** + **`open-device-router`** | Full local UI, Temporal durability, local memory, `e2e`/`Midscene` runners, `odr` `$0` device routing, unlimited local tests & runs (bring your own model key) | **$0 forever (MIT)** |
| **Rung 1 — Cloud Free** | [qa.army](https://www.qa.army/pricing) Free | **10 saved Tests + 100 one-time Cloud Runs** (no card, pauses cleanly at `0`), GitHub PR checks, `@qa.army` signup/verification test inboxes | **$0** |
| **Rung 2 — Cloud Team** | [qa.army](https://www.qa.army/pricing) Starter / Pro | Unlimited saved Tests & unlimited seats (`$0` seat tax), `100` or `500` shared Runs/mo, protected Vercel preview checks, memory triage, human-reviewed draft fix PRs (rollout) | **$39/mo** · **$149/mo** |
| **Rung 3 — Dedicated Agent** | [qa.army](https://www.qa.army/pricing) Dedicated | `2,000` Runs/mo + isolated 24/7 cloud agent host, production-signal scout loop, dedicated SMS/OTP numbers, SSO | **$499/mo** |
| **Rung 4 — Sovereign Edge** | [Perirun (`perirun.com`)](https://perirun.com) | Sealed on-prem / private-VPC verification appliance with local models and object-locked audit receipts (`0` bytes leave your perimeter) | **Talk to us** |

## Repository layout (landing in `v0.1`)

```text
qa.army/
├── apps/
│   ├── api/          # Local HTTP/OpenAPI server, PGlite/Postgres store, media artifacts
│   ├── worker/       # Durable Temporal workflows and step activities
│   └── web/          # Self-hosted workspace and live Run evidence UI (planned)
├── packages/
│   ├── contracts/    # Canonical OpenAPI spec, JSON Schemas, and generated TypeScript types
│   ├── runner/       # Web & mobile execution adapters (e2e, Midscene, OpenDeviceRouter)
│   └── receipt/      # Offline receipt hashing, verification CLI, and evidence checks
├── SOUL.md           # Mission and judgment contract
├── AGENTS.md         # Coding-agent and contributor engineering rules
└── LICENSE           # MIT
```

## Contributing & agent rules

Read [SOUL.md](SOUL.md) and [AGENTS.md](AGENTS.md) before opening a pull request. Every dependency in this repository must carry a permissive license compatible with MIT redistribution (`MIT`, `Apache-2.0`, `BSD`, `ISC`, or `PostgreSQL`).

## License

[MIT](LICENSE) — Built by [Perirun](https://perirun.com) and maintained by [QA.army](https://www.qa.army/).
