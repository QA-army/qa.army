// Bugs in the records and limits of a step-by-step browser session.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { mock } from 'node:test';
import fc from 'fast-check';
import { HybridBrowserFarm, resolveLocalBrowserSlots, resolveOdrRemoteBrowserSlots } from '../../src/devices/hybrid-browser/farm.ts';
import { createPrCheckWorker, resolveMaxConcurrentRunActivities } from '../../src/pr-check-worker-factory.ts';
import { assertSafeSessionHandle, type SessionHandle, type StepAttemptSummary } from '../../src/runs/session-handle.ts';
import { readStoredSteps, STEPS_FILE } from '../../src/runs/steps.ts';
import type { RunRecord, Store } from '../../src/store/store.ts';
import { SqliteStore } from '../../src/store/sqlite.ts';
import { createActivities } from '../../src/temporal/activities.ts';
import { fakeSessions, WatchedEvidence, webJob } from './support/session.ts';
import { readableSteps } from './support/steps.ts';

for (const say of ['log', 'warn'] as const) mock.method(console, say, () => {});
const root = mkdtempSync(join(tmpdir(), 'qa-session-properties-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
const folder = () => mkdtempSync(join(root, 'case-'));

const handle: SessionHandle = {
  sessionId: 'sess_1', leaseId: 'lease_1', runId: 'run', teamId: 'team', lane: 'real', stickyTaskQueue: 'q', endpointRef: 'local-chromium:lease_1', provider: 'local-chromium',
  device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'browser' }, viewport: { width: 1440, height: 900 }, recordingStartEpochMs: 1_700_000_000_000, targetOrigin: 'https://app.example',
};

/** The Run's activities on a store that holds one Run, with a session that answers as told. */
function activities(stepSessions: Record<string, unknown>) {
  let run = { id: 'run', teamId: 'team', status: 'running', startedAt: '2026-12-20T18:00:00.000Z' } as RunRecord;
  const evidence = new WatchedEvidence();
  const store = {
    getRun: async () => structuredClone(run),
    patchRun: async (_team: string, _id: string, patch: object) => structuredClone((run = { ...run, ...patch } as RunRecord)),
  } as unknown as Store;
  return { evidence, run: () => run, on: createActivities({ store, engines: {}, evidence, stepSessions: stepSessions as never }) };
}

const attemptStatus = fc.constantFrom('PASSED' as const, 'FAILED' as const, 'BLOCKED' as const);
const attempt = (stepOrdinal: number, n: number, status: StepAttemptSummary['status']): StepAttemptSummary => ({
  stepId: `step-${stepOrdinal}`, stepOrdinal, attempt: n, runner: n === 1 ? 'e2e' : 'midscene', status, ...(status === 'PASSED' ? {} : { reason: `${status} at ${stepOrdinal}` }),
  durationMs: 10, modelCalls: 1, replayStartOffsetMs: stepOrdinal * 100 + n, replayEndOffsetMs: stepOrdinal * 100 + n + 10, screenshotKey: `${stepOrdinal}-${n}.png`,
});

test('8d3299b, ac8100a: a session leaves its steps as they ended and what is known of its evidence, so a passed Run is PASSED', async () => {
  await fc.assert(
    fc.asyncProperty(readableSteps, fc.array(fc.array(attemptStatus, { minLength: 1, maxLength: 2 }), { minLength: 5, maxLength: 5 }), fc.nat(5), async (steps, ends, reached) => {
      const planned = steps.filter((s) => !s.disabled).map((s, i) => ({ stepOrdinal: i + 1, type: s.type as 'act', title: s.title! }));
      const ran = planned.slice(0, reached);
      const { on, run, evidence } = activities({
        finalize: async () => ({ sessionId: 'sess_1', leaseId: 'lease_1', recordingStartEpochMs: handle.recordingStartEpochMs, durationMs: 1, closureVerified: true }),
        runStep: async (input: { stepOrdinal: number }) => attempt(input.stepOrdinal, 1, 'PASSED'),
      });
      const stepSummaries = ran.flatMap(({ stepOrdinal }, i) => ends[i]!.map((s, k) => attempt(stepOrdinal, k + 1, s)));
      await on.finalizeSessionActivity({ session: handle, teamId: 'team', runId: 'run', outcome: 'ok', plannedSteps: planned, stepSummaries, runAttempt: 1, hasVerdict: true });
      assert.deepEqual(run().evidenceFacts, { mocked: { backend: false, device: false, data: false }, mockedDetail: [], retries: ran.filter((_, i) => ends[i]!.length > 1).length, modelCalls: stepSummaries.length });
      const stored = readStoredSteps(await evidence.text(STEPS_FILE));
      assert.ok(stored, 'steps.json can be read back');
      const shown = { PASSED: 'PASSED', FAILED: 'FAILED', BLOCKED: 'ERROR' } as const;
      assert.deepEqual(stored.steps.map((s) => [s.title, s.status, s.screenshot]), ran.map((p, i) => [p.title, shown[ends[i]!.at(-1)!], `${p.stepOrdinal}-${ends[i]!.length}.png`]));
      // Each step's result is kept under its place in the saved Test, disabled steps counted.
      for (const { stepOrdinal, title } of ran) {
        await on.runStepActivity({ session: handle, job: webJob({ steps }), stepOrdinal, stepId: 's', step: steps[0]!, attempt: 1, runner: 'e2e', userRef: null });
        const saved = run().stepResults!;
        assert.ok(saved.some((r) => steps[r.stepIndex]!.title === title && !steps[r.stepIndex]!.disabled));
      }
      assert.deepEqual((run().stepResults ?? []).map((r) => r.stepIndex), steps.flatMap((s, i) => (s.disabled ? [] : [i])).slice(0, ran.length));
      assert.equal((await on.finishRun({ ref: { teamId: 'team', runId: 'run' }, outcome: { kind: 'verdict', output: { featureName: 'T', result: 'PASS', description: '', issues: [], screenshots: [] } as never, stepResults: [] } })) !== undefined, true);
      assert.equal(run().statusStamp?.status, 'PASSED');
    }),
    { numRuns: 60 },
  );
});

const origin = fc.constantFrom('https://app.example', 'http://127.0.0.1:3000', 'https://app.example:8443');
const extra = fc.constantFrom('/', '/path', '?token=abc', '#part', '/?key=1');

test('ac8100a: a session is kept in history only with a bare origin, and with nothing secret anywhere else', async () => {
  const keeps = async (targetOrigin: string, over: Partial<SessionHandle> = {}) => {
    const h = { ...handle, targetOrigin, ...over };
    const { on } = activities({ acquire: async () => h });
    const direct = await Promise.resolve().then(() => assertSafeSessionHandle(h)).then(() => true, () => false);
    const kept = await on.acquireSessionActivity({ teamId: 'team', runId: 'run', job: webJob(), lane: 'real', attempt: 1, runAttempt: 1, userRef: null } as never).then(() => true, () => false);
    assert.equal(direct, kept);
    return kept;
  };
  await fc.assert(
    fc.asyncProperty(origin, extra, fc.constantFrom('user:pw@', 'user@'), async (site, more, who) => {
      assert.equal(await keeps(site), true);
      assert.equal(await keeps(`${site}${more}`), false);
      assert.equal(await keeps(site.replace('//', `//${who}`)), false);
      assert.equal(await keeps(site, { provider: `${site}/?token=abc` }), false);
    }),
    { numRuns: 40 },
  );
});

test('ac8100a: however sessions are opened and closed, no more browsers run on a host than it has slots', async () => {
  const op = fc.oneof(fc.constant('open' as const), fc.constant('open two at once' as const), fc.nat(5));
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 3 }), fc.array(op, { minLength: 1, maxLength: 10 }), async (slots, ops) => {
      const evidence = new WatchedEvidence();
      const { manager } = fakeSessions(folder(), evidence);
      const created: { taskQueue: string; activities: Record<string, (...args: unknown[]) => Promise<unknown>> }[] = [];
      const worker = await createPrCheckWorker({
        hosted: false, workDir: folder(), deviceSlots: 9, localSlots: slots, workerRole: 'all', sessionManager: manager,
        env: { QA_ARMY_STEP_LEVEL_EXECUTION: 'on', QA_ARMY_DB: join(folder(), 'runs.db'), QA_ARMY_EVIDENCE_DIR: folder() }, temporal: { address: '127.0.0.1:1', namespace: 'default' },
        ports: { store: new SqliteStore(':memory:'), evidence, users: null, stepLevelExecution: { enabled: true, workerId: 'w1', stickyTaskQueue: 'q' } } as never,
        connectTemporal: async () => ({ close: async () => {} }) as never,
        createWorker: (async (o: never) => (created.push(o), { run: async () => {}, shutdown: () => {} })) as never,
      });
      try {
        const device = created.find((w) => w.activities.acquireSessionActivity)!.activities;
        const open: SessionHandle[] = [];
        let n = 0;
        const acquire = async () => {
          const runId = `run-${++n}`;
          const got = await device.acquireSessionActivity!({ teamId: 'team', runId, job: webJob({ runId }), lane: 'real', attempt: 1, userRef: null }).then((h) => h as SessionHandle, (e: { details?: { code: string }[] }) => {
            assert.equal(e.details?.[0]?.code, 'STEP_SESSION_UNAVAILABLE');
            return null;
          });
          if (got) open.push(got);
          assert.ok(manager.activeSessionCount() <= slots);
          return got !== null;
        };
        for (const o of ops) {
          const free = slots - open.length;
          if (o === 'open') assert.equal(await acquire(), free > 0);
          else if (o === 'open two at once') assert.equal((await Promise.all([acquire(), acquire()])).filter(Boolean).length, Math.min(2, Math.max(0, free)));
          else if (open.length > 0) {
            const [session] = open.splice(o % open.length, 1);
            await device.finalizeSessionActivity!({ session, teamId: 'team', runId: session!.runId, outcome: 'ok' });
          }
          assert.equal(manager.activeSessionCount(), open.length);
        }
      } finally {
        await worker.shutdown?.();
        await manager.disposeAll();
      }
    }),
    { numRuns: 25 },
  );
});

