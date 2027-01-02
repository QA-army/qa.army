// One test run, as one Temporal workflow (ADR-009): plan → user → for each lane, pre-flight then
// one device attempt → the recording's preview → the device log → the screengraph → the app map → evidence → one status stamp,
// with cleanup on every exit path. The workflow is generic: what a lane is, who the user is and
// how a device is driven are all activities.
// Rules it enforces (D16):
// - A verdict ends the run, with one exception: a first FAILED is rerun once from the start, on the
//   same lane with the same job, to tell a flaky test (it passes) from a real failure (it fails again).
//   An evaluated FAILED step is never retried inside an execution, and never on another lane.
// - A test that is not safe to repeat is not rerun: it stays FAILED, and the run says why.
// - ERROR and BLOCKED are QA.army's own trouble, never a flake: they get no such rerun, and a rerun
//   that ends in one is ERROR.
// - Only infrastructure errors move on: another attempt in the lane, then the next lane.
// - A run that can't run anywhere ends Grey, with the reason. Never a fake pass.
// Workflow sandbox rules: no Node, no I/O, no clocks; activities are imported as types only.
import {
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  isCancellation,
  log,
  patched,
  proxyActivities,
  TimeoutFailure,
} from '@temporalio/workflow';
import type { StepResult, TestOutput, TestStep } from '@qa-army-platform/contracts';
import type { RunJob } from '../runs/engine.ts';
import type { RunError, RunOutcome } from '../runs/lifecycle.ts';
import type { Confirmation } from '../status/run-status.ts';
import type { RunActivities } from './activities.ts';
import {
  APP_MAP_PATCH,
  DEVICE_FARM_QUEUE,
  DEVICE_LOGS_PATCH,
  DEVICE_QUEUE,
  ENGINE_FAILURE,
  FLAKE_RERUN_PATCH,
  LOST_SESSION_STOP_PATCH,
  type FinalizedSessionArtifacts,
  INFRA_ATTEMPTS_PER_LANE,
  type Lane,
  MIDSCENE_FALLBACK_PATCH,
  MIDSCENE_QUEUE,
  MIDSCENE_RUNNER_PATCH,
  RECORDING_PREVIEW_PATCH,
  type RunRef,
  RUNS_QUEUE,
  SCREENGRAPH_PATCH,
  type SessionHandle,
  STEP_HANDOFF_PATCH,
  STEP_LEVEL_EXECUTION_PATCH,
  type StepAttemptFailureCode,
  type StepAttemptInput,
  type StepAttemptSummary,
  type StepHandoffWorkflowResolution,
  type StepRunnerKind,
  type TestRunInput,
  type Verdict,
} from './shared.ts';

const control = proxyActivities<RunActivities>({
  taskQueue: RUNS_QUEUE,
  startToCloseTimeout: '1 minute',
  retry: { maximumAttempts: 5 },
});

const users = proxyActivities<Pick<RunActivities, 'provisionUser'>>({
  taskQueue: RUNS_QUEUE,
  startToCloseTimeout: '10 minutes',
  retry: { maximumAttempts: 3 },
});

/** Waits for a device slot: retryable pre-flight failures back off for up to 30 minutes. */
const preflight = proxyActivities<Pick<RunActivities, 'acquireDevice'>>({
  taskQueue: RUNS_QUEUE,
  startToCloseTimeout: '1 minute',
  scheduleToCloseTimeout: '30 minutes',
  retry: { initialInterval: '10 seconds', backoffCoefficient: 1.5, maximumInterval: '1 minute' },
});

/** One attempt on a device. Never retried by Temporal: the workflow decides, so a verdict can't be retried by accident. */
const device = proxyActivities<Pick<RunActivities, 'runFlow'>>({
  taskQueue: DEVICE_QUEUE,
  startToCloseTimeout: '20 minutes',
  heartbeatTimeout: '30 seconds',
  scheduleToStartTimeout: '30 minutes',
  retry: { maximumAttempts: 1 },
});

/**
 * The same attempt on an AWS Device Farm phone (lane devicefarm), on that farm's own queue, with the
 * same options as the device proxy. No patched() gate: no run in flight has lane devicefarm, and the
 * real and mock lanes still schedule runFlow exactly as before.
 */
const farmDevice = proxyActivities<Pick<RunActivities, 'runFlow'>>({
  taskQueue: DEVICE_FARM_QUEUE,
  startToCloseTimeout: '20 minutes',
  heartbeatTimeout: '30 seconds',
  scheduleToStartTimeout: '30 minutes',
  retry: { maximumAttempts: 1 },
});

/** Stateless Midscene vision specialist runner queue (`qaarmy-midscene`). */
const midsceneDevice = proxyActivities<Pick<RunActivities, 'runFlow'>>({
  taskQueue: MIDSCENE_QUEUE,
  startToCloseTimeout: '20 minutes',
  heartbeatTimeout: '30 seconds',
  scheduleToStartTimeout: '30 minutes',
  retry: { maximumAttempts: 1 },
});

/** Acquires a persistent live browser session (`SessionHandle`) for Wave 2 step-level web runs. */
const sessionAcquire = proxyActivities<Pick<RunActivities, 'acquireSessionActivity'>>({
  taskQueue: DEVICE_QUEUE,
  startToCloseTimeout: '2 minutes',
  heartbeatTimeout: '30 seconds',
  scheduleToStartTimeout: '30 minutes',
  retry: { maximumAttempts: 1 },
});

export const STEP_RUNNER_ACTIVITY_TIMEOUTS = {
  scheduleToStartTimeout: '2 minutes',
  startToCloseTimeout: '150 seconds',
  heartbeatTimeout: '45 seconds',
} as const;

function stepRunnerProxy(taskQueue: string, step?: TestStep) {
  return proxyActivities<Pick<RunActivities, 'runStepActivity'>>({
    taskQueue,
    ...STEP_RUNNER_ACTIVITY_TIMEOUTS,
    // These may first wait a minute for the sign-up's email (runs/signup-mail.ts).
    ...(['verify_otp', 'verify_link'].includes(String(step?.type)) ? { startToCloseTimeout: '215 seconds' } : {}),
    retry: { maximumAttempts: 1 },
  });
}

