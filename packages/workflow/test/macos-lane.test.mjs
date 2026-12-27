import test from 'node:test';
import assert from 'node:assert/strict';
import { MacosDesktopFarm, MacosHermesEngine, taskQueueForAdapter } from '../dist/index.js';

test('MacosDesktopFarm validates Darwin host, scrubs secrets, prepares .dmg/.pkg targets, and verifies odr sweep', async () => {
  const sweptRunIds = [];
  const farm = new MacosDesktopFarm({
    workDir: '/tmp/qa-macos-test',
    detectHost: async () => ({
      platform: 'darwin',
      arch: 'arm64',
      appleSilicon: true,
      macosVersion: '15.4',
      hermesAvailable: true,
      hermesVersion: '0.21.1',
      odrAvailable: true,
      probeDurationMs: 1,
    }),
    sweepOdr: async ({ runId }) => {
      sweptRunIds.push(runId);
      return { closureStatus: 'verified', swept: 1, unverified: 0 };
    },
  });

  await farm.preflight();
  const scrubbed = farm.scrubEnv({
    PATH: '/usr/bin',
    APPLE_TESTFLIGHT_P8: 'secret-p8',
    FIREBASE_TOKEN: 'secret-fad',
    OPENAI_API_KEY: 'secret-openai',
    QA_ARMY_API_KEY: 'secret-qa',
  });
  assert.deepEqual(scrubbed, { PATH: '/usr/bin' });

  const session = await farm.prepare(
    {
      runId: 'run_mac_1',
      teamId: 'wsp_1',
      projectId: 'prj_1',
      testId: 'tst_1',
      testTitle: 'Launch QAStudio on macOS',
      steps: [{ id: 'stp_1', type: 'act', title: 'Open app', instruction: 'Open app', disabled: false }],
      platform: 'desktop',
      deviceModel: 'desktop-macos-arm64',
      executionMode: 'fast',
      targetUrl: null,
      runner: 'hermes',
      desktopTarget: {
        profileId: 'desktop-macos-arm64',
        bundleId: 'army.qa.desktop',
        buildFilename: 'QAStudio.dmg',
        buildSource: 'apple_testflight',
      },
    },
    {
      app: 'army.qa.desktop',
      appId: 'prj_1',
      displayVersion: '1.0.0',
      buildVersion: '1',
      createTime: new Date(0).toISOString(),
      path: '/tmp/QAStudio.dmg',
      sha256: 'a'.repeat(64),
    },
  );
  assert.equal(session.target, 'desktop');
  assert.equal(session.device.provider, 'Mac mini');
  assert.equal(session.env.QA_ARMY_DESKTOP_PROFILE, 'desktop-macos-arm64');

  await farm.sweep('run_mac_1');
  assert.deepEqual(sweptRunIds, ['run_mac_1']);
});

test('MacosHermesEngine routes e2e/Midscene/Hermes and sweeps on pass and error', async () => {
  const sweeps = [];
  const farm = new MacosDesktopFarm({
    workDir: '/tmp/qa-macos-engine',
    allowHostPlatformMismatch: true,
    detectHost: async () => ({
      platform: 'darwin',
      arch: 'arm64',
      appleSilicon: true,
      macosVersion: '15.4',
      hermesAvailable: true,
      hermesVersion: '0.21.1',
      odrAvailable: true,
      probeDurationMs: 1,
    }),
    sweepOdr: async ({ runId }) => {
      sweeps.push(runId);
      return { closureStatus: 'verified', swept: 0, unverified: 0 };
    },
  });

  const engine = new MacosHermesEngine({
    farm,
    workDir: '/tmp/qa-macos-engine',
    hermesExecutor: async () => ({
      verdict: 'PASS',
      modelCalls: 2,
      stepResults: [{ stepId: 'stp_1', position: 0, title: 'Open app', type: 'act', status: 'passed', durationMs: 5 }],
    }),
  });

  const recorded = [];
  const result = await engine.execute(
    {
      runId: 'run_mac_hermes',
      teamId: 'wsp_1',
      projectId: 'prj_1',
      testId: 'tst_1',
      testTitle: 'Mac mini Hermes check',
      steps: [{ id: 'stp_1', type: 'act', title: 'Open app', instruction: 'Open app', disabled: false }],
      platform: 'desktop',
      deviceModel: 'desktop-macos-arm64',
      executionMode: 'fast',
      targetUrl: null,
      runner: 'hermes',
      desktopTarget: { profileId: 'desktop-macos-arm64', bundleId: 'army.qa.desktop', buildFilename: 'QAStudio.pkg' },
    },
    {
      signal: new AbortController().signal,
      onStepResult: async () => {},
      record: async (patch) => {
        recorded.push(patch);
      },
    },
  );
  assert.equal(result.output.result, 'PASS');
  assert.equal(recorded[0].facts.modelCalls, 2);
  assert.ok(sweeps.includes('run_mac_hermes'));
  assert.equal(taskQueueForAdapter('hermes', 'desktop'), 'tq-hermes-desktop');
  assert.equal(taskQueueForAdapter('hermes', 'macos'), 'tq-hermes-macos');

  const unconfiguredEngine = new MacosHermesEngine({ farm, workDir: '/tmp/qa-macos-engine' });
  await assert.rejects(
    unconfiguredEngine.execute(
      {
        runId: 'run_mac_missing_exec',
        teamId: 'wsp_1',
        projectId: 'prj_1',
        testId: 'tst_1',
        testTitle: 'Unconfigured fail-closed check',
        steps: [{ id: 'stp_1', type: 'act', title: 'Open app', instruction: 'Open app', disabled: false }],
        platform: 'desktop',
        deviceModel: 'desktop-macos-arm64',
        executionMode: 'fast',
        targetUrl: null,
        runner: 'hermes',
      },
      { signal: new AbortController().signal, onStepResult: async () => {} },
    ),
    (err) => err.code === 'MACOS_EXECUTOR_UNCONFIGURED' && err.retryable === false,
  );
  assert.ok(sweeps.includes('run_mac_missing_exec'));
});

