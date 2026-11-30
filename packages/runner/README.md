# QA.army Run adapters

`@qa-army/runner/registry` exposes `getAdapter("e2e", "web")` and `getAdapter("midscene", "web")` without loading browser dependencies. Both adapters support a read-only URL visit, a visible-text assertion, a screenshot and local browser replay. The e2e adapter runs deterministic assertions without a model. Hosted live view and native journey verdicts belong to separate adapters.

```js
import { executeRun } from "@qa-army/runner";

const result = await executeRun({ run, test, project, signal, onStep });
```

Web attempts on macOS and Linux (including local Docker) acquire a free, attempt-scoped Chromium reservation through OpenDeviceRouter. Each Run attempt opens its own e2e host. Its BrowserProvider acquires the ODR reservation during host preparation and releases it at host close. The adapter connects over loopback and applies the Test’s origin and evidence policy. A completed session includes a `local-browser-lease.txt` lifecycle receipt. Its closure and local cost can be checked offline with the other Run evidence. OpenDeviceRouter reads the browser process identity for health checks. The e2e adapter owns screenshots and replay.

After worker loss, the replacement checks the recorded reservation, Run, attempt and browser process group before retiring the profile. A recovered closure appears in the interrupted Run’s evidence. The Test retains its interrupted outcome.

Pass a stored Run, its pinned Test revision and the owning Project. Each Test step and the candidate URL must belong to the Project origin. A candidate URL ending in a slash with no query or fragment is a route base. For example, a saved `/items` step on a `/build/a/` candidate visits `/build/a/items`. A candidate with a document path or query permits only that exact saved URL. Each assertion checks the final browser URL and records its origin, path and full-URL digest. The deployment owner supplies the binding between that URL, its revision and the deployed artifact.

Browser traffic uses GET/HEAD on the Project origin. Document navigation stays in the admitted candidate scope. HTTP document redirects and non-success document responses fail the step. This adapter reads public or local pages in a fresh session.

Use `readLocalModel(env)` from the registry to pass `localModel: { baseUrl, name, family }` to the worker. Set `QA_ARMY_LOCAL_MODEL_URL`, `QA_ARMY_LOCAL_MODEL_NAME` and `QA_ARMY_LOCAL_MODEL_FAMILY` to opt into Midscene's visual boolean assertion. The endpoint must be an HTTP loopback IP on the worker. Use a locally served OpenAI-compatible vision model and its Midscene model family. `getConfiguredAdapters(env)` lists declared capabilities. Model health and actual visual assertions require a successful Run.

The runner awaits `onStep({ step, evidence })` after every step. Each evidence entry includes its contract descriptor and the captured bytes. Persist them together and deduplicate against the attempt and step IDs. The final result contains `state`, `steps`, `evidence` and `cleanupState`. A confirmed assertion mismatch fails the Run. Infrastructure or capture errors prevent a pass. One process serializes hosted sessions. Separate worker processes can run in parallel.

Replay uses the browser engine's screen recorder and the Playwright encoder. A complete single-segment WebM from a passed or failed attempt is returned as Run-level `video` evidence with captured bytes and a digest. Recordings are bounded to 60 seconds and 8 MiB. A missing encoder, exceeded limit or incomplete recording leaves `replayState` unavailable. Passing `recordReplay: false` to `executeRun` disables recording.

A Web Test can pin a Project Test Account by ID. Run admission preserves that same ID. The worker supplies the saved account metadata and resolves its credentials from the local secret store. The deterministic e2e adapter opens the configured login page, checks the labeled native username and password inputs and submit button, and validates the form's POST action before requesting credentials. Login, POST, and any redirect must belong to the approved Project origin and candidate. Loopback permits HTTP. Staging requires HTTPS.

The browser context submits a URL-encoded form and keeps its server-issued session cookies. The runner confirms the configured signed-in text in the actual browser before evaluating the Test. Account-bound steps retain a redacted assertion transcript and withhold page URLs. Screenshots and video are off by default because signed-in pages can display private account data. Ordinary Web Runs retain screenshots and replay.

### Opt in one reviewed authenticated assertion

A developer can add `approvedObservation` to the worker’s local secret-store entry. It contains `testId`, `testRevision`, `stepId` and `documentSha256`. Compute the SHA-256 over the complete exact UTF-8 HTML entity bytes of a reviewed, static, non-sensitive post-login document. Keep this approval with the local credentials. The API and saved Test cannot authorize media capture.

The option applies to a single-step, cookie-authenticated Web Test. After its real assertion passes, the runner independently checks that a cookieless request to the same URL is denied or redirected to the configured login. A fresh script-disabled browser with the same session cookie loads that exact origin, URL and pinned response. The document may contain only simple text elements. The only visible body text may be the approved identity marker and the expected assertion. Styles, arbitrary attributes, scripts, subresources, frames, forms and other page text make the observation ineligible. The runner scans for credentials and session values, confirms the actual markers, and captures only that isolated authenticated page. The transcript records the HTML digest, and the receipt hashes the actual PNG and WebM. Changed HTML, unavailable verification or expired credentials leave protected media withheld.

Each attempt gets a private recording and artifact workspace. On the same host and OS account, `reapAttemptScratch({runId, attemptId})` removes the marked workspace left by a dead owner. Recovery may report `active`, `unverified`, `removed` or `absent`. Configure the same private `QA_ARMY_RUNNER_SCRATCH_ROOT` on restarting workers when persisting this data on a volume. The scratch root must be a directory owned by the worker's OS user with mode `700` (no group or other access). Inside Docker the image creates it. Outside Docker, create it yourself (`mkdir -m 700 <dir>`, or `chmod 700` an existing one); otherwise every Run errors with `Scratch root ownership is unverified.` Recovery checks the directory identity and refuses links or unverifiable owners. The result describes local workspace files. Browser or external session closure requires separate evidence.

`@qa-army/runner/devices` exports `deviceProviders()` and `withDeviceSession(options, consume)`. A device session needs a connected provider, a native platform, a duration and an appropriate driver. Set `provider: "local"` and `model` to the exact simulator name to select it from the local inventory. Remote provider profiles use ODR's own model-matching rules. Supply `launch` as a bundle or package identifier, or use `true` to launch an installed build. The SDK returns the confirmed `session.device.device_id`. The free-only lease is released after the consumer returns or throws.

For a real local iOS lease check, install the pinned dependencies with `npm ci`, connect `local` in an isolated `ODR_HOME`, and provide a device set that contains only your disposable shutdown simulator. Run `node packages/runner/verify-device.mjs <udid> "<exact simulator name>"` from the workspace root. The check verifies inventory before allocation, opens Settings, validates an actual PNG, and checks the driver's closure receipt and shutdown state.

`withNativeDeviceEngine(options, consume)` opens the installed app on an exact, stopped local simulator or emulator through the e2e mobile engine. OpenDeviceRouter owns the device until the engine finishes and its closure is verified. The consumer receives the upstream `app`, `screen`, and `device` fixtures. Throw on a failed assertion. The consumer error remains available as the rejection cause and the verified lifecycle receipt is attached separately. See the [device guide](../../docs/devices.md) for prerequisites and the `--engine` verifier.

To verify the adapters locally, install dependencies in the workspace and run:

```sh
npx playwright install chromium --only-shell
npm run verify:runner --workspace @qa-army/runner
```

The verification starts two loopback HTTP servers and a headless Chromium instance. It verifies a passing assertion and PNG evidence, a real mismatch, origin and redirect refusal, cancellation, a missing local model and a refused device request.
