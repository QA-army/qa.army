// SPDX-License-Identifier: MIT
// Focused unit & bundle verification for ADR-007 2-queue Hermes planning + Dynamic `e2e explore`
// and clean-session repro replay. Runs without external network, Bedrock, or Temporal daemon.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Connection, WorkflowClient } from '@temporalio/client';
import { bundleWorkflowCode } from '@temporalio/worker';
import { createPrCheckWorker } from './src/pr-check-worker-factory.ts';
import { LocalEvidenceStore } from './src/runs/evidence.ts';
import { parseExploreReport, resolveExploreStartUrl, toDiscoveryResult } from './src/runs/e2e/explore-engine.ts';
import { SqliteStore } from './src/store/sqlite.ts';
import { validatePlan } from './src/temporal/plan-pr-check.ts';
import { createPrCheckActivities } from './src/temporal/pr-check-activities.ts';
import { PRCHECK_DYNAMIC_EXPLORE_PATCH, PRCHECK_HERMES_CONTROL_QUEUE_PATCH } from './src/temporal/shared.ts';

const here = dirname(fileURLToPath(import.meta.url));

const baseInput = {
  teamId: 'ws_11111111111111111111111111111111',
  projectId: 'prj_22222222222222222222222222222222',
  repo: 'QA-army/qa.army',
  prNumber: 36,
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  verificationId: 'prv_33333333333333333333333333333333',
  attempt: 1,
  diff: { files: ['apps/ui/src/MemoryPanel.svelte'], unified: '+<div>Workspace</div>' },
  tests: [
    {
      testId: 'tst_44444444444444444444444444444444',
      revision: '1',
      name: 'Open Memory',
      description: 'Checks memory panel',
      enabled: true,
      groupId: null,
      steps: [
        { id: 'stp_1', position: 1, type: 'act', instruction: 'Open Memory tab', enabled: true },
        { id: 'stp_2', position: 2, type: 'assert', instruction: 'Memory panel renders', enabled: true },
      ],
    },
  ],
  memory: [],
  skill: { name: 'qa-army-test-writing', revision: 'main' },
};

const exploreDynamicItem = (goal = 'Verify Workspace Memory tab renders scope badges and refreshes cleanly') => ({
  mode: 'explore',
  behavior: 'Workspace Memory scope badges and refresh',
  actor: 'Signed-out or workspace viewer',
  startingState: 'Preview root loaded',
  testData: [],
  action: 'Navigate to Memory tab and trigger refresh',
  expectedOutcome: 'Scope badges appear and refresh preserves list',
  distinguishingEvidence: 'Live DOM shows Workspace badge on memory rows',
  changeEvidence: [{ file: 'apps/ui/src/MemoryPanel.svelte', why: 'Renders workspace scope badge' }],
  explore: {
    goal,
    startRoute: '/memory',
    acceptanceCriteria: ['Workspace scope badge is visible', 'Refresh keeps memory list rendered'],
    maxSteps: 10,
    mode: 'read-only',
  },
});

test('validatePlan accepts bounded mode=explore Dynamic goals and plannerSkipped internal PRs', () => {
  const accepted = validatePlan(baseInput, {
    classification: 'customer-behavior',
    regression: [{ testId: baseInput.tests[0].testId, revision: '1', why: 'Covers memory tab' }],
    dynamic: [exploreDynamicItem()],
    limitations: [],
    reasoning: 'Uses live e2e explore goal against changed MemoryPanel.',
  });
  assert.equal(accepted.state, 'ACCEPTED', accepted.issues.join('; '));

  const skipped = validatePlan(baseInput, {
    classification: 'internal',
    regression: [],
    dynamic: [],
    limitations: [],
    reasoning: 'Internal refactor with no customer-facing UI effect.',
  });
  assert.equal(skipped.state, 'ACCEPTED', skipped.issues.join('; '));

  const customerEmpty = validatePlan(baseInput, {
    classification: 'customer-behavior',
    regression: [],
    dynamic: [],
    limitations: [],
    reasoning: 'Missing dynamic coverage.',
  });
  assert.equal(customerEmpty.state, 'INCOMPLETE');
});

test('validatePlan enforces explore bounds, relative startRoute, and <=3 explore cap', () => {
  const absRoute = exploreDynamicItem();
  absRoute.explore.startRoute = 'https://evil.example/memory';
  assert.equal(
    validatePlan(baseInput, { classification: 'customer-behavior', regression: [], dynamic: [absRoute], limitations: [], reasoning: 'bad route' }).state,
    'REJECTED',
  );

  const tooManySteps = exploreDynamicItem();
  tooManySteps.explore.maxSteps = 25;
  assert.equal(
    validatePlan(baseInput, { classification: 'customer-behavior', regression: [], dynamic: [tooManySteps], limitations: [], reasoning: 'too many steps' }).state,
    'REJECTED',
  );

  const fourExplore = [1, 2, 3, 4].map((n) => exploreDynamicItem(`Explore goal ${n}`));
  const overExplore = validatePlan(baseInput, {
    classification: 'customer-behavior',
    regression: [],
    dynamic: fourExplore,
    limitations: [],
    reasoning: '4 explore goals exceed cap of 3',
  });
  assert.equal(overExplore.state, 'REJECTED');
  assert.match(overExplore.issues.join('\n'), /at most 3 explore items/);
});

