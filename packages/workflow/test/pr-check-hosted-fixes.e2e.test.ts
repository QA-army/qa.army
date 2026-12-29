// SPDX-License-Identifier: MIT
// What a PR check must hold on to: the verdict of an assertion whose title is redacted, every finding of an
// exploration, a final result when something fails, the histories of the runner it replaces, and every step a
// person has to repeat. Needs the temporal CLI.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ApplicationFailure } from '@temporalio/common';
import proto from '@temporalio/proto';
import { Worker } from '@temporalio/worker';
import { previewBuild } from '../src/devices/local-chromium/farm.ts';
import { compileExploreTests } from '../src/runs/e2e/compile-explore-tests.ts';
import { E2eDeviceEngine } from '../src/runs/e2e/device-engine.ts';
import type { RunJob } from '../src/runs/engine.ts';
import { readStoredSteps, STEPS_FILE } from '../src/runs/steps.ts';
import type { ObservedExploreStep } from '../src/temporal/discovery-run.ts';
import { createPrCheckActivities } from '../src/temporal/pr-check-activities.ts';
import { finding, startHarness, WORKFLOWS_PATH } from './support/pr-check-harness.ts';
import { WatchedEvidence, webJob } from './properties/support/session.ts';

type Row = { api?: string; kind?: string; label: string; status?: string };
type TestStep = RunJob['steps'][number];

const EMAIL = 'buyer@example.com';
const act = (label: string): Row => ({ api: 'agent.act', label });
const check = (label: string, status = 'passed'): Row => ({ api: 'agent.assert', label, status });

