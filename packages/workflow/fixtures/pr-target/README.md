# PR check target fixture

Two builds of one small console, served on loopback by `verify-pr-check.mjs` as two PR previews. `good/` shows the GitHub integration **Connected**. `broken/` is the same build with that status deliberately regressed to **Not connected**. The saved Test opens Integrations and asserts the GitHub card shows Connected, so the same assertion passes on `good/` and fails on `broken/`.
