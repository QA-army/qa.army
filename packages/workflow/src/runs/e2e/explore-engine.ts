// Bounded `e2e explore` activity implementation for DiscoveryRunWorkflow (ADR-007).
// Runs `npx e2e explore` in Chromium via LocalChromiumFarm on the PR preview origin,
// streams live `#39`-compatible substeps over stderr (`@@QAARMY_SUBSTEP@@ `),
// parses `report.json` (`run.explore` + `run.results[].attempts[].steps`), stores evidence,
// and sweeps child processes on release.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Context } from '@temporalio/activity';
import type { DeviceFarm, FarmSession } from '../../devices/farm.ts';
import {
  pgidRecordingSpawn,
  previewBuild,
  resolveValidatedVercelBypassSecret,
  WEB_TARGET,
  type PreviewHeaderResolver,
} from '../../devices/local-chromium/farm.ts';
import type {
  DiscoveryActivities,
  DiscoveryExecutionResult,
  DiscoveryLeaseHandle,
  DiscoveryRunInput,
  ExploreFindingRecord,
  ExplorePrContext,
  ExploreReconSeed,
  ObservedExploreStep,
} from '../../temporal/discovery-run.ts';
import { EngineError } from '../engine.ts';
import type { EvidenceStore } from '../evidence.ts';
import { AI_TRACE_FILE } from './evidence.ts';
import type { ReportStep } from './report.ts';
import { scrubSecrets, substepsOf, toSubstepPayload } from './substeps.ts';
import { DEFAULT_GRACE_MS, type SpawnRunner, spawnRunner } from './suite-engine.ts';

export const LIVE_SUBSTEP_PREFIX = '@@QAARMY_SUBSTEP@@ ';
const MAX_GOAL_CHARS = 2_000;
const MAX_RECON_ROUTES = 25;

export const LIVE_ACTIVITY_LABELS = {
  observe: 'Reading screen…',
  model: 'Thinking…',
  action: 'Running action…',
  replay: 'Replaying cached step…',
} as const;

export type LiveActivityPhase = keyof typeof LIVE_ACTIVITY_LABELS;

export interface ExploreSubstepPayload {
  readonly source?: string;
  readonly tag?: string;
  readonly code?: string;
  readonly took_ms?: number;
  readonly tokens?: { readonly input: number; readonly output: number };
  readonly cache_read_tokens?: number;
  readonly cache_write_tokens?: number;
  readonly screen_diff?: string;
  readonly live_activity?: LiveActivityPhase;
  readonly reasoning?: string;
  readonly decision?: 'allowed' | 'denied';
  readonly label?: string;
  readonly status?: string;
}

export interface ExploreSubstepEvent {
  readonly exploreRunId: string;
  readonly runId?: string;
  readonly stepIndex?: number;
  readonly label: string;
  readonly phase: string;
  readonly payload: ExploreSubstepPayload;
}

export interface ExploreEngineDeps {
  e2eRoot: string;
  workDir: string;
  evidence?: EvidenceStore;
  farm?: DeviceFarm;
  env?: NodeJS.ProcessEnv;
  spawn?: SpawnRunner;
  graceMs?: number;
  onSubstep?: (event: ExploreSubstepEvent) => void | Promise<void>;
  resolvePreviewHeaders?: PreviewHeaderResolver;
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
    results?: readonly {
      kind?: 'test' | 'setup';
      selected?: boolean;
      attempts?: readonly {
        steps?: readonly ReportStep[];
      }[];
    }[];
  };
}

function normalizeReconRoutes(routes: readonly string[] | undefined): string[] {
  if (!Array.isArray(routes)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of routes) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_RECON_ROUTES) break;
  }
  return out;
}

export interface ExploreGoalContext {
  readonly intentConstraints?: readonly string[];
  readonly memoryHints?: readonly string[];
  readonly knownRoutes?: readonly string[];
  readonly prContext?: ExplorePrContext;
}

/**
 * Formats the exploration goal with optional persona, recon seed, and Intent/Memory/PR context,
 * bounded strictly within e2e's 2000-character goal ceiling.
 */
