// Reads e2e's run report (report.json, schemaVersion report-1) for one test: its verdict, its
// steps and their evidence, and whether a failure is the app's (a verdict) or the run's (an
// infrastructure error, which still hands back the steps that ran). It classifies from the report's
// own error categories, never from the process exit code alone: e2e's exit 2 covers both a bad
// config and a stale replay.
// Only the fields used here are typed; report-1 has many more.
import type { VisionDegradation } from '@qa-army-platform/contracts';
import type { StepActivity } from '../steps.ts';
import { classifyModelInfrastructureError } from './model-errors.ts';
import { substepsOf } from './substeps.ts';

export interface ReportError {
  category: 'test' | 'configuration' | 'infrastructure' | 'internal' | 'interrupted';
  code: string;
  message: string;
  retryable: boolean;
}

export interface ReportArtifact {
  id: string;
  kind: 'screenshot' | 'video' | 'download' | 'log' | 'other';
  mediaType: string;
  /** Relative to the report's directory. */
  path?: string;
  url?: string;
  /** A video's start, on the steps' clock (ISO): subtract it from a step's startedAt to find the step in the video. */
  startedAt?: string;
  producer: { kind: 'step'; stepId: string } | { kind: 'attempt' };
}

/** One thing a step did or waited on, timed: a model call, an engine action (a tap, a swipe), an observation. */
export interface ReportEvent {
  kind: string;
  startedAt: string;
  durationMs: number;
  status: string;
  name?: string;
  /** What happened, in words: an engine action ('tap text "Slots"'), a failure, a poll's readings. */
  detail?: string;
  /** How many: the elements a screen read listed, a poll's round or reads, a model call's tokens. */
  count?: number;
  /** The size of a screen read's listing, in bytes. */
  bytes?: number;
  /** A model call's tokens in. */
  inputTokens?: number;
  /** A model call's tokens out. */
  outputTokens?: number;
  /** Prompt-cache read tokens reported for this model call. */
  cacheReadTokens?: number;
  /** Prompt-cache write tokens reported for this model call. */
  cacheWriteTokens?: number;
  /** A policy's decision, e.g. whether the model may see a screenshot. */
  decision?: 'allowed' | 'denied';
  /** e2e's code for it: why it failed, or a policy's reason. */
  code?: string;
  /** A model call's thinking, when the model's summarized thinking is on. */
  reasoning?: string;
}

/** One decision of an agent step: the tools it called, then its own words and what came back. */
export interface ReportTurn {
  /** 1-based over the step: e2e reports only the last 12 turns. */
  index: number;
  calls: string[];
  outcome: string;
}

