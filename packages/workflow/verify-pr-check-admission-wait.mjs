// SPDX-License-Identifier: MIT
// E2E journey for a PR check in a full Workspace, on a local Temporal service (no browser, no model).
// The Workspace has one Run slot. The check's Regression Run holds it for 20 s, longer than the
// admission activity's own retries last (about 16 s), while its Dynamic Test asks for a slot.
//   1. The check waits, the Regression Run is not cancelled, and both Tests end PASSED.
//   2. A real admission fault still fails the check after the activity's own retries.
//
//   node verify-pr-check-admission-wait.mjs     (needs the `temporal` CLI on PATH)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Context } from '@temporalio/activity';
import { Connection, WorkflowClient } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';

const HOLD_MS = 20_000;
const freePort = () => new Promise((resolve, reject) => {
  const srv = createServer();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

test('a PR check waits for a free Run slot instead of cancelling its own Runs', async () => {
  const address = `127.0.0.1:${await freePort()}`;
  const server = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', address.split(':')[1], '--headless'], { stdio: 'ignore' });
  let connection, native, worker, running;
  try {
    for (let i = 0; i < 60 && !connection; i++) connection = await Connection.connect({ address }).catch(() => new Promise((r) => setTimeout(r, 250)));
    assert.ok(connection, 'Temporal dev server did not become ready');
    native = await NativeConnection.connect({ address });

    let slotHeldBy = null;
    const runs = new Map(); // runId -> status
    const refusals = [];
    const activities = {
      async resolvePrTarget(input) { return { repo: input.repo, prNumber: input.prNumber, headSha: input.headSha, previewUrl: input.previewUrl, resolvedBy: 'journey' }; },
      async publishPrCheck() { return { published: true, checkRunId: 'chk_1', detail: 'journey' }; },
      async admitPrCheckRun({ check, test: t }) {
        if (t.testId === 'faulty') throw new Error('PrWorker ADMIT failed (Unhandled, Error: database unavailable)');
        const runId = `${check.verificationId}-${t.testId}`;
        if (slotHeldBy && slotHeldBy !== runId) {
          refusals.push(t.testId);
          // The hosted port's own message for a Workspace with no free slot.
          throw new Error('PrWorker ADMIT failed (Unhandled, PrCheckAdmissionPending: ADMISSION_WAITING)');
        }
        slotHeldBy = runId;
        return { admitted: true, runId, childInput: { job: { runId, testTitle: t.testId, platform: 'web' } } };
      },
      async onPrCheckCompleted() { return { started: false }; },
      async holdSlot(runId) {
        try {
          for (const end = Date.now() + HOLD_MS; Date.now() < end;) { Context.current().heartbeat(); await Context.current().sleep(500); }
          runs.set(runId, 'PASSED');
        } catch (error) { runs.set(runId, 'CANCELLED'); throw error; } finally { slotHeldBy = null; }
      },
      async readPrCheckRun({ runId }) {
        const status = runs.get(runId) ?? 'ERROR';
        return { status, verdict: status === 'PASSED' ? 'PASS' : null, reason: null, assertions: [], replay: { video: null, original: null, sha256: null }, engine: null };
      },
    };
    worker = await Worker.create({ connection: native, taskQueue: 'qaarmy-runs', workflowsPath: fileURLToPath(new URL('./fixtures/admission-wait/workflows.ts', import.meta.url)), activities });
    running = worker.run();

    const client = new WorkflowClient({ connection });
    const start = (verificationId, tests) => client.start('prCheckWorkflow', {
      taskQueue: 'qaarmy-runs', workflowId: `prcheck/${verificationId}/1`, workflowExecutionTimeout: '5 minutes',
      args: [{ actorId: 'usr_1', deliveryHash: 'a'.repeat(64), teamId: 'wsp_1', projectId: 'prj_1', repo: 'QA-army/fixture', prNumber: 1, headSha: '1'.repeat(40), previewUrl: 'https://preview.example.com/', verificationId, attempt: 1, tests }],
    });

    const handle = await start('prv_wait', [
      { testId: 'regression', revision: '1', coverage: 'regression' },
      { testId: 'dynamic', revision: '1', coverage: 'dynamic' },
    ]);
    const summary = await handle.result().catch((error) => { throw new Error(`the check failed: ${error.cause?.cause?.message ?? error.message}; Runs ${JSON.stringify([...runs])}`); });
    assert.deepEqual([...runs], [['prv_wait-regression', 'PASSED'], ['prv_wait-dynamic', 'PASSED']]);
    assert.equal(summary.conclusion, 'success');
    assert.ok(refusals.length >= 5, `the Dynamic Test outlasted the activity's 5 tries (${refusals.length} refusals)`);

    const replay = await Worker.runReplayHistory({ workflowsPath: fileURLToPath(new URL('./fixtures/admission-wait/workflows.ts', import.meta.url)) }, await handle.fetchHistory());
    assert.equal(replay, undefined, 'the recorded history replays');

    const before = Date.now();
    await assert.rejects((await start('prv_fault', [{ testId: 'faulty', revision: '1', coverage: 'dynamic' }])).result(), (error) => /database unavailable/.test(error.cause?.cause?.message ?? ''));
    assert.ok(Date.now() - before < 60_000, 'a real fault is not waited out');
  } finally {
    worker?.shutdown();
    await running?.catch(() => {});
    await native?.close().catch(() => {});
    await connection?.close().catch(() => {});
    server.kill('SIGKILL');
  }
});
