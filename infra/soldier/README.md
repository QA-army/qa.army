# Soldier image

Install from a clean, full-revision checkout at `/opt/qa-army/source` on a fresh Ubuntu 24.04 arm64 build instance. Run `infra/soldier/install.sh "$(git rev-parse HEAD)"` as root. The build pins Node 22, installs the checked-out worker and its ODR dependency, installs the e2e CLI and remote integrations, and imports the Hermes agent from its Python environment. Scout skills and their upstream licenses are installed under `/opt/qa-army`.

The build gate starts the installed worker entrypoint against PGlite in memory and a loopback Temporal listener. A successful check requires a TLS handshake from the worker itself. The image test checks systemd, runs ODR without network access and checks the host for browser and emulator executables.

## Instance boot

Supply the following inputs before starting `qa-army-soldier.service`.

- Set the nonsecret `TEMPORAL_ADDRESS` and `TEMPORAL_NAMESPACE` in `/etc/qa-army/temporal.conf`.
- Have the instance identity provider serve the worker's Temporal API key and PostgreSQL connection URL through root-owned Unix stream sockets at `/run/qa-army-identity/temporal-api-key.sock` and `/run/qa-army-identity/database-url.sock`. Each accepted connection returns its single credential and closes. Order the provider's systemd unit before the Soldier. Use a host without disk-backed swap.
- Keep the ODR ledger in `/var/lib/qa-army-odr` across reboots. Both units mount the CLI’s private session handles under `sessions/` from the same memory-backed runtime directory. Each unit checks the mount before executing ODR. A failed orphan sweep blocks worker activation. Hermes state and per-process scratch space live in memory.

Use `systemctl status qa-army-odr-sweep qa-army-soldier` (and `qa-army-control` on control nodes) to inspect startup results. An unreachable Temporal endpoint must leave the worker in a failed state. The instance accepts work on `qa-army-soldier` (and `qa-army-control` when enabled). Verify a Run, its ODR closure receipt and the worker's queue identity in the target namespace before promoting an image.
