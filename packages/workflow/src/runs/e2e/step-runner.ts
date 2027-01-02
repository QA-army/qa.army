// SPDX-License-Identifier: MIT
// Per-step `e2e` runner (`StepRunnerPort`) that executes a single plain-language step slice
// against an already-open live browser session via `QAARMY_CDP_ENDPOINT` (wired in `e2e/web/e2e.config.ts`),
// streams `@@QAARMY_SUBSTEP@@` stderr lines into `run-event.v2` under `correlation.stepId` + `attempt`,
// and returns a compact `StepAttemptSummary` distinguishing `NOT_ACTIONABLE` / `STEP_BUDGET_EXHAUSTED`
// from evaluated `ASSERTION_FAILED` verdicts (D16).
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import type { TestStep } from '@qa-army-platform/contracts';
import type { Page } from '@qa-army/runner/midscene';
import { packE2eCacheDir, unpackE2eCacheBundle } from '@qa-army/runner/e2e-cache';
import { pgidRecordingSpawn, RUNNER_PGID_FILE, WEB_TARGET } from '../../devices/local-chromium/farm.ts';
import { EngineError } from '../engine.ts';
import { type EvidenceStore, redactLogLine } from '../evidence.ts';
import { PLAIN_LANGUAGE_TEST, type PlainLanguagePlan, type PlainStep, type PlainStepType, verifyEvidence } from '../plain-language.ts';
import {
  recordBoundedStepActivity,
  replayOffsetFrom,
  truncateActivityText,
  type SessionEndpointResolver,
  type StepActivityType,
  type StepAttemptActivity,
  type StepAttemptFailureCode,
  type StepAttemptInput,
  type StepAttemptStatus,
  type StepAttemptSummary,
  type StepJudgedFrom,
  type StepRunEventV2,
  type StepRunnerContext,
  type StepRunnerPort,
  type StepSubstepFacts,
  type StepSubstepSource,
} from '../session-handle.ts';
import { MAIL_SOCKET_ENV, MAIL_WAIT_MS, type MailSocket, serveSignupMail, waitsForMail } from '../signup-mail.ts';
import { webViewportEnv } from '../web-viewport.ts';
import { resolveE2eCommand } from './command.ts';
import type { E2eCachePort, TestUser } from './device-engine.ts';
import { LIVE_SUBSTEP_PREFIX, parseLiveSubstepLine, type ExploreSubstepEvent } from './explore-engine.ts';
import { SIGN_IN_ORIGINS_ENV } from '../sign-in-scope.ts';
import { classifyModelInfrastructureError } from './model-errors.ts';
import { classify, isRunnerTimeout, parseReport, type Report, type ReportError, type ReportStep } from './report.ts';
import { emailPatterns, scrubText, secretPatterns } from './substeps.ts';
import { DEFAULT_GRACE_MS, STALLED_EXIT, type SpawnRunner, spawnRunner } from './suite-engine.ts';
import { jpegToPng } from './judged.ts';
import { withModelTier } from './model-tier.ts';

const VALID_STEP_TYPES: ReadonlySet<string> = new Set<PlainStepType>([
  'act',
  'assert',
  'login',
  'screenshot',
  'signup',
  'verify_otp',
  'verify_link',
  'files',
]);

const VALID_SUBSTEP_SOURCES: ReadonlySet<string> = new Set<StepSubstepSource>([
  'midscene',
  'model',
  'engine',
  'observation',
  'poll',
  'policy',
  'schema',
  'navigation',
  'tool-proposal',
  'other',
  'cache',
  'report',
  'check',
  'attempt',
]);

const VALID_ACTIVITY_TYPES: ReadonlySet<string> = new Set<StepActivityType>([
  'CLICK',
  'TYPE',
  'WAIT',
  'SCROLL',
  'NAVIGATE',
  'CAPTURE_SCREENSHOT',
  'ASSERT',
]);

function eventToActivityStatus(outcome: StepRunEventV2['outcome']): StepAttemptActivity['status'] {
  if (outcome === 'FAILED') return 'FAILED';
  if (outcome === 'SKIPPED') return 'SKIPPED';
  if (outcome === 'ERROR' || outcome === 'BLOCKED') return 'ERROR';
  return 'PASSED';
}

function recordEventActivity(
  collector: Map<string, StepAttemptActivity>,
  event: StepRunEventV2,
  assertJudgedFrom?: StepJudgedFrom,
): void {
  if (event.kind !== 'action' && event.kind !== 'assertion') return;
  const key = event.correlation.actionId ?? event.correlation.assertionId ?? event.eventId;
  const facts = event.substepFacts;
  const rawSummary = typeof event.safePayload.summary === 'string' ? event.safePayload.summary : 'Substep';
  const type: StepActivityType = VALID_ACTIVITY_TYPES.has(event.type)
    ? (event.type as StepActivityType)
    : event.kind === 'assertion'
      ? 'ASSERT'
      : 'WAIT';
  recordBoundedStepActivity(collector, key, {
    kind: event.kind,
    type,
    command: event.kind === 'assertion' ? 'agent.assert' : type === 'NAVIGATE' ? 'app.open' : 'agent.act',
    summary: rawSummary,
    status: eventToActivityStatus(event.outcome),
    ...(facts?.source ? { source: facts.source } : {}),
    ...(facts?.tag ? { tag: facts.tag } : {}),
    ...(facts?.code ? { code: facts.code } : {}),
    ...(facts?.tookMs !== undefined ? { tookMs: facts.tookMs } : {}),
    ...(facts?.tokens ? { tokens: facts.tokens } : {}),
    ...(facts?.cacheReadTokens !== undefined ? { cacheReadTokens: facts.cacheReadTokens } : {}),
    ...(facts?.cacheWriteTokens !== undefined ? { cacheWriteTokens: facts.cacheWriteTokens } : {}),
    ...(facts?.screenDiff ? { screenDiff: facts.screenDiff } : {}),
    ...(facts?.liveActivity ? { liveActivity: facts.liveActivity } : {}),
    ...(facts?.reasoning ? { reasoning: facts.reasoning } : {}),
    ...(facts?.decision ? { decision: facts.decision } : {}),
    ...(event.kind === 'assertion' && assertJudgedFrom ? { judgedFrom: assertJudgedFrom } : {}),
    ...(event.replayOffsetMs !== null ? { replayOffsetMs: event.replayOffsetMs } : {}),
  });
}

function finalizeE2eActivities(
  collector: Map<string, StepAttemptActivity>,
  opts: {
    readonly stepType: TestStep['type'];
    readonly title: string;
    readonly status: StepAttemptStatus;
    readonly failureCode?: StepAttemptFailureCode;
    readonly reason?: string;
    readonly durationMs: number;
    readonly replayEndOffsetMs: number;
    readonly judgedFrom?: StepJudgedFrom;
  },
): { readonly activities: StepAttemptActivity[]; readonly modelCallCount: number } {
  const needsAssertion = opts.stepType === 'assert' || opts.status === 'FAILED';
  const hasAssertion = [...collector.values()].some((a) => a.kind === 'assertion');
  if (needsAssertion && !hasAssertion) {
    const assertStatus: StepAttemptActivity['status'] =
      opts.status === 'PASSED' ? 'PASSED' : opts.status === 'FAILED' ? 'FAILED' : 'ERROR';
    const actualSummary = truncateActivityText(opts.reason, 200);
    recordBoundedStepActivity(collector, 'final-assertion', {
      kind: 'assertion',
      type: 'ASSERT',
      command: 'agent.assert',
      summary: actualSummary ?? opts.title,
      status: assertStatus,
      source: 'check',
      tag: 'check',
      ...(opts.failureCode ? { code: opts.failureCode } : {}),
      tookMs: opts.durationMs,
      expectation: opts.title,
      ...(actualSummary ? { actualSummary } : {}),
      ...(actualSummary ? { reason: actualSummary } : {}),
      ...(opts.judgedFrom ? { judgedFrom: opts.judgedFrom } : {}),
      replayOffsetMs: opts.replayEndOffsetMs,
    });
  }
  const activities = [...collector.values()];
  const modelCallCount = activities.filter((a) => a.source === 'model').length;
  return { activities, modelCallCount };
}

export const DEFAULT_STEP_TIMEOUT_MS = 90_000;
/** The step server ends a step at its own limit and stays up. This long after, it is taken as hung and closed. */
const STEP_LIMIT_GRACE_MS = 5_000;
/** The first step of a session also opens the app, which its limit leaves out. */
const FIRST_OPEN_GRACE_MS = 15_000;

