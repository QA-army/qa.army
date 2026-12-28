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

test('modelPreflight serves stale cache immediately with coalesced background refresh, invalidates on failure, and blocks past stale window', async () => {
  clearModelPreflightCache();
  const okReport = JSON.stringify({
    schemaVersion: 'doctor-1',
    checks: [{ id: 'model', status: 'pass' }],
  });
  const failReport = JSON.stringify({
    schemaVersion: 'doctor-1',
    checks: [{ id: 'model', status: 'fail', code: 'NO_ACCESS', message: 'model provider down' }],
  });

  const env = { QAARMY_AGENT_PROVIDER: 'bedrock', QAARMY_AGENT_MODEL: 'sonnet-swr', QAARMY_JUDGE_MODEL: 'haiku-swr' };
  let calls = 0;
  let nextResult = { exit: 0, stdout: okReport };
  let execDelayMs = 60;
  const runCheck = (overrides = {}) =>
    modelPreflight({
      mobileDir: '/tmp/qa-doctor-swr-test',
      env,
      signal: new AbortController().signal,
      timeoutMs: 5_000,
      cacheTtlMs: 40,
      staleTtlMs: 250,
      retryDelayMs: 0,
      exec: async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, execDelayMs));
        return nextResult;
      },
      ...overrides,
    });

  // 1. Cold cache blocks synchronously.
  const tCold = performance.now();
  assert.deepEqual(await runCheck(), { outcome: 'ok' });
  assert.ok(performance.now() - tCold >= 45, 'cold cache must block until doctor completes');
  assert.equal(calls, 1);

  // 2. Fresh cache (< cacheTtlMs) skips doctor immediately.
  const tFresh = performance.now();
  assert.deepEqual(await runCheck(), { outcome: 'ok' });
  assert.ok(performance.now() - tFresh < 25, 'fresh cache must return immediately');
  assert.equal(calls, 1);

  // 3. Stale cache (cacheTtlMs .. cacheTtlMs + staleTtlMs) returns immediately,
  //    coalesces concurrent callers into 1 background probe, and refreshes the cache.
  await new Promise((r) => setTimeout(r, 55));
  const tStale = performance.now();
  const staleResults = await Promise.all([runCheck(), runCheck(), runCheck()]);
  assert.deepEqual(staleResults, [{ outcome: 'ok' }, { outcome: 'ok' }, { outcome: 'ok' }]);
  assert.ok(performance.now() - tStale < 30, 'stale cache must return without blocking on background probe');
  assert.equal(calls, 2, 'concurrent stale callers must coalesce into one background probe');

  // Wait for background refresh to finish, then confirm cache is fresh again (no extra call).
  await new Promise((r) => setTimeout(r, 85));
  assert.deepEqual(await runCheck(), { outcome: 'ok' });
  assert.equal(calls, 2, 'successful background refresh must keep cache fresh');

  // 4. Failed background recheck drops the cached pass so the next Run blocks and fails fast.
  await new Promise((r) => setTimeout(r, 55));
  nextResult = { exit: 2, stdout: failReport };
  assert.deepEqual(await runCheck(), { outcome: 'ok' });
  assert.equal(calls, 3);
  await new Promise((r) => setTimeout(r, 85));

  const tAfterFail = performance.now();
  const failed = await runCheck();
  assert.equal(failed.outcome, 'model-failed');
  assert.ok(performance.now() - tAfterFail >= 45, 'next Run after failed background recheck must block synchronously');
  assert.equal(calls, 4);

  // 5. Cache older than cacheTtlMs + staleTtlMs blocks synchronously (fail-closed).
  nextResult = { exit: 0, stdout: okReport };
  execDelayMs = 30;
  assert.deepEqual(await runCheck({ cacheTtlMs: 20, staleTtlMs: 30 }), { outcome: 'ok' });
  assert.equal(calls, 5);
  await new Promise((r) => setTimeout(r, 70));
  nextResult = { exit: 2, stdout: failReport };
  const tExpired = performance.now();
  const expired = await runCheck({ cacheTtlMs: 20, staleTtlMs: 30 });
  assert.equal(expired.outcome, 'model-failed', 'expired past stale window must fail-closed');
  assert.ok(performance.now() - tExpired >= 20, 'expired past stale window must block synchronously');
  assert.equal(calls, 6);

  // 6. clearModelPreflightCache aborts an in-flight background probe and prevents stale repopulation.
  nextResult = { exit: 0, stdout: okReport };
  execDelayMs = 10;
  assert.deepEqual(await runCheck({ cacheTtlMs: 20, staleTtlMs: 200 }), { outcome: 'ok' });
  await new Promise((r) => setTimeout(r, 30));
  let bgAborted = false;
  await runCheck({
    cacheTtlMs: 20,
    staleTtlMs: 200,
    exec: async (_cmd, _args, opts) => {
      calls += 1;
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 100);
        opts.signal.addEventListener('abort', () => {
          bgAborted = true;
          clearTimeout(t);
          resolve();
        }, { once: true });
      });
      return { exit: 0, stdout: okReport };
    },
  });
  clearModelPreflightCache();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(bgAborted, true, 'clearModelPreflightCache must abort active background probes');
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
