import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import { liveViewHiddenFor, resolveEffectiveCapturePolicy } from '../src/runs/e2e/device-engine.ts';
import { VIDEO_FILE } from '../src/runs/e2e/evidence.ts';
import type { RunJob } from '../src/runs/engine.ts';
import { MemoryEvidenceStore } from '../src/runs/evidence.ts';
import { MidsceneDeviceEngine } from '../src/runs/midscene/engine.ts';

const job = (steps: { type: string; title?: string }[], extra: Partial<RunJob> = {}) =>
  ({
    runId: '11111111-1111-1111-1111-111111111111',
    teamId: '22222222-2222-2222-2222-222222222222',
    projectId: '33333333-3333-3333-3333-333333333333',
    testId: '44444444-4444-4444-4444-444444444444',
    testTitle: 'Policy test',
    platform: 'web',
    deviceModel: 'desktop',
    executionMode: 'fast',
    targetUrl: 'https://example.test/',
    steps,
    ...extra,
  }) as unknown as RunJob;

test('Live View stays on for sign-in, sign-up and OTP Runs, whose recording is kept', () => {
  for (const type of ['signup', 'verify_otp']) {
    const policy = resolveEffectiveCapturePolicy(job([{ type: 'navigate' }, { type }]));
    assert.equal(policy, 'SANITIZED_FULL_CHROME');
    assert.equal(liveViewHiddenFor(policy), false, `${type} keeps Live View`);
  }
  assert.equal(liveViewHiddenFor(resolveEffectiveCapturePolicy(job([{ type: 'login' }], { capturePolicy: 'STANDARD' } as Partial<RunJob>))), false);
  assert.equal(liveViewHiddenFor(resolveEffectiveCapturePolicy(job([], { disposableInbox: true } as unknown as Partial<RunJob>))), false);
  assert.equal(liveViewHiddenFor('STANDARD'), false);
  assert.equal(liveViewHiddenFor(undefined), false);
});

test('Live View is hidden only for a Run that keeps no video (a sign-in link step)', () => {
  const policy = resolveEffectiveCapturePolicy(job([{ type: 'verify_link' }]));
  assert.equal(policy, 'ENTIRE_ATTEMPT_NO_VIDEO');
  assert.equal(liveViewHiddenFor(policy), true);
});

