import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { Connection, WorkflowClient } from '@temporalio/client';
import { createPrCheckWorker } from '../src/pr-check-worker-factory.ts';
import { SqliteStore } from '../src/store/sqlite.ts';
import { LocalEvidenceStore } from '../src/runs/evidence.ts';
import { clearModelPreflightCache, modelPreflight } from '../src/runs/e2e/doctor.ts';

test('modelPreflight deduplicates concurrent checks, caches ok results across TTL, and retries transient throttling', async () => {
  clearModelPreflightCache();
  let calls = 0;
  const okReport = JSON.stringify({
    schemaVersion: 'doctor-1',
    checks: [{ id: 'model', status: 'pass' }],
  });
  const sharedExec = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 25));
    return { exit: 0, stdout: okReport };
  };

  const baseOpts = {
    mobileDir: '/tmp/qa-doctor-test',
    env: { QAARMY_AGENT_PROVIDER: 'bedrock', QAARMY_AGENT_MODEL: 'sonnet', QAARMY_JUDGE_MODEL: 'haiku' },
    signal: new AbortController().signal,
    timeoutMs: 5000,
    cacheTtlMs: 60_000,
    exec: sharedExec,
  };

  const concurrent = await Promise.all([
    modelPreflight(baseOpts),
    modelPreflight(baseOpts),
    modelPreflight(baseOpts),
  ]);
  assert.deepEqual(concurrent, [{ outcome: 'ok' }, { outcome: 'ok' }, { outcome: 'ok' }]);
  assert.equal(calls, 1, 'concurrent callers must share one doctor execution');

  const cached = await modelPreflight(baseOpts);
  assert.deepEqual(cached, { outcome: 'ok' });
  assert.equal(calls, 1, 'cached ok result must not re-invoke doctor within TTL');

  // Transient model failure retries once and succeeds without caching failure.
  clearModelPreflightCache();
  let retryCalls = 0;
  const throttledReport = JSON.stringify({
    schemaVersion: 'doctor-1',
    checks: [{ id: 'model', status: 'fail', code: 'THROTTLED', message: 'ThrottlingException: Rate exceeded' }],
  });
  const transientRes = await modelPreflight({
    ...baseOpts,
    retryDelayMs: 5,
    exec: async () => {
      retryCalls += 1;
      if (retryCalls === 1) return { exit: 2, stdout: throttledReport };
      return { exit: 0, stdout: okReport };
    },
  });
  assert.deepEqual(transientRes, { outcome: 'ok' });
  assert.equal(retryCalls, 2);
  clearModelPreflightCache();
});

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

test('prCheckWorkflow falls back to pre-selected regression tests when selectPrCheckTests fails', async () => {
  const work = mkdtempSync(join(tmpdir(), 'prcheck-plan-fallback-'));
  const port = await freePort();
  const address = `127.0.0.1:${port}`;
  const server = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port), '--headless'], {
    stdio: 'ignore',
  });
  let controlWorker;
  let runnerWorker;
  let running;
  let connection;
  try {
    for (let i = 0; i < 60; i++) {
      try {
        connection = await Connection.connect({ address });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    if (!connection) {
      return;
    }

    const store = new SqliteStore(join(work, 'store.db'));
    const evidence = new LocalEvidenceStore(join(work, 'evidence'));
    const admittedRuns = [];
    const published = [];
    const commonPorts = {
      store,
      evidence,
      users: null,
      async resolvePrTarget(input) {
        return { repo: input.repo, prNumber: input.prNumber, headSha: input.headSha, previewUrl: input.previewUrl, resolvedBy: 'test' };
      },
      async admitPrCheckRun({ test }) {
        admittedRuns.push(test.testId);
        return {
          admitted: false,
          runId: null,
          error: { code: 'ADMISSION_STUB', message: 'Stub admission stop after regression fallback verified', stage: 'plan', retryable: false },
        };
      },
      async publishPrCheck(summary) {
        published.push(summary);
        return { published: true, checkRunId: 'chk_fallback', detail: 'ok' };
      },
      async selectPrCheckTests() {
        throw new Error('Bedrock planner outage');
      },
    };

    controlWorker = await createPrCheckWorker({
      hosted: true,
      workerRole: 'control',
      ports: commonPorts,
      temporal: { address, namespace: 'default' },
      workDir: join(work, 'control'),
      deviceSlots: 1,
      env: process.env,
    });
    runnerWorker = await createPrCheckWorker({
      hosted: true,
      workerRole: 'runner',
      ports: commonPorts,
      temporal: { address, namespace: 'default' },
      workDir: join(work, 'runner'),
      deviceSlots: 1,
      env: process.env,
    });
    running = Promise.all([controlWorker.run(), runnerWorker.run()]);
    const client = new WorkflowClient({ connection });

    const handle = await client.start('prCheckWorkflow', {
      taskQueue: 'qaarmy-runs',
      workflowId: 'prcheck/prv_fallback_regression/1',
      workflowExecutionTimeout: '2 minutes',
      args: [
        {
          actorId: 'usr_1',
          deliveryHash: 'f'.repeat(64),
          teamId: 'wsp_fallback',
          projectId: 'prj_fallback',
          repo: 'QA-army/fixture',
          prNumber: 1,
          headSha: 'a'.repeat(40),
          previewUrl: 'https://preview.example.com/',
          verificationId: 'prv_fallback_regression',
          attempt: 1,
          tests: [{ testId: 'tst_reg_1', revision: '2026-12-15T00:00:00.000Z', coverage: 'regression' }],
          planInWorkflow: true,
        },
      ],
    });
    const summary = await handle.result();
    assert.deepEqual(admittedRuns, ['tst_reg_1'], 'Regression tests must still be admitted when planner fails');
    assert.equal(summary.items.length, 1);
    assert.equal(summary.items[0].testId, 'tst_reg_1');
    assert.ok(published.some((s) => s.phase === 'TERMINAL'));
  } finally {
    controlWorker?.shutdown();
    runnerWorker?.shutdown();
    await running?.catch(() => {});
    await connection?.close().catch(() => {});
    server.kill('SIGKILL');
    rmSync(work, { recursive: true, force: true });
  }
});
