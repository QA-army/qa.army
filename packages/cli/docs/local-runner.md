# Local runner

`qa-army` does not start a local Android emulator, iOS Simulator, or desktop or Mac browser.

## What exists

- Cloud web Runs are created through `POST /v1/runs` and executed by the QA.army API. This package does not embed Playwright, Midscene, or a browser binary.
- `--platform` accepts `web`, `ios`, `android`, `desktop`, and `mac` on `tests create`, a single `tests run`, and `runs create`. The CLI forwards the value. It does not decide which plan may use it.
- Web, mobile, desktop, and Mac are on every plan. The current API accepts those platforms and returns HTTP 503 `dependency_unavailable` with `platform runner not yet available` for `ios`, `android`, `desktop`, and `mac`. The CLI prints that error and exits `1`. A missing runner is a failure.
- `linux-desktop-portal.ts` opens an auth URI. It does not drive a desktop app.
- `runs web` is an executor-inline transport for a Run the API already bound. It is not a local device session.
- `builds import --platform` uses a separate build-format enum (`ios`, `android`, `desktop`). That flag stores an artifact. It does not launch it.
- Raw device-session routing belongs to [QA-army/open-device-router](https://github.com/QA-army/open-device-router). This CLI does not shell out to `adb`, `simctl`, or `odr`.

## Gap

No transport in this repository or in the unmerged platform platform contract can attach this process to an emulator, simulator, or desktop browser and return screenshot evidence. Adding a `--local` success path would report a Run the CLI cannot execute.

## Minimal path

1. A runner must accept `platform` `ios`, `android`, `desktop`, or `mac`, capture a screenshot, and return a finalized Run receipt.
2. The CLI already sends `--platform` and already fails when the server returns `platform runner not yet available`.
3. After that runner is deployed, `tests run --platform <value>` can stay as it is. `--local` stays a `REQUEST_CAPABILITY` until a local transport exists in this package.
4. Screen-graph journeys are a separate read model. They do not identify Personas. See [personas.md](personas.md).
