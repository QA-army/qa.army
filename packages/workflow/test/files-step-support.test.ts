// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Browser, BrowserContext, Page } from '@qa-army/runner/midscene';
import type { RunJob } from '../src/runs/engine.ts';
import { MemoryEvidenceStore } from '../src/runs/evidence.ts';
import { plainLanguagePlan } from '../src/runs/plain-language.ts';
import { E2eStepRunner } from '../src/runs/e2e/step-runner.ts';
import { MidsceneStepRunner, type MidsceneAgentLike } from '../src/runs/midscene/engine.ts';
import { assertSafeSessionHandle, type SessionEndpointResolver, type StepRunEventV2 } from '../src/runs/session-handle.ts';

function makeJob(overrides: Partial<RunJob> = {}): RunJob {
  return {
    runId: 'run-11111111-1111-1111-1111-111111111111',
    teamId: '22222222-2222-2222-2222-222222222222',
    projectId: '33333333-3333-3333-3333-333333333333',
    testId: '44444444-4444-4444-4444-444444444444',
    testTitle: 'Upload receipt CSV',
    steps: [
      { type: 'files', title: 'Upload receipt CSV', fileIds: [] },
      { type: 'assert', title: 'Verify receipt uploaded' },
    ],
    platform: 'web',
    deviceModel: 'desktop',
    executionMode: 'fast',
    targetUrl: 'https://files.example.test/',
    viewport: { width: 1440, height: 900 },
    ...overrides,
  };
}

test('plainLanguagePlan accepts files steps without STEP_UNSUPPORTED', () => {
  const plan = plainLanguagePlan(makeJob());
  assert.deepEqual(plan.steps, [
    { type: 'files', title: 'Upload receipt CSV' },
    { type: 'assert', title: 'Verify receipt uploaded' },
  ]);
});

