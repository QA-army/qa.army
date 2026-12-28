// SPDX-License-Identifier: MIT
// Wave 0 regression tests for @qa-army/workflow covering M2b security, concurrency, and Temporal fixes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ApplicationFailure } from '@temporalio/common';
import { Connection, WorkflowClient } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import type { BrowserContext, Page } from '@qa-army/runner/midscene';
import { formatLiveSubstepLine } from '../e2e/web/lib/live-substeps-reporter.ts';
import { HybridBrowserFarm } from '../src/devices/hybrid-browser/farm.ts';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import { createLocalFixCloud, LocalFixWallet, LocalGitPublisher } from '../src/fix/local-fix-cloud.ts';
import { createPrCheckWorker } from '../src/pr-check-worker-factory.ts';
import { compileExploreTests } from '../src/runs/e2e/compile-explore-tests.ts';
import { keepE2eEvidence } from '../src/runs/e2e/evidence.ts';
import { createExploreActivities } from '../src/runs/e2e/explore-engine.ts';
import { E2eStepRunner } from '../src/runs/e2e/step-runner.ts';
import type { Engine, RunJob } from '../src/runs/engine.ts';
import { MemoryEvidenceStore } from '../src/runs/evidence.ts';
import { SqliteStore } from '../src/store/sqlite.ts';
import { createActivities } from '../src/temporal/activities.ts';
import {
  CONTROL_QUEUE,
  DEVICE_QUEUE,
  ENGINE_FAILURE,
  GROUP_BATCH_WORKFLOW_TYPE,
  RUNS_QUEUE,
  sessionStickyQueue,
  type SessionHandle,
  type StepAttemptInput,
  type StepAttemptSummary,
  WORKFLOW_TYPE,
} from '../src/temporal/shared.ts';
import { analyzeStepOverlapDeterministic, synthesizeCombinedStepsDeterministic } from '../src/temporal/step-combination.ts';
import { cancelFixSignal, DRAFT_FIX_PR_WORKFLOW } from '../src/temporal/verified-fix.ts';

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

test('c179-B9: live-substeps-reporter scrubs QAARMY_CDP_ENDPOINT from step and explore events', () => {
  const cdp = 'wss://cloud.browser.example/cdp?token=CDP_SECRET_TOKEN_999';
  const stepLine = formatLiveSubstepLine(
    {
      seq: 1,
      at: '2026-12-28T00:00:00.000Z',
      type: 'step',
      progress: {
        phase: 'event',
        api: 'agent.act',
        identity: { attemptId: 'att_1', attemptIndex: 1, stepId: 'stp_1', stepIndex: 1 },
        event: {
          kind: 'engine',
          startedAt: '2026-12-28T00:00:00.000Z',
          durationMs: 12,
          status: 'passed',
          detail: `Connected to ${cdp} for action`,
          reasoning: `Using endpoint ${cdp}`,
        },
      },
    },
    { QAARMY_CDP_ENDPOINT: cdp },
  );
  assert.ok(stepLine);
  assert.doesNotMatch(stepLine, /CDP_SECRET_TOKEN_999/);
  assert.match(stepLine, /•••/);

  const exploreLine = formatLiveSubstepLine(
    {
      seq: 2,
      at: '2026-12-28T00:00:01.000Z',
      type: 'explore',
      progress: {
        phase: 'finding',
        finding: {
          id: 'f1',
          kind: 'issue',
          severity: 2,
          title: `Socket error on ${cdp}`,
        },
      },
    },
    { QAARMY_CDP_ENDPOINT: cdp },
  );
  assert.ok(exploreLine);
  assert.doesNotMatch(exploreLine, /CDP_SECRET_TOKEN_999/);
});

