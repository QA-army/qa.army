# @qa-army/hunt

A self-hosted bug hunt for web apps. You name the app, the area and its entry points. The hunt
plans charters, fans them out to parallel `e2e explore` sessions with QA.army's testing personas,
merges what they find, and keeps only the bugs whose repro test fails on the reported defect.

Status: **pre-release**. The hunt engine, its CLI and its unit tests are in this package. Wiring it
into the self-hosted API (`POST /v1/projects/{id}/hunts`) and the Temporal worker is not done yet.

## How a hunt runs

Each round, under one time budget:

1. **Plan.** The planner model writes one charter per hunter: one area, one persona, one sentence,
   naming the start route and the test account to sign in with. Later rounds see which routes and
   personas earlier charters covered and what they found, and aim elsewhere. If the planner model
   fails or answers badly, a deterministic plan spreads hunters over the entry points and personas.
2. **Explore.** One `e2e explore` per charter, `--concurrency` at a time, each with its persona's
   agent and its own output directory. The first round ends by about a third of the budget.
3. **Merge.** Findings on the same page with the same broken behavior become one candidate that
   keeps the clearest reproduction and every charter that hit it.
4. **Verify.** For each new candidate a repro test is written: sign in as the charter did, arrange,
   wait for the starting state, do the one action that shows the defect, then
   `agent.assert` the expected behavior. The candidate is **confirmed** only when that closing assert
   fails (`ASSERTION_FAILED`). A passing repro **rejects** it. Any other ending (a failed arrange, a
   timeout, a setup error) leaves it **unverified**, because the repro may be what is wrong.

`hunt-report.json` is rewritten after every change, so a hunt cut off at its limit keeps every bug
confirmed so far. Two rounds in a row in which every charter aborts on an error (a bad model key, no
browser, the app down) end the hunt with status `failed` and the reason.

The procedure follows e2e's bug-bash guide (`npx e2e guide bug-bash`). The personas are a first-time
user, a numbers-and-copy skeptic, an edge-input fuzzer, a state and persistence checker, an error-path
prober and a responsive layout inspector ([src/personas.mjs](src/personas.mjs)).

## Run it

The hunt runs in the Web lane's e2e project and adds no dependencies of its own:

```sh
npm ci --prefix packages/workflow/e2e/web
npx --prefix packages/workflow/e2e/web @e2e-dev/web install chromium

export OPENAI_API_KEY=...            # or ANTHROPIC_API_KEY, GEMINI_API_KEY, AI_GATEWAY_API_KEY, AWS credentials
export APP_PASSWORD=...              # passwords are only ever read from environment variables

node packages/hunt/bin/qa-army-hunt.mjs \
  --url http://127.0.0.1:3000/ \
  --scope "Checkout: cart, coupons and payment step" \
  --entry "/cart|Add an item from the catalog first" \
  --account shopper:shopper@example.test:APP_PASSWORD:Customer \
  --model openai/gpt-6.1-sol --effort medium \
  --minutes 60 --concurrency 4
```

`--model` takes `openai/<id>`, `anthropic/<id>`, `google/<id>`, `bedrock/<id>` or
`gateway/<provider>/<id>` (Vercel AI Gateway). `--cdp-endpoint` drives a browser someone else hosts,
such as an OpenDeviceRouter session, instead of launching Chromium. `--no-video` records no videos.
`qa-army-hunt --help` lists every option. `--input hunt.json` takes the same options as JSON, with
accounts as `{ "name", "username", "passwordEnv", "role" }`.

The hunt writes its config, explorer output and repro tests under
`packages/workflow/e2e/web/.e2e/hunts/<hunt id>/`. The config holds no secrets: e2e reads each
password from the environment, types it, and redacts it from reports and traces. Explorer videos
are not masked; check them before sharing.

## Test

```sh
npm test --prefix packages/hunt
```

The unit tests need no model, browser or network.