test('E2eStepRunner maps files steps into QAARMY_PLAN_FILE without throwing STEP_UNSUPPORTED', async () => {
  const root = mkdtempSync(join(tmpdir(), 'qa-e2e-files-'));
  const e2eWeb = join(root, 'e2e', 'web');
  mkdirSync(join(e2eWeb, 'tests', 'workspace'), { recursive: true });
  writeFileSync(join(e2eWeb, 'tests', 'workspace', 'plain-language.e2e.ts'), '');

  let capturedPlanSteps: Array<{ type: string; title: string }> = [];
  const runner = new E2eStepRunner({
    e2eRoot: root,
    workDir: join(root, 'work'),
    persistentServer: false,
    endpointResolver: {
      async resolveEndpoint() {
        return { cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/test' };
      },
    },
    evidence: new MemoryEvidenceStore(),
    spawn(_cmd, _args, opts) {
      const planFile = opts.env?.QAARMY_PLAN_FILE;
      if (planFile) {
        const parsed = JSON.parse(readFileSync(planFile, 'utf8')) as { steps: Array<{ type: string; title: string }> };
        capturedPlanSteps = parsed.steps;
      }
      const outDir = opts.env?.E2E_OUTPUT ?? join(root, 'out');
      mkdirSync(outDir, { recursive: true });
      writeFileSync(
        join(outDir, 'report.json'),
        JSON.stringify({
          schemaVersion: 'report-1',
          run: {
            id: 'r1',
            status: 'passed',
            exitCode: 0,
            errors: [],
            results: [
              {
                testId: 'plain-language',
                kind: 'test',
                selected: true,
                titlePath: ['plain-language'],
                file: 'tests/workspace/plain-language.e2e.ts',
                status: 'passed',
                attempts: [
                  {
                    index: 0,
                    status: 'passed',
                    startedAt: '2026-12-20T00:00:00.000Z',
                    durationMs: 25,
                    artifacts: [],
                    steps: [
                      {
                        id: 's1',
                        index: 0,
                        kind: 'agent',
                        api: 'agent.act',
                        label: 'Upload receipt CSV',
                        status: 'passed',
                        startedAt: '2026-12-20T00:00:00.000Z',
                        durationMs: 25,
                        artifacts: [],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        }),
      );
      return 0;
    },
  });

  try {
    const session = assertSafeSessionHandle({
      sessionId: 'sess_files_1',
      leaseId: 'lease_files_1',
      runId: 'run-11111111-1111-1111-1111-111111111111',
      teamId: '22222222-2222-2222-2222-222222222222',
      lane: 'real',
      stickyTaskQueue: 'qaarmy-session-files',
      endpointRef: 'local-chromium:lease_files_1',
      provider: 'local-chromium',
      device: { provider: 'OpenDeviceRouter', name: 'Chromium', os: 'linux', kind: 'browser' },
      viewport: { width: 1440, height: 900 },
      recordingStartEpochMs: 1_700_000_000_000,
      targetOrigin: 'https://files.example.test',
    });

    const summary = await runner.runStep(
      {
        session,
        job: makeJob(),
        stepOrdinal: 1,
        stepId: 'step-1',
        step: { type: 'files', title: 'Upload receipt CSV', fileIds: [] },
        attempt: 1,
        runner: 'e2e',
        userRef: null,
      },
      { signal: new AbortController().signal, timeoutMs: 15_000 },
    );

    assert.equal(summary.status, 'PASSED');
    assert.deepEqual(capturedPlanSteps, [{ type: 'files', title: 'Upload receipt CSV' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('MidsceneStepRunner executes files steps via filechooser/setInputFiles and cleans up temp fixture', async () => {
  const attachedPaths: string[] = [];
  const listeners = new Map<string, Array<(payload: unknown) => void>>();

  const fakePage = {
    isClosed: () => false,
    url: () => 'https://files.example.test/',
    screenshot: async () => Buffer.from('png-bytes'),
    waitForLoadState: async () => undefined,
    on: (event: string, fn: (payload: unknown) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
    off: (event: string, fn: (payload: unknown) => void) => {
      const list = listeners.get(event) ?? [];
      listeners.set(event, list.filter((f) => f !== fn));
    },
    locator: () => ({
      count: async () => 1,
      first: () => ({
        setInputFiles: async (filePath: string) => {
          attachedPaths.push(filePath);
          assert.equal(existsSync(filePath), true);
          assert.match(filePath, /sample\.csv$/);
        },
      }),
    }),
  } as unknown as Page;

  const fakeContext = {
    pages: () => [fakePage],
  } as unknown as BrowserContext;

  const fakeBrowser = {
    contexts: () => [fakeContext],
    close: async () => undefined,
    disconnect: async () => undefined,
  } as unknown as Browser;

  const events: StepRunEventV2[] = [];
  const runner = new MidsceneStepRunner({
    endpointResolver: {
      async resolveEndpoint() {
        return { cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/test' };
      },
    } satisfies SessionEndpointResolver,
    evidence: new MemoryEvidenceStore(),
    env: { GEMINI_API_KEY: 'test-gemini-key' },
    launcher: {
      connectOverCDP: async () => fakeBrowser,
    },
    createAgent: () =>
      ({
        aiAct: async () => ({}),
        aiAssert: async () => ({}),
        destroy: async () => undefined,
      }) satisfies MidsceneAgentLike,
  });

  const session = assertSafeSessionHandle({
    sessionId: 'sess_midscene_files_1',
    leaseId: 'lease_midscene_files_1',
    runId: 'run-11111111-1111-1111-1111-111111111111',
    teamId: '22222222-2222-2222-2222-222222222222',
    lane: 'real',
    stickyTaskQueue: 'qaarmy-session-files',
    endpointRef: 'local-chromium:lease_midscene_files_1',
    provider: 'local-chromium',
    device: { provider: 'OpenDeviceRouter', name: 'Chromium', os: 'linux', kind: 'browser' },
    viewport: { width: 1440, height: 900 },
    recordingStartEpochMs: 1_700_000_000_000,
    targetOrigin: 'https://files.example.test',
  });

  const summary = await runner.runStep(
    {
      session,
      job: makeJob(),
      stepOrdinal: 1,
      stepId: 'step-1',
      step: { type: 'files', title: 'Upload receipt CSV', fileIds: [] },
      attempt: 1,
      runner: 'midscene',
      userRef: null,
    },
    {
      signal: new AbortController().signal,
      timeoutMs: 15_000,
      onEvent: async (event) => {
        events.push(event);
      },
    },
  );

  assert.equal(summary.status, 'PASSED');
  assert.equal(attachedPaths.length, 1);
  assert.equal(existsSync(attachedPaths[0]!), false, 'Temp fixture directory should be cleaned up in finally');
  assert.ok(events.some((e) => e.type === 'TYPE' && e.phase === 'COMPLETED' && e.outcome === 'PASSED'));
});

test('MidsceneStepRunner awaits async filechooser.setFiles before cleaning up temp fixture and propagates chooser errors', async () => {
  let chooserCompleted = false;
  let fixtureAliveDuringAsyncSetFiles = false;
  let seenPath = '';
  let shouldFailChooser = false;
  const listeners = new Map<string, Array<(payload: unknown) => void>>();

  const fakePage = {
    isClosed: () => false,
    url: () => 'https://files.example.test/',
    screenshot: async () => Buffer.from('png-bytes'),
    waitForLoadState: async () => undefined,
    on: (event: string, fn: (payload: unknown) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
    off: (event: string, fn: (payload: unknown) => void) => {
      const list = listeners.get(event) ?? [];
      listeners.set(event, list.filter((f) => f !== fn));
    },
    locator: () => ({
      count: async () => 0,
    }),
  } as unknown as Page;

  const fakeContext = { pages: () => [fakePage] } as unknown as BrowserContext;
  const fakeBrowser = {
    contexts: () => [fakeContext],
    close: async () => undefined,
    disconnect: async () => undefined,
  } as unknown as Browser;

  const runner = new MidsceneStepRunner({
    endpointResolver: {
      async resolveEndpoint() {
        return { cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/test' };
      },
    } satisfies SessionEndpointResolver,
    evidence: new MemoryEvidenceStore(),
    env: { GEMINI_API_KEY: 'test-gemini-key' },
    launcher: { connectOverCDP: async () => fakeBrowser },
    createAgent: () =>
      ({
        aiAct: async () => {
          for (const fn of listeners.get('filechooser') ?? []) {
            fn({
              setFiles: async (filePath: string) => {
                seenPath = filePath;
                await new Promise((r) => setTimeout(r, 25));
                fixtureAliveDuringAsyncSetFiles = existsSync(filePath);
                if (shouldFailChooser) {
                  throw new Error('Chooser rejected file');
                }
                chooserCompleted = true;
              },
            });
          }
          return {};
        },
        aiAssert: async () => ({}),
        destroy: async () => undefined,
      }) satisfies MidsceneAgentLike,
  });

  const session = assertSafeSessionHandle({
    sessionId: 'sess_midscene_chooser_1',
    leaseId: 'lease_midscene_chooser_1',
    runId: 'run-11111111-1111-1111-1111-111111111111',
    teamId: '22222222-2222-2222-2222-222222222222',
    lane: 'real',
    stickyTaskQueue: 'qaarmy-session-files',
    endpointRef: 'local-chromium:lease_midscene_chooser_1',
    provider: 'local-chromium',
    device: { provider: 'OpenDeviceRouter', name: 'Chromium', os: 'linux', kind: 'browser' },
    viewport: { width: 1440, height: 900 },
    recordingStartEpochMs: 1_700_000_000_000,
    targetOrigin: 'https://files.example.test',
  });

  const okSummary = await runner.runStep(
    {
      session,
      job: makeJob(),
      stepOrdinal: 1,
      stepId: 'step-1',
      step: { type: 'files', title: 'Upload receipt CSV', fileIds: [] },
      attempt: 1,
      runner: 'midscene',
      userRef: null,
    },
    { signal: new AbortController().signal, timeoutMs: 15_000 },
  );
  assert.equal(okSummary.status, 'PASSED');
  assert.equal(chooserCompleted, true);
  assert.equal(fixtureAliveDuringAsyncSetFiles, true, 'Temp fixture must stay alive until async chooser.setFiles resolves');
  assert.equal(existsSync(seenPath), false, 'Temp fixture must be cleaned up after completion');

  shouldFailChooser = true;
  const errSummary = await runner.runStep(
    {
      session,
      job: makeJob(),
      stepOrdinal: 1,
      stepId: 'step-1',
      step: { type: 'files', title: 'Upload receipt CSV', fileIds: [] },
      attempt: 1,
      runner: 'midscene',
      userRef: null,
    },
    { signal: new AbortController().signal, timeoutMs: 15_000 },
  );
  assert.equal(errSummary.status, 'BLOCKED');
  assert.match(errSummary.reason ?? '', /Chooser rejected file/);
});
