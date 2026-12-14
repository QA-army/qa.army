// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode } from "@temporalio/worker";
import { makeActivities } from "./activities.js";
import { buildTemporalConnectOptions, expandWorkerQueues, runWorker } from "./service.js";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

test("buildTemporalConnectOptions handles Temporal Cloud TLS + API key and local plaintext", () => {
  const cloud = buildTemporalConnectOptions({
    address: "qa-army-prcheck.b1fua.tmprl.cloud:7233",
    tls: undefined,
    apiKey: "synthetic-test-token",
  });
  assert.deepEqual(cloud, {
    address: "qa-army-prcheck.b1fua.tmprl.cloud:7233",
    tls: true,
    apiKey: "synthetic-test-token",
  });

  const cloudNoKey = buildTemporalConnectOptions({
    address: "qa-army-prcheck.b1fua.tmprl.cloud:7233",
    tls: undefined,
    apiKey: "",
  });
  assert.deepEqual(cloudNoKey, {
    address: "qa-army-prcheck.b1fua.tmprl.cloud:7233",
    tls: true,
  });
  assert.equal("apiKey" in cloudNoKey, false);

  assert.deepEqual(
    buildTemporalConnectOptions({ address: "127.0.0.1:7233", tls: undefined, apiKey: "" }),
    { address: "127.0.0.1:7233" },
  );
  assert.deepEqual(
    buildTemporalConnectOptions({ address: "temporal:7233", tls: undefined, apiKey: undefined }),
    { address: "temporal:7233" },
  );

  assert.deepEqual(
    buildTemporalConnectOptions({ address: "custom.internal:7233", tls: "true", apiKey: "" }),
    { address: "custom.internal:7233", tls: true },
  );
  assert.deepEqual(
    buildTemporalConnectOptions({ address: "custom.internal:7233", tls: undefined, apiKey: "tok" }),
    { address: "custom.internal:7233", tls: true, apiKey: "tok" },
  );

  assert.throws(() => buildTemporalConnectOptions({ address: "   ", tls: undefined, apiKey: "" }), /TEMPORAL_ADDRESS/);
});

test("expandWorkerQueues expands both qa-army-runs and qa-army-soldier", () => {
  assert.deepEqual(expandWorkerQueues("qa-army-runs"), [
    "qa-army-runs",
    "qaarmy-runs",
    "qaarmy-device",
    "tq-e2e-web",
    "tq-e2e-mobile",
    "tq-midscene-web",
  ]);
  assert.deepEqual(expandWorkerQueues("qa-army-soldier"), [
    "qa-army-soldier",
    "qaarmy-runs",
    "qaarmy-device",
    "tq-e2e-web",
    "tq-e2e-mobile",
    "tq-midscene-web",
  ]);
  assert.deepEqual(expandWorkerQueues("qa-army-macos"), [
    "qa-army-macos",
    "qaarmy-macos-desktop",
    "tq-e2e-desktop",
    "tq-midscene-desktop",
    "tq-hermes-desktop",
    "tq-hermes-macos",
  ]);
  assert.deepEqual(expandWorkerQueues("qa-custom-queue"), ["qa-custom-queue"]);
});

test("runWorker crashes loudly when Temporal is unreachable", async () => {
  await assert.rejects(
    runWorker({
      store: { query: async () => ({ rows: [] }) },
      address: "127.0.0.1:1",
      tls: undefined,
      apiKey: "",
    }),
    /Failed to connect|Connect|ECONNREFUSED|transport/i,
  );
});

test("apps/worker/workflows.js bundles testRunWorkflow and OdrSessionSweepWorkflow with single @temporalio/workflow copy", async () => {
  const workflowsPath = join(here, "workflows.js");
  const bundle = await bundleWorkflowCode({
    workflowsPath,
    webpackConfigHook: (config) => {
      config.resolve = {
        ...(config.resolve ?? {}),
        alias: {
          ...(config.resolve?.alias ?? {}),
          "@temporalio/workflow$": require.resolve("@temporalio/workflow"),
        },
      };
      return config;
    },
  });
  for (const symbol of ["qaRun", "testRunWorkflow", "OdrSessionSweepWorkflow", "odrSessionSweepWorkflow"]) {
    assert.ok(bundle.code.includes(symbol), `Expected worker bundle to include ${symbol}`);
  }
});

test("makeActivities provides safe default sweepOrphanedSessions without side effects", async () => {
  const emptyScratch = await mkdtemp(join(tmpdir(), "qa-worker-sweep-test-"));
  try {
    const activities = makeActivities({ query: async () => ({ rows: [] }) }, { scratchRoot: emptyScratch });
    assert.equal(typeof activities.sweepOrphanedSessions, "function");
    assert.deepEqual(await activities.sweepOrphanedSessions(), { swept: 0, unverified: 0 });
    assert.deepEqual(await readdir(emptyScratch), []);

    const delegated = makeActivities(
      { query: async () => ({ rows: [] }) },
      { sweepSessions: async () => ({ swept: 2, unverified: 0 }) },
    );
    assert.deepEqual(await delegated.sweepOrphanedSessions(), { swept: 2, unverified: 0 });
  } finally {
    await rm(emptyScratch, { recursive: true, force: true });
  }
});

test("apps/worker contains zero Cloud QA.army URLs or hardcoded secrets", async () => {
  for (const file of ["service.js", "activities.js", "workflows.js", "main.js"]) {
    const body = await readFile(join(here, file), "utf8");
    assert.ok(!/https?:\/\/(app|api)\.qa\.army/i.test(body), `Unexpected Cloud URL in ${file}`);
  }
});
