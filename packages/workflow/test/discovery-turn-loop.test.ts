// SPDX-License-Identifier: MIT
// Wave 3 Temporal workflow & replay tests for turn-level `DiscoveryRunWorkflow` (`discovery-turn-loop-v1`):
// - Deterministic same-origin guardrail rejecting cross-subdomain drift (`https://qa.army` -> `https://app.qa.army/confirm`)
//   from `visitedRoutes` & `compiledTests` while emitting `CROSS_ORIGIN_DRIFT` policy denial and returning to `targetOrigin`
// - 25-turn `continueAsNew` rollover preserving `{ session, visitedRoutes, turnsCompleted, findingsArtifactKey }`
//   WITHOUT tearing down the live browser session (`acquireExploreSessionHandle` and `releaseExploreSession` each called once)
// - `CancellationScope.nonCancellable` `releaseExploreSession` on workflow cancellation
// - Temporal `patched(DISCOVERY_TURN_LOOP_PATCH)` replay compatibility for both turn-loop and legacy histories
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Context } from '@temporalio/activity';
import { Connection, WorkflowClient } from '@temporalio/client';
import { bundleWorkflowCode, NativeConnection, Worker } from '@temporalio/worker';
import {
  type CompileDiscoveryArtifactsInput,
  type DecideNextExploreStepInput,
  DISCOVERY_CONTINUE_AS_NEW_TURNS,
  type DiscoveryExecutionResult,
  type DiscoveryRunInput,
  type ExecuteExploreStepInput,
  isSameOriginObservation,
  normalizeOrigin,
  normalizeSafeRelativeRoute,
  type ObserveScreenInput,
} from '../src/temporal/discovery-run.ts';
import {
  CONTROL_QUEUE,
  DISCOVERY_RUN_WORKFLOW_TYPE,
  DISCOVERY_TURN_LOOP_PATCH,
  type ExploreObservationRef,
  type ExploreStepDecision,
  type ExploreTurnResult,
  type SessionHandle,
  sessionStickyQueue,
  SOLDIER_QUEUE,
} from '../src/temporal/shared.ts';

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

function makeDiscoveryInput(overrides: Partial<DiscoveryRunInput> = {}): DiscoveryRunInput {
  return {
    exploreRunId: 'exp_turn_loop_1',
    runId: 'run_exp_1',
    workspaceId: 'wsp_test',
    projectId: 'prj_test',
    targetUrl: 'https://qa.army/',
    surface: 'web',
    goal: 'Explore public onboarding and pricing flows',
    startRoute: '/',
    mode: 'read-only',
    maxSteps: 10,
    timeoutMs: 120_000,
    contextEnriched: true,
    ...overrides,
  };
}

function makeExploreSession(stickyTaskQueue: string, overrides: Partial<SessionHandle> = {}): SessionHandle {
  return {
    sessionId: 'exp_sess_1',
    leaseId: 'exp_lease_1',
    runId: 'run_exp_1',
    teamId: 'wsp_test',
    lane: 'real',
    stickyTaskQueue,
    endpointRef: 'local-chromium:exp_lease_1',
    provider: 'local-chromium',
    device: { provider: 'local-chromium', name: 'Chromium', os: 'linux', kind: 'browser' },
    viewport: { width: 1440, height: 900 },
    recordingStartEpochMs: 1_766_000_000_000,
    targetOrigin: 'https://qa.army',
    ...overrides,
  };
}

