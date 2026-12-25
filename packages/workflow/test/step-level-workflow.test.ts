// SPDX-License-Identifier: MIT
// Wave 2 Temporal workflow & replay tests for step-level web execution (`step-level-execution-v1`):
// - Temporal bundle sandbox safety & `patched()` replay compatibility (legacy monolithic + step-level)
// - Step 8 `NOT_ACTIONABLE` `e2e -> Midscene` Attempt 2 escalation on the SAME live `SessionHandle`
//   without re-running Steps 1-7
// - Midscene Attempt 2 infra error preserves Attempt 1 `BLOCKED` verdict
// - D16 invariant: evaluated `FAILED` (`ASSERTION_FAILED`) stops its session and never retries or escalates there;
//   the whole test is rerun once on a fresh session (`flake-rerun-v1`), and a second failure keeps it FAILED
// - Mutating-verb block guard (`Delete the workspace permanently`) blocks Midscene escalation
// - `stepHandoff` skipped prefix honored
// - Sticky worker crash (`SCHEDULE_TO_START` TimeoutFailure) sweeps dead lease, acquires fresh
//   `SessionHandle`, replays completed prefix, and resumes to `PASS`
// - `SessionHandle` secret hygiene (<2 KB, opaque `endpointRef`, zero raw CDP URLs/tokens)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ApplicationFailure } from '@temporalio/activity';
import { Connection, WorkflowClient } from '@temporalio/client';
import { bundleWorkflowCode, NativeConnection, Worker } from '@temporalio/worker';
import type { RunJob } from '../src/runs/engine.ts';
import { SqliteStore } from '../src/store/sqlite.ts';
import { createActivities } from '../src/temporal/activities.ts';
import {
  DEVICE_QUEUE,
  type FinalizedSessionArtifacts,
  MIDSCENE_QUEUE,
  RUNS_QUEUE,
  type SessionHandle,
  sessionStickyQueue,
  STEP_LEVEL_EXECUTION_PATCH,
  type StepAttemptInput,
  type StepAttemptSummary,
  type StepHandoffWorkflowResolution,
  WORKFLOW_TYPE,
} from '../src/temporal/shared.ts';
import { canEscalateStepToMidscene, isEscalatableStepBlock, STEP_RUNNER_ACTIVITY_TIMEOUTS } from '../src/temporal/workflows.ts';

const here = dirname(fileURLToPath(import.meta.url));
const workflowRoot = join(here, '..');
const workflowsPath = join(workflowRoot, 'src/temporal/workflows.ts');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to bind ephemeral port')));
        return;
      }
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

function makeWebJob(overrides: Partial<RunJob> = {}): RunJob {
  return {
    runId: 'run_step_level_1',
    teamId: 'wsp_test',
    projectId: 'prj_test',
    testId: 'tst_anshum',
    testTitle: 'Portfolio case study carousel',
    platform: 'web',
    deviceModel: 'Desktop 1440x900',
    executionMode: 'fast',
    targetUrl: 'https://theanshumdev.site/',
    viewport: { width: 1440, height: 900 },
    steps: [
      { type: 'act', title: 'Open https://theanshumdev.site/' },
      { type: 'assert', title: 'Verify hero heading is visible' },
      { type: 'act', title: 'Scroll to Featured Work section' },
      { type: 'assert', title: 'Verify Featured Work heading is visible' },
      { type: 'act', title: 'Focus the project carousel' },
      { type: 'act', title: 'Advance carousel to TRMS AI Chatbot card' },
      { type: 'assert', title: 'Verify TRMS AI Chatbot card is visible' },
      { type: 'act', title: "Click the 'View case study: TRMS AI Chatbot' button" },
      { type: 'assert', title: 'Verify case study details are visible' },
    ],
    ...overrides,
  };
}

function makeSessionHandle(overrides: Partial<SessionHandle> = {}): SessionHandle {
  return {
    sessionId: 'sess_1',
    leaseId: 'lease_1',
    runId: 'run_step_level_1',
    teamId: 'wsp_test',
    lane: 'real',
    stickyTaskQueue: sessionStickyQueue('worker-a'),
    endpointRef: 'local-chromium:lease_1',
    provider: 'local-chromium',
    device: { provider: 'local-chromium', name: 'Chromium', os: 'linux', kind: 'browser' },
    viewport: { width: 1440, height: 900 },
    recordingStartEpochMs: 1_766_000_000_000,
    targetOrigin: 'https://theanshumdev.site',
    ...overrides,
  };
}

