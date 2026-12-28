// SPDX-License-Identifier: MIT
// The real worker on a real Temporal server and real Chromium, against a local site. The planner is scripted and the
// steps are clicked for real. No model is called.
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { Connection, WorkflowClient, type WorkflowHandle } from '@temporalio/client';
import { Worker } from '@temporalio/worker';
import { LocalChromiumSessionManager } from '../../src/devices/local-chromium/session-manager.ts';
import { createPrCheckWorker, type PrCheckWorkerPorts, WORKFLOWS_PATH } from '../../src/pr-check-worker-factory.ts';
import { LocalEvidenceStore } from '../../src/runs/evidence.ts';
import type { StepRunnerPort } from '../../src/runs/session-handle.ts';
import type { DecideNextExploreStepInput, DiscoveryExecutionResult, DiscoveryRunInput } from '../../src/temporal/discovery-run.ts';
import { CONTROL_QUEUE, DISCOVERY_RUN_WORKFLOW_TYPE, type ExploreStepDecision, type StepRunnerKind } from '../../src/temporal/shared.ts';
import { type FirstRunSite, type FirstRunSiteOptions, SITE_ROUTES, startFirstRunSite } from './first-run-site.ts';

export const TRANSCODE_SECONDS = 8;
export const WORKSPACE = '7d1f4c62-3f0a-4f5e-9a51-0c1f6a2b9d10';
export const RUN = '2b8e0f3a-6c47-4d1b-8e29-5a9d7c3f1e04';

export async function freePort(): Promise<number> {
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
export function oneTrackPlanner(input: DecideNextExploreStepInput): ExploreStepDecision {
  const primary = { '/': 'Start free trial', '/pricing': 'Buy now', '/waitlist': 'Notify me', '/features': 'Watch demo', '/docs': 'Search docs', '/contact': 'Chat with us' }[
    input.observation.routePath
  ];
  return primary
    ? { action: 'step', runner: 'e2e', title: `Click ${primary}`, instruction: `Click the "${primary}" button` }
    : { action: 'stop', stopReason: 'finished' };
}

export interface Performed {
  readonly route: string;
  readonly url: string;
  readonly instruction: string;
  readonly runner: StepRunnerKind;
  readonly at: number;
}

export interface FirstRunWorker {
  readonly client: WorkflowClient;
  readonly site: FirstRunSite;
  readonly performed: readonly Performed[];
  readonly sessionManager: LocalChromiumSessionManager;
  readonly evidence: LocalEvidenceStore;
  /** Replays a finished workflow against the code as it is. */
  replay(handle: WorkflowHandle): Promise<void>;
  stopWorker(): Promise<void>;
}

export interface FirstRunWorkerOptions {
  readonly site?: FirstRunSiteOptions;
  readonly ports?: Partial<PrCheckWorkerPorts>;
  /** Holds a step, as a model or a page that does not answer would, until the worker gives it up. */
  readonly hangs?: (instruction: string) => boolean;
}

export async function withFirstRunWorker(t: TestContext, options: FirstRunWorkerOptions, use: (worker: FirstRunWorker) => Promise<void>): Promise<void> {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'qa-first-run-')));
  const site = await startFirstRunSite(options.site);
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
    const performed: Performed[] = [];
    const runner = (kind: StepRunnerKind): StepRunnerPort => ({
      runner: kind,
      async runStep(input, ctx) {
        const started = Date.now();
        const page = sessionManager.getLivePage(input.session.sessionId)!;
        const instruction = input.step.title;
        performed.push({ route: new URL(page.url()).pathname, url: page.url(), instruction, runner: kind, at: started });
        if (options.hangs?.(instruction)) await new Promise((_, stop) => ctx?.signal?.addEventListener('abort', () => stop(new Error('given up')), { once: true }));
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
    worker = await createPrCheckWorker({
      hosted: false,
      ports: { evidence, users: null, ...options.ports },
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
    await use({
      client: new WorkflowClient({ connection }), site, performed, sessionManager, evidence,
      replay: async (handle) => { await Worker.runReplayHistory({ workflowsPath: WORKFLOWS_PATH }, await handle.fetchHistory()); },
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

export interface Explored extends Omit<FirstRunWorker, 'client' | 'site' | 'replay'> {
  readonly result: DiscoveryExecutionResult;
  /** How often the planner was asked. */
  readonly planned: number;
  readonly releasedAfterMs: number;
}

export interface ExploreOptions extends FirstRunWorkerOptions {
  readonly host?: string;
  readonly routes?: readonly string[];
  readonly input?: Partial<DiscoveryRunInput>;
  readonly plan?: (input: DecideNextExploreStepInput) => ExploreStepDecision;
}

export const exploreInput = (targetUrl: string, more: Partial<DiscoveryRunInput> = {}): DiscoveryRunInput => ({
  exploreRunId: RUN, runId: RUN, workspaceId: WORKSPACE, projectId: 'prj_local', targetUrl,
  surface: 'web', goal: 'Explore the main journeys', mode: 'read-only', maxSteps: 10, timeoutMs: 180_000, contextEnriched: true,
  reconSeed: { routes: SITE_ROUTES, provider: 'http-probe' }, ...more,
});

/** Explores the site with a worker of its own, replays the finished workflow, and hands over what happened. */
export async function explore(t: TestContext, options: ExploreOptions, check: (explored: Explored) => void | Promise<void>): Promise<void> {
  let explored = 0;
  let planned = 0;
  const ports: Partial<PrCheckWorkerPorts> = {
    decideNextExploreStep: async (input) => { planned += 1; return (options.plan ?? oneTrackPlanner)(input); },
    onDiscoveryComplete: async () => { explored = Date.now(); },
    ...options.ports,
  };
  await withFirstRunWorker(t, { ...options, ports }, async (worker) => {
    const input = exploreInput(`${options.host ? worker.site.originOf(options.host) : worker.site.origin}/`, {
      ...(options.routes ? { reconSeed: { routes: options.routes, provider: 'http-probe' } } : {}), ...options.input,
    });
    const handle = await worker.client.start(DISCOVERY_RUN_WORKFLOW_TYPE, { taskQueue: CONTROL_QUEUE, workflowId: 'wf-first-run', args: [input] });
    const result = (await handle.result()) as DiscoveryExecutionResult;
    const releasedAfterMs = Date.now() - explored;
    await worker.replay(handle);
    await check({ ...worker, result, planned, releasedAfterMs });
  });
}
