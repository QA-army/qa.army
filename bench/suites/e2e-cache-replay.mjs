// SPDX-License-Identifier: AGPL-3.0-only
// Real `.e2e/cache/` 0-LLM bundle pack/unpack throughput, LRU cap (256 files),
// and credential-leak rejection benchmark.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { packE2eCacheDir, unpackE2eCacheBundle } from "@qa-army/runner/e2e-cache";
import { round2, summarizeSamples } from "../lib/bench-utils.mjs";

export async function runE2eCacheReplayBenchmark({ rounds = 40, filesPerBundle = 24 } = {}) {
  const workRoot = mkdtempSync(join(tmpdir(), "qa-bench-cache-"));
  const srcDir = join(workRoot, "src");
  const dstDir = join(workRoot, "dst");
  const lruDir = join(workRoot, "lru");
  const secretDir = join(workRoot, "secret");

  try {
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(lruDir, { recursive: true });
    mkdirSync(secretDir, { recursive: true });

    for (let i = 0; i < filesPerBundle; i += 1) {
      writeFileSync(
        join(srcDir, `step-${String(i).padStart(2, "0")}.json`),
        JSON.stringify({
          step: i + 1,
          locator: `role=button[name='Action ${i}']`,
          viewport: { width: 1440, height: 900 },
          fallback: `[data-testid="step-${i}"]`,
        }),
      );
    }

    // Warm up once
    const warm = await packE2eCacheDir(srcDir, { testId: "tst_bench", testVersion: 1 });
    await unpackE2eCacheBundle(warm.bundle, warm.sha256, dstDir);

    const roundTimesMs = [];
    let totalBytes = 0;
    const tAll0 = performance.now();
    for (let r = 0; r < rounds; r += 1) {
      const iterDst = join(workRoot, `dst-${r}`);
      const t0 = performance.now();
      const packed = await packE2eCacheDir(srcDir, { testId: "tst_bench", testVersion: r + 1 });
      const unpacked = await unpackE2eCacheBundle(packed.bundle, packed.sha256, iterDst);
      assert.equal(packed.fileCount, filesPerBundle);
      assert.equal(unpacked.restored, filesPerBundle);
      totalBytes += packed.totalBytes;
      roundTimesMs.push(round2(performance.now() - t0));
    }
    const totalMs = round2(performance.now() - tAll0);
    const opsPerSec = round2((rounds / totalMs) * 1000);

    // LRU cap verification (262 files -> capped at 256)
    for (let i = 0; i < 262; i += 1) {
      writeFileSync(join(lruDir, `entry-${String(i).padStart(3, "0")}.json`), JSON.stringify({ i }));
    }
    const lruPacked = await packE2eCacheDir(lruDir, { testId: "tst_lru" });
    assert.equal(lruPacked.fileCount, 256);

    // 6 synthetic credential-leak vectors (constructed dynamically to avoid false-positive scanner hits)
    const secretVectors = [
      { name: "bearer", payload: { header: "Bearer " + "example_synthetic_bearer_value_0000" } },
      { name: "jwt", payload: { jwt: "eyJ" + "syntheticHeader0.eyJ" + "syntheticPayload0.sig0000" } },
      { name: "aws-key", payload: { key: "AKIA" + "0000000000000000" } },
      { name: "qa-live", payload: { token: "qa_live_" + "synthetic0000000000" } },
      { name: "api-sk", payload: { token: "sk-" + "syntheticKeyValue000000" } },
      { name: "ws-query-token", payload: { url: "wss://example.test/ws?" + "token=synthetic_ws_val" } },
    ];
    let secretsBlocked = 0;
    for (const vec of secretVectors) {
      const vecDir = join(secretDir, vec.name);
      mkdirSync(vecDir, { recursive: true });
      writeFileSync(join(vecDir, "leak.json"), JSON.stringify(vec.payload));
      let rejected = false;
      try {
        await packE2eCacheDir(vecDir);
      } catch {
        rejected = true;
      }
      assert.equal(rejected, true, `Expected secret vector ${vec.name} to be rejected`);
      secretsBlocked += 1;
    }

    return {
      schema: "qa.e2e-cache-replay-bench.v1",
      recordedAt: new Date().toISOString(),
      environment: {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
      },
      rounds,
      filesPerBundle,
      totalBytesProcessed: totalBytes,
      totalMs,
      roundTripsPerSec: opsPerSec,
      summary: summarizeSamples(roundTimesMs),
      lruCapVerified: lruPacked.fileCount,
      secretsBlocked,
      secretVectorsTested: secretVectors.length,
      repeatLlmCalls: 0,
    };
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const report = await runE2eCacheReplayBenchmark();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