export interface E2eStepRunnerOptions {
  /** Root directory containing `e2e/web` (or `e2e/mobile`). */
  readonly e2eRoot: string;
  /** Optional explicit e2e project directory (defaults to `<e2eRoot>/e2e/web`, falling back to `<e2eRoot>/e2e/mobile`). */
  readonly projectDir?: string;
  readonly workDir: string;
  readonly endpointResolver: SessionEndpointResolver;
  readonly evidence: EvidenceStore;
  readonly env?: NodeJS.ProcessEnv;
  readonly user?: (ref: string) => TestUser | undefined | Promise<TestUser | undefined>;
  readonly spawn?: SpawnRunner;
  readonly scrubEnv?: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
  readonly graceMs?: number;
  readonly stallMs?: number;
  readonly stepTimeoutMs?: number;
  /** Keep a single `npx e2e run` subprocess alive per session via Unix socket so in-page modals/DOM state persist across steps. Defaults to true when `spawn` is not injected. */
  readonly persistentServer?: boolean;
  /** Optional host live-page accessor (e.g. `(id) => sessionManager.getLivePage(id)`) used to preserve URL/scroll/sessionStorage across per-step `e2e` slices. */
  readonly getLivePage?: (sessionId: string) => Page | null;
  readonly recordFallbackFrame?: (sessionId: string, pngBytes: Buffer) => void;
  /** Values the Run was given after its session opened (a code or link from its inbox), to keep out of the session's own records. */
  readonly addSecrets?: (sessionId: string, values: readonly string[]) => void;
  readonly now?: () => number;
  /** Optional `.e2e/cache/` bundle store (S3-backed in Cloud, local file store in OSS) for 0-LLM deterministic replay. */
  readonly e2eCache?: E2eCachePort;
}

const DEFAULT_SCRUBBED_ENV_KEYS = new Set([
  'QA_ARMY_TEST_USERS',
  'QAARMY_VERCEL_BYPASS_SECRET',
  'QAARMY_CDP_ENDPOINT',
  'QA_ARMY_ODR_BROWSER_POOLS',
  'HYPERBROWSER_API_KEY',
  'BROWSERBASE_API_KEY',
  'BROWSERBASE_PROJECT_ID',
  'STEEL_API_KEY',
  'KERNEL_API_KEY',
]);

function defaultScrubEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !DEFAULT_SCRUBBED_ENV_KEYS.has(key) && !key.startsWith('QA_ARMY_USER_')),
  );
}

function stepTypeLabel(step: TestStep): 'ACT' | 'ASSERT' | 'SCREENSHOT' {
  if (step.type === 'assert') return 'ASSERT';
  if (step.type === 'screenshot') return 'SCREENSHOT';
  return 'ACT';
}

function toPlainStep(step: TestStep, job: StepAttemptInput['job'], stepOrdinal: number): PlainStep & { selector?: string } {
  const stepType = String(step.type).toLowerCase();
  if (!VALID_STEP_TYPES.has(stepType)) {
    throw new EngineError(
      'STEP_UNSUPPORTED',
      `Step "${step.type}" cannot run in E2eStepRunner (supported: act, assert, login, screenshot, signup, verify_otp, verify_link, files)`,
      { stage: 'dispatch' },
    );
  }
  const title = (step.title ?? '').trim();
  if (!title && stepType !== 'login') {
    throw new EngineError('STEP_UNSUPPORTED', `Step ${stepOrdinal} ("${step.type}") has no instruction`, {
      stage: 'dispatch',
    });
  }
  const verifyEntry = stepType === 'assert' ? job.verify?.find((v) => v.position === stepOrdinal) : undefined;
  const evidence = stepType === 'assert' ? verifyEvidence(title, verifyEntry) : undefined;
  const rawSelector = (step as { selector?: unknown }).selector;
  const selector = typeof rawSelector === 'string' && rawSelector.trim() ? rawSelector.trim() : undefined;
  return {
    type: stepType as PlainStepType,
    title: title || 'Log in with the test user',
    ...(evidence ? { evidence } : {}),
    ...(selector ? { selector } : {}),
  };
}

function normalizeSubstepSource(raw: string | undefined): StepSubstepSource {
  return raw && VALID_SUBSTEP_SOURCES.has(raw) ? (raw as StepSubstepSource) : 'other';
}

function mapSubstepOutcome(raw: string | undefined): StepRunEventV2['outcome'] {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === 'passed' || lower === 'pass' || lower === 'ok') return 'PASSED';
  if (lower === 'failed' || lower === 'fail') return 'FAILED';
  if (lower === 'blocked') return 'BLOCKED';
  if (lower === 'skipped' || lower === 'cancelled') return 'SKIPPED';
  if (lower === 'error' || lower === 'timed-out') return 'ERROR';
  return null;
}

/**
 * Converts a parsed `@@QAARMY_SUBSTEP@@` line into a `run-event.v2` event scoped to `stepId` + `attempt`.
 */
