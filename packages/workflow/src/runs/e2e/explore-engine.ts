// Bounded `e2e explore` activity implementation for DiscoveryRunWorkflow (ADR-007).
// Runs `npx e2e explore` in Chromium via LocalChromiumFarm on the PR preview origin,
// streams live `#39`-compatible substeps over stderr (`@@QAARMY_SUBSTEP@@ `),
// parses `report.json` (`run.explore` + `run.results[].attempts[].steps`), stores evidence,
// and sweeps child processes on release.
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  BugCategory,
  BugEvidencePacket,
  BugKind,
  BugMemoryMetrics,
  BugPerformanceMetrics,
  BugSeverity,
} from '@qa-army-platform/contracts/posthog';
import { normalizePostHogRoutePath } from '@qa-army-platform/contracts/posthog';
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
  DiscoveryTargetJourney,
  ExploreFindingRecord,
  ExplorePrContext,
  ExploreReconSeed,
  ObservedExploreStep,
} from '../../temporal/discovery-run.ts';
import { EngineError } from '../engine.ts';
import { type EvidenceStore, redactLogLine } from '../evidence.ts';
import { scrubAiTrace } from './ai-trace.ts';
import { resolveE2eCommand } from './command.ts';
import { AI_TRACE_FILE, AI_TRACE_MAX_BYTES, BUG_CANDIDATES_FILE, scrubReportJson, STEP_TELEMETRY_FILE } from './evidence.ts';
import type { ReportStep } from './report.ts';
import { emailPatterns, scrubSecrets, scrubText, secretPatterns, substepsOf, toSubstepPayload } from './substeps.ts';
import { DEFAULT_GRACE_MS, type SpawnRunner, spawnRunner } from './suite-engine.ts';
import { withModelTier } from './model-tier.ts';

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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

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
  /** Tool calls, a memory lookup, a policy switch and a human step, passed through as e2e or the runner sent them. */
  readonly tools?: readonly Record<string, unknown>[];
  readonly memory?: Record<string, unknown>;
  readonly policy?: Record<string, unknown>;
  readonly hitl?: Record<string, unknown>;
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
  enrichExploreContext?: (input: DiscoveryRunInput) => Promise<DiscoveryRunInput>;
  onDiscoveryComplete?: (input: {
    exploreRunId: string;
    workspaceId: string;
    projectId: string;
    startRoute?: string;
    goal?: string;
    personaId?: string;
    result: DiscoveryExecutionResult;
  }) => Promise<void>;
  onBugCandidates?: (input: {
    workspaceId: string;
    projectId: string;
    source: 'HUNT' | 'DISCOVERY';
    runId?: string;
    bugCandidates: readonly BugEvidencePacket[];
  }) => Promise<void>;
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
  readonly focusRoutes?: readonly string[];
  readonly avoidRoutes?: readonly string[];
  readonly targetJourney?: DiscoveryTargetJourney;
  readonly priorFindings?: readonly string[];
  readonly explorationRound?: number;
  readonly prContext?: ExplorePrContext;
}

function normalizeSameOriginRoute(raw: string | undefined, targetUrl?: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    const clean = trimmed.split('?')[0]?.split('#')[0] ?? '/';
    return clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean || '/';
  }
  if (!targetUrl) return null;
  try {
    const base = new URL(targetUrl);
    const resolved = new URL(trimmed, base);
    if (resolved.origin !== base.origin) return null;
    const clean = resolved.pathname || '/';
    return clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean || '/';
  } catch {
    return null;
  }
}

