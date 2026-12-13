// SPDX-License-Identifier: MIT
// Unit & Temporal integration tests for M3: PostHog normalizer re-exports, bug-candidates.json /
// step-telemetry.ndjson scrubbing & upload, explore BugEvidencePacket conversion + ORIGIN_POLICY_BLOCKED,
// BugHuntWorkflow RUNS_QUEUE dispatch, and CONTROL_QUEUE scout/bugHunt/callback wiring.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateContract } from '@qa-army/contracts';
import { Connection, WorkflowClient } from '@temporalio/client';
import { NativeConnection, Worker, bundleWorkflowCode } from '@temporalio/worker';
import {
  BUG_CANDIDATES_FILE,
  BUG_HUNT_WORKFLOW_TYPE,
  CONTROL_QUEUE,
  LocalEvidenceStore,
  MemoryEvidenceStore,
  RUNS_QUEUE,
  SCOUT_COORDINATOR_WORKFLOW_TYPE,
  SOLDIER_QUEUE,
  STEP_TELEMETRY_FILE,
  buildScoutGoalFromPostHogSignal,
  createExploreActivities,
  exploreFindingToBugPacket,
  keepAttemptFiles,
  keepE2eEvidence,
  normalizeBugEvidencePacket,
  normalizePostHogErrorIssue,
  normalizePostHogFunnelDrop,
  normalizePostHogReplayFriction,
  normalizePostHogWebhook,
  resolveExploreStartUrl,
  toDiscoveryResult,
} from './src/index.ts';
import { createPrCheckWorker } from './src/pr-check-worker-factory.ts';
import { SqliteStore } from './src/store/sqlite.ts';

const here = dirname(fileURLToPath(import.meta.url));

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

test('@qa-army/workflow re-exports PostHog normalizers and evidence file constants', () => {
  assert.equal(BUG_CANDIDATES_FILE, 'bug-candidates.json');
  assert.equal(STEP_TELEMETRY_FILE, 'step-telemetry.ndjson');
  assert.equal(typeof normalizePostHogWebhook, 'function');
  assert.equal(typeof normalizePostHogErrorIssue, 'function');
  assert.equal(typeof normalizePostHogReplayFriction, 'function');
  assert.equal(typeof normalizePostHogFunnelDrop, 'function');
  assert.equal(typeof buildScoutGoalFromPostHogSignal, 'function');
});

