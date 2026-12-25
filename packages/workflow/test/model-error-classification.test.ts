import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { EngineError } from '../src/runs/engine.ts';
import { LocalEvidenceStore } from '../src/runs/evidence.ts';
import { clearModelPreflightCache, modelPreflight, readDoctor } from '../src/runs/e2e/doctor.ts';
import { classifyModelInfrastructureError, isModelThrottlingMessage } from '../src/runs/e2e/model-errors.ts';
import { classify, type Report } from '../src/runs/e2e/report.ts';
import { E2eStepRunner } from '../src/runs/e2e/step-runner.ts';

function makeReport(error: {
  category: 'test' | 'configuration' | 'infrastructure' | 'internal' | 'interrupted';
  code: string;
  message: string;
  retryable: boolean;
}): Report {
  return {
    schemaVersion: 'report-1',
    run: {
      id: 'e2e_run_1',
      status: 'failed',
      exitCode: 1,
      errors: [],
      results: [
        {
          testId: 'plain-language',
          kind: 'test',
          titlePath: ['Journey'],
          file: 'plain-language.spec.ts',
          status: 'failed',
          attempts: [
            {
              index: 0,
              status: 'failed',
              startedAt: '2026-12-21T20:00:00.000Z',
              durationMs: 1000,
              artifacts: [],
              steps: [
                {
                  id: 'step_1',
                  index: 0,
                  kind: 'agent',
                  api: 'agent.act',
                  label: 'Open settings',
                  status: 'blocked',
                  startedAt: '2026-12-21T20:00:00.000Z',
                  durationMs: 1000,
                  artifacts: [],
                  error,
                },
              ],
            },
          ],
        },
      ],
    },
  };
}

test('classifyModelInfrastructureError catches Bedrock daily token throttle misclassified as CONTEXT_OVERFLOW', () => {
  const dailyThrottle =
    'model: the model request exceeded the context window: Too many tokens per day, please wait before trying again.';
  assert.equal(isModelThrottlingMessage(dailyThrottle), true);
  assert.deepEqual(
    classifyModelInfrastructureError({ code: 'CONTEXT_OVERFLOW', message: dailyThrottle }),
    { code: 'MODEL_THROTTLED', retryable: true },
  );
  assert.deepEqual(
    classifyModelInfrastructureError({
      code: 'CONTEXT_OVERFLOW',
      message:
        'the model request exceeded the context window again after the history was shrunk once: Too many tokens per day, please wait before trying again.',
    }),
    { code: 'MODEL_THROTTLED', retryable: true },
  );
  assert.deepEqual(
    classifyModelInfrastructureError({ code: 'MODEL_PROVIDER_FAILED', message: 'upstream 502' }),
    { code: 'MODEL_PROVIDER_FAILED', retryable: true },
  );
  assert.deepEqual(
    classifyModelInfrastructureError({ code: 'MODEL_UNAVAILABLE', message: 'model not enabled' }),
    { code: 'MODEL_UNAVAILABLE', retryable: true },
  );

  // Genuine context-window overflow remains untouched.
  const realOverflow = 'prompt is too long: 210000 tokens > 200000 maximum';
  assert.equal(isModelThrottlingMessage(realOverflow), false);
  assert.equal(
    classifyModelInfrastructureError({ code: 'CONTEXT_OVERFLOW', message: realOverflow }),
    null,
  );
});

test('readDoctor and modelPreflight reclassify CONTEXT_OVERFLOW daily throttle as MODEL_THROTTLED and retry', async () => {
  const msg =
    'model: the model request exceeded the context window: Too many tokens per day, please wait before trying again.';
  const throttledStdout = JSON.stringify({
    schemaVersion: 'doctor-1',
    checks: [{ id: 'model', status: 'fail', code: 'CONTEXT_OVERFLOW', message: msg }],
  });
  assert.deepEqual(readDoctor(throttledStdout, 2), {
    outcome: 'model-failed',
    code: 'MODEL_THROTTLED',
    message: msg,
  });

  clearModelPreflightCache();
  let calls = 0;
  const res = await modelPreflight({
    mobileDir: '/tmp/qa-doctor-throttle-test',
    env: { QAARMY_AGENT_PROVIDER: 'bedrock', QAARMY_AGENT_MODEL: 'sonnet' },
    signal: new AbortController().signal,
    timeoutMs: 5000,
    cacheTtlMs: 0,
    retryDelayMs: 5,
    exec: async () => {
      calls += 1;
      if (calls === 1) return { exit: 2, stdout: throttledStdout };
      return {
        exit: 0,
        stdout: JSON.stringify({ schemaVersion: 'doctor-1', checks: [{ id: 'model', status: 'pass' }] }),
      };
    },
  });
  assert.deepEqual(res, { outcome: 'ok' });
  assert.equal(calls, 2);
  clearModelPreflightCache();
});

