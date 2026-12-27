// Bugs where a PR check gave up, or lost track of which Test or assertion a result belonged to.
import { Clock } from './support/temporal.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import type { AdmitPrCheckRunInput, PrCheckInput, PrCheckItem, PrCheckSummary } from '../../src/temporal/pr-check.ts';
import type { RequestVerifiedFixInput } from '../../src/temporal/verified-fix-trigger.ts';
import type { RunStatus } from '../../src/status/run-status.ts';

const { prCheckWorkflow } = await import('../../src/temporal/pr-check.ts');

const MINUTE = 60_000;
const waiting = () => new Error('Activity task failed', { cause: new Error('ADMISSION_WAITING: every Run slot of this Workspace is taken') });

const checkOf = (count: number, extra: Partial<PrCheckInput> = {}): PrCheckInput => ({
  actorId: 'actor', deliveryHash: 'd', teamId: 'team', projectId: 'prj', repo: 'org/app', prNumber: 1, headSha: 'head',
  previewUrl: 'https://pr.example', verificationId: 'vrf', attempt: 1,
  tests: Array.from({ length: count }, (_, i) => ({ testId: `t${i}`, revision: '1', coverage: 'regression' as const })),
  ...extra,
});

/** Runs a check in a Workspace with `slots` Run slots. Each Run holds one for as long as it lasts, then ends as `ends` says. */
async function runCheck(input: PrCheckInput, o: {
  slots: number;
  lasts?: number[];
  ends?: (testId: string) => Partial<PrCheckItem>;
  refuse?: (testId: string) => Error | null;
  select?: () => unknown;
  fix?: (request: RequestVerifiedFixInput) => unknown;
}): Promise<{ summary: PrCheckSummary; published: PrCheckSummary[]; clock: Clock; startedAt: number; fixes: string[] }> {
  const clock = new Clock();
  const startedAt = clock.now;
  const published: PrCheckSummary[] = [];
  const fixes: string[] = [];
  let busy = 0;
  const summary = await clock.run(() => prCheckWorkflow(input), {
    activities: {
      resolvePrTarget: (check: PrCheckInput) => ({ repo: check.repo, prNumber: check.prNumber, headSha: check.headSha, previewUrl: check.previewUrl, resolvedBy: 'test' }),
      admitPrCheckRun: ({ test: { testId } }: AdmitPrCheckRunInput) => {
        const refused = o.refuse?.(testId);
        if (refused) throw refused;
        if (busy >= o.slots) throw waiting();
        busy++;
        return { admitted: true, runId: `run-${testId}`, childInput: { job: { testTitle: testId, platform: 'web' } } };
      },
      readPrCheckRun: ({ testId }: { testId: string }) => ({ status: 'PASSED', verdict: 'PASS', ...o.ends?.(testId) }),
      publishPrCheck: (s: PrCheckSummary) => {
        published.push(structuredClone(s));
        return { published: true, checkRunId: 'c', detail: '' };
      },
      requestVerifiedFix: (request: RequestVerifiedFixInput) => o.fix?.(request) ?? { jobId: `job-${request.failed.runId}`, created: true },
      onPrCheckCompleted: () => ({ dispatched: true }),
    },
    child: async (type, { workflowId }) => {
      if (type === 'verifiedFixWorkflow') return void fixes.push(workflowId);
      if (type !== 'testRunWorkflow') return o.select?.();
      const n = Number(/\/t(\d+)\//.exec(workflowId)?.[1]);
      await clock.after(o.lasts?.[n] ?? MINUTE);
      busy--;
    },
  });
  return { summary, published, clock, startedAt, fixes };
}

test('29b54b2: a check with more Tests than free Run slots runs every one of them once', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 3 }), fc.array(fc.integer({ min: 1_000, max: 9 * MINUTE }), { minLength: 1, maxLength: 9 }), async (slots, lasts) => {
      const { summary, published } = await runCheck(checkOf(lasts.length), { slots, lasts });
      assert.deepEqual(summary.items.map((i) => [i.testId, i.status]), lasts.map((_, i) => [`t${i}`, 'PASSED']));
      assert.equal(published.at(-1)?.phase, 'TERMINAL');
    }),
    { numRuns: 40 },
  );
});