function sessionFinalizeProxy(taskQueue: string) {
  return proxyActivities<Pick<RunActivities, 'finalizeSessionActivity'>>({
    taskQueue,
    scheduleToStartTimeout: '30 seconds',
    startToCloseTimeout: '4 minutes',
    heartbeatTimeout: '45 seconds',
    retry: { maximumAttempts: 1 },
  });
}

/**
 * The recording's preview (ffmpeg, so minutes, not the control activities' one). Never retried:
 * a preview that failed once would fail again, and the run is waiting. The heartbeat timeout
 * notices a lost worker in a minute instead of twelve.
 */
const previews = proxyActivities<Pick<RunActivities, 'previewRecording'>>({
  taskQueue: RUNS_QUEUE,
  startToCloseTimeout: '12 minutes',
  heartbeatTimeout: '1 minute',
  retry: { maximumAttempts: 1 },
});

/**
 * The device log (one fetch of at most 30 s, then the checks). Never retried, like the preview: the
 * run is waiting, and the log is evidence beside the verdict, never part of it.
 */
const deviceLogs = proxyActivities<Pick<RunActivities, 'keepDeviceLogs'>>({
  taskQueue: RUNS_QUEUE,
  startToCloseTimeout: '2 minutes',
  heartbeatTimeout: '1 minute',
  retry: { maximumAttempts: 1 },
});

/**
 * The screengraph (two small JSON reads, the grouping, one write). Never retried, like the device log:
 * the run is waiting, and the graph is evidence beside the verdict, never part of it.
 */
const screengraphs = proxyActivities<Pick<RunActivities, 'keepScreengraph'>>({
  taskQueue: RUNS_QUEUE,
  startToCloseTimeout: '2 minutes',
  heartbeatTimeout: '1 minute',
  retry: { maximumAttempts: 1 },
});

/**
 * The app map (a graph read, the placement, a compare-and-set or a few). Never retried, like the
 * screengraph: the run is waiting, and the map is evidence beside the verdict, never part of it.
 */
const appMaps = proxyActivities<Pick<RunActivities, 'placeOnAppMap'>>({
  taskQueue: RUNS_QUEUE,
  startToCloseTimeout: '2 minutes',
  heartbeatTimeout: '1 minute',
  retry: { maximumAttempts: 1 },
});

// The loop workflows, on the orchestration queue; each lives in a file of its own.
export { prCheckWorkflow } from './pr-check.ts';
export { PrCheckSelectionWorkflow } from './pr-check-selection.ts';
export { StepCombinationWorkflow } from './step-combination.ts';
export { IntentScreengraphSynthesisWorkflow } from './intent-synthesis.ts';
export { ExecuteGroupBatchWorkflow } from './group-batch.ts';
export { DiscoveryRunWorkflow } from './discovery-run.ts';
export { TestGenerationWorkflow } from './test-generation.ts';
export { OnboardingProjectWorkflow } from './onboarding-project.ts';
export { FirecrawlContextCrawlWorkflow } from './firecrawl-context-crawl.ts';
export { BugHuntWorkflow } from './bug-hunt.ts';
export { ScoutCoordinatorWorkflow, RunScoutWorkflow } from './scout-coordinator.ts';

/**
 * Periodic sweep for orphaned ODR/device sessions on RUNS_QUEUE with bounded retries (control proxy).
 * Exported under both OdrSessionSweepWorkflow and ODR_SWEEP_WORKFLOW_TYPE ('odrSessionSweepWorkflow').
 */
export async function OdrSessionSweepWorkflow(): Promise<{ swept: number; unverified: number }> {
  return await control.sweepOrphanedSessions();
}

export { OdrSessionSweepWorkflow as odrSessionSweepWorkflow };

export async function testRunWorkflow(input: TestRunInput): Promise<void> {
  const ref = { teamId: input.teamId, runId: input.runId };
  const plan = await control.planRun(input);
  if (plan.skip) {
    await control.finishRun({ ref, outcome: { kind: 'error', error: plan.skip } });
    return;
  }
  if (!(await control.markRunning(ref))) return; // cancelled or gone before it started

  let leased = false;
  let handoffPatched = false;
  try {
    let handoffResolution: StepHandoffWorkflowResolution | undefined;
    if (patched(STEP_HANDOFF_PATCH)) {
      handoffPatched = true;
      handoffResolution = await control.resolveStepHandoff(input);
      if (handoffResolution.mode === 'BLOCKED') {
        await control.finishRun({
          ref,
          outcome: {
            kind: 'error',
            error: {
              code: handoffResolution.blockedCode ?? 'PREREQUISITE_UNMET',
              message: handoffResolution.statusMessage ?? 'Prerequisite step handoff blocked before execution.',
              stage: 'plan',
              retryable: false,
            },
          },
        });
        return;
      }
    }
    const provisionInput: TestRunInput =
      handoffResolution && handoffResolution.mode !== 'NONE' && (handoffResolution.webStepHandoff || handoffResolution.authContinuation || handoffResolution.capturePolicy)
        ? {
            ...input,
            job: {
              ...input.job,
              ...(handoffResolution.capturePolicy && !input.job.capturePolicy
                ? { capturePolicy: handoffResolution.capturePolicy }
                : {}),
              ...(handoffResolution.webStepHandoff && !input.job.stepHandoff
                ? { stepHandoff: handoffResolution.webStepHandoff }
                : input.job.stepHandoff && handoffResolution.authContinuation && !input.job.stepHandoff.authContinuation
                  ? {
                      stepHandoff: {
                        ...input.job.stepHandoff,
                        authContinuation: handoffResolution.authContinuation,
                      },
                    }
                  : {}),
            },
          }
        : input;
    const userRef = await users.provisionUser(provisionInput);
    leased = userRef !== null;
    const outcome = await runConfirmed(input, plan.lanes, userRef, handoffResolution);
    // Before the manifest, so the preview is listed and checked like every other item. patched():
    // a run that began on a worker without this step replays without it.
    if (patched(RECORDING_PREVIEW_PATCH)) await previewRecording(ref);
    // The same for the device log and its log checks, behind a patch of its own.
    if (patched(DEVICE_LOGS_PATCH)) await keepDeviceLogs(input);
    // And the screengraph, after the device log so the patch order is kept on replay.
    if (patched(SCREENGRAPH_PATCH)) await keepScreengraph(input);
    // Then the run on its app map, from the graph just built, after it so the patch order is kept on replay.
    if (patched(APP_MAP_PATCH)) await placeOnAppMap(input);
    await control.collectArtifacts(ref);
    await control.finishRun({ ref, outcome });
  } catch (error) {
    if (isCancellation(error)) {
      await CancellationScope.nonCancellable(() => control.markCancelled(ref));
      throw error;
    }
    // Anything else that escaped (a user that couldn't be provisioned, a store outage) still ends the run.
    await control.finishRun({ ref, outcome: { kind: 'error', error: asRunError(error, 'workflow') } });
  } finally {
    await CancellationScope.nonCancellable(async () => {
      if (handoffPatched) await control.reconcileHandoffCleanup(ref);
      if (leased) await control.releaseUser(ref);
      await control.sweepDevice(ref);
    });
  }
}