test('c182-B2: LocalChromiumSessionManager scrubs disposableInbox and Test Account credentials from console/pageerror logs', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-c182-b2-'));
  try {
    const evidence = new MemoryEvidenceStore();
    const pageEmitter = new EventEmitter();
    const fakePage = Object.assign(pageEmitter, {
      isClosed: () => false,
      url: () => 'https://app.example.test/login',
    }) as unknown as Page;
    const fakeContext = {
      pages: () => [fakePage],
      on: () => {},
    } as unknown as BrowserContext;

    const manager = new LocalChromiumSessionManager({
      workDir,
      evidence,
      workerId: 'c182-b2',
      startLiveFramePublisher: async () => ({ stop: async () => {} }),
      acquireBrowser: async (_root, _ref, opts) => {
        opts?.onContext?.(fakeContext);
        return {
          id: 'lease_c182_b2',
          handle: () => ({ cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc' }),
          release: async () => ({ closure: { status: 'verified' } }),
        } as never;
      },
    });

    const job = {
      runId: '11111111-1111-1111-1111-111111111111',
      teamId: '22222222-2222-2222-2222-222222222222',
      projectId: 'prj_c182',
      testId: 'tst_c182',
      testTitle: 'Signup scrub',
      steps: [],
      platform: 'web',
      deviceModel: null,
      executionMode: 'fast',
      targetUrl: 'https://app.example.test/',
      disposableInbox: {
        address: 'attempt42@inbox.qa.army',
        accountId: 'acc_1',
        domain: 'inbox.qa.army',
        attemptBound: true,
      },
    } as unknown as RunJob;

    const handle = await manager.openSession({
      job,
      user: {
        email: 'alice.tester@example.org',
        password: 'UltraSecretPassword!99',
        otp: '847291',
      },
    });

    pageEmitter.emit('console', {
      type: () => 'log',
      text: () => 'Logging in attempt42@inbox.qa.army and alice.tester@example.org with UltraSecretPassword!99 and otp 847291',
      location: () => ({ url: 'https://app.example.test/login' }),
    });
    pageEmitter.emit('pageerror', new Error('Failed for UltraSecretPassword!99 / attempt42@inbox.qa.army'));

    await manager.finalizeSession(handle);
    const consoleFile = await evidence.get('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111', 'console.ndjson');
    assert.ok(consoleFile);
    const text = new TextDecoder().decode(consoleFile.bytes);
    assert.doesNotMatch(text, /attempt42@inbox\.qa\.army/);
    assert.doesNotMatch(text, /alice\.tester@example\.org/);
    assert.doesNotMatch(text, /UltraSecretPassword!99/);
    assert.doesNotMatch(text, /847291/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('c183-B6: LocalChromiumSessionManager and HybridBrowserFarm share one unified local-Chromium concurrency budget', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-c183-b6-'));
  try {
    const store = new SqliteStore(':memory:');
    const evidence = new MemoryEvidenceStore();
    const fakePage = { isClosed: () => false, url: () => 'https://app.example.test/', on: () => {} } as unknown as Page;
    const fakeContext = { pages: () => [fakePage], on: () => {} } as unknown as BrowserContext;
    let leaseSeq = 0;
    const manager = new LocalChromiumSessionManager({
      workDir,
      evidence,
      workerId: 'c183-b6',
      startLiveFramePublisher: async () => ({ stop: async () => {} }),
      acquireBrowser: async (_root, _ref, opts) => {
        opts?.onContext?.(fakeContext);
        const id = `lease_shared_${++leaseSeq}`;
        return {
          id,
          handle: () => ({ cdpEndpoint: `ws://127.0.0.1:933${leaseSeq}/devtools/browser/abc` }),
          release: async () => ({ closure: { status: 'verified' } }),
        } as never;
      },
    });
    const farm = new HybridBrowserFarm({
      projectDir: join(workDir, 'e2e'),
      evidence,
      workDir,
      localSlots: 2,
      odrRemoteSlots: 5,
      spilloverEnabled: true,
      providerPools: [{ id: 'st', providerId: 'steel', maxConcurrent: 5, priority: 1, credentials: { apiKey: 'k' } }],
    });
    assert.equal(farm.localCapacity, 2);

    const created: Array<{ taskQueue: string; activities: Record<string, (...a: unknown[]) => Promise<unknown>> }> = [];
    await createPrCheckWorker({
      hosted: false,
      ports: { store, evidence, users: null, stepLevelExecution: { enabled: true, workerId: 'c183-b6' } },
      temporal: { address: '127.0.0.1:7233', namespace: 'default' },
      workDir,
      deviceSlots: 10,
      localSlots: 2,
      farm,
      sessionManager: manager,
      env: {
        QA_ARMY_STEP_LEVEL_EXECUTION: 'on',
        QA_ARMY_DB: join(workDir, 'runs.db'),
        QA_ARMY_EVIDENCE_DIR: join(workDir, 'evidence'),
      },
      connectTemporal: async () => ({ close: async () => {} }) as never,
      createWorker: (async (opts: { taskQueue: string; activities?: Record<string, (...a: unknown[]) => Promise<unknown>> }) => {
        created.push({ taskQueue: opts.taskQueue, activities: opts.activities ?? {} });
        return { shutdown() {}, async run() {} } as never;
      }) as never,
    });

    const deviceWorker = created.find((w) => w.taskQueue === DEVICE_QUEUE)!;
    const job = {
      runId: 'run_budget_1',
      teamId: 'wsp_budget',
      projectId: 'prj_budget',
      testId: 'tst_budget',
      testTitle: 'Budget check',
      steps: [{ type: 'act', title: 'Open /' }],
      platform: 'web',
      deviceModel: null,
      executionMode: 'fast',
      targetUrl: 'https://app.example.test/',
    } as unknown as RunJob;

    const s1 = (await deviceWorker.activities.acquireSessionActivity!({
      teamId: job.teamId,
      runId: 'run_budget_1',
      job: { ...job, runId: 'run_budget_1' },
      lane: 'real',
      attempt: 1,
      userRef: null,
    })) as SessionHandle;

    // 1 step session active -> farm can still take 1 local slot, then 2nd farm attempt must spill (false).
    assert.equal(farm.tryAcquireLocal('mono_run_1'), true);
    assert.equal(farm.tryAcquireLocal('mono_run_2'), false, 'HybridBrowserFarm must see step-level session occupancy and spill to ODR');
    assert.equal((await farm.stats()).localActive, 2);

    // Total active = 1 (step) + 1 (farm) = 2 == localCapacity -> step-level acquire must refuse so it spills cleanly!
    await assert.rejects(
      () =>
        deviceWorker.activities.acquireSessionActivity!({
          teamId: job.teamId,
          runId: 'run_budget_2',
          job: { ...job, runId: 'run_budget_2' },
          lane: 'real',
          attempt: 1,
          userRef: null,
        }),
      (err: unknown) => (err as { details?: Array<{ code?: string }> }).details?.[0]?.code === 'STEP_SESSION_UNAVAILABLE',
    );

    await farm.sweep('mono_run_1');
    await manager.finalizeSession(s1);
    assert.equal((await farm.stats()).localActive, 0);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('c184-B3: compileExploreTests filters out FAILED and BLOCKED observedSteps before compiling Saved Tests and appMap routes', () => {
  const compiled = compileExploreTests({
    targetUrl: 'https://app.example.test/',
    updatedAt: '2026-12-28T00:00:00.000Z',
    result: {
      ended: 'finished',
      summary: 'Explored routes',
      stepsCompleted: 3,
      screensPlaced: 3,
      newScreens: 0,
      observedSteps: [
        { title: 'Check home', instruction: 'Open /', status: 'PASSED', summary: 'Home ok', observedUrl: 'https://app.example.test/' },
        { title: 'Open broken billing', instruction: 'Click Billing', status: 'FAILED', summary: 'Server returned 500 Internal Server Error', observedUrl: 'https://app.example.test/billing' },
        { title: 'Blocked admin modal', instruction: 'Click Admin', status: 'BLOCKED', summary: 'Not actionable', observedUrl: 'https://app.example.test/admin' },
      ],
      findings: [],
    },
  });

  assert.equal(compiled.tests.length, 1);
  assert.equal(compiled.tests[0]!.startRoute, '/');
  assert.deepEqual(compiled.appMap.routes, ['/']);
  assert.deepEqual(compiled.appMap.verifiedFlows, ['Check home']);
});

test('c197-B4: keepE2eEvidence scrubs step.label, step.error, and report.json of secrets and Authorization headers', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-c197-b4-'));
  try {
    const outDir = join(workDir, 'out');
    const reportDir = join(outDir, 'results');
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(
      join(outDir, 'report.json'),
      JSON.stringify({
        run: {
          runner: { name: 'e2e', version: '0.26.1' },
          note: 'Authorization: Bearer SecretBearer999 user=alice@example.com pw=SuperSecretPassword123! otp=654321 inbox=try1@inbox.qa.army',
        },
      }),
    );

    const evidence = new MemoryEvidenceStore();
    const job = {
      runId: '33333333-3333-3333-3333-333333333333',
      teamId: '44444444-4444-4444-4444-444444444444',
      projectId: 'prj_c197',
      testId: 'tst_c197',
      testTitle: 'Scrub step labels',
      steps: [],
      platform: 'web',
      deviceModel: null,
      executionMode: 'fast',
      targetUrl: 'https://app.example.test/',
      disposableInbox: { address: 'try1@inbox.qa.army', accountId: 'a1', domain: 'inbox.qa.army', attemptBound: true },
    } as unknown as RunJob;

    const secrets = ['SuperSecretPassword123!', '654321', 'alice@example.com', 'try1@inbox.qa.army'];
    const stored = await keepE2eEvidence(evidence, job, {
      reportDir,
      flow: 'test',
      reportFile: join(outDir, 'report.json'),
      secrets,
      steps: [
        {
          kind: 'agent',
          api: 'agent.act',
          label: 'Login as alice@example.com with SuperSecretPassword123! and Bearer SecretBearer999',
          status: 'failed',
          error: 'Failed OTP 654321 for try1@inbox.qa.army',
          startedAt: '2026-12-28T00:00:00.000Z',
          durationMs: 100,
          screenshots: [],
          activities: [],
        },
      ],
    });

    assert.doesNotMatch(stored[0]!.title, /SuperSecretPassword123!|alice@example\.com|SecretBearer999/);
    assert.doesNotMatch(stored[0]!.summary, /654321|try1@inbox\.qa\.army/);
    const reportObj = await evidence.get('44444444-4444-4444-4444-444444444444', '33333333-3333-3333-3333-333333333333', 'report.json');
    assert.ok(reportObj);
    const reportText = new TextDecoder().decode(reportObj.bytes);
    assert.doesNotMatch(reportText, /SecretBearer999|SuperSecretPassword123!|654321|alice@example\.com|try1@inbox\.qa\.army/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('NB-0595/c185-B4: executeExploreOrScout scrubs report.json and ai-trace.json before evidence.put', async () => {
  const work = mkdtempSync(join(tmpdir(), 'qa-c185-b4-'));
  try {
    const e2eRoot = join(work, 'e2e-root');
    const exploreRunId = '55555555-5555-5555-5555-555555555555';
    const workspaceId = '66666666-6666-6666-6666-666666666666';
    const outDir = join(e2eRoot, 'e2e', 'mobile', '.e2e', 'qaarmy', exploreRunId);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(
      join(outDir, 'report.json'),
      JSON.stringify({
        run: {
          explore: {
            goal: 'Explore',
            ended: 'finished',
            summary: 'Logged in as bob.secret@example.com with PassSecret!88 and Authorization: Bearer Tok999',
            steps: [],
            findings: [],
          },
        },
      }),
    );
    writeFileSync(
      join(outDir, 'ai-trace.json'),
      JSON.stringify({
        turns: [{ input: JSON.stringify({ email: 'bob.secret@example.com', otp: ['9', '1', '8', '2', '7', '3'] }) }],
      }),
    );

    const evidence = new MemoryEvidenceStore();
    const activities = createExploreActivities({
      e2eRoot,
      workDir: join(work, 'work'),
      evidence,
      env: {
        QAARMY_USER_PASSWORD: 'PassSecret!88',
        QAARMY_USER_OTP: '918273',
        QAARMY_USER_EMAIL: 'bob.secret@example.com',
      },
      spawn: async () => 0,
    });

    await activities.executeExploreOrScout({
      run: {
        exploreRunId,
        workspaceId,
        projectId: 'prj_1',
        targetUrl: 'https://preview.example.test',
        surface: 'web',
        goal: 'Explore',
        mode: 'read-only',
        maxSteps: 3,
        timeoutMs: 30_000,
      },
      lease: { leaseId: 'local:1', provider: 'local', poolId: 'local' },
    });

    const reportText = new TextDecoder().decode((await evidence.get(workspaceId, exploreRunId, 'report.json'))!.bytes);
    const traceText = new TextDecoder().decode((await evidence.get(workspaceId, exploreRunId, 'ai-trace.json'))!.bytes);
    assert.doesNotMatch(reportText, /bob\.secret@example\.com|PassSecret!88|Tok999/);
    assert.doesNotMatch(traceText, /bob\.secret@example\.com/);
    assert.doesNotMatch(traceText, /"9","1","8","2","7","3"/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('c186-B1/B2 & NB-0560: E2eStepRunner persistent server uses injected spawn and scrubs stderrTail and live substep progress', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-c186-'));
  try {
    const e2eRoot = join(workDir, 'e2e-root');
    mkdirSync(join(e2eRoot, 'e2e', 'web'), { recursive: true });
    const evidence = new MemoryEvidenceStore();
    const spawnCalls: Array<{ cmd: string; logFile: string }> = [];
    const cdpSecret = 'wss://cdp.example.test/devtools/browser/1?token=CDP_SECRET_XYZ';

    const runner = new E2eStepRunner({
      e2eRoot,
      workDir,
      endpointResolver: { async resolveEndpoint() { return { cdpEndpoint: cdpSecret }; } },
      evidence,
      persistentServer: true,
      user: async () => ({ email: 'secret.user@example.com', password: 'SecretPassword!77', otp: '112233' }),
      spawn: async (cmd, _args, opts) => {
        spawnCalls.push({ cmd, logFile: opts.logFile });
        opts.onLine?.(`Boot failed connecting to ${cdpSecret} for secret.user@example.com with SecretPassword!77`);
        return 1;
      },
    });

    await assert.rejects(
      () =>
        runner.runStep({
          session: {
            sessionId: 'ses_c186',
            leaseId: 'lease_c186',
            runId: 'run_c186',
            teamId: 'wsp_c186',
            lane: 'real',
            stickyTaskQueue: 'qaarmy-session-w1',
            endpointRef: 'local-chromium:lease_c186',
            provider: 'local-chromium',
            device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'browser' },
            viewport: { width: 1280, height: 720 },
            recordingStartEpochMs: Date.now(),
            targetOrigin: 'https://example.test',
          },
          job: {
            runId: 'run_c186',
            teamId: 'wsp_c186',
            projectId: 'prj_c186',
            testId: 'tst_c186',
            testTitle: 'Persistent error scrub',
            steps: [{ type: 'login', title: 'Login' }],
            platform: 'web',
            deviceModel: null,
            executionMode: 'fast',
            targetUrl: 'https://example.test/',
          },
          step: { type: 'login', title: 'Login' },
          stepId: 'stp_1',
          stepOrdinal: 1,
          attempt: 1,
          runner: 'e2e',
          userRef: 'usr_1',
        }),
      (err: Error) => {
        assert.match(err.message, /E2E_STEP_SERVER_EXITED|exited before ready/);
        assert.doesNotMatch(err.message, /CDP_SECRET_XYZ/);
        assert.doesNotMatch(err.message, /SecretPassword!77/);
        assert.doesNotMatch(err.message, /secret\.user@example\.com/);
        return true;
      },
    );
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0]!.cmd, 'npx');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('NB-0583: mergeAttemptStepHandoff never downgrades ENTIRE_ATTEMPT_NO_VIDEO via weaker resolution capturePolicy', async () => {
  const store = new SqliteStore(':memory:');
  const observedCapturePolicies: Array<string | undefined> = [];
  const fakeEngine: Engine = {
    name: 'fake',
    async execute(job) {
      observedCapturePolicies.push(job.capturePolicy);
      return {
        output: { featureName: job.testTitle, result: 'PASS', description: 'ok', screenshots: [], issues: [] },
        stepResults: [],
      };
    },
  };
  const activities = createActivities({
    store,
    engines: { real: fakeEngine },
  });

  const job: RunJob = {
    runId: 'run_nb0583',
    teamId: 'wsp_nb0583',
    projectId: 'prj_nb0583',
    testId: 'tst_nb0583',
    testTitle: 'Verify link privacy',
    steps: [{ type: 'verify_link', title: 'Open magic link' }],
    platform: 'web',
    deviceModel: null,
    executionMode: 'fast',
    targetUrl: 'https://example.test/',
    capturePolicy: 'ENTIRE_ATTEMPT_NO_VIDEO',
  };

  let acquiredJob: RunJob | undefined;
  const sessionActs = createActivities({
    store,
    engines: { real: fakeEngine },
    stepSessions: {
      async acquire(input) {
        acquiredJob = input.job;
        return {
          sessionId: 'ses_nb0583',
          leaseId: 'lease_nb0583',
          runId: job.runId,
          teamId: job.teamId,
          lane: 'real',
          stickyTaskQueue: 'qaarmy-session-1',
          endpointRef: 'local-chromium:lease_nb0583',
          provider: 'local-chromium',
          device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'browser' },
          viewport: { width: 1440, height: 900 },
          recordingStartEpochMs: Date.now(),
          targetOrigin: 'https://example.test',
        };
      },
      async runStep() { throw new Error('unused'); },
      async finalize() { throw new Error('unused'); },
    },
  });

  await sessionActs.acquireSessionActivity({
    teamId: job.teamId,
    runId: job.runId,
    job,
    lane: 'real',
    attempt: 1,
    userRef: null,
    stepHandoff: {
      mode: 'REUSED_EXISTING_STATE',
      capturePolicy: 'STANDARD',
      authContinuation: {
        strategy: 'REUSE_SESSION_IF_SIGNED_IN',
        requiredOrigin: 'https://example.test',
        skipPrefixStepOrdinals: [1],
        capturePolicy: 'SANITIZED_FULL_CHROME',
      },
    },
  });

  assert.equal(acquiredJob?.capturePolicy, 'ENTIRE_ATTEMPT_NO_VIDEO');
  assert.equal(activities.planRun !== undefined, true);
});

test('c191-B9: step-combination sets handoffMappingDraft.authContinuation.skipPrefixStepOrdinals from consumer Test ordinals', () => {
  const workspaceId = `wsp_${'1'.repeat(32)}`;
  const projectId = `prj_${'2'.repeat(32)}`;
  const sourceTest = {
    testId: `tst_${'a'.repeat(32)}`,
    name: 'Source signup',
    version: 1,
    workspaceId,
    projectId,
    requiredAccountRole: 'owner',
    steps: [
      { id: 's1', position: 0, type: 'SIGNUP', instruction: 'Open signup', enabled: true, testAccountId: 'tac_1' },
      { id: 's2', position: 1, type: 'VERIFY_OTP', instruction: 'Enter email OTP', enabled: true, testAccountId: 'tac_1' },
      { id: 's3', position: 2, type: 'VERIFY_LINK', instruction: 'Confirm signup link', enabled: true, testAccountId: 'tac_1' },
      { id: 's4', position: 3, type: 'LOGIN', instruction: 'Sign in with credentials', enabled: true, testAccountId: 'tac_1' },
    ],
  };
  const consumerTest = {
    testId: `tst_${'b'.repeat(32)}`,
    name: 'Consumer settings',
    version: 2,
    workspaceId,
    projectId,
    requiredAccountRole: 'owner',
    steps: [
      { id: 'c1', position: 0, type: 'LOGIN', instruction: 'Login', enabled: true, testAccountId: 'tac_1' },
      { id: 'c2', position: 1, type: 'VERIFY_OTP', instruction: 'Enter login OTP', enabled: true, testAccountId: 'tac_1' },
      { id: 'c3', position: 2, type: 'ACT', instruction: 'Open settings', enabled: true, testAccountId: null },
      { id: 'c4', position: 3, type: 'ACT', instruction: 'Save profile', enabled: true, testAccountId: null },
      { id: 'c5', position: 4, type: 'ASSERT', instruction: 'Verify saved', enabled: true, testAccountId: null },
    ],
  };

  const request = {
    workspaceId,
    projectId,
    targetUrl: 'https://app.example.test',
    testIds: [sourceTest.testId, consumerTest.testId],
    tests: [sourceTest, consumerTest],
  };
  const analysis = analyzeStepOverlapDeterministic(request);
  const synthesis = synthesizeCombinedStepsDeterministic({ request, analysis });

  assert.deepEqual(synthesis.authContinuation.skipPrefixStepOrdinals, [1, 2, 3, 4]);
  const mappingDraft = synthesis.handoffMappingDraft as { authContinuation: { skipPrefixStepOrdinals: number[] } };
  assert.deepEqual(mappingDraft.authContinuation.skipPrefixStepOrdinals, [1, 2]);
});

test('c192-B1: cancelFixSignal cleanly cancels CLAIMED and VERIFYING Verified Fix jobs and releases wallet holds', async (t) => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'qa-c192-b1-')));
  const port = await freePort();
  const address = `127.0.0.1:${port}`;
  const server = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port), '--headless'], {
    stdio: 'ignore',
  });

  let connection: Connection | undefined;
  let workerConn: Awaited<ReturnType<typeof NativeConnection.connect>> | undefined;
  let wfWorker: Worker | undefined;
  let running: Promise<void> | undefined;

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

    const store = new SqliteStore(join(work, 'store.db'));
    const repoDir = join(work, 'repo');
    mkdirSync(repoDir, { recursive: true });
    const publisher = new LocalGitPublisher(
      repoDir,
      { repository: 'acme/app', repositoryId: 'prj_1', number: 1, headRef: 'feat', baseSha: '0'.repeat(40), headSha: '1'.repeat(40), state: 'open', fork: false },
      { name: 'QA', email: 'qa@example.com' },
    );
    const wallet = new LocalFixWallet(join(work, 'wallet.json'), 'wsp_1', 20);
    const cloud = createLocalFixCloud({
      dir: join(work, 'cloud'),
      store,
      publisher,
      wallet,
      workspace: { id: 'wsp_1', slug: 'wsp', ownerActorId: 'usr_owner', optedIn: true },
      pr: { repository: 'acme/app', repositoryId: 'prj_1', number: 1, headRef: 'feat', baseSha: '0'.repeat(40), headSha: '1'.repeat(40), state: 'open', fork: false },
      resolveFixTarget: async () => undefined,
      soldier: { python: 'python3', hermesRoot: work, harness: work, soulPath: work, soulSha256: '0'.repeat(64), model: 'm', provider: 'p' },
      appOrigin: 'https://app.qa.army',
    });

    const jobId = `fix_${'a'.repeat(32)}`;
    // Seed a CLAIMED job with RESERVED hold directly in cloud jobs.json & wallet.
    const jobsFile = join(work, 'cloud', 'jobs.json');
    const seededJob = {
      id: jobId,
      request_key: 'k1',
      team_id: 'wsp_1',
      workspace_id: 'wsp_1',
      project_id: 'prj_1',
      integration_id: 'local',
      actor_id: 'usr_owner',
      state: 'CLAIMED',
      failure_code: null,
      failed_run_id: 'run_1',
      failed_attempt: 1,
      assertion_step_id: 'position:1',
      meter_state: 'RESERVED',
      test_id: 'tst_1',
      test_hash: 'h1',
      repository_id: 'prj_1',
      repository_full_name: 'acme/app',
      pr_number: 1,
      pr_head_sha: '1'.repeat(40),
      pr_head_ref: 'feat',
      fix_branch: null,
      fix_head_sha: null,
      fix_preview_url: null,
      verification_run_id: null,
      draft_pr_number: null,
      draft_pr_url: null,
      claim_id: `vfc_${'b'.repeat(32)}`,
      claim_expires_at: new Date(Date.now() + 600_000).toISOString(),
      claims_issued: 1,
      patch_json: null,
      patch_hash: null,
      rationale: null,
      model_id: null,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      test_revision: '1',
      assertion_title: 'Heading visible',
      assertion_position: 1,
      failed_preview_url: 'https://preview.test',
      verification_id: 'prv_1',
      draft_request_path: null,
    };
    writeFileSync(jobsFile, JSON.stringify({ [jobId]: seededJob }, null, 2));
    wallet.reserve(seededJob as never);
    assert.equal(wallet.snapshot().available, 15);

    workerConn = await NativeConnection.connect({ address });
    wfWorker = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: 'qa-fix-cancel-test',
      workflowsPath: join(workflowRoot, 'src/temporal/verified-fix.ts'),
      activities: {
        checkpointVerifiedFix: async () => ({ state: 'WAIT' }),
        observeFixVerification: cloud.observeFixVerification,
      },
    });
    running = wfWorker.run();

    const client = new WorkflowClient({ connection });
    const handle = await client.start(DRAFT_FIX_PR_WORKFLOW, {
      taskQueue: 'qa-fix-cancel-test',
      workflowId: `vf-cancel-${jobId}`,
      args: [{ jobId, actorId: 'usr_owner' }],
    });
    await handle.signal(cancelFixSignal, { reason: 'User closed PR' });
    const res = await handle.result();
    assert.deepEqual(res, { state: 'DONE', job: jobId, outcome: 'CANCELLED' });
    assert.equal(cloud.jobs()[jobId]!.state, 'CANCELLED');
    assert.equal(cloud.jobs()[jobId]!.meter_state, 'RELEASED');
    assert.equal(wallet.snapshot().available, 20, 'Wallet 5-unit hold must be released on CANCELLED');
  } finally {
    wfWorker?.shutdown();
    await running?.catch(() => {});
    await workerConn?.close().catch(() => {});
    await connection?.close().catch(() => {});
    server.kill('SIGKILL');
    rmSync(work, { recursive: true, force: true });
  }
});

test('c189-B1/B2, NB-0613/NB-0614/c191-B1, and c192-B5 Temporal workflow regressions', async (t) => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'qa-wf-temporal-reg-')));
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

    const stickyDead = sessionStickyQueue('reg-dead');
    let deadWorker: Worker | null = null;
    let deadRunning: Promise<void> | null = null;

    const batchSeenJobs: RunJob[] = [];
    const batchSeenDedicatedFlags: Array<boolean | undefined> = [];
    let batchActive = 0;
    let batchMaxActive = 0;

    const reproSeenFindings: string[] = [];
    let finishOutcomes: unknown[] = [];
    let mutatingStepCalls = 0;

    const controlActs = {
      planRun: async (input: { job: RunJob; dedicatedSoldier?: boolean }) => {
        if (input.job.runId.startsWith('run_batch_')) {
          batchSeenJobs.push(input.job);
          batchSeenDedicatedFlags.push(input.dedicatedSoldier);
          batchActive += 1;
          batchMaxActive = Math.max(batchMaxActive, batchActive);
          await new Promise((r) => setTimeout(r, 100));
          batchActive -= 1;
          return { lanes: [], skip: { code: 'BATCH_DONE', message: 'ok', stage: 'plan', retryable: false } };
        }
        if (input.job.runId.startsWith('run_admit_')) {
          return { lanes: [], skip: { code: 'REPRO_MOCKED', message: 'ok', stage: 'plan', retryable: false } };
        }
        return { lanes: ['real'], skip: null };
      },
      markRunning: async () => true,
      provisionUser: async () => null,
      acquireDevice: async () => {},
      resolveStepHandoff: async () => ({ mode: 'NONE' }),
      previewRecording: async () => 'off',
      keepDeviceLogs: async () => 'off',
      keepScreengraph: async () => 'off',
      placeOnAppMap: async () => 'off',
      collectArtifacts: async () => {},
      keepFirstFailure: async () => ({ kept: 0 }),
      noteAttempt: async () => {},
      markCancelled: async () => {},
      reconcileHandoffCleanup: async () => ({ cleaned: 0, failed: 0 }),
      releaseUser: async () => {},
      sweepDevice: async () => {},
      sweepSessionActivity: async () => {},
      finishRun: async ({ outcome }: { outcome: unknown }) => {
        finishOutcomes.push(outcome);
        return true;
      },
      // PR check activities
      resolvePrTarget: async (input: { repo: string; prNumber: number; headSha: string; previewUrl: string }) => ({
        ...input,
        resolvedBy: 'test',
      }),
      selectPrCheckTests: async (input: { check: { tests: unknown[]; exploreGoals?: unknown[] } }) => ({
        tests: input.check.tests,
        exploreGoals: input.check.exploreGoals,
      }),
      admitPrCheckRun: async (input: { test: { testId: string } }) => ({
        admitted: true,
        runId: `run_admit_${input.test.testId}`,
        childInput: {
          teamId: 'wsp_1',
          runId: `run_admit_${input.test.testId}`,
          job: {
            runId: `run_admit_${input.test.testId}`,
            teamId: 'wsp_1',
            projectId: 'prj_1',
            testId: input.test.testId,
            testTitle: input.test.testId,
            steps: [{ type: 'assert', title: 'Repro assert' }],
            platform: 'web',
            deviceModel: null,
            executionMode: 'fast',
            targetUrl: 'https://preview.test/',
          },
        },
      }),
      confirmExploreFinding: async (input: { finding: { id: string } }) => {
        reproSeenFindings.push(input.finding.id);
        return { testId: `repro_${input.finding.id}`, revision: '1', coverage: 'dynamic' as const };
      },
      readPrCheckRun: async (input: { testId: string }) => {
        if (input.testId === 'repro_f_p0_unconfirmed') {
          return { status: 'PASSED', verdict: 'PASS', reason: 'Did not reproduce', assertions: [] };
        }
        return { status: 'FAILED', verdict: 'FAIL', reason: 'Reproduced P1 bug', assertions: [] };
      },
      publishPrCheck: async () => ({ published: true, checkRunId: 'chk_1', detail: 'ok' }),
      onPrCheckCompleted: async () => ({ dispatched: false }),
      enrichExploreContext: async (inp: unknown) => inp,
      persistDiscoveryArtifacts: async () => {},
    };

    let exploreResultMode: 'incomplete-empty' | 'multi-issue-severity-order' = 'incomplete-empty';
    const soldierActs = {
      acquireExploreSessionHandle: async () => {
        throw ApplicationFailure.nonRetryable('Turn loop unavailable in test stub', ENGINE_FAILURE, {
          code: 'DISCOVERY_TURN_LOOP_UNAVAILABLE',
          message: 'Turn loop unavailable in test stub',
          stage: 'dispatch',
          retryable: false,
        });
      },
      acquireExploreSession: async () => ({ leaseId: 'lease_exp', provider: 'local', poolId: 'local' }),
      executeExploreOrScout: async () => {
        if (exploreResultMode === 'incomplete-empty') {
          return {
            ended: 'time',
            summary: 'Timed out before finishing',
            stepsCompleted: 1,
            findings: [],
            screensPlaced: 1,
            newScreens: 1,
          };
        }
        return {
          ended: 'finished',
          summary: 'Found 3 issues',
          stepsCompleted: 3,
          screensPlaced: 2,
          newScreens: 1,
          findings: [
            { id: 'f_p3', kind: 'issue', severity: 5, title: 'Minor spacing', expected: 'ok', actual: '4px', reproduction: ['Open /'] },
            { id: 'f_p0_unconfirmed', kind: 'issue', severity: 1, title: 'Flaky 500', expected: 'ok', actual: '500', reproduction: ['Submit'] },
            { id: 'f_p1_repro', kind: 'issue', severity: 2, title: 'Broken checkout', expected: 'ok', actual: '400', reproduction: ['Checkout'] },
          ],
        };
      },
      releaseExploreSession: async () => {},
      persistDiscoveryArtifacts: async () => {},
    };

    workerConn = await NativeConnection.connect({ address });
    const wControl = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: CONTROL_QUEUE,
      workflowsPath,
      activities: controlActs,
    });
    const wRuns = await Worker.create({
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
      activities: {
        acquireSessionActivity: async (input: { runId: string; teamId: string }) => ({
          sessionId: 'sess_mut_1',
          leaseId: 'lease_mut_1',
          runId: input.runId,
          teamId: input.teamId,
          lane: 'real',
          stickyTaskQueue: stickyDead,
          endpointRef: 'local-chromium:lease_mut_1',
          provider: 'local-chromium',
          device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'browser' },
          viewport: { width: 1440, height: 900 },
          recordingStartEpochMs: Date.now(),
          targetOrigin: 'https://example.test',
        }),
        runFlow: async () => {
          throw new Error('Must not fall back to monolithic runFlow after non-replayable mutating step');
        },
      },
    });
    const wSoldier = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: 'qa-army-soldier',
      activities: soldierActs,
    });
    workers = [wControl, wRuns, wDevice, wSoldier];
    running = workers.map((w) => w.run());

    const client = new WorkflowClient({ connection });

    // 1. c189-B1/B2: ExecuteGroupBatchWorkflow starts children on CONTROL_QUEUE and propagates dedicatedSoldier
    const batchHandle = await client.start(GROUP_BATCH_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'wf-group-batch-reg',
      args: [
        {
          batchId: 'batch_reg_1',
          workspaceId: 'wsp_reg_1',
          projectId: 'prj_reg_1',
          maxConcurrentRuns: 2,
          dedicatedSoldier: true,
          intentConfig: { mode: 'regression' },
          runs: [1, 2].map((n) => ({
            teamId: 'wsp_reg_1',
            runId: `run_batch_${n}`,
            job: {
              runId: `run_batch_${n}`,
              teamId: 'wsp_reg_1',
              projectId: 'prj_reg_1',
              testId: `tst_${n}`,
              testTitle: `Batch test ${n}`,
              steps: [{ type: 'act', title: 'Open /' }],
              platform: 'web',
              deviceModel: null,
              executionMode: 'fast',
              targetUrl: 'https://example.test/',
            },
          })),
        },
      ],
    });
    const batchSummary = await batchHandle.result();
    assert.equal(batchSummary.completed, 2);
    assert.equal(batchMaxActive, 2, 'Children must run concurrently up to maxConcurrentRuns=2');
    assert.deepEqual(batchSeenDedicatedFlags, [true, true]);
    assert.ok(batchSeenJobs.every((j) => j.dedicatedSoldier === true));

    // 2. NB-0614: Incomplete explore (ended='time') with 0 issues reports ERROR, never PASSED
    exploreResultMode = 'incomplete-empty';
    const exploreIncompleteHandle = await client.start('prCheckWorkflow', {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-prcheck-incomplete-explore',
      args: [
        {
          actorId: 'usr_1',
          deliveryHash: 'a'.repeat(64),
          teamId: 'wsp_1',
          projectId: 'prj_1',
          repo: 'acme/app',
          prNumber: 1,
          headSha: 'b'.repeat(40),
          previewUrl: 'https://preview.test/',
          verificationId: 'prv_inc_1',
          attempt: 1,
          tests: [],
          exploreGoals: [{ id: 'g1', goal: 'Check billing', acceptanceCriteria: ['Billing loads'] }],
        },
      ],
    });
    const incSummary = await exploreIncompleteHandle.result();
    assert.equal(incSummary.items[0]!.status, 'ERROR');
    assert.match(incSummary.items[0]!.reason ?? '', /EXPLORE_INCOMPLETE \(time\)/);
    assert.notEqual(incSummary.conclusion, 'success');

    // 3. NB-0613 + c191-B1: Sorts severity ascending (1 before 2 before 5), continues past unconfirmed P0 to confirm P1
    exploreResultMode = 'multi-issue-severity-order';
    reproSeenFindings.length = 0;
    const exploreMultiHandle = await client.start('prCheckWorkflow', {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-prcheck-multi-issue',
      args: [
        {
          actorId: 'usr_1',
          deliveryHash: 'c'.repeat(64),
          teamId: 'wsp_1',
          projectId: 'prj_1',
          repo: 'acme/app',
          prNumber: 2,
          headSha: 'd'.repeat(40),
          previewUrl: 'https://preview.test/',
          verificationId: 'prv_multi_1',
          attempt: 1,
          tests: [],
          exploreGoals: [{ id: 'g2', goal: 'Check checkout', acceptanceCriteria: ['Checkout works'] }],
        },
      ],
    });
    const multiSummary = await exploreMultiHandle.result();
    assert.deepEqual(
      reproSeenFindings,
      ['f_p0_unconfirmed', 'f_p1_repro'],
      'Must test severity=1 first, then continue to severity=2 when severity=1 fails to reproduce (never picking severity=5 first)',
    );
    assert.equal(multiSummary.items[0]!.status, 'FAILED');
    assert.equal(multiSummary.items[0]!.testId, 'repro_f_p1_repro');
    assert.equal(multiSummary.items[0]!.unconfirmedFindings?.map((f) => f.id).join(','), 'f_p0_unconfirmed');

    // 4. c192-B5: rerunBlocker prevents replaying completed mutating step on sticky-worker recovery
    finishOutcomes = [];
    deadWorker = await Worker.create({
      connection: workerConn,
      namespace: 'default',
      taskQueue: stickyDead,
      activities: {
        runStepActivity: async (input: StepAttemptInput): Promise<StepAttemptSummary> => {
          mutatingStepCalls += 1;
          setTimeout(() => {
            try {
              deadWorker?.shutdown();
            } catch {}
          }, 10);
          return {
            stepId: input.stepId,
            stepOrdinal: input.stepOrdinal,
            attempt: input.attempt,
            runner: input.runner,
            status: 'PASSED',
            durationMs: 25,
            modelCalls: 1,
            replayStartOffsetMs: 0,
            replayEndOffsetMs: 25,
          };
        },
        finalizeSessionActivity: async () => ({
          sessionId: 'sess_mut_1',
          leaseId: 'lease_mut_1',
          recordingStartEpochMs: Date.now(),
          durationMs: 25,
          closureVerified: true,
        }),
      },
    });
    deadRunning = deadWorker.run();

    const mutatingHandle = await client.start(WORKFLOW_TYPE, {
      taskQueue: RUNS_QUEUE,
      workflowId: 'wf-c192-b5-mutating-recovery',
      args: [
        {
          teamId: 'wsp_1',
          runId: 'run_c192_b5',
          job: {
            runId: 'run_c192_b5',
            teamId: 'wsp_1',
            projectId: 'prj_1',
            testId: 'tst_mut',
            testTitle: 'Delete workspace',
            steps: [
              { type: 'act', title: 'Delete the workspace permanently' },
              { type: 'assert', title: 'Verify workspace is deleted' },
            ],
            platform: 'web',
            deviceModel: null,
            executionMode: 'fast',
            targetUrl: 'https://example.test/',
          },
        },
      ],
    });
    await mutatingHandle.result();
    await deadRunning.catch(() => {});
    assert.equal(mutatingStepCalls, 1, 'Mutating Step 1 must NEVER be replayed a second time after sticky crash');
    const lastOutcome = finishOutcomes.at(-1) as { kind: string; error?: { message: string } };
    assert.equal(lastOutcome.kind, 'error');
    assert.match(lastOutcome.error?.message ?? '', /cannot replay completed steps/);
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
