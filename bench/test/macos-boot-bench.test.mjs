import test from "node:test";
import assert from "node:assert/strict";
import { renderMacosBootBenchMarkdown, summarizeSamples } from "../macos-boot-bench.mjs";

test("summarizeSamples computes exact min, median, p95, max", () => {
  const stats = summarizeSamples([100, 200, 300, 400]);
  assert.deepEqual(stats, {
    samples: 4,
    minMs: 100,
    medianMs: 250,
    p95Ms: 400,
    maxMs: 400,
  });
});

test("renderMacosBootBenchMarkdown formats measured cold and warm table cleanly", () => {
  const sampleStats = { samples: 3, minMs: 10, medianMs: 12, p95Ms: 15, maxMs: 15 };
  const report = {
    schema: "qa.macos-boot-bench.v1",
    recordedAt: "2026-12-14T11:35:00.000Z",
    environment: {
      platform: "darwin",
      arch: "arm64",
      appleSilicon: true,
      macosVersion: "27.0",
      nodeVersion: "v24.8.0",
      hermesAvailable: true,
      hermesVersion: "Hermes Agent v0.21.1",
      odrAvailable: true,
    },
    oneTimeColdBootstrap: {
      temporalLocalServerBootMs: 420,
      temporalWorkflowBundleMs: 310,
      coldWithServerAndBundleMs: 1200,
    },
    cold: {
      temporalWorkerCreateMs: 15,
      temporalWorkerPollAndActivityMs: 20,
      e2eFirstRunMs: 200,
      midsceneReadyMs: 150,
      hermesCliProbeMs: 40,
      hermesTurnMs: 30,
      drainAndOdrSweepMs: 15,
      totalIterationMs: 470,
    },
    warm: [],
    warmSummary: {
      temporalWorkerCreateMs: sampleStats,
      temporalWorkerPollAndActivityMs: sampleStats,
      e2eFirstRunMs: sampleStats,
      midsceneReadyMs: sampleStats,
      hermesCliProbeMs: sampleStats,
      hermesTurnMs: sampleStats,
      drainAndOdrSweepMs: sampleStats,
      totalIterationMs: sampleStats,
    },
  };
  const md = renderMacosBootBenchMarkdown(report);
  assert.match(md, /# macOS \(`desktop-macos-arm64`\) Stack Boot-Up Benchmark/);
  assert.match(md, /Temporal Worker Create/);
  assert.match(md, /Hermes CLI Probe/);
  assert.match(md, /Hermes Agent v0\.21\.1/);
});
