// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bundleWorkflowCode } from '@temporalio/worker';
import * as midsceneRunner from '@qa-army/runner/midscene';
import {
  EngineError,
  LocalEvidenceStore,
  MIDSCENE_QUEUE,
  MIDSCENE_RUNNER_PATCH,
  MidsceneDeviceEngine,
  resolveMidsceneModelConfig,
} from './dist/index.js';

const PNG_HEADER = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function makeStubFarm(sweepLog) {
  return {
    name: 'stub-farm',
    async preflight() {},
    async prepare(job) {
      return {
        target: 'web',
        env: {},
        device: { provider: 'local', name: 'Chromium', os: 'Linux', kind: 'simulator' },
        appRef: job.targetUrl ?? 'https://app.example.test',
      };
    },
    async collect() {},
    async sweep(runId) {
      sweepLog.push(runId);
    },
    scrubEnv(env) {
      return env;
    },
  };
}

function makeStubLauncher() {
  let currentUrl = 'about:blank';
  const page = {
    url: () => currentUrl,
    goto: async (url) => {
      currentUrl = url;
    },
    waitForLoadState: async () => {},
    screenshot: async () => PNG_HEADER,
  };
  const context = {
    newPage: async () => page,
    close: async () => {},
  };
  const browser = {
    newContext: async () => context,
    close: async () => {},
  };
  return {
    launcher: {
      launch: async () => browser,
      connectOverCDP: async () => browser,
    },
    getUrl: () => currentUrl,
  };
}

test('@qa-army/runner/midscene exports chromium and PlaywrightAgent', () => {
  assert.equal(typeof midsceneRunner.chromium?.launch, 'function');
  assert.equal(typeof midsceneRunner.PlaywrightAgent, 'function');
  assert.equal(MIDSCENE_QUEUE, 'qaarmy-midscene');
  assert.equal(MIDSCENE_RUNNER_PATCH, 'midscene-specialist-runner-v1');
});

test('resolveMidsceneModelConfig supports explicit, local, Gemini fallback, and unset error', () => {
  assert.deepEqual(
    resolveMidsceneModelConfig({
      MIDSCENE_MODEL_API_KEY: 'sk-test',
      MIDSCENE_MODEL_NAME: 'qwen-vl-max',
      MIDSCENE_MODEL_BASE_URL: 'https://model.example.test/v1',
      MIDSCENE_MODEL_FAMILY: 'qwen2.5-vl',
    }),
    {
      MIDSCENE_MODEL_API_KEY: 'sk-test',
      MIDSCENE_MODEL_NAME: 'qwen-vl-max',
      MIDSCENE_MODEL_BASE_URL: 'https://model.example.test/v1',
      MIDSCENE_MODEL_FAMILY: 'qwen2.5-vl',
    },
  );

  assert.deepEqual(
    resolveMidsceneModelConfig({
      QA_ARMY_LOCAL_MODEL_URL: 'http://127.0.0.1:8000/v1',
      QA_ARMY_LOCAL_MODEL_NAME: 'local-vl',
      QA_ARMY_LOCAL_MODEL_FAMILY: 'vlm',
    }),
    {
      MIDSCENE_MODEL_API_KEY: 'local',
      MIDSCENE_MODEL_BASE_URL: 'http://127.0.0.1:8000/v1',
      MIDSCENE_MODEL_NAME: 'local-vl',
      MIDSCENE_MODEL_FAMILY: 'vlm',
    },
  );

  assert.deepEqual(resolveMidsceneModelConfig({ GEMINI_API_KEY: 'gem-key' }), {
    MIDSCENE_MODEL_API_KEY: 'gem-key',
    MIDSCENE_MODEL_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    MIDSCENE_MODEL_NAME: 'gemini-2.5-flash',
    MIDSCENE_MODEL_FAMILY: 'gemini',
  });

  assert.throws(() => resolveMidsceneModelConfig({}), (err) => err instanceof EngineError && err.code === 'MIDSCENE_MODEL_UNCONFIGURED');
});

