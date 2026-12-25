// SPDX-License-Identifier: AGPL-3.0-only
// A self-hosted bug hunt, in rounds, under one time budget:
//   plan charters -> fan out e2e explore (QA.army personas) -> merge findings -> verify each new
//   candidate with a failing repro test -> plan the next round toward what no charter reached.
// The report is rewritten after every change, so a hunt cut off at its limit keeps every bug
// confirmed so far. Only confirmed bugs are reported as bugs.
import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CDP_ENDPOINT_ENV, credentialEnv, credentialName, writeConfig } from './config.mjs';
import { runCharter } from './explore.mjs';
import { mergeFindings } from './merge.mjs';
import { assertModelCredentials, parseModelSpec } from './models.mjs';
import { resolvePersonas } from './personas.mjs';
import { planCharters } from './planner.mjs';
import { mapLimit } from './process.mjs';
import { assertE2eWebInstalled, e2eCliPath, e2eWebRoot } from './resolve.mjs';
import { verifyCandidate } from './verify.mjs';

export const REPORT_FILE = 'hunt-report.json';
const MIN_CHARTER_MS = 180_000;
const MAX_CHARTER_MS = 900_000;

/**
 * Splits the remaining time into a round: how long each charter explores and how many waves of
 * charters run, so a round leaves time to verify what it finds. Pure, for tests.
 */
export function roundBudget({ remainingMs, totalMs, round, concurrency, verifyReserveMs }) {
  const usable = remainingMs - verifyReserveMs;
  if (usable < MIN_CHARTER_MS) return null;
  // The first round ends by about a third of the time (e2e bug-bash guide); later rounds use up to half of what is left.
  const roundMs = Math.min(usable, round === 1 ? Math.max(totalMs / 3, MIN_CHARTER_MS) : Math.max(remainingMs / 2, MIN_CHARTER_MS));
  const waves = roundMs >= 2 * 600_000 ? 2 : 1;
  const charterMs = Math.min(MAX_CHARTER_MS, Math.max(MIN_CHARTER_MS, Math.floor(roundMs / waves)));
  // About one exploration step a minute.
  const maxSteps = Math.max(4, Math.min(30, Math.round(charterMs / 60_000)));
  return { charterMs, maxSteps, charters: concurrency * waves };
}

/**
 * @param {{
 *   targetUrl: string, scope: string,
 *   entryPoints: { path: string, directions?: string }[],
 *   accounts?: { name: string, username: string, password: string, role?: string }[],
 *   model: string, effort?: string, plannerModel?: string,
 *   minutes: number, concurrency?: number, maxRounds?: number, verify?: boolean, maxVerifyPerRound?: number,
 *   personas?: any[], context?: string, outDir?: string, huntId?: string, cdpEndpoint?: string, video?: boolean, maxUsd?: number, jobEstimateUsd?: number,
 *   signal?: AbortSignal, log?: (line: string) => void, env?: NodeJS.ProcessEnv,
 * }} options
 */
