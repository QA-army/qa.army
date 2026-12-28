// SPDX-License-Identifier: MIT
// A new Project from its first look to its first results, on real Temporal, the real worker and real Chromium. The
// planner and what the product itself does (saving Tests, starting and judging Runs) are stand-ins.
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { DecideNextExploreStepInput } from '../src/temporal/discovery-run.ts';
import type { FirstRunJourney, FirstRunState } from '../src/temporal/first-run.ts';
import type { OnboardingProjectWorkflowInput, OnboardingProjectWorkflowResult } from '../src/temporal/onboarding-project.ts';
import { CONTROL_QUEUE, ONBOARDING_PROJECT_WORKFLOW_TYPE, type ExploreStepDecision } from '../src/temporal/shared.ts';
import { type FirstRunWorker, type FirstRunWorkerOptions, RUN, withFirstRunWorker, WORKSPACE } from './support/first-run-worker.ts';

const journey: FirstRunJourney = {
  name: 'Buy the Pro plan', goal: 'A visitor wants the Pro plan.', expected: 'A payment page is open', startRoute: '/pricing', steps: ['Open the prices', 'Press "Buy now"', 'Reach the payment page'],
};

/** Opens the first page that nobody opened. */
const openWhatIsLeft = (input: DecideNextExploreStepInput): ExploreStepDecision => {
  const next = input.unvisitedRoutes?.[0];
  return next ? { action: 'step', runner: 'e2e', title: `Open ${next}`, instruction: `Open ${next}`, targetRoute: next } : { action: 'stop', stopReason: 'finished' };
};

interface Onboarding {
  readonly calls: string[];
  readonly given: { journeys?: readonly FirstRunJourney[]; signInRoute?: string; blocked?: string };
}

function product(origin: () => string, options: { readonly looks?: number; readonly fails?: string } = {}) {
  const log: Onboarding = { calls: [], given: {} };
  let looks = 0;
  const suite = { testId: 'tst_1', routes: ['/pricing'], compiledTestNames: [journey.name], screenCount: 1, moveCount: 0, detectedAuthWall: false, tests: [{ testId: 'tst_1', name: journey.name }] };
  const did = <T>(name: string, result: (input: any) => T | Promise<T>) => async (input: unknown): Promise<T> => {
    log.calls.push(name);
    if (options.fails === name) throw new Error(`${name} is down`);
    return result(input);
  };
  const generationActivities = {
    validateAndFastProbe: did('probe', () => ({ safeTargetUrl: `${origin()}/`, exploreRunId: RUN, goal: 'Explore the main journeys', reconSeed: { routes: ['/pricing'], provider: 'http-probe' }, detectedAuthWall: false, reconPending: true })),
    finishRecon: did('recon', () => ({ routes: ['/features', '/docs'], provider: 'map' })),
    planFirstRunJourneys: did('plan', () => ({ journeys: [journey] })),
    compileAndCommitStarterSuite: did('commit', ({ journeys }) => { log.given.journeys = journeys; return suite; }),
    commitDeterministicFallback: did('fallback', () => suite),
    hydrateProjectIntent: did('intent', () => ({ ok: true, status: 'READY' })),
    seedStarterPersonas: did('personas', () => ({ ok: true, status: 'READY' })),
    finalizeOnboardingEnrichment: did('finalize', () => undefined),
    failOnboardingGeneration: did('fail', () => undefined),
    startFirstRun: did('start', ({ signInRoute, blocked }): FirstRunState => {
      Object.assign(log.given, { signInRoute, blocked: blocked?.reason });
      return { done: false, data: { runs: ['run_1'] } };
    }),
    advanceFirstRun: did('look', ({ state }): FirstRunState => ({ ...state, done: ++looks >= (options.looks ?? 2) })),
  };
  return { log, generationActivities };
}

const request: OnboardingProjectWorkflowInput = { userId: 'usr_1', generationId: 'tgn_1', workspaceId: WORKSPACE, projectId: 'prj_local', projectName: 'Acme', targetUrl: 'https://acme.example/' };

async function onboard(
  t: TestContext,
  options: { readonly looks?: number; readonly fails?: string; readonly site?: FirstRunWorkerOptions['site'] },
  check: (seen: Onboarding & { readonly result: OnboardingProjectWorkflowResult; readonly performed: FirstRunWorker['performed'] }) => void,
): Promise<void> {
  let origin = '';
  const { log, generationActivities } = product(() => origin, options);
  const ports = { generationActivities: generationActivities as never, decideNextExploreStep: async (input: DecideNextExploreStepInput) => openWhatIsLeft(input) };
  await withFirstRunWorker(t, { ...(options.site ? { site: options.site } : {}), ports }, async (worker) => {
    origin = worker.site.origin;
    const handle = await worker.client.start(ONBOARDING_PROJECT_WORKFLOW_TYPE, { taskQueue: CONTROL_QUEUE, workflowId: 'wf-onboarding', args: [request] });
    const result = (await handle.result()) as OnboardingProjectWorkflowResult;
    await worker.replay(handle);
    console.log(JSON.stringify({ result, calls: log.calls, opened: worker.performed.map((p) => p.instruction) }));
    check({ ...log, result, performed: worker.performed });
  });
}

test('a map that comes late is still explored, journeys become Tests, and their Runs are followed to the end', { timeout: 120_000 }, async (t) => {
  await onboard(t, {}, ({ result, calls, given, performed }) => {
    assert.deepEqual(result, { status: 'READY', testId: 'tst_1', fallbackUsed: false });
    const opened = performed.map((p) => p.instruction);
    for (const route of ['/features', '/docs']) assert.ok(opened.includes(`Open ${route}`), `${route} came from the late map`);
    assert.deepEqual(given.journeys, [journey]);
    assert.ok(calls.indexOf('plan') < calls.indexOf('commit') && calls.indexOf('commit') < calls.indexOf('start'));
    assert.equal(calls.filter((call) => call === 'look').length, 2, 'nothing is read after the last result');
  });
});

test('without journeys the explored paths are saved and checked instead', { timeout: 120_000 }, async (t) => {
  await onboard(t, { fails: 'plan' }, ({ result, calls, given }) => {
    assert.equal(result.status, 'READY');
    assert.equal(given.journeys, undefined);
    assert.ok(calls.includes('start'));
  });
});

test('first Runs that cannot be started do not take the Tests away', { timeout: 120_000 }, async (t) => {
  await onboard(t, { fails: 'start' }, ({ result, calls }) => {
    assert.deepEqual(result, { status: 'READY', testId: 'tst_1', fallbackUsed: false });
    assert.ok(calls.includes('finalize'));
  });
});

test('a site that is down is reported to the first Runs as down', { timeout: 120_000 }, async (t) => {
  await onboard(t, { site: { status: 503 }, looks: 1 }, ({ given, performed }) => {
    assert.equal(performed.length, 0);
    assert.equal(given.blocked, 'SITE_UNREACHABLE');
  });
});
