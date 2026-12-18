import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createE2ePerfMemorySensor, NOOP_STEP_SENSOR } from './perf-memory-sensor.ts';

const here = dirname(fileURLToPath(import.meta.url));

function makeEmitter() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    on(event: string, fn: (...args: unknown[]) => void) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
    emit(event: string, ...args: unknown[]) {
      for (const fn of listeners.get(event) ?? []) fn(...args);
    },
  };
}

test('createE2ePerfMemorySensor returns NOOP_STEP_SENSOR when neither page nor context supports event capture', async () => {
  const sensor = await createE2ePerfMemorySensor(undefined, { url: async () => 'https://example.com/' });
  assert.equal(sensor, NOOP_STEP_SENSOR);
});

test('createE2ePerfMemorySensor captures console and network logs even without newCDPSession', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'qa-sensor-nocdp-'));
  try {
    const page = makeEmitter();
    const sensor = await createE2ePerfMemorySensor(undefined, page as never);
    assert.notEqual(sensor, NOOP_STEP_SENSOR);

    const begin = await sensor.beginStep();
    page.emit('console', {
      type: () => 'log',
      text: () => 'hello from browser console',
      location: () => ({ url: 'https://app.example.test/main.js?token=secret' }),
    });
    page.emit('pageerror', new Error('Uncaught boom'));
    const req = { url: () => 'https://api.example.test/v1/health?foo=bar', method: () => 'GET', resourceType: () => 'fetch' };
    page.emit('request', req);
    page.emit('response', {
      request: () => req,
      url: () => 'https://api.example.test/v1/health?foo=bar',
      status: () => 200,
      headers: () => ({ 'content-type': 'application/json; charset=utf-8' }),
    });
    await sensor.endStep(begin, { stepSequence: 1, stepLabel: 'Open page', status: 'passed', observed: 'ok' });
    sensor.flushToOutputDir(outDir);

    const consoleLines = readFileSync(join(outDir, 'console.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(consoleLines.length, 2);
    assert.equal(consoleLines[0].stream, 'console');
    assert.equal(consoleLines[0].payload.level, 'log');
    assert.equal(consoleLines[0].payload.text, 'hello from browser console');
    assert.equal(consoleLines[0].payload.source, 'https://app.example.test/main.js');
    assert.equal(consoleLines[1].payload.level, 'error');
    assert.equal(consoleLines[1].payload.text, 'Uncaught boom');

    const networkLines = readFileSync(join(outDir, 'network.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(networkLines.length, 2);
    assert.equal(networkLines[0].kind, 'network.request');
    assert.equal(networkLines[1].kind, 'network.response');
    assert.equal(networkLines[1].payload.status, 200);
    assert.equal(networkLines[1].correlation.request_id, networkLines[0].correlation.request_id);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('createE2ePerfMemorySensor attaches to pages opened via context.on("page") before app.open()', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'qa-sensor-context-page-'));
  try {
    const context = {
      ...makeEmitter(),
      pages: () => [],
    };
    const sensor = await createE2ePerfMemorySensor(context as never, undefined);
    assert.notEqual(sensor, NOOP_STEP_SENSOR);

    const popupPage = makeEmitter();
    context.emit('page', popupPage);
    popupPage.emit('console', {
      type: () => 'warning',
      text: () => 'initial load warning',
      location: () => ({ url: 'https://app.example.test/' }),
    });
    sensor.flushToOutputDir(outDir);

    const consoleLines = readFileSync(join(outDir, 'console.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(consoleLines.length, 1);
    assert.equal(consoleLines[0].payload.level, 'warning');
    assert.equal(consoleLines[0].payload.text, 'initial load warning');
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('plain-language.e2e.ts awaits safeObservedUrl, gates on NOOP_STEP_SENSOR, and attaches sensor before app.open()', () => {
  const src = readFileSync(join(here, '../tests/workspace/plain-language.e2e.ts'), 'utf8');
  assert.match(src, /async function safeObservedUrl\(browser: unknown\): Promise<string \| undefined>/);
  assert.match(src, /await fn\.call\(browser\)/);
  assert.equal(/String\(fn\.call\(browser\)\)/.test(src), false, 'must never stringify browser.url() synchronously without await');
  const gatedCalls = src.match(/observedUrl:\s*sensor === NOOP_STEP_SENSOR \? undefined : await safeObservedUrl\(resolvePlaywrightPage\(\)\)/g) ?? [];
  assert.equal(gatedCalls.length, 2, 'both endStep calls must gate and await safeObservedUrl(resolvePlaywrightPage())');
  assert.match(src, /attachRunCapture\(browser,\s*plan\.projectId,\s*\{\s*sensorOnly:\s*true\s*\}\)/);
});