/**
 * The preview never decides how a run ends: the activity itself never fails, and a timeout or a
 * lost worker is a warning here. Only a cancel goes on, so the run is marked cancelled.
 */
async function previewRecording(ref: RunRef): Promise<void> {
  try {
    await previews.previewRecording(ref);
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('recording preview did not finish; the run goes on without one', { error: String(error).slice(0, 200) });
  }
}

/** The device log never decides how a run ends either: only a cancel goes on. */
async function keepDeviceLogs(input: TestRunInput): Promise<void> {
  try {
    await deviceLogs.keepDeviceLogs(input);
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('device log did not finish; the run goes on without one', { error: String(error).slice(0, 200) });
  }
}

/** The screengraph never decides how a run ends either: only a cancel goes on. */
async function keepScreengraph(input: TestRunInput): Promise<void> {
  try {
    await screengraphs.keepScreengraph(input);
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('screengraph did not finish; the run goes on without one', { error: String(error).slice(0, 200) });
  }
}

/** The app map never decides how a run ends either: only a cancel goes on. */
async function placeOnAppMap(input: TestRunInput): Promise<void> {
  try {
    await appMaps.placeOnAppMap(input);
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('app map placement did not finish; the run goes on without it', { error: String(error).slice(0, 200) });
  }
}

const MUTATING_ACT_VERB_RE =
  /\b(?:delete|remove|destroy|purchase|buy|pay|checkout|place\s+order|submit\s+(?:order|payment|application)|transfer|withdraw|deposit|sign\s*up|create\s+account|register|charge|refund|cancel\s+subscription)\b/i;

/**
 * Pure guard: returns true only when an `e2e` web Run ended `BLOCKED` (automation/DOM limitation,
 * never an evaluated `FAILED` assertion) and every enabled step is safe to replay on `qaarmy-midscene`.
 */
export function canEscalateBlockedWebRunToMidscene(job: RunJob, lane: Lane, verdict: Verdict): boolean {
  if (lane === 'devicefarm') return false;
  if (job.platform !== 'web') return false;
  if (job.runner === 'midscene' || job.runner === 'hermes') return false;
  if (job.strictReplay) return false;
  if (verdict.output.result !== 'BLOCKED') return false;
  if (job.disposableInbox || job.e2e) return false;
  const allSteps = [...(job.setup ?? []), ...job.steps];
  for (const step of allSteps) {
    if (step.disabled) continue;
    if (step.type !== 'act' && step.type !== 'assert' && step.type !== 'screenshot') return false;
    if (step.type === 'act' && MUTATING_ACT_VERB_RE.test(step.title)) return false;
  }
  return true;
}

/**
 * Pure guard: returns true only when a single web step is safe to escalate from `e2e` Attempt 1
 * to `midscene` Attempt 2 on the same live `SessionHandle`. Mutating actions, auth/signup steps,
 * strict replay runs, and non-web jobs are never escalated.
 */
export function canEscalateStepToMidscene(job: RunJob, step: TestStep): boolean {
  if (job.platform !== 'web') return false;
  if (job.runner === 'midscene' || job.runner === 'hermes') return false;
  if (job.strictReplay || job.e2e || job.disposableInbox) return false;
  if (step.disabled) return false;
  if (step.type !== 'act' && step.type !== 'assert' && step.type !== 'screenshot') return false;
  if (step.type === 'act' && MUTATING_ACT_VERB_RE.test(step.title)) return false;
  return true;
}

/**
 * Pure guard enforcing D16: only automation/DOM blockades (`NOT_ACTIONABLE`, `STEP_BUDGET_EXHAUSTED`)
 * may trigger Attempt 2 specialist escalation. Evaluated `FAILED` assertions are NEVER retried.
 */
export function isEscalatableStepBlock(summary: StepAttemptSummary): boolean {
  return (
    summary.status === 'BLOCKED' &&
    (summary.failureCode === 'NOT_ACTIONABLE' || summary.failureCode === 'STEP_BUDGET_EXHAUSTED')
  );
}

interface PlannedWebStep {
  readonly rawIndex: number;
  readonly stepOrdinal: number;
  readonly stepId: string;
  readonly step: TestStep;
  readonly isSetup: boolean;
  readonly skipped: boolean;
  readonly skipReason?: string;
}

