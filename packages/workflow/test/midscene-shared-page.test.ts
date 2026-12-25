// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import type { TestStep } from '@qa-army-platform/contracts';
import type { Browser, BrowserContext, Page } from '@qa-army/runner/midscene';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import type { DeviceFarm, FarmSession } from '../src/devices/farm.ts';
import { EngineError, type RunJob } from '../src/runs/engine.ts';
import { MemoryEvidenceStore } from '../src/runs/evidence.ts';
import { CONSOLE_NDJSON_FILE, NETWORK_NDJSON_FILE } from '../src/runs/e2e/evidence.ts';
import { WEB_RECORDING_FILE } from '../src/devices/local-chromium/farm.ts';
import { E2eStepRunner, classifyE2eStepFailure, findPrimaryReportStep } from '../src/runs/e2e/step-runner.ts';
import { LIVE_SUBSTEP_PREFIX } from '../src/runs/e2e/explore-engine.ts';
import { MidsceneDeviceEngine, MidsceneStepRunner, type MidsceneAgentLike } from '../src/runs/midscene/engine.ts';
import {
  assertSafeSessionHandle,
  type SessionEndpointResolver,
  type SessionHandle,
  type StepAttemptInput,
  type StepRunEventV2,
} from '../src/runs/session-handle.ts';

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
    chunk('IDAT', deflateSync(Buffer.alloc(9 * 8, 1))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeJob(overrides: Partial<RunJob> = {}): RunJob {
  return {
    runId: 'run-11111111-1111-1111-1111-111111111111',
    teamId: 'team-22222222-2222-2222-2222-222222222222',
    projectId: 'prj-33333333-3333-3333-3333-333333333333',
    testId: 'tst-44444444-4444-4444-4444-444444444444',
    testTitle: 'WebGL carousel journey',
    steps: [
      { type: 'act', title: 'Open https://theanshumdev.site/' },
      { type: 'act', title: 'View case study: TRMS AI Chatbot' },
    ],
    platform: 'web',
    deviceModel: 'desktop',
    executionMode: 'fast',
    targetUrl: 'https://theanshumdev.site/',
    viewport: { width: 1440, height: 900 },
    ...overrides,
  };
}

function makeSessionHandle(overrides: Partial<SessionHandle> = {}): SessionHandle {
  return assertSafeSessionHandle({
    sessionId: 'sess_abcdef123456',
    leaseId: 'res_lease_01',
    runId: 'run-11111111-1111-1111-1111-111111111111',
    teamId: 'team-22222222-2222-2222-2222-222222222222',
    lane: 'real',
    stickyTaskQueue: 'qaarmy-session-worker-1',
    endpointRef: 'local-chromium:res_lease_01',
    provider: 'local-chromium',
    device: {
      provider: 'OpenDeviceRouter (local Chromium)',
      name: 'Chromium',
      os: 'linux arm64',
      kind: 'browser',
    },
    viewport: { width: 1440, height: 900 },
    recordingStartEpochMs: 1_700_000_000_000,
    targetOrigin: 'https://theanshumdev.site',
    ...overrides,
  });
}

test('assertSafeSessionHandle rejects raw CDP URLs, tokens, headers, and oversized payloads', () => {
  const valid = makeSessionHandle();
  assert.equal(valid.endpointRef, 'local-chromium:res_lease_01');

  assert.throws(
    () =>
      assertSafeSessionHandle({
        ...valid,
        endpointRef: 'ws://127.0.0.1:9222/devtools/browser/11111111-1111-1111-1111-111111111111',
      }),
    /opaque/,
  );

  assert.throws(
    () =>
      assertSafeSessionHandle({
        ...valid,
        endpointRef: 'wss://cdp.example.test/?token=secret123',
      }),
    /opaque/,
  );

  assert.throws(
    () =>
      assertSafeSessionHandle({
        ...valid,
        provider: 'Bearer secret-token-value',
      }),
    /raw CDP endpoints, tokens, or auth headers/,
  );

  assert.throws(
    () =>
      assertSafeSessionHandle({
        ...valid,
        targetOrigin: 'https://user:pass@theanshumdev.site',
      }),
    /bare http\(s\) origin/,
  );

  assert.throws(
    () =>
      assertSafeSessionHandle({
        ...valid,
        provider: 'x'.repeat(2_200),
      }),
    /exceeds 2048 byte/,
  );
});

test('MidsceneStepRunner attaches to existing CDP BrowserContext/Page, preserves cookies/DOM/scroll on disconnect, and emits SubstepFacts + StepAttemptSummary', async () => {
  const evidence = new MemoryEvidenceStore();
  const png = tinyPng();

  // Simulated persistent browser state owned by LocalChromiumSessionManager.
  const pageState = {
    url: 'https://theanshumdev.site/#projects',
    cookies: [{ name: 'session_id', value: 'keep-me-alive' }],
    domHeading: 'TRMS AI Chatbot',
    scrollY: 1480,
    closed: false,
  };
  let contextClosed = false;
  let newContextCalls = 0;
  let newPageCalls = 0;
  let cdpDisconnectCalls = 0;
  let agentDestroyed = false;

  const closedPage = {
    isClosed: () => true,
    url: () => 'about:blank',
  } as unknown as Page;

  const livePage = {
    isClosed: () => pageState.closed,
    url: () => pageState.url,
    goto: async (next: string) => {
      pageState.url = next;
    },
    waitForLoadState: async () => {},
    screenshot: async () => png,
    close: async () => {
      pageState.closed = true;
    },
  } as unknown as Page;

  const existingContext = {
    pages: () => [closedPage, livePage],
    newPage: async () => {
      newPageCalls += 1;
      return livePage;
    },
    close: async () => {
      contextClosed = true;
      pageState.closed = true;
    },
  } as unknown as BrowserContext;

  const fakeBrowser = {
    contexts: () => [existingContext],
    newContext: async () => {
      newContextCalls += 1;
      return existingContext;
    },
    close: async () => {
      // Playwright connectOverCDP().close() disconnects only the CDP transport, not the remote context/page.
      cdpDisconnectCalls += 1;
    },
  } as unknown as Browser;

  let attachedPageRef: Page | null = null;
  let clock = 1_700_000_005_000;
  const session = makeSessionHandle({ recordingStartEpochMs: 1_700_000_000_000 });
  const endpointResolver: SessionEndpointResolver = {
    resolveEndpoint(ref) {
      assert.equal(ref, 'local-chromium:res_lease_01');
      return { cdpEndpoint: 'ws://127.0.0.1:41234/devtools/browser/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' };
    },
  };

  const runner = new MidsceneStepRunner({
    endpointResolver,
    evidence,
    env: { MIDSCENE_MODEL_API_KEY: 'test-key', MIDSCENE_MODEL_NAME: 'qwen.qwen3-vl-235b-a22b' },
    now: () => {
      clock += 250;
      return clock;
    },
    launcher: {
      connectOverCDP: async (endpoint: string) => {
        assert.equal(endpoint, 'ws://127.0.0.1:41234/devtools/browser/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
        return fakeBrowser;
      },
    },
    createAgent: (page): MidsceneAgentLike => {
      attachedPageRef = page;
      return {
        async aiAct(prompt) {
          assert.equal(prompt, 'View case study: TRMS AI Chatbot');
          pageState.url = 'https://theanshumdev.site/case-study/trms-ai-chatbot';
          return {
            reasoning: 'Located TRMS AI Chatbot card inside WebGL carousel and clicked its center coordinates.',
            tokens: { input: 1420, output: 118 },
          };
        },
        async aiAssert() {},
        async destroy() {
          agentDestroyed = true;
        },
      };
    },
  });

  const events: StepRunEventV2[] = [];
  const input: StepAttemptInput = {
    session,
    job: makeJob(),
    stepOrdinal: 8,
    stepId: 'stp_08',
    step: { type: 'act', title: 'View case study: TRMS AI Chatbot' },
    attempt: 2,
    runner: 'midscene',
    userRef: null,
    escalationReason: 'STEP_BUDGET_EXHAUSTED on WebGL carousel',
  };

  const summary = await runner.runStep(input, {
    onEvent: (event) => {
      events.push(event);
    },
  });

  assert.equal(attachedPageRef, livePage, 'Midscene must attach to the active non-closed live page');
  assert.equal(newContextCalls, 0, 'Midscene must NOT call browser.newContext() when reusing an active session');
  assert.equal(newPageCalls, 0, 'Midscene must NOT open a blank page when an active page exists');
  assert.equal(cdpDisconnectCalls, 1, 'Midscene must disconnect CDP transport on step exit');
  assert.equal(agentDestroyed, true, 'Midscene agent must be destroyed on exit');
  assert.equal(contextClosed, false, 'Live BrowserContext must remain open after Midscene disconnects');
  assert.equal(pageState.closed, false, 'Live Page must remain open after Midscene disconnects');
  assert.deepEqual(pageState.cookies, [{ name: 'session_id', value: 'keep-me-alive' }]);
  assert.equal(pageState.domHeading, 'TRMS AI Chatbot');
  assert.equal(pageState.scrollY, 1480);

  assert.equal(summary.stepId, 'stp_08');
  assert.equal(summary.stepOrdinal, 8);
  assert.equal(summary.attempt, 2);
  assert.equal(summary.runner, 'midscene');
  assert.equal(summary.status, 'PASSED');
  assert.equal(summary.modelCalls, 1);
  assert.equal(summary.observedUrl, 'https://theanshumdev.site/case-study/trms-ai-chatbot');
  assert.ok(summary.replayStartOffsetMs >= 5_000);
  assert.ok(summary.replayEndOffsetMs > summary.replayStartOffsetMs);
  assert.equal(summary.screenshotKey, 'step-8-a2-ok.png');
  assert.ok(await evidence.get(input.job.teamId, input.job.runId, 'step-8-a2-ok.png'));

  // Verify run-event.v2 step.state + SubstepFacts emission.
  const startedState = events.find((e) => e.kind === 'step.state' && e.type === 'STARTED');
  const completedState = events.find((e) => e.kind === 'step.state' && e.type === 'COMPLETED');
  const completedSubstep = events.find((e) => e.kind === 'action' && e.phase === 'COMPLETED');
  assert.ok(startedState && completedState, 'must emit step.state STARTED and COMPLETED');
  assert.equal(startedState.attempt, 2);
  assert.equal(startedState.correlation.stepId, 'stp_08');
  assert.equal(completedState.attempt, 2);
  assert.equal(completedState.outcome, 'PASSED');
  assert.ok(completedSubstep, 'must emit completed substep action');
  assert.equal(completedSubstep.attempt, 2);
  assert.equal(completedSubstep.correlation.stepId, 'stp_08');
  assert.equal(completedSubstep.substepFacts?.source, 'engine');
  assert.equal(completedSubstep.substepFacts?.liveActivity, 'action');
  assert.ok((completedSubstep.substepFacts?.tookMs ?? -1) >= 0);
  assert.deepEqual(completedSubstep.substepFacts?.tokens, { input: 1420, output: 118 });
  assert.match(completedSubstep.substepFacts?.reasoning ?? '', /WebGL carousel/);
  assert.equal(completedSubstep.safePayload.source, 'engine');
  assert.equal(completedSubstep.safePayload.live_activity, 'action');
  assert.ok(summary.activities && summary.activities.length === 1, 'summary must retain bounded activities');
  assert.equal(summary.activities[0]?.source, 'engine');
  assert.deepEqual(summary.activities[0]?.tokens, { input: 1420, output: 118 });
  assert.match(summary.activities[0]?.reasoning ?? '', /WebGL carousel/);
});

test('MidsceneStepRunner returns FAILED ASSERTION_FAILED on visual assert mismatch and throws EngineError on infra errors', async () => {
  const evidence = new MemoryEvidenceStore();
  const png = tinyPng();
  const fakePage = {
    isClosed: () => false,
    url: () => 'https://theanshumdev.site/',
    screenshot: async () => png,
  } as unknown as Page;
  const fakeContext = { pages: () => [fakePage], close: async () => {} } as unknown as BrowserContext;
  const fakeBrowser = { contexts: () => [fakeContext], close: async () => {} } as unknown as Browser;
  const endpointResolver: SessionEndpointResolver = {
    resolveEndpoint: () => ({ cdpEndpoint: 'ws://127.0.0.1:41235/devtools/browser/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' }),
  };

  const assertRunner = new MidsceneStepRunner({
    endpointResolver,
    evidence,
    env: { MIDSCENE_MODEL_API_KEY: 'k', MIDSCENE_MODEL_NAME: 'm' },
    launcher: { connectOverCDP: async () => fakeBrowser },
    createAgent: (): MidsceneAgentLike => ({
      async aiAct() {},
      async aiAssert() {},
      async aiBoolean() {
        return false;
      },
      async destroy() {},
    }),
  });

  const assertSummary = await assertRunner.runStep({
    session: makeSessionHandle(),
    job: makeJob(),
    stepOrdinal: 3,
    stepId: 'stp_03',
    step: { type: 'assert', title: 'Case study modal is visible' },
    attempt: 2,
    runner: 'midscene',
    userRef: null,
  });
  assert.equal(assertSummary.status, 'FAILED');
  assert.equal(assertSummary.failureCode, 'ASSERTION_FAILED');
  assert.equal(assertSummary.activities?.[0]?.source, 'check');
  assert.deepEqual(assertSummary.activities?.[0]?.judgedFrom, {
    screenshot: true,
    dom: false,
    degraded: null,
    logs: null,
  });

  const infraRunner = new MidsceneStepRunner({
    endpointResolver,
    evidence,
    env: { MIDSCENE_MODEL_API_KEY: 'k', MIDSCENE_MODEL_NAME: 'm' },
    launcher: { connectOverCDP: async () => fakeBrowser },
    createAgent: (): MidsceneAgentLike => ({
      async aiAct() {
        throw new Error('fetch failed: 429 rate limit exceeded');
      },
      async aiAssert() {},
      async destroy() {},
    }),
  });

  await assert.rejects(
    () =>
      infraRunner.runStep({
        session: makeSessionHandle(),
        job: makeJob(),
        stepOrdinal: 4,
        stepId: 'stp_04',
        step: { type: 'act', title: 'Click Next' },
        attempt: 2,
        runner: 'midscene',
        userRef: null,
      }),
    (err: unknown) => err instanceof EngineError && err.code === 'MIDSCENE_INFRA_ERROR' && err.retryable === true,
  );
});

test('MidsceneDeviceEngine with reuseExistingPage attaches to contexts()[0] active page without calling newContext or closing context', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-midscene-reuse-'));
  try {
    const evidence = new MemoryEvidenceStore();
    const png = tinyPng();
    let newContextCalls = 0;
    let contextClosed = false;
    let browserClosed = false;

    const existingPage = {
      isClosed: () => false,
      url: () => 'https://theanshumdev.site/',
      on: () => {},
      waitForLoadState: async () => {},
      screenshot: async () => png,
    } as unknown as Page;

    const existingContext = {
      pages: () => [existingPage],
      on: () => {},
      close: async () => {
        contextClosed = true;
      },
    } as unknown as BrowserContext;

    const fakeBrowser = {
      contexts: () => [existingContext],
      newContext: async () => {
        newContextCalls += 1;
        return existingContext;
      },
      close: async () => {
        browserClosed = true;
      },
    } as unknown as Browser;

    const farm: DeviceFarm = {
      name: 'mock-cdp',
      async preflight() {},
      async prepare(job): Promise<FarmSession> {
        return {
          target: 'web-chromium',
          env: {
            QAARMY_TARGET_URL: job.targetUrl!,
            QAARMY_CDP_ENDPOINT: 'ws://127.0.0.1:41236/devtools/browser/cccccccc-cccc-cccc-cccc-cccccccccccc',
          },
          device: { provider: 'mock', name: 'Chromium', os: 'linux', kind: 'real' },
          appRef: job.targetUrl!,
        };
      },
      async collect() {},
      async sweep() {},
      scrubEnv: (e) => e,
    };

    const engine = new MidsceneDeviceEngine({
      farm,
      evidence,
      workDir,
      reuseExistingPage: true,
      env: { MIDSCENE_MODEL_API_KEY: 'k', MIDSCENE_MODEL_NAME: 'm' },
      launcher: {
        launch: async () => {
          throw new Error('should not launch new browser');
        },
        connectOverCDP: async () => fakeBrowser,
      },
      createAgent: (): MidsceneAgentLike => ({
        async aiAct() {},
        async aiAssert() {},
        async destroy() {},
      }),
    });

    const job = makeJob({ steps: [{ type: 'act', title: 'Click Play' }] });
    const res = await engine.execute(job, {
      signal: new AbortController().signal,
      onStepResult: async () => {},
    });

    assert.equal(res.output.result, 'PASS');
    assert.equal(newContextCalls, 0);
    assert.equal(contextClosed, false);
    assert.equal(browserClosed, true);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('E2eStepRunner streams @@QAARMY_SUBSTEP@@ into run-event.v2 and distinguishes STEP_BUDGET_EXHAUSTED / NOT_ACTIONABLE from ASSERTION_FAILED', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-e2e-step-runner-'));
  try {
    const projectDir = join(workDir, 'e2e', 'web');
    mkdirSync(join(projectDir, 'tests', 'workspace'), { recursive: true });
    writeFileSync(join(projectDir, 'tests', 'workspace', 'plain-language.e2e.ts'), '// stub\n');

    const evidence = new MemoryEvidenceStore();
    const session = makeSessionHandle({ recordingStartEpochMs: 1_700_000_000_000 });
    const bypassFixture = 'a'.repeat(32);
    const endpointResolver: SessionEndpointResolver = {
      resolveEndpoint: () => ({
        cdpEndpoint: 'ws://127.0.0.1:45555/devtools/browser/dddddddd-dddd-dddd-dddd-dddddddddddd',
        vercelBypassSecret: bypassFixture,
      }),
    };

    // Case 1: Step 8 WebGL carousel hits STEP_BUDGET_EXHAUSTED -> BLOCKED (eligible for Attempt 2 Midscene escalation)
    let capturedEnv: NodeJS.ProcessEnv = {};
    const events: StepRunEventV2[] = [];
    const runner = new E2eStepRunner({
      e2eRoot: workDir,
      workDir: join(workDir, 'work'),
      endpointResolver,
      evidence,
      now: () => 1_700_000_012_000,
      spawn: async (_cmd, _args, opts) => {
        capturedEnv = opts.env;
        opts.onLine?.(
          `${LIVE_SUBSTEP_PREFIX}${JSON.stringify({
            phase: 'activity',
            source: 'observation',
            tag: 'screen',
            live_activity: 'observe',
            label: 'Reading screen…',
          })}`,
        );
        opts.onLine?.(
          `${LIVE_SUBSTEP_PREFIX}${JSON.stringify({
            phase: 'event',
            source: 'model',
            tag: 'model',
            live_activity: 'model',
            took_ms: 820,
            tokens: { input: 2400, output: 190 },
            reasoning: 'Carousel items are inside canvas/WebGL without accessible DOM buttons.',
            label: 'Model call 1',
            status: 'passed',
          })}`,
        );
        const outDir = opts.env.E2E_OUTPUT!;
        mkdirSync(join(outDir, 'results'), { recursive: true });
        writeFileSync(join(outDir, 'results', 'step-8.png'), tinyPng());
        writeFileSync(
          join(outDir, 'report.json'),
          JSON.stringify({
            schemaVersion: 'report-1',
            run: {
              id: 'r1',
              status: 'failed',
              exitCode: 1,
              errors: [],
              results: [
                {
                  testId: 'plain-language',
                  kind: 'test',
                  selected: true,
                  titlePath: ['plain-language'],
                  file: 'tests/workspace/plain-language.e2e.ts',
                  status: 'failed',
                  attempts: [
                    {
                      index: 0,
                      status: 'failed',
                      startedAt: '2026-12-20T00:00:00.000Z',
                      durationMs: 4200,
                      artifacts: [
                        {
                          id: 'shot1',
                          kind: 'screenshot',
                          mediaType: 'image/png',
                          path: 'step-8.png',
                          producer: { kind: 'step', stepId: 's1' },
                        },
                      ],
                      steps: [
                        {
                          id: 's1',
                          index: 0,
                          kind: 'agent',
                          api: 'agent.act',
                          label: 'View case study: TRMS AI Chatbot',
                          status: 'failed',
                          startedAt: '2026-12-20T00:00:00.000Z',
                          durationMs: 4200,
                          artifacts: ['shot1'],
                          metrics: { modelCalls: 5 },
                          screen: { location: 'https://theanshumdev.site/#projects' },
                          error: {
                            category: 'test',
                            code: 'STEP_BUDGET_EXHAUSTED',
                            message: 'agent.act exhausted its step budget without activating target',
                            retryable: false,
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          }),
        );
        return 1;
      },
    });

    const summary = await runner.runStep(
      {
        session,
        job: makeJob(),
        stepOrdinal: 8,
        stepId: 'stp_08',
        step: { type: 'act', title: 'View case study: TRMS AI Chatbot' },
        attempt: 1,
        runner: 'e2e',
        userRef: null,
      },
      { onEvent: (ev) => { events.push(ev); } },
    );

    assert.equal(capturedEnv.QAARMY_CDP_ENDPOINT, 'ws://127.0.0.1:45555/devtools/browser/dddddddd-dddd-dddd-dddd-dddddddddddd');
    assert.equal(capturedEnv.QAARMY_STEP_SLICE, '1');
    assert.equal(capturedEnv.QAARMY_LIVE_SUBSTEPS, '1');
    assert.equal(capturedEnv.QAARMY_VIDEO, 'off');
    assert.equal(capturedEnv.QAARMY_LIVE_VIEW, 'off');
    assert.equal(capturedEnv.QAARMY_VERCEL_BYPASS_SECRET, bypassFixture);

    assert.equal(summary.status, 'BLOCKED');
    assert.equal(summary.failureCode, 'STEP_BUDGET_EXHAUSTED');
    assert.equal(summary.attempt, 1);
    assert.equal(summary.runner, 'e2e');
    assert.equal(summary.modelCalls, 5);
    assert.equal(summary.observedUrl, 'https://theanshumdev.site/#projects');
    assert.equal(summary.screenshotKey, 'step-8-a1.png');

    const streamedModelEvent = events.find((e) => e.substepFacts?.source === 'model');
    assert.ok(streamedModelEvent, '@@QAARMY_SUBSTEP@@ must stream into run-event.v2');
    assert.equal(streamedModelEvent.attempt, 1);
    assert.equal(streamedModelEvent.correlation.stepId, 'stp_08');
    assert.deepEqual(streamedModelEvent.substepFacts?.tokens, { input: 2400, output: 190 });
    assert.equal(streamedModelEvent.substepFacts?.tookMs, 820);

    // Case 2: Classification matrix distinguishes NOT_ACTIONABLE / STEP_BUDGET_EXHAUSTED from D16 ASSERTION_FAILED
    assert.deepEqual(
      classifyE2eStepFailure({
        stepType: 'assert',
        reportStatus: 'failed',
        verdict: 'FAILED',
        error: { code: 'ASSERTION_FAILED', message: 'Expected heading "Dashboard" to be visible' },
      }),
      { status: 'FAILED', failureCode: 'ASSERTION_FAILED', reason: 'Expected heading "Dashboard" to be visible' },
    );
    // A check the judge could not decide is no verdict about the product, whatever the report calls the step.
    assert.deepEqual(
      classifyE2eStepFailure({
        stepType: 'assert',
        reportStatus: 'failed',
        verdict: 'FAILED',
        error: { code: 'ASSERTION_INCONCLUSIVE', message: 'The link target cannot be read from the screenshot' },
      }),
      { status: 'BLOCKED', failureCode: 'ASSERTION_INCONCLUSIVE', reason: 'The link target cannot be read from the screenshot' },
    );
    assert.deepEqual(
      classifyE2eStepFailure({
        stepType: 'act',
        reportStatus: 'blocked',
        verdict: 'BLOCKED',
        error: { code: 'NOT_ACTIONABLE', message: 'Element is inside WebGL canvas' },
      }),
      { status: 'BLOCKED', failureCode: 'NOT_ACTIONABLE', reason: 'Element is inside WebGL canvas' },
    );
    assert.deepEqual(
      classifyE2eStepFailure({
        stepType: 'act',
        reportStatus: 'failed',
        verdict: 'FAILED',
        error: { code: 'STEP_BUDGET_EXHAUSTED', message: 'Exceeded 12 turns' },
      }),
      { status: 'BLOCKED', failureCode: 'STEP_BUDGET_EXHAUSTED', reason: 'Exceeded 12 turns' },
    );

    // D16 regression: assertion messages mentioning "timed out", "max steps", "blocked", or "cross-origin"
    // must NEVER be reclassified from FAILED / ASSERTION_FAILED into BLOCKED.
    for (const trickyMessage of [
      "Verify no 'Request timed out' banner appears",
      "Verify 'max steps' warning is not displayed",
      "Verify user is not shown 'Account blocked' notice",
      "Verify no cross-origin error banner is visible",
    ]) {
      assert.deepEqual(
        classifyE2eStepFailure({
          stepType: 'assert',
          reportStatus: 'failed',
          verdict: 'FAILED',
          error: { code: 'ASSERTION_FAILED', message: trickyMessage },
        }),
        { status: 'FAILED', failureCode: 'ASSERTION_FAILED', reason: trickyMessage },
      );
      assert.deepEqual(
        classifyE2eStepFailure({
          stepType: 'assert',
          reportStatus: 'failed',
          verdict: 'FAILED',
          error: { code: '', message: trickyMessage },
        }),
        { status: 'FAILED', failureCode: 'ASSERTION_FAILED', reason: trickyMessage },
      );
    }
    // Explicit structured STEP_TIMEOUT code on an assert still classifies as BLOCKED / STEP_TIMEOUT.
    assert.deepEqual(
      classifyE2eStepFailure({
        stepType: 'assert',
        reportStatus: 'timed-out',
        error: { code: 'STEP_TIMEOUT', message: 'agent.waitFor exceeded its 45000 ms timeout' },
      }),
      { status: 'BLOCKED', failureCode: 'STEP_TIMEOUT', reason: 'agent.waitFor exceeded its 45000 ms timeout' },
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('Real Chromium E2eStepRunner -> E2eStepRunner -> MidsceneStepRunner share contexts()[0] live page, state, and continuous host debugger logs', async () => {
  const workflowPkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const workDir = mkdtempSync(join(tmpdir(), 'qa-real-e2e-to-midscene-'));
  const server = createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': 'qa_session=alive_42; Path=/',
      });
      res.end(`<!doctype html>
<html>
  <head><title>E2e to Midscene Continuity</title></head>
  <body style="margin:0;height:3000px;">
    <h1 id="headline">Initial State</h1>
    <button id="advance-btn" style="margin-top:40px;height:40px;">Advance to Step 2</button>
    <button id="carousel-btn" style="margin-top:1100px;height:40px;">View case study: TRMS AI Chatbot</button>
    <script>
      localStorage.setItem('qa_token', 'persisted_local_state');
      console.info('e2e-step1-loaded');
      document.getElementById('advance-btn').addEventListener('click', () => {
        localStorage.setItem('step2_clicked', 'yes');
        sessionStorage.setItem('step2_session', 'kept');
        document.getElementById('headline').textContent = 'Step 2 Mutated DOM';
        window.scrollTo(0, 900);
        console.info('e2e-step2-clicked');
      });
      document.getElementById('carousel-btn').addEventListener('click', () => {
        document.getElementById('headline').textContent = 'Midscene Step 3 Completed';
        console.info('midscene-step3-clicked');
      });
    </script>
  </body>
</html>`);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((resolveListen, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const origin = `http://127.0.0.1:${port}`;

  const evidence = new MemoryEvidenceStore();
  const manager = new LocalChromiumSessionManager({
    workDir,
    evidence,
    workerId: 'real-continuity-host',
  });

  let e2eRunner: E2eStepRunner | undefined;
  try {
    const step1: TestStep = { type: 'act', title: 'Open /page' };
    const step2 = { type: 'act', title: 'Click Advance to Step 2', selector: '#advance-btn' } as unknown as TestStep;
    const step3: TestStep = { type: 'act', title: 'View case study: TRMS AI Chatbot' };
    const job = makeJob({
      runId: 'run-66666666-6666-6666-6666-666666666666',
      targetUrl: `${origin}/page`,
      steps: [step1, step2, step3],
    });

    const handle = await manager.openSession({ job, disableVideo: false });

    const realE2eWebDir = join(workflowPkgRoot, 'e2e', 'web');
    const hasRealE2eWebDeps = existsSync(join(realE2eWebDir, 'node_modules', '@ai-sdk', 'anthropic'));
    let projectDir = realE2eWebDir;
    if (!hasRealE2eWebDeps) {
      // Bare root `npm ci` fallback (without nested `e2e/web/node_modules`): exercise the exact same
      // `@e2e-dev/web` persistent `reconnectEndpoint` + `QAARMY_STEP_RESUME_FILE` path using root `node_modules`.
      projectDir = join(workDir, 'e2e-fallback');
      mkdirSync(join(projectDir, 'tests', 'workspace'), { recursive: true });
      const repoNodeModules = resolve(workflowPkgRoot, '..', '..', 'node_modules');
      if (existsSync(repoNodeModules)) {
        symlinkSync(repoNodeModules, join(projectDir, 'node_modules'), 'dir');
      }
      writeFileSync(
        join(projectDir, 'e2e.config.ts'),
        `import { web } from '@e2e-dev/web';
const cdp = process.env.QAARMY_CDP_ENDPOINT!;
const slice = process.env.QAARMY_STEP_SLICE === '1';
export default {
  targets: [{ name: 'web-chromium', engine: web({ connect: { cdpEndpoint: async () => cdp, ...(slice ? { reconnectEndpoint: async () => cdp } : {}) } }), app: { url: process.env.QAARMY_TARGET_URL! } }],
  timeout: 60_000,
  output: process.env.E2E_OUTPUT ?? '.e2e',
  workers: 1,
};
`,
      );
      writeFileSync(
        join(projectDir, 'tests', 'workspace', 'plain-language.e2e.ts'),
        `import { readFileSync } from 'node:fs';
import { test } from '@e2e-dev/web';
const plan = JSON.parse(readFileSync(process.env.QAARMY_PLAN_FILE!, 'utf8'));
test('plain-language slice', async ({ app, browser }) => {
  const resumePath = process.env.QAARMY_STEP_RESUME_FILE;
  if (resumePath) {
    const state = JSON.parse(readFileSync(resumePath, 'utf8'));
    if (state.url) await app.open(state.url);
  }
  for (const step of plan.steps) {
    if (step.title.startsWith('Open /')) {
      await app.open(step.title.slice('Open '.length));
    } else if (step.selector) {
      await browser.locator(step.selector).tap();
    }
  }
});
`,
      );
    }

    e2eRunner = new E2eStepRunner({
      e2eRoot: workflowPkgRoot,
      projectDir,
      workDir: join(workDir, 'e2e-work'),
      endpointResolver: manager,
      evidence,
      persistentServer: false,
      stepTimeoutMs: 45_000,
    });

    // Step 1: REAL `npx e2e run` connects over persistent CDP (`reconnectEndpoint`) to contexts()[0] and opens /page.
    const e2eStep1Events: StepRunEventV2[] = [];
    const s1 = await e2eRunner.runStep(
      {
        session: handle,
        job,
        stepOrdinal: 1,
        stepId: 'stp_01',
        step: step1,
        attempt: 1,
        runner: 'e2e',
        userRef: null,
      },
      { onEvent: (ev) => { e2eStep1Events.push(ev); } },
    );
    assert.equal(s1.status, 'PASSED', `Step 1 failed: ${s1.reason ?? ''}`);
    assert.ok(e2eStep1Events.some((e) => e.kind === 'step.state' && e.type === 'COMPLETED' && e.outcome === 'PASSED'));

    // Step 2: REAL `npx e2e run` resumes on contexts()[0]'s live page, clicks `#advance-btn`, mutates DOM + localStorage + scrollY.
    const s2 = await e2eRunner.runStep({
      session: handle,
      job,
      stepOrdinal: 2,
      stepId: 'stp_02',
      step: step2,
      attempt: 1,
      runner: 'e2e',
      userRef: null,
    });
    assert.equal(s2.status, 'PASSED', `Step 2 failed: ${s2.reason ?? ''}`);

    // Step 3 (Attempt 2): REAL MidsceneStepRunner attaches over CDP to contexts()[0] and sees the exact live state left by E2eStepRunner!
    const midscene = new MidsceneStepRunner({
      endpointResolver: manager,
      evidence,
      env: { MIDSCENE_MODEL_API_KEY: 'test-key', MIDSCENE_MODEL_NAME: 'qwen.qwen3-vl-235b-a22b' },
      createAgent: (page): MidsceneAgentLike => ({
        async aiAct() {
          const seen = await page.evaluate(() => ({
            url: window.location.href,
            cookie: document.cookie,
            qaToken: localStorage.getItem('qa_token'),
            step2Clicked: localStorage.getItem('step2_clicked'),
            sessionFlag: sessionStorage.getItem('step2_session'),
            scrollY: window.scrollY,
            heading: document.getElementById('headline')?.textContent ?? '',
          }));
          assert.equal(seen.url, `${origin}/page`);
          assert.match(seen.cookie, /qa_session=alive_42/);
          assert.equal(seen.qaToken, 'persisted_local_state');
          assert.equal(seen.step2Clicked, 'yes');
          assert.equal(seen.sessionFlag, 'kept');
          assert.equal(seen.scrollY, 900);
          assert.equal(seen.heading, 'Step 2 Mutated DOM');
          await page.click('#carousel-btn');
          return {
            reasoning: 'Clicked #carousel-btn on the live page handed off from E2eStepRunner.',
            tokens: { input: 512, output: 38 },
          };
        },
        async aiAssert() {},
        async destroy() {},
      }),
    });

    const s3 = await midscene.runStep({
      session: handle,
      job,
      stepOrdinal: 3,
      stepId: 'stp_03',
      step: step3,
      attempt: 2,
      runner: 'midscene',
      userRef: null,
    });
    assert.equal(s3.status, 'PASSED');
    assert.equal(s3.attempt, 2);

    // Host page remains open with final Midscene DOM mutation intact.
    const hostPageAfter = manager.getLivePage(handle.sessionId);
    assert.ok(hostPageAfter && !hostPageAfter.isClosed());
    assert.equal(
      await hostPageAfter.evaluate(() => document.getElementById('headline')?.textContent ?? ''),
      'Midscene Step 3 Completed',
    );

    // Finalize verifies ODR closure and proves host-owned continuous WebM recording + console.ndjson + network.ndjson recorded BOTH e2e AND Midscene!
    await e2eRunner?.closeSession(handle.sessionId).catch(() => {});
    const finalized = await manager.finalizeSession(handle);
    assert.equal(finalized.closureVerified, true);
    const webmEvidence = await evidence.get(job.teamId, job.runId, WEB_RECORDING_FILE);
    assert.ok(webmEvidence && webmEvidence.byteSize > 0, 'host-owned continuous recording.webm must be captured across e2e -> Midscene');
    const consoleText = new TextDecoder().decode((await evidence.get(job.teamId, job.runId, CONSOLE_NDJSON_FILE))!.bytes);
    const networkText = new TextDecoder().decode((await evidence.get(job.teamId, job.runId, NETWORK_NDJSON_FILE))!.bytes);
    assert.match(consoleText, /e2e-step1-loaded/);
    assert.match(consoleText, /e2e-step2-clicked/);
    assert.match(consoleText, /midscene-step3-clicked/);
    assert.match(networkText, /\/page/);
  } finally {
    await e2eRunner?.closeAll().catch(() => {});
    await manager.sweepSession('run-66666666-6666-6666-6666-666666666666').catch(() => {});
    server.close();
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('LocalChromiumSessionManager + MidsceneStepRunner preserve real Chromium cookies, localStorage, DOM, and scroll across CDP attach/disconnect and finalize unbroken debugger logs', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-real-session-mgr-'));
  const server = createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': 'qa_session=alive_42; Path=/',
      });
      res.end(`<!doctype html>
<html>
  <head><title>Shared Session Fixture</title></head>
  <body style="margin:0;height:3000px;">
    <h1 id="headline">Initial State</h1>
    <button id="carousel-btn" style="margin-top:1200px;height:40px;">View case study: TRMS AI Chatbot</button>
    <script>
      localStorage.setItem('qa_token', 'persisted_local_state');
      console.info('shared-session-ready');
      document.getElementById('carousel-btn').addEventListener('click', () => {
        document.getElementById('headline').textContent = 'TRMS AI Chatbot Opened';
      });
    </script>
  </body>
</html>`);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const origin = `http://127.0.0.1:${port}`;

  const evidence = new MemoryEvidenceStore();
  const manager = new LocalChromiumSessionManager({
    workDir,
    evidence,
    workerId: 'test-host-1',
  });

  try {
    const job = makeJob({
      runId: 'run-55555555-5555-5555-5555-555555555555',
      targetUrl: `${origin}/page`,
      steps: [{ type: 'act', title: 'View case study: TRMS AI Chatbot' } as TestStep],
    });

    const handle = await manager.openSession({ job, disableVideo: true });
    assert.equal(handle.stickyTaskQueue, 'qaarmy-session-test-host-1');
    assert.match(handle.endpointRef, /^local-chromium:/);
    assert.equal(handle.targetOrigin, origin);
    assertSafeSessionHandle(handle);

    // Step 1 (simulated e2e on live session): navigate, set scroll & verify cookie/localStorage on the host live page.
    const hostPage = manager.getLivePage(handle.sessionId);
    assert.ok(hostPage, 'host live page must be available');
    await hostPage.goto(`${origin}/page`, { waitUntil: 'domcontentloaded' });
    await hostPage.evaluate(() => {
      window.scrollTo(0, 900);
    });
    const scrollBefore = await hostPage.evaluate(() => window.scrollY);
    assert.equal(scrollBefore, 900);

    // Step 2 (MidsceneStepRunner Attempt 2): attaches over real CDP to the SAME live page without creating a new context.
    const events: StepRunEventV2[] = [];
    const midscene = new MidsceneStepRunner({
      endpointResolver: manager,
      evidence,
      env: { MIDSCENE_MODEL_API_KEY: 'test-key', MIDSCENE_MODEL_NAME: 'qwen.qwen3-vl-235b-a22b' },
      createAgent: (page): MidsceneAgentLike => ({
        async aiAct() {
          // Verify Midscene sees the exact live page state (cookies, localStorage, scroll, DOM) from Step 1!
          const seen = await page.evaluate(() => ({
            cookie: document.cookie,
            storage: localStorage.getItem('qa_token'),
            scrollY: window.scrollY,
            heading: document.getElementById('headline')?.textContent ?? '',
          }));
          assert.match(seen.cookie, /qa_session=alive_42/);
          assert.equal(seen.storage, 'persisted_local_state');
          assert.equal(seen.scrollY, 900);
          assert.equal(seen.heading, 'Initial State');
          await page.click('#carousel-btn');
          return {
            reasoning: 'Clicked #carousel-btn on the live CDP-attached page.',
            tokens: { input: 610, output: 45 },
          };
        },
        async aiAssert() {},
        async destroy() {},
      }),
    });

    const summary = await midscene.runStep(
      {
        session: handle,
        job,
        stepOrdinal: 2,
        stepId: 'stp_02',
        step: { type: 'act', title: 'View case study: TRMS AI Chatbot' },
        attempt: 2,
        runner: 'midscene',
        userRef: null,
      },
      { onEvent: (ev) => { events.push(ev); } },
    );

    assert.equal(summary.status, 'PASSED');
    assert.equal(summary.attempt, 2);
    assert.ok(events.some((e) => e.kind === 'step.state' && e.type === 'COMPLETED' && e.attempt === 2));
    assert.ok(events.some((e) => e.substepFacts?.source === 'engine' && e.substepFacts.tokens?.input === 610));
    assert.ok(summary.activities?.some((a) => a.source === 'engine' && a.tokens?.input === 610));

    // After MidsceneStepRunner disconnects CDP, the host live page MUST still be open with all state preserved!
    const pageAfter = manager.getLivePage(handle.sessionId);
    assert.ok(pageAfter && !pageAfter.isClosed(), 'host page must remain open after Midscene CDP disconnect');
    const afterState = await pageAfter.evaluate(() => ({
      cookie: document.cookie,
      storage: localStorage.getItem('qa_token'),
      scrollY: window.scrollY,
      heading: document.getElementById('headline')?.textContent ?? '',
    }));
    assert.match(afterState.cookie, /qa_session=alive_42/);
    assert.equal(afterState.storage, 'persisted_local_state');
    assert.equal(afterState.scrollY, 900);
    assert.equal(afterState.heading, 'TRMS AI Chatbot Opened');

    // Finalize session: uploads continuous console.ndjson & network.ndjson and verifies ODR closure.
    const finalized = await manager.finalizeSession(handle);
    assert.equal(finalized.closureVerified, true, 'ODR local Chromium closure must be verified');
    assert.equal(manager.activeSessionCount(), 0);

    const consoleEvidence = await evidence.get(job.teamId, job.runId, CONSOLE_NDJSON_FILE);
    const networkEvidence = await evidence.get(job.teamId, job.runId, NETWORK_NDJSON_FILE);
    assert.ok(consoleEvidence, 'host-owned console.ndjson must be uploaded');
    assert.ok(networkEvidence, 'host-owned network.ndjson must be uploaded');
    assert.match(new TextDecoder().decode(consoleEvidence.bytes), /shared-session-ready/);
    assert.match(new TextDecoder().decode(networkEvidence.bytes), /network\.request/);
  } finally {
    await manager.sweepSession('run-55555555-5555-5555-5555-555555555555').catch(() => {});
    server.close();
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('Bug 2: MidsceneStepRunner tolerates missing PR check evidence owner on synthetic Discovery turns', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-midscene-missing-owner-'));
  let fallbackFrames = 0;
  const fakePage = {
    url: () => 'https://example.com/',
    isClosed: () => false,
    screenshot: async () => Buffer.from('fake-png-bytes'),
    goto: async () => null,
    waitForLoadState: async () => {},
    evaluate: async () => undefined,
  };
  const failingEvidence = {
    put: async () => {
      throw new Error('PR check evidence owner not found');
    },
    get: async () => null,
    list: async () => [],
  };
  const runner = new MidsceneStepRunner({
    endpointResolver: {
      resolveEndpoint: () => ({ cdpEndpoint: 'ws://127.0.0.1:9999/devtools/browser/fake' }),
    },
    launcher: {
      connectOverCDP: async () => ({
        contexts: () => [{ pages: () => [fakePage], newPage: async () => fakePage }],
        close: async () => {},
      }) as never,
    },
    createAgent: () => ({
      aiAct: async () => {},
      aiAssert: async () => {},
      destroy: async () => {},
    }),
    evidence: failingEvidence as never,
    env: {
      MIDSCENE_MODEL_API_KEY: 'local',
      MIDSCENE_MODEL_NAME: 'qwen2.5-vl',
      MIDSCENE_MODEL_BASE_URL: 'http://127.0.0.1:11434/v1',
    },
    recordFallbackFrame: () => {
      fallbackFrames += 1;
    },
  });
  try {
    const summary = await runner.runStep({
      session: {
        sessionId: 'sess-missing-owner',
        leaseId: 'lease-1',
        runId: 'exp-synthetic-1',
        teamId: 'wsp-1',
        lane: 'real',
        stickyTaskQueue: 'qaarmy-session-w1',
        endpointRef: 'local-chromium:lease-1',
        targetOrigin: 'https://example.com',
        viewport: { width: 1280, height: 720 },
        recordingStartEpochMs: Date.now() - 1000,
        expiresAtEpochMs: Date.now() + 60_000,
      },
      job: {
        runId: 'exp-synthetic-1',
        teamId: 'wsp-1',
        targetUrl: 'https://example.com/',
        steps: [{ type: 'act', title: 'Click Pricing' }],
      } as never,
      stepOrdinal: 1,
      stepId: 'step-1',
      step: { type: 'act', title: 'Click Pricing' },
      attempt: 1,
      runner: 'midscene',
      userRef: null,
    });
    assert.equal(summary.status, 'PASSED');
    assert.equal(summary.screenshotKey, undefined);
    assert.equal(fallbackFrames, 1, 'fallback frame must still be recorded even when evidence owner row is absent');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('Bug 4: findPrimaryReportStep picks terminal ASSERTION_FAILED over earlier caught waitFor POLICY_DENIED', () => {
  const report = {
    schemaVersion: '1',
    run: {
      status: 'failed',
      errors: [],
      results: [
        {
          kind: 'test',
          selected: true,
          status: 'failed',
          attempts: [
            {
              status: 'failed',
              steps: [
                {
                  id: 's1',
                  index: 1,
                  kind: 'agent',
                  api: 'agent.waitFor',
                  label: 'waitFor',
                  status: 'failed',
                  error: { code: 'POLICY_DENIED', message: 'pixel evidence is unavailable (UNSUPPORTED_CAPABILITY)' },
                },
                {
                  id: 's2',
                  index: 2,
                  kind: 'agent',
                  api: 'agent.assert',
                  label: 'assert',
                  status: 'failed',
                  error: { code: 'ASSERTION_FAILED', message: 'Modal text not visible' },
                },
              ],
            },
          ],
        },
      ],
    },
  };
  const primary = findPrimaryReportStep(report as never);
  assert.equal(primary?.id, 's2');
  assert.deepEqual(
    classifyE2eStepFailure({
      stepType: 'assert',
      reportStatus: primary?.status,
      verdict: 'FAILED',
      error: primary?.error,
    }),
    { status: 'FAILED', failureCode: 'ASSERTION_FAILED', reason: 'Modal text not visible' },
  );
});

test('Bug 3: Persistent E2eStepRunner preserves in-page modal DOM state across steps without about:blank reload', async () => {
  const workflowPkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const workDir = mkdtempSync(join(tmpdir(), 'qa-persistent-e2e-modal-'));
  const server = createServer((req, res) => {
    if (req.url === '/modal-page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><title>Modal Persistence Check</title></head>
  <body>
    <button id="open-modal" onclick="const d=document.createElement('div');d.id='case-modal';d.textContent='TRMS Modal Alive';document.body.appendChild(d);">Open Modal</button>
  </body>
</html>`);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const port = (server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${port}`;
  const evidence = new MemoryEvidenceStore();
  const manager = new LocalChromiumSessionManager({
    workDir,
    evidence,
    workerId: 'test-persistent-modal',
  });
  const runner = new E2eStepRunner({
    e2eRoot: workflowPkgRoot,
    projectDir: join(workflowPkgRoot, 'e2e', 'web'),
    workDir,
    endpointResolver: manager,
    getLivePage: (id) => manager.getLivePage(id),
    evidence,
    persistentServer: true,
    stepTimeoutMs: 30_000,
  });
  const job = {
    runId: 'run-modal-persist-0001',
    teamId: 'wsp-modal',
    testId: 'tst-modal',
    platform: 'web' as const,
    targetUrl: `${origin}/modal-page`,
    steps: [
      { type: 'act' as const, title: 'Open modal', selector: '#open-modal' },
      { type: 'assert' as const, title: 'Verify modal persists', selector: '#case-modal' },
    ],
  };
  let handle: SessionHandle | undefined;
  try {
    handle = await manager.openSession({ job: job as never, lane: 'real', attemptId: 'a1' });
    const step1 = await runner.runStep({
      session: handle,
      job: job as never,
      stepOrdinal: 1,
      stepId: 'step-1',
      step: job.steps[0]!,
      attempt: 1,
      runner: 'e2e',
      userRef: null,
    });
    assert.equal(step1.status, 'PASSED', `step 1 failed: ${step1.reason}`);

    const step2 = await runner.runStep({
      session: handle,
      job: job as never,
      stepOrdinal: 2,
      stepId: 'step-2',
      step: job.steps[1]!,
      attempt: 1,
      runner: 'e2e',
      userRef: null,
    });
    assert.equal(step2.status, 'PASSED', `step 2 failed (modal lost!): ${step2.reason}`);

    const liveText = await manager.getLivePage(handle.sessionId)?.evaluate(() => document.getElementById('case-modal')?.textContent ?? '');
    assert.equal(liveText, 'TRMS Modal Alive');
  } finally {
    if (handle) {
      await runner.closeSession(handle.sessionId).catch(() => {});
      await manager.finalizeSession(handle).catch(() => {});
    } else {
      await runner.closeAll().catch(() => {});
    }
    server.close();
    rmSync(workDir, { recursive: true, force: true });
  }
});
