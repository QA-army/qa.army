# QA.army Mac mini (`desktop-macos-arm64`) Runner & 24-Hour Graceful Auto-Shutoff

## Architecture

QA.army's primary macOS (`desktop-macos-arm64`) execution lane runs on an Apple Silicon Mac mini (locally or over Tailscale) instead of continuously billed AWS EC2 Mac Dedicated Hosts (~$640/mo).

1. **`com.qa-army.macos-runner.plist`**: Launches the Temporal worker polling `qa-army-macos` (`qaarmy-macos-desktop`, `tq-e2e-desktop`, `tq-midscene-desktop`, `tq-hermes-desktop`, `tq-hermes-macos`).
2. **`com.qa-army.macos-auto-shutoff.plist`**: Fires every **24 hours** (`StartInterval = 86400`) and executes `graceful-shutoff.sh`:
   - Stops polling Temporal task queues immediately (`drain.requested` + `SIGTERM`).
   - Waits up to `--grace-ms 300000` (5 minutes) for in-flight `e2e`, `Midscene`, and `Hermes` Runs to finish emitting receipts.
   - Runs `odr sweep` (`closureStatus: "verified"`) to prevent leaked device/browser sessions.
   - Executes `pmset sleepnow` (default, Tailscale/Wake-on-LAN friendly) or `shutdown -h now` (`--action shutdown`), recording a validated `macos-shutoff-receipt.v1` JSON receipt.

## Installation (macOS)

```sh
chmod +x /opt/qa-army/source/infra/macos/graceful-shutoff.sh
sudo cp /opt/qa-army/source/infra/macos/com.qa-army.macos-*.plist /Library/LaunchDaemons/
sudo launchctl bootstrap system /Library/LaunchDaemons/com.qa-army.macos-runner.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/com.qa-army.macos-auto-shutoff.plist
```

Dry-run verification without sleeping/shutting down:

```sh
node infra/macos/graceful-shutoff.mjs --dry-run --grace-ms 5000
```
