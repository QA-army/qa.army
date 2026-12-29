// SPDX-License-Identifier: MIT
// Real Temporal and the real workflows, with scripted activities: what a PR check and its Runs do when an
// exploration reports several findings, a child cannot start, or a browser session is lost.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Connection, WorkflowClient } from '@temporalio/client';
import { ApplicationFailure } from '@temporalio/common';
import { NativeConnection, Worker } from '@temporalio/worker';
import type { PrCheckInput, PrCheckItem, PrCheckSummary } from '../../src/temporal/pr-check.ts';
import type { ExploreFindingRecord } from '../../src/temporal/discovery-run.ts';
import { CONTROL_QUEUE, DEVICE_QUEUE, ENGINE_FAILURE, RUNS_QUEUE, SOLDIER_QUEUE, sessionStickyQueue, type StepAttemptInput, WORKFLOW_TYPE } from '../../src/temporal/shared.ts';

export const WORKFLOWS_PATH = fileURLToPath(new URL('../../src/temporal/workflows.ts', import.meta.url));

export const finding = (id: string, severity: ExploreFindingRecord['severity'], title: string): ExploreFindingRecord => ({
  id,
  kind: 'issue',
  severity,
  title,
  expected: 'The order is placed',
  actual: 'Nothing happens',
  reproduction: ['Open /checkout', `Do what ${id} did`],
});

/** What the scripted activities answer. Every field has a harmless default. */
export interface Script {
  /** The findings of each exploration, by the first word of its goal. */
  findings?: Record<string, ExploreFindingRecord[]>;
  /** The Test that a finding is saved as. */
  reproTestId?: (input: { goalId: string; finding: ExploreFindingRecord }) => string;
  /** The status of the Run of a Test. */
  runStatus?: (testId: string) => PrCheckItem['status'];
  admit?: (testId: string) => void;
  resolveTarget?: () => void;
}

export interface Harness {
  readonly script: Script;
  readonly published: PrCheckSummary[];
  /** The finding IDs that were saved as Tests, in order. */
  readonly confirmed: string[];
  readonly finished: { runId: string; outcome: { kind: string; error?: { message: string } } }[];
  /** Every step a browser session ran, as "session:step". */
  readonly stepsRun: string[];
  readonly client: WorkflowClient;
  check(verificationId: string, input: Partial<PrCheckInput>): Promise<PrCheckSummary>;
  /** A Test whose first step changes data, and whose browser session is lost right after that step. */
  loseSession(runId: string): Promise<void>;
  /** The IDs of the children that a workflow started. */
  children(workflowId: string): Promise<string[]>;
  close(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const srv = createServer();
    srv.on('error', fail);
    srv.listen(0, '127.0.0.1', () => {
      const at = srv.address();
      srv.close(() => (at && typeof at === 'object' ? done(at.port) : fail(new Error('no port'))));
    });
  });
}