test('29b54b2: a Test that never gets a slot ends ERROR after 30 minutes and takes no other result with it', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 5 }), fc.nat(), async (count, pick) => {
      const stuck = `t${pick % count}`;
      const { summary, clock, startedAt } = await runCheck(checkOf(count), { slots: count, refuse: (id) => (id === stuck ? waiting() : null) });
      for (const item of summary.items) assert.equal(item.status, item.testId === stuck ? 'ERROR' : 'PASSED');
      assert.match(summary.items.find((i) => i.testId === stuck)!.reason!, /^ADMISSION_WAITING/);
      const waited = clock.now - startedAt;
      assert.ok(waited >= 30 * MINUTE && waited <= 32 * MINUTE, `waited ${waited} ms`);
    }),
    { numRuns: 20 },
  );
});

test('29b54b2: any other admission fault still fails the check at once', async () => {
  await fc.assert(
    fc.asyncProperty(fc.stringMatching(/^[A-Z]{3,12}: [a-z ]{0,20}$/), async (message) => {
      await assert.rejects(runCheck(checkOf(2), { slots: 2, refuse: () => new Error(message) }), { message });
    }),
    { numRuns: 20 },
  );
});

test('e0e8007: a planner that fails leaves the Tests already picked, never a check without them', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 5 }), fc.string({ maxLength: 300 }), async (count, message) => {
      const { summary, published } = await runCheck(checkOf(count, { planInWorkflow: true }), { slots: 9, select: () => Promise.reject(new Error(message)) });
      assert.deepEqual(summary.items.map((i) => i.testId), checkOf(count).tests.map((t) => t.testId));
      assert.equal(published.at(-1)?.phase, 'TERMINAL');
      assert.equal(summary.aggregate, count > 0 ? 'PASSED' : 'ERROR');
    }),
    { numRuns: 30 },
  );
});

const child = fc.record({
  status: fc.constantFrom<RunStatus>('FAILED', 'FAILED', 'FAILED', 'PASSED', 'ERROR', 'CANCELLED', 'FLAKY'),
  assertions: fc.array(
    fc.record({
      title: fc.constantFrom('A total shows', 'The title shows'),
      status: fc.constantFrom('FAILED', 'FAILED', 'FAILED', 'PASSED', 'ERROR'),
      evaluated: fc.constantFrom(true, true, true, false),
      judgedFrame: fc.option(fc.constant('step.png'), { freq: 3 }),
      position: fc.option(fc.nat(9), { nil: undefined, freq: 2 }),
    }),
    { maxLength: 4 },
  ),
});

test('ca359ce, 25819a4, 70dbf0a: each FAILED Test asks for one fix of the judged assertion that failed, within the limit, and the verdict stays', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(child, { minLength: 1, maxLength: 5 }), fc.integer({ min: 0, max: 4 }), fc.boolean(), async (ends, maxJobs, optedIn) => {
      const asked: RequestVerifiedFixInput[] = [];
      const plain = await runCheck(checkOf(ends.length), { slots: 9, ends: (id) => ends[Number(id.slice(1))] as Partial<PrCheckItem> });
      const { summary, fixes } = await runCheck(checkOf(ends.length, { verifiedFix: { optedIn, ownerActorId: 'owner', maxJobs } }), {
        slots: 9,
        ends: (id) => ends[Number(id.slice(1))] as Partial<PrCheckItem>,
        fix: (request) => void asked.push(request),
      });
      const fixable = (e: (typeof ends)[number]) => (e.status === 'FAILED' ? e.assertions.filter((a) => a.status === 'FAILED' && a.evaluated && a.judgedFrame && a.position !== undefined) : []);
      const expected = optedIn ? ends.flatMap((e, i) => (fixable(e).length > 0 ? [i] : [])).slice(0, maxJobs) : [];
      assert.deepEqual(asked.map((r) => r.failed.testId), expected.map((i) => `t${i}`));
      for (const r of asked) {
        const { title, position } = fixable(ends[Number(r.failed.testId.slice(1))]!)[0]!;
        assert.deepEqual([r.failed.assertion, r.failed.position], [title, position]);
      }
      assert.deepEqual(fixes, asked.map((r) => `verified-fix-job-${r.failed.runId}`));
      assert.equal(summary.conclusion, plain.summary.conclusion);
    }),
    { numRuns: 100 },
  );
});
