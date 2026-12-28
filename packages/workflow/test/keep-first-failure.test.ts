import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  EvidenceIntegrityError,
  LocalEvidenceStore,
  MemoryEvidenceStore,
  type EvidenceStore,
} from '../src/runs/evidence.ts';
import { STEPS_FILE, type StoredSteps } from '../src/runs/steps.ts';
import type { RunRecord, RunRecordPatch, Store } from '../src/store/store.ts';
import { createActivities, KEEP_FIRST_FAILURE_CONCURRENCY } from '../src/temporal/activities.ts';
import { FIRST_FAILURE_PREFIX } from '../src/temporal/shared.ts';

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const REF = { teamId: TEAM_ID, runId: RUN_ID };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function makeStore(initialStepResults: unknown[] = [{ stepIndex: 0, status: 'failed' }]) {
  let run: RunRecord = {
    id: RUN_ID,
    teamId: TEAM_ID,
    projectId: 'prj-1',
    testId: 'tst-1',
    status: 'running',
    startedAt: '2026-12-20T18:00:00.000Z',
    stepResults: initialStepResults,
  } as unknown as RunRecord;
  let patchCount = 0;

  const store = {
    async getRun(teamId: string, id: string) {
      return teamId === run.teamId && id === run.id ? structuredClone(run) : null;
    },
    async patchRun(teamId: string, id: string, patch: RunRecordPatch, options?: { unlessStatus?: string[] }) {
      if (teamId !== run.teamId || id !== run.id) return null;
      if (options?.unlessStatus?.includes(run.status)) return null;
      patchCount += 1;
      run = { ...run, ...patch } as RunRecord;
      return structuredClone(run);
    },
  } as unknown as Store;

  return { store, getRun: () => run, getPatchCount: () => patchCount };
}

async function seedEvidence(evidence: EvidenceStore, count: number): Promise<string[]> {
  const names: string[] = [];
  const steps: StoredSteps = {
    version: 1,
    flow: 'checkout-flow',
    steps: [
      {
        position: 1,
        type: 'ASSERT',
        command: 'assert',
        title: 'Verify receipt',
        summary: 'Failed',
        status: 'FAILED',
        startedAtMs: 1700000000000,
        durationMs: 500,
        activities: [],
        screenshot: 'step-01-1.png',
        failureScreenshot: 'step-01-1.png',
        evidence: ['step-01-1.png'],
      },
    ],
  };
  await evidence.put(TEAM_ID, RUN_ID, STEPS_FILE, new TextEncoder().encode(JSON.stringify(steps)), {
    mediaType: 'application/json',
    capturedAt: '2026-12-20T18:00:01.000Z',
  });
  names.push(STEPS_FILE);

  for (let i = 1; i < count; i += 1) {
    const name = `step-${String(i).padStart(2, '0')}-1.png`;
    const bytes = new TextEncoder().encode(`png-payload-${i}`);
    await evidence.put(TEAM_ID, RUN_ID, name, bytes, {
      mediaType: 'image/png',
      capturedAt: `2026-12-20T18:00:${String(i % 60).padStart(2, '0')}.000Z`,
    });
    names.push(name);
  }
  return names;
}

