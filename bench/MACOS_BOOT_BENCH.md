# macOS (`desktop-macos-arm64`) Stack Boot-Up Benchmark

Recorded at: `2026-12-14T11:54:03.100Z`

- Host: `darwin/arm64` (Apple Silicon: `true`, macOS `27.0`)
- Node: `v26.8.1`
- Hermes CLI: `Hermes Agent v0.21.1 (2026.9.7) · upstream 866332bf` (`hermesAvailable=true`)
- ODR CLI: `odrAvailable=true`
- One-time cold Temporal server boot: **448.01 ms**, workflow bundle compile: **348.93 ms** (total full cold boot incl. server + bundle: **2198.89 ms**)

| Component | Cold (ms) | Warm Min (ms) | Warm Median p50 (ms) | Warm p95 (ms) | Warm Max (ms) | Samples |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Temporal Worker Create | 105.75 | 73.08 | 74.62 | 77.71 | 77.71 | 3 |
| Temporal Workflow End-to-End (incl. engines below) | 1276.19 | 668.62 | 682.37 | 699.63 | 699.63 | 3 |
|   ↳ Hermes CLI Probe (`--version`) | 136.72 | 128.74 | 130.82 | 143.32 | 143.32 | 3 |
|   ↳ Hermes Python Session Turn | 64.1 | 31.46 | 31.84 | 32.28 | 32.28 | 3 |
|   ↳ e2e + Chromium First Run | 797.28 | 281.77 | 292.68 | 296.85 | 296.85 | 3 |
|   ↳ Midscene PlaywrightAgent Ready | 139.99 | 130.16 | 130.76 | 132.47 | 132.47 | 3 |
| Graceful Drain + `odr sweep` | 20.01 | 16.11 | 16.73 | 17.71 | 17.71 | 3 |
| Total Stack Iteration (Worker + Workflow + Sweep) | 1401.95 | 757.81 | 774.7 | 794.07 | 794.07 | 3 |
