import assert from 'node:assert/strict';
import test from 'node:test';
import { liveViewHiddenFor, resolveEffectiveCapturePolicy } from '../src/runs/e2e/device-engine.ts';
import type { RunJob } from '../src/runs/engine.ts';

const job = (steps: { type: string }[], extra: Partial<RunJob> = {}) => ({ runId: 'run_1', steps, ...extra }) as unknown as RunJob;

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
