// SPDX-License-Identifier: MIT
// Focused unit tests for origin-scoped Vercel SSO preview bypass across LocalChromiumFarm,
// explore-engine, live-substeps-reporter, e2e.config.ts, and PrCheckWorkerPorts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { formatLiveSubstepLine, qaArmyLiveSubstepReporter } from './e2e/web/lib/live-substeps-reporter.ts';
import { LocalChromiumFarm, previewBuild } from './src/devices/local-chromium/farm.ts';
import { missingPorts } from './src/pr-check-worker-factory.ts';
import { LocalEvidenceStore } from './src/runs/evidence.ts';
import { createExploreActivities } from './src/runs/e2e/explore-engine.ts';

const here = dirname(fileURLToPath(import.meta.url));
const VALID_SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const TARGET_URL = 'https://preview-pr-42.vercel.app/login?next=%2Fapp';
const TARGET_ORIGIN = 'https://preview-pr-42.vercel.app';

function makeJob(overrides = {}) {
  return {
    runId: 'run_1',
    teamId: 'ws_1',
    projectId: 'prj_1',
    testId: 'tst_1',
    testTitle: 'Open preview',
    steps: [],
    platform: 'web',
    deviceModel: null,
    executionMode: 'fast',
    targetUrl: TARGET_URL,
    ...overrides,
  };
}

