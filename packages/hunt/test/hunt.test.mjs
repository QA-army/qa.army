// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseCli } from '../src/cli.mjs';
import { credentialName, renderConfig } from '../src/config.mjs';
import { exploreArgs, parseExploreRun } from '../src/explore.mjs';
import { roundBudget } from '../src/hunt.mjs';
import { mergeFindings, normalizePath } from '../src/merge.mjs';
import { assertModelCredentials, extractJson, modelSourceFor, parseModelSpec, providerOptionsFor } from '../src/models.mjs';
import { DEFAULT_PERSONAS, resolvePersonas } from '../src/personas.mjs';
import { buildPlannerPrompt, deterministicCharters, planCharters, validateCharters } from '../src/planner.mjs';
import { classifyReproRun, fallbackReproPlan, renderReproTest, validateReproPlan } from '../src/verify.mjs';

const entryPoints = [
  { path: '/eval/handbook/labels', directions: 'Choose Issues then Labels' },
  { path: '/user/settings/organization', directions: 'Open an organization, then Labels' },
];
const credentials = [{ name: 'eval', role: 'Owner' }, { name: 'alex', role: 'Contributor' }];

test('model specs name a provider and a model', () => {
  assert.deepEqual(parseModelSpec('openai/gpt-6.1-sol'), { provider: 'openai', modelId: 'gpt-6.1-sol' });
  assert.deepEqual(parseModelSpec('gateway/anthropic/claude-opus-5-5'), { provider: 'gateway', modelId: 'anthropic/claude-opus-5-5' });
  assert.throws(() => parseModelSpec('gpt-6.1-sol'), /provider/);
  assert.throws(() => parseModelSpec('mystery/x'), /provider/);
  assert.throws(() => parseModelSpec('openai/x y'), /unexpected/);
});

test('provider keys are required up front, and effort only reaches providers that take it', () => {
  assert.throws(() => assertModelCredentials('openai/gpt-6.1-sol', {}), /OPENAI_API_KEY/);
  assert.doesNotThrow(() => assertModelCredentials('openai/gpt-6.1-sol', { OPENAI_API_KEY: 'k' }));
  assert.doesNotThrow(() => assertModelCredentials('bedrock/us.anthropic.claude-sonnet-5-5', {}));
  assert.deepEqual(providerOptionsFor('openai/gpt-6.1-sol', 'medium'), { openai: { reasoningEffort: 'medium' } });
  assert.deepEqual(providerOptionsFor('gateway/openai/gpt-6.1-sol', 'high'), { openai: { reasoningEffort: 'high' } });
  assert.equal(providerOptionsFor('anthropic/claude-opus-5-5', 'medium'), undefined);
  assert.throws(() => providerOptionsFor('openai/gpt-6.1-sol', 'extreme'), /effort/);
  assert.match(modelSourceFor('anthropic/claude-opus-5-5').imports, /@ai-sdk\/anthropic/);
});

