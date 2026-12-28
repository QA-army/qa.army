// SPDX-License-Identifier: MIT
// First exploration, end to end: real Temporal, the real worker, real Chromium and a local site. The planner is
// scripted to do what a model with a one-track mind does, always proposing the page's most prominent control,
// and the step runner clicks for real. No model is called.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import { LocalEvidenceStore } from '../src/runs/evidence.ts';
import { E2eStepRunner } from '../src/runs/e2e/step-runner.ts';
import { SITE_ROUTES, startFirstRunSite } from './support/first-run-site.ts';
import { explore, RUN, TRANSCODE_SECONDS, WORKSPACE } from './support/first-run-worker.ts';

test('a first exploration moves on from a dead button, reaches the site and is done before its video is', { timeout: 300_000 }, async (t) => {
  await explore(t, {}, async ({ result, performed, releasedAfterMs, sessionManager, evidence, stopWorker }) => {
    const seen = new Set<string>();
    const repeats = performed.filter(({ route, instruction, runner: kind }) => {
      const key = `${kind} ${route} ${instruction}`;
      return seen.has(key) || !seen.add(key);
    }).length;
    console.log(JSON.stringify({
      turns: performed.length, repeatedActions: repeats, clicksOfDeadHomeButton: performed.filter((p) => p.instruction.includes('Start free trial')).length,
      routes: result.visitedRoutes, tests: result.compiledTests?.map((c) => `${c.title} (${c.steps.length} steps)`), releasedAfterMs, slotsHeld: sessionManager.activeSessionCount(),
    }, null, 1));

    assert.equal(repeats, 0, 'no action that changed nothing is performed twice by the same runner on the same page');
    for (const route of ['/', ...SITE_ROUTES]) assert.ok(result.visitedRoutes?.includes(route), `${route} was reached`);
    assert.ok(result.visitedRoutes?.includes('/waitlist'), 'the step behind the pricing button was reached');
    assert.ok(result.compiledTests?.some((c) => c.title === 'Go from Pricing to Waitlist'), 'the path from pricing to the waitlist is one Test');
    assert.ok(result.compiledTests?.every((c) => !c.steps.some((s) => s.title.includes('Start free trial'))), 'a click that changed nothing is in no Test');
    assert.equal(sessionManager.activeSessionCount(), 0, 'the browser slot is free');
    assert.ok(releasedAfterMs < TRANSCODE_SECONDS * 1_000, `done ${releasedAfterMs} ms after exploring, without the transcode`);

    // Shutdown waits for the recording, so it is saved even when the worker stops right after a Run.
    await stopWorker();
    const video = await evidence.get(WORKSPACE, RUN, 'video.mp4');
    assert.ok(video && video.bytes.byteLength > 0, 'the recording is saved');
  });
});

test('a site that redirects to its own www address is explored there', { timeout: 300_000 }, async (t) => {
  await explore(t, { host: 'localhost' }, ({ result, performed, planned }) => {
    const www = result.settledTargetUrl!;
    console.log(JSON.stringify({ settledTargetUrl: www, planned, routes: result.visitedRoutes, tests: result.compiledTests?.map((c) => c.title) }));
    assert.match(www, /^http:\/\/www\.localhost:\d+\/$/);
    assert.ok(planned > 1, 'the planner was asked');
    for (const route of ['/', ...SITE_ROUTES, '/waitlist']) assert.ok(result.visitedRoutes?.includes(route), `${route} was reached`);
    assert.ok(performed.every(({ url }) => url.startsWith(www)), 'every step ran on the www address');
    assert.ok(result.compiledTests?.some((c) => c.title === 'Go from Pricing to Waitlist'), 'the path from pricing to the waitlist is one Test');
    assert.equal(result.redirectedTo, undefined);
  });
});

test('a site that redirects to another host is left alone, with the reason', { timeout: 300_000 }, async (t) => {
  await explore(t, { host: 'partner.localhost' }, ({ result, performed, planned }) => {
    console.log(JSON.stringify({ redirectedTo: result.redirectedTo, turns: result.stepsCompleted, summary: result.summary }));
    assert.equal(planned, 0);
    assert.equal(performed.length, 0);
    assert.match(result.redirectedTo ?? '', /^http:\/\/login\.localhost:\d+$/);
    assert.match(result.summary, /partner\.localhost:\d+\/ redirects to http:\/\/login\.localhost:\d+, which is outside this address/);
    assert.equal(result.settledTargetUrl, undefined);
    assert.deepEqual(result.observedSteps ?? [], []);
    assert.equal(result.stepsCompleted, 1, 'it stopped at the first repeat');
  });
});