function buildPlannedWebSteps(job: RunJob, stepHandoff?: StepHandoffWorkflowResolution): PlannedWebStep[] {
  const skipOrdinals = new Set<number>(
    stepHandoff?.authContinuation?.skipPrefixStepOrdinals ??
      stepHandoff?.webStepHandoff?.authContinuation?.skipPrefixStepOrdinals ??
      job.stepHandoff?.authContinuation?.skipPrefixStepOrdinals ??
      [],
  );
  const out: PlannedWebStep[] = [];
  let rawIndex = 0;
  let enabledOrdinal = 0;

  const append = (steps: readonly TestStep[] | undefined, isSetup: boolean) => {
    for (const step of steps ?? []) {
      const idx = rawIndex++;
      if (step.disabled) {
        out.push({
          rawIndex: idx,
          stepOrdinal: 0,
          stepId: `disabled-${idx + 1}`,
          step,
          isSetup,
          skipped: true,
          skipReason: 'Disabled step',
        });
        continue;
      }
      enabledOrdinal += 1;
      const maybeId = (step as unknown as { id?: unknown }).id;
      const explicitId = typeof maybeId === 'string' ? maybeId.trim() : '';
      const stepId = explicitId || `step-${enabledOrdinal}`;
      if (skipOrdinals.has(enabledOrdinal)) {
        out.push({
          rawIndex: idx,
          stepOrdinal: enabledOrdinal,
          stepId,
          step,
          isSetup,
          skipped: true,
          skipReason: 'Skipped via verified step handoff prefix',
        });
        continue;
      }
      out.push({
        rawIndex: idx,
        stepOrdinal: enabledOrdinal,
        stepId,
        step,
        isSetup,
        skipped: false,
      });
    }
  };

  append(job.setup, true);
  append(job.steps, false);
  return out;
}

