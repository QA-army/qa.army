// Bounded `e2e explore` activity implementation for DiscoveryRunWorkflow (ADR-007).
// Runs `npx e2e explore` in Chromium via LocalChromiumFarm on the PR preview origin,
// parses `report.json` (`run.explore`), stores evidence, and sweeps child processes on release.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Context } from '@temporalio/activity';
import { pgidRecordingSpawn, WEB_TARGET, type LocalChromiumFarm } from '../../devices/local-chromium/farm.ts';
import type {
  DiscoveryActivities,
  DiscoveryExecutionResult,
  DiscoveryLeaseHandle,
  DiscoveryRunInput,
  ExploreFindingRecord,
  ObservedExploreStep,
} from '../../temporal/discovery-run.ts';
import { EngineError } from '../engine.ts';
import type { EvidenceStore } from '../evidence.ts';
import { AI_TRACE_FILE } from './evidence.ts';
import { DEFAULT_GRACE_MS, type SpawnRunner, spawnRunner } from './suite-engine.ts';

export interface ExploreEngineDeps {
  e2eRoot: string;
  workDir: string;
  evidence?: EvidenceStore;
  farm?: LocalChromiumFarm;
  env?: NodeJS.ProcessEnv;
  spawn?: SpawnRunner;
  graceMs?: number;
}

interface RawExploreReport {
  run?: {
    explore?: {
      goal?: string;
      ended?: 'finished' | 'skipped' | 'step-limit' | 'time' | 'stuck' | 'aborted';
      summary?: string;
      steps?: readonly {
        index: number;
        title: string;
        instruction: string;
        status: string;
        summary?: string;
      }[];
      findings?: readonly {
        id: string;
        kind: 'issue' | 'warning';
        severity: 1 | 2 | 3 | 4 | 5;
        title: string;
        expected: string;
        actual: string;
        reproduction: readonly string[];
        path?: string;
        artifactId?: string;
      }[];
    };
  };
}

export function resolveExploreStartUrl(targetUrl: string, startRoute?: string): string {
  const base = new URL(targetUrl);
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new EngineError('TARGET_URL_INVALID', 'Explore targetUrl must use http or https', { stage: 'dispatch' });
  }
  if (!startRoute) return base.href;
  const trimmed = startRoute.trim();
  if (!trimmed.startsWith('/')) {
    throw new EngineError('EXPLORE_ROUTE_INVALID', `startRoute must be relative to targetUrl (got ${trimmed})`, { stage: 'dispatch' });
  }
  const resolved = new URL(trimmed, base);
  if (resolved.origin !== base.origin) {
    throw new EngineError('EXPLORE_ROUTE_INVALID', 'startRoute must stay on the target origin', { stage: 'dispatch' });
  }
  return resolved.href;
}

export function parseExploreReport(raw: string): NonNullable<NonNullable<RawExploreReport['run']>['explore']> | null {
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as RawExploreReport;
    return parsed?.run?.explore ?? null;
  } catch {
    return null;
  }
}

export function toDiscoveryResult(
  explore: NonNullable<NonNullable<RawExploreReport['run']>['explore']>,
): DiscoveryExecutionResult {
  const findings: ExploreFindingRecord[] = (explore.findings ?? []).map((f) => ({
    id: f.id,
    kind: f.kind,
    severity: f.severity,
    title: f.title,
    expected: f.expected,
    actual: f.actual,
    reproduction: [...(f.reproduction ?? [])],
    ...(f.path ? { path: f.path } : {}),
    ...(f.artifactId ? { screenshotEvidenceId: f.artifactId } : {}),
  }));
  const observedSteps: ObservedExploreStep[] = (explore.steps ?? []).map((s) => ({
    title: s.title,
    instruction: s.instruction,
    status: s.status,
    ...(s.summary ? { summary: s.summary } : {}),
  }));
  const ended = explore.ended === 'skipped' || !explore.ended ? 'aborted' : explore.ended;
  return {
    ended,
    summary: explore.summary?.trim() || `Explored ${observedSteps.length} step(s)`,
    stepsCompleted: observedSteps.length,
    findings,
    screensPlaced: observedSteps.length,
    newScreens: 0,
    ...(observedSteps.length > 0 ? { observedSteps } : {}),
  };
}

