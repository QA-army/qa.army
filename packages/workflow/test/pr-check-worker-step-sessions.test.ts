// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import type { NativeConnection, Worker } from '@temporalio/worker';
import type { BrowserContext, Page } from '@qa-army/runner/midscene';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import {
  createPrCheckWorker,
  resolveStepLevelExecutionEnabled,
  resolveStickyWorkerId,
} from '../src/pr-check-worker-factory.ts';
import type { RunJob } from '../src/runs/engine.ts';
import { MemoryEvidenceStore } from '../src/runs/evidence.ts';
import type {
  StepAttemptInput,
  StepAttemptSummary,
  StepRunnerPort,
} from '../src/runs/session-handle.ts';
import { SqliteStore } from '../src/store/sqlite.ts';
import type {
  CompileDiscoveryArtifactsInput,
  DecideNextExploreStepInput,
  DiscoveryRunInput,
  ExecuteExploreStepInput,
  ObserveScreenInput,
} from '../src/temporal/discovery-run.ts';
import {
  CONTROL_QUEUE,
  DEVICE_QUEUE,
  MIDSCENE_QUEUE,
  RUNS_QUEUE,
  SOLDIER_QUEUE,
  type ExploreStepDecision,
  type SessionHandle,
} from '../src/temporal/shared.ts';

interface CapturedWorkerDef {
  readonly taskQueue: string;
  readonly activities: Record<string, (...args: unknown[]) => Promise<unknown>>;
  readonly maxConcurrentActivityTaskExecutions?: number;
  shutdownCalled: boolean;
  runResolved: boolean;
}

