# Project Test Accounts

In **Workspace → Project → Test Accounts**, save the staging account's name, login URL, accessible form labels and a non-secret text marker that appears only after login. Open **Use an account in a Test**, select the saved Test and account by name, and save a new Test revision. Existing revisions retain their earlier bindings. Clients can save the same immutable revision through the regular Test-version API with its optional `testAccountId`.

The API accepts descriptive metadata only. The developer or CI system supplies a read-only export from its secret store to the worker. Export a file named `<account-id>.json` in an owner-only directory **outside the checkout**. Each file must be owner-readable with mode 0400 or 0600 on POSIX, and contain the string fields `workspaceId`, `projectId`, `loginOrigin`, `username` and `password`. The origin includes the scheme and port. Match it to the immutable Project origin. A different account scope, revoked account, missing export or unapproved origin prevents login. Retire the exported file after revocation.

For a local-process worker, set `QA_ARMY_TEST_ACCOUNT_SECRETS_DIR` to the absolute export directory. For Compose, set the same variable and run:

```sh
docker compose -f compose.yaml -f compose.test-accounts.yaml up -d --build --wait
```

Use HTTPS for a staging target. Plain HTTP is supported for a loopback fixture. Place the login and assertion URLs inside the same admitted candidate path. The deterministic Web adapter supports labeled native HTML forms with a same-origin URL-encoded POST, a server-issued session and a visible signed-in marker. Account-bound Runs verify the real protected page and record redacted assertion transcripts. Passwords stay outside model input and stored evidence. Login screens and unreviewed protected pages retain a transcript only. To capture one verified post-login assertion, configure the [reviewed observation](../packages/runner/README.md#opt-in-one-reviewed-authenticated-assertion) in the worker’s secret-store entry. The recorder opens the exact approved response in an isolated, signed-in browser view. Ordinary Web Runs continue to capture their configured media.

To verify the journey from a checkout, build the UI, start a disposable loopback Temporal development server, then run `QA_ARMY_E2E_TEMPORAL_ADDRESS=127.0.0.1:7233 npm run verify:test-accounts`. The witness uses an isolated in-memory PGlite store, a random task queue, and temporary credentials. To retain the receipts, UI screenshots, approved post-login screenshot and replay, and redacted evidence, set `QA_ARMY_E2E_ARTIFACT_DIR` to a private output directory.
