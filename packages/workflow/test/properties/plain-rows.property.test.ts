// Bugs where a Run's rows did not match its steps.
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { plainLanguageRows } from '../../src/runs/e2e/device-engine.ts';
import type { ParsedStep } from '../../src/runs/e2e/report.ts';

const planned = fc.array(fc.record({ type: fc.constantFrom('act', 'assert', 'screenshot'), title: fc.constantFrom('Press Next', 'The total shows', 'Open the menu') }), { minLength: 1, maxLength: 6 });

test('c4af8af: a look at the page address between steps changes no row and takes no picture from one', () => {
  fc.assert(
    fc.property(planned, fc.array(fc.nat(30), { maxLength: 8 }), (plan, looks) => {
      let at = 0;
      const row = (over: Partial<ParsedStep>): ParsedStep => ({ index: at, kind: 'agent', label: '', status: 'passed', startedAt: new Date((at += 1_000)).toISOString(), durationMs: 500, error: null, screenshots: [], activities: [], ...over });
      const steps = plan.flatMap(({ type, title }, i) => {
        const shot = { kind: 'app', label: `${i + 1}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, screenshots: [`${i + 1}.png`] };
        return type === 'screenshot' ? [row({ ...shot, label: title })] : [row({ label: title, api: type === 'act' ? 'agent.act' : 'agent.waitFor' }), row(shot)];
      });
      const withLooks = [...steps];
      for (const [k, where] of looks.entries()) withLooks.splice(where % (withLooks.length + 1), 0, row({ index: 100 + k, kind: 'resource', api: 'browser.url' }));
      const seen = (rows: ParsedStep[]) => rows.map((r) => [r.label, r.kind, r.screenshots]);
      const rows = seen(plainLanguageRows(structuredClone(steps), plan));
      assert.deepEqual(seen(plainLanguageRows(withLooks, plan)), rows);
      assert.deepEqual(rows.map(([label]) => label), plan.map((p) => p.title));
      assert.deepEqual(rows.map(([, , shots]) => shots), plan.map((_, i) => [`${i + 1}.png`]));
    }),
  );
});
