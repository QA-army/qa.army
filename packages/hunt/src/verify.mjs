// SPDX-License-Identifier: AGPL-3.0-only
// Turn 2 of a hunt round: prove each candidate. A repro test signs in as the charter did, walks
// the arrange steps, waits for the starting state, does the one action that shows the defect and
// closes with an assert of the expected behavior, so it fails today and passes once the bug is
// fixed. A candidate is confirmed only when that closing assert fails (ASSERTION_FAILED). A passing
// repro rejects the finding; any other ending (a failed arrange wait, a timeout, a setup error)
// leaves it unverified, because the repro, not the app, may be wrong.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generateJson } from './models.mjs';
import { runLogged } from './process.mjs';

export const AUTHOR_SYSTEM = `You turn a bug report from an exploratory tester into a repro test plan for a browser agent.
Write plain-language steps a browser agent can follow, with no selectors: arrange steps that reach the state just before the defect, one sentence describing that starting state, the single trigger action that shows the defect, and one assertion of the CORRECT expected behavior, which fails while the bug exists and passes once it is fixed.
Assert only the defect. Do not assert counts or records that other tests could change. Never include sign-in steps: the test signs in before your steps. Never include passwords.
Answer with one JSON object and nothing else.`;

export function buildAuthorPrompt(candidate) {
  return [
    `Title: ${candidate.title}`,
    `Page: ${candidate.path}`,
    `Expected: ${candidate.expected}`,
    `Actual: ${candidate.actual}`,
    'Reproduction from the tester:',
    ...candidate.reproduction.map((s, i) => `${i + 1}. ${s}`),
    'Answer as {"startRoute":"/path","arrange":["..."],"ready":"...","trigger":"...","assert":"..."}.',
  ].join('\n');
}

const SIGN_IN_STEP = /^\s*(sign|log)\s*(in|on)\b|^\s*(enter|type|fill)\b.*\bpassword\b/i;

/** The plan without a model: the tester's own steps, the last one as the trigger. */
export function fallbackReproPlan(candidate) {
  const steps = candidate.reproduction.filter((s) => !SIGN_IN_STEP.test(s));
  const trigger = steps.length > 0 ? steps[steps.length - 1] : `Open ${candidate.path}`;
  return {
    startRoute: routeOf(candidate.path),
    arrange: steps.slice(0, -1),
    ready: null,
    trigger,
    assert: candidate.expected || `The defect "${candidate.title}" does not occur`,
    source: 'deterministic',
  };
}

export function validateReproPlan(raw, candidate) {
  const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const arrange = (Array.isArray(raw?.arrange) ? raw.arrange : []).map((s) => text(s, 500)).filter((s) => s && !SIGN_IN_STEP.test(s)).slice(0, 12);
  const trigger = text(raw?.trigger, 500);
  const assertion = text(raw?.assert, 1000);
  if (!trigger || !assertion) return null;
  const route = String(raw?.startRoute ?? '').trim();
  return {
    startRoute: route.startsWith('/') && !route.startsWith('//') && !/\s/.test(route) ? route : routeOf(candidate.path),
    arrange,
    ready: text(raw?.ready, 500) || null,
    trigger,
    assert: assertion,
    source: 'model',
  };
}

/** The repro test's TypeScript source. Every string goes through JSON.stringify. */
export function renderReproTest(candidate, plan) {
  const lines = [
    "import { test } from '@e2e-dev/web';",
    "import { credentials } from 'e2e';",
    '',
    `test(${JSON.stringify(`repro: ${candidate.title}`.slice(0, 180))}, { tags: ['bugbash'] }, async ({ app, agent }) => {`,
    `  await app.open(${JSON.stringify(plan.startRoute)});`,
  ];
  if (candidate.credential) {
    lines.push(
      `  const user = credentials.user(${JSON.stringify(candidate.credential)});`,
      "  await agent.act('sign in with the given credentials', { params: { username: user.username, password: user.password } });",
      `  await app.open(${JSON.stringify(plan.startRoute)});`,
    );
  }
  for (const step of plan.arrange) lines.push(`  await agent.act(${JSON.stringify(step)});`);
  if (plan.ready) lines.push(`  await agent.waitFor(${JSON.stringify(plan.ready)});`);
  lines.push(`  await agent.act(${JSON.stringify(plan.trigger)});`);
  lines.push(`  await agent.assert(${JSON.stringify(plan.assert)});`);
  lines.push('});', '');
  return lines.join('\n');
}

