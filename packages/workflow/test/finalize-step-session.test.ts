import assert from 'node:assert/strict';
import test from 'node:test';
import type { EvidenceItem, EvidenceMeta, EvidenceStore, StoredEvidence } from '../src/runs/evidence.ts';
import { STEPS_FILE, type StoredSteps } from '../src/runs/steps.ts';
import type { RunRecord, RunRecordPatch, Store } from '../src/store/store.ts';
import { createActivities } from '../src/temporal/activities.ts';
import type { FinalizedSessionArtifacts, SessionHandle } from '../src/temporal/shared.ts';

function makeHarness(initialRun: Partial<RunRecord> = {}) {
  let run: RunRecord = {
    id: 'run-1',
    teamId: 'team-1',
    projectId: 'prj-1',
    testId: 'tst-1',
    status: 'running',
    startedAt: '2026-12-20T18:00:00.000Z',
    ...initialRun,
  } as RunRecord;

  const files = new Map<string, { bytes: Uint8Array; mediaType: string }>();

  const store = {
    async getRun(teamId: string, id: string) {
      return teamId === run.teamId && id === run.id ? structuredClone(run) : null;
    },
    async patchRun(teamId: string, id: string, patch: RunRecordPatch, options?: { unlessStatus?: string[] }) {
      if (teamId !== run.teamId || id !== run.id) return null;
      if (options?.unlessStatus?.includes(run.status)) return null;
      run = { ...run, ...patch } as RunRecord;
      return structuredClone(run);
    },
  } as unknown as Store;

  const evidence: EvidenceStore = {
    async put(_teamId: string, _runId: string, name: string, bytes: Uint8Array, meta?: EvidenceMeta): Promise<EvidenceItem> {
      const mediaType = meta?.mediaType ?? 'application/octet-stream';
      files.set(name, { bytes, mediaType });
      return { name, mediaType, sha256: '0'.repeat(64), byteSize: bytes.byteLength, capturedAt: '2026-12-20T18:01:00.000Z' };
    },
    async get(_teamId: string, _runId: string, name: string): Promise<StoredEvidence | null> {
      const f = files.get(name);
      if (!f) return null;
      return {
        name,
        mediaType: f.mediaType,
        sha256: '0'.repeat(64),
        byteSize: f.bytes.byteLength,
        capturedAt: '2026-12-20T18:01:00.000Z',
        bytes: f.bytes,
      };
    },
    async list() {
      return Array.from(files.entries()).map(([name, f]) => ({
        name,
        mediaType: f.mediaType,
        sha256: '0'.repeat(64),
        byteSize: f.bytes.byteLength,
        capturedAt: '2026-12-20T18:01:00.000Z',
      }));
    },
  };

  const session: SessionHandle = {
    sessionId: 'sess_1',
    leaseId: 'lease_1',
    runId: 'run-1',
    teamId: 'team-1',
    lane: 'real',
    stickyTaskQueue: 'qaarmy-session-host-1',
    endpointRef: 'local-chromium:lease_1',
    provider: 'local-chromium',
    deviceKind: 'real',
    recordingStartEpochMs: 1797791852000,
    expiresAt: '2026-12-20T18:10:00.000Z',
  };

  const artifacts: FinalizedSessionArtifacts = {
    sessionId: 'sess_1',
    leaseId: 'lease_1',
    videoKey: 'video.mp4',
    consoleKey: 'console.ndjson',
    networkKey: 'network.ndjson',
    recordingStartEpochMs: 1797791852000,
    durationMs: 12000,
    closureVerified: true,
  };

  const activities = createActivities({
    store,
    engines: { real: { preflight: async () => {}, run: async () => { throw new Error('unused'); }, sweep: async () => {} } } as never,
    evidence,
    stepSessions: {
      acquire: async () => session,
      runStep: async () => { throw new Error('unused'); },
      finalize: async () => artifacts,
    },
  });

  return { activities, getRun: () => run, files, session };
}

