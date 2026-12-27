// Bugs where trouble of QA.army's own became the product's failure, or a real failure was hidden.
import { Clock } from './support/temporal.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { StepResult, TestStep } from '@qa-army-platform/contracts';
import fc from 'fast-check';
import type { RunJob } from '../../src/runs/engine.ts';
import type { RunOutcome } from '../../src/runs/lifecycle.ts';
import { classify, type Report, type ReportStep } from '../../src/runs/e2e/report.ts';
import { DEFAULT_STEP_TIMEOUT_MS, findPrimaryReportStep } from '../../src/runs/e2e/step-runner.ts';
import type { StepAttemptFailureCode, StepAttemptInput, StepAttemptSummary } from '../../src/runs/session-handle.ts';
import { readableSteps } from './support/steps.ts';
import { stampRun } from '../../src/status/run-status.ts';
import type { AttemptInput } from '../../src/temporal/shared.ts';

const { ENGINE_FAILURE } = await import('../../src/temporal/shared.ts');
const { ApplicationFailure } = await import('@temporalio/workflow');
const { STEP_RUNNER_ACTIVITY_TIMEOUTS, testRunWorkflow } = await import('../../src/temporal/workflows.ts');

type StepEnd = 'PASSED' | 'FAILED' | StepAttemptFailureCode;
type FlowEnd = 'PASS' | 'FAILED' | 'BLOCKED';
interface Ended {
  outcome: RunOutcome;
  status: string;
  /** Every step attempt, in order; one list per browser session. */
  sessions: StepAttemptInput[][];
  /** The runner of every whole-Run attempt. */
  flows: string[];
}

/** One Run through testRunWorkflow. `step` says how a step attempt ends; `flow` runs the Run in one go instead. */
async function run(steps: TestStep[], o: { step?: (session: number, input: StepAttemptInput) => StepEnd; flow?: (n: number) => FlowEnd }, extra: Partial<RunJob> = {}): Promise<Ended> {
  const clock = new Clock();
  const sessions: StepAttemptInput[][] = [];
  const flows: string[] = [];
  let outcome: RunOutcome | undefined;
  const job = { runId: 'run', teamId: 'team', projectId: 'prj', testId: 't', testTitle: 'T', steps, platform: 'web', deviceModel: null, executionMode: 'fast', targetUrl: 'https://app.example/', ...extra } as RunJob;
  const quiet = Object.fromEntries(
    ['acquireDevice', 'noteAttempt', 'keepFirstFailure', 'previewRecording', 'keepDeviceLogs', 'keepScreengraph', 'placeOnAppMap', 'collectArtifacts', 'reconcileHandoffCleanup', 'releaseUser', 'sweepDevice', 'provisionUser', 'finalizeSessionActivity'].map((name) => [name, () => null]),
  );
  await clock.run(() => testRunWorkflow({ teamId: 'team', runId: 'run', job }), {
    activities: {
      ...quiet,
      planRun: () => ({ lanes: ['real'], skip: null }),
      markRunning: () => true,
      resolveStepHandoff: () => ({ mode: 'NONE' }),
      acquireSessionActivity: () => {
        if (!o.step) throw ApplicationFailure.create({ type: ENGINE_FAILURE, message: 'busy', details: [{ code: 'STEP_SESSION_UNAVAILABLE', message: 'busy', stage: 'dispatch', retryable: false }] });
        sessions.push([]);
        return { sessionId: `s${sessions.length}`, stickyTaskQueue: 'q' };
      },
      runStepActivity: (input: StepAttemptInput): StepAttemptSummary => {
        sessions.at(-1)!.push(input);
        const end = o.step!(sessions.length - 1, input);
        const { stepId, stepOrdinal, attempt, runner } = input;
        const base = { stepId, stepOrdinal, attempt, runner, durationMs: 1, modelCalls: 0, replayStartOffsetMs: 0, replayEndOffsetMs: 1 };
        return end === 'PASSED' || end === 'FAILED' ? { ...base, status: end, reason: end } : { ...base, status: 'BLOCKED', failureCode: end, reason: end };
      },
      runFlow: (input: AttemptInput) => {
        flows.push(input.job.runner ?? 'e2e');
        return { output: { featureName: 'T', result: o.flow!(flows.length - 1), description: 'D', issues: [], screenshots: [], steps: [] }, stepResults: [] };
      },
      finishRun: (input: { outcome: RunOutcome }) => void (outcome = input.outcome),
    },
  });
  const ended = outcome!;
  const { status } = stampRun(
    ended.kind === 'verdict' ? { status: 'completed', output: ended.output } : { status: 'failed', output: null },
    { mocked: { backend: false, device: false, data: false }, mockedDetail: [], retries: 0, modelCalls: 0 },
    ended.confirmation,
  );
  return { outcome: ended, status, sessions, flows };
}