test('LocalChromiumFarm.prepare injects QAARMY_VERCEL_BYPASS_SECRET only on matching origin and valid 32-char token', async () => {
  const work = mkdtempSync(join(tmpdir(), 'farm-bypass-'));
  try {
    const evidence = new LocalEvidenceStore(join(work, 'evidence'));
    let seenJob = null;
    const farm = new LocalChromiumFarm({
      projectDir: join(work, 'e2e'),
      evidence,
      workDir: work,
      resolvePreviewHeaders: async (job) => {
        seenJob = job;
        return { targetOrigin: TARGET_ORIGIN, vercelBypassSecret: VALID_SECRET };
      },
    });

    const job = makeJob();
    const session = await farm.prepare(job, previewBuild(job));
    assert.deepEqual(seenJob, {
      runId: 'run_1',
      teamId: 'ws_1',
      projectId: 'prj_1',
      targetUrl: TARGET_URL,
    });
    assert.equal(session.env.QAARMY_TARGET_URL, TARGET_URL);
    assert.equal(session.env.QAARMY_VERCEL_BYPASS_SECRET, VALID_SECRET);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('LocalChromiumFarm.prepare rejects mismatched origin, malformed secret, or null result (fail-safe)', async () => {
  const work = mkdtempSync(join(tmpdir(), 'farm-bypass-neg-'));
  try {
    const evidence = new LocalEvidenceStore(join(work, 'evidence'));
    const cases = [
      { name: 'mismatched origin', result: { targetOrigin: 'https://other.vercel.app', vercelBypassSecret: VALID_SECRET } },
      { name: 'scheme mismatch', result: { targetOrigin: 'http://preview-pr-42.vercel.app', vercelBypassSecret: VALID_SECRET } },
      { name: 'too short', result: { targetOrigin: TARGET_ORIGIN, vercelBypassSecret: 'short123' } },
      { name: 'too long', result: { targetOrigin: TARGET_ORIGIN, vercelBypassSecret: `${VALID_SECRET}9` } },
      { name: 'non-alphanumeric', result: { targetOrigin: TARGET_ORIGIN, vercelBypassSecret: `${VALID_SECRET.slice(0, 31)}-` } },
      { name: 'missing secret', result: { targetOrigin: TARGET_ORIGIN } },
      { name: 'null result', result: null },
    ];

    for (const c of cases) {
      const farm = new LocalChromiumFarm({
        projectDir: join(work, 'e2e'),
        evidence,
        workDir: work,
        resolvePreviewHeaders: async () => c.result,
      });
      const job = makeJob();
      const session = await farm.prepare(job, previewBuild(job));
      assert.equal(session.env.QAARMY_VERCEL_BYPASS_SECRET, undefined, `Expected no secret for ${c.name}`);
      assert.equal('QAARMY_VERCEL_BYPASS_SECRET' in session.env, false, `Expected key omitted for ${c.name}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('LocalChromiumFarm.scrubEnv strips QAARMY_VERCEL_BYPASS_SECRET alongside user pool secrets', () => {
  const work = mkdtempSync(join(tmpdir(), 'farm-scrub-'));
  try {
    const farm = new LocalChromiumFarm({
      projectDir: join(work, 'e2e'),
      evidence: new LocalEvidenceStore(join(work, 'evidence')),
    });
    const scrubbed = farm.scrubEnv({
      PATH: '/usr/bin',
      QA_ARMY_TEST_USERS: 'secret-pool',
      QA_ARMY_USER_1: 'user-1',
      QAARMY_VERCEL_BYPASS_SECRET: VALID_SECRET,
      KEEP_ME: 'ok',
    });
    assert.equal(scrubbed.QA_ARMY_TEST_USERS, undefined);
    assert.equal(scrubbed.QA_ARMY_USER_1, undefined);
    assert.equal(scrubbed.QAARMY_VERCEL_BYPASS_SECRET, undefined);
    assert.equal(scrubbed.KEEP_ME, 'ok');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('explore-engine resolves, validates, injects, and scrubs QAARMY_VERCEL_BYPASS_SECRET', async () => {
  const work = mkdtempSync(join(tmpdir(), 'explore-bypass-'));
  const e2eRoot = join(work, 'e2e-root');
  const outDir = join(e2eRoot, 'e2e', 'mobile', '.e2e', 'qaarmy', 'exp_bypass_1');
  await mkdir(outDir, { recursive: true });

  const reportJson = {
    schemaVersion: 'report-1',
    run: {
      id: 'run_exp_1',
      status: 'passed',
      exitCode: 0,
      explore: {
        goal: 'Verify protected preview',
        ended: 'finished',
        summary: 'Preview loaded cleanly',
        steps: [{ index: 1, title: 'Open /app', instruction: 'Navigate to /app', status: 'passed', summary: 'Opened' }],
        findings: [],
      },
      results: [
        {
          testId: 'explore',
          kind: 'test',
          titlePath: ['Explore'],
          file: 'explore',
          selected: true,
          status: 'passed',
          attempts: [
            {
              index: 1,
              status: 'passed',
              startedAt: '2026-12-10T00:00:00.000Z',
              durationMs: 500,
              artifacts: [],
              steps: [
                {
                  id: 's1',
                  index: 1,
                  kind: 'agent',
                  api: 'agent.act',
                  label: 'Navigate to /app',
                  status: 'passed',
                  startedAt: '2026-12-10T00:00:00.000Z',
                  durationMs: 400,
                  artifacts: [],
                  events: [
                    {
                      kind: 'model',
                      startedAt: '2026-12-10T00:00:00.050Z',
                      durationMs: 200,
                      status: 'passed',
                      reasoning: `Header leak ${VALID_SECRET}`,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      errors: [],
    },
  };
  await writeFile(join(outDir, 'report.json'), JSON.stringify(reportJson), 'utf8');

  try {
    // 1. Valid resolver result: injects QAARMY_VERCEL_BYPASS_SECRET and scrubs parent env first
    let capturedEnv = null;
    let resolverJob = null;
    const substeps = [];
    const activities = createExploreActivities({
      e2eRoot,
      workDir: join(work, 'work'),
      env: { QAARMY_VERCEL_BYPASS_SECRET: 'ParentShouldNeverLeak000000000000' },
      onSubstep: (ev) => substeps.push(ev),
      resolvePreviewHeaders: async (job) => {
        resolverJob = job;
        return { targetOrigin: TARGET_ORIGIN, vercelBypassSecret: VALID_SECRET };
      },
      spawn: async (_cmd, _args, opts) => {
        capturedEnv = opts.env;
        opts.onLine?.(`Exploring with leaked ${VALID_SECRET}`);
        return 0;
      },
    });

    const result = await activities.executeExploreOrScout({
      run: {
        exploreRunId: 'exp_bypass_1',
        runId: 'run_parent_1',
        workspaceId: 'ws_1',
        projectId: 'prj_1',
        targetUrl: TARGET_URL,
        startRoute: '/dashboard',
        surface: 'web',
        goal: 'Verify protected preview',
        mode: 'read-only',
        maxSteps: 4,
        timeoutMs: 180_000,
      },
      lease: { leaseId: 'local-chromium:exp_bypass_1', provider: 'local-chromium', poolId: 'prcheck' },
    });

    assert.deepEqual(resolverJob, {
      runId: 'run_parent_1',
      teamId: 'ws_1',
      projectId: 'prj_1',
      targetUrl: `${TARGET_ORIGIN}/dashboard`,
    });
    assert.equal(capturedEnv.QAARMY_VERCEL_BYPASS_SECRET, VALID_SECRET);
    assert.equal(substeps.length, 1);
    assert.equal(substeps[0].label, 'Exploring with leaked •••');
    assert.equal(result.observedSteps?.[0]?.substeps?.[0]?.reasoning, 'Header leak •••');

    // 2. Mismatched origin or parent env only (no resolver): must scrub parent env and inject nothing
    let capturedNoResolverEnv = null;
    const activitiesNoResolver = createExploreActivities({
      e2eRoot,
      workDir: join(work, 'work2'),
      env: { QAARMY_VERCEL_BYPASS_SECRET: VALID_SECRET },
      resolvePreviewHeaders: async () => ({ targetOrigin: 'https://wrong.vercel.app', vercelBypassSecret: VALID_SECRET }),
      spawn: async (_cmd, _args, opts) => {
        capturedNoResolverEnv = opts.env;
        return 0;
      },
    });
    await activitiesNoResolver.executeExploreOrScout({
      run: {
        exploreRunId: 'exp_bypass_1',
        workspaceId: 'ws_1',
        projectId: 'prj_1',
        targetUrl: TARGET_URL,
        surface: 'web',
        goal: 'Verify protected preview',
        mode: 'read-only',
        maxSteps: 4,
        timeoutMs: 180_000,
      },
      lease: { leaseId: 'local-chromium:exp_bypass_1', provider: 'local-chromium', poolId: 'prcheck' },
    });
    assert.equal(capturedNoResolverEnv.QAARMY_VERCEL_BYPASS_SECRET, undefined);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('live-substeps-reporter scrubs QAARMY_VERCEL_BYPASS_SECRET from step and explore events', () => {
  const env = { QAARMY_VERCEL_BYPASS_SECRET: VALID_SECRET };
  const emitted = [];
  const reporter = qaArmyLiveSubstepReporter({
    env,
    write: (line) => emitted.push(line),
  });

  reporter.onEvent({
    seq: 1,
    at: '2026-12-10T00:00:00.000Z',
    type: 'step',
    progress: {
      phase: 'event',
      api: 'agent.act',
      identity: { attemptId: 'att_1', attemptIndex: 1, stepId: 'stp_1', stepIndex: 1 },
      event: {
        kind: 'model',
        startedAt: '2026-12-10T00:00:00.000Z',
        durationMs: 100,
        status: 'passed',
        detail: `Sending bypass ${VALID_SECRET}`,
        reasoning: `Token ${VALID_SECRET} used in header`,
      },
    },
  });

  reporter.onEvent({
    seq: 2,
    at: '2026-12-10T00:00:01.000Z',
    type: 'explore',
    progress: {
      phase: 'step-finished',
      step: {
        index: 1,
        title: `Step with ${VALID_SECRET}`,
        instruction: 'Open page',
        status: 'passed',
        durationMs: 50,
        summary: `Observed ${VALID_SECRET}`,
      },
    },
  });

  const findingLine = formatLiveSubstepLine(
    {
      seq: 3,
      at: '2026-12-10T00:00:02.000Z',
      type: 'explore',
      progress: {
        phase: 'finding',
        finding: {
          id: 'f1',
          kind: 'issue',
          severity: 2,
          title: `Leaked ${VALID_SECRET}`,
        },
      },
    },
    env,
  );
  assert.ok(findingLine);
  emitted.push(findingLine);

  assert.equal(emitted.length, 3);
  const joined = emitted.join('\n');
  assert.doesNotMatch(joined, new RegExp(VALID_SECRET));
  assert.match(joined, /•••/);
});

test('e2e.config.ts accepts valid 32-char QAARMY_VERCEL_BYPASS_SECRET, configures headers + secrets, and rejects malformed values', () => {
  const configUrl = pathToFileURL(join(here, 'e2e/web/e2e.config.ts')).href;
  const inspectConfig = (envOverrides) => {
    const out = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import cfg from ${JSON.stringify(configUrl)};
         console.log(JSON.stringify({
           secrets: cfg.secrets ?? null,
           targetEngineName: cfg.targets[0]?.engine?.name ?? null,
         }));`,
      ],
      {
        cwd: join(here, 'e2e/web'),
        env: { ...process.env, ...envOverrides },
        encoding: 'utf8',
      },
    );
    return JSON.parse(out.trim());
  };

  // Valid bypass secret without user password
  const validOnly = inspectConfig({
    QAARMY_VERCEL_BYPASS_SECRET: VALID_SECRET,
    QAARMY_USER_PASSWORD: '',
    QAARMY_USER_OTP: '',
  });
  assert.equal(validOnly.targetEngineName, 'web');
  assert.deepEqual(validOnly.secrets, { 'qaarmy-vercel-bypass': VALID_SECRET });

  // Valid bypass secret alongside user password + OTP
  const withUser = inspectConfig({
    QAARMY_VERCEL_BYPASS_SECRET: VALID_SECRET,
    QAARMY_USER_PASSWORD: 'UserPass!123',
    QAARMY_USER_OTP: '123456',
  });
  assert.equal(withUser.targetEngineName, 'web');
  assert.deepEqual(withUser.secrets, {
    'qaarmy-user-password': 'UserPass!123',
    'qaarmy-user-otp': '123456',
    'qaarmy-vercel-bypass': VALID_SECRET,
  });

  // Malformed secret: rejected
  const malformed = inspectConfig({
    QAARMY_VERCEL_BYPASS_SECRET: 'not-32-chars!',
    QAARMY_USER_PASSWORD: '',
    QAARMY_USER_OTP: '',
  });
  assert.equal(malformed.targetEngineName, 'web');
  assert.equal(malformed.secrets, null);
});

test('PrCheckWorkerPorts keeps resolvePreviewHeaders optional', () => {
  const missing = missingPorts({
    store: /** @type {any} */ ({}),
    evidence: /** @type {any} */ ({}),
    admitPrCheckRun: async () => ({ refused: 'NOOP' }),
    resolvePrTarget: async (i) => ({ repo: i.repo, prNumber: i.prNumber, headSha: i.headSha, previewUrl: i.previewUrl, resolvedBy: 't' }),
    publishPrCheck: async () => ({ published: false, checkRunId: null, detail: 't' }),
    users: null,
  });
  assert.deepEqual(missing, []);
});
