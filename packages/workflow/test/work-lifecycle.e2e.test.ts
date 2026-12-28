// SPDX-License-Identifier: MIT
// How explorations and hunts begin, are stopped and end, on real Temporal, the real worker and real Chromium. Only the
// planner and the product's own records are stand-ins.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { BugHuntInput } from '../src/temporal/bug-hunt.ts';
import type { DecideNextExploreStepInput, ExploreFindingRecord } from '../src/temporal/discovery-run.ts';
import { intentSynthesisWorkflowId } from '../src/temporal/intent-synthesis.ts';
import { CONTROL_QUEUE, DISCOVERY_RUN_WORKFLOW_TYPE, type ExploreStepDecision } from '../src/temporal/shared.ts';
import type { WorkAnswer, WorkEnding, WorkLifecycleActivities, WorkRef } from '../src/temporal/work-lifecycle.ts';
import { explore, exploreInput, RUN, withFirstRunWorker } from './support/first-run-worker.ts';

/** The product's records of the work, kept in memory. */
function records(answer: (asked: number) => WorkAnswer = () => ({ allowed: true })) {
  const log = { begun: [] as WorkRef[], findings: [] as ExploreFindingRecord[], ended: [] as (WorkRef & WorkEnding)[], asked: 0 };
  const workLifecycle: WorkLifecycleActivities = {
    beginWork: async (work) => { log.begun.push(work); return { allowed: true }; },
    checkWork: async () => answer(++log.asked),
    saveWorkFinding: async ({ finding }) => { log.findings.push(finding); },
    endWork: async (ending) => { log.ended.push(ending); },
  };
  return { log, workLifecycle };
}

const open = (route: string): ExploreStepDecision => ({ action: 'step', runner: 'e2e', title: `Open ${route}`, instruction: `Open ${route}`, targetRoute: route });

test('one product stands for fifty, a sign-in wall is named, and what looks wrong is saved', { timeout: 120_000 }, async (t) => {
  const { log, workLifecycle } = records();
  const seen: DecideNextExploreStepInput['observation'][] = [];
  const plan = (input: DecideNextExploreStepInput): ExploreStepDecision => {
    seen.push(input.observation);
    if (input.observation.routePath === '/waitlist') {
      const finding = { title: 'Buy now leads to a waitlist', expected: 'Checkout opens', actual: 'A waitlist page opens' };
      return { ...open('/shop'), finding };
    }
    if (input.turnsCompleted === 0) return open('/pricing');
    if (input.observation.routePath === '/pricing') return { action: 'step', runner: 'e2e', title: 'Buy now', instruction: 'Click "Buy now"' };
    const next = input.unvisitedRoutes?.[0];
    return next ? open(next) : { action: 'stop', stopReason: 'finished' };
  };
  await explore(t, { site: { shop: true }, routes: [], plan, ports: { workLifecycle }, input: { maxSteps: 12 } }, ({ result, performed }) => {
    const shop = seen.find((o) => o.routePath === '/shop')!;
    console.log(JSON.stringify({ steps: performed.map((p) => p.instruction), repeated: shop.repeated, blocked: result.blocked, signInRoute: result.signInRoute }));
    assert.match(shop.interactiveSummary ?? '', /Continue to secure checkout/, 'the button after 50 cards is on the list');
    assert.ok(shop.repeated?.some((line) => line.startsWith('50 like ')), 'and the cards are named once');
    assert.equal(performed.filter((p) => /\/shop\/item-/.test(p.instruction)).length, 1, 'one product page was opened');
    assert.equal(result.signInRoute, '/login');
    assert.deepEqual(result.blocked, { reason: 'SIGN_IN_WALL', detail: '/account asks for a sign-in at /login.' });
    assert.equal(log.findings.length, 1);
    assert.equal(log.findings[0]!.path, '/waitlist');
    assert.deepEqual(log.findings[0]!.reproduction, ['Open /pricing', 'Click "Buy now"']);
    assert.deepEqual(result.findings.map((f) => f.title), ['Buy now leads to a waitlist'], 'the result carries it too');
    assert.equal(log.begun.length, 1);
    assert.deepEqual(log.ended.map(({ status, closed, blocked }) => ({ status, closed, blocked: blocked?.reason })), [{ status: 'COMPLETED', closed: true, blocked: 'SIGN_IN_WALL' }]);
  });
});

test('a site that is down is reported as down after one look', { timeout: 120_000 }, async (t) => {
  const { log, workLifecycle } = records();
  await explore(t, { site: { status: 503 }, ports: { workLifecycle } }, ({ result, performed, planned }) => {
    assert.equal(planned + performed.length, 0);
    assert.equal(result.blocked?.reason, 'SITE_UNREACHABLE');
    assert.match(log.ended[0]!.blocked!.detail, /answered with an error \(HTTP 503\)/);
  });
});