const stepEnd = fc.constantFrom<StepEnd>('PASSED', 'PASSED', 'PASSED', 'PASSED', 'FAILED', 'NOT_ACTIONABLE', 'STEP_BUDGET_EXHAUSTED', 'STEP_TIMEOUT', 'POLICY_DENIED', 'ASSERTION_INCONCLUSIVE');
/** How each step ends in the first and the second session, by the first runner and by the fallback one. */
const script = fc.array(fc.array(fc.tuple(stepEnd, stepEnd), { minLength: 6, maxLength: 6 }), { minLength: 2, maxLength: 2 });
const play = (ends: StepEnd[][][]) => (session: number, { stepOrdinal, runner }: StepAttemptInput) => ends[session]![stepOrdinal - 1]![runner === 'midscene' ? 1 : 0]!;
const last = (attempts: StepAttemptInput[], end: (input: StepAttemptInput) => StepEnd) => end(attempts.at(-1)!);

test('70b9ed4: a Test that failed is run once more, FLAKY only when that passes, and nothing undecided is ever a failure', async () => {
  await fc.assert(
    fc.asyncProperty(readableSteps, script, async (steps, ends) => {
      const { status, sessions, outcome } = await run(steps, { step: play(ends) });
      const ended = sessions.map((attempts, s) => (attempts.length === 0 ? 'PASSED' : last(attempts, (input) => play(ends)(s, input))));
      if (ended[0] !== 'FAILED') {
        assert.equal(sessions.length, 1);
        assert.equal(outcome.confirmation, undefined);
        return assert.equal(status, ended[0] === 'PASSED' ? 'PASSED' : 'ERROR');
      }
      assert.equal(sessions.length, 2);
      assert.equal(status, ended[1] === 'PASSED' ? 'FLAKY' : ended[1] === 'FAILED' ? 'FAILED' : 'ERROR');
    }),
    { numRuns: 150 },
  );
});

const changesData = fc.constantFrom('Delete the project', 'Pay the invoice', 'Sign up with a new email', 'Place order');

test('70b9ed4: a failed Test that changes data is not run again, and stays FAILED', async () => {
  await fc.assert(
    fc.asyncProperty(readableSteps, changesData, fc.nat(), async (steps, title, at) => {
      const all = [...steps];
      all.splice(at % (steps.length + 1), 0, { type: 'act', title });
      const { status, sessions, outcome } = await run(all, { step: () => 'FAILED' });
      assert.equal(sessions.length, 1);
      assert.equal(status, 'FAILED');
      assert.equal(outcome.confirmation?.rerun, 'NOT_RUN');
    }),
    { numRuns: 30 },
  );
});

test('ac8100a: the fallback runner only gets a harmless step the first one could not carry out, never one that failed', async () => {
  await fc.assert(
    fc.asyncProperty(readableSteps, fc.option(changesData), script, async (steps, change, ends) => {
      const all: TestStep[] = change ? [...steps, { type: 'act', title: change }] : steps;
      const { sessions } = await run(all, { step: play(ends) });
      sessions.forEach((attempts, s) => attempts.forEach((input, i) => {
        const before = attempts[i - 1];
        const again = before?.stepOrdinal === input.stepOrdinal;
        assert.equal(input.attempt, again ? 2 : 1);
        if (!again) return assert.equal(input.runner, 'e2e');
        assert.equal(input.runner, 'midscene');
        assert.ok(['NOT_ACTIONABLE', 'STEP_BUDGET_EXHAUSTED'].includes(play(ends)(s, before)));
        assert.notEqual(input.step.title, change);
      }));
    }),
    { numRuns: 100 },
  );
});

test('ac8100a: every result names the step it is about, with disabled steps counted', async () => {
  await fc.assert(
    fc.asyncProperty(readableSteps, script, async (steps, ends) => {
      const { outcome, sessions } = await run(steps, { step: play(ends) });
      if (outcome.kind !== 'verdict') return;
      const results = outcome.stepResults as StepResult[];
      assert.deepEqual(results.map((r) => r.stepIndex), steps.map((_, i) => i));
      const ran = new Set(sessions.at(-1)!.map((input) => steps.indexOf(steps.filter((s) => !s.disabled)[input.stepOrdinal - 1]!)));
      for (const r of results) assert.equal(r.status !== 'skipped', ran.has(r.stepIndex));
    }),
    { numRuns: 100 },
  );
});

