import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packE2eCacheDir, unpackE2eCacheBundle } from "./e2e-cache.js";
import { runScoutSweep } from "./scout-runner.js";
import { buildUnboxTrace } from "./unbox-trace.js";

test("packE2eCacheDir and unpackE2eCacheBundle round-trip 0-LLM replay caches and reject embedded secrets", async () => {
  const src = mkdtempSync(join(tmpdir(), "qa-e2e-cache-src-"));
  const dst = mkdtempSync(join(tmpdir(), "qa-e2e-cache-dst-"));
  try {
    writeFileSync(
      join(src, "step-1.json"),
      JSON.stringify({ locator: "role=button[name='Checkout']", viewport: { width: 1440, height: 900 } }),
    );
    const packed = await packE2eCacheDir(src, { testId: "tst_123", testVersion: 4 });
    assert.equal(packed.fileCount, 1);

    const unpacked = await unpackE2eCacheBundle(packed.bundle, packed.sha256, dst);
    assert.equal(unpacked.restored, 1);

    writeFileSync(join(src, "leaked.json"), JSON.stringify({ header: "Bearer example_synthetic_bearer_value_000000" }));
    await assert.rejects(packE2eCacheDir(src));

    // Resilient mode: benign UI password labels pass, real secret files are skipped rather than aborting,
    // and >256 entries prune oldest files by mtime instead of failing.
    writeFileSync(join(src, "ui-label.json"), JSON.stringify({ locator: "label[name='Password']", password: "Password" }));
    const resilient = await packE2eCacheDir(src, { testId: "tst_123", skipSecretFiles: true });
    assert.equal(resilient.skippedSecretFiles, 1);
    assert.equal(resilient.fileCount, 2);

    const largeDir = mkdtempSync(join(tmpdir(), "qa-e2e-cache-lru-"));
    try {
      for (let i = 0; i < 262; i += 1) {
        writeFileSync(join(largeDir, `entry-${String(i).padStart(3, "0")}.json`), JSON.stringify({ i }));
      }
      const pruned = await packE2eCacheDir(largeDir, { testId: "tst_lru", skipSecretFiles: true });
      assert.equal(pruned.fileCount, 256);
    } finally {
      rmSync(largeDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(dst, { recursive: true, force: true });
  }
});

test("runScoutSweep enforces read-only default and computes OpenAPI coverage", async () => {
  const spec = {
    openapi: "3.1.0",
    paths: {
      "/v1/health": { get: { operationId: "getHealth" } },
      "/v1/items": {
        get: { operationId: "listItems" },
        post: { operationId: "createItem" },
      },
      "/v1/items/{id}": { get: { operationId: "getItem" } },
    },
  };

  const methodsCalled = [];
  const fakeFetch = async (url, init) => {
    methodsCalled.push(`${init.method} ${new URL(url).pathname}`);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await runScoutSweep({
    spec,
    baseUrl: "https://api.example.test",
    allowMutations: false,
    minCoveragePercent: 50,
    fetcher: fakeFetch,
  });

  // POST createItem is skipped in read-only mode; parameterized /v1/items/{id} stays in uncovered frontier.
  assert.deepEqual(methodsCalled, ["GET /v1/health", "GET /v1/items"]);
  assert.equal(result.coverage.totalOperations, 4);
  assert.equal(result.coverage.exercised, 2);
  assert.equal(result.coverage.coveragePercent, 50);
  assert.equal(result.coverage.meetsGate, true);
  assert.equal(result.coverage.uncovered.length, 2);
});

test("buildUnboxTrace counts 0-LLM cached steps separately from live model calls and redacts tokens", () => {
  const trace = buildUnboxTrace({
    runId: "run_1",
    projectId: "prj_1",
    cacheHit: true,
    turns: [
      { stepIndex: 0, phase: "act", fromCache: true, instruction: "Open /cart", durationMs: 120 },
      {
        stepIndex: 1,
        phase: "assert",
        fromCache: false,
        model: "anthropic/claude-sonnet-4-6",
        instruction: "Verify wss://hb.example/?token=SECRET_XYZ",
        inputTokens: 400,
        outputTokens: 60,
        durationMs: 950,
      },
    ],
  });

  assert.equal(trace.summary.totalTurns, 2);
  assert.equal(trace.summary.cachedTurns, 1);
  assert.equal(trace.summary.modelCalls, 1);
  assert.equal(trace.turns[1].instruction.includes("SECRET_XYZ"), false);
  assert.equal(trace.turns[1].instruction.includes("[REDACTED]"), true);
});
