// SPDX-License-Identifier: MIT
// First exploration, end to end: real Temporal, the real worker, real Chromium and a local site. The planner is
// scripted to do what a model with a one-track mind does, always proposing the page's most prominent control,
// and the step runner clicks for real. No model is called.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Connection, WorkflowClient } from '@temporalio/client';
import { Worker } from '@temporalio/worker';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import { createPrCheckWorker, WORKFLOWS_PATH } from '../src/pr-check-worker-factory.ts';
import { LocalEvidenceStore } from '../src/runs/evidence.ts';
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

test('a first exploration moves on from a dead button, reaches the site and is done before its video is', { timeout: 300_000 }, async (t) => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'qa-first-run-')));
  const site = await startFirstRunSite();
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
    const performed: { route: string; instruction: string; runner: StepRunnerKind }[] = [];
    const runner = (kind: StepRunnerKind): StepRunnerPort => ({
      runner: kind,
      async runStep(input) {
        const started = Date.now();
        const page = sessionManager.getLivePage(input.session.sessionId)!;
        const instruction = input.step.title;
        performed.push({ route: new URL(page.url()).pathname, instruction, runner: kind });
        const open = /^open\s+(\S+)$/i.exec(instruction);
        if (open) await page.goto(new URL(open[1]!, site.origin).href);
        else await page.getByText(/"([^"]+)"/.exec(instruction)![1]!, { exact: true }).click({ timeout: 5_000 });
        await page.waitForLoadState('domcontentloaded');
        return {
          stepId: input.stepId, stepOrdinal: input.stepOrdinal, attempt: 1, runner: kind, status: 'PASSED', observedUrl: page.url(),
          durationMs: Date.now() - started, modelCalls: 0, replayStartOffsetMs: 0, replayEndOffsetMs: 0,
        };
      },
    });
    let explored = 0;
    worker = await createPrCheckWorker({
      hosted: false,
      ports: {
        evidence,
        users: null,
        decideNextExploreStep: async (input) => oneTrackPlanner(input),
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
      exploreRunId: RUN, runId: RUN, workspaceId: WORKSPACE, projectId: 'prj_local', targetUrl: `${site.origin}/`,
      surface: 'web', goal: 'Explore the main journeys', mode: 'read-only', maxSteps: 10, timeoutMs: 180_000, contextEnriched: true,
      reconSeed: { routes: SITE_ROUTES, provider: 'http-probe' },
    };
    const handle = await new WorkflowClient({ connection }).start(DISCOVERY_RUN_WORKFLOW_TYPE, { taskQueue: CONTROL_QUEUE, workflowId: 'wf-first-run', args: [input] });
    const result = (await handle.result()) as DiscoveryExecutionResult;
    const releasedAfterMs = Date.now() - explored;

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

    await Worker.runReplayHistory({ workflowsPath: WORKFLOWS_PATH }, await handle.fetchHistory());

    // Shutdown waits for the recording, so it is saved even when the worker stops right after a Run.
    worker.shutdown();
    await running;
    const video = await evidence.get(WORKSPACE, RUN, 'video.mp4');
    assert.ok(video && video.bytes.byteLength > 0, 'the recording is saved');
  } finally {
    try { worker?.shutdown(); } catch { /* already stopped */ }
    await running?.catch(() => {});
    await connection?.close().catch(() => {});
    temporal.kill('SIGKILL');
    await site.close();
    rmSync(work, { recursive: true, force: true });
  }
});
