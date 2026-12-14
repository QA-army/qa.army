# macOS (`desktop-macos-arm64`) Stack Boot-Up Benchmark

Recorded at: `2026-12-14T11:35:42.438Z`

- Host: `darwin/arm64` (Apple Silicon: `true`, macOS `27.0`)
- Node: `v26.8.1`
- Hermes CLI: `Hermes Agent v0.21.1 (2026.9.7) · upstream 866332bf` (`hermesAvailable=true`)
- ODR CLI: `odrAvailable=true`
- One-time cold Temporal server boot: **339.62 ms**, workflow bundle compile: **468.13 ms** (total full cold boot incl. server + bundle: **2062.22 ms**)

| Component | Cold (ms) | Warm Min (ms) | Warm Median p50 (ms) | Warm p95 (ms) | Warm Max (ms) | Samples |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Temporal Worker Create | 106.25 | 77.53 | 79.2 | 79.35 | 79.35 | 3 |
| Temporal Poll + macOS Activity | 69.73 | 39.23 | 40.33 | 40.35 | 40.35 | 3 |
| e2e + Chromium First Run | 711.08 | 294.51 | 324.42 | 402.22 | 402.22 | 3 |
| Midscene PlaywrightAgent Ready | 157.55 | 135.98 | 137.71 | 139.01 | 139.01 | 3 |
| Hermes CLI Probe (`--version`) | 133.67 | 129.12 | 129.54 | 133.72 | 133.72 | 3 |
| Hermes Python Session Turn | 40.61 | 29.97 | 31.55 | 33.28 | 33.28 | 3 |
| Graceful Drain + `odr sweep` | 21.99 | 17.84 | 18 | 18.45 | 18.45 | 3 |
| Total Stack Iteration | 1254.47 | 740.16 | 769.73 | 854.02 | 854.02 | 3 |
