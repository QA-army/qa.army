import assert from 'node:assert/strict';
import test from 'node:test';
import { plainLanguageRows } from '../src/runs/e2e/device-engine.ts';
import type { ParsedStep } from '../src/runs/e2e/report.ts';

function parsedStep(partial: Partial<ParsedStep> & Pick<ParsedStep, 'kind' | 'label'>): ParsedStep {
  return {
    status: 'passed',
    startedAt: '2026-12-17T07:38:00.000Z',
    durationMs: 100,
    screenshots: [],
    error: null,
    modelCalls: 0,
    ...partial,
  };
}

test('plainLanguageRows ignores unlabeled resource browser.url telemetry rows so STEP_SHOT folds onto preceding step', () => {
  const rows = plainLanguageRows(
    [
      parsedStep({ kind: 'app', api: 'app.open', label: '/' }),
      parsedStep({ kind: 'agent', api: 'agent.act', label: 'Click the workspace switcher button', modelCalls: 1 }),
      parsedStep({ kind: 'resource', api: 'browser.url', label: '', durationMs: 12 }),
      parsedStep({
        kind: 'app',
        api: 'app.screenshot',
        label: '1-click-the-workspace-switcher-button',
        screenshots: ['attempts/001.png'],
      }),
    ],
    [{ type: 'act', title: 'Click the workspace switcher button' }],
  );

  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.label, '/');
  assert.equal(rows[1]?.label, 'Click the workspace switcher button');
  assert.deepEqual(rows[1]?.screenshots, ['attempts/001.png']);
});