export function formatExploreGoalWithRecon(
  goal: string,
  personaPrompt?: string | null,
  reconSeed?: ExploreReconSeed | null,
  context?: ExploreGoalContext,
): string {
  const persona = personaPrompt?.trim();
  const baseParts: string[] = [goal.trim()];
  if (persona) baseParts.push(`Persona: ${persona}`);

  const prRoutes = normalizeReconRoutes(context?.prContext?.changedRoutes);
  if (context?.prContext) {
    const prHead = `PR #${context.prContext.prNumber} (${context.prContext.headSha.slice(0, 8)})`;
    const prChanged = prRoutes.length > 0 ? ` changed routes: ${prRoutes.join(', ')}` : '';
    baseParts.push(`PR ship lane: ${prHead}${prChanged}`);
  }

  const constraints = (context?.intentConstraints ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 4);
  if (constraints.length > 0) {
    baseParts.push(`Intent constraints:\n- ${constraints.map((c) => c.slice(0, 160)).join('\n- ')}`);
  }

  const hints = (context?.memoryHints ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 4);
  if (hints.length > 0) {
    baseParts.push(`Memory hints:\n- ${hints.map((h) => h.slice(0, 140)).join('\n- ')}`);
  }

  const base = baseParts.join('\n\n');
  const knownRoutes = normalizeReconRoutes(context?.knownRoutes);
  const routes = normalizeReconRoutes([...(reconSeed?.routes ?? []), ...knownRoutes]);
  const title = reconSeed?.title?.trim() || '';
  const summary = reconSeed?.summary?.trim() || '';
  if (!title && !summary && routes.length === 0) {
    return base.slice(0, MAX_GOAL_CHARS);
  }

  if (base.length >= MAX_GOAL_CHARS) {
    return base.slice(0, MAX_GOAL_CHARS);
  }

  const header = '\n\nRecon context:';
  const lines: string[] = [];
  if (title) lines.push(`Title: ${title.slice(0, 140)}`);
  if (routes.length > 0) {
    lines.push(`Prioritized routes: ${routes.join(', ')}`);
  }

  const withoutSummary = `${base}${header}\n${lines.join('\n')}`;
  if (withoutSummary.length > MAX_GOAL_CHARS) {
    // Trim routes one by one from the tail so the base goal + top routes always fit cleanly.
    const kept: string[] = [];
    for (const route of routes) {
      const candidateLines = [
        ...(title ? [`Title: ${title.slice(0, 140)}`] : []),
        `Prioritized routes: ${[...kept, route].join(', ')}`,
      ];
      if (`${base}${header}\n${candidateLines.join('\n')}`.length <= MAX_GOAL_CHARS) {
        kept.push(route);
      } else {
        break;
      }
    }
    const finalLines = [
      ...(title ? [`Title: ${title.slice(0, 140)}`] : []),
      ...(kept.length > 0 ? [`Prioritized routes: ${kept.join(', ')}`] : []),
    ];
    return finalLines.length > 0
      ? `${base}${header}\n${finalLines.join('\n')}`.slice(0, MAX_GOAL_CHARS)
      : base.slice(0, MAX_GOAL_CHARS);
  }

  if (!summary) return withoutSummary;

  const summaryPrefix = `${lines.length > 0 ? '\n' : ''}Summary: `;
  const roomForSummary = MAX_GOAL_CHARS - withoutSummary.length - summaryPrefix.length;
  if (roomForSummary < 24) return withoutSummary;
  const clippedSummary = summary.length <= roomForSummary ? summary : `${summary.slice(0, roomForSummary - 1)}…`;
  return `${withoutSummary}${summaryPrefix}${clippedSummary}`;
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

export function parseFullExploreReport(raw: string): {
  explore: NonNullable<NonNullable<RawExploreReport['run']>['explore']>;
  reportSteps: readonly ReportStep[];
} | null {
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as RawExploreReport;
    const explore = parsed?.run?.explore;
    if (!explore) return null;
    const results = parsed?.run?.results ?? [];
    const primary = results.find((r) => r.kind === 'test' && r.selected !== false) ?? results.find((r) => r.kind === 'test') ?? results.at(-1);
    const reportSteps = primary?.attempts?.at(-1)?.steps ?? [];
    return { explore, reportSteps };
  } catch {
    return null;
  }
}

function isLiveActivity(value: unknown): value is LiveActivityPhase {
  return value === 'observe' || value === 'model' || value === 'action' || value === 'replay';
}

function asNonNegInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