test('classify(report) treats misclassified Bedrock throttle as retryable MODEL_THROTTLED error and keeps real overflow as BLOCKED, and an undecided check is no verdict', () => {
  const throttled = classify(
    makeReport({
      category: 'test',
      code: 'CONTEXT_OVERFLOW',
      message:
        'the model request exceeded the context window again after the history was shrunk once: Too many tokens per day, please wait before trying again.',
      retryable: false,
    }),
  );
  assert.equal(throttled.kind, 'error');
  assert.equal(throttled.code, 'MODEL_THROTTLED');
  assert.equal(throttled.retryable, true);

  const realOverflow = classify(
    makeReport({
      category: 'test',
      code: 'CONTEXT_OVERFLOW',
      message: 'prompt is too long: 210000 tokens > 200000 maximum',
      retryable: false,
    }),
  );
  assert.equal(realOverflow.kind, 'verdict');
  assert.equal(realOverflow.verdict, 'BLOCKED');

  const undecided = classify(
    makeReport({ category: 'test', code: 'ASSERTION_INCONCLUSIVE', message: 'The link target cannot be read from the screenshot', retryable: false }),
  );
  assert.equal(undecided.kind, 'error');
  assert.equal(undecided.code, 'ASSERTION_INCONCLUSIVE');
  assert.equal(undecided.retryable, false);
});

