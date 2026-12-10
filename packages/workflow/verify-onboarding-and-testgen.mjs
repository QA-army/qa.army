// SPDX-License-Identifier: MIT
// Integration & unit tests for TestGenerationWorkflow, OnboardingProjectWorkflow,
// context-hydrated formatExploreGoalWithRecon, and CONTROL_QUEUE workflow registration.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ApplicationFailure } from '@temporalio/activity';
import { Connection, WorkflowClient } from '@temporalio/client';
import { bundleWorkflowCode } from '@temporalio/worker';
import {
  CONTROL_QUEUE,
  LocalEvidenceStore,
  ONBOARDING_PROJECT_WORKFLOW_TYPE,
  TEST_GENERATION_WORKFLOW_TYPE,
  formatExploreGoalWithRecon,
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

test('formatExploreGoalWithRecon injects Intent, Memory, Known Routes, and PR Ship-Lane context within 2000 chars', () => {
  const formatted = formatExploreGoalWithRecon(
    'Verify billing upgrade preserves annual discount',
    'Skeptic buyer',
    { provider: 'http-probe', title: 'Acme', summary: 'Billing portal', routes: ['/', '/pricing'] },
    {
      intentConstraints: ['Annual plans must keep 20% discount across checkout'],
      memoryHints: ['Previously regressed when coupon code was empty'],
      knownRoutes: ['/billing', '/checkout'],
      prContext: { prNumber: 461, headSha: 'abcdef1234567890', changedRoutes: ['/billing/upgrade'] },
    },
  );
  assert.match(formatted, /PR ship lane: PR #461 \(abcdef12\) changed routes: \/billing\/upgrade/);
  assert.match(formatted, /Intent constraints:/);
  assert.match(formatted, /Memory hints:/);
  assert.match(formatted, /Prioritized routes: \/, \/pricing, \/billing, \/checkout/);
  assert.ok(formatted.length <= 2000);
});

test('Temporal workflow bundle compiles TestGenerationWorkflow and OnboardingProjectWorkflow', async () => {
  const bundle = await bundleWorkflowCode({ workflowsPath: join(here, 'src/temporal/workflows.ts') });
  assert.ok(bundle.code.includes('TestGenerationWorkflow'));
  assert.ok(bundle.code.includes('OnboardingProjectWorkflow'));
});

test('2-queue Temporal split executes TestGenerationWorkflow and OnboardingProjectWorkflow with early READY + parallel enrichment', async () => {
  const work = mkdtempSync(join(tmpdir(), 'qa-tg-onb-'));
  const port = await freePort();
  const address = `127.0.0.1:${port}`;
  const server = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port), '--headless'], {
    stdio: 'ignore',
  });

  let controlWorker;
  let soldierWorker;
  let soldierConn;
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
    let earlyReadyObservedWhileEnriching = false;
    let starterCommitted = false;
    let exploreFailureMode = false;

    const generationActivities = {
      async markGenerationPhase(input) {
        trace.push(`phase:${input.generationId}:${input.phase}`);
      },
      async hydrateAuthoringContext(input) {
        trace.push(`hydrate:${input.generationId}`);
        if (input.targetUrl.includes('127.0.0.1')) {
          return {
            targetUrl: input.targetUrl,
            startRoute: '/',
            screengraphSummary: { nodes: [], moves: [], uncoveredRoutes: [], driftedRoutes: [] },
            memoryFacts: [],
            intentDocumentExcerpt: null,
            journeyFragments: [],
            existingTestNames: [],
            personas: [],
            prShipLaneContext: null,
            managedOnboarding: null,
            unavailableCode: 'UNSAFE_TARGET',
          };
        }
        return {
          targetUrl: input.targetUrl,
          startRoute: '/billing',
          screengraphSummary: {
            nodes: [{ screenKey: '/billing', name: 'Billing', route: '/billing', anchors: ['/billing'], driftState: 'VERIFIED' }],
            moves: [{ fromRoute: '/billing', toRoute: '/checkout', actionLabel: 'Upgrade to Pro' }],
            uncoveredRoutes: ['/checkout'],
            driftedRoutes: [],
          },
          memoryFacts: [
            { id: 'mem_1', intentLayer: 'BUSINESS_INTENT', title: 'Annual discount', content: 'Keep 20% discount' },
          ],
          intentDocumentExcerpt: '# INTENT\n- Annual checkout preserves discount',
          journeyFragments: [{ id: 'j_1', summary: 'Open billing', steps: ['Go to /billing'] }],
          existingTestNames: ['Home smoke'],
          personas: [{ id: 'per_1', name: 'Buyer', posture: 'skeptic', promptExcerpt: 'Check pricing math' }],
          prShipLaneContext: {
            prNumber: 461,
            headSha: 'abcdef1234567890',
            changedRoutes: ['/billing'],
            recentFailures: [],
            traceSymbols: ['src/routes/billing.ts'],
          },
          managedOnboarding: null,
        };
      },
      async planAuthoringStrategy({ request, context }) {
        trace.push(`plan:${request.generationId}`);
        return {
          mode: 'LIVE_EXPLORE',
          exploreRunId: `exp_${request.generationId}`,
          exploreGoal: `${request.brief} on ${context.startRoute}`,
          startRoute: context.startRoute,
          maxSteps: 6,
          personaId: context.personas[0]?.id,
          personaPrompt: context.personas[0]?.promptExcerpt,
          intentConstraints: ['Keep 20% discount'],
          memoryHints: ['Annual discount'],
          knownRoutes: ['/billing', '/checkout'],
        };
      },
      async compileAndCommitGeneratedTest({ request, exploreResult }) {
        trace.push(`commit_tg:${request.generationId}:${exploreResult?.stepsCompleted ?? 0}`);
        return { status: 'READY', testId: `tst_${request.generationId}` };
      },
      async failGeneration({ generationId, errorCode }) {
        trace.push(`fail_tg:${generationId}:${errorCode}`);
      },

      // OnboardingProjectWorkflow activities
      async validateAndFastProbe(input) {
        trace.push(`probe:${input.generationId}`);
        return {
          safeTargetUrl: input.targetUrl,
          exploreRunId: `exp_${input.generationId}`,
          goal: `Explore ${input.projectName}`,
          reconSeed: { provider: 'http-probe', title: input.projectName, summary: 'SaaS app', routes: ['/', '/pricing'] },
          detectedAuthWall: false,
        };
      },
      async compileAndCommitStarterSuite({ request }) {
        starterCommitted = true;
        trace.push(`starter_ready:${request.generationId}`);
        return {
          testId: `tst_starter_${request.generationId}`,
          routes: ['/', '/pricing'],
          compiledTestNames: ['Home flow', 'Pricing flow'],
          screenCount: 2,
          moveCount: 1,
          detectedAuthWall: false,
        };
      },
      async commitDeterministicFallback({ request, warningCode }) {
        starterCommitted = true;
        trace.push(`fallback_ready:${request.generationId}:${warningCode}`);
        return {
          testId: `tst_fallback_${request.generationId}`,
          routes: ['/'],
          compiledTestNames: ['Homepage smoke'],
          screenCount: 1,
          moveCount: 0,
          detectedAuthWall: false,
        };
      },
      async hydrateProjectIntent({ request }) {
        if (starterCommitted) earlyReadyObservedWhileEnriching = true;
        await new Promise((r) => setTimeout(r, 80));
        trace.push(`intent:${request.generationId}`);
        return { ok: true, status: 'READY', detail: 'rev 1' };
      },
      async seedStarterPersonas({ request }) {
        if (starterCommitted) earlyReadyObservedWhileEnriching = true;
        await new Promise((r) => setTimeout(r, 80));
        trace.push(`personas:${request.generationId}`);
        return { ok: true, status: 'READY', detail: '3 personas' };
      },
      async finalizeOnboardingEnrichment({ request, intentOutcome, personasOutcome }) {
        trace.push(`finalize:${request.generationId}:${intentOutcome.status}:${personasOutcome.status}`);
      },
      async failOnboardingGeneration({ generationId, errorCode }) {
        trace.push(`fail_onb:${generationId}:${errorCode}`);
      },
    };

    const commonPorts = {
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
      generationActivities,
    };

    controlWorker = await createPrCheckWorker({
      hosted: true,
      workerRole: 'control',
      ports: commonPorts,
      temporal: { address, namespace: 'default' },
      workDir: join(work, 'control'),
      deviceSlots: 1,
      env: process.env,
    });

    // Build a minimal SOLDIER_QUEUE explore stub by using runnerWorker? Instead, runnerWorker uses real e2e explore,
    // so let's also test with a Temporal Worker on SOLDIER_QUEUE or verify control worker registered workflows.
    // Let's spin a lightweight SOLDIER_QUEUE Worker with stubbed explore activities so the full child workflow runs!
    const { NativeConnection, Worker } = await import('@temporalio/worker');
    soldierConn = await NativeConnection.connect({ address });
    soldierWorker = await Worker.create({
      connection: soldierConn,
      namespace: 'default',
      taskQueue: 'qa-army-soldier',
      activities: {
        async acquireExploreSession(run) {
          trace.push(`soldier_acquire:${run.exploreRunId}`);
          return { leaseId: 'lease_1', provider: 'stub', poolId: 'stub' };
        },
        async executeExploreOrScout({ run }) {
          trace.push(`soldier_explore:${run.exploreRunId}`);
          if (exploreFailureMode) {
            throw ApplicationFailure.nonRetryable('Browser explore crashed', 'EXPLORE_CRASH');
          }
          return {
            ended: 'finished',
            summary: 'Explored cleanly',
            stepsCompleted: 2,
            findings: [],
            screensPlaced: 2,
            newScreens: 1,
            observedSteps: [
              { title: 'Open /', instruction: 'Open /', status: 'passed', observedUrl: `${run.targetUrl}/` },
              { title: 'Open /pricing', instruction: 'Open /pricing', status: 'passed', observedUrl: `${run.targetUrl}/pricing` },
            ],
          };
        },
        async releaseExploreSession({ exploreRunId, outcome }) {
          trace.push(`soldier_release:${exploreRunId}:${outcome}`);
        },
      },
    });

    running = Promise.all([controlWorker.run(), soldierWorker.run()]);
    const client = new WorkflowClient({ connection });

    // 1. TestGenerationWorkflow happy path (hydrated context -> child DiscoveryRunWorkflow -> READY)
    const tgRes = await client.execute(TEST_GENERATION_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'testgen:tgn_happy',
      workflowExecutionTimeout: '1 minute',
      args: [
        {
          userId: 'usr_1',
          generationId: 'tgn_happy',
          workspaceId: 'ws_1',
          projectId: 'prj_1',
          projectName: 'Acme Billing',
          targetUrl: 'https://acme.example.com',
          brief: 'Verify upgrade flow preserves annual discount',
        },
      ],
    });
    assert.deepEqual(tgRes, { status: 'READY', testId: 'tst_tgn_happy' });
    assert.ok(trace.includes('soldier_explore:exp_tgn_happy'));
    assert.ok(trace.includes('commit_tg:tgn_happy:2'));

    // 2. TestGenerationWorkflow unsafe target fails closed without calling soldier
    const tgUnsafe = await client.execute(TEST_GENERATION_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'testgen:tgn_unsafe',
      workflowExecutionTimeout: '1 minute',
      args: [
        {
          userId: 'usr_1',
          generationId: 'tgn_unsafe',
          workspaceId: 'ws_1',
          projectId: 'prj_1',
          projectName: 'Unsafe',
          targetUrl: 'http://127.0.0.1:8080',
          brief: 'Check internal admin',
        },
      ],
    });
    assert.deepEqual(tgUnsafe, { status: 'FAILED', errorCode: 'UNSAFE_TARGET' });
    assert.ok(!trace.includes('soldier_explore:exp_tgn_unsafe'));

    // 3. OnboardingProjectWorkflow happy path -> early READY + parallel Intent & Personas
    starterCommitted = false;
    earlyReadyObservedWhileEnriching = false;
    const onbHappy = await client.execute(ONBOARDING_PROJECT_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'onboarding:tgn_onb_1',
      workflowExecutionTimeout: '1 minute',
      args: [
        {
          userId: 'usr_1',
          generationId: 'tgn_onb_1',
          workspaceId: 'ws_1',
          projectId: 'prj_1',
          projectName: 'Acme App',
          targetUrl: 'https://acme.example.com',
        },
      ],
    });
    assert.deepEqual(onbHappy, { status: 'READY', testId: 'tst_starter_tgn_onb_1', fallbackUsed: false });
    assert.equal(earlyReadyObservedWhileEnriching, true);
    assert.ok(trace.includes('finalize:tgn_onb_1:READY:READY'));

    // 4. OnboardingProjectWorkflow explore failure -> deterministic fallback READY + enrichment still finishes
    exploreFailureMode = true;
    const onbFallback = await client.execute(ONBOARDING_PROJECT_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'onboarding:tgn_onb_fb',
      workflowExecutionTimeout: '1 minute',
      args: [
        {
          userId: 'usr_1',
          generationId: 'tgn_onb_fb',
          workspaceId: 'ws_1',
          projectId: 'prj_1',
          projectName: 'Acme App',
          targetUrl: 'https://acme.example.com',
        },
      ],
    });
    assert.deepEqual(onbFallback, { status: 'READY', testId: 'tst_fallback_tgn_onb_fb', fallbackUsed: true });
    assert.ok(trace.includes('fallback_ready:tgn_onb_fb:DISCOVERY_UNAVAILABLE'));
    assert.ok(trace.includes('finalize:tgn_onb_fb:READY:READY'));

    // 5. TestGenerationWorkflow explore crash fails closed without fake substitute
    const tgFail = await client.execute(TEST_GENERATION_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'testgen:tgn_explore_crash',
      workflowExecutionTimeout: '1 minute',
      args: [
        {
          userId: 'usr_1',
          generationId: 'tgn_explore_crash',
          workspaceId: 'ws_1',
          projectId: 'prj_1',
          projectName: 'Acme App',
          targetUrl: 'https://acme.example.com',
          brief: 'Verify checkout coupon validation',
        },
      ],
    });
    assert.equal(tgFail.status, 'FAILED');
    assert.equal(tgFail.errorCode, 'EXPLORE_CRASH');
    assert.ok(trace.includes('fail_tg:tgn_explore_crash:EXPLORE_CRASH'));
  } finally {
    try { controlWorker?.shutdown(); } catch {}
    try { soldierWorker?.shutdown(); } catch {}
    await running?.catch(() => {});
    await soldierConn?.close().catch(() => {});
    await connection?.close().catch(() => {});
    server.kill('SIGKILL');
    rmSync(work, { recursive: true, force: true });
  }
});
