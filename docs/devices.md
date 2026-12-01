# Device sessions with OpenDeviceRouter (optional)

The runner pins OpenDeviceRouter at commit `3b5feff13644d6fa34cd8b066d28cb73908ea655`. On macOS and Linux, each local Web attempt uses an ODR Chromium session. QA.army checks the saved Test and stores its verdict. Open **Run → Evidence → local-browser-lease.txt** to inspect the session closure and local cost. The Run receipt includes the lifecycle log’s digest. [OpenDeviceRouter source](https://github.com/QA-army/open-device-router/tree/3b5feff13644d6fa34cd8b066d28cb73908ea655)

Simulator, emulator and free-tier cloud device leases are optional. They return their own device lifecycle receipts. Saved Tests currently run through the Web adapters. Native mobile leases require a configured device provider.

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