/** One Run through the real engine and evidence store, with e2e's report scripted, as the PR check reads it back. */
async function runAndRead(steps: TestStep[], rows: Row[], setup: TestStep[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'qa-pr-check-'));
  try {
    mkdirSync(join(dir, 'e2e/mobile/tests/workspace'), { recursive: true });
    writeFileSync(join(dir, 'e2e/mobile/tests/workspace/plain-language.e2e.ts'), '');
    const evidence = new WatchedEvidence();
    const job = webJob({ steps, ...(setup.length ? { setup } : {}) });
    const engine = new E2eDeviceEngine({
      e2eRoot: dir, workDir: join(dir, 'work'), evidence, needsUser: true,
      user: (() => ({ email: EMAIL, password: 'correct-horse' })) as never,
      build: async () => previewBuild(job),
      farm: { name: 'f', preflight: async () => {}, collect: async () => {}, sweep: async () => {}, scrubEnv: (e: object) => ({ ...e }), prepare: async () => ({ sessionId: 's', target: 'web-chromium', device: { provider: 'local', name: 'c', os: 'linux', kind: 'virtual' }, appRef: job.targetUrl!, env: {}, release: async () => {} }) } as never,
      doctor: async () => ({ exit: 0, stdout: JSON.stringify({ schemaVersion: 'doctor-1', checks: [{ id: 'model', status: 'pass' }] }) }),
      spawn: async (_command, _args, o) => {
        const failed = rows.some((r) => r.status === 'failed');
        const startedAt = '2026-12-28T00:00:00.000Z';
        const report = { schemaVersion: 'report-1', run: { id: 'r', status: failed ? 'failed' : 'passed', exitCode: failed ? 1 : 0, errors: [], results: [{
          testId: 'plain-language', kind: 'test', selected: true, titlePath: ['t'], file: 'tests/workspace/plain-language.e2e.ts', status: failed ? 'failed' : 'passed',
          attempts: [{ index: 0, status: failed ? 'failed' : 'passed', startedAt, durationMs: 10, artifacts: [], ...(failed ? { error: { category: 'test', code: 'ASSERTION_FAILED', message: 'It does not', retryable: false } } : {}),
            steps: rows.map((r, index) => ({ id: `s${index}`, index, kind: 'agent', status: 'passed', startedAt, durationMs: 1, artifacts: [], ...(r.status === 'failed' ? { error: { category: 'test', code: 'ASSERTION_FAILED', message: 'It does not', retryable: false } } : {}), ...r })) }],
        }] } };
        mkdirSync(o.env!.E2E_OUTPUT!, { recursive: true });
        writeFileSync(join(o.env!.E2E_OUTPUT!, 'report.json'), JSON.stringify(report));
        return failed ? 1 : 0;
      },
    });
    const { output } = await engine.execute(job, { attempt: 1, signal: new AbortController().signal, userRef: 'ref', record: async () => {}, onStepResult: async () => {} } as never);
    const run = { status: 'completed', input: { steps }, output, error: null, stepResults: null, statusStamp: null };
    const { readPrCheckRun } = createPrCheckActivities({ store: { getRun: async () => run } as never, evidence });
    const stored = readStoredSteps(await evidence.text(STEPS_FILE, job.runId))!;
    return { item: await readPrCheckRun({ teamId: job.teamId, runId: job.runId, testId: 'tst', childEnded: 'completed' }), stored, text: JSON.stringify(stored), evidence, job, readPrCheckRun };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('an assertion whose title is redacted keeps its verdict', async () => {
  const steps: TestStep[] = [
    { type: 'act', title: 'Open /callback?token=invited' },
    { type: 'assert', title: 'Not used', disabled: true },
    { type: 'assert', title: 'The page shows Token: active' },
    { type: 'act', title: `Enter ${EMAIL} in the search box` },
    { type: 'assert', title: `The profile shows ${EMAIL}` },
    { type: 'assert', title: 'The page shows Token: active' },
  ] as TestStep[];
  const rows = [
    { kind: 'app', label: '/callback?token=invited' },
    check('The page shows Token: active'),
    act(`Enter ${EMAIL} in the search box`),
    check(`The profile shows ${EMAIL}`),
    check('The page shows Token: active'),
  ];
  const { item, stored, text, evidence, job, readPrCheckRun } = await runAndRead(steps, rows);
  // The scripted browser makes a passed Run MOCKED.
  assert.equal(item.status, 'MOCKED', item.reason ?? '');
  assert.deepEqual(item.assertions?.map((a) => [a.position, a.status]), [[2, 'PASSED'], [4, 'PASSED'], [5, 'PASSED']]);
  assert.deepEqual(stored.steps.map((s) => s.testStep), [0, 2, 3, 4, 5]);
  assert.doesNotMatch(text, /buyer@example\.com|token=invited/, 'the stored steps stay redacted');
  for (const s of stored.steps) assert.doesNotMatch(`${s.title} ${s.summary}`, /Token: active/);

  // Steps kept before a row named its Test step are still read by title.
  const old = { ...stored, steps: stored.steps.map(({ testStep: _, ...s }, i) => ({ ...s, title: rows[i]!.label })) };
  await evidence.put(job.teamId, job.runId, STEPS_FILE, new TextEncoder().encode(JSON.stringify(old)), { mediaType: 'application/json' });
  assert.equal((await readPrCheckRun({ teamId: job.teamId, runId: job.runId, testId: 'tst', childEnded: 'completed' })).status, 'MOCKED');
});

test('an assertion that was not evaluated is an ERROR, whatever else was redacted alike', async () => {
  const steps = [
    { type: 'assert', title: 'The page shows Token: active' },
    { type: 'assert', title: 'The page shows Token: expired' },
  ] as TestStep[];
  const missing = await runAndRead(steps, [check('The page shows Token: active')]);
  assert.equal(missing.item.status, 'ERROR');
  assert.match(missing.item.reason ?? '', /^ASSERTION_UNEVALUATED: .*expired/);
  assert.deepEqual(missing.item.assertions?.map((a) => a.status), ['PASSED', 'NOT_RUN']);

  // A Project setup check with the same words is not the Test's.
  const own = await runAndRead([steps[0]!], [check('The page shows Token: active')], [steps[0]!]);
  assert.equal(own.item.status, 'ERROR');

  const failed = await runAndRead(steps, [check('The page shows Token: active'), check('The page shows Token: expired', 'failed')]);
  assert.deepEqual(failed.item.assertions?.map((a) => a.status), ['PASSED', 'FAILED']);
});

const seen = (instruction: string, fromUrl: string, observedUrl: string, summary?: string): ObservedExploreStep =>
  ({ title: instruction, instruction, status: 'PASSED', fromUrl, observedUrl, changed: true, ...(summary ? { summary } : {}) }) as ObservedExploreStep;

test('a Test keeps every repeated action, and its check names what the last one did', () => {
  const cart = 'https://acme.example.test/cart';
  const { tests, confirmedReproCandidates } = compileExploreTests({
    targetUrl: 'https://acme.example.test/',
    result: {
      ended: 'finished', summary: 'Explored the cart', stepsCompleted: 4, screensPlaced: 1, newScreens: 1,
      observedSteps: [
        seen('Open /cart', 'https://acme.example.test/', cart),
        seen('Click Add one', cart, cart),
        seen('Click Add one', cart, cart),
      ],
      findings: [{ ...finding('f1', 1, 'The second click empties the cart'), path: '/cart', reproduction: ['Open /cart', 'Open /cart on the current origin', 'Click Add one', 'Click Add one'] }],
    },
  });
  const acts = (steps: readonly { type: string; instruction: string }[]) => steps.filter((s) => s.type === 'act').map((s) => s.instruction);
  assert.deepEqual(acts(tests[0]!.steps), ['Open /cart', 'Click Add one', 'Click Add one']);
  assert.match(tests[0]!.steps.find((s) => s.type === 'assert')!.instruction, /\/cart.*"Click Add one"/);
  assert.deepEqual(acts(confirmedReproCandidates[0]!.steps), ['Navigate to /cart', 'Click Add one', 'Click Add one']);
});

test('histories of the runner this one replaces still replay', async () => {
  const dir = fileURLToPath(new URL('./histories/runner-13cfe86', import.meta.url));
  const files = (await readdir(dir)).filter((f) => f.endsWith('-history.json'));
  assert.equal(files.length, 3);
  for (const file of files) await Worker.runReplayHistory({ workflowsPath: WORKFLOWS_PATH }, proto.temporal.api.history.v1.History.fromObject(JSON.parse(await readFile(join(dir, file), 'utf8'))));
});

test('a PR check with several findings, or a failure, on real Temporal', { timeout: 300_000 }, async (t) => {
  const harness = await startHarness();
  const goal = (id: string, words: string) => ({ id, goal: words, acceptanceCriteria: ['The order is placed'] });
  const replays = async (workflowId: string) => Worker.runReplayHistory({ workflowsPath: WORKFLOWS_PATH }, await harness.client.getHandle(workflowId).fetchHistory());
  const reset = () => {
    for (const key of Object.keys(harness.script)) delete harness.script[key as keyof typeof harness.script];
    harness.published.length = 0;
    harness.confirmed.length = 0;
  };
  // Losing a session takes the two minutes that a step waits for its worker, so it runs beside the checks.
  const lost = harness.loseSession('run_session_closed');
  lost.catch(() => {});
  try {
    await t.test('two findings with one title, saved as one Test each, are both replayed', async () => {
      reset();
      harness.script.findings = { Checkout: [finding('f1', 1, 'Pay does nothing'), finding('f2', 1, 'Pay does nothing')] };
      const summary = await harness.check('prv_two', { exploreGoals: [goal('g1', 'Checkout works')] });
      assert.deepEqual(harness.confirmed, ['f1', 'f2']);
      const repro = (await harness.children('prcheck/prv_two/1')).filter((id) => id.includes('finding-'));
      assert.deepEqual(repro.map((id) => id.split('/').at(-1)), ['finding-f1', 'finding-f2']);
      assert.equal(summary.phase, 'TERMINAL');
      await replays('prcheck/prv_two/1');
    });

    await t.test('a platform that saves two findings as one Test costs that item its verdict, not the check', async () => {
      reset();
      harness.script.findings = { Checkout: [finding('f1', 1, 'Pay does nothing')], Basket: [finding('f1', 1, 'Pay does nothing')] };
      harness.script.reproTestId = () => 'tst_shared';
      harness.script.runStatus = (testId) => (testId === 'tst_shared' ? 'FAILED' : 'PASSED');
      const summary = await harness.check('prv_shared', { exploreGoals: [goal('g1', 'Checkout works'), goal('g2', 'Basket works')] });
      assert.deepEqual(summary.items.map((i) => i.status).sort(), ['ERROR', 'FAILED']);
      assert.match(summary.items.find((i) => i.status === 'ERROR')!.reason!, /EXPLORE_REPRO_SHARED/);
      assert.equal(harness.published.at(-1)!.phase, 'TERMINAL');
      await replays('prcheck/prv_shared/1');
    });

    await t.test('a child that cannot start is an ERROR item', async () => {
      reset();
      const same = { testId: 'tst_a', revision: '1', coverage: 'regression' as const };
      const summary = await harness.check('prv_start', { tests: [same, same, { ...same, testId: 'tst_b' }] });
      assert.deepEqual(summary.items.map((i) => i.status), ['PASSED', 'ERROR', 'PASSED']);
      assert.match(summary.items[1]!.reason!, /^CHILD_START_FAILED/);
      assert.notEqual(summary.conclusion, 'success');
      await replays('prcheck/prv_start/1');
    });

    for (const [name, break_] of [
      ['its target', () => { harness.script.resolveTarget = () => { throw ApplicationFailure.nonRetryable('The preview is gone', 'X'); }; }],
      ['a Run', () => { harness.script.admit = (id) => { if (id === 'tst_b') throw ApplicationFailure.nonRetryable('The store is gone', 'X'); }; }],
    ] as const) {
      await t.test(`a check that fails on ${name} still publishes its final result`, async () => {
        reset();
        break_();
        const id = `prv_${name.replace(/\W/g, '')}`;
        await assert.rejects(harness.check(id, { tests: ['tst_a', 'tst_b'].map((testId) => ({ testId, revision: '1', coverage: 'regression' as const })) }));
        const last = harness.published.at(-1)!;
        assert.equal(last.phase, 'TERMINAL');
        assert.equal(last.aggregate, 'ERROR');
        assert.notEqual(last.conclusion, 'success');
        assert.ok(last.items.every((i) => i.ended));
        assert.match(last.items.at(-1)!.reason!, /^CHECK_FAILED: The (?:preview|store) is gone/);
        assert.equal(harness.published.filter((p) => p.phase === 'TERMINAL').length, 1);
      });
    }

    await t.test('a Run whose completed step changed data is not started over after its session is lost', async () => {
      await lost;
      assert.deepEqual(harness.stepsRun, ['s1:1']);
      await replays('run_session_closed');
    });
  } finally {
    await harness.close();
  }
});
