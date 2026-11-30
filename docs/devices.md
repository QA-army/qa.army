# Device sessions with OpenDeviceRouter (optional)

The runner pins OpenDeviceRouter at commit `3b5feff13644d6fa34cd8b066d28cb73908ea655`. On macOS and Linux, each local Web attempt uses an ODR Chromium session. QA.army checks the saved Test and stores its verdict. Open **Run → Evidence → local-browser-lease.txt** to inspect the session closure and local cost. The Run receipt includes the lifecycle log’s digest. [OpenDeviceRouter source](https://github.com/QA-army/open-device-router/tree/3b5feff13644d6fa34cd8b066d28cb73908ea655)

Simulator, emulator and free-tier cloud device leases are optional. They return their own device lifecycle receipts. Saved Tests currently run through the Web adapters. Native mobile programmatic tests use a local simulator or emulator and an installed app.

## Prerequisites

- **Local iOS simulator:** macOS with Xcode and at least one iOS simulator runtime, plus the optional driver `agent-device@0.21.44`. Run this on the macOS host itself, not inside the Linux worker container.
- **Local Android emulator:** the Android SDK emulator and a configured AVD on the host.
- **Cloud device providers:** your own account with each provider. The lease uses free-only spend. Run `npx odr` from the workspace to inspect the provider registry.

## Verify a local iOS lease

Use a disposable, shut-down simulator. The check expects that simulator to be the only device visible to the driver, so use an isolated device set.

```bash
npm install --no-save agent-device@0.21.44
```

```bash
ODR_HOME="$(mktemp -d)" node packages/runner/verify-device.mjs <simulator-udid> "<exact simulator name>"
```

The check confirms that the simulator appears in the inventory and is selected, opens Settings, validates a real PNG screenshot, and confirms that the driver closed the session and the simulator shut down.

From code, use `withDeviceSession` from `@qa-army/runner/devices`. See the [runner README](../packages/runner/README.md).

## Use the e2e mobile engine on the same device

`withNativeDeviceEngine` uses `@e2e-dev/mobile` with a DeviceProvider backed by OpenDeviceRouter. The router allocates one device, installs no build, opens the named installed app, and verifies shutdown when the engine releases it. The engine runs in the same process and attaches to the existing local agent-device session.

This entry requires `@e2e-dev/mobile@0.12.9` and its `agent-device@0.21.42`, plus an OpenDeviceRouter build that exports `OdrSession.localAgentDeviceBinding()`. Register the local route with `odr connect local --done` in your isolated `ODR_HOME`. Supply an exact, stopped simulator or emulator and use a device set reserved for the Run. An ambiguous device or missing attachment support fails before the engine can drive a device. For Android, the emulator name and serial must both match before teardown.

```js
import { withNativeDeviceEngine } from '@qa-army/runner/devices';

const { result, receipt } = await withNativeDeviceEngine({
  platform: 'ios',
  model: 'My disposable simulator',
  minutes: 3,
  app: 'com.apple.Preferences',
  home: process.env.ODR_HOME,
}, async ({ app, screen }) => {
  await app.open();
  await screen.getByText('General', { exact: true }).first().waitFor({ state: 'visible' });
  return { observed: 'General' };
});
```

To verify the iOS engine end to end, repeat the isolated simulator check with `--engine` after the simulator name. The verifier checks the visible Settings text, hashes a real PNG, and reconciles the device identity and shutdown with the ODR receipt. The receipt describes device lifecycle. The callback owns the Test assertion.