test('JSON comes out of fenced and bare replies', () => {
  assert.deepEqual(extractJson('Here:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('{"charters":[]} trailing'), { charters: [] });
  assert.throws(() => extractJson('no json'), /no JSON/);
});

test('the generated config holds credentials by environment variable, never a password', () => {
  const source = renderConfig({
    targetUrl: 'http://127.0.0.1:5503/',
    model: 'openai/gpt-6.1-sol',
    effort: 'medium',
    personas: DEFAULT_PERSONAS,
    accounts: [{ name: 'eval', username: 'eval', password: 'momentic-eval-1', role: 'Owner' }],
  });
  assert.doesNotMatch(source, /momentic-eval-1/);
  assert.match(source, /process\.env\.QAARMY_HUNT_PASSWORD_0/);
  assert.match(source, /"skeptic": \{ \.\.\.persona/);
  assert.match(source, /reasoningEffort/);
  assert.match(source, /url: "http:\/\/127\.0\.0\.1:5503\/"/);
  assert.throws(
    () => renderConfig({ targetUrl: 'http://x.test/', model: 'openai/m', personas: DEFAULT_PERSONAS, accounts: [{ name: 'a', username: 'a', password: 'short' }] }),
    /6 or more/,
  );
  assert.throws(() => renderConfig({ targetUrl: 'ftp://x.test/', model: 'openai/m', personas: DEFAULT_PERSONAS, accounts: [] }), /http/);
});

test('a custom persona list without default still gives e2e a default agent', () => {
  const personas = resolvePersonas([{ id: 'buyer', system: 'You are a buyer.' }]);
  const source = renderConfig({ targetUrl: 'http://x.test/', model: 'anthropic/m', personas, accounts: [] });
  assert.match(source, /"default": \{ \.\.\.persona, system: "You are a buyer\." \}/);
  assert.throws(() => resolvePersonas([{ id: 'Bad Id', system: 'x' }]), /lowercase/);
  assert.throws(() => resolvePersonas([{ id: 'a', system: 'x' }, { id: 'a', system: 'y' }]), /twice/);
  assert.equal(credentialName('Team Mate!', 0), 'team-mate');
  assert.equal(credentialName('***', 2), 'account-3');
});

test('the planner prompt shows coverage so later rounds aim elsewhere', () => {
  const prompt = buildPlannerPrompt({
    targetUrl: 'http://127.0.0.1:5503/',
    scope: 'Repository and organization labels',
    entryPoints,
    credentials,
    personas: DEFAULT_PERSONAS,
    count: 4,
    round: 2,
    history: {
      charters: [{ slug: 's', persona: 'skeptic', credential: 'eval', startRoute: '/eval/handbook/labels', charter: 'Check counts', source: 'model' }],
      findings: [{ title: 'Label count stale after delete', path: '/eval/handbook/labels' }],
    },
  });
  assert.match(prompt, /Round: 2/);
  assert.match(prompt, /Label count stale after delete/);
  assert.match(prompt, /exactly 4 charters/);
  assert.doesNotMatch(prompt, /password:/i);
});

test('model charters are validated and prefixed with credential and start route', () => {
  const charters = validateCharters(
    {
      charters: [
        { slug: 'Labels Counts', persona: 'skeptic', credential: 'eval', startRoute: '/eval/handbook/labels', charter: 'check every count' },
        { slug: 'x', persona: 'nobody', credential: 'ghost', startRoute: 'https://evil.test/', charter: 'Starting at /user/settings/organization, fuzz names' },
        { slug: 'empty', persona: 'fuzzer', charter: '' },
      ],
    },
    { personas: DEFAULT_PERSONAS, credentials, entryPoints, count: 5 },
  );
  assert.equal(charters.length, 2);
  assert.equal(charters[0].slug, 'labels-counts');
  assert.match(charters[0].charter, /^Sign in as credential eval\. Starting at \/eval\/handbook\/labels, check every count/);
  assert.equal(charters[1].persona, DEFAULT_PERSONAS[1].id);
  assert.equal(charters[1].credential, 'eval');
  assert.equal(charters[1].startRoute, '/user/settings/organization');
});

test('the deterministic plan spreads hunters and skips pairs already run', () => {
  const first = deterministicCharters({ scope: 'Labels', entryPoints, credentials, personas: DEFAULT_PERSONAS, count: 4 });
  assert.equal(first.length, 4);
  assert.equal(new Set(first.map((c) => c.persona)).size >= 2, true);
  const second = deterministicCharters({ scope: 'Labels', entryPoints, credentials, personas: DEFAULT_PERSONAS, count: 4, history: { charters: first } });
  const ran = new Set(first.map((c) => `${c.startRoute}|${c.persona}`));
  assert.equal(second.every((c) => !ran.has(`${c.startRoute}|${c.persona}`)), true);
  assert.equal(new Set([...first, ...second].map((c) => c.slug)).size, 8);
});

test('planCharters tops up a short or failed model answer', async () => {
  const usage = [];
  const ok = await planCharters(
    { targetUrl: 'http://x.test/', scope: 'Labels', entryPoints, credentials, personas: DEFAULT_PERSONAS, count: 3, round: 1 },
    {
      model: 'openai/m',
      generate: async () => ({ text: '{"charters":[{"slug":"a","persona":"state","credential":"alex","startRoute":"/eval/handbook/labels","charter":"rename and reload"}]}', usage: { inputTokens: 10, outputTokens: 5 } }),
      onUsage: (u) => usage.push(u),
    },
  );
  assert.equal(ok.length, 3);
  assert.equal(ok[0].source, 'model');
  assert.equal(ok[1].source, 'deterministic');
  assert.deepEqual(usage, [{ inputTokens: 10, outputTokens: 5 }]);
  const warnings = [];
  const failed = await planCharters(
    { targetUrl: 'http://x.test/', scope: 'Labels', entryPoints, credentials, personas: DEFAULT_PERSONAS, count: 2, round: 1, onWarning: (w) => warnings.push(w) },
    { model: 'openai/m', generate: async () => { throw new Error('rate limited'); } },
  );
  assert.equal(failed.length, 2);
  assert.match(warnings[0], /rate limited/);
});

test('explore arguments clamp budgets and pick the persona agent', () => {
  const args = exploreArgs({
    cliPath: '/e2e.js',
    configPath: '/h/e2e.hunt.config.ts',
    charter: { charter: 'Sign in as credential eval. Starting at /x, look', persona: 'fuzzer' },
    outputDir: '/h/explore/a',
    maxSteps: 500,
    timeoutMs: 10,
  });
  assert.deepEqual(args.slice(0, 3), ['/e2e.js', 'explore', 'Sign in as credential eval. Starting at /x, look']);
  assert.equal(args[args.indexOf('--agent') + 1], 'fuzzer');
  assert.equal(args[args.indexOf('--max-steps') + 1], '100');
  assert.equal(args[args.indexOf('--timeout') + 1], '180000');
});

test('explore reports give findings, ending and cost', () => {
  const raw = JSON.stringify({
    run: {
      usage: { estimatedCostUsd: 1.25, modelTokens: 9000 },
      explore: { goal: 'g', ended: 'time', steps: [], findings: [{ id: 'f1', title: 'Broken', kind: 'issue', severity: 3, expected: 'e', actual: 'a', reproduction: ['x'] }] },
    },
  });
  const run = parseExploreRun(raw);
  assert.equal(run.ended, 'time');
  assert.equal(run.findings.length, 1);
  assert.equal(run.costUsd, 1.25);
  assert.equal(parseExploreRun('{"run":{}}'), null);
  assert.equal(parseExploreRun('not json'), null);
});

test('findings on one page with the same defect merge; others stay apart', () => {
  assert.equal(normalizePath('http://127.0.0.1:5503/eval/handbook/issues/12/?tab=1', 'http://127.0.0.1:5503/'), '/eval/handbook/issues/:id');
  const merged = mergeFindings(
    [
      { title: 'Label count does not update after deleting a label', path: '/eval/h/labels', severity: 3, kind: 'issue', reproduction: ['a'], charter: 'c1' },
      { title: 'Label count not updated after label is deleted', path: '/eval/h/labels/', severity: 3, kind: 'issue', reproduction: ['a', 'b'], charter: 'c2' },
      { title: 'Color picker accepts invalid hex', path: '/eval/h/labels', severity: 1, kind: 'warning', reproduction: ['x'], charter: 'c3' },
      { title: 'Label count does not update after deleting a label', path: '/org/settings/labels', severity: 5, kind: 'issue', reproduction: [], charter: 'c4' },
    ],
    { targetUrl: 'http://127.0.0.1:5503/' },
  );
  assert.equal(merged.length, 3);
  assert.equal(merged[0].severity, 5);
  const counted = merged.find((c) => c.normalizedPath === '/eval/h/labels' && c.kind === 'issue');
  assert.deepEqual(counted.charters, ['c1', 'c2']);
  assert.deepEqual(counted.reproduction, ['a', 'b']);
  const again = mergeFindings([{ title: 'Label count does not update after deleting a label', path: '/eval/h/labels', severity: 3, reproduction: [], charter: 'c9' }], {
    existing: merged.map((c) => (c.id === counted.id ? { ...c, status: 'confirmed' } : c)),
  });
  assert.equal(again.length, 3);
  assert.equal(again.find((c) => c.id === counted.id).status, 'confirmed');
});

test('round budgets leave time to verify and stop when none is left', () => {
  const first = roundBudget({ remainingMs: 3_600_000, totalMs: 3_600_000, round: 1, concurrency: 4, verifyReserveMs: 360_000 });
  assert.deepEqual(first, { charterMs: 600_000, maxSteps: 10, charters: 8 });
  const late = roundBudget({ remainingMs: 700_000, totalMs: 3_600_000, round: 3, concurrency: 4, verifyReserveMs: 360_000 });
  assert.equal(late.charters, 4);
  assert.equal(late.charterMs, 340_000);
  assert.equal(roundBudget({ remainingMs: 400_000, totalMs: 3_600_000, round: 4, concurrency: 4, verifyReserveMs: 360_000 }), null);
});

test('repro tests sign in, arrange, trigger and close with the expected behavior', () => {
  const candidate = {
    id: 'fnd_1',
    title: 'Label count stale after delete',
    path: '/eval/h/labels',
    expected: 'The open label count drops by one',
    actual: 'The count stays the same',
    reproduction: ['Sign in as eval', 'Open labels', 'Delete the "bug" label'],
    credential: 'eval',
  };
  const fallback = fallbackReproPlan(candidate);
  assert.deepEqual(fallback.arrange, ['Open labels']);
  assert.equal(fallback.trigger, 'Delete the "bug" label');
  const source = renderReproTest(candidate, fallback);
  assert.match(source, /credentials\.user\("eval"\)/);
  assert.match(source, /tags: \['bugbash'\]/);
  assert.match(source, /agent\.assert\("The open label count drops by one"\)/);
  assert.doesNotMatch(source, /Sign in as eval/);
  const injected = renderReproTest({ ...candidate, credential: null }, { ...fallback, trigger: '"); process.exit(1); ("' });
  assert.match(injected, /agent\.act\("\\"\); process\.exit\(1\); \(\\""\)/);
  assert.equal(validateReproPlan({ trigger: '', assert: 'x' }, candidate), null);
  const plan = validateReproPlan({ startRoute: '//evil', arrange: ['Log in as eval', 'Open labels'], ready: 'Labels list shows', trigger: 'Delete it', assert: 'Count drops' }, candidate);
  assert.equal(plan.startRoute, '/eval/h/labels');
  assert.deepEqual(plan.arrange, ['Open labels']);
});

test('only a failing closing assert confirms a bug', () => {
  const report = (status, code) =>
    JSON.stringify({ run: { usage: { estimatedCostUsd: 0.2 }, results: [{ kind: 'test', status, attempts: [{ status, ...(code ? { error: { code, message: 'm' } } : {}) }] }] } });
  assert.equal(classifyReproRun(report('failed', 'ASSERTION_FAILED')).verdict, 'confirmed');
  assert.equal(classifyReproRun(report('passed')).verdict, 'rejected');
  assert.equal(classifyReproRun(report('failed', 'STEP_TIMEOUT')).verdict, 'unverified');
  assert.equal(classifyReproRun(report('failed', 'ACTION_FAILED')).verdict, 'unverified');
  assert.equal(classifyReproRun(report('timed-out')).verdict, 'unverified');
  assert.equal(classifyReproRun('').verdict, 'unverified');
  const onStep = (api) =>
    JSON.stringify({ run: { results: [{ kind: 'test', status: 'failed', attempts: [{ status: 'failed', error: { code: 'ASSERTION_FAILED' }, steps: [{ api: 'app.open', status: 'passed' }, { api, status: 'failed' }] }] }] } });
  assert.equal(classifyReproRun(onStep('agent.assert')).verdict, 'confirmed');
  assert.equal(classifyReproRun(onStep('expect')).verdict, 'unverified');
  assert.equal(classifyReproRun(report('failed', 'ASSERTION_FAILED')).costUsd, 0.2);
});

test('the CLI reads passwords from named environment variables only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hunt-cli-'));
  const input = join(dir, 'in.json');
  await writeFile(input, JSON.stringify({ scope: 'Labels', entryPoints, accounts: [{ name: 'alex', username: 'alex', passwordEnv: 'ALEX_PW' }] }));
  const options = await parseCli(
    ['--input', input, '--url', 'http://127.0.0.1:5503/', '--model', 'openai/gpt-6.1-sol', '--minutes', '30', '--account', 'eval:eval:EVAL_PW:Owner'],
    { EVAL_PW: 'momentic-eval-1' },
  );
  assert.equal(options.accounts[0].password, 'momentic-eval-1');
  assert.equal(options.accounts[0].role, 'Owner');
  assert.equal(options.entryPoints.length, 2);
  assert.equal(options.verify, true);
  assert.equal(options.maxUsd, undefined);
  const capped = await parseCli(['--input', input, '--url', 'http://x/', '--model', 'openai/m', '--minutes', '10', '--max-usd', '9.5'], { ALEX_PW: 'momentic-1' });
  assert.equal(capped.maxUsd, 9.5);
  await assert.rejects(parseCli(['--input', input, '--url', 'http://x/', '--model', 'openai/m', '--minutes', '10'], {}), /ALEX_PW is not set/);
  await assert.rejects(parseCli(['--url', 'http://x/', '--scope', 's', '--entry', 'no-slash', '--model', 'openai/m', '--minutes', '10'], {}), /starting with \//);
  assert.deepEqual(await parseCli(['--help']), { help: true });
});