test('finalizeSessionActivity stamps real evidenceFacts and writes canonical steps.json so finishRun stamps PASSED', async () => {
  const { activities, getRun, files, session } = makeHarness();

  await activities.finalizeSessionActivity({
    session,
    teamId: 'team-1',
    runId: 'run-1',
    outcome: 'ok',
    flowName: 'TRMS AI Chatbot Carousel',
    runAttempt: 1,
    hasVerdict: true,
    plannedSteps: [
      { stepOrdinal: 1, type: 'act', title: 'Open https://theanshumdev.site/' },
      { stepOrdinal: 2, type: 'act', title: 'Click View case study: TRMS AI Chatbot' },
      { stepOrdinal: 3, type: 'assert', title: 'Verify the TRMS AI Chatbot case study details are visible.' },
    ],
    stepSummaries: [
      {
        stepId: 'step-1',
        stepOrdinal: 1,
        attempt: 1,
        runner: 'e2e',
        status: 'PASSED',
        durationMs: 2100,
        modelCalls: 1,
        replayStartOffsetMs: 500,
        replayEndOffsetMs: 2600,
        screenshotKey: 'step-1-a1.png',
      },
      {
        stepId: 'step-2',
        stepOrdinal: 2,
        attempt: 1,
        runner: 'e2e',
        status: 'PASSED',
        durationMs: 4200,
        modelCalls: 2,
        replayStartOffsetMs: 2700,
        replayEndOffsetMs: 6900,
        screenshotKey: 'step-2-a1.png',
      },
      {
        stepId: 'step-3',
        stepOrdinal: 3,
        attempt: 1,
        runner: 'e2e',
        status: 'PASSED',
        durationMs: 1800,
        modelCalls: 1,
        replayStartOffsetMs: 7000,
        replayEndOffsetMs: 8800,
        screenshotKey: 'step-3-a1.png',
      },
    ],
  });

  const midRun = getRun();
  assert.deepEqual(midRun.evidenceFacts, {
    mocked: { backend: false, device: false, data: false },
    mockedDetail: [],
    retries: 0,
    modelCalls: 4,
  });

  const rawSteps = files.get(STEPS_FILE);
  assert.ok(rawSteps, 'expected steps.json to be written');
  assert.equal(rawSteps.mediaType, 'application/json');
  const parsed = JSON.parse(new TextDecoder().decode(rawSteps.bytes)) as StoredSteps;
  assert.equal(parsed.version, 1);
  assert.equal(parsed.flow, 'TRMS AI Chatbot Carousel');
  assert.equal(parsed.attempt, 1);
  assert.equal(parsed.verdict, true);
  assert.equal(parsed.recording?.startedAtMs, 1797791852000);
  assert.equal(parsed.recording?.source, 'e2e-report');
  assert.equal(parsed.steps.length, 3);
  assert.equal(parsed.steps[0]?.type, 'ACT');
  assert.equal(parsed.steps[0]?.activities[0]?.kind, 'action');
  assert.equal(parsed.steps[0]?.screenshot, 'step-1-a1.png');
  assert.equal(parsed.steps[0]?.failureScreenshot, null);
  assert.equal(parsed.steps[2]?.type, 'ASSERT');
  assert.equal(parsed.steps[2]?.activities[0]?.kind, 'assertion');
  assert.equal(parsed.steps[2]?.activities[0]?.expectation, 'Verify the TRMS AI Chatbot case study details are visible.');
  assert.equal(parsed.steps[2]?.screenshot, 'step-3-a1.png');

  const finished = await activities.finishRun({
    ref: { teamId: 'team-1', runId: 'run-1' },
    outcome: {
      kind: 'verdict',
      output: {
        featureName: 'TRMS AI Chatbot Carousel',
        result: 'PASS',
        description: 'Completed 3 web step(s) cleanly.',
        issues: [],
        screenshots: ['step-1-a1.png', 'step-2-a1.png', 'step-3-a1.png'],
      },
    },
  });
  assert.equal(finished, true);
  assert.equal(getRun().statusStamp?.status, 'PASSED');
});

test('finalizeSessionActivity records failureScreenshot and assertion activity on FAILED step and finishRun stamps FAILED', async () => {
  const { activities, getRun, files, session } = makeHarness();

  await activities.finalizeSessionActivity({
    session,
    teamId: 'team-1',
    runId: 'run-1',
    outcome: 'failed',
    hasVerdict: true,
    plannedSteps: [
      { stepOrdinal: 1, type: 'act', title: 'Open page' },
      { stepOrdinal: 2, type: 'assert', title: 'Verify impossible heading' },
    ],
    stepSummaries: [
      {
        stepId: 'step-1',
        stepOrdinal: 1,
        attempt: 1,
        runner: 'e2e',
        status: 'PASSED',
        durationMs: 1000,
        modelCalls: 0,
        replayStartOffsetMs: 100,
        replayEndOffsetMs: 1100,
        screenshotKey: 'step-1-a1.png',
      },
      {
        stepId: 'step-2',
        stepOrdinal: 2,
        attempt: 1,
        runner: 'e2e',
        status: 'FAILED',
        failureCode: 'ASSERTION_FAILED',
        reason: 'Heading was not found on page',
        durationMs: 1500,
        modelCalls: 1,
        replayStartOffsetMs: 1200,
        replayEndOffsetMs: 2700,
        screenshotKey: 'step-2-a1.png',
      },
    ],
  });

  const parsed = JSON.parse(new TextDecoder().decode(files.get(STEPS_FILE)!.bytes)) as StoredSteps;
  assert.equal(parsed.steps[1]?.status, 'FAILED');
  assert.equal(parsed.steps[1]?.failureScreenshot, 'step-2-a1.png');
  assert.equal(parsed.steps[1]?.activities[0]?.kind, 'assertion');
  assert.equal(parsed.steps[1]?.activities[0]?.reason, 'Heading was not found on page');

  await activities.finishRun({
    ref: { teamId: 'team-1', runId: 'run-1' },
    outcome: {
      kind: 'verdict',
      output: {
        featureName: 'Negative Check',
        result: 'FAILED',
        description: 'Heading was not found on page',
        issues: [],
        screenshots: ['step-1-a1.png', 'step-2-a1.png'],
      },
    },
  });
  assert.equal(getRun().statusStamp?.status, 'FAILED');
});
