import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileExploreTests } from '../src/runs/e2e/compile-explore-tests.ts';
import { canEscalateBlockedWebRunToMidscene } from '../src/temporal/workflows.ts';
import type { RunJob } from '../src/runs/engine.ts';
import { DEVICE_QUEUE, MIDSCENE_FALLBACK_PATCH, MIDSCENE_QUEUE, RUNS_QUEUE, WORKFLOW_TYPE, type Verdict } from '../src/temporal/shared.ts';
import { Connection, WorkflowClient } from '@temporalio/client';
import { Worker } from '@temporalio/worker';

function baseWebJob(overrides: Partial<RunJob> = {}): RunJob {
  return {
    runId: 'run_test_escalation',
    teamId: 'wsp_test',
    projectId: 'prj_test',
    testId: 'tst_test',
    testTitle: 'Portfolio case study',
    platform: 'web',
    deviceModel: 'Desktop 1440x900',
    executionMode: 'fast',
    targetUrl: 'https://theanshumdev.site/',
    steps: [
      { type: 'act', title: 'Open https://theanshumdev.site/' },
      { type: 'act', title: "Click the 'View case study: TRMS AI Chatbot' button" },
      { type: 'assert', title: 'Verify case study details are visible' },
    ],
    ...overrides,
  };
}

function verdict(result: 'PASS' | 'FAILED' | 'BLOCKED'): Verdict {
  return {
    output: {
      featureName: 'Portfolio case study',
      result,
      description: result,
      screenshots: [],
      issues: [],
      steps: [],
    },
    stepResults: [],
  };
}

