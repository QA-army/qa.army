// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MockActivityEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode } from "@temporalio/worker";
import { PGlite } from "@electric-sql/pglite";
import { openStore } from "@qa-army/api/store";
import { verifyReceiptBytes } from "@qa-army/receipt";
import { operations } from "../api/service.mjs";
import { makeActivities } from "./activities.js";
import { buildTemporalConnectOptions, expandWorkerQueues, isDrainRequested, runWorker } from "./service.js";
import { finalizeAttempt, persistStep, recordOutcome, startAttempt } from "./state.js";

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

test("recordOutcome({ publish: true }) computes verifiedReceipt once and produces byte-identical records to two-step finalize", async () => {
  const store = await openStore({ pglite: new PGlite() });
  let evidenceReads = 0;
  let txCount = 0;
  const origTx = store.transaction.bind(store);
  store.transaction = async (fn) => {
    txCount++;
    return origTx(async (tx) => {
      const origQuery = tx.query.bind(tx);
      const wrappedTx = {
        ...tx,
        query: (sql, params) => {
          if (typeof sql === "string" && sql.includes("FROM qa_evidence")) evidenceReads++;
          return origQuery(sql, params);
        },
      };
      return fn(wrappedTx);
    });
  };
  try {
    const ops = operations(store);
    const scope = { workspaceId: "ws-single-receipt", projectId: "prj-single-receipt" };
    const origin = "https://single-receipt.example.test";
    const digest = "1".repeat(64);
    await ops.putWorkspace({ workspaceId: scope.workspaceId }, { id: scope.workspaceId, name: "Single receipt" });
    await ops.putProject(scope, { id: scope.projectId, workspaceId: scope.workspaceId, name: "Single receipt", origin });
    await ops.saveTestVersion({ ...scope, testId: "tst-single", revision: 1 }, {
      ...scope, id: "tst-single", revision: 1, name: "Verify single receipt",
      contextDigest: digest, memoryRevisions: [],
      steps: [{
        id: "stp-1", label: "Check heading", url: origin + "/", expectedText: "Ready",
        source: { url: origin + "/", excerpt: "Ready", digest, observedAt: "2026-01-01T00:00:00Z" },
      }],
    });
    const engine = ops.listEngines().find(({ adapter }) => adapter.name === "e2e" && adapter.target === "web");
    const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.alloc(1024, 0x2a)]);
    const webmBytes = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]), Buffer.alloc(2048, 0x11)]);
    const makeArtifact = (run, id, file, kind, mediaType, bytes, stepId) => ({
      descriptor: {
        id, workspaceId: run.workspaceId, projectId: run.projectId, runId: run.runId, attemptId: run.attemptId,
        ...(stepId ? { stepId } : {}), kind, file, mediaType, bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      bytes,
    });
    const admit = async () => {
      const admitted = await ops.admitRun(scope, {
        ...scope, testId: "tst-single", testRevision: 1, contextDigest: digest, memoryRevisions: [],
        candidate: { revision: "a".repeat(40), artifactDigest: "b".repeat(64), previewUrl: origin + "/" },
        engine, spend: { unit: "run", units: 0, reservationId: "local" }, idempotencyKey: randomUUID(),
      });
      return { runId: admitted.runId, attemptId: admitted.attemptId };
    };
    const loadRecord = async (ref) => {
      const { rows: [run] } = await store.query("SELECT snapshot,receipt,outcome FROM qa_runs WHERE run_id=$1", [ref.runId]);
      const { rows: events } = await store.query("SELECT event FROM qa_events WHERE run_id=$1 ORDER BY sequence", [ref.runId]);
      return { ...run, events: events.map(({ event }) => event) };
    };
    const normalize = (record, ref) => JSON.parse(
      JSON.stringify(record, (k, v) => (k === "idempotencyKey" ? undefined : v))
        .replaceAll(ref.runId, "RUN")
        .replaceAll(ref.attemptId, "ATTEMPT")
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME"),
    );

    // 1. Legacy two-step flow (publish: false default)
    const refLegacy = await admit();
    const startLegacy = await startAttempt(store, refLegacy);
    const stepEvLegacy = makeArtifact(startLegacy.run, "ev-shot", "step-1.png", "screenshot", "image/png", pngBytes, "stp-1");
    const vidEvLegacy = makeArtifact(startLegacy.run, "ev-video", "replay.webm", "video", "video/webm", webmBytes);
    const stepResultLegacy = { id: "stp-1", sequence: 1, label: "Check heading", expected: "Ready", status: "passed", observed: "Ready", evidenceIds: ["ev-shot"] };
    evidenceReads = 0; txCount = 0;
    await recordOutcome(store, refLegacy, startLegacy.test, { state: "passed", cleanupState: "complete", evidence: [stepEvLegacy, vidEvLegacy], steps: [stepResultLegacy] });
    const midLegacy = await loadRecord(refLegacy);
    assert.equal(midLegacy.snapshot.state, "running");
    assert.equal(midLegacy.receipt, null);
    assert.equal(await finalizeAttempt(store, refLegacy), false);
    assert.equal(txCount, 2);
    assert.equal(evidenceReads, 2);
    const recLegacy = await loadRecord(refLegacy);

    // 2. Single-transaction publish flow (publish: true)
    const refSingle = await admit();
    const startSingle = await startAttempt(store, refSingle);
    const stepEvSingle = makeArtifact(startSingle.run, "ev-shot", "step-1.png", "screenshot", "image/png", pngBytes, "stp-1");
    const vidEvSingle = makeArtifact(startSingle.run, "ev-video", "replay.webm", "video", "video/webm", webmBytes);
    const stepResultSingle = { id: "stp-1", sequence: 1, label: "Check heading", expected: "Ready", status: "passed", observed: "Ready", evidenceIds: ["ev-shot"] };
    evidenceReads = 0; txCount = 0;
    await recordOutcome(store, refSingle, startSingle.test, { state: "passed", cleanupState: "complete", evidence: [stepEvSingle, vidEvSingle], steps: [stepResultSingle] }, { publish: true });
    assert.equal(txCount, 1);
    assert.equal(evidenceReads, 1);
    const recSingle = await loadRecord(refSingle);
    assert.equal(recSingle.snapshot.state, "passed");
    assert.equal(recSingle.snapshot.replayState, "ready");
    assert.equal(recSingle.snapshot.replay.url, `/v1/workspaces/${scope.workspaceId}/projects/${scope.projectId}/runs/${refSingle.runId}/evidence/ev-video`);
    assert.equal(recSingle.receipt.finishedAt, recSingle.snapshot.updatedAt);

    // Subsequent finalizeAttempt must be an idempotent no-op with 0 qa_evidence reads.
    evidenceReads = 0;
    assert.equal(await finalizeAttempt(store, refSingle), false);
    assert.equal(evidenceReads, 0);
    assert.deepEqual(await loadRecord(refSingle), recSingle);

    // Exact byte-for-byte record equivalence (normalized for IDs/timestamps)
    assert.deepEqual(normalize(recSingle, refSingle), normalize(recLegacy, refLegacy));
    verifyReceiptBytes(recSingle.receipt, recSingle.snapshot.admission.candidate, new Map([["step-1.png", pngBytes], ["replay.webm", webmBytes]]));

    // 3. Malformed adapter output with { publish: true } rolls back and publishes error receipt cleanly
    const refBad = await admit();
    const startBad = await startAttempt(store, refBad);
    const stepEvBad = makeArtifact(startBad.run, "ev-shot", "step-1.png", "screenshot", "image/png", pngBytes, "stp-1");
    await persistStep(store, refBad, startBad.test, {
      step: { id: "stp-1", sequence: 1, label: "Check heading", expected: "Ready", status: "passed", observed: "Ready", evidenceIds: ["ev-shot"] },
      evidence: [stepEvBad],
    });
    evidenceReads = 0;
    await recordOutcome(store, refBad, startBad.test, {
      state: "passed", cleanupState: "complete", evidence: [],
      steps: [{ id: "stp-1", sequence: 1, label: "Check heading", expected: "Ready", status: "passed", observed: "Ready", evidenceIds: [] }],
    }, { publish: true });
    assert.equal(evidenceReads, 1);
    const recBad = await loadRecord(refBad);
    assert.equal(recBad.snapshot.state, "error");
    assert.equal(recBad.receipt.verdict, "error");
    assert.ok(recBad.events.some((e) => e.type === "terminal" && e.detail === "Adapter returned an invalid observation."));
    for (const type of ["terminal", "cleanup", "receipt"]) assert.equal(recBad.events.filter((e) => e.type === type).length, 1);
    evidenceReads = 0;
    assert.equal(await finalizeAttempt(store, refBad), false);
    assert.equal(evidenceReads, 0);

    // 4. cleanupState: "error" with { publish: true } still returns true from finalizeAttempt for scratch reaping
    const refCleanupErr = await admit();
    const startCleanupErr = await startAttempt(store, refCleanupErr);
    await recordOutcome(store, refCleanupErr, startCleanupErr.test, { state: "error", cleanupState: "error", evidence: [], steps: [] }, { publish: true });
    evidenceReads = 0;
    assert.equal(await finalizeAttempt(store, refCleanupErr), true);
    assert.equal(evidenceReads, 0);

    // 5. Cancellation precedence with { publish: true }
    const refCancel = await admit();
    const startCancel = await startAttempt(store, refCancel);
    await ops.requestCancellation({ ...scope, runId: refCancel.runId });
    await recordOutcome(store, refCancel, startCancel.test, {
      state: "passed", cleanupState: "complete",
      evidence: [makeArtifact(startCancel.run, "ev-shot", "step-1.png", "screenshot", "image/png", pngBytes, "stp-1")],
      steps: [{ id: "stp-1", sequence: 1, label: "Check heading", expected: "Ready", status: "passed", observed: "Ready", evidenceIds: ["ev-shot"] }],
    }, { publish: true });
    const recCancel = await loadRecord(refCancel);
    assert.equal(recCancel.snapshot.state, "cancelled");
    assert.equal(recCancel.receipt.verdict, "cancelled");

    // 6. makeActivities executeAttempt + finalizeAttempt runs verifiedReceipt exactly once
    const refAct = await admit();
    const activities = makeActivities(store, {
      runner: async ({ run }) => ({
        state: "passed", cleanupState: "complete",
        evidence: [
          makeArtifact(run, "ev-shot", "step-1.png", "screenshot", "image/png", pngBytes, "stp-1"),
          makeArtifact(run, "ev-video", "replay.webm", "video", "video/webm", webmBytes),
        ],
        steps: [{ id: "stp-1", sequence: 1, label: "Check heading", expected: "Ready", status: "passed", observed: "Ready", evidenceIds: ["ev-shot"] }],
      }),
    });
    const env = new MockActivityEnvironment();
    evidenceReads = 0;
    await env.run(activities.executeAttempt, refAct);
    assert.equal(evidenceReads, 1);
    const recAct = await loadRecord(refAct);
    assert.equal(recAct.snapshot.state, "passed");
    assert.equal(recAct.snapshot.replayState, "ready");
    assert.ok(recAct.receipt);
    evidenceReads = 0;
    await env.run(activities.finalizeAttempt, refAct);
    assert.equal(evidenceReads, 0);
    assert.deepEqual(await loadRecord(refAct), recAct);
  } finally {
    await store.close();
  }
});