export async function startHarness(workflowsPath: string = WORKFLOWS_PATH): Promise<Harness> {
  const address = `127.0.0.1:${await freePort()}`;
  const server = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', address.split(':')[1]!, '--headless'], { stdio: 'ignore' });
  let connection: Connection | undefined;
  for (let i = 0; i < 100 && !connection; i++) {
    connection = await Connection.connect({ address }).catch(() => undefined);
    if (!connection) await new Promise((r) => setTimeout(r, 200));
  }
  if (!connection) {
    server.kill('SIGKILL');
    throw new Error('The Temporal dev server did not start');
  }

  const script: Script = {};
  const published: PrCheckSummary[] = [];
  const confirmed: string[] = [];
  const finished: Harness['finished'] = [];
  const stepsRun: string[] = [];
  const nothing = async () => {};
  const off = async () => 'off';
  const runActivities = {
    planRun: async ({ job }: { job: { runId: string } }) =>
      job.runId.startsWith('run_session')
        ? { lanes: ['real'], skip: null }
        : { lanes: [], skip: { code: 'SCRIPTED', message: 'The harness runs no browser', stage: 'plan', retryable: false } },
    markRunning: async () => true,
    provisionUser: async () => null,
    acquireDevice: nothing,
    resolveStepHandoff: async () => ({ mode: 'NONE' }),
    previewRecording: off,
    keepDeviceLogs: off,
    keepScreengraph: off,
    placeOnAppMap: off,
    collectArtifacts: nothing,
    keepFirstFailure: async () => ({ kept: 0 }),
    noteAttempt: nothing,
    markCancelled: nothing,
    reconcileHandoffCleanup: async () => ({ cleaned: 0, failed: 0 }),
    releaseUser: nothing,
    sweepDevice: nothing,
    sweepSessionActivity: nothing,
    finishRun: async ({ ref, outcome }: { ref: { runId: string }; outcome: Harness['finished'][number]['outcome'] }) => {
      finished.push({ runId: ref.runId, outcome });
      return true;
    },
    resolvePrTarget: async (input: PrCheckInput) => {
      script.resolveTarget?.();
      return { repo: input.repo, prNumber: input.prNumber, headSha: input.headSha, previewUrl: input.previewUrl, resolvedBy: 'harness' };
    },
    admitPrCheckRun: async ({ test }: { test: { testId: string } }) => {
      script.admit?.(test.testId);
      const runId = `run_${test.testId}`;
      return {
        admitted: true,
        runId,
        childInput: { teamId: 'ws', runId, job: { runId, teamId: 'ws', projectId: 'prj', testId: test.testId, testTitle: test.testId, steps: [{ type: 'assert', title: 'The order is placed' }], platform: 'web', deviceModel: null, executionMode: 'fast', targetUrl: 'https://preview.example.test/' } },
      };
    },
    confirmExploreFinding: async (input: { goal: { id: string }; finding: ExploreFindingRecord }) => {
      confirmed.push(input.finding.id);
      return { testId: script.reproTestId?.({ goalId: input.goal.id, finding: input.finding }) ?? `tst_${input.goal.id}_${input.finding.id}`, revision: '1', coverage: 'dynamic' };
    },
    readPrCheckRun: async ({ testId }: { testId: string }) => ({ status: script.runStatus?.(testId) ?? 'PASSED', verdict: null, reason: null, assertions: [] }),
    publishPrCheck: async (summary: PrCheckSummary) => {
      published.push(summary);
      return { published: true, checkRunId: 'chk', detail: 'ok' };
    },
    onPrCheckCompleted: async () => ({ dispatched: true }),
    enrichExploreContext: async (input: unknown) => input,
    persistDiscoveryArtifacts: nothing,
    // The screengraph synthesis a finished check starts, which no test here reads.
    syncScreengraphNodesAndEdges: async () => ({}),
    deriveIntentHierarchy: async () => ({}),
    alignUserJourneysAndCoverage: async () => ({}),
    synthesizeInsightsRecommendationsAndBugs: async () => ({}),
  };
  const exploreActivities = {
    acquireExploreSessionHandle: async () => {
      throw ApplicationFailure.nonRetryable('no turn loop', ENGINE_FAILURE, { code: 'DISCOVERY_TURN_LOOP_UNAVAILABLE', message: 'no turn loop', stage: 'dispatch', retryable: false });
    },
    acquireExploreSession: async () => ({ leaseId: 'lease', provider: 'local', poolId: 'local' }),
    executeExploreOrScout: async (raw: unknown) => {
      const goal = /"goal":"(\w+)/.exec(JSON.stringify(raw))?.[1] ?? '';
      const findings = script.findings?.[goal] ?? [];
      return { ended: 'finished', summary: `${findings.length} findings`, stepsCompleted: 1, screensPlaced: 1, newScreens: 1, findings };
    },
    releaseExploreSession: nothing,
    persistDiscoveryArtifacts: nothing,
  };

  const native = await NativeConnection.connect({ address });
  // Histories are kept as fixtures: a fixed identity keeps the machine's name out of them.
  const common = { connection: native, namespace: 'default', identity: 'harness' } as const;
  const sessionActivities = (session: string, onStep: () => void) => ({
    runStepActivity: async (input: StepAttemptInput) => {
      stepsRun.push(`${session}:${input.stepOrdinal}`);
      onStep();
      return { stepId: input.stepId, stepOrdinal: input.stepOrdinal, attempt: input.attempt, runner: input.runner, status: 'PASSED', durationMs: 5, modelCalls: 1, replayStartOffsetMs: 0, replayEndOffsetMs: 5 };
    },
    finalizeSessionActivity: async () => ({ sessionId: session, leaseId: session, recordingStartEpochMs: 1, durationMs: 5, closureVerified: true }),
  });
  let sessions = 0;
  const workers = [
    await Worker.create({ ...common, taskQueue: CONTROL_QUEUE, workflowsPath, activities: runActivities }),
    await Worker.create({ ...common, taskQueue: RUNS_QUEUE, workflowsPath, activities: runActivities }),
    await Worker.create({ ...common, taskQueue: SOLDIER_QUEUE, activities: exploreActivities }),
    await Worker.create({
      ...common,
      taskQueue: DEVICE_QUEUE,
      activities: {
        acquireSessionActivity: async (input: { runId: string; teamId: string }) => {
          const session = `s${++sessions}`;
          return { sessionId: session, leaseId: session, runId: input.runId, teamId: input.teamId, lane: 'real', stickyTaskQueue: sessionStickyQueue(session), endpointRef: `local-chromium:${session}`, provider: 'local-chromium', device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'browser' }, viewport: { width: 1440, height: 900 }, recordingStartEpochMs: 1, targetOrigin: 'https://preview.example.test' };
        },
        runFlow: async () => {
          throw new Error('The harness has no whole-Test engine');
        },
      },
    }),
  ];
  const running = workers.map((w) => w.run());
  const client = new WorkflowClient({ connection, identity: 'harness' });

  return {
    script,
    published,
    confirmed,
    finished,
    stepsRun,
    client,
    async check(verificationId, input) {
      const handle = await client.start('prCheckWorkflow', {
        taskQueue: RUNS_QUEUE,
        workflowId: `prcheck/${verificationId}/1`,
        workflowExecutionTimeout: '2 minutes',
        args: [{ actorId: 'usr', deliveryHash: null, teamId: 'ws', projectId: 'prj', repo: 'acme/shop', prNumber: 1, headSha: 'a'.repeat(40), previewUrl: 'https://preview.example.test/', verificationId, attempt: 1, tests: [], ...input }],
      });
      return (await handle.result()) as PrCheckSummary;
    },
    async loseSession(runId) {
      sessions = 0;
      let lost: Worker | undefined;
      const first = await Worker.create({ ...common, taskQueue: sessionStickyQueue('s1'), activities: sessionActivities('s1', () => setTimeout(() => lost?.shutdown(), 5)) });
      lost = first;
      const second = await Worker.create({ ...common, taskQueue: sessionStickyQueue('s2'), activities: sessionActivities('s2', () => {}) });
      const both = [first.run(), second.run()];
      const handle = await client.start(WORKFLOW_TYPE, {
        taskQueue: RUNS_QUEUE,
        workflowId: runId,
        args: [{ teamId: 'ws', runId, job: { runId, teamId: 'ws', projectId: 'prj', testId: 'tst', testTitle: 'Delete a draft', steps: [{ type: 'act', title: 'Delete the draft order' }, { type: 'assert', title: 'The draft order is gone' }], platform: 'web', deviceModel: null, executionMode: 'fast', targetUrl: 'https://preview.example.test/' } }],
      });
      await handle.result();
      second.shutdown();
      await Promise.all(both);
    },
    async children(workflowId) {
      const history = await client.getHandle(workflowId).fetchHistory();
      return (history.events ?? []).flatMap((e) => e.startChildWorkflowExecutionInitiatedEventAttributes?.workflowId ?? []);
    },
    async close() {
      for (const w of workers) w.shutdown();
      await Promise.allSettled(running);
      await native.close();
      await connection.close();
      server.kill('SIGKILL');
    },
  };
}