/**
 * Formats the exploration goal with optional persona, target journey, anti-repetition
 * coverage steering, prior findings, Intent/Memory/PR context, and recon seed,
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

  if (context?.targetJourney?.title?.trim()) {
    const j = context.targetJourney;
    const crit = j.criticality ? ` [${j.criticality}]` : '';
    const desc = j.description?.trim() ? ` — ${j.description.trim().slice(0, 140)}` : '';
    baseParts.push(`Target journey: ${j.title.trim().slice(0, 100)}${crit}${desc}`);
  }

  const focusRoutes = normalizeReconRoutes(context?.focusRoutes).slice(0, 8);
  const focusSet = new Set(focusRoutes);
  if (focusRoutes.length > 0) {
    baseParts.push(`Focus on uncovered routes: ${focusRoutes.join(', ')}`);
  }

  const avoidRoutes = normalizeReconRoutes(context?.avoidRoutes)
    .filter((r) => !focusSet.has(r))
    .slice(0, 10);
  const avoidSet = new Set(avoidRoutes);
  if (avoidRoutes.length > 0) {
    baseParts.push(`Already explored (avoid re-walking unless needed to reach new areas): ${avoidRoutes.join(', ')}`);
  }

  const priorFindings = (context?.priorFindings ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 3);
  if (priorFindings.length > 0) {
    baseParts.push(
      `Known open issues (find NEW issues or deeper regressions):\n- ${priorFindings.map((f) => f.slice(0, 110)).join('\n- ')}`,
    );
  }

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
  const routes = normalizeReconRoutes([...(reconSeed?.routes ?? []), ...knownRoutes]).filter(
    (r) => !avoidSet.has(r),
  );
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
  if (!startRoute || !startRoute.trim()) return base.href;
  const trimmed = startRoute.trim();
  if (!trimmed.startsWith('/')) {
    throw new EngineError('ORIGIN_POLICY_BLOCKED', `startRoute must be relative to targetUrl (got ${trimmed})`, { stage: 'dispatch' });
  }
  const resolved = new URL(trimmed, base);
  if (resolved.origin !== base.origin) {
    throw new EngineError('ORIGIN_POLICY_BLOCKED', 'startRoute must stay on the target origin', { stage: 'dispatch' });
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
    ...(Array.isArray(parsed.tools) ? { tools: (parsed.tools as unknown[]).filter((tool): tool is Record<string, unknown> => typeof tool === 'object' && tool !== null).slice(0, 8) } : {}),
    ...(isRecord(parsed.memory) ? { memory: parsed.memory } : {}),
    ...(isRecord(parsed.policy) ? { policy: parsed.policy } : {}),
    ...(isRecord(parsed.hitl) ? { hitl: parsed.hitl } : {}),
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

const VALID_BUG_KINDS: ReadonlySet<string> = new Set([
  'ASSERTION_FAILED',
  'HTTP_5XX',
  'UNCAUGHT_EXCEPTION',
  'LATENCY_REGRESSION',
  'MEMORY_REGRESSION',
  'LAYOUT_INSTABILITY',
  'EXPLORE_FINDING',
  'PERSONA_AUDIT',
]);
const VALID_BUG_CATEGORIES: ReadonlySet<string> = new Set(['FUNCTIONAL', 'LATENCY_CPU', 'MEMORY', 'CONSOLE_5XX']);
const VALID_BUG_SEVERITIES: ReadonlySet<string> = new Set(['P0', 'P1', 'P2', 'P3']);
const EVIDENCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;

function scrubBugText(text: string, secrets: readonly (string | undefined)[]): string {
  const patterns = [...secretPatterns(secrets), ...emailPatterns(secrets[2])];
  const redacted = redactLogLine(text);
  return patterns.length > 0 ? scrubText(redacted, patterns) : redacted;
}

function severityForExploreFinding(severity: 1 | 2 | 3 | 4 | 5): BugSeverity {
  if (severity <= 1) return 'P0';
  if (severity === 2) return 'P1';
  if (severity === 3) return 'P2';
  return 'P3';
}

function deterministicBugFingerprint(projectId: string | undefined, kind: BugKind, observedUrlPath: string, signature: string): string {
  return createHash('sha256')
    .update(`${projectId || 'default'}::${kind}::${observedUrlPath}::${signature.slice(0, 240)}`)
    .digest('hex');
}

function pickPerformance(raw: unknown): BugPerformanceMetrics | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: BugPerformanceMetrics = {};
  if (typeof r.inpMs === 'number' && Number.isFinite(r.inpMs) && r.inpMs >= 0) out.inpMs = r.inpMs;
  if (typeof r.totalBlockingTimeMs === 'number' && Number.isFinite(r.totalBlockingTimeMs) && r.totalBlockingTimeMs >= 0) out.totalBlockingTimeMs = r.totalBlockingTimeMs;
  if (typeof r.stepSettleMs === 'number' && Number.isFinite(r.stepSettleMs) && r.stepSettleMs >= 0) out.stepSettleMs = r.stepSettleMs;
  if (typeof r.apiTtfbMs === 'number' && Number.isFinite(r.apiTtfbMs) && r.apiTtfbMs >= 0) out.apiTtfbMs = r.apiTtfbMs;
  if (typeof r.loafCulpritScript === 'string' && r.loafCulpritScript.trim()) out.loafCulpritScript = r.loafCulpritScript.trim().slice(0, 512);
  if (typeof r.clsScore === 'number' && Number.isFinite(r.clsScore) && r.clsScore >= 0) out.clsScore = r.clsScore;
  if (typeof r.layoutThrashMs === 'number' && Number.isFinite(r.layoutThrashMs) && r.layoutThrashMs >= 0) out.layoutThrashMs = r.layoutThrashMs;
  if (typeof r.slowestRequest === 'object' && r.slowestRequest !== null && !Array.isArray(r.slowestRequest)) {
    const s = r.slowestRequest as Record<string, unknown>;
    if (
      typeof s.method === 'string' && s.method.trim() &&
      typeof s.path === 'string' && s.path.trim() &&
      typeof s.status === 'number' && Number.isInteger(s.status) && s.status >= 0 && s.status <= 999 &&
      typeof s.durationMs === 'number' && Number.isFinite(s.durationMs) && s.durationMs >= 0
    ) {
      out.slowestRequest = {
        method: s.method.trim().slice(0, 16),
        path: s.path.trim().slice(0, 512),
        status: s.status,
        durationMs: s.durationMs,
      };
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function pickMemory(raw: unknown): BugMemoryMetrics | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: BugMemoryMetrics = {};
  if (typeof r.jsHeapUsedMb === 'number' && Number.isFinite(r.jsHeapUsedMb) && r.jsHeapUsedMb >= 0) out.jsHeapUsedMb = r.jsHeapUsedMb;
  if (typeof r.peakHeapMb === 'number' && Number.isFinite(r.peakHeapMb) && r.peakHeapMb >= 0) out.peakHeapMb = r.peakHeapMb;
  if (typeof r.retainedHeapDeltaMb === 'number' && Number.isFinite(r.retainedHeapDeltaMb)) out.retainedHeapDeltaMb = r.retainedHeapDeltaMb;
  if (typeof r.domNodes === 'number' && Number.isInteger(r.domNodes) && r.domNodes >= 0) out.domNodes = r.domNodes;
  if (typeof r.domNodesDelta === 'number' && Number.isInteger(r.domNodesDelta)) out.domNodesDelta = r.domNodesDelta;
  if (typeof r.jsEventListeners === 'number' && Number.isInteger(r.jsEventListeners) && r.jsEventListeners >= 0) out.jsEventListeners = r.jsEventListeners;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function exploreFindingToBugPacket(
  finding: ExploreFindingRecord,
  options: { projectId?: string; stepSequence?: number; secrets?: readonly (string | undefined)[] } = {},
): BugEvidencePacket {
  const secrets = options.secrets ?? [];
  const observedUrlPath = normalizePostHogRoutePath(finding.path ?? '/');
  const cleanTitle = scrubBugText(finding.title || 'Explore finding', secrets).trim().slice(0, 240) || 'Explore finding';
  const summaryParts = [
    finding.expected?.trim() ? `Expected: ${scrubBugText(finding.expected.trim(), secrets)}` : '',
    finding.actual?.trim() ? `Observed: ${scrubBugText(finding.actual.trim(), secrets)}` : '',
    finding.reproduction.length > 0
      ? `Steps: ${finding.reproduction.map((s) => scrubBugText(s.trim(), secrets)).filter(Boolean).join(' -> ')}`
      : '',
  ].filter(Boolean);
  const summary = summaryParts.join('\n').slice(0, 2000);
  const stepLabel =
    scrubBugText(finding.reproduction[0]?.trim() || cleanTitle, secrets).slice(0, 300) || 'Explore step';
  const stepSequence = typeof options.stepSequence === 'number' && Number.isInteger(options.stepSequence) && options.stepSequence >= 1
    ? options.stepSequence
    : 1;
  const screenshotEvidenceId =
    finding.screenshotEvidenceId && EVIDENCE_ID_PATTERN.test(finding.screenshotEvidenceId)
      ? finding.screenshotEvidenceId
      : undefined;
  return {
    schemaVersion: 'bug-evidence-packet.v1',
    kind: 'EXPLORE_FINDING',
    category: 'FUNCTIONAL',
    severity: severityForExploreFinding(finding.severity),
    title: cleanTitle,
    ...(summary ? { summary } : {}),
    fingerprint: deterministicBugFingerprint(
      options.projectId,
      'EXPLORE_FINDING',
      observedUrlPath,
      cleanTitle.toLowerCase().slice(0, 180),
    ),
    stepSequence,
    stepLabel,
    observedUrlPath,
    consoleLines: [],
    networkLines: [],
    ...(screenshotEvidenceId ? { screenshotEvidenceId } : {}),
  };
}

export function normalizeBugEvidencePacket(
  raw: unknown,
  options: { projectId?: string; secrets?: readonly (string | undefined)[] } = {},
): BugEvidencePacket | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const secrets = options.secrets ?? [];
  const kind: BugKind = typeof r.kind === 'string' && VALID_BUG_KINDS.has(r.kind) ? (r.kind as BugKind) : 'EXPLORE_FINDING';
  const category: BugCategory = typeof r.category === 'string' && VALID_BUG_CATEGORIES.has(r.category)
    ? (r.category as BugCategory)
    : kind === 'HTTP_5XX' || kind === 'UNCAUGHT_EXCEPTION'
      ? 'CONSOLE_5XX'
      : kind === 'MEMORY_REGRESSION'
        ? 'MEMORY'
        : kind === 'LATENCY_REGRESSION' || kind === 'LAYOUT_INSTABILITY'
          ? 'LATENCY_CPU'
          : 'FUNCTIONAL';
  const severity: BugSeverity = typeof r.severity === 'string' && VALID_BUG_SEVERITIES.has(r.severity) ? (r.severity as BugSeverity) : 'P2';
  const rawTitle = typeof r.title === 'string' ? scrubBugText(r.title, secrets).trim() : '';
  if (!rawTitle) return null;
  const title = rawTitle.slice(0, 240);
  const summary = typeof r.summary === 'string' && r.summary.trim()
    ? scrubBugText(r.summary.trim(), secrets).slice(0, 2000)
    : undefined;
  const observedUrlPath = typeof r.observedUrlPath === 'string' && r.observedUrlPath.trim()
    ? normalizePostHogRoutePath(r.observedUrlPath)
    : '/';
  const stepSequence = typeof r.stepSequence === 'number' && Number.isInteger(r.stepSequence) && r.stepSequence >= 1
    ? r.stepSequence
    : 1;
  const stepLabel = (typeof r.stepLabel === 'string' && r.stepLabel.trim()
    ? scrubBugText(r.stepLabel.trim(), secrets)
    : title).slice(0, 300);
  const fingerprint = typeof r.fingerprint === 'string' && FINGERPRINT_PATTERN.test(r.fingerprint)
    ? r.fingerprint
    : deterministicBugFingerprint(options.projectId, kind, observedUrlPath, title.toLowerCase());
  const stepId = typeof r.stepId === 'string' && EVIDENCE_ID_PATTERN.test(r.stepId) ? r.stepId : undefined;
  const replayOffsetMs = typeof r.replayOffsetMs === 'number' && Number.isInteger(r.replayOffsetMs) && r.replayOffsetMs >= 0
    ? r.replayOffsetMs
    : undefined;
  const replayWindowMs =
    Array.isArray(r.replayWindowMs) &&
    r.replayWindowMs.length === 2 &&
    r.replayWindowMs.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0)
      ? [r.replayWindowMs[0] as number, r.replayWindowMs[1] as number]
      : undefined;
  const performance = pickPerformance(r.performance);
  const memory = pickMemory(r.memory);
  const consoleLines = Array.isArray(r.consoleLines)
    ? r.consoleLines
        .filter((l): l is string => typeof l === 'string')
        .slice(0, 12)
        .map((l) => scrubBugText(l, secrets).slice(0, 512))
    : [];
  const networkLines = Array.isArray(r.networkLines)
    ? r.networkLines
        .filter((l): l is string => typeof l === 'string')
        .slice(0, 10)
        .map((l) => scrubBugText(l, secrets).slice(0, 512))
    : [];
  const screenshotEvidenceId = typeof r.screenshotEvidenceId === 'string' && EVIDENCE_ID_PATTERN.test(r.screenshotEvidenceId)
    ? r.screenshotEvidenceId
    : undefined;
  const videoEvidenceId = typeof r.videoEvidenceId === 'string' && EVIDENCE_ID_PATTERN.test(r.videoEvidenceId)
    ? r.videoEvidenceId
    : undefined;

  return {
    schemaVersion: 'bug-evidence-packet.v1',
    kind,
    category,
    severity,
    title,
    ...(summary ? { summary } : {}),
    fingerprint,
    ...(stepId ? { stepId } : {}),
    stepSequence,
    stepLabel,
    observedUrlPath,
    ...(replayOffsetMs !== undefined ? { replayOffsetMs } : {}),
    ...(replayWindowMs ? { replayWindowMs } : {}),
    ...(performance ? { performance } : {}),
    ...(memory ? { memory } : {}),
    consoleLines,
    networkLines,
    ...(screenshotEvidenceId ? { screenshotEvidenceId } : {}),
    ...(videoEvidenceId ? { videoEvidenceId } : {}),
  };
}

export function parseBugCandidatesJson(raw: string): unknown[] {
  if (!raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed;
    if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { bugs?: unknown }).bugs)) {
      return (parsed as { bugs: unknown[] }).bugs;
    }
    return [];
  } catch {
    return [];
  }
}

export function toDiscoveryResult(
  explore: NonNullable<NonNullable<RawExploreReport['run']>['explore']>,
  reportSteps: readonly ReportStep[] = [],
  secrets: readonly (string | undefined)[] = [],
  options: {
    projectId?: string;
    rawBugCandidates?: readonly unknown[];
    targetUrl?: string;
    startRoute?: string;
  } = {},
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

  const bugCandidates: BugEvidencePacket[] = [];
  const seenFingerprints = new Set<string>();
  const addPacket = (packet: BugEvidencePacket | null) => {
    if (!packet || seenFingerprints.has(packet.fingerprint)) return;
    seenFingerprints.add(packet.fingerprint);
    bugCandidates.push(packet);
  };
  for (const [idx, finding] of findings.entries()) {
    addPacket(exploreFindingToBugPacket(finding, { projectId: options.projectId, stepSequence: idx + 1, secrets }));
  }
  for (const rawCandidate of options.rawBugCandidates ?? []) {
    addPacket(normalizeBugEvidencePacket(rawCandidate, { projectId: options.projectId, secrets }));
  }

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
  const visitedSet = new Set<string>();
  const addVisited = (raw: string | undefined) => {
    const norm = normalizeSameOriginRoute(raw, options.targetUrl);
    if (norm) visitedSet.add(norm);
  };
  addVisited(options.startRoute);
  for (const step of observedSteps) addVisited(step.observedUrl);
  for (const finding of findings) addVisited(finding.path);
  for (const packet of bugCandidates) addVisited(packet.observedUrlPath);
  const visitedRoutes = [...visitedSet].slice(0, MAX_RECON_ROUTES);

  const ended = explore.ended === 'skipped' || !explore.ended ? 'aborted' : explore.ended;
  return {
    ended,
    summary: explore.summary?.trim() || `Explored ${observedSteps.length} step(s)`,
    stepsCompleted: observedSteps.length,
    findings,
    ...(bugCandidates.length > 0 ? { bugCandidates } : {}),
    screensPlaced: Math.max(observedSteps.length, visitedRoutes.length),
    newScreens: 0,
    ...(observedSteps.length > 0 ? { observedSteps } : {}),
    ...(visitedRoutes.length > 0 ? { visitedRoutes } : {}),
    ...(visitedRoutes.length > 0
      ? {
          appMap: {
            routes: visitedRoutes,
            redirects: [],
            verifiedFlows: observedSteps.map((s) => s.title).filter(Boolean).slice(0, 12),
            updatedAt: new Date().toISOString(),
          },
        }
      : {}),
  };
}

export function createExploreActivities(deps: ExploreEngineDeps): DiscoveryActivities {
  const spawn = pgidRecordingSpawn(deps.spawn ?? spawnRunner);
  return {
    async enrichExploreContext(input: DiscoveryRunInput): Promise<DiscoveryRunInput> {
      if (!deps.enrichExploreContext) return input;
      return deps.enrichExploreContext(input);
    },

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
        ...(run.focusRoutes ? { focusRoutes: run.focusRoutes } : {}),
        ...(run.avoidRoutes ? { avoidRoutes: run.avoidRoutes } : {}),
        ...(run.targetJourney ? { targetJourney: run.targetJourney } : {}),
        ...(run.priorFindings ? { priorFindings: run.priorFindings } : {}),
        ...(run.explorationRound !== undefined ? { explorationRound: run.explorationRound } : {}),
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

      const scrubbedEnv = withModelTier(
        deps.farm ? deps.farm.scrubEnv({ ...process.env, ...deps.env }) : { ...process.env, ...deps.env },
        run.workspaceId,
        { targetUrl: startUrl },
      );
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

        const resolvedCmd = resolveE2eCommand(
          mobile,
          [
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
          { customSpawner: Boolean(deps.spawn) },
        );

        const exit = await spawn(
          resolvedCmd.cmd,
          resolvedCmd.args,
          {
            cwd: mobile,
            env: resolvedCmd.env,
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
        const secrets = [baseEnv.QAARMY_USER_PASSWORD, baseEnv.QAARMY_USER_OTP, baseEnv.QAARMY_USER_EMAIL, effectiveBypassSecret, cdpEndpoint];
        const rawBugCandidatesText = await readFile(join(outDir, BUG_CANDIDATES_FILE), 'utf8').catch(() => '');
        const rawBugCandidates = parseBugCandidatesJson(rawBugCandidatesText);
        const result = toDiscoveryResult(full.explore, full.reportSteps, secrets, {
          projectId: run.projectId,
          rawBugCandidates,
          targetUrl: run.targetUrl,
          ...(run.startRoute ? { startRoute: run.startRoute } : {}),
        });
        if (deps.evidence) {
          if (Buffer.byteLength(rawReport, 'utf8') <= AI_TRACE_MAX_BYTES) {
            const scrubbedReport = scrubReportJson(rawReport, secrets);
            await deps.evidence.put(run.workspaceId, run.exploreRunId, 'report.json', Buffer.from(scrubbedReport, 'utf8'), { mediaType: 'application/json' }).catch(() => {});
          }
          const tracePath = join(outDir, AI_TRACE_FILE);
          const traceSize = await stat(tracePath).then((s) => s.size, () => null);
          if (traceSize !== null && traceSize > 0 && traceSize <= AI_TRACE_MAX_BYTES) {
            const rawTrace = await readFile(tracePath, 'utf8').catch(() => null);
            if (rawTrace !== null) {
              const { text: scrubbedTrace } = scrubAiTrace(rawTrace, secrets);
              await deps.evidence.put(run.workspaceId, run.exploreRunId, AI_TRACE_FILE, Buffer.from(scrubbedTrace, 'utf8'), { mediaType: 'application/json' }).catch(() => {});
            }
          }
          if (result.bugCandidates && result.bugCandidates.length > 0) {
            const bugBytes = Buffer.from(JSON.stringify({ schemaVersion: 'bug-candidates.v1', bugs: result.bugCandidates }, null, 2), 'utf8');
            await deps.evidence.put(run.workspaceId, run.exploreRunId, BUG_CANDIDATES_FILE, bugBytes, { mediaType: 'application/json' }).catch(() => {});
          }
          const rawTelemetry = await readFile(join(outDir, STEP_TELEMETRY_FILE), 'utf8').catch(() => '');
          if (rawTelemetry.trim()) {
            const scrubbedTelemetry = rawTelemetry
              .split('\n')
              .filter((line) => line.trim() !== '')
              .map((line) => scrubBugText(line, secrets))
              .join('\n');
            await deps.evidence.put(run.workspaceId, run.exploreRunId, STEP_TELEMETRY_FILE, Buffer.from(`${scrubbedTelemetry}\n`, 'utf8'), { mediaType: 'application/x-ndjson' }).catch(() => {});
          }
        }
        return result;
      } finally {
        await deps.farm?.sweep(run.exploreRunId);
      }
    },

    async persistDiscoveryArtifacts({ exploreRunId, workspaceId, projectId, startRoute, goal, personaId, result }): Promise<void> {
      if (deps.evidence) {
        const body = Buffer.from(JSON.stringify({ exploreRunId, workspaceId, projectId, ...(startRoute ? { startRoute } : {}), ...result }, null, 2), 'utf8');
        await deps.evidence.put(workspaceId, exploreRunId, 'discovery-summary.json', body, { mediaType: 'application/json' }).catch(() => {});
        if (result.bugCandidates && result.bugCandidates.length > 0) {
          const bugBody = Buffer.from(JSON.stringify({ schemaVersion: 'bug-candidates.v1', bugs: result.bugCandidates }, null, 2), 'utf8');
          await deps.evidence.put(workspaceId, exploreRunId, BUG_CANDIDATES_FILE, bugBody, { mediaType: 'application/json' }).catch(() => {});
        }
      }
      if (deps.onDiscoveryComplete) {
        await deps.onDiscoveryComplete({
          exploreRunId,
          workspaceId,
          projectId,
          ...(startRoute ? { startRoute } : {}),
          ...(goal ? { goal } : {}),
          ...(personaId ? { personaId } : {}),
          result,
        });
      }
      if (deps.onBugCandidates && result.bugCandidates && result.bugCandidates.length > 0) {
        const source = exploreRunId.startsWith('hunt') || /-exp-\d+$/.test(exploreRunId) ? 'HUNT' : 'DISCOVERY';
        await deps.onBugCandidates({
          workspaceId,
          projectId,
          source,
          runId: exploreRunId,
          bugCandidates: result.bugCandidates,
        });
      }
    },

    async releaseExploreSession({ exploreRunId }): Promise<void> {
      await deps.farm?.sweep(exploreRunId);
    },
  };
}
