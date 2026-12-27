// Bugs where one glance at one screen decided a check, or where the way it was decided read wrong on the Run.
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { MAX_EARLIER, pickScreens, type SecondLookAnswer, settle, type SeenScreen } from '../../e2e/web/lib/second-look.ts';
import { foldSettleRetries, withSettledChecks } from '../../src/runs/e2e/device-engine.ts';
import type { ParsedStep } from '../../src/runs/e2e/report.ts';
import { classifyE2eStepFailure } from '../../src/runs/e2e/step-runner.ts';

const claim = fc.record({
  claim: fc.constantFrom('The page opens', 'The total is right'),
  reason: fc.constant('Seen on the page'),
  screens: fc.array(fc.constantFrom(-1, 0, 0.5, 1, 2, 3, 4, 99), { maxLength: 3 }),
  clicked: fc.constantFrom('yes' as const, 'no' as const, 'about_no_click' as const),
  verdict: fc.constantFrom('holds' as const, 'fails' as const, 'missing' as const, 'unknown' as const, 'no_expectation' as const),
});
const looks = fc.record({
  answer: fc.record({ claims: fc.array(claim, { maxLength: 5 }) }) as fc.Arbitrary<SecondLookAnswer>,
  shown: fc.array(fc.record({ current: fc.boolean() }), { minLength: 1, maxLength: 4 }),
  firstFailed: fc.boolean(),
});

test('2891e55: a second look fails or passes a check only on screens it was shown', () => {
  fc.assert(
    fc.property(looks, ({ answer, shown, firstFailed }) => {
      const { verdict, decidedOn } = settle(answer, shown, firstFailed);
      const named = (c: (typeof answer.claims)[number]) => c.screens.flatMap((n) => shown[n - 1] ?? []);
      const nowToo = (c: (typeof answer.claims)[number]) => named(c).some((s) => s.current);
      if (verdict === 'fails') {
        assert.ok(answer.claims.some((c) => (c.verdict === 'fails' && named(c).length > 0) || (c.verdict === 'missing' && nowToo(c))));
        assert.ok(decidedOn !== null && shown[decidedOn]);
      }
      if (verdict === 'holds') {
        assert.ok(decidedOn !== null && shown[decidedOn]);
        for (const c of answer.claims) {
          assert.ok(c.verdict === 'holds' || c.verdict === 'no_expectation', c.verdict);
          if (c.verdict === 'holds') assert.ok(firstFailed ? nowToo(c) : named(c).length > 0);
        }
      }
    }),
    { numRuns: 500 },
  );
});

test('d59b296: a control the test never got to click is no failure, and one that did nothing when clicked is', () => {
  fc.assert(
    fc.property(looks, ({ answer, shown, firstFailed }) => {
      const against = (c: (typeof answer.claims)[number]) => c.verdict === 'fails' || c.verdict === 'missing';
      const { verdict } = settle(answer, shown, firstFailed);
      if (answer.claims.filter(against).every((c) => c.clicked === 'no')) assert.notEqual(verdict, 'fails');
      const now = shown.findIndex((s) => s.current) + 1;
      if (now > 0) {
        const dead = { claim: 'Next opens the form', reason: 'The page stayed the same', screens: [now], clicked: 'yes' as const, verdict: 'fails' as const };
        assert.equal(settle({ claims: [...answer.claims, dead] }, shown, firstFailed).verdict, 'fails');
      }
    }),
    { numRuns: 500 },
  );
});

const screens = fc.array(
  fc.record({ look: fc.nat(3), between: fc.boolean(), heldMs: fc.nat(2_000), url: fc.option(fc.constantFrom('/a', '/b')) }),
  { maxLength: 30 },
).map((list): SeenScreen[] => list.map((s, i) => ({ jpeg: Uint8Array.of(s.look), url: s.url, when: `moment ${i}`, current: false, between: s.between, heldMs: s.heldMs })));

test('2891e55: a page that goes back to how it was stays in the evidence, in order', () => {
  fc.assert(
    fc.property(screens, (seen) => {
      const looksOf = (list: readonly SeenScreen[]) => list.map((s) => s.jpeg[0]);
      const changes = looksOf(seen).filter((look, i, all) => i === 0 || look !== all[i - 1]);
      const { screens: kept, leftOut } = pickScreens(seen, 99);
      assert.deepEqual(looksOf(kept), changes);
      assert.equal(leftOut, 0);
      const few = pickScreens(seen, MAX_EARLIER);
      assert.equal(few.screens.length + few.leftOut, changes.length);
      assert.ok(few.screens.length <= MAX_EARLIER);
      // Where an action ended is never left out for a screen that only passed by.
      if (few.screens.some((s) => !s.between)) assert.equal(few.screens.filter((s) => s.between).length, kept.filter((s) => s.between).length);
    }),
  );
});