test('keepE2eEvidence and keepAttemptFiles scrub secrets and persist bug-candidates.json and step-telemetry.ndjson', async () => {
  const work = mkdtempSync(join(tmpdir(), 'qa-m3-evidence-'));
  try {
    const outDir = join(work, 'out');
    const reportDir = join(outDir, 'results');
    mkdirSync(reportDir, { recursive: true });

    const fakeJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3OCJ9', 'sigValue123'].join('.');
    const bugPacket = {
      schemaVersion: 'bug-evidence-packet.v1',
      kind: 'HTTP_5XX',
      category: 'CONSOLE_5XX',
      severity: 'P0',
      title: `HTTP 500 on POST /api/pay ${['token', 'secretVal123'].join('=')}`,
      summary: `Authorization: Bearer myTopSecretJwtValue and alice@example.com failed with ${['pwd', 'PassWord99!'].join('=')}`,
      fingerprint: 'a'.repeat(64),
      stepSequence: 1,
      stepLabel: 'Submit payment',
      observedUrlPath: '/checkout',
      consoleLines: [`Bearer ${fakeJwt}`],
      networkLines: [`500 POST /api/pay?${['secret', 'BypassValue999'].join('=')}`],
    };
    const bugCandidatesPath = join(outDir, BUG_CANDIDATES_FILE);
    const telemetryPath = join(outDir, STEP_TELEMETRY_FILE);
    writeFileSync(bugCandidatesPath, JSON.stringify({ schemaVersion: 'bug-candidates.v1', bugs: [bugPacket] }, null, 2));
    writeFileSync(
      telemetryPath,
      JSON.stringify({ stepSequence: 1, stepLabel: 'Login as alice@example.com with PassWord99!', token: 'tok_secret_123' }) + '\n',
    );
    writeFileSync(join(outDir, 'report.json'), JSON.stringify({ run: { title: 't', results: [] } }));

    const secrets = ['PassWord99!', '482917', 'alice@example.com', 'BypassValue999'];
    const evidence = new MemoryEvidenceStore();
    const job = {
      runId: 'run-1',
      teamId: 'team-1',
      projectId: 'prj-1',
      testId: 'tst-1',
      testTitle: 'Pay',
      steps: [],
      platform: 'web',
      deviceModel: null,
      executionMode: 'fast',
      targetUrl: 'https://example.com',
    };

    await keepE2eEvidence(evidence, job, {
      reportDir,
      flow: 'plain',
      steps: [],
      bugCandidatesFile: bugCandidatesPath,
      stepTelemetryFile: telemetryPath,
      secrets,
    });

    const keptBugs = await evidence.get('team-1', 'run-1', BUG_CANDIDATES_FILE);
    assert.ok(keptBugs);
    assert.equal(keptBugs.mediaType, 'application/json');
    const keptBugsText = new TextDecoder().decode(keptBugs.bytes);
    assert.ok(!keptBugsText.includes('PassWord99!'));
    assert.ok(!keptBugsText.includes('alice@example.com'));
    assert.ok(!keptBugsText.includes('BypassValue999'));
    assert.ok(!keptBugsText.includes('myTopSecretJwtValue'));
    assert.ok(!keptBugsText.includes('secretVal123'));
    assert.ok(!keptBugsText.includes('eyJhbGciOiJIUzI1NiJ9'));
    const parsedBugs = JSON.parse(keptBugsText);
    assert.equal(parsedBugs.bugs.length, 1);

    const keptTelemetry = await evidence.get('team-1', 'run-1', STEP_TELEMETRY_FILE);
    assert.ok(keptTelemetry);
    assert.equal(keptTelemetry.mediaType, 'application/x-ndjson');
    const keptTelemetryText = new TextDecoder().decode(keptTelemetry.bytes);
    assert.ok(!keptTelemetryText.includes('PassWord99!'));
    assert.ok(!keptTelemetryText.includes('alice@example.com'));
    assert.ok(!keptTelemetryText.includes('tok_secret_123'));
    JSON.parse(keptTelemetryText.trim());

    // keepAttemptFiles without stepsKept also uploads bug-candidates.json & step-telemetry.ndjson
    const attemptEvidence = new MemoryEvidenceStore();
    const keptNames = await keepAttemptFiles(attemptEvidence, { ...job, runId: 'run-2' }, outDir, undefined, secrets);
    assert.ok(keptNames.includes(BUG_CANDIDATES_FILE));
    assert.ok(keptNames.includes(STEP_TELEMETRY_FILE));
    const attemptBugs = await attemptEvidence.get('team-1', 'run-2', BUG_CANDIDATES_FILE);
    assert.equal(attemptBugs?.mediaType, 'application/json');
    assert.ok(!new TextDecoder().decode(attemptBugs.bytes).includes('PassWord99!'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('explore-engine enforces ORIGIN_POLICY_BLOCKED on cross-origin startRoute and emits valid BugEvidencePacket[]', async () => {
  assert.equal(resolveExploreStartUrl('https://app.example.com', '/billing?plan=pro'), 'https://app.example.com/billing?plan=pro');
  assert.throws(
    () => resolveExploreStartUrl('https://app.example.com', 'https://evil.example.com/phish'),
    (err) => err?.code === 'ORIGIN_POLICY_BLOCKED',
  );
  assert.throws(
    () => resolveExploreStartUrl('https://app.example.com', '//evil.example.com/phish'),
    (err) => err?.code === 'ORIGIN_POLICY_BLOCKED',
  );

  const packet = exploreFindingToBugPacket(
    {
      id: 'f1',
      kind: 'issue',
      severity: 1,
      title: 'Checkout crashes for user@test.com',
      expected: 'Order confirmation appears',
      actual: '500 error',
      reproduction: ['Open /checkout', 'Click Submit'],
      path: '/checkout/550e8400-e29b-41d4-a716-446655440000',
    },
    { projectId: 'prj_123', secrets: ['pw', undefined, 'user@test.com'] },
  );
  assert.equal(packet.severity, 'P0');
  assert.equal(packet.kind, 'EXPLORE_FINDING');
  assert.equal(packet.observedUrlPath, '/checkout/:uuid');
  assert.ok(!packet.title.includes('user@test.com'));
  validateContract('BugEvidencePacket', packet);

  const normalizedExtra = normalizeBugEvidencePacket({
    schemaVersion: 'bug-evidence-packet.v1',
    kind: 'UNCAUGHT_EXCEPTION',
    category: 'CONSOLE_5XX',
    severity: 'P1',
    title: 'Uncaught TypeError',
    fingerprint: 'b'.repeat(64),
    stepSequence: 2,
    stepLabel: 'Click Save',
    observedUrlPath: '/settings',
    consoleLines: ['TypeError: x is undefined'],
    networkLines: [],
    extraUnexpectedProperty: 'must-be-stripped',
  });
  assert.ok(normalizedExtra);
  validateContract('BugEvidencePacket', normalizedExtra);

  const discovery = toDiscoveryResult(
    {
      ended: 'finished',
      summary: 'Found 1 bug',
      steps: [],
      findings: [
        {
          id: 'f1',
          kind: 'issue',
          severity: 2,
          title: 'Save button dead',
          expected: 'Saves form',
          actual: 'No request sent',
          reproduction: ['Click Save'],
          path: '/settings',
        },
      ],
    },
    [],
    [],
    { projectId: 'prj_123', rawBugCandidates: [normalizedExtra] },
  );
  assert.equal(discovery.bugCandidates?.length, 2);
  for (const cand of discovery.bugCandidates) validateContract('BugEvidencePacket', cand);

  // executeExploreOrScout + persistDiscoveryArtifacts upload bug-candidates.json and fire callbacks
  const work = mkdtempSync(join(tmpdir(), 'qa-m3-explore-'));
  try {
    const e2eRoot = join(work, 'e2e');
    const workDir = join(work, 'work');
    mkdirSync(join(e2eRoot, 'e2e/mobile'), { recursive: true });
    const evidence = new MemoryEvidenceStore();
    const callbacks = [];
    const activities = createExploreActivities({
      e2eRoot,
      workDir,
      evidence,
      spawn: async (_cmd, _args, opts) => {
        const outDir = opts.env.E2E_OUTPUT;
        writeFileSync(
          join(outDir, 'report.json'),
          JSON.stringify({
            run: {
              explore: {
                ended: 'finished',
                summary: 'Found issue',
                steps: [],
                findings: [
                  {
                    id: 'fnd_1',
                    kind: 'issue',
                    severity: 1,
                    title: 'Broken checkout submit',
                    expected: 'Submits order',
                    actual: 'HTTP 500',
                    reproduction: ['Open /checkout', 'Submit'],
                    path: '/checkout',
                  },
                ],
              },
            },
          }),
        );
        writeFileSync(
          join(outDir, BUG_CANDIDATES_FILE),
          JSON.stringify({ schemaVersion: 'bug-candidates.v1', bugs: [normalizedExtra] }),
        );
        writeFileSync(join(outDir, STEP_TELEMETRY_FILE), JSON.stringify({ stepSequence: 1, inpMs: 120 }) + '\n');
        return 0;
      },
      onDiscoveryComplete: async (input) => {
        callbacks.push({ type: 'complete', runId: input.exploreRunId, count: input.result.bugCandidates?.length ?? 0 });
      },
      onBugCandidates: async (input) => {
        callbacks.push({ type: 'bugs', source: input.source, runId: input.runId, count: input.bugCandidates.length });
      },
    });

    const result = await activities.executeExploreOrScout({
      run: {
        exploreRunId: 'exp-1',
        workspaceId: 'wsp-1',
        projectId: 'prj-1',
        targetUrl: 'https://app.example.com',
        surface: 'web',
        goal: 'Check checkout',
        startRoute: '/checkout',
        mode: 'read-only',
        maxSteps: 4,
        timeoutMs: 180_000,
      },
      lease: { leaseId: 'l1', provider: 'local-chromium', poolId: 'prcheck' },
    });
    assert.equal(result.bugCandidates?.length, 2);
    assert.ok(await evidence.get('wsp-1', 'exp-1', BUG_CANDIDATES_FILE));
    assert.ok(await evidence.get('wsp-1', 'exp-1', STEP_TELEMETRY_FILE));

    await activities.persistDiscoveryArtifacts({
      exploreRunId: 'hunt-1-exp-0',
      workspaceId: 'wsp-1',
      projectId: 'prj-1',
      result,
    });
    assert.ok(await evidence.get('wsp-1', 'hunt-1-exp-0', BUG_CANDIDATES_FILE));
    assert.deepEqual(callbacks, [
      { type: 'complete', runId: 'hunt-1-exp-0', count: 2 },
      { type: 'bugs', source: 'HUNT', runId: 'hunt-1-exp-0', count: 2 },
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('Temporal workflow bundle compiles BugHuntWorkflow (RUNS_QUEUE) and ScoutCoordinatorWorkflow cleanly', async () => {
  const bundle = await bundleWorkflowCode({ workflowsPath: join(here, 'src/temporal/workflows.ts') });
  assert.ok(bundle.code.includes('BugHuntWorkflow'));
  assert.ok(bundle.code.includes('ScoutCoordinatorWorkflow'));
  assert.ok(bundle.code.includes('RunScoutWorkflow'));
});

test('CONTROL_QUEUE registers scoutActivities, bugHuntActivities, and onBugCandidates; BugHuntWorkflow schedules repros on RUNS_QUEUE', async () => {
  const work = mkdtempSync(join(tmpdir(), 'qa-m3-temporal-'));
  const port = await freePort();
  const address = `127.0.0.1:${port}`;
  const server = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port), '--headless'], {
    stdio: 'ignore',
  });

  let controlWorker;
  let soldierWorker;
  let runsWorker;
  let extraConn;
  let running;
  let connection;
  try {
    for (let i = 0; i < 60; i++) {
      try {
        connection = await Connection.connect({ address });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    assert.ok(connection, 'Temporal dev server did not start in time');

    const trace = [];
    const bugPacket = exploreFindingToBugPacket({
      id: 'f_scout_1',
      kind: 'issue',
      severity: 1,
      title: 'Checkout crashes on /checkout',
      expected: 'Payment succeeds',
      actual: '500 error',
      reproduction: ['Click Pay'],
      path: '/checkout',
    });

    controlWorker = await createPrCheckWorker({
      hosted: true,
      workerRole: 'control',
      ports: {
        store: new SqliteStore(join(work, 'store.db')),
        evidence: new LocalEvidenceStore(join(work, 'evidence')),
        users: null,
        async resolvePrTarget(input) {
          return { repo: input.repo, prNumber: input.prNumber, headSha: input.headSha, previewUrl: input.previewUrl, resolvedBy: 'test' };
        },
        async admitPrCheckRun() {
          throw new Error('unused');
        },
        async publishPrCheck() {
          return { published: true, checkRunId: 'chk_1', detail: 'ok' };
        },
        scoutActivities: {
          async claimDueScoutSignals(input) {
            trace.push(`scout_claim:${input.tickId}`);
            return {
              allowed: true,
              signals: [
                {
                  signalId: 'sig_ph_1',
                  workspaceId: input.workspaceId,
                  projectId: 'prj-1',
                  targetUrl: 'https://app.example.com',
                  surface: 'web',
                  message: 'TypeError on checkout',
                  startRoute: '/checkout?step=2',
                  signalKind: 'ERROR_TRACKING',
                  fingerprint: bugPacket.fingerprint,
                },
                {
                  signalId: 'sig_ph_2',
                  workspaceId: input.workspaceId,
                  projectId: 'prj-1',
                  targetUrl: 'https://app.example.com',
                  surface: 'web',
                  message: 'Rage click on billing invoices',
                  routePath: '/billing/invoices',
                  signalKind: 'RAGE_CLICK',
                  fingerprint: bugPacket.fingerprint,
                },
              ],
            };
          },
          async recordScoutOutcome(input) {
            trace.push(`scout_outcome:${input.signalId}:${input.findingsCount}:${input.bugCandidates?.length ?? 0}`);
          },
        },
        bugHuntActivities: {
          async planBugHuntCharters() {
            return [
              {
                hunterIndex: 0,
                personaId: 'per_1',
                personaPrompt: 'Check billing',
                startRoute: '/checkout',
                goal: 'Verify checkout',
              },
            ];
          },
          async triageAndAuthorRepros({ hunt, explorations }) {
            trace.push(`hunt_triage:${hunt.huntId}:${explorations[0]?.bugCandidates?.length ?? 0}`);
            return {
              deduplicated: explorations.flatMap((e) => e.findings),
              reproCandidates: [
                {
                  finding: explorations[0].findings[0],
                  testId: 'tst_repro_1',
                  reproRunInput: {
                    teamId: hunt.workspaceId,
                    runId: 'run-repro-1',
                    job: {
                      runId: 'run-repro-1',
                      teamId: hunt.workspaceId,
                      projectId: hunt.projectId,
                      testId: 'tst_repro_1',
                      testTitle: 'Repro checkout',
                      steps: [{ type: 'assert', title: 'Checkout succeeds' }],
                      platform: 'web',
                      deviceModel: null,
                      executionMode: 'fast',
                      targetUrl: hunt.targetUrl,
                    },
                  },
                },
              ],
            };
          },
          async checkReproAssertionFailed({ runId }) {
            trace.push(`hunt_check_repro:${runId}`);
            return true;
          },
          async finalizeBugHuntAndMemory({ reproResults }) {
            trace.push(`hunt_finalize:${reproResults.length}`);
            return {
              confirmedBugs: reproResults.map((r) => ({
                finding: r.candidate.finding,
                reproTestId: r.candidate.testId,
                reproRunId: r.candidate.reproRunInput.runId,
              })),
              unverifiedFindings: [],
              memoryReceiptId: 'mem_rcpt_1',
            };
          },
        },
        async onDiscoveryComplete(input) {
          trace.push(`discovery_complete:${input.exploreRunId}`);
        },
        async onBugCandidates(input) {
          trace.push(`bug_candidates:${input.source}:${input.runId}:${input.bugCandidates.length}`);
        },
      },
      temporal: { address, namespace: 'default' },
      workDir: join(work, 'control'),
      deviceSlots: 1,
      env: process.env,
    });

    extraConn = await NativeConnection.connect({ address });
    soldierWorker = await Worker.create({
      connection: extraConn,
      namespace: 'default',
      taskQueue: SOLDIER_QUEUE,
      activities: {
        async acquireExploreSession(run) {
          trace.push(`soldier_acquire:${run.exploreRunId}:${run.startRoute ?? ''}`);
          return { leaseId: 'lease_1', provider: 'stub', poolId: 'stub' };
        },
        async executeExploreOrScout({ run }) {
          trace.push(`soldier_explore:${run.exploreRunId}`);
          return {
            ended: 'finished',
            summary: 'Found checkout bug',
            stepsCompleted: 1,
            findings: [
              {
                id: 'f_scout_1',
                kind: 'issue',
                severity: 1,
                title: 'Checkout crashes on /checkout',
                expected: 'Payment succeeds',
                actual: '500 error',
                reproduction: ['Click Pay'],
                path: '/checkout',
              },
            ],
            bugCandidates: [bugPacket],
            screensPlaced: 1,
            newScreens: 1,
          };
        },
        async releaseExploreSession({ exploreRunId, outcome }) {
          trace.push(`soldier_release:${exploreRunId}:${outcome}`);
        },
      },
    });

    // Stub testRunWorkflow on RUNS_QUEUE (qaarmy-runs) to prove BugHuntWorkflow routes repros to RUNS_QUEUE, never SOLDIER_QUEUE
    const runsBundle = await bundleWorkflowCode({
      workflowsPath: join(here, 'src/temporal/workflows.ts'),
    });
    runsWorker = await Worker.create({
      connection: extraConn,
      namespace: 'default',
      taskQueue: RUNS_QUEUE,
      workflowBundle: runsBundle,
      activities: {
        async planRun() {
          trace.push('runs_queue_planRun');
          return { lanes: [], skip: { code: 'ASSERTION_FAILED', message: 'Repro failed', stage: 'execute', retryable: false } };
        },
        async finishRun() {
          trace.push('runs_queue_finishRun');
        },
      },
    });

    running = Promise.all([controlWorker.run(), soldierWorker.run(), runsWorker.run()]);
    const client = new WorkflowClient({ connection });

    const scoutRes = await client.execute(SCOUT_COORDINATOR_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'scout-coord:tick-1',
      workflowExecutionTimeout: '1 minute',
      args: [
        {
          tickId: 'tick-1',
          workspaceId: 'wsp-1',
          maxRunsPerTick: 2,
          maxRunsPerDay: 20,
          maxFailureStreak: 5,
        },
      ],
    });
    assert.deepEqual(scoutRes, { dispatched: 2, succeeded: 2 });
    assert.ok(trace.includes('soldier_acquire:scout-sig_ph_1:/checkout?step=2'));
    assert.ok(trace.includes('soldier_acquire:scout-sig_ph_2:/billing/invoices'));
    assert.ok(trace.includes('discovery_complete:scout-sig_ph_1'));
    assert.ok(trace.includes('discovery_complete:scout-sig_ph_2'));
    assert.ok(trace.includes('bug_candidates:DISCOVERY:scout-sig_ph_1:1'));
    assert.ok(trace.includes('scout_outcome:sig_ph_1:1:1'));
    assert.ok(trace.includes('scout_outcome:sig_ph_2:1:1'));

    const huntRes = await client.execute(BUG_HUNT_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'bug-hunt:bh-1',
      workflowExecutionTimeout: '1 minute',
      args: [
        {
          huntId: 'bh-1',
          workspaceId: 'wsp-1',
          projectId: 'prj-1',
          targetUrl: 'https://app.example.com',
          surface: 'web',
          count: 1,
          maxConcurrent: 1,
          personas: [{ personaId: 'per_1', name: 'Buyer', soulPrompt: 'Check billing' }],
          verifyRepros: true,
        },
      ],
    });
    assert.equal(huntRes.confirmedBugs.length, 1);
    assert.ok(trace.includes('runs_queue_planRun'), 'BugHuntWorkflow repro testRunWorkflow must execute on RUNS_QUEUE');
    assert.ok(trace.includes('runs_queue_finishRun'));
    assert.ok(trace.includes('bug_candidates:HUNT:bh-1-exp-0:1'));
  } finally {
    try { controlWorker?.shutdown(); } catch {}
    try { soldierWorker?.shutdown(); } catch {}
    try { runsWorker?.shutdown(); } catch {}
    await running?.catch(() => {});
    await extraConn?.close().catch(() => {});
    await connection?.close().catch(() => {});
    server.kill('SIGKILL');
    rmSync(work, { recursive: true, force: true });
  }
});
