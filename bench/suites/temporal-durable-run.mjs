// SPDX-License-Identifier: AGPL-3.0-only
// Real Temporal local test-server + PGlite + Chromium e2e `testRunWorkflow` + offline receipt
// durable execution benchmark ($0 infra, zero external DB or cloud).

import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Context } from "@temporalio/activity";
import { Worker, bundleWorkflowCode } from "@temporalio/worker";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { PGlite } from "@electric-sql/pglite";
import { openStore } from "@qa-army/api/store";
import { createReceipt, verifyReceiptBytes } from "@qa-army/receipt";
import { executeRun, getAdapter } from "@qa-army/runner";
import { loadContractExample, round2, startFixtureServer, summarizeSamples } from "../lib/bench-utils.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");

export async function runTemporalDurableBenchmark({ warmSamples = 2 } = {}) {
  const fixture = await startFixtureServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html lang='en'><title>Temporal Durable Run</title><body><h1>Available titles</h1></body></html>");
  });

  let temporalEnv;
  let store;
  try {
    const tPg0 = performance.now();
    store = await openStore({ pglite: new PGlite() });
    const pgliteBootMs = round2(performance.now() - tPg0);

    const tTemporal0 = performance.now();
    temporalEnv = await TestWorkflowEnvironment.createLocal();
    const temporalLocalServerBootMs = round2(performance.now() - tTemporal0);

    const tBundle0 = performance.now();
    const workflowBundle = await bundleWorkflowCode({
      workflowsPath: resolve(REPO_ROOT, "apps/worker/workflows.js"),
    });
    const temporalWorkflowBundleMs = round2(performance.now() - tBundle0);

    const baseRun = loadContractExample("queued");
    const baseTest = loadContractExample("test");
    const baseProject = loadContractExample("project");
    baseProject.origin = fixture.origin;
    baseRun.admission.candidate.previewUrl = fixture.origin;
    baseRun.admission.engine.adapter = getAdapter("e2e", "web");
    baseTest.steps[0].url = fixture.origin;

    const runIteration = async (tag) => {
      const runId = `run_temporal_${tag}`;
      const attemptId = `att_temporal_${tag}`;
      const taskQueue = `qa-army-bench-${tag}`;
      const run = structuredClone(baseRun);
      run.runId = runId;
      run.attemptId = attemptId;

      let executeMs = 0;
      let receiptMs = 0;
      let finalized = false;

      const tIter0 = performance.now();
      const worker = await Worker.create({
        connection: temporalEnv.nativeConnection,
        namespace: temporalEnv.namespace,
        taskQueue,
        workflowBundle,
        activities: {
          executeAttempt: async () => {
            Context.current().heartbeat();
            const tExec0 = performance.now();
            const execOut = await executeRun({
              run,
              test: structuredClone(baseTest),
              project: structuredClone(baseProject),
            });
            executeMs = round2(performance.now() - tExec0);
            assert.equal(execOut.state, "passed");
            assert.equal(execOut.cleanupState, "complete");

            const tRec0 = performance.now();
            const nowIso = new Date().toISOString();
            const terminalRun = {
              ...run,
              state: execOut.state,
              updatedAt: nowIso,
              steps: execOut.steps,
              evidence: execOut.evidence.map((e) => e.descriptor),
              evidenceState: "ready",
              replayState: execOut.replayState,
              receiptState: "available",
              cleanupState: execOut.cleanupState,
            };
            const receipt = createReceipt(terminalRun);
            const filesMap = new Map(execOut.evidence.map((e) => [e.descriptor.file, e.bytes]));
            const verified = verifyReceiptBytes(receipt, run.admission.candidate, filesMap);
            assert.equal(verified.integrity, "verified");
            receiptMs = round2(performance.now() - tRec0);

            await store.query(
              `INSERT INTO qa_workspaces (id, document) VALUES ($1, $2)
               ON CONFLICT (id) DO NOTHING`,
              [run.workspaceId, JSON.stringify({ id: run.workspaceId, name: "Bench Workspace" })],
            );
            await store.query(
              `INSERT INTO qa_projects (workspace_id, id, document) VALUES ($1, $2, $3)
               ON CONFLICT (workspace_id, id) DO NOTHING`,
              [run.workspaceId, run.projectId, JSON.stringify(baseProject)],
            );
            await store.query(
              `INSERT INTO qa_runs (run_id, attempt_id, workspace_id, project_id, idempotency_key, fingerprint, snapshot, receipt, outcome)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [
                runId,
                attemptId,
                run.workspaceId,
                run.projectId,
                `idem-${tag}`,
                `fp-${tag}`,
                JSON.stringify(terminalRun),
                JSON.stringify(receipt),
                JSON.stringify({ state: terminalRun.state }),
              ],
            );
          },
          finalizeAttempt: async (ref) => {
            assert.equal(ref.runId, runId);
            const { rows } = await store.query("SELECT outcome FROM qa_runs WHERE run_id = $1", [runId]);
            assert.equal(rows.length, 1);
            assert.equal(rows[0].outcome.state, "passed");
            finalized = true;
          },
        },
      });

      await worker.runUntil(async () => {
        await temporalEnv.client.workflow.execute("testRunWorkflow", {
          taskQueue,
          workflowId: `qa-army/${runId}/${attemptId}`,
          args: [{ runId, attemptId }],
        });
      });
      assert.equal(finalized, true);
      const totalMs = round2(performance.now() - tIter0);
      return { tag, totalMs, executeMs, receiptMs };
    };

    const cold = await runIteration("cold");
    const warm = [];
    for (let i = 1; i <= warmSamples; i += 1) {
      warm.push(await runIteration(`warm-${i}`));
    }

    return {
      schema: "qa.temporal-durable-run-bench.v1",
      recordedAt: new Date().toISOString(),
      environment: {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
      },
      bootstrapMs: {
        pgliteBootMs,
        temporalLocalServerBootMs,
        temporalWorkflowBundleMs,
      },
      cold,
      warm,
      warmSummary: summarizeSamples(warm.map((w) => w.totalMs)),
      pgliteVerified: true,
      receiptsVerified: 1 + warm.length,
    };
  } finally {
    await temporalEnv?.teardown();
    await store?.close();
    await fixture.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const report = await runTemporalDurableBenchmark();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