export interface ReportStepModel {
  provider?: string;
  model?: string;
  calls?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface ReportStepScreen {
  location?: string;
  nodes?: number;
  since?: number;
  changes?: string[];
  more?: number;
}

export interface ReportStep {
  id: string;
  index: number;
  kind: string;
  /** The test API that made the step, e.g. agent.act, agent.waitFor, locator.fill. */
  api?: string;
  label: string;
  status: 'passed' | 'failed' | 'blocked' | 'timed-out' | 'cancelled';
  startedAt: string;
  durationMs: number;
  error?: ReportError;
  artifacts: string[];
  metrics?: { modelCalls?: number };
  /** Step-level model provenance and token/prompt-cache totals. */
  model?: ReportStepModel;
  /** How the last screen the step saw differed from the step before's. */
  screen?: ReportStepScreen;
  /**
   * How the step used e2e's replay cache: self-finalized (replayed), agent-concluded (handed off), missed.
   * replayedActions of totalActions counts recorded actions, not engine events: a recorded scroll ×2 is one.
   */
  cache?: { mode?: string; reason?: string; detail?: string; replayedActions?: number; totalActions?: number };
  /** The agent's account of how the step ended (a check: what it saw). */
  explanation?: string;
  /** A check: the judge was given the screenshot (e2e 0.21.2). */
  visionInput?: boolean;
  /** A check: why the screenshot was kept from the judge. */
  visionDegraded?: VisionDegradation;
  /** A check: the element tree was withheld, so the judge had the screenshot alone. */
  visionOnly?: boolean;
  /** A screen read in the step was cut short: too many elements to send whole, or the phone listed part of the screen (e2e 0.21.3). */
  observationTruncated?: boolean;
  events?: ReportEvent[];
  turns?: ReportTurn[];
}

export interface ReportAttempt {
  index: number;
  status: 'passed' | 'failed' | 'timed-out' | 'interrupted' | 'skipped';
  startedAt: string;
  durationMs: number;
  steps: ReportStep[];
  artifacts: ReportArtifact[];
  error?: ReportError;
}

export interface ReportResult {
  testId: string;
  kind: 'test' | 'setup';
  titlePath: string[];
  file: string;
  /** False for tests the run's file selection left out: they're listed, skipped. */
  selected?: boolean;
  status: 'passed' | 'flaky' | 'failed' | 'timed-out' | 'interrupted' | 'skipped';
  attempts: ReportAttempt[];
}

export interface Report {
  schemaVersion: 'report-1';
  run: {
    id: string;
    status: 'passed' | 'failed' | 'blocked' | 'error' | 'interrupted';
    exitCode: number;
    results: ReportResult[];
    errors: ReportError[];
  };
}

export interface ParsedStep {
  index: number;
  label: string;
  kind: string;
  /** The test API that made the step (agent.act, agent.waitFor, …), when the report names it. */
  api?: string;
  status: ReportStep['status'];
  startedAt: string;
  durationMs: number;
  error: string | null;
  /** Screenshot paths, relative to the report's directory. */
  screenshots: string[];
  /**
   * A check's deciding frame: the image its judge was sent, relative to the report's directory
   * (judged.ts). Kept first, as the row's screenshot; `screenshots` are then extras that decided nothing.
   */
  judgedScreenshot?: string;
  /** The step's replay cache mode, when it had one. */
  cacheMode?: string;
  /** What the agent did inside the step, and why (substeps.ts). */
  activities?: StepActivity[];
  /**
   * An explore Verify's explore assert (device-engine.ts plainLanguageRows marks it): only a substep of the
   * judged assert after it, which foldExploreAsserts folds it into.
   */
  exploring?: true;
  /** A check that ended without a verdict: it is no failure of the product (e2e/evidence.ts makes it an ERROR row). */
  unsettled?: true;
  /**
   * The step that stopped the attempt: the last that neither passed nor was cancelled, else the last
   * that didn't pass. With no verdict it is the ERROR row (e2e/evidence.ts); a step after it, cancelled, is SKIPPED.
   */
  stopped?: true;
}

/** What an attempt left, verdict or not: its steps and their evidence. */
export interface AttemptRecord {
  steps: ParsedStep[];
  /** The attempt's video, relative to the report's directory, when one was kept. */
  video: string | null;
  /** A recording the device service keeps (BrowserStack), by URL, when the provider recorded instead. */
  videoUrl: string | null;
  /** When the video the evidence keeps started (ISO): the URL one when there is one, as it's written last. */
  videoStartedAt: string | null;
  modelCalls: number;
  /** Screenshots the attempt kept but no step claims (the failure screenshot), relative to the report's directory. */
  attemptScreenshots: string[];
  /** The attempt's text evidence (screen-at-failure.txt), relative to the report's directory. */
  attemptLogs: string[];
}

export type Classified =
  | ({
      kind: 'verdict';
      verdict: 'PASS' | 'FAILED' | 'BLOCKED';
      title: string;
      /** Why it failed, in the report's words; null on a pass. */
      failure: string | null;
    } & AttemptRecord)
  | {
      kind: 'error';
      code: string;
      message: string;
      retryable: boolean;
      /** The attempt's steps, when it ran any: an attempt with no verdict keeps them too. */
      record?: AttemptRecord;
    };

type NoVerdict = Extract<Classified, { kind: 'error' }>;

export function parseReport(text: string): Report | null {
  try {
    const value = JSON.parse(text) as Report;
    return value?.schemaVersion === 'report-1' && Array.isArray(value.run?.results) ? value : null;
  } catch {
    return null;
  }
}

/** A run-level error: the report's infrastructure, configuration and internal categories, never an app failure. */
/** The run's agent ran out of time on a step: e2e words it "agent.act exceeded its 300000 ms timeout". */
const STEP_TIMEOUT = /\bexceeded its \d+ ?ms timeout\b/i;
/**
 * A screen read or browser operation ran out of time inside a step. e2e reports it as ACTION_FAILED,
 * category "test", with exactly these words. Nothing judged the app, so it is no verdict either. The match is
 * the whole message: an assertion that quotes "Request timed out" from the app stays an assertion.
 */
const OPERATION_TIMEOUT = /^\s*operation timed out\.?\s*$/i;

/** Whether a step error is the runner running out of time, not an evaluated assertion about the app. */
export function isRunnerTimeout(error: { readonly code?: string | null; readonly message?: string | null } | null | undefined): boolean {
  if (!error || (error.code ?? '').trim().toUpperCase() === 'ASSERTION_FAILED') return false;
  const message = error.message ?? '';
  return STEP_TIMEOUT.test(message) || OPERATION_TIMEOUT.test(message);
}
/**
 * No phone session opened: BrowserStack had no parallel free (the relay's 503, after it waited), or
 * its answer had no session (e2e words it "create-session response missed sessionId"). Never the
 * app's failure, whatever category the report gives it, and another attempt may get a phone.
 */
const NO_SESSION: Array<[RegExp, string]> = [
  [/qa-army-platform relay: BrowserStack has no parallel session free/, 'BROWSERSTACK_CAPACITY'],
  [/create-session response missed sessionId|BrowserStack answered \d+ without a session/, 'DEVICE_SESSION_NOT_CREATED'],
];

function asError(error: ReportError | undefined, fallback: string): NoVerdict {
  if (!error) return { kind: 'error', code: 'E2E_NO_RESULT', message: fallback, retryable: true };
  if (error.category === 'interrupted') return { kind: 'error', code: 'E2E_INTERRUPTED', message: error.message, retryable: true };
  return { kind: 'error', code: error.code || 'E2E_ERROR', message: error.message, retryable: error.retryable || error.category === 'infrastructure' };
}

/** The device service's recording of the test's last attempt, by URL, whatever the attempt's outcome. */
export function videoUrlOf(report: Report): string | null {
  const result = report.run.results.find((r) => r.kind === 'test' && r.attempts.length > 0);
  return result?.attempts.at(-1)?.artifacts.find((a) => a.kind === 'video' && a.url?.startsWith('https://'))?.url ?? null;
}

/** A step's substeps, or none: a report shape substeps can't read never costs the verdict. */
function substepsSafely(step: ReportStep): StepActivity[] {
  try {
    return substepsOf(step);
  } catch {
    return [];
  }
}

/**
 * An explore Verify's explore assert: an agent.assert followed at once by the judged assert of the same
 * claim (e2e/mobile/lib/explore.ts). Its failed or inconclusive answer (blocked, when it ran out of scrolls)
 * is only where exploring stopped, never the run's failure or a blocked step: the judged assert decides.
 * The labels are compared in NFC: e2e labels the explore with its words in NFC, the judged assert as given.
 */
const isExploreAssert = (steps: ReadonlyArray<{ api?: string; label: string }>, i: number): boolean =>
  steps[i]?.api === 'agent.assert' && steps[i + 1]?.api === 'agent.assert' && steps[i + 1]!.label.normalize('NFC') === steps[i]!.label.normalize('NFC');

export function classify(report: Report): Classified {
  const tests = report.run.results.filter((r) => r.kind === 'test');
  const result = tests.find((r) => r.selected !== false) ?? tests[0];
  if (!result) return asError(report.run.errors[0], 'The report has no test result');
  const attempt = result.attempts.at(-1);
  if (!attempt) return asError(report.run.errors[0], `"${result.testId}" has no attempt`);
  const record = attemptRecordOf(attempt);
  // An error is no verdict, but the steps that ran are still the attempt's record: it hands them back.
  const withRecord = (error: NoVerdict): NoVerdict => (record.steps.length > 0 ? { ...error, record } : error);
  if (result.status === 'skipped') return withRecord({ kind: 'error', code: 'E2E_SKIPPED', message: `"${result.testId}" was skipped`, retryable: false });
  if (result.status === 'interrupted' || attempt.status === 'interrupted') return withRecord(asError(attempt.error ?? { category: 'interrupted', code: 'E2E_INTERRUPTED', message: 'The run was interrupted', retryable: true }, ''));

  const failedStep = (attempt.steps ?? []).find((s, i, all) => s.status !== 'passed' && !isExploreAssert(all, i));
  const error = attempt.error ?? failedStep?.error;
  const noSession = result.status !== 'passed' && result.status !== 'flaky' && error ? NO_SESSION.find(([re]) => re.test(error.message)) : undefined;
  if (noSession && error) return withRecord({ kind: 'error', code: noSession[1], message: error.message, retryable: true });
  // Model throttling/provider outages are never product assertion failures, even when upstream
  // context-overflow heuristics misclassify "Too many tokens per day" as CONTEXT_OVERFLOW (category: 'test').
  if (result.status !== 'passed' && result.status !== 'flaky' && error) {
    const modelInfra = classifyModelInfrastructureError(error);
    if (modelInfra) {
      return withRecord({ kind: 'error', code: modelInfra.code, message: error.message, retryable: modelInfra.retryable });
    }
  }
  // A strict run's recording no longer replays (--strict-cache): committed test data to re-record, never the
  // app's failure, whatever category the report gives it, and not retried, since every attempt replays the same one.
  if (result.status !== 'passed' && result.status !== 'flaky' && error?.code === 'REPLAY_STALE') {
    return withRecord({ kind: 'error', code: 'REPLAY_STALE', message: error.message, retryable: false });
  }
  // A failure the report blames on the run, not the app, is an infrastructure error: it can fall back.
  if (result.status !== 'passed' && result.status !== 'flaky' && error && error.category !== 'test') return withRecord(asError(error, ''));
  // A step the run's agent ran out of time on ("agent.act exceeded its 300000 ms timeout") says nothing
  // about the app: the agent never reached a judgement. It is no verdict (Grey), never FAILED, so a
  // timeout can't be read as a bug reproduced or a regression. The report files it as a test failure,
  // so it is caught here by its message.
  if (result.status !== 'passed' && result.status !== 'flaky' && error && isRunnerTimeout(error)) {
    return withRecord({ kind: 'error', code: 'E2E_STEP_TIMEOUT', message: error.message, retryable: true });
  }

  // The judge could not decide the check from what it was shown. The app was never contradicted, so it is no
  // verdict, and the same evidence would leave it undecided again.
  if (result.status !== 'passed' && result.status !== 'flaky' && error?.code === 'ASSERTION_INCONCLUSIVE') {
    return withRecord({ kind: 'error', code: 'ASSERTION_INCONCLUSIVE', message: error.message, retryable: false });
  }

  const blocked = record.steps.some((s, i, all) => s.status === 'blocked' && !isExploreAssert(all, i));
  const passed = result.status === 'passed' || result.status === 'flaky';
  return {
    kind: 'verdict',
    verdict: passed ? 'PASS' : blocked ? 'BLOCKED' : 'FAILED',
    title: result.titlePath.at(-1) ?? result.testId,
    failure: passed ? null : (error?.message ?? `"${result.testId}" ${result.status}`),
    ...record,
  };
}

/** The index of the step that stopped an attempt (ParsedStep.stopped), or -1 when every step passed but explore asserts. */
function stoppingStep(steps: readonly ReportStep[]): number {
  // An explore assert's answer stopped nothing: the judged assert after it ran (isExploreAssert).
  const ran = steps.findLastIndex((s, i) => s.status !== 'passed' && s.status !== 'cancelled' && !isExploreAssert(steps, i));
  return ran >= 0 ? ran : steps.findLastIndex((s, i) => s.status !== 'passed' && !isExploreAssert(steps, i));
}

/**
 * An attempt's steps, each with its screenshots and substeps, and the evidence the attempt kept around them. classify
 * builds it before its skipped and interrupted answers, so a report with no steps or artifacts lists reads as one with none.
 */
function attemptRecordOf(attempt: ReportAttempt): AttemptRecord {
  const artifacts = attempt.artifacts ?? [];
  const reported = attempt.steps ?? [];
  const byId = new Map(artifacts.map((a) => [a.id, a]));
  const stopped = stoppingStep(reported);
  const steps: ParsedStep[] = reported.map((step, i) => ({
    index: step.index,
    label: step.label,
    kind: step.kind,
    ...(step.api ? { api: step.api } : {}),
    status: step.status,
    startedAt: step.startedAt,
    durationMs: step.durationMs,
    error: step.error?.message ?? null,
    screenshots: (step.artifacts ?? []).map((id) => byId.get(id)).filter((a): a is ReportArtifact => a?.kind === 'screenshot' && !!a.path).map((a) => a.path!),
    ...(step.cache?.mode ? { cacheMode: step.cache.mode } : {}),
    activities: substepsSafely(step),
    ...(i === stopped ? { stopped: true as const } : {}),
  }));
  const videoFile = artifacts.find((a) => a.kind === 'video' && a.path);
  const videoLink = artifacts.find((a) => a.kind === 'video' && a.url?.startsWith('https://'));
  const video = videoFile?.path ?? null;
  const videoUrl = videoLink?.url ?? null;
  const videoStartedAt = (videoLink ?? videoFile)?.startedAt ?? null;
  const claimed = new Set(reported.flatMap((s) => s.artifacts ?? []));
  const unclaimed = artifacts.filter((a) => !claimed.has(a.id) && !!a.path);
  const attemptScreenshots = unclaimed.filter((a) => a.kind === 'screenshot').map((a) => a.path!);
  const attemptLogs = unclaimed.filter((a) => a.kind === 'log').map((a) => a.path!);
  const modelCalls = reported.reduce((sum, s) => sum + (s.metrics?.modelCalls ?? 0), 0);
  return { steps, video, videoUrl, videoStartedAt, modelCalls, attemptScreenshots, attemptLogs };
}