test('resolveExploreStartUrl enforces same-origin relative startRoute', () => {
  assert.equal(resolveExploreStartUrl('https://preview.example.com', '/memory?tab=all'), 'https://preview.example.com/memory?tab=all');
  assert.throws(() => resolveExploreStartUrl('https://preview.example.com', 'https://other.example.com/x'), /relative/);
  assert.throws(() => resolveExploreStartUrl('https://preview.example.com', '//other.example.com/x'), /origin/);
});

test('parseExploreReport and toDiscoveryResult map findings and observedSteps', () => {
  const raw = JSON.stringify({
    run: {
      explore: {
        goal: 'Verify MemoryPanel',
        ended: 'finished',
        summary: 'Found 1 layout clipping issue',
        steps: [
          { index: 1, title: 'Open Memory tab', instruction: 'Click Memory', status: 'passed', summary: 'Opened' },
          { index: 2, title: 'Check badge', instruction: 'Inspect row', status: 'failed', summary: 'Clipped' },
        ],
        findings: [
          {
            id: 'fnd_1',
            kind: 'issue',
            severity: 4,
            title: 'Refresh button unreachable below form',
            expected: 'Refresh button visible and clickable',
            actual: 'Overlapped at y=595px',
            reproduction: ['Open /memory', 'Scroll to bottom of form', 'Click Refresh Memory'],
            path: '/memory',
          },
        ],
      },
    },
  });
  const explore = parseExploreReport(raw);
  assert.ok(explore);
  const result = toDiscoveryResult(explore);
  assert.equal(result.stepsCompleted, 2);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].reproduction.length, 3);
  assert.equal(result.observedSteps?.length, 2);
});

test('Temporal workflow bundle compiles cleanly with PRCHECK_HERMES_CONTROL_QUEUE_PATCH and PRCHECK_DYNAMIC_EXPLORE_PATCH', async () => {
  assert.equal(PRCHECK_HERMES_CONTROL_QUEUE_PATCH, 'prcheck-hermes-control-queue');
  assert.equal(PRCHECK_DYNAMIC_EXPLORE_PATCH, 'prcheck-dynamic-explore');
  const bundle = await bundleWorkflowCode({ workflowsPath: join(here, 'src/temporal/workflows.ts') });
  assert.ok(bundle.code.length > 10_000);
});

