// SPDX-License-Identifier: MIT
// One exploration turn against the clock: the real e2e step server and real Chromium, with a loopback model API
// that never answers. The turn ends at its limit and the same server takes the next turn, without a restart.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import { E2eStepRunner } from '../src/runs/e2e/step-runner.ts';
import type { RunJob } from '../src/runs/engine.ts';
import { LocalEvidenceStore } from '../src/runs/evidence.ts';
import { startFirstRunSite } from './support/first-run-site.ts';

const WORKSPACE = '7d1f4c62-3f0a-4f5e-9a51-0c1f6a2b9d10';
const RUN = '9c2d7a10-4e5b-4c38-a7d6-1b0f3e8c5a72';
const LIMIT_MS = 4_000;

test('a turn whose model hangs ends at its limit, and the next turn runs in the same step server', { timeout: 180_000 }, async (t) => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'qa-turn-limit-')));
  const site = await startFirstRunSite();
  const efforts: (string | undefined)[] = [];
  const model = createServer((req) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => efforts.push((JSON.parse(raw) as { output_config?: { effort?: string } }).output_config?.effort));
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const evidence = new LocalEvidenceStore(join(work, 'evidence'));
  const sessions = new LocalChromiumSessionManager({ workDir: join(work, 'runs'), evidence, workerId: 'turn-limit' });
  const runner = new E2eStepRunner({
    e2eRoot: new URL('..', import.meta.url).pathname,
    workDir: join(work, 'runs'),
    endpointResolver: sessions,
    getLivePage: (id) => sessions.getLivePage(id),
    evidence,
    persistentServer: true,
    env: {
      QAARMY_AGENT_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'loopback', QAARMY_AGENT_FALLBACK_PROVIDER: 'off', QAARMY_BREAKER_FILE: 'off',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${(model.address() as { port: number }).port}`,
    },
  });
  t.after(async () => {
    await runner.closeAll();
    await sessions.disposeAll();
    model.closeAllConnections();
    model.close();
    await site.close();
    rmSync(work, { recursive: true, force: true });
  });

  const jobFor = (title: string): RunJob => ({
    runId: RUN, teamId: WORKSPACE, projectId: 'prj_local', testId: null, testTitle: 'Explore', steps: [{ type: 'act', title }], platform: 'web',
    deviceModel: null, executionMode: 'fast', targetUrl: `${site.origin}/`, viewport: { width: 1440, height: 900 },
  });
  const session = await sessions.openSession({ job: jobFor('Open /'), lane: 'real', attemptId: 'turn-limit' });
  let turn = 0;
  const take = async (title: string) => {
    turn += 1;
    const started = Date.now();
    const result = await runner.runStep(
      { session, job: jobFor(title), stepOrdinal: turn, stepId: `turn-${turn}`, step: { type: 'act', title }, attempt: 1, runner: 'e2e', userRef: null },
      { timeoutMs: LIMIT_MS, checkGoal: false },
    );
    return { ...result, tookMs: Date.now() - started };
  };

  const opened = await take('Open /pricing');
  assert.equal(opened.status, 'PASSED', opened.reason);
  assert.equal(new URL(opened.observedUrl!).pathname, '/pricing');
  assert.equal(efforts.length, 0, 'opening an address asks no model, and its goal is not judged');

  const hung = await take('Click "Buy now"');
  console.log(JSON.stringify({ openedMs: opened.tookMs, hungMs: hung.tookMs, limitMs: LIMIT_MS, status: hung.status, failureCode: hung.failureCode, reason: hung.reason }));
  assert.equal(hung.status, 'BLOCKED');
  assert.equal(hung.failureCode, 'STEP_TIMEOUT');
  assert.ok(hung.tookMs < LIMIT_MS + 3_000, `ended after ${hung.tookMs} ms`);
  assert.deepEqual([...new Set(efforts)], ['low'], 'a timed turn thinks briefly');

  const next = await take('Open /docs');
  console.log(JSON.stringify({ nextMs: next.tookMs }));
  assert.equal(next.status, 'PASSED', next.reason);
  assert.equal(new URL(next.observedUrl!).pathname, '/docs');
  assert.ok(next.tookMs < 4_000, `the server was still up (${next.tookMs} ms)`);
});