test('compileExploreTests strips snapshot node refs and ignores unverified prose routes', () => {
  const artifacts = compileExploreTests({
    targetUrl: 'https://qa.army/',
    result: {
      ended: 'finished',
      summary: 'Explored homepage and case studies',
      stepsCompleted: 2,
      screensPlaced: 1,
      newScreens: 1,
      observedSteps: [
        {
          title: 'Open confirmation check (#n318)',
          instruction: 'Try navigating to /confirm to see what loads (#n21319)',
          status: 'PASSED',
          summary: 'Checked button #n318 cleanly',
        },
      ],
      findings: [],
    },
  });

  assert.equal(artifacts.tests.length, 1);
  const compiled = artifacts.tests[0]!;
  assert.equal(compiled.startRoute, '/', 'unverified prose /confirm must never become startRoute');
  assert.equal(artifacts.appMap.routes.includes('/confirm'), false);
  for (const step of compiled.steps) {
    assert.doesNotMatch(step.title, /#n\d+/i);
    assert.doesNotMatch(step.instruction, /#n\d+/i);
  }
});

test('compileExploreTests drops only a page opened twice in a row and names the outcome in its fallback check', () => {
  const artifacts = compileExploreTests({
    targetUrl: 'https://acme.example.test/',
    result: {
      ended: 'finished',
      summary: 'Explored pricing and docs',
      stepsCompleted: 4,
      screensPlaced: 2,
      newScreens: 2,
      observedSteps: [
        {
          title: 'Open /pricing',
          instruction: 'Open /pricing',
          status: 'PASSED',
          fromUrl: 'https://acme.example.test/',
          observedUrl: 'https://acme.example.test/pricing',
          changed: true,
        },
        {
          title: 'Open /pricing',
          instruction: 'Open  /pricing on the current origin',
          status: 'PASSED',
          fromUrl: 'https://acme.example.test/pricing',
          observedUrl: 'https://acme.example.test/pricing',
          changed: true,
        },
        {
          title: 'Click annual billing',
          instruction: 'Click  Annual Billing',
          status: 'PASSED',
          fromUrl: 'https://acme.example.test/pricing',
          observedUrl: 'https://acme.example.test/pricing',
          changed: true,
        },
        {
          title: 'Click annual billing again',
          instruction: '  click annual   billing ',
          status: 'PASSED',
          fromUrl: 'https://acme.example.test/pricing',
          observedUrl: 'https://acme.example.test/pricing',
          changed: true,
        },
      ],
      findings: [],
    },
  });

  assert.equal(artifacts.tests.length, 1);
  const compiled = artifacts.tests[0]!;
  const actInstructions = compiled.steps.filter((s) => s.type === 'act').map((s) => s.instruction);
  assert.deepEqual(actInstructions, ['Open /pricing', 'Click Annual Billing', 'click annual billing']);
  const assertStep = compiled.steps.find((s) => s.type === 'assert');
  assert.ok(assertStep);
  assert.doesNotMatch(assertStep.instruction, /renders and completes/i);
  assert.match(assertStep.instruction, /^Verify \/pricing displays the outcome of "Click annual billing again"/);
});

test('canEscalateBlockedWebRunToMidscene allows only non-mutating BLOCKED e2e web runs', () => {
  assert.equal(canEscalateBlockedWebRunToMidscene(baseWebJob(), 'real', verdict('BLOCKED')), true);
  assert.equal(canEscalateBlockedWebRunToMidscene(baseWebJob(), 'real', verdict('FAILED')), false);
  assert.equal(canEscalateBlockedWebRunToMidscene(baseWebJob(), 'real', verdict('PASS')), false);
  assert.equal(canEscalateBlockedWebRunToMidscene(baseWebJob(), 'devicefarm', verdict('BLOCKED')), false);
  assert.equal(canEscalateBlockedWebRunToMidscene(baseWebJob({ platform: 'android' }), 'real', verdict('BLOCKED')), false);
  assert.equal(canEscalateBlockedWebRunToMidscene(baseWebJob({ runner: 'midscene' }), 'real', verdict('BLOCKED')), false);
  assert.equal(canEscalateBlockedWebRunToMidscene(baseWebJob({ runner: 'hermes' }), 'real', verdict('BLOCKED')), false);
  assert.equal(canEscalateBlockedWebRunToMidscene(baseWebJob({ strictReplay: true }), 'real', verdict('BLOCKED')), false);
  assert.equal(
    canEscalateBlockedWebRunToMidscene(
      baseWebJob({
        steps: [
          { type: 'login', title: 'Sign in' },
          { type: 'assert', title: 'Dashboard visible' },
        ],
      }),
      'real',
      verdict('BLOCKED'),
    ),
    false,
  );
  assert.equal(
    canEscalateBlockedWebRunToMidscene(
      baseWebJob({
        steps: [{ type: 'act', title: 'Delete the workspace permanently' }],
      }),
      'real',
      verdict('BLOCKED'),
    ),
    false,
  );
  assert.equal(
    canEscalateBlockedWebRunToMidscene(
      baseWebJob({
        steps: [{ type: 'act', title: 'Submit order now' }],
      }),
      'real',
      verdict('BLOCKED'),
    ),
    false,
  );
  assert.equal(MIDSCENE_FALLBACK_PATCH, 'midscene-blocked-fallback-v1');
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as { port: number };
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

test('testRunWorkflow escalates BLOCKED non-mutating web runs to qaarmy-midscene and falls back safely on error', async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'qa-midscene-fallback-'));
  const port = await freePort();
  const address = `127.0.0.1:${port}`;
  const server = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port), '--headless'], {
    stdio: 'ignore',
  });
  let connection: Connection | undefined;
  let workerConn: Awaited<ReturnType<typeof import('@temporalio/worker').NativeConnection.connect>> | undefined;
  let workers: Worker[] = [];
  let running: Promise<void>[] = [];
  try {
    for (let i = 0; i < 40; i++) {
      try {
        connection = await Connection.connect({ address });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    if (!connection) {
      t.skip('temporal CLI dev server unavailable in this environment');
      return;
    }

    const calls: string[] = [];
    let finalOutcome: unknown = null;
    let midsceneShouldThrow = false;
    let e2eResult: 'PASS' | 'FAILED' | 'BLOCKED' = 'BLOCKED';

    const controlActs = {
      planRun: async () => ({ lanes: ['real'], skip: null }),
      markRunning: async () => true,
      provisionUser: async () => null,
      acquireDevice: async () => {},
      resolveStepHandoff: async () => ({ mode: 'NONE' }),
      previewRecording: async () => {},
      keepDeviceLogs: async () => {},
      keepScreengraph: async () => {},
      placeOnAppMap: async () => {},
      collectArtifacts: async () => {},
      keepFirstFailure: async () => ({ kept: 0 }),
      noteAttempt: async () => {},
      markCancelled: async () => {},
      reconcileHandoffCleanup: async () => {},
      releaseUser: async () => {},
      sweepDevice: async () => {},
      finishRun: async ({ outcome }: { outcome: unknown }) => {
        finalOutcome = outcome;
      },
    };
    const e2eActs = {
      runFlow: async () => {
        calls.push('e2e');
        return verdict(e2eResult);
      },
    };
    const midsceneActs = {
      runFlow: async (attemptInput: { job: RunJob; runAttempt?: number }) => {
        calls.push(`midscene:${attemptInput.job.runner}:${attemptInput.runAttempt}`);
        if (midsceneShouldThrow) throw new Error('midscene unavailable');
        return verdict('PASS');
      },
    };

    const { NativeConnection } = await import('@temporalio/worker');
    workerConn = await NativeConnection.connect({ address });
    const workflowsPath = new URL('../src/temporal/workflows.ts', import.meta.url).pathname;

    const wControl = await Worker.create({ connection: workerConn, namespace: 'default', taskQueue: RUNS_QUEUE, workflowsPath, activities: controlActs });
    const wDevice = await Worker.create({ connection: workerConn, namespace: 'default', taskQueue: DEVICE_QUEUE, activities: e2eActs });
    const wMidscene = await Worker.create({ connection: workerConn, namespace: 'default', taskQueue: MIDSCENE_QUEUE, activities: midsceneActs });
    workers = [wControl, wDevice, wMidscene];
    running = workers.map((w) => w.run());

    const client = new WorkflowClient({ connection });

    // Case 1: BLOCKED e2e escalates to midscene and returns PASS.
    await client.execute(WORKFLOW_TYPE, {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-escalate-pass',
      args: [{ teamId: 'wsp_test', runId: 'run_1', job: baseWebJob() }],
    });
    assert.deepEqual(calls, ['e2e', 'midscene:midscene:2']);
    assert.equal((finalOutcome as { kind: string; output: { result: string } }).kind, 'verdict');
    assert.equal((finalOutcome as { output: { result: string } }).output.result, 'PASS');

    // Case 2: Midscene throws -> preserves primary e2e BLOCKED verdict.
    calls.length = 0;
    finalOutcome = null;
    midsceneShouldThrow = true;
    await client.execute(WORKFLOW_TYPE, {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-escalate-preserve-blocked',
      args: [{ teamId: 'wsp_test', runId: 'run_2', job: baseWebJob() }],
    });
    assert.deepEqual(calls, ['e2e', 'midscene:midscene:2']);
    assert.equal((finalOutcome as { output: { result: string } }).output.result, 'BLOCKED');

    // Case 3: FAILED assertion never escalates to midscene; its one rerun stays on the same runner.
    calls.length = 0;
    finalOutcome = null;
    midsceneShouldThrow = false;
    e2eResult = 'FAILED';
    await client.execute(WORKFLOW_TYPE, {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-failed-no-escalate',
      args: [{ teamId: 'wsp_test', runId: 'run_3', job: baseWebJob() }],
    });
    assert.deepEqual(calls, ['e2e', 'e2e']);
    assert.equal((finalOutcome as { confirmation?: { rerun: string } }).confirmation?.rerun, 'FAILED');
    assert.equal((finalOutcome as { output: { result: string } }).output.result, 'FAILED');
  } finally {
    for (const w of workers) w.shutdown();
    await Promise.allSettled(running);
    await workerConn?.close();
    await connection?.close();
    server.kill('SIGTERM');
    rmSync(work, { recursive: true, force: true });
  }
});
