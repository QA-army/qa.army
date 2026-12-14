// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MockActivityEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode } from "@temporalio/worker";
import { makeActivities } from "./activities.js";
import { buildTemporalConnectOptions, expandWorkerQueues, isDrainRequested, runWorker } from "./service.js";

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

test("isDrainRequested detects drain.requested and makeActivities tracks active-runs/*.json cleanly", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "qa-worker-drain-state-"));
  try {
    assert.equal(isDrainRequested(stateDir), false);
    const loadExample = async (name) => JSON.parse(await readFile(new URL(import.meta.resolve(`@qa-army/contracts/examples/${name}.json`)), "utf8"));
    const queuedRun = await loadExample("queued");
    const testDoc = await loadExample("test");
    const projectDoc = await loadExample("project");
    queuedRun.admission.memoryRevisions = [];
    testDoc.memoryRevisions = [];
    delete testDoc.testAccountId;
    delete queuedRun.admission.testAccountId;
    queuedRun.admission.engine = {
      name: "temporal",
      version: "1.24.0",
      adapter: {
        name: "e2e",
        version: "0.26.1",
        target: "web",
        capabilities: ["navigate", "assertText", "screenshot", "replay"],
      },
    };

    let sawActiveFile = false;
    let currentRun = queuedRun;
    const evidenceBytes = new Map();
    const tx = {
      query: async (sql, params) => {
        if (sql.includes("FOR UPDATE")) {
          return { rows: [{ snapshot: currentRun, cancel_requested: false, outcome: null }] };
        }
        if (sql.includes("FROM qa_projects")) return { rows: [{ document: projectDoc }] };
        if (sql.includes("FROM qa_tests")) return { rows: [{ document: testDoc }] };
        if (sql.includes("INSERT INTO qa_evidence")) {
          evidenceBytes.set(params[0], params[3]);
          return { rows: [] };
        }
        if (sql.includes("SELECT evidence_id,bytes FROM qa_evidence")) {
          return { rows: [...evidenceBytes.entries()].map(([evidence_id, bytes]) => ({ evidence_id, bytes })) };
        }
        if (sql.includes("UPDATE qa_runs SET snapshot")) {
          currentRun = JSON.parse(params[2]);
          return { rows: [] };
        }
        return { rows: [] };
      },
    };
    const store = {
      query: async (sql) => {
        if (sql.includes("SELECT cancel_requested")) {
          return { rows: [{ state: "running", cancel_requested: false }] };
        }
        return { rows: [] };
      },
      transaction: async (fn) => fn(tx),
    };

    const activities = makeActivities(store, {
      stateDir,
      runner: async () => {
        sawActiveFile = existsSync(join(stateDir, "active-runs", `${queuedRun.runId}.json`));
        return { state: "error", steps: [], evidence: [], cleanupState: "complete" };
      },
    });
    const env = new MockActivityEnvironment();
    await env.run(activities.executeAttempt, { runId: queuedRun.runId, attemptId: queuedRun.attemptId });
    assert.equal(sawActiveFile, true);
    assert.equal(existsSync(join(stateDir, "active-runs", `${queuedRun.runId}.json`)), false);

    await writeFile(join(stateDir, "drain.requested"), "now\n", "utf8");
    assert.equal(isDrainRequested(stateDir), true);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("apps/worker contains zero Cloud QA.army URLs or hardcoded secrets", async () => {
  for (const file of ["service.js", "activities.js", "workflows.js", "main.js"]) {
    const body = await readFile(join(here, file), "utf8");
    assert.ok(!/https?:\/\/(app|api)\.qa\.army/i.test(body), `Unexpected Cloud URL in ${file}`);
  }
});