/**
 * Reads a repro run's report.json.
 * @returns {{ verdict: 'confirmed' | 'rejected' | 'unverified', code: string | null, message: string | null, costUsd: number }}
 */
export function classifyReproRun(raw) {
  let parsed = null;
  try {
    parsed = raw && raw.trim() ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  const run = parsed?.run;
  const costUsd = Number(run?.usage?.estimatedCostUsd ?? 0) || 0;
  const result = (run?.results ?? []).find((r) => r?.kind === 'test') ?? run?.results?.[0];
  if (!result) return { verdict: 'unverified', code: 'NO_RESULT', message: 'The repro run wrote no test result', costUsd };
  if (result.status === 'passed') return { verdict: 'rejected', code: null, message: 'The repro test passed: the defect did not reproduce', costUsd };
  const attempt = Array.isArray(result.attempts) ? result.attempts[result.attempts.length - 1] : undefined;
  const error = attempt?.error ?? attempt?.failure ?? null;
  const code = typeof error?.code === 'string' ? error.code : null;
  const message = typeof error?.message === 'string' ? error.message.slice(0, 1000) : null;
  // Only agent.assert throws ASSERTION_FAILED; a failed waitFor ends STEP_TIMEOUT and a failed act ACTION_FAILED.
  // When the report names the failing step, it must be the closing assert.
  const steps = Array.isArray(attempt?.steps) ? attempt.steps : [];
  const failedStep = [...steps].reverse().find((s) => s?.status === 'failed');
  const failedOnAssert = !failedStep?.api || failedStep.api === 'agent.assert';
  if (result.status === 'failed' && code === 'ASSERTION_FAILED' && failedOnAssert) return { verdict: 'confirmed', code, message, costUsd };
  return { verdict: 'unverified', code: code ?? result.status ?? null, message, costUsd };
}

/** Writes and runs one candidate's repro test, and returns the verdict. */
export async function verifyCandidate({ cliPath, configPath, huntDir, candidate, env, model, effort, root, generate, timeoutMs, signal, onUsage, video = true }) {
  let plan = null;
  if (model || generate) {
    try {
      const { value, usage } = await generateJson({ root, spec: model, effort, system: AUTHOR_SYSTEM, prompt: buildAuthorPrompt(candidate), generate });
      onUsage?.(usage);
      plan = validateReproPlan(value, candidate);
    } catch {
      plan = null;
    }
  }
  plan ??= fallbackReproPlan(candidate);
  const testRel = join('tests', 'bugbash', `${candidate.id}.e2e.ts`);
  await mkdir(join(huntDir, 'tests', 'bugbash'), { recursive: true });
  await writeFile(join(huntDir, testRel), renderReproTest(candidate, plan), 'utf8');
  const outputDir = join(huntDir, 'verify', candidate.id);
  await mkdir(outputDir, { recursive: true });
  let error = null;
  try {
    const result = await runLogged({
      command: process.execPath,
      args: [cliPath, 'run', testRel, '--config', configPath, '--target', 'web', '--output', outputDir, ...(video ? ['--video'] : [])],
      cwd: huntDir,
      env,
      logFile: join(huntDir, 'verify', `${candidate.id}.log`),
      hardTimeoutMs: timeoutMs + 120_000,
      signal,
    });
    if (result.killed) error = signal?.aborted ? 'cancelled' : 'hard timeout';
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const verdict = classifyReproRun(await readFile(join(outputDir, 'report.json'), 'utf8').catch(() => ''));
  return { ...verdict, ...(error && verdict.verdict !== 'confirmed' ? { message: error } : {}), reproTest: testRel, plan, outputDir };
}

function routeOf(path) {
  const text = String(path ?? '/').trim();
  if (text.startsWith('/') && !text.startsWith('//')) return text.split('#')[0] || '/';
  try {
    const url = new URL(text);
    return `${url.pathname}${url.search}` || '/';
  } catch {
    return '/';
  }
}