export async function runHunt(options) {
  const env = options.env ?? process.env;
  const log = options.log ?? (() => {});
  const started = Date.now();
  const totalMs = Math.round(options.minutes * 60_000);
  if (!(totalMs >= 8 * 60_000) || totalMs > 24 * 3_600_000) throw new Error('--minutes must be between 8 and 1440: a round needs 3 minutes to explore and 3 to verify');
  const deadline = started + totalMs;
  parseModelSpec(options.model);
  assertModelCredentials(options.model, env);
  const plannerModel = options.plannerModel ?? options.model;
  if (plannerModel !== options.model) assertModelCredentials(plannerModel, env);
  if (!options.entryPoints?.length) throw new Error('A hunt needs at least one entry point');
  const root = e2eWebRoot(env);
  assertE2eWebInstalled(root);
  const cliPath = e2eCliPath(root);
  const personas = resolvePersonas(options.personas);
  const accounts = (options.accounts ?? []).map((a, i) => ({ ...a, name: credentialName(a.name, i) }));
  const concurrency = Math.max(1, Math.min(8, Math.floor(options.concurrency ?? 4)));
  const verifyEnabled = options.verify !== false;
  const video = options.video !== false;
  // A spending cap on e2e's own cost estimates. A charter's cost is known only when it ends, so no
  // new charter or repro starts once the spend so far, plus what is running at the average so far,
  // would pass the cap.
  const maxUsd = options.maxUsd !== undefined && options.maxUsd !== null ? Number(options.maxUsd) : null;
  if (maxUsd !== null && !(maxUsd > 0)) throw new Error('--max-usd must be more than 0');
  const huntId = options.huntId ?? `hunt_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  // The hunt directory sits under the e2e Web project so the generated config resolves its packages.
  const huntDir = resolve(join(root, '.e2e', 'hunts', huntId));
  const outDir = resolve(options.outDir ?? huntDir);
  await mkdir(huntDir, { recursive: true });
  await mkdir(outDir, { recursive: true });
  const configPath = await writeConfig(huntDir, {
    targetUrl: options.targetUrl,
    model: options.model,
    effort: options.effort,
    personas,
    accounts,
    context: options.context,
  });
  const childEnv = {
    ...env,
    ...credentialEnv(accounts),
    ...(options.cdpEndpoint ? { [CDP_ENDPOINT_ENV]: options.cdpEndpoint } : {}),
    E2E_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
  };

  const report = {
    schemaVersion: 'qa-army-hunt.v1',
    huntId,
    status: 'running',
    targetUrl: options.targetUrl,
    scope: options.scope,
    model: options.model,
    plannerModel,
    effort: options.effort ?? null,
    budgetMinutes: options.minutes,
    concurrency,
    personas: personas.map((p) => ({ id: p.id, name: p.name })),
    startedAt: new Date(started).toISOString(),
    finishedAt: null,
    rounds: [],
    confirmed: [],
    rejected: [],
    unverified: [],
    candidates: [],
    cost: { exploreUsd: 0, verifyUsd: 0, plannerInputTokens: 0, plannerOutputTokens: 0, capUsd: maxUsd, capReached: false },
    huntDir,
  };
  let candidates = [];
  const usedSlugs = new Set();
  const allCharters = [];
  let brokenRounds = 0;
  const onUsage = (usage) => {
    report.cost.plannerInputTokens += usage.inputTokens;
    report.cost.plannerOutputTokens += usage.outputTokens;
  };
  const save = async () => {
    report.candidates = candidates;
    report.confirmed = candidates.filter((c) => c.status === 'confirmed');
    report.rejected = candidates.filter((c) => c.status === 'rejected');
    report.unverified = candidates.filter((c) => c.status === 'unverified' || c.status === 'candidate');
    const tmp = join(outDir, `${REPORT_FILE}.tmp`);
    await writeFile(tmp, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    await rename(tmp, join(outDir, REPORT_FILE));
  };
  await save();

  const signal = options.signal;
  const remaining = () => deadline - Date.now();
  const spend = { done: 0, finished: 0, running: 0 };
  // Before any job has finished, a job is assumed to cost what one 10-minute charter usually does.
  const average = () => (spend.finished > 0 ? spend.done / spend.finished : options.jobEstimateUsd ?? 2);
  /** False once starting one more paid job could pass the cap. */
  const canSpend = () => {
    if (maxUsd === null) return true;
    const projected = report.cost.exploreUsd + report.cost.verifyUsd + (spend.running + 1) * average();
    if (projected <= maxUsd) return true;
    if (!report.cost.capReached) log(`spending cap of $${maxUsd} reached; starting no more paid work`);
    report.cost.capReached = true;
    return false;
  };
  const track = async (job) => {
    spend.running++;
    try {
      const result = await job();
      spend.done += result.costUsd ?? 0;
      spend.finished++;
      return result;
    } finally {
      spend.running--;
    }
  };
  // Leave time to verify a round's findings: one repro wave, plus a minute to write the report.
  const repro = Math.min(300_000, Math.max(120_000, Math.floor(totalMs / 12)));
  const verifyReserveMs = verifyEnabled ? repro + 60_000 : 60_000;
  const maxRounds = options.maxRounds ?? 20;

  try {
    for (let round = 1; round <= maxRounds && !signal?.aborted; round++) {
      const budget = roundBudget({ remainingMs: remaining(), totalMs, round, concurrency, verifyReserveMs });
      if (!budget || !canSpend()) break;
      const charters = await planCharters(
        {
          targetUrl: options.targetUrl,
          scope: options.scope,
          entryPoints: options.entryPoints,
          credentials: accounts.map((a) => ({ name: a.name, role: a.role })),
          personas,
          count: budget.charters,
          round,
          history: { charters: allCharters, findings: candidates.map((c) => ({ title: c.title, path: c.path })) },
          usedSlugs,
          onWarning: log,
        },
        { root, model: plannerModel, effort: options.effort, onUsage },
      );
      allCharters.push(...charters);
      const roundRecord = { round, startedAt: new Date().toISOString(), charterMs: budget.charterMs, maxSteps: budget.maxSteps, charters: [] };
      report.rounds.push(roundRecord);
      log(`round ${round}: ${charters.length} charters, ${Math.round(budget.charterMs / 60_000)} min each`);
      await save();

      const known = new Set(candidates.map((c) => c.id));
      const results = await mapLimit(charters, concurrency, async (charter) => {
        if (!canSpend()) return { charter, findings: [], error: null, failure: null, ended: 'skipped', durationMs: 0, costUsd: 0, skipped: true };
        const timeoutMs = Math.min(budget.charterMs, Math.max(MIN_CHARTER_MS, remaining() - verifyReserveMs));
        const result = await track(() => runCharter({ cliPath, configPath, huntDir, charter, maxSteps: budget.maxSteps, timeoutMs, env: childEnv, signal, video }));
        report.cost.exploreUsd += result.costUsd;
        roundRecord.charters.push({
          ...charter,
          ended: result.ended,
          error: result.error ?? result.failure,
          findings: result.findings.length,
          costUsd: result.costUsd,
          durationMs: result.durationMs,
        });
        candidates = mergeFindings(result.findings, { targetUrl: options.targetUrl, existing: candidates });
        log(`charter ${charter.slug}: ${result.findings.length} findings${result.error ? ` (${result.error})` : ''}`);
        await save();
        return result;
      });
      // A round whose every charter aborted on an error without a finding is a setup problem (a
      // model key, a browser, the app), not an empty app. Two such rounds in a row end the hunt.
      const ran = results.filter((r) => !r.skipped);
      const brokenRound = ran.length > 0 && ran.every((r) => r.findings.length === 0 && Boolean(r.error || (r.failure && r.ended === 'aborted')));
      brokenRounds = brokenRound ? brokenRounds + 1 : 0;
      if (brokenRounds >= 2) {
        const reason = ran.map((r) => r.error ?? r.failure).find(Boolean) ?? 'every exploration aborted at once';
        throw new Error(`Two rounds in a row failed before exploring anything: ${reason}`);
      }

      if (verifyEnabled && !signal?.aborted) {
        const fresh = candidates.filter((c) => c.status === 'candidate' && !known.has(c.id));
        const queue = fresh.slice(0, options.maxVerifyPerRound ?? 40);
        await mapLimit(queue, concurrency, async (candidate) => {
          if (signal?.aborted || remaining() < 90_000 || !canSpend()) return;
          const verdict = await track(() => verifyCandidate({
            cliPath,
            configPath,
            huntDir,
            candidate,
            env: childEnv,
            model: options.model,
            effort: options.effort,
            root,
            timeoutMs: Math.min(repro, Math.max(60_000, remaining() - 60_000)),
            signal,
            onUsage,
            video,
          }));
          report.cost.verifyUsd += verdict.costUsd;
          Object.assign(candidate, {
            status: verdict.verdict,
            reproTest: verdict.reproTest,
            reproCode: verdict.code,
            reproMessage: verdict.message,
            reproPlan: verdict.plan,
          });
          log(`verify ${candidate.id}: ${verdict.verdict}${verdict.code ? ` (${verdict.code})` : ''}`);
          await save();
        });
      }
      roundRecord.finishedAt = new Date().toISOString();
      await save();
    }
    report.status = signal?.aborted ? 'cancelled' : 'completed';
  } catch (error) {
    report.status = 'failed';
    report.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    report.finishedAt = new Date().toISOString();
    await save();
  }
  return report;
}