test('deterministic same-origin guardrail rejects cross-subdomain drift (qa.army -> app.qa.army/confirm)', () => {
  assert.equal(DISCOVERY_TURN_LOOP_PATCH, 'discovery-turn-loop-v1');
  assert.equal(DISCOVERY_CONTINUE_AS_NEW_TURNS, 25);

  assert.equal(normalizeOrigin('https://QA.army:443/pricing?ref=1'), 'https://qa.army');
  assert.equal(normalizeOrigin('https://app.qa.army/confirm'), 'https://app.qa.army');

  assert.equal(normalizeSafeRelativeRoute('/pricing/'), '/pricing');
  assert.equal(normalizeSafeRelativeRoute('/'), '/');
  assert.equal(normalizeSafeRelativeRoute('https://app.qa.army/confirm'), null);
  assert.equal(normalizeSafeRelativeRoute('//app.qa.army/confirm'), null);

  assert.equal(
    isSameOriginObservation(
      { sameOrigin: true, observedOrigin: 'https://qa.army', observedUrl: 'https://qa.army/pricing' },
      'https://qa.army',
    ),
    true,
  );
  // Cross-subdomain drift rejected even when `sameOrigin` flag is false OR erroneously spoofed true
  assert.equal(
    isSameOriginObservation(
      { sameOrigin: false, observedOrigin: 'https://app.qa.army', observedUrl: 'https://app.qa.army/confirm' },
      'https://qa.army',
    ),
    false,
  );
  assert.equal(
    isSameOriginObservation(
      { sameOrigin: true, observedOrigin: 'https://app.qa.army', observedUrl: 'https://app.qa.army/confirm' },
      'https://qa.army',
    ),
    false,
  );
  assert.equal(
    isSameOriginObservation(
      { sameOrigin: true, observedOrigin: 'https://qa.army', observedUrl: 'https://app.qa.army/confirm' },
      'https://qa.army',
    ),
    false,
  );
});