test('dcb27f4: a harmless web Run that was blocked is tried once by the fallback runner, one with a verdict never is', async () => {
  const flowEnd = fc.constantFrom<FlowEnd>('PASS', 'FAILED', 'BLOCKED');
  await fc.assert(
    fc.asyncProperty(readableSteps, fc.option(changesData), fc.array(flowEnd, { minLength: 4, maxLength: 4 }), async (steps, change, ends) => {
      const all: TestStep[] = change ? [...steps, { type: 'act', title: change }] : steps;
      const { status, flows } = await run(all, { flow: (n) => ends[n]! });
      // One execution, then the rerun of a failure; each may fall back.
      const expected: string[] = [];
      const execute = (): FlowEnd => {
        expected.push('e2e');
        const end = ends[expected.length - 1]!;
        if (end !== 'BLOCKED' || change) return end;
        expected.push('midscene');
        return ends[expected.length - 1]!;
      };
      const first = execute();
      const second = first === 'FAILED' && !change ? execute() : null;
      assert.deepEqual(flows, expected);
      const verdict = { PASS: 'PASSED', FAILED: 'FAILED', BLOCKED: 'ERROR' } as const;
      assert.equal(status, second === 'PASS' ? 'FLAKY' : verdict[second ?? first]);
    }),
    { numRuns: 100 },
  );
});

const reportStep = (over: Partial<ReportStep>): ReportStep => ({ id: 's', index: 0, kind: 'agent', api: 'agent.assert', label: 'The total shows', status: 'passed', startedAt: '2026-12-01T00:00:00Z', durationMs: 1, artifacts: [], ...over });
const reportOf = (steps: ReportStep[]): Report => ({
  schemaVersion: 'report-1',
  run: { id: 'r', status: 'failed', exitCode: 1, errors: [], results: [{ testId: 't', kind: 'test', titlePath: ['t'], file: 'f', status: 'failed', attempts: [{ index: 0, status: 'failed', startedAt: '2026-12-01T00:00:00Z', durationMs: 1, steps, artifacts: [], error: steps.findLast((s) => s.error)?.error }] }] },
});
const failure = (code: string, message: string, category = 'test') => ({ category, code, message, retryable: false }) as ReportStep['error'];

const outOfTime = fc.oneof(
  fc.tuple(fc.constantFrom('', ' ', '\n'), fc.constantFrom('operation timed out', 'Operation timed out', 'OPERATION TIMED OUT'), fc.constantFrom('', '.', ' ')).map((parts) => parts.join('')),
  fc.integer({ min: 1, max: 900_000 }).map((ms) => `agent.act exceeded its ${ms} ms timeout`),
);

test('c62fdf6: a runner that ran out of time is no verdict, and an assertion that quotes a timeout stays one', () => {
  fc.assert(
    fc.property(outOfTime, fc.stringMatching(/^[A-Za-z ]{1,20}$/), (message, text) => {
      const late = classify(reportOf([reportStep({ api: 'agent.waitFor', status: 'failed', error: failure('ACTION_FAILED', message) })]));
      assert.deepEqual([late.kind, late.kind === 'error' && [late.code, late.retryable]], ['error', ['E2E_STEP_TIMEOUT', true]]);
      for (const quoted of [message, `The page shows "${text}: ${message.trim()}"`]) {
        const judged = classify(reportOf([reportStep({ status: 'failed', error: failure('ASSERTION_FAILED', quoted) })]));
        assert.equal(judged.kind === 'verdict' && judged.verdict, 'FAILED');
      }
    }),
  );
});

test('70b9ed4: a check the judge could not decide leaves no verdict, and is not tried again', () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 60 }).filter((s) => !/throttl|quota|timed out|timeout|429|402/i.test(s)), (message) => {
      const { kind, ...rest } = classify(reportOf([reportStep({ status: 'failed', error: failure('ASSERTION_INCONCLUSIVE', message) })]));
      assert.equal(kind, 'error');
      assert.deepEqual([(rest as { code: string }).code, (rest as { retryable: boolean }).retryable], ['ASSERTION_INCONCLUSIVE', false]);
    }),
  );
});

test('019f0ed: a step is classified by where it ended, not by a wait it had already got past', () => {
  const status = fc.constantFrom<ReportStep['status']>('passed', 'failed', 'blocked', 'timed-out', 'cancelled');
  fc.assert(
    fc.property(fc.array(status, { minLength: 1, maxLength: 8 }), (statuses) => {
      const steps = statuses.map((s, i) => reportStep({ id: `s${i}`, index: i, status: s, ...(s === 'passed' ? {} : { error: failure('X', `at ${i}`) }) }));
      const found = findPrimaryReportStep(reportOf(steps))!;
      const stopped = statuses.findLastIndex((s) => s !== 'passed' && s !== 'cancelled');
      if (stopped >= 0) assert.equal(found.id, `s${stopped}`);
    }),
  );
});

test('bb8d0c8: Temporal gives a step more time than the runner gives itself to answer', () => {
  const ms = (words: string) => Number.parseFloat(words) * (/minute/.test(words) ? 60_000 : 1_000);
  // After its own limit the runner still has a browser that hangs to stop, which takes up to 10 s.
  assert.ok(ms(STEP_RUNNER_ACTIVITY_TIMEOUTS.startToCloseTimeout) >= DEFAULT_STEP_TIMEOUT_MS + 10_000);
});
