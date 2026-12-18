// SPDX-License-Identifier: AGPL-3.0-only
// Real headless Chromium `e2e` Web Run benchmark: measures cold & warm execution latency,
// WebM replay generation + frame decode, console/network trace capture, cleanup, and origin isolation.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { executeRun, getAdapter } from "@qa-army/runner";
import { verifyPlayback } from "../../packages/runner/verify-playback.mjs";
import { loadContractExample, round2, startFixtureServer, summarizeSamples } from "../lib/bench-utils.mjs";

export async function runChromiumE2eBenchmark({ warmSamples = 3 } = {}) {
  let outsideCalls = 0;
  const outside = await startFixtureServer((_req, res) => {
    outsideCalls += 1;
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("Outside origin");
  });

  const fixture = await startFixtureServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { location: outside.origin });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      "<!doctype html><html lang='en'><title>Catalog</title>" +
        "<body style='background:rgb(30,120,200);color:#fff'><h1>Available titles</h1>" +
        "<script>console.info('catalog ready');</script></body></html>",
    );
  });

  try {
    const baseRun = loadContractExample("queued");
    const baseTest = loadContractExample("test");
    const baseProject = loadContractExample("project");
    baseProject.origin = fixture.origin;
    baseRun.admission.candidate.previewUrl = fixture.origin;
    baseRun.admission.engine.adapter = getAdapter("e2e", "web");
    baseTest.steps[0].url = fixture.origin;

    const runOnce = async (tag) => {
      const run = structuredClone(baseRun);
      run.runId = `run_bench_${tag}`;
      run.attemptId = `att_bench_${tag}`;
      const t0 = performance.now();
      const result = await executeRun({
        run,
        test: structuredClone(baseTest),
        project: structuredClone(baseProject),
      });
      const durationMs = round2(performance.now() - t0);
      assert.equal(result.state, "passed");
      assert.equal(result.cleanupState, "complete");
      assert.equal(result.replayState, "ready");

      const screenshot = result.evidence.find((e) => e.descriptor.kind === "screenshot");
      const consoleTrace = result.evidence.find((e) => e.descriptor.id === "console");
      const networkTrace = result.evidence.find((e) => e.descriptor.id === "network");
      const video = result.evidence.find((e) => e.descriptor.kind === "video");
      assert.ok(screenshot && consoleTrace && networkTrace && video);
      assert.equal(createHash("sha256").update(video.bytes).digest("hex"), video.descriptor.sha256);

      return {
        durationMs,
        replayBytes: video.bytes.length,
        screenshotBytes: screenshot.bytes.length,
        videoBytesBuffer: video.bytes,
      };
    };

    const coldRun = await runOnce("cold");
    const tDecode0 = performance.now();
    const decoded = await verifyPlayback(coldRun.videoBytesBuffer);
    const replayDecodeMs = round2(performance.now() - tDecode0);

    const warmRuns = [];
    for (let i = 1; i <= warmSamples; i += 1) {
      warmRuns.push(await runOnce(`warm-${i}`));
    }

    // Verify off-origin redirect is blocked with zero external hits
    const redirectRun = structuredClone(baseRun);
    redirectRun.runId = "run_bench_redirect_guard";
    redirectRun.attemptId = "att_bench_redirect_guard";
    const redirectResult = await executeRun({
      run: redirectRun,
      project: baseProject,
      test: { ...baseTest, steps: [{ ...baseTest.steps[0], url: `${fixture.origin}/redirect` }] },
    });
    assert.equal(redirectResult.state, "error");
    assert.equal(outsideCalls, 0);

    return {
      schema: "qa.chromium-e2e-run-bench.v1",
      recordedAt: new Date().toISOString(),
      environment: {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
      },
      coldMs: coldRun.durationMs,
      warmSamplesMs: warmRuns.map((r) => r.durationMs),
      warmSummary: summarizeSamples(warmRuns.map((r) => r.durationMs)),
      replayDecodeMs,
      decodedResolution: `${decoded.width}x${decoded.height}`,
      replayBytes: coldRun.replayBytes,
      screenshotBytes: coldRun.screenshotBytes,
      originIsolationVerified: true,
      cleanupComplete: true,
    };
  } finally {
    await Promise.all([fixture.close(), outside.close()]);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const report = await runChromiumE2eBenchmark();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