export function liveSubstepToRunEventV2(
  parsed: ExploreSubstepEvent,
  meta: {
    readonly runId: string;
    readonly stepId: string;
    readonly attempt: number;
    readonly sequence: number;
    readonly recordingStartEpochMs: number;
    readonly nowEpochMs: number;
    readonly stepType: TestStep['type'];
    readonly secrets?: readonly (string | undefined)[];
  },
): StepRunEventV2 {
  const { payload } = parsed;
  const source = normalizeSubstepSource(payload.source);
  const offsetMs = replayOffsetFrom(meta.recordingStartEpochMs, meta.nowEpochMs);
  const patterns = secretPatterns(meta.secrets ?? []);
  const clean = (value: string | undefined): string | undefined => {
    if (!value) return undefined;
    const redacted = redactLogLine(value);
    return patterns.length > 0 ? scrubText(redacted, patterns) : redacted;
  };

  const summary = clean(parsed.label) ?? 'Substep';
  const reasoning = clean(payload.reasoning);
  const screenDiff = clean(payload.screen_diff);
  const isAssertion = meta.stepType === 'assert' && (source === 'check' || payload.tag === 'check');
  const kind: 'action' | 'assertion' = isAssertion ? 'assertion' : 'action';
  const identity = `${meta.stepId}:a${meta.attempt}:e2e:${meta.sequence}`;
  const outcome = mapSubstepOutcome(payload.status);
  const phase: 'STARTED' | 'COMPLETED' = parsed.phase === 'activity' || !outcome ? 'STARTED' : 'COMPLETED';

  const substepFacts: StepSubstepFacts = {
    source,
    ...(payload.tag ? { tag: payload.tag } : {}),
    ...(payload.code ? { code: payload.code } : {}),
    ...(payload.took_ms !== undefined ? { tookMs: payload.took_ms } : {}),
    ...(payload.tokens ? { tokens: payload.tokens } : {}),
    ...(payload.cache_read_tokens !== undefined ? { cacheReadTokens: payload.cache_read_tokens } : {}),
    ...(payload.cache_write_tokens !== undefined ? { cacheWriteTokens: payload.cache_write_tokens } : {}),
    ...(screenDiff ? { screenDiff } : {}),
    ...(payload.live_activity ? { liveActivity: payload.live_activity } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(payload.decision ? { decision: payload.decision } : {}),
  };

  const safePayload: Record<string, unknown> = {
    summary,
    source: substepFacts.source,
    ...(substepFacts.tag ? { tag: substepFacts.tag } : {}),
    ...(substepFacts.code ? { code: substepFacts.code } : {}),
    ...(substepFacts.tookMs !== undefined ? { took_ms: substepFacts.tookMs } : {}),
    ...(substepFacts.tokens ? { tokens: substepFacts.tokens } : {}),
    ...(substepFacts.cacheReadTokens !== undefined ? { cache_read_tokens: substepFacts.cacheReadTokens } : {}),
    ...(substepFacts.cacheWriteTokens !== undefined ? { cache_write_tokens: substepFacts.cacheWriteTokens } : {}),
    ...(substepFacts.screenDiff ? { screen_diff: substepFacts.screenDiff } : {}),
    ...(substepFacts.liveActivity ? { live_activity: substepFacts.liveActivity } : {}),
    ...(substepFacts.reasoning ? { reasoning: substepFacts.reasoning } : {}),
    ...(substepFacts.decision ? { decision: substepFacts.decision } : {}),
    ...(payload.tools && payload.tools.length > 0 ? { tools: payload.tools } : {}),
    ...(payload.memory ? { memory: payload.memory } : {}),
    ...(payload.policy ? { policy: payload.policy } : {}),
    ...(payload.hitl ? { hitl: payload.hitl } : {}),
  };

  const eventType =
    kind === 'assertion'
      ? 'ASSERT'
      : source === 'navigation'
        ? 'NAVIGATE'
        : source === 'engine'
          ? 'CLICK'
          : 'WAIT';

  return {
    schemaVersion: 'run-event.v2',
    eventId: `${identity}:${phase.toLowerCase()}`,
    runId: meta.runId,
    attempt: meta.attempt,
    elapsedMs: offsetMs,
    replayOffsetMs: offsetMs,
    kind,
    type: eventType,
    phase,
    outcome,
    correlation: {
      stepId: meta.stepId,
      actionId: kind === 'action' ? identity : null,
      assertionId: kind === 'assertion' ? identity : null,
    },
    safePayload,
    substepFacts,
  };
}

export interface ClassifiedE2eStepOutcome {
  readonly status: StepAttemptStatus;
  readonly failureCode?: StepAttemptFailureCode;
  readonly reason?: string;
}

const BUDGET_CODE_RE = /^(?:STEP_BUDGET_EXHAUSTED|BUDGET_EXHAUSTED|MAX_TURNS_EXCEEDED|TURN_BUDGET_EXHAUSTED|ACTION_BUDGET_EXHAUSTED)$/;
const BUDGET_MSG_RE = /\b(?:step[_ ]budget|budget[_ ]exhausted|max(?:imum)?\s+(?:turns|steps|actions)|exhausted\s+its\s+.*budget)\b/i;
const NOT_ACTIONABLE_CODE_RE = /^(?:NOT_ACTIONABLE|LOCATOR_NOT_FOUND|ELEMENT_NOT_FOUND|TARGET_NOT_FOUND|TARGET_OBSCURED|ACTION_NOT_POSSIBLE|NO_MATCHING_ELEMENT|BLOCKED)$/;
const NOT_ACTIONABLE_MSG_RE = /\b(?:not[_ ]actionable|could not find|unable to interact|cannot interact|canvas|webgl|not clickable|obscured|no matching element)\b/i;
const POLICY_CODE_RE = /^(?:POLICY_DENIED|ORIGIN_POLICY_BLOCKED|NAVIGATION_DENIED)$/;
/** The judge saw too little to decide. The screen never contradicted the check, so it is no verdict about the product. */
const INCONCLUSIVE_CODE_RE = /^ASSERTION_INCONCLUSIVE$/;
const POLICY_MSG_RE = /\b(?:policy[_ ]denied|cross-origin|origin.*blocked)\b/i;
const TIMEOUT_CODE_RE = /^(?:STEP_TIMEOUT|E2E_STEP_TIMEOUT|TIMEOUT)$/;
const TIMEOUT_MSG_RE = /\b(?:exceeded its \d+\s*ms timeout|step[_ ]timeout|timed out)\b/i;

/**
 * Classifies an e2e single-step report failure into `StepAttemptSummary` status + failureCode,
 * strictly distinguishing actionable/budget blocks (`BLOCKED`: `NOT_ACTIONABLE` / `STEP_BUDGET_EXHAUSTED`)
 * from evaluated product assertions (`FAILED`: `ASSERTION_FAILED`, D16 never retried).
 */
export function classifyE2eStepFailure(input: {
  readonly stepType: TestStep['type'];
  readonly reportStatus?: ReportStep['status'] | 'passed' | 'failed' | 'blocked';
  readonly verdict?: 'PASS' | 'FAILED' | 'BLOCKED';
  readonly error?: Pick<ReportError, 'code' | 'message'> | null;
  readonly message?: string | null;
}): ClassifiedE2eStepOutcome {
  const code = (input.error?.code ?? '').trim().toUpperCase();
  const message = (input.error?.message ?? input.message ?? '').trim();

  // D16: Explicit ASSERTION_FAILED code ALWAYS wins, regardless of words inside the assertion message.
  if (code === 'ASSERTION_FAILED') {
    return { status: 'FAILED', failureCode: 'ASSERTION_FAILED', ...(message ? { reason: message } : {}) };
  }

  if (INCONCLUSIVE_CODE_RE.test(code)) {
    return { status: 'BLOCKED', failureCode: 'ASSERTION_INCONCLUSIVE', ...(message ? { reason: message } : {}) };
  }

  // Explicit structured non-assertion error codes / report statuses take precedence next.
  if (BUDGET_CODE_RE.test(code)) {
    return { status: 'BLOCKED', failureCode: 'STEP_BUDGET_EXHAUSTED', ...(message ? { reason: message } : {}) };
  }
  if (POLICY_CODE_RE.test(code)) {
    return { status: 'BLOCKED', failureCode: 'POLICY_DENIED', ...(message ? { reason: message } : {}) };
  }
  if (TIMEOUT_CODE_RE.test(code) || input.reportStatus === 'timed-out' || isRunnerTimeout({ code, message })) {
    return { status: 'BLOCKED', failureCode: 'STEP_TIMEOUT', ...(message ? { reason: message } : {}) };
  }
  if (NOT_ACTIONABLE_CODE_RE.test(code) || input.reportStatus === 'blocked' || input.verdict === 'BLOCKED') {
    return { status: 'BLOCKED', failureCode: 'NOT_ACTIONABLE', ...(message ? { reason: message } : {}) };
  }

  // Any other code on a check is the runner's own trouble (a screen it could not read, a browser that went
  // away). The product was never found wrong, so it is no failure of the product.
  if (input.stepType === 'assert' && code) {
    return {
      status: 'BLOCKED',
      failureCode: 'ASSERTION_INCONCLUSIVE',
      reason: `This check could not be settled, so it is not counted against the site. ${message || code}`,
    };
  }

  // D16: For an assert step without an explicit non-assertion error code, NEVER let freeform
  // message regexes (e.g. "Verify no 'Request timed out' banner appears") reclassify FAILED as BLOCKED.
  if (input.stepType === 'assert') {
    return { status: 'FAILED', failureCode: 'ASSERTION_FAILED', ...(message ? { reason: message } : {}) };
  }

  // Non-assert steps (e.g. act) with generic/missing error code fall back to message diagnostics.
  if (BUDGET_MSG_RE.test(message)) {
    return { status: 'BLOCKED', failureCode: 'STEP_BUDGET_EXHAUSTED', ...(message ? { reason: message } : {}) };
  }
  if (POLICY_MSG_RE.test(message)) {
    return { status: 'BLOCKED', failureCode: 'POLICY_DENIED', ...(message ? { reason: message } : {}) };
  }
  if (TIMEOUT_MSG_RE.test(message)) {
    return { status: 'BLOCKED', failureCode: 'STEP_TIMEOUT', ...(message ? { reason: message } : {}) };
  }
  if (NOT_ACTIONABLE_MSG_RE.test(message)) {
    return { status: 'BLOCKED', failureCode: 'NOT_ACTIONABLE', ...(message ? { reason: message } : {}) };
  }
  return { status: 'FAILED', failureCode: 'ASSERTION_FAILED', ...(message ? { reason: message } : {}) };
}

/**
 * Selects the primary report step for failure classification.
 * Always prefers the LAST non-passed, non-cancelled step so `settledOnWeb`'s terminal
 * `agent.assert` verdict wins over a caught `agent.waitFor` deadline (`POLICY_DENIED`).
 */
export function findPrimaryReportStep(report: Report): ReportStep | undefined {
  const testResult =
    report.run.results.find((r) => r.kind === 'test' && r.selected !== false) ??
    report.run.results.find((r) => r.kind === 'test');
  const attempt = testResult?.attempts.at(-1);
  if (!attempt?.steps?.length) return undefined;
  const steps = attempt.steps;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const s = steps[i]!;
    if (s.status !== 'passed' && s.status !== 'cancelled') return s;
  }
  return (
    steps.find((s) => s.kind === 'agent' || s.api?.startsWith('agent.') || s.api?.startsWith('expect.')) ??
    steps.at(-1)
  );
}

function extractObservedUrl(report: Report): string | undefined {
  const testResult =
    report.run.results.find((r) => r.kind === 'test' && r.selected !== false) ??
    report.run.results.find((r) => r.kind === 'test');
  const steps = testResult?.attempts.at(-1)?.steps ?? [];
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const loc = steps[i]?.screen?.location?.trim();
    if (loc) return loc;
  }
  return undefined;
}

interface StepServerResponse {
  readonly id?: string;
  readonly ok?: boolean;
  readonly observedUrl?: string | null;
  readonly durationMs?: number;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  /** The frame a second look decided the check on, relative to the session's output (e2e/web/lib/second-look.ts). */
  readonly decidedOn?: string;
}

/** A judged frame's path as the step server gives it; nothing else is read from disk on its word. */
const JUDGED_FRAME_RE = /^judged\/[0-9a-f]{64}\.jpg$/;

interface PersistentE2eSessionCache {
  readonly dir: string;
  readonly loadedSha?: string;
  readonly scope: { readonly workspaceId: string; readonly projectId: string; readonly testId: string };
}

interface PersistentE2eSession {
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly socketPath: string;
  readonly outDir: string;
  readonly logDir: string;
  readonly abort: () => void;
  readonly exited: Promise<number | null>;
  readonly cache?: PersistentE2eSessionCache;
  readonly strictReplay: boolean;
  readonly mail?: MailSocket;
  /** Adds what the inbox gave out to the step that is running. */
  onMail: (() => void) | null;
  exitCode: number | null | undefined;
  hasFailure: boolean;
  ready: boolean;
  onLine: ((line: string) => void) | null;
  scrub: (text: string | undefined) => string | undefined;
  socket: Socket | null;
  pending: Map<string, { resolve: (res: StepServerResponse) => void; reject: (err: Error) => void }>;
  reqSeq: number;
  stderrTail: string;
}

function safeCachePathSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'unknown';
}