test('MidsceneDeviceEngine executes PASS flow, persists steps.json + PNG screenshots, and sweeps', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qa-midscene-pass-'));
  try {
    const sweepLog = [];
    const { launcher } = makeStubLauncher();
    const actions = [];
    const assertions = [];
    const evidence = new LocalEvidenceStore(dir);
    const engine = new MidsceneDeviceEngine({
      farm: makeStubFarm(sweepLog),
      evidence,
      workDir: dir,
      env: { GEMINI_API_KEY: 'gem-test' },
      launcher,
      createAgent: () => ({
        aiAct: async (prompt) => {
          actions.push(prompt);
        },
        aiAssert: async (prompt) => {
          assertions.push(prompt);
        },
        aiBoolean: async (prompt) => {
          assertions.push(prompt);
          return true;
        },
        destroy: async () => {},
      }),
    });

    const job = {
      teamId: 'team-1',
      testId: 'tst-1',
      testTitle: 'Homepage smoke',
      runId: 'run-pass-1',
      target: '127.0.0.1:3000',
      platform: 'web',
      runner: 'midscene',
      targetUrl: 'https://app.example.test',
      steps: [
        { id: 's1', type: 'action', title: 'Disabled step', disabled: true },
        { id: 's2', type: 'action', title: 'Open https://app.example.test/dashboard' },
        { id: 's3', type: 'action', title: 'Click Get Started' },
        { id: 's4', type: 'assert', title: 'Verify heading is visible' },
      ],
    };

    const recorded = [];
    const results = [];
    const res = await engine.execute(job, {
      attempt: 1,
      signal: new AbortController().signal,
      onStepResult: async (r) => {
        results.push(r);
      },
      record: async (fact) => {
        recorded.push(fact);
      },
    });

    assert.equal(res.output.result, 'PASS');
    assert.deepEqual(actions, ['Click Get Started']);
    assert.deepEqual(assertions, ['Verify heading is visible']);
    assert.equal(results.length, 4);
    assert.equal(results[0].status, 'skipped');
    assert.equal(results[1].status, 'passed');
    assert.equal(results[2].status, 'passed');
    assert.equal(results[3].status, 'passed');
    assert.equal(sweepLog.includes('run-pass-1'), true);
    assert.equal(recorded.some((r) => r.facts?.modelCalls === 2), true);

    const stepsArtifact = await evidence.get('team-1', 'run-pass-1', 'steps.json');
    assert.ok(stepsArtifact);
    const stepsDoc = JSON.parse(new TextDecoder().decode(stepsArtifact.bytes));
    assert.deepEqual(stepsDoc.steps.map((s) => s.status), ['SKIPPED', 'PASSED', 'PASSED', 'PASSED']);

    const stored = await evidence.list('team-1', 'run-pass-1');
    assert.ok(stored.some((item) => item.name === 'steps.json'));
    assert.ok(stored.some((item) => item.name === 'step-2-1.png'));
    assert.ok(stored.some((item) => item.name === 'step-3-1.png'));
    assert.ok(stored.some((item) => item.name === 'step-4-judged.png'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('MidsceneDeviceEngine fails on product failure, scrubs secrets, skips remaining steps, and preserves artifacts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qa-midscene-fail-'));
  try {
    const sweepLog = [];
    const { launcher } = makeStubLauncher();
    const evidence = new LocalEvidenceStore(dir);
    const engine = new MidsceneDeviceEngine({
      farm: makeStubFarm(sweepLog),
      evidence,
      workDir: dir,
      env: { GEMINI_API_KEY: 'gem-test' },
      launcher,
      user: () => ({ email: 'alice@example.test', password: 'SuperSecretPassword!9' }),
      needsUser: true,
      createAgent: () => ({
        aiAct: async () => {
          throw new Error('Could not find button for SuperSecretPassword!9');
        },
        aiAssert: async () => {},
        destroy: async () => {},
      }),
    });

    const job = {
      teamId: 'team-1',
      testId: 'tst-2',
      testTitle: 'Sign in fail',
      runId: 'run-fail-1',
      target: '127.0.0.1:3000',
      platform: 'web',
      runner: 'midscene',
      targetUrl: 'https://app.example.test',
      steps: [
        { id: 's1', type: 'login', title: 'Sign in' },
        { id: 's2', type: 'assert', title: 'Verify workspace' },
      ],
    };

    const res = await engine.execute(job, {
      attempt: 1,
      userRef: 'usr-1',
      signal: new AbortController().signal,
      onStepResult: async () => {},
    });

    // Nothing evaluated the app, so there is no FAILED verdict, and the step keeps its (redacted) reason.
    assert.equal(res.output.result, 'BLOCKED');
    assert.equal(res.stepResults[0].status, 'failed');
    assert.match(JSON.stringify(res.stepResults[0].error), /Could not find button for \[REDACTED\]/);
    assert.equal(res.stepResults[1].status, 'skipped');
    assert.ok(!JSON.stringify(res).includes('SuperSecretPassword!9'));
    assert.ok(JSON.stringify(res).includes('[REDACTED]'));
    assert.equal(sweepLog.includes('run-fail-1'), true);

    const stored = await evidence.list('team-1', 'run-fail-1');
    assert.ok(stored.some((item) => item.name === 'step-1-error-1.png'));
    assert.ok(stored.some((item) => item.name === 'steps.json'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('MidsceneDeviceEngine classifies 429 rate-limit as retryable MIDSCENE_INFRA_ERROR and sweeps', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qa-midscene-infra-'));
  try {
    const sweepLog = [];
    const { launcher } = makeStubLauncher();
    const evidence = new LocalEvidenceStore(dir);
    const engine = new MidsceneDeviceEngine({
      farm: makeStubFarm(sweepLog),
      evidence,
      workDir: dir,
      env: { GEMINI_API_KEY: 'gem-test' },
      launcher,
      createAgent: () => ({
        aiAct: async () => {
          throw new Error('HTTP 429 rate limit exceeded');
        },
        aiAssert: async () => {},
        destroy: async () => {},
      }),
    });

    const job = {
      teamId: 'team-1',
      testId: 'tst-3',
      testTitle: 'Infra error check',
      runId: 'run-infra-1',
      target: '127.0.0.1:3000',
      platform: 'web',
      runner: 'midscene',
      targetUrl: 'https://app.example.test',
      steps: [{ id: 's1', type: 'action', title: 'Click Sign In' }],
    };

    await assert.rejects(
      () =>
        engine.execute(job, {
          attempt: 1,
          signal: new AbortController().signal,
          onStepResult: async () => {},
        }),
      (err) => err instanceof EngineError && err.code === 'MIDSCENE_INFRA_ERROR' && err.retryable === true,
    );
    assert.equal(sweepLog.includes('run-infra-1'), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Temporal workflow bundle compiles with MIDSCENE_QUEUE routing', async () => {
  const workflowsPath = fileURLToPath(new URL('./src/temporal/workflows.ts', import.meta.url));
  const bundle = await bundleWorkflowCode({ workflowsPath });
  assert.ok(bundle.code.includes('qaarmy-midscene'));
  assert.ok(bundle.code.includes('midscene-specialist-runner-v1'));
});
