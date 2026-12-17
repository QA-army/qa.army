import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { previewBuild } from '../src/devices/local-chromium/farm.ts';
import type { DeviceFarm, FarmSession } from '../src/devices/farm.ts';
import { EngineError, type EngineContext, type RunJob } from '../src/runs/engine.ts';
import { MemoryEvidenceStore } from '../src/runs/evidence.ts';
import { E2eDeviceEngine } from '../src/runs/e2e/device-engine.ts';
import { MidsceneDeviceEngine } from '../src/runs/midscene/engine.ts';

function makeLoginJob(runId: string): RunJob {
  return {
    runId,
    teamId: 'wsp_11111111111111111111111111111111',
    projectId: 'prj_22222222222222222222222222222222',
    testId: 'tst_33333333333333333333333333333333',
    testTitle: 'Authenticated workspace login',
    steps: [
      { id: 'stp_1', type: 'login', title: 'Sign in', order: 1 },
      { id: 'stp_2', type: 'assert', title: 'Dashboard visible', order: 2 },
    ],
    platform: 'web',
    deviceModel: 'desktop',
    executionMode: 'fast',
    targetUrl: 'https://example.test/',
  };
}

function makeFakeE2eRoot(root: string): string {
  const testFile = join(root, 'e2e/mobile/tests/workspace/plain-language.e2e.ts');
  mkdirSync(join(root, 'e2e/mobile/tests/workspace'), { recursive: true });
  writeFileSync(testFile, '// test placeholder\n', 'utf8');
  return root;
}

function makeStubFarm(): DeviceFarm {
  const session: FarmSession = {
    sessionId: 'ses_test',
    target: 'web-chromium',
    device: { provider: 'local', name: 'local-chromium', os: 'linux', kind: 'virtual' },
    appRef: 'https://example.test/',
    env: { QAARMY_TARGET_URL: 'https://example.test/' },
    release: async () => {},
  };
  return {
    name: 'stub-farm',
    preflight: async () => {},
    prepare: async () => session,
    collect: async () => {},
    sweep: async () => {},
    scrubEnv: (env) => ({ ...env }),
  };
}

function makeEngineContext(userRef: string | null): EngineContext {
  return {
    attempt: 1,
    signal: new AbortController().signal,
    userRef,
    record: async () => {},
  };
}

test('E2eDeviceEngine awaits async user(ref) before setting QAARMY_USER_EMAIL and QAARMY_USER_PASSWORD', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-e2e-async-user-'));
  try {
    const e2eRoot = makeFakeE2eRoot(join(workDir, 'e2e-root'));
    let capturedEnv: Record<string, string | undefined> | undefined;
    const engine = new E2eDeviceEngine({
      e2eRoot,
      farm: makeStubFarm(),
      build: async () => previewBuild({ targetUrl: 'https://example.test/' }),
      user: async (ref) => {
        await new Promise((r) => setTimeout(r, 5));
        assert.equal(ref, 'ta:wsp_1:prj_2:tac_3');
        return { email: 'leased@example.test', password: 'pw-leased-secret', otp: '123456' };
      },
      needsUser: true,
      evidence: new MemoryEvidenceStore(),
      workDir,
      doctor: async () => ({
        exit: 0,
        stdout: JSON.stringify({ schemaVersion: 'doctor-1', checks: [{ id: 'model', status: 'pass' }] }),
      }),
      spawn: async (_cmd, _args, opts) => {
        capturedEnv = opts.env;
        return 2;
      },
    });

    await assert.rejects(
      () => engine.execute(makeLoginJob('run_async_user_1'), makeEngineContext('ta:wsp_1:prj_2:tac_3')),
      (err: unknown) => err instanceof EngineError && err.code === 'E2E_CONFIG_INVALID',
    );
    assert.equal(capturedEnv?.QAARMY_USER_EMAIL, 'leased@example.test');
    assert.equal(capturedEnv?.QAARMY_USER_PASSWORD, 'pw-leased-secret');
    assert.equal(capturedEnv?.QAARMY_USER_OTP, '123456');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('E2eDeviceEngine throws TEST_USER_UNAVAILABLE when async user(ref) resolves undefined', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-e2e-async-miss-'));
  try {
    const e2eRoot = makeFakeE2eRoot(join(workDir, 'e2e-root'));
    let farmPrepared = false;
    const farm = makeStubFarm();
    const engine = new E2eDeviceEngine({
      e2eRoot,
      farm: {
        ...farm,
        prepare: async (job, build) => {
          farmPrepared = true;
          return farm.prepare(job, build);
        },
      },
      build: async () => previewBuild({ targetUrl: 'https://example.test/' }),
      user: async () => undefined,
      needsUser: true,
      evidence: new MemoryEvidenceStore(),
      workDir,
    });

    await assert.rejects(
      () => engine.execute(makeLoginJob('run_async_user_2'), makeEngineContext('ta:wsp_1:prj_2:tac_3')),
      (err: unknown) => err instanceof EngineError && err.code === 'TEST_USER_UNAVAILABLE',
    );
    assert.equal(farmPrepared, false);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('MidsceneDeviceEngine awaits async user(ref) and throws TEST_USER_UNAVAILABLE when resolved undefined', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-midscene-async-user-'));
  try {
    let farmPrepared = false;
    const farm = makeStubFarm();
    const missingEngine = new MidsceneDeviceEngine({
      farm: {
        ...farm,
        prepare: async (job, build) => {
          farmPrepared = true;
          return farm.prepare(job, build);
        },
      },
      evidence: new MemoryEvidenceStore(),
      workDir,
      env: { MIDSCENE_MODEL_API_KEY: 'test-key', MIDSCENE_MODEL_NAME: 'test-model' },
      needsUser: true,
      user: async () => {
        await new Promise((r) => setTimeout(r, 5));
        return undefined;
      },
    });

    await assert.rejects(
      () => missingEngine.execute(makeLoginJob('run_async_midscene_1'), makeEngineContext('ta:wsp_1:prj_2:tac_3')),
      (err: unknown) => err instanceof EngineError && err.code === 'TEST_USER_UNAVAILABLE',
    );
    assert.equal(farmPrepared, false);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