test('a www address that fails the address check is not explored', { timeout: 300_000 }, async (t) => {
  const checked: string[] = [];
  const validateTargetUrl = async (url: string) => { checked.push(url); throw new Error('resolves to a private network'); };
  await explore(t, { host: 'localhost', ports: { validateTargetUrl } }, ({ result, planned }) => {
    assert.equal(checked.length, 1);
    assert.match(checked[0]!, /^http:\/\/www\.localhost:\d+$/);
    assert.equal(planned, 0);
    assert.equal(result.settledTargetUrl, undefined);
    assert.match(result.redirectedTo ?? '', /www\.localhost/);
  });
});

test('a Run opens a page on the www address its site redirects to, without a model', { timeout: 120_000 }, async () => {
  const site = await startFirstRunSite();
  const workDir = mkdtempSync(join(tmpdir(), 'qa-www-run-'));
  const evidence = new LocalEvidenceStore(join(workDir, 'evidence'));
  const manager = new LocalChromiumSessionManager({ workDir, evidence, workerId: 'www-run' });
  const e2eRoot = fileURLToPath(new URL('..', import.meta.url));
  const runner = new E2eStepRunner({
    e2eRoot, projectDir: join(e2eRoot, 'e2e', 'web'), workDir, endpointResolver: manager,
    getLivePage: (id) => manager.getLivePage(id), evidence, persistentServer: true, stepTimeoutMs: 60_000,
    // No model answers here, so a step that needs one fails.
    env: { QAARMY_AGENT_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'loopback', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9/v1' },
  });
  const page = `${site.originOf('www.localhost')}/pricing`;
  const step = { type: 'act' as const, title: `Open ${page}` };
  const job = {
    runId: 'run-www', teamId: 'wsp-www', projectId: 'prj-www', testId: 'tst-www', testTitle: 'Open pricing', platform: 'web' as const,
    deviceModel: null, executionMode: 'fast' as const, targetUrl: `${site.originOf('localhost')}/`,
    // The last step of a Run is always judged by a model, so the one under test is not the last.
    steps: [step, { type: 'screenshot' as const, title: 'Pricing' }],
  };
  const session = await manager.openSession({ job, lane: 'real', attemptId: 'a1' });
  try {
    const summary = await runner.runStep({ session, job, stepOrdinal: 1, stepId: 'step-1', step, attempt: 1, runner: 'e2e', userRef: null });
    console.log(JSON.stringify({ status: summary.status, reason: summary.reason, rows: summary.activities?.map((a) => a.title ?? a) }));
    assert.equal(summary.status, 'PASSED', summary.reason ?? '');
    assert.equal(manager.getLivePage(session.sessionId)?.url(), page);
  } finally {
    await runner.closeSession(session.sessionId).catch(() => {});
    await manager.finalizeSession(session).catch(() => {});
    await site.close();
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('an exploration never connects to an address that is not public, not even through a redirect', { timeout: 300_000 }, async (t) => {
  let reached = 0;
  const internal = createHttpServer((_req, res) => { reached += 1; res.end('internal'); });
  await new Promise<void>((done) => internal.listen(0, '::1', done));
  const privateUrl = `http://[::1]:${(internal.address() as { port: number }).port}/latest/meta-data/`;
  const asked = new Set<string>();
  try {
    await explore(t, { site: { privateUrl }, routes: ['/internal', '/pricing'], ports: { allowExploreAddress: (address) => { asked.add(address); return address === '127.0.0.1'; } } }, ({ result, performed }) => {
      console.log(JSON.stringify({ reached, asked: [...asked], routes: result.visitedRoutes }));
      assert.ok(asked.has('::1'), 'the browser tried');
      assert.equal(reached, 0, 'and never got through');
      assert.ok(performed.some(({ instruction }) => /internal/.test(instruction)), 'the redirecting page was opened');
      assert.ok(result.visitedRoutes?.includes('/pricing'), 'the rest of the site was still explored');
    });
  } finally {
    await new Promise((done) => internal.close(done));
  }
});