export function parseLiveSubstepLine(
  line: string,
  ids: { exploreRunId: string; runId?: string },
): ExploreSubstepEvent | null {
  if (!line.startsWith(LIVE_SUBSTEP_PREFIX)) return null;
  const jsonText = line.slice(LIVE_SUBSTEP_PREFIX.length).trim();
  if (!jsonText) return null;
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(jsonText) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    parsed = value as Record<string, unknown>;
  } catch {
    return null;
  }

  const rawTokens = parsed.tokens;
  let tokens: { input: number; output: number } | undefined;
  if (typeof rawTokens === 'object' && rawTokens !== null) {
    const t = rawTokens as Record<string, unknown>;
    const input = asNonNegInt(t.input);
    const output = asNonNegInt(t.output);
    if (input !== undefined && output !== undefined) tokens = { input, output };
  }

  const liveActivity = isLiveActivity(parsed.live_activity) ? parsed.live_activity : undefined;
  const source = asText(parsed.source);
  const tag = asText(parsed.tag);
  const code = asText(parsed.code);
  const tookMs = asNonNegInt(parsed.took_ms);
  const cacheReadTokens = asNonNegInt(parsed.cache_read_tokens);
  const cacheWriteTokens = asNonNegInt(parsed.cache_write_tokens);
  const screenDiff = asText(parsed.screen_diff);
  const reasoning = asText(parsed.reasoning);
  const decision = parsed.decision === 'allowed' || parsed.decision === 'denied' ? parsed.decision : undefined;
  const status = asText(parsed.status);
  const rawLabel = asText(parsed.label);
  const label = rawLabel ?? (liveActivity ? LIVE_ACTIVITY_LABELS[liveActivity] : undefined) ?? asText(parsed.phase) ?? 'Substep';
  const phase = asText(parsed.phase) ?? 'event';
  const stepIndex = asNonNegInt(parsed.stepIndex);

  const payload: ExploreSubstepPayload = {
    ...(source ? { source } : {}),
    ...(tag ? { tag } : {}),
    ...(code ? { code } : {}),
    ...(tookMs !== undefined ? { took_ms: tookMs } : {}),
    ...(tokens ? { tokens } : {}),
    ...(cacheReadTokens !== undefined ? { cache_read_tokens: cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cache_write_tokens: cacheWriteTokens } : {}),
    ...(screenDiff ? { screen_diff: screenDiff } : {}),
    ...(liveActivity ? { live_activity: liveActivity } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(decision ? { decision } : {}),
    ...(rawLabel ? { label: rawLabel } : {}),
    ...(status ? { status } : {}),
  };

  return {
    exploreRunId: ids.exploreRunId,
    ...(ids.runId ? { runId: ids.runId } : {}),
    ...(stepIndex !== undefined ? { stepIndex } : {}),
    label,
    phase,
    payload,
  };
}

function matchReportStep(
  exploreStep: { title: string; instruction: string },
  index: number,
  agentSteps: readonly ReportStep[],
  used: Set<number>,
): ReportStep | undefined {
  const byLabelIdx = agentSteps.findIndex((s, idx) => !used.has(idx) && s.label === exploreStep.instruction);
  if (byLabelIdx >= 0) {
    used.add(byLabelIdx);
    return agentSteps[byLabelIdx];
  }
  if (index < agentSteps.length && !used.has(index)) {
    used.add(index);
    return agentSteps[index];
  }
  return undefined;
}