/** One check as e2e reports it: a wait, then as many asserts as it took. An assert that passed was the last. */
const checkRun = fc.record({
  failed: fc.nat(3),
  verdict: fc.constantFrom('holds' as const, 'fails' as const, 'inconclusive' as const),
  byAssert: fc.boolean(),
  words: fc.constantFrom('The total shows', 'The café opens'),
}).map(({ failed, verdict, byAssert, words }) => ({
  asserts: [...Array.from({ length: failed }, () => 'failed' as const), ...(verdict === 'holds' && byAssert ? ['passed' as const] : [])],
  verdict,
  words,
}));

test('2891e55: a check is one row with the verdict it ended on, however often it was asked', () => {
  fc.assert(
    fc.property(fc.array(checkRun, { minLength: 1, maxLength: 4 }), (runs) => {
      let at = 0;
      const row = (label: string, api: string, status: ParsedStep['status']): ParsedStep => ({ index: at, label, kind: 'agent', api, status, startedAt: new Date((at += 1_000)).toISOString(), durationMs: 500, error: status === 'passed' ? null : 'judge said no', screenshots: [`${at}.png`] });
      const checks = runs.map(({ asserts, verdict, words }) => {
        const act = row('Press Next', 'agent.act', 'passed');
        const fromMs = at + 1;
        const asked = [row(words, 'agent.waitFor', asserts.length > 0 ? 'failed' : verdict === 'holds' ? 'passed' : 'failed'), ...asserts.map((s) => row(words, 'agent.assert', s))];
        return { act, asked, settled: { fromMs, toMs: at + 1, check: words, verdict, reason: `because ${verdict}`, decidedOn: null } };
      });
      const rows = withSettledChecks(foldSettleRetries(checks.flatMap((c) => [c.act, ...c.asked])), checks.map((c) => c.settled), (f) => f);
      assert.equal(rows.length, runs.length * 2);
      runs.forEach(({ verdict }, i) => {
        const done = rows[i * 2 + 1]!;
        assert.equal(done.status === 'passed' && !done.unsettled, verdict === 'holds');
        assert.equal(done.unsettled === true, verdict === 'inconclusive');
        assert.equal(done.error, verdict === 'holds' ? null : `because ${verdict}`);
        assert.equal(done.screenshots.length, checks[i]!.asked.length);
      });
    }),
  );
});

const anyCode = fc.oneof(
  fc.constantFrom('ASSERTION_INCONCLUSIVE', 'STEP_BUDGET_EXHAUSTED', 'POLICY_DENIED', 'STEP_TIMEOUT', 'NOT_ACTIONABLE', 'ACTION_FAILED', 'OBSERVATION_FAILED', 'BROWSER_CLOSED', 'E2E_STEP_ERROR'),
  fc.stringMatching(/^[A-Z][A-Z_]{2,20}$/),
).filter((code) => code !== 'ASSERTION_FAILED');
const words = fc.constantFrom('', 'Verify no "Request timed out" banner appears', 'The page is behind a canvas', 'max steps reached', 'policy denied').chain((s) => fc.constantFrom(s, s.toUpperCase()));

test('2891e55, 70b9ed4: a check the runner could not judge is never a failure of the product', () => {
  fc.assert(
    fc.property(anyCode, words, (code, message) => {
      const { status, failureCode } = classifyE2eStepFailure({ stepType: 'assert', error: { code, message } });
      assert.equal(status, 'BLOCKED');
      if (code === 'ASSERTION_INCONCLUSIVE') assert.equal(failureCode, 'ASSERTION_INCONCLUSIVE');
    }),
  );
});

test('ac8100a: a check that was judged false is a failure whatever words it quotes', () => {
  fc.assert(
    fc.property(fc.constantFrom('ASSERTION_FAILED', 'assertion_failed', ''), words, fc.constantFrom('act' as const, 'assert' as const), (code, message, stepType) => {
      if (code === '' && stepType === 'act') return;
      assert.deepEqual(classifyE2eStepFailure({ stepType, error: { code, message } }), { status: 'FAILED', failureCode: 'ASSERTION_FAILED', ...(message ? { reason: message } : {}) });
    }),
  );
});