test('LocalChromiumSessionManager disables video and Live View for verify_link even when capturePolicy is unset', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-session-policy-'));
  try {
    const launchOpts: Array<Record<string, unknown>> = [];
    let publisherStarts = 0;
    const fakePage = {
      isClosed: () => false,
      on: () => {},
      screenshot: async () => Buffer.from([137, 80, 78, 71]),
      url: () => 'https://example.test/',
    };
    const fakeContext = {
      pages: () => [fakePage],
      newPage: async () => fakePage,
      on: () => {},
      close: async () => {},
    };
    const manager = new LocalChromiumSessionManager({
      workDir,
      evidence: new MemoryEvidenceStore(),
      acquireBrowser: async (_root, _meta, opts) => {
        launchOpts.push(opts as Record<string, unknown>);
        opts?.onContext?.(fakeContext as never);
        return {
          id: `lease_${launchOpts.length}`,
          handle: () => ({ cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/test' }),
          release: async () => ({ closure: { status: 'verified' } }),
        } as never;
      },
      startLiveFramePublisher: async () => {
        publisherStarts += 1;
        return { stop: async () => {} };
      },
    });

    const verifyLinkHandle = await manager.openSession({ job: job([{ type: 'act', title: 'Open' }, { type: 'verify_link', title: 'Verify email link' }]) });
    assert.equal(launchOpts[0]?.recordVideo, undefined);
    assert.equal(publisherStarts, 0);
    await manager.finalizeSession(verifyLinkHandle);

    const signupHandle = await manager.openSession({ job: job([{ type: 'signup', title: 'Sign up' }]) });
    assert.notEqual(launchOpts[1]?.recordVideo, undefined);
    assert.equal(publisherStarts, 1);
    await manager.finalizeSession(signupHandle);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('MidsceneDeviceEngine suppresses video, Live View frames, and live activity for verify_link and ENTIRE_ATTEMPT_NO_VIDEO', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-midscene-policy-'));
  try {
    for (const runJob of [
      job([{ type: 'verify_link', title: 'Open sign-in link' }], { runId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }),
      job([{ type: 'act', title: 'Click button' }], { runId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', capturePolicy: 'ENTIRE_ATTEMPT_NO_VIDEO' }),
    ]) {
      let liveFrames = 0;
      let liveCapabilities = 0;
      let liveActivities = 0;
      const baseEvidence = new MemoryEvidenceStore();
      const evidence = Object.assign(baseEvidence, {
        putLiveFrame: async () => {
          liveFrames += 1;
          return true;
        },
        putLiveCapability: async () => {
          liveCapabilities += 1;
        },
        putLiveActivity: async () => {
          liveActivities += 1;
        },
      });
      let contextOpts: Record<string, unknown> | undefined;
      const fakePage = {
        url: () => 'https://example.test/',
        goto: async () => {},
        waitForLoadState: async () => {},
        screenshot: async () => Buffer.from([137, 80, 78, 71]),
        on: () => {},
      };
      const fakeContext = {
        pages: () => [fakePage],
        newPage: async () => fakePage,
        on: () => {},
        close: async () => {},
      };
      const engine = new MidsceneDeviceEngine({
        evidence,
        workDir,
        ffmpeg: 'false',
        needsUser: false,
        env: { MIDSCENE_MODEL_API_KEY: 'k', MIDSCENE_MODEL_NAME: 'm' },
        farm: {
          preflight: async () => {},
          prepare: async () => ({
            sessionId: 's',
            target: 'web',
            device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'real' },
            appRef: 'https://example.test/',
            env: {},
            liveView: { provider: 'hyperbrowser', url: 'https://live.example.test', viewport: { width: 1280, height: 720 } },
            release: async () => {},
          }),
          sweep: async () => {},
          collect: async () => {},
          scrubEnv: (env: object) => env,
        } as never,
        launcher: {
          launch: async () => ({
            newContext: async (opts: Record<string, unknown>) => {
              contextOpts = opts;
              return fakeContext;
            },
            close: async () => {},
          }),
        } as never,
        createAgent: () => ({ aiAct: async () => {}, aiAssert: async () => {}, destroy: async () => {} }),
      });

      const res = await engine.execute(runJob, {
        attempt: 1,
        signal: new AbortController().signal,
        userRef: null,
        record: async () => {},
        onStepResult: async () => {},
      } as never);
      assert.equal(res.output.result, 'PASS');
      assert.equal(contextOpts?.recordVideo, undefined);
      assert.equal(liveFrames, 0);
      assert.equal(liveCapabilities, 0);
      assert.equal(liveActivities, 0);
      assert.equal(await baseEvidence.get(runJob.teamId, runJob.runId, VIDEO_FILE), null);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('MidsceneDeviceEngine populates fallback error wording when a step throws a whitespace-only message', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-midscene-ws-'));
  try {
    for (const blankMessage of ['', ' ', '\n\t']) {
      const fakePage = {
        url: () => 'https://example.test/',
        goto: async () => {},
        waitForLoadState: async () => {},
        screenshot: async () => Buffer.from([137, 80, 78, 71]),
        on: () => {},
      };
      const fakeContext = {
        pages: () => [fakePage],
        newPage: async () => fakePage,
        on: () => {},
        close: async () => {},
      };
      const engine = new MidsceneDeviceEngine({
        evidence: new MemoryEvidenceStore(),
        workDir,
        ffmpeg: 'false',
        needsUser: false,
        env: { MIDSCENE_MODEL_API_KEY: 'k', MIDSCENE_MODEL_NAME: 'm' },
        farm: {
          preflight: async () => {},
          prepare: async () => ({
            sessionId: 's',
            target: 'web',
            device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'real' },
            appRef: 'https://example.test/',
            env: {},
            release: async () => {},
          }),
          sweep: async () => {},
          collect: async () => {},
          scrubEnv: (env: object) => env,
        } as never,
        launcher: {
          launch: async () => ({
            newContext: async () => fakeContext,
            close: async () => {},
          }),
        } as never,
        createAgent: () => ({
          aiAct: async () => {
            throw new Error(blankMessage);
          },
          aiAssert: async () => {},
          destroy: async () => {},
        }),
      });

      const res = await engine.execute(job([{ type: 'act', title: 'Click submit' }], { runId: 'cccccccc-cccc-cccc-cccc-cccccccccccc' }), {
        attempt: 1,
        signal: new AbortController().signal,
        userRef: null,
        record: async () => {},
        onStepResult: async () => {},
      } as never);
      assert.equal(res.output.result, 'BLOCKED');
      assert.equal(res.stepResults[0]?.status, 'failed');
      assert.ok(res.stepResults[0]?.error?.trim(), `expected non-empty fallback error for ${JSON.stringify(blankMessage)}`);
      assert.match(res.stepResults[0]!.error!, /stopped without an error message/);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
