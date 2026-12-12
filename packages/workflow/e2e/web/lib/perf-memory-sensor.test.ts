import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createE2ePerfMemorySensor, NOOP_STEP_SENSOR } from './perf-memory-sensor.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('createE2ePerfMemorySensor returns NOOP_STEP_SENSOR when Playwright context is absent', async () => {
  const sensor = await createE2ePerfMemorySensor(undefined, { url: async () => 'https://example.com/' });
  assert.equal(sensor, NOOP_STEP_SENSOR);
});

test('plain-language.e2e.ts awaits safeObservedUrl and skips browser.url() when sensor is NOOP_STEP_SENSOR', () => {
  const src = readFileSync(join(here, '../tests/workspace/plain-language.e2e.ts'), 'utf8');
  assert.match(src, /async function safeObservedUrl\(browser: unknown\): Promise<string \| undefined>/);
  assert.match(src, /await fn\.call\(browser\)/);
  assert.equal(/String\(fn\.call\(browser\)\)/.test(src), false, 'must never stringify browser.url() synchronously without await');
  const gatedCalls = src.match(/observedUrl:\s*sensor === NOOP_STEP_SENSOR \? undefined : await safeObservedUrl\(browser\)/g) ?? [];
  assert.equal(gatedCalls.length, 2, 'both endStep calls must gate and await safeObservedUrl(browser)');
});