async function waitForExitWithTimeout(exited: Promise<number | null>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      exited,
      new Promise<void>((res) => {
        timer = setTimeout(res, ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class E2eStepRunner implements StepRunnerPort {
  readonly runner = 'e2e' as const;
  readonly #o: E2eStepRunnerOptions;
  readonly #now: () => number;
  readonly #sessions = new Map<string, PersistentE2eSession>();

  constructor(options: E2eStepRunnerOptions) {
    this.#o = options;
    this.#now = options.now ?? (() => Date.now());
  }

  #usePersistentServer(): boolean {
    if (this.#o.persistentServer === true) return true;
    if (this.#o.persistentServer === false) return false;
    return !this.#o.spawn;
  }

  async closeSession(sessionId: string, options?: { readonly saveCache?: boolean }): Promise<void> {
    const entry = this.#sessions.get(sessionId);
    if (!entry) return;
    this.#sessions.delete(sessionId);
    entry.onLine = null;
    if (entry.pending.size > 0) {
      entry.hasFailure = true;
    }
    for (const waiter of entry.pending.values()) {
      waiter.reject(new EngineError('CANCELLED', 'Step server session closed', { stage: 'execute' }));
    }
    entry.pending.clear();
    try {
      if (entry.exitCode === undefined && entry.socket && !entry.socket.destroyed) {
        // Half-close the write side so the step server can send its close reply and exit cleanly
        // (destroying the socket immediately triggers EPIPE in the child and prevents e2e from
        // settling and writing its action cache recordings).
        entry.socket.end(`${JSON.stringify({ cmd: 'close', id: 'close' })}\n`);
      }
    } catch {
      // Ignore broken pipe on close.
    }
    if (entry.exitCode === undefined) {
      await waitForExitWithTimeout(entry.exited, 5_000);
    }
    if (entry.exitCode === undefined) {
      entry.abort();
      const pgidRaw = await readFile(join(entry.logDir, RUNNER_PGID_FILE), 'utf8').catch(() => '');
      const pgid = Number(pgidRaw.trim());
      if (Number.isInteger(pgid) && pgid > 1) {
        try {
          process.kill(-pgid, 'SIGTERM');
        } catch {
          // Already gone.
        }
      }
      await waitForExitWithTimeout(entry.exited, 2_000);
      if (entry.exitCode === undefined && Number.isInteger(pgid) && pgid > 1) {
        try {
          process.kill(-pgid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
    }
    await rm(join(entry.logDir, RUNNER_PGID_FILE), { force: true }).catch(() => {});
    try {
      entry.socket?.destroy();
    } catch {
      // Ignore destroy errors.
    }
    if (entry.cache) {
      try {
        const shouldSave =
          (options?.saveCache ?? true) &&
          entry.exitCode === 0 &&
          !entry.strictReplay &&
          !entry.hasFailure &&
          Boolean(this.#o.e2eCache);
        if (shouldSave && this.#o.e2eCache) {
          const packed = await packE2eCacheDir(entry.cache.dir, {
            testId: entry.cache.scope.testId,
            skipSecretFiles: true,
          });
          if (packed.fileCount > 0 && packed.sha256 !== entry.cache.loadedSha) {
            await this.#o.e2eCache.save({
              workspaceId: entry.cache.scope.workspaceId,
              projectId: entry.cache.scope.projectId,
              testId: entry.cache.scope.testId,
              bundle: packed.bundle,
              sha256: packed.sha256,
              fileCount: packed.fileCount,
              totalBytes: packed.totalBytes,
            });
          }
        }
      } catch (error) {
        console.warn(`qa-army-platform worker: session ${sessionId} .e2e/cache save skipped: ${String(error).slice(0, 200)}`);
      } finally {
        await rm(entry.cache.dir, { recursive: true, force: true }).catch(() => {});
      }
    }
    await entry.mail?.close().catch(() => {});
    await rm(entry.sessionDir, { recursive: true, force: true }).catch(() => {});
    await rm(entry.socketPath, { force: true }).catch(() => {});
  }

  async closeAll(): Promise<void> {
    const ids = [...this.#sessions.keys()];
    await Promise.all(ids.map((id) => this.closeSession(id, { saveCache: false }).catch(() => {})));
  }

  async #ensurePersistentSession(params: {
    readonly session: StepAttemptInput['session'];
    readonly job: StepAttemptInput['job'];
    readonly projectDir: string;
    readonly testFile: string;
    readonly resolved: { readonly cdpEndpoint: string; readonly vercelBypassSecret?: string };
    readonly user?: TestUser;
    readonly logDir: string;
    /** The session's steps each have their own short limit (an exploration). */
    readonly shortSteps: boolean;
    readonly onLine: (line: string) => void;
    readonly onMail: () => void;
    readonly scrub: (text: string | undefined) => string | undefined;
  }): Promise<PersistentE2eSession> {
    const existing = this.#sessions.get(params.session.sessionId);
    if (existing && existing.exitCode === undefined && existing.ready && existing.socket && !existing.socket.destroyed) {
      existing.onLine = params.onLine;
      existing.onMail = params.onMail;
      existing.scrub = params.scrub;
      return existing;
    }
    if (existing) {
      await this.closeSession(params.session.sessionId, { saveCache: false }).catch(() => {});
    }

    const safeSessionId = params.session.sessionId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64);
    const sessionDir = join(params.projectDir, '.e2e', 'qaarmy-sessions', safeSessionId);
    const outDir = join(sessionDir, 'out');
    // Keep the Unix socket path short (< 104 bytes on macOS sun_path limit).
    const sockHash = createHash('sha256').update(`${params.session.sessionId}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 16);
    const socketPath = join(tmpdir(), `qa-e2e-${sockHash}.sock`);
    await rm(sessionDir, { recursive: true, force: true }).catch(() => {});
    await mkdir(outDir, { recursive: true });

    let cache: PersistentE2eSessionCache | undefined;
    if (this.#o.e2eCache && params.job.teamId && params.job.projectId && params.job.testId) {
      const scope = {
        workspaceId: params.job.teamId,
        projectId: params.job.projectId,
        testId: params.job.testId,
      };
      const cacheDir = join(
        this.#o.workDir,
        'e2e-cache',
        safeCachePathSegment(scope.workspaceId),
        safeCachePathSegment(scope.testId),
        `${safeCachePathSegment(params.job.runId)}-${Date.now()}-${sockHash.slice(0, 6)}`,
      );
      await mkdir(cacheDir, { recursive: true });
      let loadedSha: string | undefined;
      try {
        const cached = await this.#o.e2eCache.load(scope);
        if (cached) {
          await unpackE2eCacheBundle(cached.bundle, cached.sha256, cacheDir);
          loadedSha = cached.sha256;
        }
      } catch (error) {
        console.warn(`qa-army-platform worker: run ${params.job.runId} .e2e/cache restore skipped: ${String(error).slice(0, 200)}`);
        await rm(cacheDir, { recursive: true, force: true }).catch(() => {});
        await mkdir(cacheDir, { recursive: true });
      }
      cache = { dir: cacheDir, ...(loadedSha ? { loadedSha } : {}), scope };
    }

    const planFile = join(sessionDir, 'plan.json');
    const planDoc: PlainLanguagePlan = {
      key: `${params.job.testId ?? params.job.runId}__session`,
      context: params.job.agentContext?.trim() || null,
      steps: [],
      ...(params.job.projectId ? { projectId: params.job.projectId } : {}),
      ...(params.job.capturePolicy ? { capturePolicy: params.job.capturePolicy } : {}),
    };
    await writeFile(planFile, JSON.stringify(planDoc, null, 2), 'utf8');

    const inbox = params.user?.inbox;
    const mail = inbox
      ? await serveSignupMail(inbox, {
          siteUrl: params.job.targetUrl ?? params.session.targetOrigin,
          onValue: () => {
            this.#o.addSecrets?.(params.session.sessionId, inbox.values);
            entry.onMail?.();
          },
          onWait: () => entry.onLine?.('waiting for the sign-up email'),
        })
      : undefined;

    const scrubEnvFn = this.#o.scrubEnv ?? defaultScrubEnv;
    const baseEnv = withModelTier(scrubEnvFn({ ...process.env, ...this.#o.env }), params.job.teamId, {
      ...(params.job.modelTier ? { explicitTier: params.job.modelTier } : {}),
      ...(params.job.targetUrl ? { targetUrl: params.job.targetUrl } : {}),
      ...(params.job.agentModel ? { agentModel: params.job.agentModel } : {}),
      ...(params.job.agentEffort ? { agentEffort: params.job.agentEffort } : {}),
    });
    const e2eArgs = [
      'run',
      '--target',
      WEB_TARGET,
      '--workers',
      '1',
      '--retries',
      '0',
      '--ai-trace',
      ...(params.job.strictReplay ? ['--strict-cache'] : []),
      relative(params.projectDir, params.testFile),
    ];
    const resolvedCmd = resolveE2eCommand(
      params.projectDir,
      e2eArgs,
      {
        ...baseEnv,
        // One small action against the clock. What to do next is the planner's call, unless the job pinned its own effort.
        ...(params.shortSteps && !params.job.agentEffort
          ? { QAARMY_AGENT_EFFORT: baseEnv.QAARMY_EXPLORE_EFFORT?.trim() || 'low' }
          : {}),
        QAARMY_TARGET_URL: params.job.targetUrl ?? params.session.targetOrigin,
        QAARMY_CDP_ENDPOINT: params.resolved.cdpEndpoint,
        QAARMY_STEP_SLICE: '1',
        QAARMY_STEP_SERVER_SOCKET: socketPath,
        ...(cache ? { E2E_CACHE_DIR: cache.dir } : {}),
        ...(params.job.teamId && params.job.projectId
          ? { QAARMY_APP_IDENTITY: `${params.job.teamId}/${params.job.projectId}` }
          : {}),
        QAARMY_VIEWPORT: webViewportEnv(params.session.viewport),
        ...(params.resolved.vercelBypassSecret ? { QAARMY_VERCEL_BYPASS_SECRET: params.resolved.vercelBypassSecret } : {}),
        QAARMY_PLAN_FILE: planFile,
        QAARMY_LIVE_SUBSTEPS: '1',
        QAARMY_VIDEO: 'off',
        QAARMY_LIVE_VIEW: 'off',
        QAARMY_JOURNEY_TIMEOUT_MS: '900000',
        QAARMY_STEP_TIMEOUT_MS: String(this.#o.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS),
        E2E_OUTPUT: outDir,
        ...(params.user
          ? {
              QAARMY_USER_EMAIL: params.user.email,
              QAARMY_USER_PASSWORD: params.user.password,
              [SIGN_IN_ORIGINS_ENV]: JSON.stringify(params.user.origins ?? []),
              ...(params.user.otp ? { QAARMY_USER_OTP: params.user.otp } : {}),
              ...(mail ? { [MAIL_SOCKET_ENV]: mail.path } : {}),
            }
          : {}),
        E2E_TELEMETRY_DISABLED: '1',
        DO_NOT_TRACK: '1',
      },
      { customSpawner: Boolean(this.#o.spawn) },
    );

    let resolveReady!: () => void;
    let rejectReady!: (err: Error) => void;
    const readyPromise = new Promise<void>((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });
    const serverAbort = new AbortController();
    let entry!: PersistentE2eSession;
    const handleLine = (line: string) => {
      if (line.includes('qaarmy:step-server-ready')) {
        entry.ready = true;
        resolveReady();
        return;
      }
      const cleanLine = entry.scrub(line) ?? line;
      entry.stderrTail = `${entry.stderrTail}\n${cleanLine}`.slice(-2_000);
      entry.onLine?.(line);
    };

    const runSpawn = this.#o.spawn ?? pgidRecordingSpawn(spawnRunner);
    let spawnPromise: Promise<number>;
    try {
      spawnPromise = runSpawn(resolvedCmd.cmd, resolvedCmd.args, {
        cwd: params.projectDir,
        env: resolvedCmd.env,
        signal: serverAbort.signal,
        logFile: join(params.logDir, 'runner.log'),
        graceMs: this.#o.graceMs ?? 2_000,
        onLine: handleLine,
      });
    } catch (err) {
      await mail?.close().catch(() => {});
      if (cache) await rm(cache.dir, { recursive: true, force: true }).catch(() => {});
      await rm(sessionDir, { recursive: true, force: true }).catch(() => {});
      await rm(socketPath, { force: true }).catch(() => {});
      throw err;
    }

    entry = {
      sessionId: params.session.sessionId,
      sessionDir,
      socketPath,
      outDir,
      logDir: params.logDir,
      abort: () => serverAbort.abort(),
      exited: spawnPromise.then(
        (code) => {
          entry.exitCode = code ?? -1;
          for (const waiter of entry.pending.values()) {
            waiter.reject(new EngineError('E2E_STEP_SERVER_EXITED', `Persistent e2e step server exited (${code})`, {
              stage: 'execute',
              retryable: true,
            }));
          }
          entry.pending.clear();
          return code;
        },
        (err) => {
          entry.exitCode = -1;
          for (const waiter of entry.pending.values()) waiter.reject(err);
          entry.pending.clear();
          return -1;
        },
      ),
      ...(cache ? { cache } : {}),
      strictReplay: Boolean(params.job.strictReplay),
      ...(mail ? { mail } : {}),
      onMail: params.onMail,
      exitCode: undefined,
      hasFailure: false,
      ready: false,
      onLine: params.onLine,
      scrub: params.scrub,
      socket: null,
      pending: new Map(),
      reqSeq: 0,
      stderrTail: '',
    };
    this.#sessions.set(params.session.sessionId, entry);

    const readyTimer = setTimeout(() => {
      const safeTail = entry.scrub(entry.stderrTail.slice(-400)) ?? '';
      rejectReady(new EngineError('E2E_STEP_SERVER_TIMEOUT', `Persistent e2e step server did not become ready within 45s (stderr: ${safeTail})`, {
        stage: 'setup',
        retryable: true,
      }));
    }, 45_000);
    readyTimer.unref?.();

    entry.exited.then((code) => {
      if (!entry.ready) {
        const safeTail = entry.scrub(entry.stderrTail.slice(-400)) ?? '';
        rejectReady(new EngineError('E2E_STEP_SERVER_EXITED', `Persistent e2e step server exited before ready (code ${code}): ${safeTail}`, {
          stage: 'setup',
          retryable: true,
        }));
      }
    });

    try {
      await readyPromise;
      const socket = await new Promise<Socket>((res, rej) => {
        const s = createConnection(socketPath);
        const onConnect = () => {
          s.off('error', onConnectError);
          res(s);
        };
        const onConnectError = (err: Error) => {
          s.off('connect', onConnect);
          rej(err);
        };
        s.once('connect', onConnect);
        s.once('error', onConnectError);
      });
      entry.socket = socket;
      const failPendingOnSocketDrop = (reason: string) => {
        if (entry.pending.size === 0) return;
        entry.hasFailure = true;
        const err = new EngineError('E2E_STEP_SERVER_EXITED', reason, { stage: 'execute', retryable: true });
        for (const waiter of entry.pending.values()) waiter.reject(err);
        entry.pending.clear();
      };
      socket.on('error', (err) => {
        failPendingOnSocketDrop(`Persistent e2e step server socket error: ${err.message}`);
      });
      socket.on('close', () => {
        failPendingOnSocketDrop('Persistent e2e step server socket closed unexpectedly');
      });
      const rlSock = createInterface({ input: socket, crlfDelay: Infinity });
      rlSock.on('line', (line) => {
        if (!line.trim()) return;
        let parsed: StepServerResponse;
        try {
          parsed = JSON.parse(line) as StepServerResponse;
        } catch {
          return;
        }
        const waiter = parsed.id ? entry.pending.get(parsed.id) : undefined;
        if (waiter && parsed.id) {
          entry.pending.delete(parsed.id);
          waiter.resolve(parsed);
        }
      });
      return entry;
    } catch (err) {
      await this.closeSession(params.session.sessionId, { saveCache: false }).catch(() => {});
      throw err;
    } finally {
      clearTimeout(readyTimer);
    }
  }

  async #runStepPersistent(params: {
    readonly input: StepAttemptInput;
    readonly context: StepRunnerContext;
    readonly plainStep: PlainStep & { selector?: string };
    readonly projectDir: string;
    readonly testFile: string;
    readonly resolved: { readonly cdpEndpoint: string; readonly vercelBypassSecret?: string };
    readonly user?: TestUser;
    readonly livePage: Page | null;
    readonly isLastStep: boolean;
    readonly startedEpochMs: number;
    readonly replayStartOffsetMs: number;
    readonly stepSnapshot: Record<string, unknown>;
    readonly emit: (event: Omit<StepRunEventV2, 'schemaVersion' | 'runId' | 'attempt'>) => Promise<void>;
    readonly scrub: (text: string | undefined) => string | undefined;
    readonly secrets: Array<string | undefined>;
    readonly logDir: string;
  }): Promise<StepAttemptSummary> {
    const { input, context, plainStep, livePage, startedEpochMs, replayStartOffsetMs, stepSnapshot, emit, scrub, secrets } = params;
    const { session, job, step, stepId, stepOrdinal, attempt } = input;
    const assertJudgedFrom: StepJudgedFrom | undefined =
      step.type === 'assert'
        ? { screenshot: true, dom: Boolean(plainStep.evidence?.dom), degraded: null, logs: null }
        : undefined;
    const activityCollector = new Map<string, StepAttemptActivity>();
    let substepSeq = 0;
    let eventChain: Promise<void> = Promise.resolve();
    const queueEvent = (event: StepRunEventV2) => {
      recordEventActivity(activityCollector, event, assertJudgedFrom);
      eventChain = eventChain.then(() => Promise.resolve(context.onEvent?.(event))).catch(() => {});
    };
    const onLine = (line: string) => {
      if (line.startsWith(LIVE_SUBSTEP_PREFIX)) {
        const parsed = parseLiveSubstepLine(line, { exploreRunId: job.runId, runId: job.runId });
        if (parsed) {
          substepSeq += 1;
          queueEvent(liveSubstepToRunEventV2(parsed, {
            runId: job.runId,
            stepId,
            attempt,
            sequence: substepSeq,
            recordingStartEpochMs: session.recordingStartEpochMs,
            nowEpochMs: this.#now(),
            stepType: step.type,
            secrets,
          }));
          context.onProgress?.(`e2e step ${stepOrdinal}: ${(scrub(parsed.label) ?? parsed.label).slice(0, 120)}`);
          return;
        }
      }
      context.onProgress?.(scrub(line) ?? line);
    };

    const entry = await this.#ensurePersistentSession({
      session,
      job,
      projectDir: params.projectDir,
      testFile: params.testFile,
      resolved: params.resolved,
      user: params.user,
      logDir: params.logDir,
      shortSteps: context.timeoutMs !== undefined,
      onLine,
      onMail: () => secrets.push(...(params.user?.inbox?.values ?? []).filter((value) => !secrets.includes(value))),
      scrub,
    });

    const reqId = `req-${++entry.reqSeq}`;
    const limitMs = context.timeoutMs;
    // The wait for the mail is not the step's own time.
    const mailMs = params.user?.inbox && waitsForMail(step) ? MAIL_WAIT_MS : 0;
    const timeoutMs = Math.min(
      (this.#o.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS) + mailMs,
      limitMs ? limitMs + (entry.reqSeq === 1 ? FIRST_OPEN_GRACE_MS : STEP_LIMIT_GRACE_MS) : Infinity,
    );
    const response = await new Promise<StepServerResponse>((res, rej) => {
      const timer = setTimeout(() => {
        entry.pending.delete(reqId);
        rej(new EngineError('STEP_TIMEOUT', `e2e step ${stepOrdinal} timed out after ${timeoutMs}ms`, { stage: 'execute' }));
      }, timeoutMs);
      timer.unref?.();
      const onAbort = () => {
        clearTimeout(timer);
        entry.hasFailure = true;
        entry.pending.delete(reqId);
        rej(new EngineError('CANCELLED', 'The step was cancelled', { stage: 'execute' }));
      };
      if (context.signal) {
        if (context.signal.aborted) {
          clearTimeout(timer);
          entry.hasFailure = true;
          rej(new EngineError('CANCELLED', 'The step was cancelled', { stage: 'execute' }));
          return;
        }
        context.signal.addEventListener('abort', onAbort, { once: true });
      }
      entry.pending.set(reqId, {
        resolve: (val) => {
          clearTimeout(timer);
          context.signal?.removeEventListener('abort', onAbort);
          res(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          context.signal?.removeEventListener('abort', onAbort);
          rej(err);
        },
      });
      entry.socket!.write(`${JSON.stringify({ cmd: 'step', id: reqId, stepOrdinal, step: plainStep, isLastStep: params.isLastStep, ...(limitMs ? { timeoutMs: limitMs } : {}) })}\n`);
    }).catch(async (err) => {
      entry.hasFailure = true;
      if (err instanceof EngineError && err.code === 'STEP_TIMEOUT') {
        await this.closeSession(session.sessionId, { saveCache: false }).catch(() => {});
        return { ok: false, errorCode: 'STEP_TIMEOUT', errorMessage: err.message } as StepServerResponse;
      }
      throw err;
    });
    await eventChain;

    let screenshotKey: string | undefined;
    if (livePage && typeof livePage.screenshot === 'function') {
      const shotBytes = await livePage.screenshot({ type: 'png' }).catch(() => null);
      if (shotBytes && shotBytes.byteLength > 0) {
        this.#o.recordFallbackFrame?.(session.sessionId, shotBytes);
        const key = `step-${stepOrdinal}-a${attempt}.png`;
        await this.#o.evidence.put(job.teamId, job.runId, key, shotBytes, { mediaType: 'image/png' }).then(() => {
          screenshotKey = key;
        }).catch(() => {
          screenshotKey = undefined;
        });
      }
    }

    // A check decided on a screen from earlier in the Run, or further down the page, shows that screen.
    if (response.decidedOn && JUDGED_FRAME_RE.test(response.decidedOn)) {
      const frame = await jpegToPng(join(entry.outDir, response.decidedOn));
      const key = `step-${stepOrdinal}-a${attempt}-judged.png`;
      if (frame) {
        await this.#o.evidence.put(job.teamId, job.runId, key, frame, { mediaType: 'image/png' }).then(() => {
          screenshotKey = key;
        }).catch(() => {});
      }
    }

    const seenUrl = (response.observedUrl ?? (typeof livePage?.url === 'function' ? livePage.url() : undefined)) || undefined;
    // After a sign-up's link the address can carry its token, or a new one, so only the page is kept.
    const observedUrl = params.user?.inbox ? scrub(seenUrl?.replace(/[?#].*$/, '')) : seenUrl;
    let status: StepAttemptStatus = 'PASSED';
    let failureCode: StepAttemptFailureCode | undefined;
    let reason: string | undefined;
    if (!response.ok) {
      entry.hasFailure = true;
      const modelInfra = classifyModelInfrastructureError({
        code: response.errorCode,
        message: response.errorMessage,
      });
      if (modelInfra) {
        throw new EngineError(
          modelInfra.code,
          scrub(response.errorMessage) ?? response.errorMessage ?? modelInfra.code,
          { stage: 'execute', retryable: modelInfra.retryable },
        );
      }
      const outcome = classifyE2eStepFailure({
        stepType: step.type,
        // The step server passes on every code e2e gives, so an error without one is an exception of the runner's.
        error: { code: response.errorCode ?? 'E2E_STEP_ERROR', message: response.errorMessage ?? '' },
        message: response.errorMessage,
      });
      status = outcome.status;
      failureCode = outcome.failureCode;
      reason = scrub(outcome.reason ?? response.errorMessage ?? undefined);
    }

    const endedEpochMs = this.#now();
    const durationMs = Math.max(0, endedEpochMs - startedEpochMs);
    const replayEndOffsetMs = replayOffsetFrom(session.recordingStartEpochMs, endedEpochMs);
    const { activities, modelCallCount } = finalizeE2eActivities(activityCollector, {
      stepType: step.type,
      title: step.title?.trim() || `Step ${stepOrdinal}`,
      status,
      ...(failureCode ? { failureCode } : {}),
      ...(reason ? { reason } : {}),
      durationMs,
      replayEndOffsetMs,
      ...(assertJudgedFrom ? { judgedFrom: assertJudgedFrom } : {}),
    });
    await emit({
      eventId: `${stepId}:a${attempt}:completed`,
      elapsedMs: replayEndOffsetMs,
      replayOffsetMs: replayEndOffsetMs,
      kind: 'step.state',
      type: 'COMPLETED',
      phase: 'COMPLETED',
      outcome: status,
      correlation: { stepId, actionId: null, assertionId: null },
      safePayload: {
        ...stepSnapshot,
        ...(failureCode ? { failure_code: failureCode } : {}),
        ...(reason ? { reason } : {}),
      },
    });
    return {
      stepId,
      stepOrdinal,
      attempt,
      runner: 'e2e',
      status,
      ...(failureCode ? { failureCode } : {}),
      ...(reason ? { reason } : {}),
      ...(observedUrl ? { observedUrl } : {}),
      durationMs,
      modelCalls: modelCallCount > 0 ? modelCallCount : substepSeq > 0 ? 1 : 0,
      replayStartOffsetMs,
      replayEndOffsetMs,
      ...(screenshotKey ? { screenshotKey } : {}),
      ...(activities.length > 0 ? { activities } : {}),
    };
  }

  #resolveProjectDir(): string {
    if (this.#o.projectDir) return this.#o.projectDir;
    const webDir = join(this.#o.e2eRoot, 'e2e/web');
    if (existsSync(webDir)) return webDir;
    return join(this.#o.e2eRoot, 'e2e/mobile');
  }

  async runStep(input: StepAttemptInput, context: StepRunnerContext = {}): Promise<StepAttemptSummary> {
    const { session, job, step, stepId, stepOrdinal, attempt } = input;
    const title = step.title?.trim() || `Step ${stepOrdinal}`;
    const stepType = stepTypeLabel(step);
    const startedEpochMs = this.#now();
    const replayStartOffsetMs = replayOffsetFrom(session.recordingStartEpochMs, startedEpochMs);
    const stepSnapshot = {
      step: {
        position: stepOrdinal,
        title,
        type: stepType,
        enabled: !step.disabled,
      },
      runner: 'e2e',
    };

    const emit = async (event: Omit<StepRunEventV2, 'schemaVersion' | 'runId' | 'attempt'>) => {
      await context.onEvent?.({
        schemaVersion: 'run-event.v2',
        runId: job.runId,
        attempt,
        ...event,
      });
    };

    if (step.disabled) {
      await emit({
        eventId: `${stepId}:a${attempt}:skipped`,
        elapsedMs: replayStartOffsetMs,
        replayOffsetMs: replayStartOffsetMs,
        kind: 'step.state',
        type: 'SKIPPED',
        phase: 'COMPLETED',
        outcome: 'SKIPPED',
        correlation: { stepId, actionId: null, assertionId: null },
        safePayload: stepSnapshot,
      });
      return {
        stepId,
        stepOrdinal,
        attempt,
        runner: 'e2e',
        status: 'SKIPPED',
        durationMs: 0,
        modelCalls: 0,
        replayStartOffsetMs,
        replayEndOffsetMs: replayStartOffsetMs,
      };
    }

    const projectDir = this.#resolveProjectDir();
    const testFile = join(projectDir, PLAIN_LANGUAGE_TEST);
    const plainStep = toPlainStep(step, job, stepOrdinal);
    const resolved = await this.#o.endpointResolver.resolveEndpoint(session.endpointRef);
    const user = input.userRef && this.#o.user ? await this.#o.user(input.userRef) : undefined;
    if (step.type === 'login' && !user) {
      throw new EngineError('TEST_USER_UNAVAILABLE', 'No test user was leased for this e2e login step', {
        stage: 'setup',
        retryable: true,
      });
    }

    const secrets = [
      user?.password,
      user?.otp,
      user?.email,
      ...(user?.inbox?.values ?? []),
      job.disposableInbox?.address,
      resolved.vercelBypassSecret,
      resolved.cdpEndpoint,
    ];
    const scrub = (text: string | undefined): string | undefined => {
      if (!text) return undefined;
      const patterns = [
        ...secretPatterns(secrets),
        ...emailPatterns(user?.email),
        ...emailPatterns(job.disposableInbox?.address),
      ];
      const redacted = redactLogLine(text);
      return patterns.length > 0 ? scrubText(redacted, patterns) : redacted;
    };

    const sliceId = `step-${stepOrdinal}-a${attempt}-${startedEpochMs}`;
    const outDir = join(projectDir, '.e2e', 'qaarmy', job.runId, sliceId);
    const logDir = join(this.#o.workDir, job.runId, sliceId);
    await mkdir(outDir, { recursive: true });
    await mkdir(logDir, { recursive: true });

    const planFile = join(outDir, 'plan.json');
    const planDoc: PlainLanguagePlan = {
      key: `${job.testId ?? job.runId}__step_${stepOrdinal}`,
      context: job.agentContext?.trim() || null,
      steps: [plainStep],
      ...(job.projectId ? { projectId: job.projectId } : {}),
      ...(job.capturePolicy ? { capturePolicy: job.capturePolicy } : {}),
    };
    await writeFile(planFile, JSON.stringify(planDoc, null, 2), 'utf8');

    // Snapshot live page URL/scroll/sessionStorage so persistent-CDP reconnection (`@e2e-dev/web`
    // `reconnectEndpoint`, which briefly resets the first tab to `about:blank` during init)
    // resumes the exact page state left by prior steps while keeping cookies, localStorage, and
    // host-owned continuous recording/console/network unbroken on `contexts()[0]`.
    let resumeFile: string | undefined;
    const resolverWithPage = this.#o.endpointResolver as SessionEndpointResolver & {
      getLivePage?: (id: string) => Page | null;
    };
    const livePage =
      this.#o.getLivePage?.(session.sessionId) ??
      resolverWithPage.getLivePage?.(session.sessionId) ??
      null;
    if (livePage && (typeof livePage.isClosed !== 'function' || !livePage.isClosed())) {
      const currentUrl = typeof livePage.url === 'function' ? livePage.url() : '';
      if (/^https?:\/\//i.test(currentUrl)) {
        const snapshot = await livePage
          .evaluate(() => {
            const win = globalThis as unknown as {
              scrollX?: number;
              scrollY?: number;
              sessionStorage?: { length: number; key(i: number): string | null; getItem(k: string): string | null };
            };
            const entries: Array<[string, string]> = [];
            try {
              const store = win.sessionStorage;
              if (store) {
                for (let idx = 0; idx < store.length && entries.length < 64; idx += 1) {
                  const k = store.key(idx);
                  if (k !== null) {
                    const v = store.getItem(k);
                    if (v !== null && v.length <= 4_096) entries.push([k, v]);
                  }
                }
              }
            } catch {
              // Ignore opaque-origin storage errors.
            }
            return {
              scrollX: Math.round(win.scrollX || 0),
              scrollY: Math.round(win.scrollY || 0),
              sessionStorage: entries,
            };
          })
          .catch(() => ({ scrollX: 0, scrollY: 0, sessionStorage: [] as Array<[string, string]> }));
        resumeFile = join(outDir, 'step-resume.json');
        await writeFile(
          resumeFile,
          JSON.stringify({ url: currentUrl, ...snapshot }),
          { mode: 0o600 },
        );
      }
    }

    const totalEnabledSteps = [...(job.setup ?? []), ...(job.steps ?? [])].filter((s) => !s.disabled).length;
    const isLastStep = context.checkGoal !== false && totalEnabledSteps > 0 && stepOrdinal >= totalEnabledSteps;

    await emit({
      eventId: `${stepId}:a${attempt}:started`,
      elapsedMs: replayStartOffsetMs,
      replayOffsetMs: replayStartOffsetMs,
      kind: 'step.state',
      type: 'STARTED',
      phase: 'STARTED',
      outcome: null,
      correlation: { stepId, actionId: null, assertionId: null },
      safePayload: stepSnapshot,
    });

    if (this.#usePersistentServer()) {
      try {
        return await this.#runStepPersistent({
          input,
          context,
          plainStep,
          projectDir,
          testFile,
          resolved,
          user,
          livePage,
          isLastStep,
          startedEpochMs,
          replayStartOffsetMs,
          stepSnapshot,
          emit,
          scrub,
          secrets,
          logDir,
        });
      } finally {
        await rm(outDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    if (context.signal) {
      if (context.signal.aborted) controller.abort();
      else context.signal.addEventListener('abort', onParentAbort, { once: true });
    }

    const assertJudgedFrom: StepJudgedFrom | undefined =
      step.type === 'assert'
        ? { screenshot: true, dom: Boolean(plainStep.evidence?.dom), degraded: null, logs: null }
        : undefined;
    const activityCollector = new Map<string, StepAttemptActivity>();
    let substepSeq = 0;
    let eventChain: Promise<void> = Promise.resolve();
    const queueEvent = (event: StepRunEventV2) => {
      recordEventActivity(activityCollector, event, assertJudgedFrom);
      eventChain = eventChain.then(() => Promise.resolve(context.onEvent?.(event))).catch(() => {});
    };

    const scrubEnvFn = this.#o.scrubEnv ?? defaultScrubEnv;
    const baseEnv = withModelTier(scrubEnvFn({ ...process.env, ...this.#o.env }), job.teamId, {
      ...(job.modelTier ? { explicitTier: job.modelTier } : {}),
      ...(job.targetUrl ?? session.targetOrigin ? { targetUrl: job.targetUrl ?? session.targetOrigin } : {}),
      ...(job.agentModel ? { agentModel: job.agentModel } : {}),
      ...(job.agentEffort ? { agentEffort: job.agentEffort } : {}),
    });
    const e2eArgs = [
      'run',
      '--target',
      WEB_TARGET,
      '--workers',
      '1',
      '--retries',
      '0',
      '--ai-trace',
      ...(job.strictReplay ? ['--strict-cache'] : []),
      relative(projectDir, testFile),
    ];
    const resolvedCmd = resolveE2eCommand(
      projectDir,
      e2eArgs,
      {
        ...baseEnv,
        QAARMY_TARGET_URL: job.targetUrl ?? session.targetOrigin,
        QAARMY_CDP_ENDPOINT: resolved.cdpEndpoint,
        QAARMY_STEP_SLICE: '1',
        QAARMY_STEP_IS_LAST: isLastStep ? '1' : '0',
        ...(resumeFile ? { QAARMY_STEP_RESUME_FILE: resumeFile } : {}),
        QAARMY_VIEWPORT: webViewportEnv(session.viewport),
        ...(resolved.vercelBypassSecret ? { QAARMY_VERCEL_BYPASS_SECRET: resolved.vercelBypassSecret } : {}),
        QAARMY_PLAN_FILE: planFile,
        QAARMY_LIVE_SUBSTEPS: '1',
        QAARMY_VIDEO: 'off',
        QAARMY_LIVE_VIEW: 'off',
        QAARMY_JOURNEY_TIMEOUT_MS: String(this.#o.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS),
        QAARMY_STEP_TIMEOUT_MS: String(this.#o.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS),
        E2E_OUTPUT: outDir,
        ...(user
          ? {
              QAARMY_USER_EMAIL: user.email,
              QAARMY_USER_PASSWORD: user.password,
              [SIGN_IN_ORIGINS_ENV]: JSON.stringify(user.origins ?? []),
              ...(user.otp ? { QAARMY_USER_OTP: user.otp } : {}),
            }
          : {}),
        E2E_TELEMETRY_DISABLED: '1',
        DO_NOT_TRACK: '1',
      },
      { customSpawner: Boolean(this.#o.spawn) },
    );

    let exit = 1;
    let lastLine = '';
    try {
      exit = await (this.#o.spawn ?? spawnRunner)(resolvedCmd.cmd, resolvedCmd.args, {
        cwd: projectDir,
        env: resolvedCmd.env,
        signal: controller.signal,
        logFile: join(logDir, 'runner.log'),
        graceMs: this.#o.graceMs ?? DEFAULT_GRACE_MS,
        stallMs: this.#o.stallMs ?? this.#o.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS,
        onLine: (line) => {
          lastLine = line;
          if (line.startsWith(LIVE_SUBSTEP_PREFIX)) {
            const parsed = parseLiveSubstepLine(line, { exploreRunId: job.runId, runId: job.runId });
            if (parsed) {
              substepSeq += 1;
              const event = liveSubstepToRunEventV2(parsed, {
                runId: job.runId,
                stepId,
                attempt,
                sequence: substepSeq,
                recordingStartEpochMs: session.recordingStartEpochMs,
                nowEpochMs: this.#now(),
                stepType: step.type,
                secrets,
              });
              queueEvent(event);
              context.onProgress?.(`e2e step ${stepOrdinal}: ${(scrub(parsed.label) ?? parsed.label).slice(0, 120)}`);
              return;
            }
          }
          context.onProgress?.(scrub(line) ?? line);
        },
      });
      await eventChain;

      if (context.signal?.aborted) {
        throw new EngineError('CANCELLED', 'The step was cancelled', { stage: 'execute' });
      }
      if (exit === STALLED_EXIT) {
        return await this.#finishBlockedTimeout(input, startedEpochMs, replayStartOffsetMs, stepSnapshot, emit, `e2e stalled on step ${stepOrdinal} (last: ${scrub(lastLine) || 'nothing'})`);
      }

      const reportRaw = await readFile(join(outDir, 'report.json'), 'utf8').catch(() => '');
      const report = parseReport(reportRaw);
      if (!report && exit === 2) {
        throw new EngineError('E2E_CONFIG_INVALID', `e2e refused its configuration (exit 2)`, { stage: 'setup' });
      }
      if (!report) {
        throw new EngineError('E2E_NO_REPORT', `e2e wrote no report for step ${stepOrdinal} (exit ${exit})`, {
          stage: 'execute',
          retryable: true,
        });
      }

      const classified = classify(report);
      const primaryStep = findPrimaryReportStep(report);
      const observedUrl = extractObservedUrl(report);

      // Persist the step's latest screenshot (if captured) into EvidenceStore.
      let screenshotKey: string | undefined;
      const candidateShot =
        classified.kind === 'verdict'
          ? (classified.steps.at(-1)?.screenshots.at(-1) ?? classified.attemptScreenshots.at(-1))
          : (classified.record?.steps.at(-1)?.screenshots.at(-1) ?? classified.record?.attemptScreenshots.at(-1));
      if (candidateShot) {
        const shotPath = join(outDir, 'results', candidateShot);
        const shotBytes = await readFile(shotPath).catch(() => null);
        if (shotBytes && shotBytes.byteLength > 0) {
          screenshotKey = `step-${stepOrdinal}-a${attempt}.png`;
          await this.#o.evidence.put(job.teamId, job.runId, screenshotKey, shotBytes, { mediaType: 'image/png' }).catch(() => {
            screenshotKey = undefined;
          });
          this.#o.recordFallbackFrame?.(session.sessionId, shotBytes);
        }
      }

      let status: StepAttemptStatus = 'PASSED';
      let failureCode: StepAttemptFailureCode | undefined;
      let reason: string | undefined;
      let modelCalls = 0;

      if (classified.kind === 'verdict') {
        modelCalls = classified.modelCalls;
        if (classified.verdict === 'PASS') {
          status = 'PASSED';
        } else {
          const stepError = primaryStep?.error ?? report.run.errors[0] ?? null;
          const modelInfra = classifyModelInfrastructureError({
            code: stepError?.code,
            message: stepError?.message ?? classified.failure,
          });
          if (modelInfra) {
            throw new EngineError(
              modelInfra.code,
              scrub(stepError?.message ?? classified.failure ?? undefined) ?? modelInfra.code,
              { stage: 'execute', retryable: modelInfra.retryable },
            );
          }
          const outcome = classifyE2eStepFailure({
            stepType: step.type,
            reportStatus: primaryStep?.status,
            verdict: classified.verdict,
            error: stepError,
            message: classified.failure,
          });
          status = outcome.status;
          failureCode = outcome.failureCode;
          reason = scrub(outcome.reason ?? classified.failure ?? undefined);
        }
      } else {
        modelCalls = classified.record?.modelCalls ?? 0;
        // Convert step-level timeouts / budget / non-actionable / policy / undecided codes into typed BLOCKED summaries;
        // rethrow genuine infrastructure failures so Temporal retries / recovers the session.
        const upperCode = classified.code.toUpperCase();
        if (
          BUDGET_CODE_RE.test(upperCode) ||
          NOT_ACTIONABLE_CODE_RE.test(upperCode) ||
          POLICY_CODE_RE.test(upperCode) ||
          INCONCLUSIVE_CODE_RE.test(upperCode) ||
          TIMEOUT_CODE_RE.test(upperCode)
        ) {
          const outcome = classifyE2eStepFailure({
            stepType: step.type,
            reportStatus: primaryStep?.status,
            error: { code: classified.code, message: classified.message },
            message: classified.message,
          });
          status = outcome.status;
          failureCode = outcome.failureCode;
          reason = scrub(outcome.reason ?? classified.message);
        } else {
          throw new EngineError(classified.code, scrub(classified.message) ?? classified.message, {
            stage: 'execute',
            retryable: classified.retryable,
          });
        }
      }

      const endedEpochMs = this.#now();
      const durationMs = Math.max(0, endedEpochMs - startedEpochMs);
      const replayEndOffsetMs = replayOffsetFrom(session.recordingStartEpochMs, endedEpochMs);
      const { activities, modelCallCount } = finalizeE2eActivities(activityCollector, {
        stepType: step.type,
        title,
        status,
        ...(failureCode ? { failureCode } : {}),
        ...(reason ? { reason } : {}),
        durationMs,
        replayEndOffsetMs,
        ...(assertJudgedFrom ? { judgedFrom: assertJudgedFrom } : {}),
      });

      await emit({
        eventId: `${stepId}:a${attempt}:completed`,
        elapsedMs: replayEndOffsetMs,
        replayOffsetMs: replayEndOffsetMs,
        kind: 'step.state',
        type: 'COMPLETED',
        phase: 'COMPLETED',
        outcome: status,
        correlation: { stepId, actionId: null, assertionId: null },
        safePayload: {
          ...stepSnapshot,
          ...(failureCode ? { failure_code: failureCode } : {}),
          ...(reason ? { reason } : {}),
        },
      });

      return {
        stepId,
        stepOrdinal,
        attempt,
        runner: 'e2e',
        status,
        ...(failureCode ? { failureCode } : {}),
        ...(reason ? { reason } : {}),
        ...(observedUrl ? { observedUrl } : {}),
        durationMs,
        modelCalls: modelCalls > 0 ? modelCalls : modelCallCount,
        replayStartOffsetMs,
        replayEndOffsetMs,
        ...(screenshotKey ? { screenshotKey } : {}),
        ...(activities.length > 0 ? { activities } : {}),
      };
    } finally {
      context.signal?.removeEventListener('abort', onParentAbort);
      await rm(outDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async #finishBlockedTimeout(
    input: StepAttemptInput,
    startedEpochMs: number,
    replayStartOffsetMs: number,
    stepSnapshot: Record<string, unknown>,
    emit: (event: Omit<StepRunEventV2, 'schemaVersion' | 'runId' | 'attempt'>) => Promise<void>,
    reason: string,
  ): Promise<StepAttemptSummary> {
    const endedEpochMs = this.#now();
    const replayEndOffsetMs = replayOffsetFrom(input.session.recordingStartEpochMs, endedEpochMs);
    await emit({
      eventId: `${input.stepId}:a${input.attempt}:completed`,
      elapsedMs: replayEndOffsetMs,
      replayOffsetMs: replayEndOffsetMs,
      kind: 'step.state',
      type: 'COMPLETED',
      phase: 'COMPLETED',
      outcome: 'BLOCKED',
      correlation: { stepId: input.stepId, actionId: null, assertionId: null },
      safePayload: {
        ...stepSnapshot,
        failure_code: 'STEP_TIMEOUT',
        reason,
      },
    });
    return {
      stepId: input.stepId,
      stepOrdinal: input.stepOrdinal,
      attempt: input.attempt,
      runner: 'e2e',
      status: 'BLOCKED',
      failureCode: 'STEP_TIMEOUT',
      reason,
      durationMs: Math.max(0, endedEpochMs - startedEpochMs),
      modelCalls: 0,
      replayStartOffsetMs,
      replayEndOffsetMs,
    };
  }
}