export function toDiscoveryResult(
  explore: NonNullable<NonNullable<RawExploreReport['run']>['explore']>,
  reportSteps: readonly ReportStep[] = [],
  secrets: readonly (string | undefined)[] = [],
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
  const agentSteps = reportSteps.filter((s) => s.kind === 'agent' || s.api === 'agent.act');
  const candidateSteps = agentSteps.length > 0 ? agentSteps : reportSteps;
  const used = new Set<number>();

  const observedSteps: ObservedExploreStep[] = (explore.steps ?? []).map((s, idx) => {
    const matched = matchReportStep(s, idx, candidateSteps, used);
    let substeps: readonly Record<string, unknown>[] | undefined;
    let observedUrl: string | undefined;
    if (matched) {
      if (typeof matched.screen?.location === 'string' && matched.screen.location.trim() !== '') {
        observedUrl = matched.screen.location.trim();
      }
      try {
        const extracted = scrubSecrets(substepsOf(matched), secrets);
        if (extracted.length > 0) {
          substeps = extracted.map(toSubstepPayload);
        }
      } catch {
        // Best-effort substep extraction; never drops the explore step.
      }
    }
    return {
      title: s.title,
      instruction: s.instruction,
      status: s.status,
      ...(s.summary ? { summary: s.summary } : {}),
      ...(observedUrl ? { observedUrl } : {}),
      ...(substeps ? { substeps } : {}),
    };
  });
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
      const provider = deps.farm?.name ?? 'local-chromium';
      return { leaseId: `${provider}:${input.exploreRunId}`, provider, poolId: 'prcheck' };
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
      const goal = formatExploreGoalWithRecon(run.goal, run.personaPrompt, run.reconSeed, {
        ...(run.intentConstraints ? { intentConstraints: run.intentConstraints } : {}),
        ...(run.memoryHints ? { memoryHints: run.memoryHints } : {}),
        ...(run.knownRoutes ? { knownRoutes: run.knownRoutes } : {}),
        ...(run.prContext ? { prContext: run.prContext } : {}),
      });

      let signal: AbortSignal = new AbortController().signal;
      let heartbeat: (line: string) => void = () => {};
      try {
        const ctx = Context.current();
        signal = ctx.cancellationSignal;
        heartbeat = (line: string) => ctx.heartbeat({ exploreRunId: run.exploreRunId, doing: line.slice(0, 200) });
      } catch {
        // Outside Temporal activity (unit test)
      }

      const scrubbedEnv = deps.farm ? deps.farm.scrubEnv({ ...process.env, ...deps.env }) : { ...process.env, ...deps.env };
      const { QAARMY_VERCEL_BYPASS_SECRET: _ignoredBypass, QAARMY_CDP_ENDPOINT: _ignoredCdp, ...baseEnv } = scrubbedEnv;
      const bypassSecret = await resolveValidatedVercelBypassSecret(deps.resolvePreviewHeaders, {
        runId: run.runId ?? run.exploreRunId,
        teamId: run.workspaceId,
        projectId: run.projectId,
        targetUrl: startUrl,
      });
      let sawStructuredSubsteps = false;
      const emitSubstep = (event: ExploreSubstepEvent) => {
        if (!deps.onSubstep) return;
        Promise.resolve(deps.onSubstep(event)).catch(() => {});
      };

      try {
        const farmSession: FarmSession | undefined = deps.farm
          ? await deps.farm.prepare(
              {
                runId: run.exploreRunId,
                teamId: run.workspaceId,
                projectId: run.projectId,
                testId: null,
                testTitle: run.goal,
                steps: [],
                platform: 'web',
                deviceModel: null,
                executionMode: 'fast',
                targetUrl: startUrl,
              },
              previewBuild({ targetUrl: startUrl }),
            )
          : undefined;
        const cdpEndpoint = farmSession?.env.QAARMY_CDP_ENDPOINT;
        const effectiveBypassSecret = bypassSecret ?? farmSession?.env.QAARMY_VERCEL_BYPASS_SECRET;

        const exit = await spawn(
          'npx',
          [
            'e2e',
            'explore',
            goal,
            '--target',
            farmSession?.target ?? WEB_TARGET,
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
              ...(farmSession?.env ?? {}),
              ...(effectiveBypassSecret ? { QAARMY_VERCEL_BYPASS_SECRET: effectiveBypassSecret } : {}),
              QAARMY_TARGET_URL: startUrl,
              E2E_OUTPUT: outDir,
              QAARMY_VIDEO: 'on',
              QAARMY_LIVE_SUBSTEPS: '1',
              E2E_TELEMETRY_DISABLED: '1',
              DO_NOT_TRACK: '1',
            },
            signal,
            logFile: join(logDir, 'runner.log'),
            graceMs: deps.graceMs ?? DEFAULT_GRACE_MS,
            stallMs: 6 * 60_000,
            onLine: (line: string) => {
              let cleanLine = effectiveBypassSecret ? line.split(effectiveBypassSecret).join('•••') : line;
              if (cdpEndpoint) cleanLine = cleanLine.split(cdpEndpoint).join('•••');
              const structured = parseLiveSubstepLine(cleanLine, { exploreRunId: run.exploreRunId, runId: run.runId });
              if (structured) {
                sawStructuredSubsteps = true;
                const activityHint = structured.payload.live_activity ? LIVE_ACTIVITY_LABELS[structured.payload.live_activity] : structured.label;
                heartbeat(activityHint);
                emitSubstep(structured);
                return;
              }
              heartbeat(cleanLine);
              if (deps.onSubstep && !sawStructuredSubsteps && /^(Exploring\s|[✓×⚑]\s)/.test(cleanLine)) {
                emitSubstep({
                  exploreRunId: run.exploreRunId,
                  ...(run.runId ? { runId: run.runId } : {}),
                  label: cleanLine,
                  phase: 'stdout',
                  payload: { source: 'report', tag: 'report', label: cleanLine },
                });
              }
            },
          },
        );

        if (signal.aborted) throw new EngineError('CANCELLED', 'The explore run was cancelled', { stage: 'execute' });
        const rawReport = await readFile(join(outDir, 'report.json'), 'utf8').catch(() => '');
        const full = parseFullExploreReport(rawReport);
        if (!full) {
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
        const secrets = [baseEnv.QAARMY_USER_PASSWORD, baseEnv.QAARMY_USER_OTP, baseEnv.QAARMY_USER_EMAIL, effectiveBypassSecret, cdpEndpoint];
        return toDiscoveryResult(full.explore, full.reportSteps, secrets);
      } finally {
        await deps.farm?.sweep(run.exploreRunId);
      }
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