function tinyPng(): Buffer {
  const chunk = (kind: string, data: Buffer) => {
    const typeAndData = Buffer.concat([Buffer.from(kind), data]);
    let crc = 0xffffffff;
    for (const byte of typeAndData) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const size = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, typeAndData, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(8, 0);
  header.writeUInt32BE(8, 4);
  header[8] = 8;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(9 * 8, 2))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeFakeTemporalHarness() {
  const created: CapturedWorkerDef[] = [];
  let connectionClosed = false;
  const connectTemporal = async (): Promise<NativeConnection> =>
    ({
      close: async () => {
        connectionClosed = true;
      },
    }) as unknown as NativeConnection;

  const createWorker = (async (opts: {
    taskQueue: string;
    activities?: Record<string, (...args: unknown[]) => Promise<unknown>>;
    maxConcurrentActivityTaskExecutions?: number;
  }) => {
    let resolveRun!: () => void;
    const runPromise = new Promise<void>((resolve) => {
      resolveRun = resolve;
    });
    const captured: CapturedWorkerDef = {
      taskQueue: opts.taskQueue,
      activities: opts.activities ?? {},
      ...(opts.maxConcurrentActivityTaskExecutions !== undefined
        ? { maxConcurrentActivityTaskExecutions: opts.maxConcurrentActivityTaskExecutions }
        : {}),
      shutdownCalled: false,
      runResolved: false,
    };
    created.push(captured);
    return {
      shutdown() {
        captured.shutdownCalled = true;
        resolveRun();
      },
      async run() {
        await runPromise;
        captured.runResolved = true;
      },
    } as unknown as Worker;
  }) as unknown as typeof Worker.create;

  return {
    created,
    connectTemporal,
    createWorker,
    isConnectionClosed: () => connectionClosed,
  };
}

function makeFakeSessionManager(workDir: string, evidence: MemoryEvidenceStore, workerId: string) {
  let releasedSessions = 0;
  let pageUrl = 'https://app.example.test/dashboard';
  let pageTitle = 'Dashboard';
  let hasCanvas = true;
  const png = tinyPng();

  const fakePage = {
    isClosed: () => false,
    url: () => pageUrl,
    goto: async (next: string) => {
      pageUrl = next;
    },
    evaluate: async () => ({
      pageTitle,
      hasCanvasOrWebGL: hasCanvas,
      interactiveSummary: 'button:Start Tour | a:Settings',
    }),
    screenshot: async () => png,
    on: () => {},
  } as unknown as Page;

  const fakeContext = {
    pages: () => [fakePage],
    on: () => {},
  } as unknown as BrowserContext;

  let seq = 0;
  const manager = new LocalChromiumSessionManager({
    workDir,
    evidence,
    workerId,
    startLiveFramePublisher: async () => ({ stop: async () => {} }),
    acquireBrowser: async (_root, _ref, launchOptions) => {
      launchOptions?.onContext?.(fakeContext);
      const id = `lease-${++seq}`;
      return {
        id,
        handle: () => ({ cdpEndpoint: `ws://127.0.0.1:4444${seq}/devtools/browser/11111111-1111-1111-1111-11111111111${seq}` }),
        release: async () => {
          releasedSessions += 1;
          return { id, closure: { status: 'verified' as const } };
        },
      };
    },
  });

  return {
    manager,
    setPageState(next: { url?: string; title?: string; canvas?: boolean }) {
      if (next.url !== undefined) pageUrl = next.url;
      if (next.title !== undefined) pageTitle = next.title;
      if (next.canvas !== undefined) hasCanvas = next.canvas;
    },
    getReleasedCount: () => releasedSessions,
  };
}

test('resolveStepLevelExecutionEnabled and resolveStickyWorkerId honor port config and env rollback flag', () => {
  assert.equal(resolveStepLevelExecutionEnabled({}), true);
  assert.equal(resolveStepLevelExecutionEnabled({ QA_ARMY_STEP_LEVEL_EXECUTION: 'off' }), false);
  assert.equal(resolveStepLevelExecutionEnabled({ QA_ARMY_STEP_LEVEL_EXECUTION: '0' }), false);
  assert.equal(resolveStepLevelExecutionEnabled({ QA_ARMY_STEP_LEVEL_EXECUTION: 'false' }), false);
  assert.equal(resolveStepLevelExecutionEnabled({ QA_ARMY_STEP_LEVEL_EXECUTION: 'off' }, { enabled: true }), true);
  assert.equal(resolveStepLevelExecutionEnabled({ QA_ARMY_STEP_LEVEL_EXECUTION: 'on' }, { enabled: false }), false);

  assert.equal(resolveStickyWorkerId({ QA_ARMY_WORKER_ID: 'EC2 Host #42!' }), 'ec2-host-42');
  assert.equal(
    resolveStickyWorkerId({}, { enabled: true, stickyTaskQueue: 'qaarmy-session-pool-arm64-1' }),
    'pool-arm64-1',
  );
  assert.equal(
    resolveStickyWorkerId({}, { enabled: true, workerId: 'Worker_A', stickyTaskQueue: 'qaarmy-session-ignored' }),
    'worker_a',
  );
});

test('createPrCheckWorker wires stepSessions, sibling sticky worker, turn-level discovery activities, and disposes LocalChromiumSessionManager on shutdown', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-worker-wiring-on-'));
  try {
    const store = new SqliteStore(':memory:');
    const evidence = new MemoryEvidenceStore();
    const harness = makeFakeTemporalHarness();
    const { manager, setPageState, getReleasedCount } = makeFakeSessionManager(workDir, evidence, 'host-ec2-1');

    const runnerCalls: Array<{
      runner: 'e2e' | 'midscene';
      stepId: string;
      attempt: number;
      hasSignal: boolean;
      hasOnProgress: boolean;
    }> = [];
    const receivedStepEvents: Array<{ runner: string; stepId: string; attempt: number; eventType: string }> = [];
    const makeStubRunner = (kind: 'e2e' | 'midscene'): StepRunnerPort => ({
      runner: kind,
      async runStep(input: StepAttemptInput, ctx): Promise<StepAttemptSummary> {
        runnerCalls.push({
          runner: kind,
          stepId: input.stepId,
          attempt: input.attempt,
          hasSignal: ctx?.signal instanceof AbortSignal,
          hasOnProgress: typeof ctx?.onProgress === 'function',
        });
        ctx?.onProgress?.(`stub ${kind} progress`);
        await ctx?.onEvent?.({
          schemaVersion: 'run-event.v2',
          eventId: `${input.stepId}:a${input.attempt}:started`,
          runId: input.session.runId,
          attempt: input.attempt,
          elapsedMs: 10,
          replayOffsetMs: 10,
          kind: 'step.state',
          type: 'STARTED',
          phase: 'STARTED',
          outcome: null,
          correlation: { stepId: input.stepId, actionId: null, assertionId: null },
          safePayload: { summary: `stub ${kind} started` },
        });
        return {
          stepId: input.stepId,
          stepOrdinal: input.stepOrdinal,
          attempt: input.attempt,
          runner: kind,
          status: 'PASSED',
          observedUrl: 'https://app.example.test/dashboard',
          durationMs: 120,
          modelCalls: 1,
          replayStartOffsetMs: 10,
          replayEndOffsetMs: 130,
        };
      },
    });

    const plannerCalls: DecideNextExploreStepInput[] = [];
    const discoveryCompletions: unknown[] = [];
    const worker = await createPrCheckWorker({
      hosted: false,
      ports: {
        store,
        evidence,
        users: null,
        stepLevelExecution: {
          enabled: true,
          workerId: 'host-ec2-1',
          stickyTaskQueue: 'qaarmy-session-host-ec2-1',
          explorePlannerModel: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
        },
        decideNextExploreStep: async (input): Promise<ExploreStepDecision> => {
          plannerCalls.push(input);
          return {
            action: 'step',
            runner: input.observation.hasCanvasOrWebGL ? 'midscene' : 'e2e',
            title: 'Inspect canvas widget',
            instruction: 'Click canvas widget',
            targetRoute: '/dashboard',
          };
        },
        onDiscoveryComplete: async (input) => {
          discoveryCompletions.push(input);
        },
        onStepEvent: async (event, meta) => {
          receivedStepEvents.push({
            runner: meta.runner,
            stepId: meta.stepId,
            attempt: meta.attempt,
            eventType: event.type,
          });
          if (meta.runner === 'midscene') {
            throw new Error('simulated live event store blip');
          }
        },
      },
      temporal: { address: '127.0.0.1:7233', namespace: 'default' },
      workDir,
      deviceSlots: 25,
      localSlots: 2,
      env: {
        QA_ARMY_STEP_LEVEL_EXECUTION: 'on',
        QA_ARMY_DB: join(workDir, 'runs.db'),
        QA_ARMY_EVIDENCE_DIR: join(workDir, 'evidence'),
      },
      workerRole: 'all',
      sessionManager: manager,
      stepRunners: {
        e2e: makeStubRunner('e2e'),
        midscene: makeStubRunner('midscene'),
      },
      connectTemporal: harness.connectTemporal,
      createWorker: harness.createWorker,
    });

    assert.match(worker.describe, /step-level = enabled \(qaarmy-session-host-ec2-1\)/);

    const byQueue = new Map(harness.created.map((w) => [w.taskQueue, w]));
    assert.deepEqual(
      [...byQueue.keys()],
      [CONTROL_QUEUE, RUNS_QUEUE, DEVICE_QUEUE, MIDSCENE_QUEUE, SOLDIER_QUEUE, 'qaarmy-session-host-ec2-1'],
    );

    // 1. Verify CONTROL_QUEUE registers Wave 3 planner + artifact compiler and delegates to ports.decideNextExploreStep.
    const controlWorker = byQueue.get(CONTROL_QUEUE)!;
    assert.equal(typeof controlWorker.activities.decideNextExploreStepActivity, 'function');
    assert.equal(typeof controlWorker.activities.compileAndPersistDiscoveryArtifacts, 'function');

    // 2. Verify RUNS_QUEUE, DEVICE_QUEUE, MIDSCENE_QUEUE, SOLDIER_QUEUE, and sticky worker register step-level & turn-loop activities.
    const runsWorker = byQueue.get(RUNS_QUEUE)!;
    const deviceWorker = byQueue.get(DEVICE_QUEUE)!;
    const midsceneWorker = byQueue.get(MIDSCENE_QUEUE)!;
    const soldierWorker = byQueue.get(SOLDIER_QUEUE)!;
    const stickyWorker = byQueue.get('qaarmy-session-host-ec2-1')!;
    assert.equal(typeof runsWorker.activities.sweepSessionActivity, 'function', 'RUNS_QUEUE must register sweepSessionActivity for crash-recovery sweeps');
    assert.equal(deviceWorker.maxConcurrentActivityTaskExecutions, 25);
    assert.equal(stickyWorker.maxConcurrentActivityTaskExecutions, 2, 'sticky worker concurrency must be capped at localSlots (not deviceSlots=25)');
    assert.equal(typeof deviceWorker.activities.acquireSessionActivity, 'function');
    assert.equal(typeof deviceWorker.activities.runStepActivity, 'function');
    assert.equal(typeof deviceWorker.activities.finalizeSessionActivity, 'function');
    assert.equal(typeof deviceWorker.activities.sweepSessionActivity, 'function');
    assert.equal(typeof midsceneWorker.activities.runStepActivity, 'function');
    assert.equal(typeof midsceneWorker.activities.executeExploreStepActivity, 'function');
    assert.equal(typeof soldierWorker.activities.acquireExploreSessionHandle, 'function');
    assert.equal(typeof stickyWorker.activities.runStepActivity, 'function');
    assert.equal(typeof stickyWorker.activities.observeScreenActivity, 'function');
    assert.equal(typeof stickyWorker.activities.executeExploreStepActivity, 'function');
    assert.equal(typeof stickyWorker.activities.finalizeSessionActivity, 'function');
    assert.equal(typeof stickyWorker.activities.releaseExploreSession, 'function');

    // 3. Exercise Wave 2 step-session acquire -> e2e Attempt 1 -> Midscene Attempt 2 -> finalize.
    const job: RunJob = {
      runId: 'run-77777777-7777-7777-7777-777777777777',
      teamId: 'team-88888888-8888-8888-8888-888888888888',
      projectId: 'prj-99999999-9999-9999-9999-999999999999',
      testId: 'tst-11111111-1111-1111-1111-111111111111',
      testTitle: 'Step session wiring test',
      steps: [{ type: 'act', title: 'Click carousel' }],
      platform: 'web',
      deviceModel: null,
      executionMode: 'fast',
      targetUrl: 'https://app.example.test/',
      viewport: { width: 1440, height: 900 },
    };

    const acquired = (await deviceWorker.activities.acquireSessionActivity!({
      teamId: job.teamId,
      runId: job.runId,
      job,
      lane: 'real',
      attempt: 1,
      userRef: null,
    })) as SessionHandle;
    assert.equal(acquired.stickyTaskQueue, 'qaarmy-session-host-ec2-1');
    assert.match(acquired.endpointRef, /^local-chromium:/);
    assert.equal(manager.activeSessionCount(), 1);

    await stickyWorker.activities.runStepActivity!({
      session: acquired,
      job,
      stepOrdinal: 1,
      stepId: 'stp_01',
      step: job.steps[0]!,
      attempt: 1,
      runner: 'e2e',
      userRef: null,
    });
    await stickyWorker.activities.runStepActivity!({
      session: acquired,
      job,
      stepOrdinal: 1,
      stepId: 'stp_01',
      step: job.steps[0]!,
      attempt: 2,
      runner: 'midscene',
      userRef: null,
    });
    assert.deepEqual(runnerCalls, [
      { runner: 'e2e', stepId: 'stp_01', attempt: 1, hasSignal: true, hasOnProgress: true },
      { runner: 'midscene', stepId: 'stp_01', attempt: 2, hasSignal: true, hasOnProgress: true },
    ]);
    assert.deepEqual(receivedStepEvents, [
      { runner: 'e2e', stepId: 'stp_01', attempt: 1, eventType: 'STARTED' },
      { runner: 'midscene', stepId: 'stp_01', attempt: 2, eventType: 'STARTED' },
    ]);

    // 4. Exercise Wave 3 Discovery turn loop activities: acquire -> observe -> decide -> execute -> compile.
    const discoveryInput: DiscoveryRunInput = {
      exploreRunId: 'exp-11111111-1111-1111-1111-111111111111',
      workspaceId: job.teamId,
      projectId: job.projectId,
      targetUrl: 'https://app.example.test',
      surface: 'web',
      goal: 'Explore dashboard',
      mode: 'read-only',
      maxSteps: 5,
      timeoutMs: 60_000,
    };
    const exploreSession = (await soldierWorker.activities.acquireExploreSessionHandle!(discoveryInput)) as SessionHandle;
    assert.equal(manager.activeSessionCount(), 2);

    setPageState({ url: 'https://app.example.test/dashboard', title: 'Dashboard', canvas: true });
    const obs = (await stickyWorker.activities.observeScreenActivity!({
      exploreRunId: discoveryInput.exploreRunId,
      workspaceId: discoveryInput.workspaceId,
      projectId: discoveryInput.projectId,
      session: exploreSession,
      turn: 1,
      targetOrigin: 'https://app.example.test',
    } satisfies ObserveScreenInput)) as { sameOrigin: boolean; hasCanvasOrWebGL?: boolean; routePath: string };
    assert.equal(obs.sameOrigin, true);
    assert.equal(obs.hasCanvasOrWebGL, true);
    assert.equal(obs.routePath, '/dashboard');

    const decision = (await controlWorker.activities.decideNextExploreStepActivity!({
      run: discoveryInput,
      session: exploreSession,
      observation: obs as never,
      visitedRoutes: ['/dashboard'],
      turnsCompleted: 0,
      blockedOriginCount: 0,
    } satisfies DecideNextExploreStepInput)) as ExploreStepDecision;
    assert.equal(plannerCalls.length, 1);
    assert.equal(decision.runner, 'midscene');

    const turnResult = (await stickyWorker.activities.executeExploreStepActivity!({
      run: discoveryInput,
      session: exploreSession,
      turn: 1,
      stepId: 'explore-turn-1',
      runner: 'midscene',
      title: 'Inspect canvas widget',
      instruction: 'Click canvas widget',
      targetRoute: '/dashboard',
    } satisfies ExecuteExploreStepInput)) as { status: string; runner: string; sameOrigin: boolean };
    assert.equal(turnResult.status, 'PASSED');
    assert.equal(turnResult.runner, 'midscene');
    assert.equal(turnResult.sameOrigin, true);
    const exploreRunnerCall = runnerCalls.at(-1);
    assert.equal(exploreRunnerCall?.stepId, 'explore-turn-1');
    assert.equal(exploreRunnerCall?.hasSignal, true, 'executeExploreStepActivity must pass cancellationSignal to StepRunnerPort');
    assert.equal(exploreRunnerCall?.hasOnProgress, true, 'executeExploreStepActivity must pass onProgress heartbeat hook to StepRunnerPort');

    // 4b. Verify localSlots=2 cap prevents OOM by spilling burst runs cleanly to fallback pools.
    assert.equal(manager.activeSessionCount(), 2);
    await assert.rejects(
      () =>
        deviceWorker.activities.acquireSessionActivity!({
          teamId: job.teamId,
          runId: 'run-burst-3',
          job: { ...job, runId: 'run-burst-3' },
          lane: 'real',
          attempt: 1,
          userRef: null,
        }),
      (err: unknown) => {
        const details = (err as { details?: Array<{ code?: string }> }).details;
        return details?.[0]?.code === 'STEP_SESSION_UNAVAILABLE';
      },
      '3rd concurrent acquireSessionActivity beyond localSlots=2 must reject with STEP_SESSION_UNAVAILABLE to spill cleanly to ODR',
    );
    await assert.rejects(
      () =>
        soldierWorker.activities.acquireExploreSessionHandle!({
          ...discoveryInput,
          exploreRunId: 'exp-burst-3',
        }),
      (err: unknown) => {
        const details = (err as { details?: Array<{ code?: string }> }).details;
        return details?.[0]?.code === 'DISCOVERY_TURN_LOOP_UNAVAILABLE';
      },
      '3rd concurrent acquireExploreSessionHandle beyond localSlots=2 must reject with DISCOVERY_TURN_LOOP_UNAVAILABLE',
    );

    const compiled = (await controlWorker.activities.compileAndPersistDiscoveryArtifacts!({
      exploreRunId: discoveryInput.exploreRunId,
      workspaceId: discoveryInput.workspaceId,
      projectId: discoveryInput.projectId,
      targetUrl: discoveryInput.targetUrl,
      session: exploreSession,
      ended: 'finished',
      turnsCompleted: 1,
      visitedRoutes: ['/dashboard'],
      blockedOriginCount: 0,
      observedSteps: [
        {
          title: 'Inspect canvas widget',
          instruction: 'Click canvas widget',
          status: 'PASSED',
          observedUrl: 'https://app.example.test/dashboard',
        },
      ],
    } satisfies CompileDiscoveryArtifactsInput)) as { visitedRoutes?: readonly string[] };
    assert.deepEqual(compiled.visitedRoutes, ['/dashboard']);
    assert.equal(discoveryCompletions.length, 1);

    // 5. Leave BOTH sessions open and verify worker shutdown cleanly disposes LocalChromiumSessionManager!
    assert.equal(manager.activeSessionCount(), 2);
    const runPromise = worker.run();
    worker.shutdown();
    await runPromise;

    assert.equal(manager.activeSessionCount(), 0, 'all active LocalChromiumSessionManager sessions must be disposed on shutdown');
    assert.equal(getReleasedCount(), 2, 'ODR release must run for every active session on shutdown');
    assert.equal(harness.isConnectionClosed(), true);
    assert.ok(harness.created.every((w) => w.shutdownCalled && w.runResolved));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('createPrCheckWorker falls back cleanly to monolithic queues with no sticky worker when step-level execution is off', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-worker-wiring-off-'));
  try {
    const store = new SqliteStore(':memory:');
    const evidence = new MemoryEvidenceStore();
    const harness = makeFakeTemporalHarness();

    const worker = await createPrCheckWorker({
      hosted: false,
      ports: {
        store,
        evidence,
        users: null,
        stepLevelExecution: { enabled: false, workerId: 'host-off-1' },
      },
      temporal: { address: '127.0.0.1:7233', namespace: 'default' },
      workDir,
      env: {
        QA_ARMY_STEP_LEVEL_EXECUTION: 'off',
        QA_ARMY_DB: join(workDir, 'runs.db'),
        QA_ARMY_EVIDENCE_DIR: join(workDir, 'evidence'),
      },
      workerRole: 'all',
      connectTemporal: harness.connectTemporal,
      createWorker: harness.createWorker,
    });

    assert.match(worker.describe, /step-level = off/);

    const byQueue = new Map(harness.created.map((w) => [w.taskQueue, w]));
    assert.deepEqual(
      [...byQueue.keys()],
      [CONTROL_QUEUE, RUNS_QUEUE, DEVICE_QUEUE, MIDSCENE_QUEUE, SOLDIER_QUEUE],
      'must NOT spawn sticky session worker when step-level execution is off',
    );

    assert.equal(byQueue.get(CONTROL_QUEUE)!.activities.decideNextExploreStepActivity, undefined);
    assert.equal(byQueue.get(CONTROL_QUEUE)!.activities.compileAndPersistDiscoveryArtifacts, undefined);
    assert.equal(byQueue.get(RUNS_QUEUE)!.activities.sweepSessionActivity, undefined);
    assert.equal(byQueue.get(DEVICE_QUEUE)!.activities.acquireSessionActivity, undefined);
    assert.equal(byQueue.get(DEVICE_QUEUE)!.activities.runStepActivity, undefined);
    assert.equal(byQueue.get(MIDSCENE_QUEUE)!.activities.runStepActivity, undefined);
    assert.equal(byQueue.get(SOLDIER_QUEUE)!.activities.acquireExploreSessionHandle, undefined);
    assert.equal(typeof byQueue.get(DEVICE_QUEUE)!.activities.runFlow, 'function');
    assert.equal(typeof byQueue.get(MIDSCENE_QUEUE)!.activities.runFlow, 'function');
    assert.equal(typeof byQueue.get(SOLDIER_QUEUE)!.activities.acquireExploreSession, 'function');
    assert.equal(typeof byQueue.get(SOLDIER_QUEUE)!.activities.executeExploreOrScout, 'function');

    const runPromise = worker.run();
    worker.shutdown();
    await runPromise;
    assert.equal(harness.isConnectionClosed(), true);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