function targetOriginOf(targetUrl: string | null | undefined): string {
  if (!targetUrl) return '';
  const match = /^(https?:\/\/[^/?#]+)/i.exec(targetUrl.trim());
  return match ? match[1]!.toLowerCase() : '';
}

function isStepSessionUnavailableError(error: unknown): boolean {
  const cause = error instanceof ActivityFailure ? error.cause : error;
  if (cause instanceof ApplicationFailure) {
    const attached = cause.type === ENGINE_FAILURE ? (cause.details?.[0] as RunError | undefined) : undefined;
    if (attached?.code === 'STEP_SESSION_UNAVAILABLE') return true;
    if (/Activity function\s+acquireSessionActivity\s+is not registered/i.test(cause.message)) return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /Activity function\s+acquireSessionActivity\s+is not registered/i.test(message);
}

function isStickyWorkerCrash(error: unknown, session: SessionHandle | null): boolean {
  if (!session?.stickyTaskQueue) return false;
  const cause = error instanceof ActivityFailure ? error.cause : error;
  if (cause instanceof TimeoutFailure) {
    return cause.timeoutType === 'SCHEDULE_TO_START' || cause.timeoutType === 'HEARTBEAT';
  }
  return false;
}

function mapFailureCodeToStepErrorCode(
  code: StepAttemptFailureCode | undefined,
): NonNullable<TestOutput['blockedReason']>['errorCodes'][number] | undefined {
  switch (code) {
    case 'STEP_BUDGET_EXHAUSTED':
      return 'STEP_TOOL_LIMIT_EXHAUSTED';
    case 'STEP_TIMEOUT':
      return 'STEP_DEADLINE_EXHAUSTED';
    case 'NOT_ACTIONABLE':
      return 'AUTOMATION_CAPABILITY_UNSUPPORTED';
    case 'POLICY_DENIED':
    case 'ASSERTION_INCONCLUSIVE':
      return 'STEP_NO_CONCLUSION';
    default:
      return undefined;
  }
}

function buildStepLevelVerdict(
  job: RunJob,
  plannedSteps: readonly PlannedWebStep[],
  summariesByOrdinal: ReadonlyMap<number, StepAttemptSummary>,
  result: 'PASS' | 'FAILED' | 'BLOCKED',
  terminalSummary: StepAttemptSummary | null,
  finalized: FinalizedSessionArtifacts | null,
): Verdict {
  if (finalized?.output && finalized?.stepResults && finalized.output.result === result) {
    return { output: finalized.output, stepResults: finalized.stepResults };
  }

  const screenshots: string[] = [];
  const outputSteps: NonNullable<TestOutput['steps']> = [];
  const stepResults: StepResult[] = [];

  for (const planned of plannedSteps) {
    if (planned.skipped) {
      stepResults.push({
        stepIndex: planned.rawIndex,
        status: 'skipped',
        startedAt: null,
        completedAt: null,
        error: null,
        errorCode: null,
        summary: planned.skipReason ?? 'Skipped',
        retried: false,
        startedAtMs: null,
        completedAtMs: null,
      });
      continue;
    }

    const summary = summariesByOrdinal.get(planned.stepOrdinal);
    if (!summary) {
      stepResults.push({
        stepIndex: planned.rawIndex,
        status: 'skipped',
        startedAt: null,
        completedAt: null,
        error: null,
        errorCode: null,
        summary: 'Not reached',
        retried: false,
        startedAtMs: null,
        completedAtMs: null,
      });
      continue;
    }

    if (summary.screenshotKey) screenshots.push(summary.screenshotKey);
    const mappedErrorCode = mapFailureCodeToStepErrorCode(summary.failureCode);
    const isPass = summary.status === 'PASSED';
    const isSkip = summary.status === 'SKIPPED';
    const stepStatus: StepResult['status'] = isPass ? 'passed' : isSkip ? 'skipped' : 'failed';
    const stepError =
      isPass || isSkip ? null : (summary.reason ?? summary.failureCode ?? `Step ${planned.stepOrdinal} ${summary.status.toLowerCase()}`);

    stepResults.push({
      stepIndex: planned.rawIndex,
      status: stepStatus,
      startedAt: null,
      completedAt: null,
      error: stepError,
      errorCode: mappedErrorCode ?? null,
      summary: summary.reason ?? `${summary.runner} attempt ${summary.attempt}: ${summary.status.toLowerCase()}`,
      retried: summary.attempt > 1,
      startedAtMs: summary.replayStartOffsetMs,
      completedAtMs: summary.replayEndOffsetMs,
    });

    if (!isSkip) {
      const outType: NonNullable<TestOutput['steps']>[number]['type'] =
        planned.step.type === 'assert' ? 'assert' : planned.step.type === 'screenshot' ? 'screenshot' : 'act';
      outputSteps.push({
        stepIndex: planned.rawIndex,
        title: planned.step.title ?? `Step ${planned.stepOrdinal}`,
        type: outType,
        status: isPass ? 'passed' : 'failed',
        summary: summary.reason ?? `${summary.runner} attempt ${summary.attempt}: ${summary.status.toLowerCase()}`,
        ...(stepError ? { error: stepError } : {}),
        ...(mappedErrorCode ? { errorCode: mappedErrorCode } : {}),
        startedAtMs: summary.replayStartOffsetMs,
        completedAtMs: summary.replayEndOffsetMs,
      });
    }
  }

  const issues: TestOutput['issues'] =
    result === 'FAILED' && terminalSummary
      ? [
          {
            type: 'issue',
            name: `Step ${terminalSummary.stepOrdinal} failed`,
            description: terminalSummary.reason ?? 'Assertion failed',
            url: terminalSummary.observedUrl ?? job.targetUrl ?? '',
            severity: 3,
            ...(terminalSummary.screenshotKey ? { screenshotUrl: terminalSummary.screenshotKey } : {}),
            tMs: terminalSummary.replayEndOffsetMs,
          },
        ]
      : [];

  const blockedErrorCode = mapFailureCodeToStepErrorCode(terminalSummary?.failureCode) ?? 'AUTOMATION_CAPABILITY_UNSUPPORTED';
  const blockedReason: TestOutput['blockedReason'] | undefined =
    result === 'BLOCKED'
      ? {
          category: 'automation',
          summary: terminalSummary?.reason ?? 'Step blocked due to automation limitation.',
          errorCodes: [blockedErrorCode],
        }
      : undefined;

  const description =
    result === 'PASS'
      ? `Completed ${outputSteps.length} web step(s) cleanly.`
      : result === 'FAILED'
        ? (terminalSummary?.reason ?? `Step ${terminalSummary?.stepOrdinal ?? '?'} assertion failed.`)
        : (terminalSummary?.reason ?? `Step ${terminalSummary?.stepOrdinal ?? '?'} blocked.`);

  const recordingKey = finalized?.videoKey ?? finalized?.webmKey;
  const output: TestOutput = {
    featureName: job.testTitle,
    result,
    ...(blockedReason ? { blockedReason } : {}),
    description,
    issues,
    screenshots,
    steps: outputSteps,
    ...(recordingKey
      ? {
          recording: {
            storageKey: recordingKey,
            fileName: recordingKey.split('/').at(-1) ?? recordingKey,
            mediaType: recordingKey.endsWith('.webm') ? 'video/webm' : 'video/mp4',
          },
        }
      : {}),
  };

  return { output, stepResults };
}

type StepLevelLaneOutcome =
  | { readonly kind: 'fallback-monolithic' }
  | { readonly kind: 'outcome'; readonly outcome: RunOutcome }
  | { readonly kind: 'infra-failed'; readonly error: RunError };

async function sweepDeadSessionBestEffort(session: SessionHandle, ref: RunRef): Promise<void> {
  try {
    await control.sweepSessionActivity(session);
  } catch (err) {
    if (isCancellation(err)) throw err;
    log.warn('sweepSessionActivity unavailable or failed; falling back to sweepDevice', {
      sessionId: session.sessionId,
      error: String(err).slice(0, 200),
    });
    try {
      await control.sweepDevice(ref);
    } catch (sweepErr) {
      if (isCancellation(sweepErr)) throw sweepErr;
      log.warn('fallback sweepDevice failed', { error: String(sweepErr).slice(0, 200) });
    }
  }
}

async function runWebStepsOnSession(
  input: TestRunInput,
  lane: 'real' | 'mock',
  userRef: string | null,
  stepHandoff: StepHandoffWorkflowResolution | undefined,
  nextRunAttempt: () => number,
): Promise<StepLevelLaneOutcome> {
  const ref = { teamId: input.teamId, runId: input.runId };
  const plannedSteps = buildPlannedWebSteps(input.job, stepHandoff);
  const executableSteps = plannedSteps.filter((s) => !s.skipped);
  const primaryRunner: StepRunnerKind = input.job.runner === 'midscene' ? 'midscene' : 'e2e';
  const targetOrigin = targetOriginOf(input.job.targetUrl);

  const finalSummaries = new Map<number, StepAttemptSummary>();
  const completedRunners: StepRunnerKind[] = [];
  let completedCount = 0;
  let lastError: RunError | null = null;

  for (let sessionAttempt = 1; sessionAttempt <= INFRA_ATTEMPTS_PER_LANE; sessionAttempt++) {
    const attemptInput = {
      ...input,
      lane,
      attempt: sessionAttempt,
      runAttempt: nextRunAttempt(),
      userRef,
      ...(stepHandoff && stepHandoff.mode !== 'NONE' ? { stepHandoff } : {}),
      ...(targetOrigin ? { targetOrigin } : {}),
    };

    let session: SessionHandle | null = null;
    let sessionCrashed = false;
    let releaseOutcome: 'ok' | 'failed' | 'cancelled' = 'ok';
    let finalizedArtifacts: FinalizedSessionArtifacts | null = null;
    let terminalVerdict: 'PASS' | 'FAILED' | 'BLOCKED' | null = null;
    let terminalSummary: StepAttemptSummary | null = null;
    const allAttemptSummaries: StepAttemptSummary[] = [];

    try {
      await preflight.acquireDevice(attemptInput);
      try {
        session = await sessionAcquire.acquireSessionActivity(attemptInput);
      } catch (acquireErr) {
        if (isCancellation(acquireErr)) throw acquireErr;
        if (sessionAttempt === 1 && isStepSessionUnavailableError(acquireErr)) {
          return { kind: 'fallback-monolithic' };
        }
        throw acquireErr;
      }

      const runnerQueueFor = (runner: StepRunnerKind): string =>
        session!.stickyTaskQueue ?? (runner === 'midscene' ? MIDSCENE_QUEUE : DEVICE_QUEUE);

      const executeSinglePlannedStep = async (
        planned: PlannedWebStep,
        initialRunner: StepRunnerKind,
      ): Promise<{ readonly continued: boolean; readonly winningRunner: StepRunnerKind; readonly finalSummary: StepAttemptSummary }> => {
        const stepInput1: StepAttemptInput = {
          session: session!,
          job: input.job,
          stepOrdinal: planned.stepOrdinal,
          stepId: planned.stepId,
          step: planned.step,
          attempt: 1,
          runner: initialRunner,
          userRef,
        };
        const attempt1 = await stepRunnerProxy(runnerQueueFor(initialRunner), planned.step).runStepActivity(stepInput1);
        allAttemptSummaries.push(attempt1);

        if (attempt1.status === 'PASSED' || attempt1.status === 'SKIPPED') {
          return { continued: true, winningRunner: initialRunner, finalSummary: attempt1 };
        }

        // D16: an evaluated FAILED product assertion is NEVER retried and NEVER escalated on this session.
        if (attempt1.status === 'FAILED') {
          return { continued: false, winningRunner: initialRunner, finalSummary: attempt1 };
        }

        // BLOCKED: escalate to Midscene Attempt 2 on the SAME live SessionHandle only when safe & non-mutating.
        if (
          initialRunner === 'e2e' &&
          isEscalatableStepBlock(attempt1) &&
          canEscalateStepToMidscene(input.job, planned.step)
        ) {
          const stepInput2: StepAttemptInput = {
            session: session!,
            job: input.job,
            stepOrdinal: planned.stepOrdinal,
            stepId: planned.stepId,
            step: planned.step,
            attempt: 2,
            runner: 'midscene',
            userRef,
            escalationReason: attempt1.reason ?? attempt1.failureCode ?? 'BLOCKED',
          };
          let attempt2: StepAttemptSummary | null = null;
          try {
            attempt2 = await stepRunnerProxy(runnerQueueFor('midscene')).runStepActivity(stepInput2);
          } catch (midsceneErr) {
            if (isCancellation(midsceneErr)) throw midsceneErr;
            if (isStickyWorkerCrash(midsceneErr, session)) throw midsceneErr;
            log.warn('midscene step escalation failed with infra error; preserving Attempt 1 BLOCKED verdict', {
              stepId: planned.stepId,
              stepOrdinal: planned.stepOrdinal,
              error: String(midsceneErr).slice(0, 200),
            });
          }

          if (!attempt2) {
            return { continued: false, winningRunner: initialRunner, finalSummary: attempt1 };
          }

          allAttemptSummaries.push(attempt2);
          const passed = attempt2.status === 'PASSED' || attempt2.status === 'SKIPPED';
          return { continued: passed, winningRunner: 'midscene', finalSummary: attempt2 };
        }

        return { continued: false, winningRunner: initialRunner, finalSummary: attempt1 };
      };

      // On sticky worker recovery, replay completed prefix steps on the fresh SessionHandle before resuming,
      // unless rerunBlocker forbids repeating the job's steps (mutating acts, disposableInbox, EXECUTED_SOURCE_PREFIX).
      let prefixFailed = false;
      if (sessionAttempt > 1 && completedCount > 0) {
        const recoveryBlocker = rerunBlocker(input.job, stepHandoff);
        if (recoveryBlocker && patched(LOST_SESSION_STOP_PATCH)) {
          const nonReplayableErr: RunError = {
            code: lastError?.code ?? 'NON_RETRYABLE_RECOVERY',
            message: `${lastError?.message ?? 'Step-level session recovery stopped'}; cannot replay completed steps because ${recoveryBlocker}`.slice(0, 900),
            stage: lastError?.stage ?? 'execute',
            retryable: false,
          };
          return { kind: 'outcome', outcome: { kind: 'error', error: nonReplayableErr } };
        }
        for (let prefixIdx = 0; prefixIdx < completedCount; prefixIdx++) {
          const planned = executableSteps[prefixIdx]!;
          const runnerForPrefix = completedRunners[prefixIdx] ?? primaryRunner;
          const replayRes = await executeSinglePlannedStep(planned, runnerForPrefix);
          finalSummaries.set(planned.stepOrdinal, replayRes.finalSummary);
          if (!replayRes.continued) {
            terminalVerdict = replayRes.finalSummary.status === 'FAILED' ? 'FAILED' : 'BLOCKED';
            terminalSummary = replayRes.finalSummary;
            prefixFailed = true;
            break;
          }
        }
      }

      if (!prefixFailed) {
        for (let idx = completedCount; idx < executableSteps.length; idx++) {
          const planned = executableSteps[idx]!;
          const res = await executeSinglePlannedStep(planned, primaryRunner);
          finalSummaries.set(planned.stepOrdinal, res.finalSummary);
          if (!res.continued) {
            terminalVerdict = res.finalSummary.status === 'FAILED' ? 'FAILED' : 'BLOCKED';
            terminalSummary = res.finalSummary;
            break;
          }
          completedRunners[idx] = res.winningRunner;
          completedCount = idx + 1;
        }
        if (terminalVerdict === null) {
          terminalVerdict = 'PASS';
        }
      }
      releaseOutcome = 'ok';
    } catch (error) {
      if (isCancellation(error)) {
        releaseOutcome = 'cancelled';
        throw error;
      }
      releaseOutcome = 'failed';
      const crashed = isStickyWorkerCrash(error, session);
      sessionCrashed = crashed;
      lastError = asRunError(error, 'execute');
      if (crashed) {
        lastError = {
          code: 'WORKER_LOST',
          message: `Sticky session worker stopped responding at step ${completedCount + 1}; recovering on a fresh session`,
          stage: 'execute',
          retryable: true,
        };
      }
      log.warn(crashed ? 'sticky session worker crashed; sweeping lease' : 'step-level infrastructure attempt failed', {
        lane,
        sessionAttempt,
        completedCount,
        code: lastError.code,
      });
      await control.noteAttempt({ ref, lane, attempt: sessionAttempt, error: lastError });
      if (lastError.code === 'REPLAY_STALE') {
        return { kind: 'outcome', outcome: { kind: 'error', error: lastError } };
      }
      if (completedCount > 0) {
        const recoveryBlocker = rerunBlocker(input.job, stepHandoff);
        if (recoveryBlocker && patched(LOST_SESSION_STOP_PATCH)) {
          return {
            kind: 'outcome',
            outcome: {
              kind: 'error',
              error: {
                ...lastError,
                retryable: false,
                message: `${lastError.message}; cannot replay completed steps because ${recoveryBlocker}`.slice(0, 900),
              },
            },
          };
        }
      }
      if (!lastError.retryable) break;
    } finally {
      if (session) {
        const heldSession = session;
        const wasCrashed = sessionCrashed;
        await CancellationScope.nonCancellable(async () => {
          if (wasCrashed) {
            await sweepDeadSessionBestEffort(heldSession, ref);
            return;
          }
          try {
            finalizedArtifacts = await sessionFinalizeProxy(heldSession.stickyTaskQueue ?? DEVICE_QUEUE).finalizeSessionActivity({
              session: heldSession,
              teamId: input.teamId,
              runId: input.runId,
              outcome: releaseOutcome,
              stepSummaries: allAttemptSummaries,
              plannedSteps: executableSteps.map((p) => ({
                stepOrdinal: p.stepOrdinal,
                type: p.step.type === 'assert' ? 'assert' : p.step.type === 'screenshot' ? 'screenshot' : 'act',
                title: p.step.title ?? `Step ${p.stepOrdinal}`,
              })),
              flowName: input.job.testTitle || 'plain-language',
              runAttempt: attemptInput.runAttempt,
              hasVerdict: terminalVerdict !== null,
            });
          } catch (finalizeErr) {
            if (isCancellation(finalizeErr)) throw finalizeErr;
            log.warn('finalizeSessionActivity failed; sweeping session lease', {
              sessionId: heldSession.sessionId,
              error: String(finalizeErr).slice(0, 200),
            });
            await sweepDeadSessionBestEffort(heldSession, ref);
          }
        });
      }
    }

    if (terminalVerdict !== null) {
      const verdict = buildStepLevelVerdict(
        input.job,
        plannedSteps,
        finalSummaries,
        terminalVerdict,
        terminalSummary,
        finalizedArtifacts,
      );
      return { kind: 'outcome', outcome: { kind: 'verdict', ...verdict } };
    }
  }

  return {
    kind: 'infra-failed',
    error: lastError ?? { code: 'NO_LANE', message: 'Step-level web session failed on lane', stage: 'execute', retryable: false },
  };
}

/** Where a run's executions have got to: its attempts, every lane counted, and the lane now in use. */
interface RunTrace {
  /** The engine keeps this number with the attempt's steps. */
  runAttempt: number;
  lane: Lane | null;
}

/**
 * Pure guard: why a failed test must not be run a second time, or null when it may be. A rerun only
 * tells flaky from failed when nothing changed, so a test that changes what it tests is not repeated.
 */
export function rerunBlocker(job: RunJob, stepHandoff?: StepHandoffWorkflowResolution): string | null {
  if (job.e2e) return 'a coded journey does not say whether its steps are safe to repeat';
  if (job.disposableInbox) return 'its signup inbox belongs to one attempt';
  if (stepHandoff?.mode === 'EXECUTED_SOURCE_PREFIX') return 'its starting state was made for one attempt';
  for (const step of [...(job.setup ?? []), ...job.steps]) {
    if (step.disabled) continue;
    if (step.type === 'act' && MUTATING_ACT_VERB_RE.test(step.title)) return `the step "${step.title.slice(0, 120)}" changes data`;
    if (step.type !== 'act' && step.type !== 'assert' && step.type !== 'screenshot' && step.type !== 'login') {
      return `a ${step.type} step is not safe to repeat`;
    }
  }
  return null;
}

/** What failed, in one line, from a FAILED verdict's own output. */
function failureReason(output: TestOutput): string {
  const text = output.issues?.[0]?.description || output.description || 'The test failed';
  return text.split('\n', 1)[0]!.trim().slice(0, 300) || 'The test failed';
}

/**
 * The run's outcome, with a first FAILED confirmed by one rerun: PASS makes the run FLAKY, FAILED
 * keeps it FAILED, and a rerun with no verdict is QA.army's ERROR, not the product's.
 */
async function runConfirmed(
  input: TestRunInput,
  lanes: Lane[],
  userRef: string | null,
  stepHandoff?: StepHandoffWorkflowResolution,
): Promise<RunOutcome> {
  const ref = { teamId: input.teamId, runId: input.runId };
  const trace: RunTrace = { runAttempt: 0, lane: null };
  const first = await runLanes(input, lanes, userRef, stepHandoff, trace);
  if (first.kind !== 'verdict' || first.output.result !== 'FAILED' || trace.lane === null) return first;
  if (!patched(FLAKE_RERUN_PATCH)) return first;

  const lane = trace.lane;
  const reason = failureReason(first.output);
  const confirmed = (rerun: Confirmation['rerun'], detail?: string): Confirmation => ({
    first: 'FAILED',
    rerun,
    reason,
    ...(detail ? { detail } : {}),
  });
  const blocker = rerunBlocker(input.job, stepHandoff);
  if (blocker) return { ...first, confirmation: confirmed('NOT_RUN', blocker) };
  try {
    await control.keepFirstFailure(ref);
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('the first failure could not be kept; not rerunning', { error: String(error).slice(0, 200) });
    return { ...first, confirmation: confirmed('NOT_RUN', "the first failure's evidence could not be kept") };
  }
  await control.noteAttempt({
    ref,
    lane,
    attempt: trace.runAttempt,
    error: { code: 'TEST_FAILED', message: reason, stage: 'execute', retryable: false },
  });

  const second = await runLanes(input, [lane], userRef, stepHandoff, trace);
  if (second.kind === 'verdict' && second.output.result === 'PASS') return { ...second, confirmation: confirmed('PASS') };
  if (second.kind === 'verdict' && second.output.result === 'FAILED') return { ...second, confirmation: confirmed('FAILED') };
  const detail = second.kind === 'error' ? `${second.error.code}: ${second.error.message}` : (second.output.description || 'The rerun was blocked');
  return {
    kind: 'error',
    error: {
      code: 'RERUN_UNVERIFIED',
      message: `Failed once (${reason}), and QA.army could not finish the rerun: ${detail}`.slice(0, 900),
      stage: 'execute',
      retryable: true,
    },
    confirmation: confirmed('NO_VERDICT', detail.slice(0, 300)),
  };
}

async function runLanes(
  input: TestRunInput,
  lanes: Lane[],
  userRef: string | null,
  stepHandoff: StepHandoffWorkflowResolution | undefined,
  trace: RunTrace,
): Promise<RunOutcome> {
  const ref = { teamId: input.teamId, runId: input.runId };
  let last: RunError | null = null;
  for (const lane of lanes) {
    trace.lane = lane;
    if (
      input.job.platform === 'web' &&
      lane !== 'devicefarm' &&
      !input.job.e2e &&
      input.job.runner !== 'hermes' &&
      patched(STEP_LEVEL_EXECUTION_PATCH)
    ) {
      const runAttemptBefore = trace.runAttempt;
      const stepOutcome = await runWebStepsOnSession(input, lane, userRef, stepHandoff, () => ++trace.runAttempt);
      if (stepOutcome.kind === 'outcome') {
        return stepOutcome.outcome;
      }
      if (stepOutcome.kind === 'infra-failed') {
        last = stepOutcome.error;
        continue;
      }
      // `fallback-monolithic`: worker does not support step-level sessions yet -> restore runAttempt and fall through to `runFlow`.
      trace.runAttempt = runAttemptBefore;
    }

    for (let attempt = 1; attempt <= INFRA_ATTEMPTS_PER_LANE; attempt++) {
      const attemptInput = {
        ...input,
        lane,
        attempt,
        runAttempt: ++trace.runAttempt,
        userRef,
        ...(stepHandoff && stepHandoff.mode !== 'NONE' ? { stepHandoff } : {}),
      };
      try {
        await preflight.acquireDevice(attemptInput);
        const runnerProxy =
          lane !== 'devicefarm' && input.job.runner === 'midscene' && patched(MIDSCENE_RUNNER_PATCH)
            ? midsceneDevice
            : lane === 'devicefarm'
              ? farmDevice
              : device;
        const verdict = await runnerProxy.runFlow(attemptInput);
        if (
          runnerProxy === device &&
          canEscalateBlockedWebRunToMidscene(input.job, lane, verdict) &&
          patched(MIDSCENE_FALLBACK_PATCH)
        ) {
          try {
            const fallbackAttemptInput = {
              ...attemptInput,
              attempt: attempt + 1,
              runAttempt: ++trace.runAttempt,
              job: { ...attemptInput.job, runner: 'midscene' as const },
            };
            await preflight.acquireDevice(fallbackAttemptInput);
            const midsceneVerdict = await midsceneDevice.runFlow(fallbackAttemptInput);
            return { kind: 'verdict', ...midsceneVerdict };
          } catch (fallbackErr) {
            if (isCancellation(fallbackErr)) throw fallbackErr;
            log.warn('midscene fallback unavailable; preserving primary e2e blocked verdict', {
              lane,
              attempt,
              error: String(fallbackErr).slice(0, 200),
            });
          }
        }
        return { kind: 'verdict', ...verdict };
      } catch (error) {
        if (isCancellation(error)) throw error;
        last = asRunError(error, 'execute');
        log.warn('infrastructure attempt failed', { lane, attempt, code: last.code });
        await control.noteAttempt({ ref, lane, attempt, error: last });
        // A stale recording is the test's, not the lane's: the run ends here. No patched() needed, as no history before strictReplay holds REPLAY_STALE.
        if (last.code === 'REPLAY_STALE') return { kind: 'error', error: last };
        if (!last.retryable) break; // this lane can't run this test: try the next lane
      }
    }
  }
  return { kind: 'error', error: last ?? { code: 'NO_LANE', message: 'No lane ran', stage: 'plan', retryable: false } };
}

/** Reads the RunError an activity attached, or describes a Temporal failure (a dead worker, no device in time). */
function asRunError(error: unknown, stage: string): RunError {
  const cause = error instanceof ActivityFailure ? error.cause : error;
  if (cause instanceof ApplicationFailure) {
    const attached = cause.type === ENGINE_FAILURE ? (cause.details?.[0] as RunError | undefined) : undefined;
    if (attached) return attached;
    return { code: cause.type ?? 'ACTIVITY_FAILED', message: cause.message, stage, retryable: !cause.nonRetryable };
  }
  if (cause instanceof TimeoutFailure) {
    if (cause.timeoutType === 'HEARTBEAT') {
      return { code: 'WORKER_LOST', message: 'The worker running this attempt stopped responding', stage, retryable: true };
    }
    if (cause.timeoutType === 'SCHEDULE_TO_START') {
      return { code: 'NO_DEVICE', message: 'No device became free in time', stage: 'dispatch', retryable: false };
    }
    return { code: 'ATTEMPT_TIMEOUT', message: 'The attempt ran past its time limit', stage, retryable: true };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { code: 'WORKFLOW_ERROR', message, stage, retryable: false };
}