test('stepRunnerProxy keeps Temporal timeout headroom above the 90s E2eStepRunner deadline', () => {
  assert.deepEqual(STEP_RUNNER_ACTIVITY_TIMEOUTS, {
    scheduleToStartTimeout: '2 minutes',
    startToCloseTimeout: '150 seconds',
    heartbeatTimeout: '45 seconds',
  });
});

test('Temporal workflow bundle compiles testRunWorkflow and DiscoveryRunWorkflow without sandbox violations', async () => {
  const bundle = await bundleWorkflowCode({ workflowsPath });
  assert.ok(bundle.code.includes('testRunWorkflow'));
  assert.ok(bundle.code.includes('DiscoveryRunWorkflow'));
  assert.ok(bundle.code.includes(STEP_LEVEL_EXECUTION_PATCH));
});

test('sessionStickyQueue, canEscalateStepToMidscene, and isEscalatableStepBlock enforce strict invariants', () => {
  assert.equal(STEP_LEVEL_EXECUTION_PATCH, 'step-level-execution-v1');
  assert.equal(sessionStickyQueue('worker-a'), 'qaarmy-session-worker-a');
  assert.equal(sessionStickyQueue('host_01:9000'), 'qaarmy-session-host_01:9000');
  assert.throws(() => sessionStickyQueue(''));
  assert.throws(() => sessionStickyQueue('bad worker/queue'));

  const job = makeWebJob();
  assert.equal(
    canEscalateStepToMidscene(job, { type: 'act', title: "Click the 'View case study: TRMS AI Chatbot' button" }),
    true,
  );
  assert.equal(canEscalateStepToMidscene(job, { type: 'assert', title: 'Verify modal is visible' }), true);
  assert.equal(canEscalateStepToMidscene(job, { type: 'screenshot', title: 'Capture carousel' }), true);

  // Mutating-verb block guard
  for (const title of [
    'Delete the workspace permanently',
    'Remove user account',
    'Submit order now',
    'Purchase the Pro plan',
    'Place order on checkout',
    'Transfer $50 to savings',
    'Sign up with a new email',
    'Cancel subscription immediately',
  ]) {
    assert.equal(
      canEscalateStepToMidscene(job, { type: 'act', title }),
      false,
      `mutating act "${title}" must NEVER escalate to Midscene`,
    );
  }

  // Non-escalatable step types & job flags
  assert.equal(canEscalateStepToMidscene(job, { type: 'login', title: 'Sign in' }), false);
  assert.equal(canEscalateStepToMidscene(job, { type: 'act', title: 'Click card', disabled: true }), false);
  assert.equal(
    canEscalateStepToMidscene(makeWebJob({ platform: 'android' }), { type: 'act', title: 'Tap card' }),
    false,
  );
  assert.equal(
    canEscalateStepToMidscene(makeWebJob({ runner: 'midscene' }), { type: 'act', title: 'Click card' }),
    false,
  );
  assert.equal(
    canEscalateStepToMidscene(makeWebJob({ strictReplay: true }), { type: 'act', title: 'Click card' }),
    false,
  );
  assert.equal(
    canEscalateStepToMidscene(
      makeWebJob({
        disposableInbox: {
          address: 'u1@inbox.qa.army',
          accountId: 'acc_1',
          domain: 'inbox.qa.army',
          attemptBound: true,
        },
      }),
      { type: 'act', title: 'Click card' },
    ),
    false,
  );

  // D16: FAILED assertion never escalates; only BLOCKED + NOT_ACTIONABLE / STEP_BUDGET_EXHAUSTED does.
  const baseSummary: StepAttemptSummary = {
    stepId: 'step-8',
    stepOrdinal: 8,
    attempt: 1,
    runner: 'e2e',
    status: 'BLOCKED',
    failureCode: 'NOT_ACTIONABLE',
    durationMs: 500,
    modelCalls: 3,
    replayStartOffsetMs: 1000,
    replayEndOffsetMs: 1500,
  };
  assert.equal(isEscalatableStepBlock(baseSummary), true);
  assert.equal(isEscalatableStepBlock({ ...baseSummary, failureCode: 'STEP_BUDGET_EXHAUSTED' }), true);
  assert.equal(isEscalatableStepBlock({ ...baseSummary, status: 'FAILED', failureCode: 'ASSERTION_FAILED' }), false);
  assert.equal(isEscalatableStepBlock({ ...baseSummary, failureCode: 'POLICY_DENIED' }), false);
  assert.equal(isEscalatableStepBlock({ ...baseSummary, failureCode: 'STEP_TIMEOUT' }), false);
  assert.equal(isEscalatableStepBlock({ ...baseSummary, status: 'PASSED', failureCode: undefined }), false);
});