test('cancelling closes the browser within 15 seconds, keeps the finding, and nothing goes on', { timeout: 120_000 }, async (t) => {
  const { log, workLifecycle } = records();
  let saved = 0;
  const plan = (input: DecideNextExploreStepInput): ExploreStepDecision =>
    input.turnsCompleted === 0
      ? open('/pricing')
      : { ...open('/docs'), finding: { title: 'The price is missing', expected: 'A price', actual: 'None' } };
  const ports = { workLifecycle, decideNextExploreStep: async (input: DecideNextExploreStepInput) => plan(input), onDiscoveryComplete: async () => { saved += 1; } };
  await withFirstRunWorker(t, { ports, hangs: (instruction) => instruction === 'Open /docs' }, async ({ client, site, performed, sessionManager, replay }) => {
    const handle = await client.start(DISCOVERY_RUN_WORKFLOW_TYPE, { taskQueue: CONTROL_QUEUE, workflowId: 'wf-cancel', args: [exploreInput(`${site.origin}/`, { cycleId: 'cyc_1' })] });
    while (!performed.some((p) => p.instruction === 'Open /docs')) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 1_000));
    const from = Date.now();
    await handle.cancel();
    await assert.rejects(handle.result());
    const took = Date.now() - from;
    console.log(JSON.stringify({ cancelledInMs: took, ended: log.ended, saved }));
    assert.ok(took < 15_000, `it ended ${took} ms after the cancellation`);
    assert.equal(sessionManager.activeSessionCount(), 0, 'the browser is closed');
    assert.deepEqual(log.findings.map((f) => f.title), ['The price is missing']);
    assert.deepEqual(log.ended.map(({ status, closed, cycleId }) => ({ status, closed, cycleId })), [{ status: 'CANCELLED', closed: true, cycleId: 'cyc_1' }]);
    assert.equal(saved, 1, 'the pages it saw are saved');
    const steps = performed.length;
    await new Promise((r) => setTimeout(r, 2_000));
    assert.equal(performed.length, steps, 'nothing went on');
    await replay(handle);
  });
});

test('a stopped cycle stops its exploration, which ends as cancelled', { timeout: 120_000 }, async (t) => {
  const { log, workLifecycle } = records((asked) => (asked > 2 ? { allowed: false, reason: 'CYCLE_STOPPED' } : { allowed: true }));
  await explore(t, { ports: { workLifecycle }, input: { cycleId: 'cyc_2' } }, ({ result, performed }) => {
    assert.equal(performed.length, 2);
    assert.equal(result.summary, 'This cycle was stopped.');
    assert.equal(log.ended[0]!.status, 'CANCELLED');
  });
});

test('one broken hunter does not lose what another found, and a synthesis that is running hears of it', { timeout: 180_000 }, async (t) => {
  const { log, workLifecycle } = records();
  const synthesised: string[] = [];
  let explorations: number | undefined;
  const hunt: BugHuntInput = {
    huntId: 'hnt_1', workspaceId: 'wsp_1', projectId: 'prj_hunt', targetUrl: 'http://placeholder/', surface: 'web', count: 2, maxConcurrent: 1, personas: [], verifyRepros: false, cycleId: 'cyc_3',
  };
  const charter = (hunterIndex: number, goal: string) => ({ hunterIndex, personaId: 'p', personaPrompt: '', goal });
  await withFirstRunWorker(t, {
    ports: {
      workLifecycle,
      decideNextExploreStep: async (input) => {
        if (input.run.goal === 'break') throw new Error('planner is broken');
        return input.turnsCompleted === 0 ? { ...open('/pricing'), finding: { title: 'Seen by hunter 2', expected: 'a', actual: 'b' } } : { action: 'stop', stopReason: 'finished' };
      },
      bugHuntActivities: {
        planBugHuntCharters: async () => [charter(1, 'break'), charter(2, 'look')],
        triageAndAuthorRepros: async (input) => { explorations = input.explorations.length; return { deduplicated: input.explorations.flatMap((e) => e.findings), reproCandidates: [] }; },
        finalizeBugHuntAndMemory: async (input) => ({ confirmedBugs: [], unverifiedFindings: input.deduplicated, memoryReceiptId: 'mem_1' }),
      },
      intentSynthesisActivities: {
        syncScreengraphNodesAndEdges: async (input) => {
          synthesised.push(input.trigger);
          // Still busy with the first trigger when the hunter ends.
          if (synthesised.length === 1) while (log.ended.length < 2) await new Promise((r) => setTimeout(r, 200));
          return { syncedScreens: 0, syncedMoves: 0, linkedMemoryEdges: 0 };
        },
      },
    },
  }, async ({ client, site, replay }) => {
    const synthesis = await client.start('IntentScreengraphSynthesisWorkflow', {
      taskQueue: CONTROL_QUEUE, workflowId: intentSynthesisWorkflowId('prj_hunt'), args: [{ workspaceId: 'wsp_1', projectId: 'prj_hunt', trigger: 'MANUAL_SYNTHESIZE' }],
    });
    const handle = await client.start('BugHuntWorkflow', { taskQueue: CONTROL_QUEUE, workflowId: 'wf-hunt', args: [{ ...hunt, targetUrl: `${site.origin}/` }] });
    const summary = await handle.result();
    await synthesis.result();
    console.log(JSON.stringify({ synthesised, ended: log.ended.map((e) => `${e.purpose} ${e.sourceId} ${e.status}`) }));
    assert.equal(explorations, 1);
    assert.deepEqual(summary.unverifiedFindings.map((f: ExploreFindingRecord) => f.title), ['Seen by hunter 2']);
    assert.deepEqual(log.ended.map((e) => `${e.sourceId} ${e.status}`), ['hnt_1-exp-1 FAILED', 'hnt_1-exp-2 COMPLETED', 'hnt_1 COMPLETED']);
    assert.deepEqual(synthesised, ['MANUAL_SYNTHESIZE', 'DISCOVERY_COMPLETED'], 'the running synthesis made a second pass');
    await replay(handle);
  });
  assert.ok(RUN);
});