export function createExploreActivities(deps: ExploreEngineDeps): DiscoveryActivities {
  const spawn = pgidRecordingSpawn(deps.spawn ?? spawnRunner);
  return {
    async acquireExploreSession(input: DiscoveryRunInput): Promise<DiscoveryLeaseHandle> {
      if (input.surface !== 'web') {
        throw new EngineError('PLATFORM_UNSUPPORTED', `Web explore lane cannot run surface ${input.surface}`, { stage: 'dispatch' });
      }
      resolveExploreStartUrl(input.targetUrl, input.startRoute);
      await deps.farm?.preflight();
      return { leaseId: `local-chromium:${input.exploreRunId}`, provider: 'local-chromium', poolId: 'prcheck' };
    },

    async executeExploreOrScout({ run }): Promise<DiscoveryExecutionResult> {
      const mobile = join(deps.e2eRoot, 'e2e/mobile');
      const startUrl = resolveExploreStartUrl(run.targetUrl, run.startRoute);
      const outDir = join(mobile, '.e2e', 'qaarmy', run.exploreRunId);
      const logDir = join(deps.workDir, run.exploreRunId, 'explore');
      await mkdir(outDir, { recursive: true });
      await mkdir(logDir, { recursive: true });

      const maxSteps = Math.min(Math.max(Math.round(run.maxSteps || 12), 1), 20);
      const timeoutMs = Math.min(Math.max(Math.round(run.timeoutMs || 180_000), 180_000), 600_000);
      const goal = `${run.goal}${run.personaPrompt ? `\n\nPersona: ${run.personaPrompt}` : ''}`.slice(0, 2000);

      let signal: AbortSignal = new AbortController().signal;
      let heartbeat: (line: string) => void = () => {};
      try {
        const ctx = Context.current();
        signal = ctx.cancellationSignal;
        heartbeat = (line: string) => ctx.heartbeat({ exploreRunId: run.exploreRunId, doing: line.slice(0, 200) });
      } catch {
        // Outside Temporal activity (unit test)
      }

      const baseEnv = deps.farm ? deps.farm.scrubEnv({ ...process.env, ...deps.env }) : { ...process.env, ...deps.env };
      const exit = await spawn(
        'npx',
        [
          'e2e',
          'explore',
          goal,
          '--target',
          WEB_TARGET,
          '--max-steps',
          String(maxSteps),
          '--timeout',
          String(timeoutMs),
          '--output',
          outDir,
          '--video',
          '--ai-trace',
        ],
        {
          cwd: mobile,
          env: {
            ...baseEnv,
            QAARMY_TARGET_URL: startUrl,
            E2E_OUTPUT: outDir,
            QAARMY_VIDEO: 'on',
            E2E_TELEMETRY_DISABLED: '1',
            DO_NOT_TRACK: '1',
          },
          signal,
          logFile: join(logDir, 'runner.log'),
          graceMs: deps.graceMs ?? DEFAULT_GRACE_MS,
          stallMs: 6 * 60_000,
          onLine: heartbeat,
        },
      );

      if (signal.aborted) throw new EngineError('CANCELLED', 'The explore run was cancelled', { stage: 'execute' });
      const rawReport = await readFile(join(outDir, 'report.json'), 'utf8').catch(() => '');
      const explore = parseExploreReport(rawReport);
      if (!explore) {
        throw new EngineError('E2E_NO_REPORT', `e2e explore wrote no report (exit ${exit})`, {
          stage: 'execute',
          retryable: exit !== 2,
        });
      }
      if (deps.evidence) {
        await deps.evidence.put(run.workspaceId, run.exploreRunId, 'report.json', Buffer.from(rawReport, 'utf8')).catch(() => {});
        const trace = await readFile(join(outDir, AI_TRACE_FILE)).catch(() => null);
        if (trace) await deps.evidence.put(run.workspaceId, run.exploreRunId, AI_TRACE_FILE, trace).catch(() => {});
      }
      return toDiscoveryResult(explore);
    },

    async persistDiscoveryArtifacts({ exploreRunId, workspaceId, projectId, result }): Promise<void> {
      if (!deps.evidence) return;
      const body = Buffer.from(JSON.stringify({ exploreRunId, workspaceId, projectId, ...result }, null, 2), 'utf8');
      await deps.evidence.put(workspaceId, exploreRunId, 'discovery-summary.json', body).catch(() => {});
    },

    async releaseExploreSession({ exploreRunId }): Promise<void> {
      await deps.farm?.sweep(exploreRunId);
    },
  };
}
