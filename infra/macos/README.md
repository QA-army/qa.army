# QA.army Mac mini (`desktop-macos-arm64`) Runner & 24-Hour Graceful Auto-Shutoff

## Architecture

QA.army's primary macOS (`desktop-macos-arm64`) execution lane runs on an Apple Silicon Mac mini (locally or over Tailscale) instead of continuously billed AWS EC2 Mac Dedicated Hosts (~$640/mo).

1. **`com.qa-army.macos-runner.plist`** + **`start-runner.sh`**: Launches the Temporal worker polling `qa-army-macos` (`qaarmy-macos-desktop`, `tq-e2e-desktop`, `tq-midscene-desktop`, `tq-hermes-desktop`, `tq-hermes-macos`). `start-runner.sh` sources `/etc/qa-army/macos-runner.env` (or `${QA_ARMY_MACOS_STATE_DIR}/database-url`) so required `DATABASE_URL` and `TEMPORAL_ADDRESS` are present under `launchd` without storing secrets inside the `.plist`.
2. **`com.qa-army.macos-auto-shutoff.plist`**: Fires every **24 hours** (`StartInterval = 86400`) and executes `graceful-shutoff.sh`:
   - Stops polling Temporal task queues immediately (`drain.requested` + `SIGTERM`).
   - Waits up to `--grace-ms 300000` (5 minutes) for in-flight `e2e`, `Midscene`, and `Hermes` Runs to finish emitting receipts.
   - Runs `odr sweep` (`closureStatus: "verified"`) to prevent leaked device/browser sessions.
   - Executes `pmset sleepnow` (default, Tailscale/Wake-on-LAN friendly) or `shutdown -h now` (`--action shutdown`), recording a validated `macos-shutoff-receipt.v1` JSON receipt.

## Installation (macOS)

```sh
sudo mkdir -p /etc/qa-army /var/lib/qa-army/macos-runner /var/log/qa-army
sudo tee /etc/qa-army/macos-runner.env >/dev/null <<'EOF'
DATABASE_URL=postgres://qa_army@127.0.0.1:5432/qa_army
TEMPORAL_ADDRESS=127.0.0.1:7233
TEMPORAL_NAMESPACE=default
EOF
sudo chmod 600 /etc/qa-army/macos-runner.env
chmod +x /opt/qa-army/source/infra/macos/start-runner.sh /opt/qa-army/source/infra/macos/graceful-shutoff.sh
sudo cp /opt/qa-army/source/infra/macos/com.qa-army.macos-*.plist /Library/LaunchDaemons/
sudo launchctl bootstrap system /Library/LaunchDaemons/com.qa-army.macos-runner.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/com.qa-army.macos-auto-shutoff.plist
```

Dry-run verification without sleeping/shutting down:

```sh
node infra/macos/graceful-shutoff.mjs --dry-run --grace-ms 5000
```