test('E2eStepRunner throws retryable EngineError on MODEL_THROTTLED and MODEL_PROVIDER_FAILED in non-persistent path', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-step-throttle-'));
  try {
    const e2eRoot = join(workDir, 'e2e-root');
    mkdirSync(join(e2eRoot, 'e2e', 'web'), { recursive: true });
    const evidence = new LocalEvidenceStore(join(workDir, 'evidence'));

    const runner = new E2eStepRunner({
      e2eRoot,
      workDir,
      endpointResolver: { async resolveEndpoint() { return { cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/1' }; } },
      evidence,
      persistentServer: false,
      spawn: async (_cmd, _args, opts) => {
        const outDir = opts.env.E2E_OUTPUT!;
        mkdirSync(outDir, { recursive: true });
        writeFileSync(
          join(outDir, 'report.json'),
          JSON.stringify(
            makeReport({
              category: 'test',
              code: 'CONTEXT_OVERFLOW',
              message:
                'the model request exceeded the context window again after the history was shrunk once: Too many tokens per day, please wait before trying again.',
              retryable: false,
            }),
          ),
        );
        return 1;
      },
    });

    await assert.rejects(
      () =>
        runner.runStep({
          session: {
            schemaVersion: 'session-handle.v1',
            sessionId: 'ses_1',
            provider: 'local',
            endpointRef: 'local:ses_1',
            targetOrigin: 'https://example.com',
            viewport: { width: 1280, height: 720 },
            recordingStartEpochMs: Date.now(),
          },
          job: {
            teamId: 'wsp_1',
            runId: 'run_1',
            app: 'web',
            targetUrl: 'https://example.com',
            steps: [{ type: 'assert', title: 'Verify settings page renders' }],
          },
          step: { type: 'assert', title: 'Verify settings page renders' },
          stepId: 'step_1',
          stepOrdinal: 1,
          attempt: 1,
        }),
      (err: unknown) => {
        assert.ok(err instanceof EngineError);
        assert.equal(err.code, 'MODEL_THROTTLED');
        assert.equal(err.retryable, true);
        return true;
      },
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('E2eStepRunner throws retryable EngineError on MODEL_THROTTLED and MODEL_PROVIDER_FAILED in persistent step-server path', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-step-persist-throttle-'));
  const binDir = join(workDir, 'bin');
  const prevPath = process.env.PATH ?? '';
  try {
    mkdirSync(binDir, { recursive: true });
    const fakeNpx = join(binDir, 'npx');
    writeFileSync(
      fakeNpx,
      `#!/usr/bin/env node
const net = require('node:net');
const fs = require('node:fs');
const sock = process.env.QAARMY_STEP_SERVER_SOCKET;
try { fs.unlinkSync(sock); } catch {}
let count = 0;
const srv = net.createServer((c) => {
  let buf = '';
  c.setEncoding('utf8');
  c.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split('\\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.cmd === 'step') {
        count += 1;
        const payload = count === 1
          ? { id: msg.id, ok: false, errorCode: 'CONTEXT_OVERFLOW', errorMessage: 'the model request exceeded the context window: Too many tokens per day, please wait before trying again.' }
          : { id: msg.id, ok: false, errorCode: 'MODEL_PROVIDER_FAILED', errorMessage: 'model provider failed: 500 Internal Server Error' };
        c.write(JSON.stringify(payload) + '\\n');
      } else if (msg.cmd === 'close') {
        c.end();
        srv.close(() => process.exit(0));
      }
    }
  });
});
srv.listen(sock, () => {
  console.log('qaarmy:step-server-ready');
});
`,
      { mode: 0o755 },
    );
    process.env.PATH = `${binDir}:${prevPath}`;

    const e2eRoot = join(workDir, 'e2e-root');
    mkdirSync(join(e2eRoot, 'e2e', 'web'), { recursive: true });
    const evidence = new LocalEvidenceStore(join(workDir, 'evidence'));

    const runner = new E2eStepRunner({
      e2eRoot,
      workDir,
      endpointResolver: { async resolveEndpoint() { return { cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/1' }; } },
      evidence,
      persistentServer: true,
    });

    const baseInput = {
      session: {
        schemaVersion: 'session-handle.v1' as const,
        sessionId: 'ses_persist_1',
        provider: 'local' as const,
        endpointRef: 'local:ses_persist_1',
        targetOrigin: 'https://example.com',
        viewport: { width: 1280, height: 720 },
        recordingStartEpochMs: Date.now(),
      },
      job: {
        teamId: 'wsp_1',
        runId: 'run_persist_1',
        app: 'web',
        targetUrl: 'https://example.com',
        steps: [{ type: 'assert' as const, title: 'Verify settings page renders' }],
      },
      step: { type: 'assert' as const, title: 'Verify settings page renders' },
      stepId: 'step_1',
      stepOrdinal: 1,
      attempt: 1,
    };

    try {
      await assert.rejects(
        () => runner.runStep(baseInput),
        (err: unknown) => {
          assert.ok(err instanceof EngineError);
          assert.equal(err.code, 'MODEL_THROTTLED');
          assert.equal(err.retryable, true);
          return true;
        },
      );
      await assert.rejects(
        () => runner.runStep({ ...baseInput, attempt: 2 }),
        (err: unknown) => {
          assert.ok(err instanceof EngineError);
          assert.equal(err.code, 'MODEL_PROVIDER_FAILED');
          assert.equal(err.retryable, true);
          return true;
        },
      );
    } finally {
      await runner.closeAll();
    }
  } finally {
    process.env.PATH = prevPath;
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('an exhausted model account is a non-retryable infrastructure ERROR, never a product failure', () => {
  const anthropic = 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.';
  const openai = 'You exceeded your current quota, please check your plan and billing details. (insufficient_quota)';
  for (const message of [anthropic, openai]) {
    assert.deepEqual(classifyModelInfrastructureError({ code: 'invalid_request_error', message }), { code: 'MODEL_CREDITS_EXHAUSTED', retryable: false });
    assert.deepEqual(classifyModelInfrastructureError({ code: 'ASSERTION_FAILED', message }), { code: 'MODEL_CREDITS_EXHAUSTED', retryable: false });
  }
  assert.deepEqual(classifyModelInfrastructureError({ code: 'MODEL_CREDITS_EXHAUSTED', message: null }), { code: 'MODEL_CREDITS_EXHAUSTED', retryable: false });
  // A page that only mentions credits or billing is not the model failing.
  assert.equal(classifyModelInfrastructureError({ code: 'ASSERTION_FAILED', message: 'Expected the Billing page to show 100 credits' }), null);
});

test('classify reports an exhausted model account in a test step as ERROR, not FAILED', () => {
  const classified = classify(makeReport({
    category: 'test',
    code: 'ASSERTION_FAILED',
    message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
    retryable: false,
  }));
  assert.equal(classified.kind, 'error');
  assert.equal((classified as { code: string }).code, 'MODEL_CREDITS_EXHAUSTED');
  assert.equal((classified as { retryable: boolean }).retryable, false);
});