test('acquireSessionActivity rejects raw CDP URLs, tokens, or oversized SessionHandle payloads', async () => {
  const work = mkdtempSync(join(tmpdir(), 'qa-session-hygiene-'));
  try {
    const store = new SqliteStore(join(work, 'store.db'));
    let handleToReturn = makeSessionHandle();
    const activities = createActivities({
      store,
      engines: {},
      stepSessions: {
        async acquire() {
          return handleToReturn;
        },
        async runStep() {
          throw new Error('unused');
        },
        async finalize() {
          throw new Error('unused');
        },
      },
    });

    const baseAttempt = {
      teamId: 'wsp_test',
      runId: 'run_hygiene',
      job: makeWebJob({ runId: 'run_hygiene' }),
      lane: 'real' as const,
      attempt: 1,
      userRef: null,
    };

    // Valid opaque reference passes
    const ok = await activities.acquireSessionActivity(baseAttempt);
    assert.equal(ok.endpointRef, 'local-chromium:lease_1');

    // Raw CDP ws:// URL rejected
    handleToReturn = makeSessionHandle({ endpointRef: 'ws://127.0.0.1:9222/devtools/browser/abc' });
    await assert.rejects(() => activities.acquireSessionActivity(baseAttempt), /endpointRef must be an opaque/);

    // Tokenized wss:// URL rejected
    handleToReturn = makeSessionHandle({ endpointRef: 'wss://odr.example.com/cdp?token=secret123' });
    await assert.rejects(() => activities.acquireSessionActivity(baseAttempt), /endpointRef must be an opaque/);

    // Oversized >2048 B payload rejected
    handleToReturn = makeSessionHandle({ provider: 'x'.repeat(2_200) });
    await assert.rejects(() => activities.acquireSessionActivity(baseAttempt), /2048 byte Temporal history budget/);

    // Credentials, query tokens, paths, or ws:// in targetOrigin rejected
    for (const badOrigin of [
      'https://user:pass@theanshumdev.site',
      'https://theanshumdev.site/?token=secret',
      'https://theanshumdev.site/dashboard',
      'ws://127.0.0.1:9222',
      'not-a-url',
    ]) {
      handleToReturn = makeSessionHandle({ targetOrigin: badOrigin });
      await assert.rejects(
        () => activities.acquireSessionActivity(baseAttempt),
        /targetOrigin must be a (?:valid|clean) http\(s\) origin/,
        `targetOrigin "${badOrigin}" must be rejected`,
      );
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('runStepActivity aligns persisted stepIndex with rawIndex when disabled steps precede an enabled step', async () => {
  const work = mkdtempSync(join(tmpdir(), 'qa-step-raw-index-'));
  try {
    const store = new SqliteStore(join(work, 'store.db'));
    const teamId = 'wsp_test';
    const runId = 'run_disabled_offset';
    await store.createRun({
      id: runId,
      teamId,
      projectId: 'prj_test',
      testId: 'tst_test',
      status: 'running',
      createdAt: '2026-12-20T01:00:00.000Z',
      startedAt: '2026-12-20T01:00:00.000Z',
      stepResults: [],
    } as never);

    const job = makeWebJob({
      runId,
      steps: [
        { type: 'act', title: 'Disabled step 0', disabled: true },
        { type: 'act', title: 'Enabled step 1' },
        { type: 'act', title: 'Disabled step 2', disabled: true },
        { type: 'assert', title: 'Enabled step 2 (rawIndex 3)' },
      ],
    });
    const session = makeSessionHandle({ runId, teamId });

    const activities = createActivities({
      store,
      engines: {},
      stepSessions: {
        async acquire() {
          return session;
        },
        async runStep(input) {
          return {
            stepId: input.stepId,
            stepOrdinal: input.stepOrdinal,
            attempt: input.attempt,
            runner: input.runner,
            status: 'PASSED',
            durationMs: 40,
            modelCalls: 1,
            replayStartOffsetMs: 100,
            replayEndOffsetMs: 140,
          };
        },
        async finalize() {
          throw new Error('unused');
        },
      },
    });

    await activities.runStepActivity({
      session,
      job,
      stepOrdinal: 2,
      stepId: 'step-2',
      step: job.steps[3]!,
      attempt: 1,
      runner: 'e2e',
      userRef: null,
    });

    const saved = await store.getRun(teamId, runId);
    assert.ok(saved?.stepResults?.length === 1);
    assert.equal(saved!.stepResults![0]!.stepIndex, 3, 'stepIndex must match rawIndex (3) even with two preceding disabled steps');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('testRunWorkflow step-level execution: Step 8 e2e->Midscene escalation, D16 non-retry, mutating guard, handoff skip, sticky crash recovery, and replay safety', async (t) => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'qa-step-level-wf-')));
  const port = await freePort();
  const address = `127.0.0.1:${port}`;
  const server = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port), '--headless'], {
    stdio: 'ignore',
  });

  let connection: Connection | undefined;
  let workerConn: Awaited<ReturnType<typeof NativeConnection.connect>> | undefined;
  let workers: Worker[] = [];
  let running: Promise<void>[] = [];

  try {
    for (let i = 0; i < 60; i++) {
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

    const stickyQueueA = sessionStickyQueue('worker-a');
    const stickyQueueB = sessionStickyQueue('worker-b');
    const stickyQueueDead = sessionStickyQueue('dead-worker');

    let scenario:
      | 'step8-escalate-pass'
      | 'midscene-infra-preserve-blocked'
      | 'd16-assertion-failed'
      | 'mutating-blocked'
      | 'handoff-skip'
      | 'sticky-crash-recover' = 'step8-escalate-pass';

    let acquireCount = 0;
    let finalizeCalls: { sessionId: string; outcome: string; summaryCount: number }[] = [];
    let sweptSessions: string[] = [];
    let stepCalls: { sessionId: string; stepOrdinal: number; attempt: number; runner: string; title: string }[] = [];
    let lifecycleOrder: string[] = [];
    let finalOutcome: unknown = null;
    let handoffToReturn: StepHandoffWorkflowResolution = { mode: 'NONE' };

    // Dedicated worker on `stickyQueueDead` that handles Step 1, then gets shut down so Step 2
    // hits a real Temporal `SCHEDULE_TO_START` TimeoutFailure on `stickyQueueDead`!
    let deadWorker: Worker | null = null;
    let deadWorkerRunning: Promise<void> | null = null;

    const resetState = () => {
      acquireCount = 0;
      finalizeCalls = [];
      sweptSessions = [];
      stepCalls = [];
      lifecycleOrder = [];
      finalOutcome = null;
      handoffToReturn = { mode: 'NONE' };
    };

    const controlActs = {
      planRun: async () => ({ lanes: ['real'], skip: null }),
      markRunning: async () => true,
      provisionUser: async () => null,
      acquireDevice: async () => {},
      resolveStepHandoff: async () => handoffToReturn,
      previewRecording: async () => {
        lifecycleOrder.push('previewRecording');
        return 'kept';
      },
      keepDeviceLogs: async () => {
        lifecycleOrder.push('keepDeviceLogs');
        return 'off';
      },
      keepScreengraph: async () => {
        lifecycleOrder.push('keepScreengraph');
        return 'off';
      },
      placeOnAppMap: async () => {
        lifecycleOrder.push('placeOnAppMap');
        return 'off';
      },
      collectArtifacts: async () => {
        lifecycleOrder.push('collectArtifacts');
      },
      keepFirstFailure: async () => ({ kept: 0 }),
      noteAttempt: async () => {},
      markCancelled: async () => {},
      reconcileHandoffCleanup: async () => ({ cleaned: 0, failed: 0 }),
      releaseUser: async () => {},
      sweepDevice: async () => {
        lifecycleOrder.push('sweepDevice');
      },
      sweepSessionActivity: async (session: SessionHandle) => {
        sweptSessions.push(session.sessionId);
        lifecycleOrder.push(`sweepSession:${session.sessionId}`);
      },
      finishRun: async ({ outcome }: { outcome: unknown }) => {
        finalOutcome = outcome;
        lifecycleOrder.push('finishRun');
        return true;
      },
    };

    const makeStepHandler = (workerLabel: string) => async (input: StepAttemptInput): Promise<StepAttemptSummary> => {
      stepCalls.push({
        sessionId: input.session.sessionId,
        stepOrdinal: input.stepOrdinal,
        attempt: input.attempt,
        runner: input.runner,
        title: input.step.title ?? '',
      });

      const base: StepAttemptSummary = {
        stepId: input.stepId,
        stepOrdinal: input.stepOrdinal,
        attempt: input.attempt,
        runner: input.runner,
        status: 'PASSED',
        observedUrl: 'https://theanshumdev.site/',
        durationMs: 120,
        modelCalls: 1,
        replayStartOffsetMs: input.stepOrdinal * 1000,
        replayEndOffsetMs: input.stepOrdinal * 1000 + 120,
        screenshotKey: `step-${input.stepOrdinal}-a${input.attempt}.png`,
      };

      if (scenario === 'step8-escalate-pass') {
        if (input.stepOrdinal === 8 && input.attempt === 1 && input.runner === 'e2e') {
          return {
            ...base,
            status: 'BLOCKED',
            failureCode: 'NOT_ACTIONABLE',
            reason: 'WebGL carousel button occluded by 3D canvas',
          };
        }
        return base;
      }

      if (scenario === 'midscene-infra-preserve-blocked') {
        if (input.stepOrdinal === 2 && input.attempt === 1) {
          return {
            ...base,
            status: 'BLOCKED',
            failureCode: 'STEP_BUDGET_EXHAUSTED',
            reason: 'e2e exhausted 12-action step budget on carousel',
          };
        }
        if (input.stepOrdinal === 2 && input.attempt === 2 && input.runner === 'midscene') {
          throw ApplicationFailure.nonRetryable('Midscene Bedrock bridge unreachable', 'MIDSCENE_UNAVAILABLE');
        }
        return base;
      }

      if (scenario === 'd16-assertion-failed') {
        if (input.stepOrdinal === 2) {
          return {
            ...base,
            status: 'FAILED',
            failureCode: 'ASSERTION_FAILED',
            reason: 'Expected hero heading "Anshum" but observed "404 Not Found"',
          };
        }
        return base;
      }

      if (scenario === 'mutating-blocked') {
        if (input.stepOrdinal === 2) {
          return {
            ...base,
            status: 'BLOCKED',
            failureCode: 'NOT_ACTIONABLE',
            reason: 'Delete confirmation button not actionable',
          };
        }
        return base;
      }

      if (scenario === 'sticky-crash-recover' && workerLabel === 'dead-worker') {
        if (input.stepOrdinal === 1) {
          // Simulate sticky worker dying immediately after Step 1 completes!
          setTimeout(() => {
            try {
              deadWorker?.shutdown();
            } catch {}
          }, 10);
          return base;
        }
      }

      return base;
    };

    const makeFinalizeHandler = () => async (input: {
      session: SessionHandle;
      outcome: string;
      stepSummaries?: readonly StepAttemptSummary[];
    }): Promise<FinalizedSessionArtifacts> => {
      finalizeCalls.push({
        sessionId: input.session.sessionId,
        outcome: input.outcome,
        summaryCount: input.stepSummaries?.length ?? 0,
      });
      lifecycleOrder.push(`finalizeSession:${input.session.sessionId}`);
      return {
        sessionId: input.session.sessionId,
        leaseId: input.session.leaseId,
        videoKey: `runs/${input.session.runId}/recording.mp4`,
        consoleKey: `runs/${input.session.runId}/console.ndjson`,
        networkKey: `runs/${input.session.runId}/network.ndjson`,
        recordingStartEpochMs: input.session.recordingStartEpochMs,
        durationMs: 4200,
        closureVerified: true,
      };
    };

    const deviceActs = {
      acquireSessionActivity: async (input: { runId: string; teamId: string }) => {
        acquireCount += 1;
        if (scenario === 'sticky-crash-recover') {
          if (acquireCount === 1) {
            return makeSessionHandle({
              sessionId: 'sess_dead_1',
              leaseId: 'lease_dead_1',
              runId: input.runId,
              teamId: input.teamId,
              stickyTaskQueue: stickyQueueDead,
              endpointRef: 'local-chromium:lease_dead_1',
            });
          }
          return makeSessionHandle({
            sessionId: 'sess_healthy_2',
            leaseId: 'lease_healthy_2',
            runId: input.runId,
            teamId: input.teamId,
            stickyTaskQueue: stickyQueueB,
            endpointRef: 'local-chromium:lease_healthy_2',
          });
        }
        return makeSessionHandle({
          sessionId: `sess_${acquireCount}`,
          leaseId: `lease_${acquireCount}`,
          runId: input.runId,
          teamId: input.teamId,
          stickyTaskQueue: stickyQueueA,
          endpointRef: `local-chromium:lease_${acquireCount}`,
        });
      },
      runFlow: async () => {
        throw new Error('monolithic runFlow should NOT be called when step-level session activities are registered');
      },
    };

    workerConn = await NativeConnection.connect({ address });
    const wControl = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: RUNS_QUEUE,
      workflowsPath,
      activities: controlActs,
    });
    const wDevice = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: DEVICE_QUEUE,
      activities: deviceActs,
    });
    const wStickyA = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: stickyQueueA,
      activities: {
        runStepActivity: makeStepHandler('worker-a'),
        finalizeSessionActivity: makeFinalizeHandler(),
      },
    });
    const wStickyB = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: stickyQueueB,
      activities: {
        runStepActivity: makeStepHandler('worker-b'),
        finalizeSessionActivity: makeFinalizeHandler(),
      },
    });
    const wMidscene = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: MIDSCENE_QUEUE,
      activities: {
        runStepActivity: makeStepHandler('midscene-remote'),
      },
    });
    workers = [wControl, wDevice, wStickyA, wStickyB, wMidscene];
    running = workers.map((w) => w.run());

    const client = new WorkflowClient({ connection });

    // --- Case 1: Step 8 NOT_ACTIONABLE -> Attempt 2 Midscene on SAME SessionHandle without re-running Steps 1..7 ---
    resetState();
    scenario = 'step8-escalate-pass';
    const handle1 = await client.start(WORKFLOW_TYPE, {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-step8-escalate-pass',
      args: [{ teamId: 'wsp_test', runId: 'run_step8', job: makeWebJob({ runId: 'run_step8' }) }],
    });
    await handle1.result();

    assert.equal(acquireCount, 1, 'Session must be acquired exactly once across all 9 steps');
    assert.deepEqual(
      stepCalls.map((c) => `${c.sessionId}:s${c.stepOrdinal}:a${c.attempt}:${c.runner}`),
      [
        'sess_1:s1:a1:e2e',
        'sess_1:s2:a1:e2e',
        'sess_1:s3:a1:e2e',
        'sess_1:s4:a1:e2e',
        'sess_1:s5:a1:e2e',
        'sess_1:s6:a1:e2e',
        'sess_1:s7:a1:e2e',
        'sess_1:s8:a1:e2e',
        'sess_1:s8:a2:midscene',
        'sess_1:s9:a1:e2e',
      ],
      'Steps 1-7 must NOT re-run when Step 8 escalates from e2e Attempt 1 to Midscene Attempt 2 on the same SessionHandle',
    );
    assert.equal(finalizeCalls.length, 1);
    assert.equal(finalizeCalls[0]!.sessionId, 'sess_1');
    assert.equal(finalizeCalls[0]!.outcome, 'ok');
    assert.equal(finalizeCalls[0]!.summaryCount, 10);
    assert.deepEqual(lifecycleOrder, [
      'finalizeSession:sess_1',
      'previewRecording',
      'keepDeviceLogs',
      'keepScreengraph',
      'placeOnAppMap',
      'collectArtifacts',
      'finishRun',
      'sweepDevice',
    ]);
    const verdict1 = finalOutcome as {
      kind: string;
      output: { result: string; recording?: { storageKey: string } };
      stepResults: { stepIndex: number; status: string; retried: boolean }[];
    };
    assert.equal(verdict1.kind, 'verdict');
    assert.equal(verdict1.output.result, 'PASS');
    assert.equal(verdict1.output.recording?.storageKey, 'runs/run_step8/recording.mp4');
    assert.equal(verdict1.stepResults[7]!.retried, true, 'Step 8 retried via Midscene Attempt 2');
    assert.equal(verdict1.stepResults[8]!.status, 'passed');

    // Verify real Temporal deterministic replay on the captured step-level history!
    const stepLevelHistory = await handle1.fetchHistory();
    await Worker.runReplayHistory({ workflowsPath }, stepLevelHistory);

    // --- Case 2: Midscene Attempt 2 throws infra error -> preserves Attempt 1 BLOCKED verdict ---
    resetState();
    scenario = 'midscene-infra-preserve-blocked';
    await client.execute(WORKFLOW_TYPE, {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-midscene-preserve-blocked',
      args: [
        {
          teamId: 'wsp_test',
          runId: 'run_midscene_err',
          job: makeWebJob({
            runId: 'run_midscene_err',
            steps: [
              { type: 'act', title: 'Open https://theanshumdev.site/' },
              { type: 'act', title: 'Interact with WebGL carousel' },
              { type: 'assert', title: 'Verify details visible' },
            ],
          }),
        },
      ],
    });
    assert.deepEqual(
      stepCalls.map((c) => `s${c.stepOrdinal}:a${c.attempt}:${c.runner}`),
      ['s1:a1:e2e', 's2:a1:e2e', 's2:a2:midscene'],
    );
    const verdict2 = finalOutcome as {
      kind: string;
      output: { result: string; blockedReason?: { errorCodes: string[] } };
    };
    assert.equal(verdict2.kind, 'verdict');
    assert.equal(verdict2.output.result, 'BLOCKED');
    assert.deepEqual(verdict2.output.blockedReason?.errorCodes, ['STEP_TOOL_LIMIT_EXHAUSTED']);
    assert.equal(finalizeCalls.length, 1);

    // --- Case 3: D16 invariant — FAILED (ASSERTION_FAILED) never retries/escalates in its session; one fresh rerun confirms it ---
    resetState();
    scenario = 'd16-assertion-failed';
    await client.execute(WORKFLOW_TYPE, {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-d16-assertion-failed',
      args: [
        {
          teamId: 'wsp_test',
          runId: 'run_d16',
          job: makeWebJob({
            runId: 'run_d16',
            steps: [
              { type: 'act', title: 'Open https://theanshumdev.site/' },
              { type: 'assert', title: 'Verify hero heading is visible' },
              { type: 'act', title: 'Click projects link' },
            ],
          }),
        },
      ],
    });
    assert.deepEqual(
      stepCalls.map((c) => `${c.sessionId}:s${c.stepOrdinal}:a${c.attempt}:${c.runner}`),
      ['sess_1:s1:a1:e2e', 'sess_1:s2:a1:e2e', 'sess_2:s1:a1:e2e', 'sess_2:s2:a1:e2e'],
      'D16: a FAILED assertion stops its session with no step retry and no Midscene call; the test then reruns once on a fresh session',
    );
    const verdict3 = finalOutcome as {
      kind: string;
      output: { result: string; issues: unknown[] };
      stepResults: { status: string }[];
    };
    assert.equal(verdict3.output.result, 'FAILED');
    assert.equal(verdict3.output.issues.length, 1);
    assert.equal(verdict3.stepResults[2]!.status, 'skipped');
    assert.equal(finalizeCalls.length, 2);
    assert.equal((finalOutcome as { confirmation?: { rerun: string } }).confirmation?.rerun, 'FAILED');

    // --- Case 4: Mutating-verb block guard prevents Midscene escalation ---
    resetState();
    scenario = 'mutating-blocked';
    await client.execute(WORKFLOW_TYPE, {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-mutating-blocked',
      args: [
        {
          teamId: 'wsp_test',
          runId: 'run_mutating',
          job: makeWebJob({
            runId: 'run_mutating',
            steps: [
              { type: 'act', title: 'Open https://theanshumdev.site/settings' },
              { type: 'act', title: 'Delete the workspace permanently' },
              { type: 'assert', title: 'Verify workspace deleted' },
            ],
          }),
        },
      ],
    });
    assert.deepEqual(
      stepCalls.map((c) => `s${c.stepOrdinal}:a${c.attempt}:${c.runner}`),
      ['s1:a1:e2e', 's2:a1:e2e'],
      'Mutating verb step must NEVER escalate to Midscene',
    );
    assert.equal((finalOutcome as { output: { result: string } }).output.result, 'BLOCKED');

    // --- Case 5: stepHandoff skipped prefix honored ---
    resetState();
    scenario = 'step8-escalate-pass';
    handoffToReturn = {
      mode: 'REUSED_EXISTING_STATE',
      authContinuation: {
        strategy: 'REUSE_SESSION_IF_SIGNED_IN',
        requiredOrigin: 'https://theanshumdev.site',
        skipPrefixStepOrdinals: [1],
      },
    };
    await client.execute(WORKFLOW_TYPE, {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-handoff-skip',
      args: [
        {
          teamId: 'wsp_test',
          runId: 'run_handoff',
          job: makeWebJob({
            runId: 'run_handoff',
            steps: [
              { type: 'act', title: 'Open login and sign in' },
              { type: 'act', title: 'Open dashboard' },
              { type: 'assert', title: 'Verify dashboard heading is visible' },
            ],
          }),
        },
      ],
    });
    assert.deepEqual(
      stepCalls.map((c) => `s${c.stepOrdinal}`),
      ['s2', 's3'],
      'Skipped prefix ordinal 1 must not be executed',
    );
    const verdict5 = finalOutcome as { output: { result: string }; stepResults: { status: string }[] };
    assert.equal(verdict5.output.result, 'PASS');
    assert.equal(verdict5.stepResults[0]!.status, 'skipped');
    assert.equal(verdict5.stepResults[1]!.status, 'passed');
    assert.equal(verdict5.stepResults[2]!.status, 'passed');

    // --- Case 6: Sticky worker crash (real SCHEDULE_TO_START TimeoutFailure) sweeps dead lease, replays prefix, resumes ---
    resetState();
    scenario = 'sticky-crash-recover';
    deadWorker = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: stickyQueueDead,
      activities: {
        runStepActivity: makeStepHandler('dead-worker'),
        finalizeSessionActivity: makeFinalizeHandler(),
      },
    });
    deadWorkerRunning = deadWorker.run();

    await client.execute(WORKFLOW_TYPE, {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-sticky-crash-recover',
      args: [
        {
          teamId: 'wsp_test',
          runId: 'run_crash',
          job: makeWebJob({
            runId: 'run_crash',
            steps: [
              { type: 'act', title: 'Open https://theanshumdev.site/' },
              { type: 'act', title: 'Scroll to Featured Work' },
              { type: 'assert', title: 'Verify projects visible' },
            ],
          }),
        },
      ],
    });
    await deadWorkerRunning.catch(() => {});
    deadWorker = null;

    assert.equal(acquireCount, 2, 'Must acquire fresh SessionHandle after sticky worker crash');
    assert.deepEqual(sweptSessions, ['sess_dead_1'], 'Dead sticky session lease must be swept');
    assert.deepEqual(
      stepCalls.map((c) => `${c.sessionId}:s${c.stepOrdinal}`),
      ['sess_dead_1:s1', 'sess_healthy_2:s1', 'sess_healthy_2:s2', 'sess_healthy_2:s3'],
      'Fresh session must replay completed Step 1 prefix and resume at Step 2 -> Step 3',
    );
    assert.deepEqual(
      finalizeCalls.map((f) => f.sessionId),
      ['sess_healthy_2'],
      'Healthy recovery session must be finalized in nonCancellable finally',
    );
    assert.equal((finalOutcome as { output: { result: string } }).output.result, 'PASS');

    // --- Case 7: Replay compatibility for a genuine pre-patch monolithic web Run history ---
    // Record a real Temporal protobuf History from a pre-patch workflow (no `step-level-execution-v1`
    // marker, monolithic `runFlow`), then replay it against the NEW patched `workflows.ts`.
    const legacyWfPath = join(work, 'legacy-test-run-workflow.mjs');
    const legacyQueue = 'qaarmy-runs-legacy-replay';
    const legacyDeviceQueue = 'qaarmy-device-legacy-replay';
    writeFileSync(
      legacyWfPath,
      `import { proxyActivities } from '@temporalio/workflow';
const control = proxyActivities({ taskQueue: '${RUNS_QUEUE}', startToCloseTimeout: '1 minute' });
const users = proxyActivities({ taskQueue: '${RUNS_QUEUE}', startToCloseTimeout: '10 minutes' });
const preflight = proxyActivities({ taskQueue: '${RUNS_QUEUE}', startToCloseTimeout: '1 minute' });
const device = proxyActivities({ taskQueue: '${legacyDeviceQueue}', startToCloseTimeout: '20 minutes', retry: { maximumAttempts: 1 } });
export async function testRunWorkflow(input) {
  const ref = { teamId: input.teamId, runId: input.runId };
  const plan = await control.planRun(input);
  if (plan.skip) { await control.finishRun({ ref, outcome: { kind: 'error', error: plan.skip } }); return; }
  if (!(await control.markRunning(ref))) return;
  const userRef = await users.provisionUser(input);
  const attemptInput = { ...input, lane: plan.lanes[0], attempt: 1, runAttempt: 1, userRef };
  await preflight.acquireDevice(attemptInput);
  const verdict = await device.runFlow(attemptInput);
  await control.collectArtifacts(ref);
  await control.finishRun({ ref, outcome: { kind: 'verdict', ...verdict } });
  await control.sweepDevice(ref);
}
`,
      'utf8',
    );
    const legacyBundle = await bundleWorkflowCode({
      workflowsPath: legacyWfPath,
      webpackConfigHook: (config) => ({
        ...config,
        resolve: {
          ...config.resolve,
          modules: [join(workflowRoot, '../../node_modules'), ...(config.resolve?.modules ?? ['node_modules'])],
        },
      }),
    });
    const wLegacyWf = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: legacyQueue,
      workflowBundle: legacyBundle,
    });
    const wLegacyDev = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: legacyDeviceQueue,
      activities: {
        runFlow: async () => ({
          output: {
            featureName: 'Portfolio case study carousel',
            result: 'PASS',
            description: 'legacy monolithic ok',
            screenshots: [],
            issues: [],
            steps: [],
          },
          stepResults: [],
        }),
      },
    });
    const legacyRunning = [wLegacyWf.run(), wLegacyDev.run()];
    try {
      const legacyHandle = await client.start(WORKFLOW_TYPE, {
        taskQueue: legacyQueue,
        workflowId: 'wf-legacy-monolithic-replay',
        args: [{ teamId: 'wsp_test', runId: 'run_legacy_replay', job: makeWebJob({ runId: 'run_legacy_replay' }) }],
      });
      await legacyHandle.result();
      const realLegacyHistory = await legacyHandle.fetchHistory();
      await Worker.runReplayHistory({ workflowsPath }, realLegacyHistory);
    } finally {
      wLegacyWf.shutdown();
      wLegacyDev.shutdown();
      await Promise.allSettled(legacyRunning);
    }
  } finally {
    for (const w of workers) {
      try {
        w.shutdown();
      } catch {}
    }
    await Promise.allSettled(running);
    await workerConn?.close().catch(() => {});
    await connection?.close().catch(() => {});
    server.kill('SIGKILL');
    rmSync(work, { recursive: true, force: true });
  }
});
