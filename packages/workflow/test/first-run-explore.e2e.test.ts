// SPDX-License-Identifier: MIT
// First exploration, end to end: real Temporal, the real worker, real Chromium and a local site. The planner is
// scripted to do what a model with a one-track mind does, always proposing the page's most prominent control,
// and the step runner clicks for real. No model is called.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';
import { Connection, WorkflowClient } from '@temporalio/client';
import { Worker } from '@temporalio/worker';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import { createPrCheckWorker, WORKFLOWS_PATH } from '../src/pr-check-worker-factory.ts';
import { LocalEvidenceStore } from '../src/runs/evidence.ts';
import { E2eStepRunner } from '../src/runs/e2e/step-runner.ts';
import type { StepRunnerPort } from '../src/runs/session-handle.ts';
import type { DecideNextExploreStepInput, DiscoveryExecutionResult, DiscoveryRunInput } from '../src/temporal/discovery-run.ts';
import { CONTROL_QUEUE, DISCOVERY_RUN_WORKFLOW_TYPE, type ExploreStepDecision, type StepRunnerKind } from '../src/temporal/shared.ts';
import { SITE_ROUTES, startFirstRunSite } from './support/first-run-site.ts';

const TRANSCODE_SECONDS = 8;
const WORKSPACE = '7d1f4c62-3f0a-4f5e-9a51-0c1f6a2b9d10';
const RUN = '2b8e0f3a-6c47-4d1b-8e29-5a9d7c3f1e04';

async function freePort(): Promise<number> {
  return await new Promise((done, fail) => {
    const srv = createServer();
    srv.once('error', fail);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => done(port));
    });
  });
}

/** What a model that is told nothing about earlier turns keeps doing: the biggest button on the page. */
function oneTrackPlanner(input: DecideNextExploreStepInput): ExploreStepDecision {
  const primary = { '/': 'Start free trial', '/pricing': 'Buy now', '/waitlist': 'Notify me', '/features': 'Watch demo', '/docs': 'Search docs', '/contact': 'Chat with us' }[
    input.observation.routePath
  ];
  return primary
    ? { action: 'step', runner: 'e2e', title: `Click ${primary}`, instruction: `Click the "${primary}" button` }
    : { action: 'stop', stopReason: 'finished' };
}

interface Explored {
  readonly result: DiscoveryExecutionResult;
  readonly performed: readonly { route: string; url: string; instruction: string; runner: StepRunnerKind }[];
  /** How often the planner was asked. */
  readonly planned: number;
  readonly releasedAfterMs: number;
  readonly sessionManager: LocalChromiumSessionManager;
  readonly evidence: LocalEvidenceStore;
  stopWorker(): Promise<void>;
}