test('897a75b: the new names for the slot limits win over the old ones, and none of them goes past 50', () => {
  const count = fc.option(fc.integer({ min: 0, max: 80 }), { nil: undefined });
  const set = (values: Record<string, number | undefined>) => Object.fromEntries(Object.entries(values).flatMap(([k, v]) => (v === undefined ? [] : [[k, ` ${v} `]])));
  fc.assert(
    fc.property(count, count, count, count, count, (local, oldLocal, all, oldAll, remote) => {
      const env = set({ LOCAL_CHROMIUM_CONCURRENCY: local, QA_ARMY_LOCAL_BROWSER_SLOTS: oldLocal, MAX_CONCURRENT_RUN_ACTIVITIES: all, QA_ARMY_DEVICE_SLOTS: oldAll, ODR_REMOTE_CDP_CONCURRENCY: remote });
      if (local !== undefined) assert.equal(resolveLocalBrowserSlots({}, env, true), Math.min(50, local));
      else if (oldLocal !== undefined && oldLocal <= 50) assert.equal(resolveLocalBrowserSlots({}, env, true), oldLocal);
      assert.equal(resolveMaxConcurrentRunActivities(env), Math.max(1, Math.min(50, all ?? oldAll ?? 1)));
      assert.equal(resolveOdrRemoteBrowserSlots({}, env), remote === undefined ? undefined : Math.min(50, remote));
      const farm = new HybridBrowserFarm({ projectDir: root, workDir: root, evidence: new WatchedEvidence(), env, log: () => {}, providerPools: [{ id: 'p', providerId: 'hyperbrowser', credentials: { apiKey: 'k' } }] as never });
      assert.equal(farm.spilloverEnabled, remote !== 0);
    }),
  );
});

