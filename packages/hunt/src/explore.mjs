// SPDX-License-Identifier: AGPL-3.0-only
// The fan-out: one `e2e explore` per charter, each with its persona's agent and its own output
// directory. The explorer's report.json carries the findings under run.explore and the run's
// estimated model cost under run.usage.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runLogged } from './process.mjs';

const MIN_TIMEOUT_MS = 180_000;
const MAX_TIMEOUT_MS = 7_200_000;

/** The CLI arguments for one charter. */
export function exploreArgs({ cliPath, configPath, charter, outputDir, maxSteps, timeoutMs, video = true }) {
  const steps = Math.min(Math.max(Math.round(maxSteps), 1), 100);
  const timeout = Math.min(Math.max(Math.round(timeoutMs), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
  return [
    cliPath,
    'explore',
    charter.charter,
    '--config',
    configPath,
    '--target',
    'web',
    '--agent',
    charter.persona,
    '--max-steps',
    String(steps),
    '--timeout',
    String(timeout),
    '--output',
    outputDir,
    '--reporter',
    'list',
    ...(video ? ['--video'] : []),
  ];
}

/**
 * Reads an explore report: its findings, how it ended, and its estimated cost.
 * @returns {{ ended: string | null, summary: string | null, findings: any[], costUsd: number, tokens: number } | null}
 */
export function parseExploreRun(raw) {
  if (!raw || !raw.trim()) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const run = parsed?.run;
  const explore = run?.explore;
  if (!explore) return null;
  const result = (run?.results ?? []).find((r) => r?.status === 'failed' || r?.status === 'timed-out');
  const attemptError = result?.attempts?.[result.attempts.length - 1]?.error;
  return {
    failure: attemptError?.code ? `${attemptError.code}: ${String(attemptError.message ?? '').slice(0, 300)}` : null,
    ended: typeof explore.ended === 'string' ? explore.ended : null,
    summary: typeof explore.summary === 'string' ? explore.summary : null,
    findings: Array.isArray(explore.findings) ? explore.findings : [],
    costUsd: Number(run?.usage?.estimatedCostUsd ?? 0) || 0,
    tokens: Number(run?.usage?.modelTokens ?? 0) || 0,
  };
}

/**
 * Runs one charter to its end and returns what it found. Never throws for a failed exploration:
 * a charter that wrote no report comes back with `error` set and no findings.
 */
export async function runCharter({ cliPath, configPath, huntDir, charter, maxSteps, timeoutMs, env, signal, video = true }) {
  const outputDir = join(huntDir, 'explore', charter.slug);
  await mkdir(outputDir, { recursive: true });
  const startedAt = Date.now();
  let exitCode = null;
  let error = null;
  try {
    const result = await runLogged({
      command: process.execPath,
      args: exploreArgs({ cliPath, configPath, charter, outputDir, maxSteps, timeoutMs, video }),
      cwd: huntDir,
      env,
      logFile: join(huntDir, 'explore', `${charter.slug}.log`),
      // e2e ends the exploration with its assessment at --timeout; this only reaps a hung process.
      hardTimeoutMs: timeoutMs + 180_000,
      signal,
    });
    exitCode = result.exitCode;
    if (result.killed) error = signal?.aborted ? 'cancelled' : 'hard timeout';
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const report = parseExploreRun(await readFile(join(outputDir, 'report.json'), 'utf8').catch(() => ''));
  if (!report && !error) error = `e2e explore wrote no report (exit ${exitCode})`;
  return {
    charter,
    outputDir,
    exitCode,
    error,
    durationMs: Date.now() - startedAt,
    ended: report?.ended ?? null,
    failure: report?.failure ?? null,
    summary: report?.summary ?? null,
    findings: (report?.findings ?? []).map((f) => ({ ...f, charter: charter.slug, credential: charter.credential, persona: charter.persona })),
    costUsd: report?.costUsd ?? 0,
    tokens: report?.tokens ?? 0,
  };
}
