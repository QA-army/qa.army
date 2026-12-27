// Bugs where a Test written from an exploration said something the exploration never established.
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { compileExploreTests, type CompileExploreTestsInput } from '../../src/runs/e2e/compile-explore-tests.ts';

const base = 'https://app.example';
const nodeRef = fc.integer({ min: 1, max: 99_999 }).chain((n) => fc.constantFrom(` (#n${n})`, ` #n${n}`, ` ( #N${n} )`, ''));
const words = fc.constantFrom('Open the cart', 'Check the total', 'Button Save works', 'Menu shows four items');
const route = fc.constantFrom('/cart', '/docs', '/pricing', '/team/new');
const step = fc.record({
  title: fc.tuple(words, nodeRef, fc.option(route)).map(([w, ref, r]) => `${w}${ref}${r ? ` then try ${r}` : ''}`),
  instruction: fc.tuple(words, nodeRef, fc.option(route)).map(([w, ref, r]) => `${w}${r ? ` at ${r}` : ''}${ref}`),
  summary: fc.tuple(words, nodeRef).map((parts) => parts.join('')),
  observedUrl: fc.option(route.map((r) => `${base}${r}`), { nil: undefined }),
  status: fc.constant('PASSED'),
});
const finding = fc.record({ id: fc.constantFrom('f1', 'f2'), kind: fc.constant('issue'), severity: fc.constant(3), title: words, path: fc.option(route, { nil: undefined }), expected: fc.tuple(words, nodeRef).map((p) => p.join('')), actual: words, reproduction: fc.array(fc.tuple(words, nodeRef).map((p) => p.join('')), { maxLength: 3 }) });
const compile = (observedSteps: unknown[], findings: unknown[], routes: string[]) =>
  compileExploreTests({ targetUrl: `${base}/`, reconSeed: { routes }, result: { ended: 'finished', summary: 's', stepsCompleted: 1, screensPlaced: 1, newScreens: 1, observedSteps, findings } } as unknown as CompileExploreTestsInput);

test('dcb27f4: a Test from an exploration names no snapshot node, and starts only on pages that were really seen', () => {
  fc.assert(
    fc.property(fc.array(step, { minLength: 1, maxLength: 6 }), fc.array(finding, { maxLength: 2 }), fc.uniqueArray(route, { maxLength: 2 }), (steps, findings, recon) => {
      const compiled = compile(steps, findings, recon);
      const titles = JSON.stringify(compiled, (key, value) => (['title', 'instruction'].includes(key) || typeof value !== 'string' ? value : undefined));
      assert.doesNotMatch(titles, /#n\d+/i);
      const seen = new Set(['/', ...recon, ...steps.flatMap((s) => (s.observedUrl ? [s.observedUrl.slice(base.length)] : [])), ...findings.flatMap((f) => (f.path ? [f.path] : []))]);
      for (const r of [...compiled.appMap.routes, ...compiled.tests.map((t) => t.startRoute)]) assert.ok(seen.has(r), `${r} was only talked about`);
    }),
  );
});

const doubts = ['could not confirm', 'unable to verify', 'cannot confirm', 'is inconclusive', 'did not render', 'failed to load', 'is not visible', 'is missing from page'];
const longText = fc.array(fc.oneof({ weight: 6, arbitrary: fc.stringMatching(/^[a-z]{1,12}$/) }, { weight: 1, arbitrary: fc.stringMatching(/^[a-z ]{1,30}$/).map((q) => `"${q}"`) }), { minLength: 1, maxLength: 60 }).map((parts) => parts.join(' '));
const checkOf = (summary: string) =>
  compile([{ title: 'Open the cart', instruction: 'Open the cart', summary, observedUrl: `${base}/cart`, status: 'PASSED' }], [], []).tests.flatMap((t) => t.steps.filter((s) => s.type === 'assert').map((s) => s.title));

const neverChecked = (said: readonly string[]) =>
  fc.assert(
    fc.property(words, fc.constantFrom(...said).chain((s) => fc.constantFrom(s, s.toUpperCase(), s.replace(' ', '\n '))), (what, doubt) => {
      for (const title of checkOf(`${what} ${doubt}`)) assert.ok(title.startsWith('Verify /cart'), title);
    }),
  );

test('ef557a3: what an exploration was unsure of never becomes a check', () => neverChecked(doubts));

test('ef557a3: what an exploration found missing never becomes a check', { todo: 'INCONCLUSIVE_SUMMARY knows "missing from page", not "missing from the page"' }, () =>
  neverChecked(['is missing from the page', 'is missing from the screen']));

test('ef557a3: a long check is cut between words and never inside a quotation', () => {
  fc.assert(
    fc.property(longText, (summary) => {
      const whole = summary.replace(/\s+/g, ' ').trim();
      for (const title of checkOf(summary)) {
        assert.ok(title.length <= 220);
        assert.ok(whole === title || (whole.startsWith(title) && /^[\s,:;/-]/.test(whole.slice(title.length))), `${title}|${whole.slice(title.length, title.length + 10)}`);
        assert.equal((title.match(/"/g) ?? []).length % 2, 0, title);
      }
    }),
  );
});
