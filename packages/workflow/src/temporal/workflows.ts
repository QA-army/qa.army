// One test run, as one Temporal workflow (ADR-009): plan → user → for each lane, pre-flight then
// one device attempt → the recording's preview → the device log → the screengraph → the app map → evidence → one status stamp,
// with cleanup on every exit path. The workflow is generic: what a lane is, who the user is and
// how a device is driven are all activities.
// Rules it enforces (D16):
// - A verdict ends the run. It is never retried and never rerun on another lane.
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
import type { RunJob } from '../runs/engine.ts';
import type { RunError, RunOutcome } from '../runs/lifecycle.ts';
import type { RunActivities } from './activities.ts';
import {
  APP_MAP_PATCH,
  DEVICE_FARM_QUEUE,
  DEVICE_LOGS_PATCH,
  DEVICE_QUEUE,
  ENGINE_FAILURE,
  INFRA_ATTEMPTS_PER_LANE,
  type Lane,
  MIDSCENE_FALLBACK_PATCH,
  MIDSCENE_QUEUE,
  MIDSCENE_RUNNER_PATCH,
  RECORDING_PREVIEW_PATCH,
  type RunRef,
  RUNS_QUEUE,
  SCREENGRAPH_PATCH,
  STEP_HANDOFF_PATCH,
  type StepHandoffWorkflowResolution,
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
    const outcome = await runLanes(input, plan.lanes, userRef, handoffResolution);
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
  /\b(?:delete|remove|destroy|purchase|buy|pay|checkout|place\s+order|submit\s+(?:order|payment|application)|transfer|withdraw|deposit|sign\s*up|create\s+account|register)\b/i;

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

async function runLanes(
  input: TestRunInput,
  lanes: Lane[],
  userRef: string | null,
  stepHandoff?: StepHandoffWorkflowResolution,
): Promise<RunOutcome> {
  const ref = { teamId: input.teamId, runId: input.runId };
  let last: RunError | null = null;
  // The run's attempts, every lane counted: the engine keeps its number with the attempt's steps.
  let runAttempt = 0;
  for (const lane of lanes) {
    for (let attempt = 1; attempt <= INFRA_ATTEMPTS_PER_LANE; attempt++) {
      const attemptInput = {
        ...input,
        lane,
        attempt,
        runAttempt: ++runAttempt,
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
              runAttempt: ++runAttempt,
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