test('897a75b: the old name for the local limit stops at 50 too', { todo: 'QA_ARMY_LOCAL_BROWSER_SLOTS has no upper bound, LOCAL_CHROMIUM_CONCURRENCY has' }, () => {
  fc.assert(fc.property(fc.integer({ min: 51, max: 500 }), (n) => assert.equal(resolveLocalBrowserSlots({}, { QA_ARMY_LOCAL_BROWSER_SLOTS: String(n) }, true), 50)));
});

test('099bdaa: Runs take the free browsers of the host first and go to the cloud only when there is none', async () => {
  const op = fc.record({ run: fc.nat(6), start: fc.boolean() });
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 3 }), fc.array(op, { maxLength: 14 }), async (localSlots, ops) => {
      const cloud = new Set<string>();
      const farm = new HybridBrowserFarm({
        projectDir: folder(), workDir: folder(), evidence: new WatchedEvidence(), localSlots, log: () => {}, env: {},
        providerPools: [{ id: 'p', providerId: 'hyperbrowser', credentials: { apiKey: 'k' } }] as never,
        createOdrPool: async () => ({
          name: 'odr', stats: () => ({ totalActive: cloud.size, maxTotalConcurrent: 50, pools: [] }),
          acquireSlot: async ({ runId }: { runId: string }) => (cloud.add(runId), { lease: { id: `l-${runId}`, cdpEndpoint: 'wss://cdp.example/1' }, targetName: 'web-chromium', provider: 'hyperbrowser', poolId: 'p' }),
          releaseSlot: async (runId: string) => (cloud.delete(runId), null), sweepRun: async (runId: string) => (cloud.delete(runId), null),
        }) as never,
      });
      const local = new Set<string>();
      for (const { run: n, start } of ops) {
        const runId = `run-${n}`;
        // Starting a Run again gives back what it held before.
        local.delete(runId);
        if (!start) await farm.sweep(runId);
        else {
          const session = await farm.prepare(webJob({ runId }), {} as never);
          const own = local.size < localSlots;
          if (own) local.add(runId);
          assert.equal(session.env.QAARMY_CDP_ENDPOINT === undefined, own);
        }
        assert.equal([...cloud].filter((r) => local.has(r)).length, 0);
        assert.ok(local.size <= localSlots);
      }
    }),
    { numRuns: 40 },
  );
});