test('plan-pr-check.py accepts mode=explore proposals cleanly', () => {
  const work = mkdtempSync(join(tmpdir(), 'hermes-py-explore-'));
  try {
    const out = execFileSync(
      'python3',
      [
        '-c',
        `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, 'hermes'))})
import importlib.util
spec = importlib.util.spec_from_file_location("plan_pr_check", ${JSON.stringify(join(here, 'hermes/plan-pr-check.py'))})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
proj = mod.Projection({"planId": "p1", "tests": [], "memory": [], "maxItems": 10})
issues = proj.reference_issues({"regression": [], "dynamic": [{"mode": "explore", "explore": {"goal": "Check /memory", "acceptanceCriteria": ["Badge visible"]}}]})
print(json.dumps(issues))
`,
      ],
      { encoding: 'utf8' },
    );
    assert.deepEqual(JSON.parse(out.trim()), []);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('createPrCheckActivities forwards selectPrCheckTests & confirmExploreFinding and builds local repro Test', async () => {
  const work = mkdtempSync(join(tmpdir(), 'prcheck-acts-'));
  const store = new SqliteStore(join(work, 'runs.db'));
  const evidence = new LocalEvidenceStore(join(work, 'evidence'));
  try {
    const at = new Date().toISOString();
    await store.createProject({
      teamId: baseInput.teamId,
      id: baseInput.projectId,
      shortId: 'prcex',
      name: 'Explore Project',
      url: 'https://preview.example.com',
      projectType: 'web',
      description: null,
      browserRegion: null,
      prTestingEnabled: true,
      prTestingInstructions: null,
      agentInstructions: null,
      prTestingDebounceMinutes: 3,
      prTestingBlockMerge: false,
      includeExampleMobileApp: false,
      autoDeleteOldestMobileApp: true,
      accessibilityAuditEnabled: false,
      environments: [{ id: 'env-1', name: 'Production', slug: '__production', kind: 'production', url: 'https://preview.example.com' }],
      createdAt: at,
      updatedAt: at,
    });
    const acts = createPrCheckActivities({ store, evidence });
    const repro = await acts.confirmExploreFinding({
      check: {
        actorId: 'usr_1',
        deliveryHash: 'd'.repeat(64),
        teamId: baseInput.teamId,
        projectId: baseInput.projectId,
        repo: baseInput.repo,
        prNumber: 36,
        headSha: baseInput.headSha,
        previewUrl: 'https://preview.example.com',
        verificationId: baseInput.verificationId,
        attempt: 1,
        tests: [],
      },
      target: { repo: baseInput.repo, prNumber: 36, headSha: baseInput.headSha, previewUrl: 'https://preview.example.com', resolvedBy: 'test' },
      goal: { id: 'exp-1', goal: 'Check /memory', startRoute: '/memory', acceptanceCriteria: ['Refresh button works'] },
      finding: {
        id: 'f1',
        kind: 'issue',
        severity: 4,
        title: 'Refresh button unreachable',
        expected: 'Refresh button visible and clickable',
        actual: 'Overlapped at y=595px',
        reproduction: ['Click Refresh Memory'],
      },
    });
    assert.ok(repro);
    assert.equal(repro.coverage, 'dynamic');
    const saved = await store.getTest(baseInput.teamId, repro.testId);
    assert.ok(saved);
    assert.equal(saved.steps.length, 3);
    assert.match(saved.steps[2].title ?? '', /Refresh button visible and clickable/);
  } finally {
    await store.close?.();
    rmSync(work, { recursive: true, force: true });
  }
});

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

test('2-queue Temporal split: control worker executes selectPrCheckTests on qa-army-control and runner concludes plannerSkipped PASSED', async () => {
  const work = mkdtempSync(join(tmpdir(), 'prcheck-2q-'));
  const port = await freePort();
  const address = `127.0.0.1:${port}`;
  const server = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port), '--headless'], {
    stdio: 'ignore',
  });
  let controlWorker;
  let runnerWorker;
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
    assert.ok(connection, 'Temporal dev server did not become ready');

    const seenPorts = [];
    const commonPorts = {
      store: new SqliteStore(join(work, 'store.db')),
      evidence: new LocalEvidenceStore(join(work, 'evidence')),
      users: null,
      async resolvePrTarget(input) {
        return { repo: input.repo, prNumber: input.prNumber, headSha: input.headSha, previewUrl: input.previewUrl, resolvedBy: 'test' };
      },
      async admitPrCheckRun() {
        throw new Error('Should not admit when plannerSkipped');
      },
      async publishPrCheck(summary) {
        seenPorts.push({ port: 'publishPrCheck', phase: summary.phase, conclusion: summary.conclusion });
        return { published: true, checkRunId: 'chk_1', detail: 'ok' };
      },
      async selectPrCheckTests(input) {
        seenPorts.push({ port: 'selectPrCheckTests', verificationId: input.check.verificationId });
        return { tests: [], plannerSkipped: { reason: 'docs-tooling: README-only change' } };
      },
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
    assert.match(controlWorker.describe, /role control\): queues qa-army-control/);
    assert.match(controlWorker.describe, /lane real = none \(control-only\)/);

    runnerWorker = await createPrCheckWorker({
      hosted: true,
      workerRole: 'runner',
      ports: commonPorts,
      temporal: { address, namespace: 'default' },
      workDir: join(work, 'runner'),
      deviceSlots: 1,
      env: process.env,
    });
    assert.match(runnerWorker.describe, /role runner\): queues qaarmy-runs, qaarmy-device, qa-army-soldier/);

    running = Promise.all([controlWorker.run(), runnerWorker.run()]);
    const client = new WorkflowClient({ connection });
    const handle = await client.start('prCheckWorkflow', {
      taskQueue: 'qaarmy-runs',
      workflowId: 'prcheck/prv_skip_test/1',
      workflowExecutionTimeout: '2 minutes',
      args: [
        {
          actorId: 'usr_1',
          deliveryHash: 'e'.repeat(64),
          teamId: baseInput.teamId,
          projectId: baseInput.projectId,
          repo: baseInput.repo,
          prNumber: 40,
          headSha: baseInput.headSha,
          previewUrl: 'https://preview.example.com/',
          verificationId: 'prv_skip_test',
          attempt: 1,
          tests: [],
          planInWorkflow: true,
        },
      ],
    });
    const summary = await handle.result();
    assert.equal(summary.aggregate, 'PASSED');
    assert.equal(summary.conclusion, 'success');
    assert.equal(summary.plannerSkipped?.reason, 'docs-tooling: README-only change');
    assert.ok(seenPorts.some((p) => p.port === 'selectPrCheckTests'));
    assert.ok(seenPorts.some((p) => p.port === 'publishPrCheck' && p.conclusion === 'success'));
  } finally {
    controlWorker?.shutdown();
    runnerWorker?.shutdown();
    await running?.catch(() => {});
    await connection?.close().catch(() => {});
    server.kill('SIGKILL');
    rmSync(work, { recursive: true, force: true });
  }
});