test('DiscoveryRunWorkflow turn loop: cross-origin drift block, 25-turn continueAsNew without session teardown, nonCancellable release, and replay safety', async (t) => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'qa-discovery-turn-loop-')));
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

    const stickyQueue = sessionStickyQueue('explore-worker-1');
    let mode: 'cross-origin' | 'continue-as-new' | 'cancel-release' = 'cross-origin';

    let acquireCalls = 0;
    let releaseCalls: { leaseId: string; sessionId?: string; outcome: string }[] = [];
    let decideTurns: number[] = [];
    let executeInputs: ExecuteExploreStepInput[] = [];
    let compiledInput: CompileDiscoveryArtifactsInput | null = null;
    let cancelGateReadyResolve: (() => void) | null = null;
    let cancelGateReady = new Promise<void>((resolve) => {
      cancelGateReadyResolve = resolve;
    });

    const reset = () => {
      acquireCalls = 0;
      releaseCalls = [];
      decideTurns = [];
      executeInputs = [];
      compiledInput = null;
      cancelGateReady = new Promise<void>((resolve) => {
        cancelGateReadyResolve = resolve;
      });
    };

    const controlActs = {
      enrichExploreContext: async (input: DiscoveryRunInput) => ({ ...input, contextEnriched: true }),
      decideNextExploreStepActivity: async (input: DecideNextExploreStepInput): Promise<ExploreStepDecision> => {
        decideTurns.push(input.observation.turn);
        if (mode === 'cross-origin') {
          if (input.observation.turn === 1) {
            return {
              action: 'step',
              runner: 'e2e',
              title: 'Click Sign In link',
              instruction: 'Click the Sign In CTA on the header',
            };
          }
          if (input.observation.turn === 3) {
            return {
              action: 'step',
              runner: input.observation.hasCanvasOrWebGL ? 'midscene' : 'e2e',
              title: 'Explore interactive WebGL demo',
              instruction: 'Interact with the pricing canvas showcase',
            };
          }
          return { action: 'stop', stopReason: 'finished', reason: 'All target-origin flows explored' };
        }
        // continue-as-new mode: keep stepping until maxSteps=28
        return {
          action: 'step',
          runner: 'e2e',
          title: `Explore page ${input.observation.turn}`,
          instruction: `Inspect route /page-${input.observation.turn}`,
          targetRoute: `/page-${input.observation.turn}`,
        };
      },
      compileAndPersistDiscoveryArtifacts: async (
        input: CompileDiscoveryArtifactsInput,
      ): Promise<DiscoveryExecutionResult> => {
        compiledInput = input;
        return {
          ended: input.ended,
          summary: input.summary ?? 'Compiled turn-loop artifacts',
          stepsCompleted: input.turnsCompleted,
          findings: [],
          screensPlaced: input.visitedRoutes.length,
          newScreens: input.visitedRoutes.length,
          visitedRoutes: [...input.visitedRoutes],
          observedSteps: [...input.observedSteps],
        };
      },
    };

    const soldierActs = {
      acquireExploreSessionHandle: async (input: DiscoveryRunInput): Promise<SessionHandle> => {
        acquireCalls += 1;
        return makeExploreSession(stickyQueue, {
          sessionId: `exp_sess_${acquireCalls}`,
          leaseId: `exp_lease_${acquireCalls}`,
          runId: input.runId ?? input.exploreRunId,
          teamId: input.workspaceId,
        });
      },
      releaseExploreSession: async (input: {
        lease: { leaseId: string };
        session?: SessionHandle;
        outcome: string;
      }) => {
        releaseCalls.push({
          leaseId: input.lease.leaseId,
          ...(input.session ? { sessionId: input.session.sessionId } : {}),
          outcome: input.outcome,
        });
      },
    };

    const stickyActs = {
      observeScreenActivity: async (input: ObserveScreenInput): Promise<ExploreObservationRef> => {
        if (mode === 'cancel-release') {
          cancelGateReadyResolve?.();
          const ctx = Context.current();
          await new Promise<void>((_, reject) => {
            const iv = setInterval(() => ctx.heartbeat({ waitingForCancel: true }), 150);
            ctx.cancellationSignal.addEventListener(
              'abort',
              () => {
                clearInterval(iv);
                reject(ctx.cancellationSignal.reason);
              },
              { once: true },
            );
          });
        }

        if (mode === 'cross-origin') {
          if (input.turn === 1) {
            return {
              turn: 1,
              observedUrl: 'https://qa.army/',
              observedOrigin: 'https://qa.army',
              routePath: '/',
              sameOrigin: true,
              pageTitle: 'QA.army Home',
              replayOffsetMs: 100,
              capturedAt: '2026-12-20T01:00:00.000Z',
            };
          }
          if (input.turn === 2) {
            // Drifted across subdomain to app.qa.army/confirm!
            return {
              turn: 2,
              observedUrl: 'https://app.qa.army/confirm',
              observedOrigin: 'https://app.qa.army',
              routePath: '/confirm',
              sameOrigin: false,
              pageTitle: 'Confirm Account',
              httpStatus: 404,
              replayOffsetMs: 1200,
              capturedAt: '2026-12-20T01:00:01.000Z',
            };
          }
          return {
            turn: input.turn,
            observedUrl: 'https://qa.army/pricing',
            observedOrigin: 'https://qa.army',
            routePath: '/pricing',
            sameOrigin: true,
            pageTitle: 'QA.army Pricing',
            hasCanvasOrWebGL: input.turn === 3,
            replayOffsetMs: input.turn * 1000,
            capturedAt: '2026-12-20T01:00:02.000Z',
          };
        }

        // continue-as-new mode (28 turns)
        return {
          turn: input.turn,
          observedUrl: `https://qa.army/page-${input.turn}`,
          observedOrigin: 'https://qa.army',
          routePath: `/page-${input.turn}`,
          sameOrigin: true,
          replayOffsetMs: input.turn * 100,
          capturedAt: '2026-12-20T01:00:00.000Z',
        };
      },

      executeExploreStepActivity: async (input: ExecuteExploreStepInput): Promise<ExploreTurnResult> => {
        executeInputs.push(input);
        return {
          turn: input.turn,
          stepId: input.stepId,
          runner: input.runner,
          title: input.title,
          instruction: input.instruction,
          status: input.policyDenied ? 'BLOCKED' : 'PASSED',
          ...(input.policyDenied ? { failureCode: 'POLICY_DENIED' as const, policyDenied: true } : {}),
          observedUrl: input.policyDenied ? 'https://qa.army/' : `https://qa.army${input.targetRoute ?? '/pricing'}`,
          routePath: input.policyDenied ? '/' : (input.targetRoute ?? '/pricing'),
          sameOrigin: true,
          summary: input.policyDenied ? input.policyReason : `Executed ${input.title}`,
          durationMs: 50,
          modelCalls: input.policyDenied ? 0 : 1,
          replayStartOffsetMs: input.turn * 100,
          replayEndOffsetMs: input.turn * 100 + 50,
        };
      },

      releaseExploreSession: soldierActs.releaseExploreSession,
    };

    workerConn = await NativeConnection.connect({ address });
    const wControl = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: CONTROL_QUEUE,
      workflowsPath,
      activities: controlActs,
    });
    const wSoldier = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: SOLDIER_QUEUE,
      activities: soldierActs,
    });
    const wSticky = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: stickyQueue,
      activities: stickyActs,
    });
    workers = [wControl, wSoldier, wSticky];
    running = workers.map((w) => w.run());

    const client = new WorkflowClient({ connection });

    // --- Case 1: Cross-origin drift rejection (`qa.army -> app.qa.army/confirm`) ---
    reset();
    mode = 'cross-origin';
    const handle1 = await client.start(DISCOVERY_RUN_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'wf-discovery-cross-origin',
      args: [makeDiscoveryInput({ exploreRunId: 'exp_cross_origin', maxSteps: 6 })],
    });
    const res1 = await handle1.result();

    assert.equal(acquireCalls, 1);
    assert.deepEqual(decideTurns, [1, 3, 4], 'Planner must NEVER be invoked on off-origin Turn 2');
    const driftStep = executeInputs.find((e) => e.turn === 2);
    assert.ok(driftStep, 'Turn 2 must execute deterministic return-to-origin policy denial step');
    assert.equal(driftStep.policyDenied, true);
    assert.equal(driftStep.policyCode, 'CROSS_ORIGIN_DRIFT');
    assert.match(driftStep.instruction, /https:\/\/qa\.army\//);

    const webglStep = executeInputs.find((e) => e.turn === 3);
    assert.equal(webglStep?.runner, 'midscene', 'WebGL screen must route to Midscene specialist');

    assert.ok(compiledInput);
    assert.equal(compiledInput.blockedOriginCount, 1);
    assert.equal(
      compiledInput.visitedRoutes.includes('/confirm'),
      false,
      '/confirm from app.qa.army must NEVER pollute visitedRoutes',
    );
    assert.deepEqual(compiledInput.visitedRoutes.slice().sort(), ['/', '/pricing']);
    assert.equal(
      compiledInput.observedSteps.some((s) => s.observedUrl?.includes('app.qa.army')),
      false,
      'Off-origin steps must NEVER pollute compiled observedSteps',
    );
    assert.equal(res1.ended, 'finished');
    assert.deepEqual(releaseCalls, [{ leaseId: 'exp_lease_1', sessionId: 'exp_sess_1', outcome: 'ok' }]);

    // Verify real Temporal deterministic replay on turn-loop history!
    const turnLoopHistory = await handle1.fetchHistory();
    await Worker.runReplayHistory({ workflowsPath }, turnLoopHistory);

    // --- Case 2: 25-turn continueAsNew rollover WITHOUT tearing down the session ---
    reset();
    mode = 'continue-as-new';
    const handle2 = await client.start(DISCOVERY_RUN_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'wf-discovery-continue-as-new',
      args: [makeDiscoveryInput({ exploreRunId: 'exp_can_28', maxSteps: 28 })],
    });
    const res2 = await handle2.result();

    assert.equal(acquireCalls, 1, 'continueAsNew MUST reuse the live SessionHandle without re-acquiring');
    assert.equal(releaseCalls.length, 1, 'Session MUST NOT be torn down on continueAsNew — released only once at end');
    assert.equal(releaseCalls[0]!.outcome, 'ok');
    assert.equal(executeInputs.length, 28);
    assert.ok(compiledInput);
    assert.equal(compiledInput.turnsCompleted, 28);
    assert.equal(compiledInput.observedSteps.length, 28, 'Pre-continueAsNew observedSteps must survive 25-turn rollover');
    assert.equal(compiledInput.findingsArtifactKey, 'explore/exp_can_28/findings.json');
    assert.equal(compiledInput.visitedRoutes.includes('/page-1'), true, 'Pre-continueAsNew routes must survive rollover');
    assert.equal(compiledInput.visitedRoutes.includes('/page-28'), true, 'Post-continueAsNew routes must be recorded');
    assert.equal(res2.ended, 'step-limit');
    assert.equal(res2.stepsCompleted, 28);

    // Confirm Temporal actually recorded a ContinuedAsNew event on the first execution run!
    const firstExecHandle = client.getHandle('wf-discovery-continue-as-new', handle2.firstExecutionRunId);
    const firstExecHistory = await firstExecHandle.fetchHistory();
    const hasContinuedAsNew = (firstExecHistory.events ?? []).some(
      (ev) =>
        ev.workflowExecutionContinuedAsNewEventAttributes !== undefined &&
        ev.workflowExecutionContinuedAsNewEventAttributes !== null,
    );
    assert.equal(hasContinuedAsNew, true, 'First execution must terminate with WorkflowExecutionContinuedAsNew after 25 turns');

    // --- Case 3: Workflow cancellation invokes nonCancellable releaseExploreSession ---
    reset();
    mode = 'cancel-release';
    const handle3 = await client.start(DISCOVERY_RUN_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'wf-discovery-cancel-release',
      args: [makeDiscoveryInput({ exploreRunId: 'exp_cancel', maxSteps: 5 })],
    });
    await cancelGateReady;
    await handle3.cancel();
    await assert.rejects(() => handle3.result());
    assert.equal(acquireCalls, 1);
    assert.deepEqual(releaseCalls, [{ leaseId: 'exp_lease_1', sessionId: 'exp_sess_1', outcome: 'cancelled' }]);

    // --- Case 4: Legacy pre-patch DiscoveryRunWorkflow history replays cleanly (patched returns false) ---
    const legacyWfPath = join(work, 'legacy-discovery-workflow.mjs');
    const legacyControlQueue = 'qa-army-control-legacy-replay';
    const legacySoldierQueue = 'qa-army-soldier-legacy-replay';
    writeFileSync(
      legacyWfPath,
      `import { CancellationScope, proxyActivities } from '@temporalio/workflow';
const controlActs = proxyActivities({ taskQueue: '${legacyControlQueue}', startToCloseTimeout: '2 minutes' });
const soldierActs = proxyActivities({ taskQueue: '${legacySoldierQueue}', startToCloseTimeout: '20 minutes', retry: { maximumAttempts: 1 } });
export async function DiscoveryRunWorkflow(input) {
  const lease = await soldierActs.acquireExploreSession(input);
  try {
    const result = await soldierActs.executeExploreOrScout({ run: input, lease });
    await controlActs.persistDiscoveryArtifacts({
      exploreRunId: input.exploreRunId,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      result,
    });
    return result;
  } finally {
    await CancellationScope.nonCancellable(async () => {
      await soldierActs.releaseExploreSession({
        exploreRunId: input.exploreRunId,
        workspaceId: input.workspaceId,
        lease,
        outcome: 'ok',
      });
    });
  }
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
    const wLegacyCtrl = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: legacyControlQueue,
      workflowBundle: legacyBundle,
      activities: {
        persistDiscoveryArtifacts: async () => {},
      },
    });
    const wLegacySol = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: legacySoldierQueue,
      activities: {
        acquireExploreSession: async () => ({ leaseId: 'legacy_lease', provider: 'local-chromium', poolId: 'local' }),
        executeExploreOrScout: async () => ({
          ended: 'finished',
          summary: 'legacy ok',
          stepsCompleted: 1,
          findings: [],
          screensPlaced: 1,
          newScreens: 1,
        }),
        releaseExploreSession: async () => {},
      },
    });
    const legacyRunning = [wLegacyCtrl.run(), wLegacySol.run()];
    try {
      const legacyHandle = await client.start(DISCOVERY_RUN_WORKFLOW_TYPE, {
        taskQueue: legacyControlQueue,
        workflowId: 'wf-discovery-legacy-replay',
        args: [makeDiscoveryInput({ exploreRunId: 'exp_legacy' })],
      });
      await legacyHandle.result();
      const realLegacyHistory = await legacyHandle.fetchHistory();
      await Worker.runReplayHistory({ workflowsPath }, realLegacyHistory);
    } finally {
      wLegacyCtrl.shutdown();
      wLegacySol.shutdown();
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
