# Device sessions with OpenDeviceRouter (optional)

The runner package includes [OpenDeviceRouter](https://github.com/QA-army/open-device-router), pinned at commit `e43e4a2cddf759a96689ddf6b39be0c7a778ad5f`, for leasing a simulator, emulator or free-tier cloud device. At this revision, a device lease covers only session acquisition and closure. It produces a device receipt and no Test verdict. Saved Tests run through the Web adapters only, and Compose doesn't start device sessions.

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