test('keepFirstFailure copies evidence with bounded concurrency and preserves exact contents and metadata', async () => {
  const base = new MemoryEvidenceStore(() => new Date('2026-12-20T18:05:00.000Z'));
  await seedEvidence(base, 24);
  // Also include a filename long enough that prefixing exceeds the 81-char evidence name limit.
  const longName = `${'a'.repeat(70)}.png`;
  const longItem = await base.put(TEAM_ID, RUN_ID, longName, new TextEncoder().encode('long-file-bytes'), {
    mediaType: 'image/png',
    capturedAt: '2026-12-20T18:00:59.000Z',
  });

  let activeOps = 0;
  let maxActiveOps = 0;
  const startedOrder: string[] = [];

  const trackedEvidence: EvidenceStore = {
    list: (teamId, runId) => base.list(teamId, runId),
    get: async (teamId, runId, name) => {
      startedOrder.push(name);
      activeOps += 1;
      maxActiveOps = Math.max(maxActiveOps, activeOps);
      try {
        await sleep(8);
        return await base.get(teamId, runId, name);
      } finally {
        activeOps -= 1;
      }
    },
    put: async (teamId, runId, name, bytes, meta) => {
      activeOps += 1;
      maxActiveOps = Math.max(maxActiveOps, activeOps);
      try {
        await sleep(8);
        return await base.put(teamId, runId, name, bytes, meta);
      } finally {
        activeOps -= 1;
      }
    },
  };

  const { store, getRun, getPatchCount } = makeStore();
  const activities = createActivities({ store, engines: {}, evidence: trackedEvidence });

  const result = await activities.keepFirstFailure(REF);

  assert.equal(result.kept, 25);
  assert.equal(maxActiveOps, KEEP_FIRST_FAILURE_CONCURRENCY);
  assert.equal(activeOps, 0);
  assert.equal(getPatchCount(), 1);
  assert.deepEqual(getRun().stepResults, []);

  // Starting order of reads matches sorted list() order deterministically.
  const sortedStarted = [...startedOrder].sort();
  assert.deepEqual(startedOrder, sortedStarted);

  // Original steps.json was backed up before being cleared.
  const backedUpSteps = await base.get(TEAM_ID, RUN_ID, `${FIRST_FAILURE_PREFIX}${STEPS_FILE}`);
  assert.ok(backedUpSteps);
  assert.equal(backedUpSteps.mediaType, 'application/json');
  assert.equal(backedUpSteps.capturedAt, '2026-12-20T18:00:01.000Z');
  const parsedBackedUp = JSON.parse(new TextDecoder().decode(backedUpSteps.bytes)) as StoredSteps;
  assert.equal(parsedBackedUp.flow, 'checkout-flow');
  assert.equal(parsedBackedUp.steps.length, 1);

  const clearedSteps = await base.get(TEAM_ID, RUN_ID, STEPS_FILE);
  assert.ok(clearedSteps);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(clearedSteps.bytes)), {
    version: 1,
    flow: 'rerun',
    steps: [],
  });

  // Long filename fell back to hash-based first-failure name and preserved bytes & metadata.
  const hashedCopyName = `${FIRST_FAILURE_PREFIX}${longItem.sha256.slice(0, 16)}.png`;
  const hashedCopy = await base.get(TEAM_ID, RUN_ID, hashedCopyName);
  assert.ok(hashedCopy);
  assert.equal(new TextDecoder().decode(hashedCopy.bytes), 'long-file-bytes');
  assert.equal(hashedCopy.mediaType, 'image/png');
  assert.equal(hashedCopy.capturedAt, '2026-12-20T18:00:59.000Z');

  // Re-running keepFirstFailure is idempotent: skips already-copied items and prefixed items.
  const retryResult = await activities.keepFirstFailure(REF);
  assert.equal(retryResult.kept, 0);
});

test('keepFirstFailure handles empty evidence and missing evidence store', async () => {
  const emptyEvidence = new MemoryEvidenceStore();
  const { store: s1, getRun: r1, getPatchCount: p1 } = makeStore();
  const activities1 = createActivities({ store: s1, engines: {}, evidence: emptyEvidence });
  assert.deepEqual(await activities1.keepFirstFailure(REF), { kept: 0 });
  assert.equal(p1(), 1);
  assert.deepEqual(r1().stepResults, []);

  const { store: s2, getRun: r2, getPatchCount: p2 } = makeStore();
  const activities2 = createActivities({ store: s2, engines: {} });
  assert.deepEqual(await activities2.keepFirstFailure(REF), { kept: 0 });
  assert.equal(p2(), 1);
  assert.deepEqual(r2().stepResults, []);
});

