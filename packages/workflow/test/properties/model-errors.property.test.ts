// Bugs where an outage of the model was reported as a failure of the app under test.
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { readDoctor } from '../../src/runs/e2e/doctor.ts';
import { classifyModelInfrastructureError } from '../../src/runs/e2e/model-errors.ts';

const noise = fc.stringMatching(/^[A-Za-z :.]{0,30}$/);
const code = fc.option(fc.constantFrom('CONTEXT_OVERFLOW', 'ASSERTION_FAILED', 'UNKNOWN', ''), { nil: null });
const anyCase = (text: string) => fc.constantFrom(text, text.toLowerCase(), text.toUpperCase());

test('bb8d0c8: token throttling is retryable MODEL_THROTTLED whatever code the report gave it', () => {
  const throttled = fc.constantFrom('day', 'minute', 'second', 'hour').chain((unit) =>
    anyCase(`Too many tokens per ${unit}, please wait before trying again.`));
  fc.assert(
    fc.property(noise, throttled, code, (before, text, reported) => {
      const message = `${before} ${text}`;
      assert.deepEqual(classifyModelInfrastructureError({ code: reported, message }), { code: 'MODEL_THROTTLED', retryable: true });
      const doctor = readDoctor(JSON.stringify({ schemaVersion: 'doctor-1', checks: [{ id: 'model', status: 'fail', code: reported ?? undefined, message }] }), 2);
      assert.equal(doctor.outcome === 'model-failed' && doctor.code, 'MODEL_THROTTLED');
    }),
  );
});

test('5b4a055: an empty model balance is never retried and never read as a rate limit', () => {
  const empty = fc.constantFrom(
    'Your credit balance is too low to access the Anthropic API',
    'insufficient_quota',
    'You exceeded your current quota, please check your plan',
    '402 Payment Required',
  ).chain(anyCase);
  const alsoThrottled = fc.constantFrom('', ' (429)', ' rate limit');
  fc.assert(
    fc.property(noise, empty, alsoThrottled, code, (before, text, after, reported) => {
      assert.deepEqual(classifyModelInfrastructureError({ code: reported, message: `${before} ${text}${after}` }), {
        code: 'MODEL_CREDITS_EXHAUSTED',
        retryable: false,
      });
    }),
  );
});