test('MacosHermesEngine passes only on explicit PASS/PASSED and never turns BLOCKED or missing verdicts into PASS', async () => {
  const sweeps = [];
  const farm = new MacosDesktopFarm({
    workDir: '/tmp/qa-macos-verdicts',
    allowHostPlatformMismatch: true,
    detectHost: async () => ({
      platform: 'darwin',
      arch: 'arm64',
      appleSilicon: true,
      macosVersion: '15.4',
      hermesAvailable: true,
      hermesVersion: '0.21.1',
      odrAvailable: true,
      probeDurationMs: 1,
    }),
    sweepOdr: async ({ runId }) => {
      sweeps.push(runId);
      return { closureStatus: 'verified', swept: 0, unverified: 0 };
    },
  });

  const baseJob = (runId, runner) => ({
    runId,
    teamId: 'wsp_1',
    projectId: 'prj_1',
    testId: 'tst_1',
    testTitle: 'Mac verdict check',
    steps: [{ id: 'stp_1', type: 'act', title: 'Open app', instruction: 'Open app', disabled: false }],
    platform: 'desktop',
    deviceModel: 'desktop-macos-arm64',
    executionMode: 'fast',
    targetUrl: null,
    runner,
    desktopTarget: { profileId: 'desktop-macos-arm64' },
  });

  for (const runner of ['e2e', 'midscene', 'hermes']) {
    const blockedEngine = new MacosHermesEngine({
      farm,
      workDir: '/tmp/qa-macos-verdicts',
      [`${runner}Executor`]: async () => ({ verdict: 'BLOCKED' }),
    });
    const blockedRes = await blockedEngine.execute(baseJob(`run_blocked_${runner}`, runner), {
      signal: new AbortController().signal,
      onStepResult: async () => {},
    });
    assert.equal(blockedRes.output.result, 'BLOCKED');
    assert.ok(sweeps.includes(`run_blocked_${runner}`));

    const missingEngine = new MacosHermesEngine({
      farm,
      workDir: '/tmp/qa-macos-verdicts',
      [`${runner}Executor`]: async () => ({}),
    });
    await assert.rejects(
      missingEngine.execute(baseJob(`run_missing_${runner}`, runner), {
        signal: new AbortController().signal,
        onStepResult: async () => {},
      }),
      (err) => err.code === 'MACOS_RUNNER_ERROR',
    );
    assert.ok(sweeps.includes(`run_missing_${runner}`));

    const passedEngine = new MacosHermesEngine({
      farm,
      workDir: '/tmp/qa-macos-verdicts',
      [`${runner}Executor`]: async () => ({ verdict: 'PASSED' }),
    });
    const passedRes = await passedEngine.execute(baseJob(`run_passed_${runner}`, runner), {
      signal: new AbortController().signal,
      onStepResult: async () => {},
    });
    assert.equal(passedRes.output.result, 'PASS');
  }
});