test('keepFirstFailure fails cleanly on mid-batch missing file with zero unhandled rejections and no dangling I/O', async () => {
  const base = new MemoryEvidenceStore();
  await seedEvidence(base, 20);

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);

  let inFlight = 0;
  let startedCount = 0;
  const failingName = 'step-05-1.png';

  const faultyEvidence: EvidenceStore = {
    list: (teamId, runId) => base.list(teamId, runId),
    get: async (teamId, runId, name) => {
      startedCount += 1;
      inFlight += 1;
      try {
        await sleep(name === failingName ? 5 : 20);
        if (name === failingName) return null;
        return await base.get(teamId, runId, name);
      } finally {
        inFlight -= 1;
      }
    },
    put: async (teamId, runId, name, bytes, meta) => {
      inFlight += 1;
      try {
        await sleep(10);
        return await base.put(teamId, runId, name, bytes, meta);
      } finally {
        inFlight -= 1;
      }
    },
  };

  const { store, getRun, getPatchCount } = makeStore();
  const activities = createActivities({ store, engines: {}, evidence: faultyEvidence });

  try {
    await assert.rejects(
      () => activities.keepFirstFailure(REF),
      /Evidence step-05-1\.png could not be read back before the rerun/,
    );
    // All in-flight operations have settled before rejection (no background leak).
    assert.equal(inFlight, 0);
    // Stopped claiming new work after abort (should not have started all 20 items).
    assert.ok(startedCount < 20, `expected abort before starting all 20 items, started ${startedCount}`);
    // Did not clear steps.json or stepResults.
    assert.equal(getPatchCount(), 0);
    assert.equal((getRun().stepResults as unknown[]).length, 1);
    const stepsAfter = await base.get(TEAM_ID, RUN_ID, STEPS_FILE);
    assert.ok(stepsAfter);
    assert.equal((JSON.parse(new TextDecoder().decode(stepsAfter.bytes)) as StoredSteps).flow, 'checkout-flow');

    await sleep(30);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('keepFirstFailure propagates deterministic first-index error when multiple concurrent operations fail', async () => {
  const base = new MemoryEvidenceStore();
  await seedEvidence(base, 16);

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);

  let inFlight = 0;
  // step-02-1.png is earlier in sorted list() order than step-06-1.png, but fails slightly later.
  const earlierItem = 'step-02-1.png';
  const laterItem = 'step-06-1.png';

  const multiFailEvidence: EvidenceStore = {
    list: (teamId, runId) => base.list(teamId, runId),
    get: async (teamId, runId, name) => {
      inFlight += 1;
      try {
        if (name === laterItem) {
          await sleep(5);
          throw new Error('later put/get failure');
        }
        if (name === earlierItem) {
          await sleep(15);
          throw new EvidenceIntegrityError(earlierItem, 'a'.repeat(64), 'b'.repeat(64));
        }
        await sleep(10);
        return await base.get(teamId, runId, name);
      } finally {
        inFlight -= 1;
      }
    },
    put: async (teamId, runId, name, bytes, meta) => {
      inFlight += 1;
      try {
        await sleep(10);
        return await base.put(teamId, runId, name, bytes, meta);
      } finally {
        inFlight -= 1;
      }
    },
  };

  const { store, getPatchCount } = makeStore();
  const activities = createActivities({ store, engines: {}, evidence: multiFailEvidence });

  try {
    await assert.rejects(
      () => activities.keepFirstFailure(REF),
      (err: unknown) => err instanceof EvidenceIntegrityError && err.evidenceName === earlierItem,
    );
    assert.equal(inFlight, 0);
    assert.equal(getPatchCount(), 0);
    await sleep(30);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('keepFirstFailure propagates put failure and succeeds cleanly on Temporal retry', async () => {
  const base = new MemoryEvidenceStore();
  await seedEvidence(base, 12);

  let failedOnce = false;
  const flakyPutEvidence: EvidenceStore = {
    list: (teamId, runId) => base.list(teamId, runId),
    get: (teamId, runId, name) => base.get(teamId, runId, name),
    put: async (teamId, runId, name, bytes, meta) => {
      if (!failedOnce && name === `${FIRST_FAILURE_PREFIX}step-04-1.png`) {
        failedOnce = true;
        throw new Error('transient object-store 503');
      }
      return base.put(teamId, runId, name, bytes, meta);
    },
  };

  const { store, getPatchCount } = makeStore();
  const activities = createActivities({ store, engines: {}, evidence: flakyPutEvidence });

  await assert.rejects(() => activities.keepFirstFailure(REF), /transient object-store 503/);
  assert.equal(getPatchCount(), 0);

  // Retry succeeds and finishes copying any remaining items without duplicating already-copied ones.
  const retry = await activities.keepFirstFailure(REF);
  assert.ok(retry.kept >= 1 && retry.kept <= 12);
  assert.equal(getPatchCount(), 1);

  const items = await base.list(TEAM_ID, RUN_ID);
  const copiedNames = items.filter((item) => item.name.startsWith(FIRST_FAILURE_PREFIX)).map((item) => item.name);
  assert.equal(copiedNames.length, 12);
});

test('keepFirstFailure works end-to-end with LocalEvidenceStore on disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qa-army-keep-first-failure-'));
  try {
    const local = new LocalEvidenceStore(dir);
    await seedEvidence(local, 14);
    const { store, getRun } = makeStore();
    const activities = createActivities({ store, engines: {}, evidence: local });

    const { kept } = await activities.keepFirstFailure(REF);
    assert.equal(kept, 14);
    assert.deepEqual(getRun().stepResults, []);

    const items = await local.list(TEAM_ID, RUN_ID);
    assert.equal(items.length, 28);
    for (let i = 1; i < 14; i += 1) {
      const name = `step-${String(i).padStart(2, '0')}-1.png`;
      const orig = await local.get(TEAM_ID, RUN_ID, name);
      const copy = await local.get(TEAM_ID, RUN_ID, `${FIRST_FAILURE_PREFIX}${name}`);
      assert.ok(orig && copy);
      assert.deepEqual(copy.bytes, orig.bytes);
      assert.equal(copy.sha256, orig.sha256);
      assert.equal(copy.mediaType, orig.mediaType);
      assert.equal(copy.capturedAt, orig.capturedAt);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