/** Explores `targetUrl` with a worker of its own, replays the finished workflow, and hands over what happened. */
async function explore(
  t: TestContext,
  options: { readonly host?: string; readonly validateTargetUrl?: (url: string) => Promise<unknown>; readonly privateUrl?: string; readonly routes?: readonly string[]; readonly allowExploreAddress?: (address: string) => boolean },
  check: (explored: Explored) => void | Promise<void>,
): Promise<void> {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'qa-first-run-')));
  const site = await startFirstRunSite(options.privateUrl);
  const port = await freePort();
  const temporal = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port), '--headless'], { stdio: 'ignore' });
  let connection: Connection | undefined;
  let worker: Awaited<ReturnType<typeof createPrCheckWorker>> | undefined;
  let running: Promise<void> | undefined;
  try {
    for (let i = 0; i < 75 && !connection; i++) connection = await Connection.connect({ address: `127.0.0.1:${port}` }).catch(async () => { await new Promise((r) => setTimeout(r, 200)); return undefined; });
    if (!connection) return t.skip('temporal CLI dev server unavailable in this environment');

    // A real ffmpeg behind a delay, standing in for the transcode of a long recording on a busy host.
    const slowFfmpeg = join(work, 'slow-ffmpeg.sh');
    writeFileSync(slowFfmpeg, `#!/bin/sh\nsleep ${TRANSCODE_SECONDS}\nexec ffmpeg "$@"\n`);
    chmodSync(slowFfmpeg, 0o755);

    const evidence = new LocalEvidenceStore(join(work, 'evidence'));
    const sessionManager = new LocalChromiumSessionManager({ workDir: join(work, 'runs'), evidence, workerId: 'first-run', ffmpeg: slowFfmpeg });
    const performed: { route: string; url: string; instruction: string; runner: StepRunnerKind }[] = [];
    const runner = (kind: StepRunnerKind): StepRunnerPort => ({
      runner: kind,
      async runStep(input) {
        const started = Date.now();
        const page = sessionManager.getLivePage(input.session.sessionId)!;
        const instruction = input.step.title;
        performed.push({ route: new URL(page.url()).pathname, url: page.url(), instruction, runner: kind });
        const open = /^open\s+(\S+)$/i.exec(instruction);
        if (open) await page.goto(new URL(open[1]!, input.session.targetOrigin).href).catch(() => {});
        else await page.getByText(/"([^"]+)"/.exec(instruction)![1]!, { exact: true }).click({ timeout: 5_000 });
        await page.waitForLoadState('domcontentloaded');
        return {
          stepId: input.stepId, stepOrdinal: input.stepOrdinal, attempt: 1, runner: kind, status: 'PASSED', observedUrl: page.url(),
          durationMs: Date.now() - started, modelCalls: 0, replayStartOffsetMs: 0, replayEndOffsetMs: 0,
        };
      },
    });
    let explored = 0;
    let planned = 0;
    worker = await createPrCheckWorker({
      hosted: false,
      ports: {
        evidence,
        users: null,
        decideNextExploreStep: async (input) => { planned += 1; return oneTrackPlanner(input); },
        ...(options.validateTargetUrl ? { validateTargetUrl: options.validateTargetUrl } : {}),
        ...(options.allowExploreAddress ? { allowExploreAddress: options.allowExploreAddress } : {}),
        onDiscoveryComplete: async () => { explored = Date.now(); },
      },
      temporal: { address: `127.0.0.1:${port}`, namespace: 'default' },
      workDir: join(work, 'runs'),
      deviceSlots: 1,
      localSlots: 1,
      env: { ...process.env, QA_ARMY_DB: join(work, 'runs.db') },
      sessionManager,
      stepRunners: { e2e: runner('e2e'), midscene: runner('midscene') },
      log: () => {},
    });
    running = worker.run();

    const input: DiscoveryRunInput = {
      exploreRunId: RUN, runId: RUN, workspaceId: WORKSPACE, projectId: 'prj_local', targetUrl: `${options.host ? site.originOf(options.host) : site.origin}/`,
      surface: 'web', goal: 'Explore the main journeys', mode: 'read-only', maxSteps: 10, timeoutMs: 180_000, contextEnriched: true,
      reconSeed: { routes: options.routes ?? SITE_ROUTES, provider: 'http-probe' },
    };
    const handle = await new WorkflowClient({ connection }).start(DISCOVERY_RUN_WORKFLOW_TYPE, { taskQueue: CONTROL_QUEUE, workflowId: 'wf-first-run', args: [input] });
    const result = (await handle.result()) as DiscoveryExecutionResult;
    const releasedAfterMs = Date.now() - explored;


    await Worker.runReplayHistory({ workflowsPath: WORKFLOWS_PATH }, await handle.fetchHistory());
    await check({
      result, performed, planned, releasedAfterMs, sessionManager, evidence,
      stopWorker: async () => { worker!.shutdown(); await running; },
    });
  } finally {
    try { worker?.shutdown(); } catch { /* already stopped */ }
    await running?.catch(() => {});
    await connection?.close().catch(() => {});
    temporal.kill('SIGKILL');
    await site.close();
    rmSync(work, { recursive: true, force: true });
  }
}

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
  await explore(t, { host: 'localhost', validateTargetUrl }, ({ result, planned }) => {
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
    await explore(t, { privateUrl, routes: ['/internal', '/pricing'], allowExploreAddress: (address) => { asked.add(address); return address === '127.0.0.1'; } }, ({ result, performed }) => {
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
