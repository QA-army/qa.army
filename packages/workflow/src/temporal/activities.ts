// The run workflow's activities (ADR-009). Everything QA-ARMY-specific (which lanes exist, users,
// pre-flight checks, the engines) comes in through ActivityDeps, so the workflow stays generic.
// Each activity reads and writes through the store and holds nothing in memory between calls:
// a run can move between workers, and a worker can die mid-run.
import { ApplicationFailure, Context } from '@temporalio/activity';
import type { DeviceFarmName, StepResult } from '@qa-army-platform/contracts';
import { type AppMapOutcome, appMapWords } from '../runs/app-map.ts';
import { type Engine, EngineError, type RunJob, type RunPatch, type WebPlanAuthContinuation, type WebPlanCapturePolicy, type WebPlanStepHandoff } from '../runs/engine.ts';
import { type DeviceLogsOutcome, deviceLogsWords } from '../runs/device-logs.ts';
import { VIDEO_FILE } from '../runs/e2e/evidence.ts';
import { type EvidenceStore, isEvidenceName } from '../runs/evidence.ts';
import { finishRun, markRunning, recordPatch, type RunError, type RunOutcome, runError, saveStepResult, UNLESS_CANCELLED } from '../runs/lifecycle.ts';
import { checkEvidence, writeManifest } from '../runs/manifest.ts';
import { type PreviewOutcome, previewWords } from '../runs/recording-preview.ts';
import { type ScreengraphOutcome, screengraphWords } from '../runs/screengraph.ts';
import { STEPS_FILE, type StepActivity, type StepStatus, type StepType, type StoredStep, type StoredSteps } from '../runs/steps.ts';
import { type EvidenceFacts, stampRun } from '../status/run-status.ts';
import type { Store } from '../store/store.ts';
import {
  type AcquireSessionInput,
  type AttemptInput,
  ENGINE_FAILURE,
  FIRST_FAILURE_PREFIX,
  type FinalizedSessionArtifacts,
  type FinalizeSessionInput,
  type Lane,
  MAX_SESSION_HANDLE_BYTES,
  type RunPlan,
  type RunRef,
  type SessionHandle,
  type StepAttemptFailureCode,
  type StepAttemptInput,
  type StepAttemptSummary,
  type StepHandoffWorkflowResolution,
  type TestRunInput,
  type Verdict,
} from './shared.ts';

/** The TEST account a run used, as its run page names it: never an email or password (qa-army/users.ts). */
export interface AccountLabel {
  label: string;
  /** 1-based: "TEST account #2". */
  number: number;
  /** pool: one of the pool's own accounts; shared: Phase 0's one user, every run's. */
  kind: 'pool' | 'shared';
}

/** Leases a user for a run and gives it back. Implementations hold credentials; activities pass references only. */
export interface UserPool {
  lease(runId: string, job: RunJob): Promise<string | null>;
  release(runId: string): Promise<void>;
  /**
   * A sign of the run's life, so its lease doesn't lapse (qa-army/users.ts): with the ref, a lease the
   * pool lost (a worker restart) is taken back if it's free. False when another run holds the account.
   */
  renew?(runId: string, ref?: string | null): boolean;
  /** What the run records of its account: label and number, never credentials. */
  account?(ref: string): AccountLabel | undefined;
}

export interface ActivityDeps {
  store: Store;
  /** The engine behind each lane. A lane with no engine can't run here. */
  engines: Partial<Record<Lane, Engine>>;
  now?: () => Date;
  /**
   * The lanes a job may use, in order of preference. Default: every lane with an engine, real first (D16).
   * Whatever it says, a Device Farm job runs on lane devicefarm only, and no other job ever does (farmLanes).
   */
  lanesFor?: (job: RunJob) => Lane[];
  /** Pre-flight per lane, before a device is taken. Throws an EngineError when the lane can't run now. */
  preflight?: Partial<Record<Lane, (input: AttemptInput) => Promise<void>>>;
  users?: UserPool;
  /**
   * Ends any device session this run left behind, e.g. after its worker died, on the farm the run asked
   * for (its input.farm: BrowserStack unless set). Farm unset: the run couldn't be read, so every farm's.
   * Idempotent, and a no-op for a run it doesn't know (sweepByFarm).
   */
  sweepDevice?: (runId: string, farm?: DeviceFarmName) => Promise<void>;
  /**
   * Sweeps orphaned device/browser sessions across configured providers (OdrSessionSweepWorkflow).
   * Unset: safe no-op returning `{ swept: 0, unverified: 0 }`.
   */
  sweepOrphanedSessions?: () => Promise<{ swept: number; unverified: number }>;
  /** How often runFlow proves it's alive. Keep it well under the workflow's heartbeat timeout. */
  heartbeatMs?: number;
  /** The runs' evidence: collectArtifacts writes each run's manifest and checks it. */
  evidence?: EvidenceStore;
  /**
   * Makes the run's recording preview from its stored video (runs/recording-preview.ts
   * makeRecordingPreview), before the manifest is written. Unset: no previews on this worker.
   */
  previewRecording?: (ref: RunRef, signal: AbortSignal) => Promise<PreviewOutcome>;
  /**
   * Keeps a BrowserStack run's device log and its log checks (runs/device-logs.ts keepDeviceLogs),
   * before the manifest is written. Unset: no device logs on this worker. Never called for a Device
   * Farm run: the relay has no session for it, and the farm keeps its own device log (collect).
   */
  deviceLogs?: (job: RunJob, signal: AbortSignal) => Promise<DeviceLogsOutcome>;
  /**
   * Builds the run's screengraph from its steps and screen reads (runs/screengraph.ts makeScreengraph),
   * before the manifest is written. Unset: no screengraphs on this worker.
   */
  screengraph?: (job: RunJob, signal: AbortSignal) => Promise<ScreengraphOutcome>;
  /**
   * Places the run's screengraph on its team's app map (runs/app-map.ts makeAppMapPlacement), after
   * the screengraph is built. Unset: no app maps on this worker.
   */
  appMap?: (job: RunJob, signal: AbortSignal) => Promise<AppMapOutcome>;
  /**
   * Resolves 1-hop verified Step handoff mappings on control capacity and reconciles Run-owned
   * temporary entities on worker crash, failure, or cancellation.
   */
  stepHandoff?: {
    resolve: (input: TestRunInput) => Promise<StepHandoffWorkflowResolution>;
    reconcileCleanup: (ref: RunRef) => Promise<{ cleaned: number; failed: number }>;
  };
  /**
   * Optional Wave 1/2 step-level session lifecycle and per-step runner hooks.
   * When omitted, existing callers remain 100% backwards-compatible and `testRunWorkflow`
   * falls back cleanly to monolithic `runFlow`.
   */
  stepSessions?: {
    acquire: (
      input: AcquireSessionInput,
      context: { signal: AbortSignal; heartbeat: (details?: unknown) => void },
    ) => Promise<SessionHandle>;
    runStep: (
      input: StepAttemptInput,
      context: {
        signal: AbortSignal;
        heartbeat: (details?: unknown) => void;
        onStepResult: (step: StepResult) => Promise<void>;
        record: (patch: RunPatch) => Promise<void>;
      },
    ) => Promise<StepAttemptSummary>;
    finalize: (
      input: FinalizeSessionInput,
      context: { signal: AbortSignal; heartbeat: (details?: unknown) => void },
    ) => Promise<FinalizedSessionArtifacts>;
    sweepSession?: (session: SessionHandle) => Promise<void>;
  };
}

const LANES: readonly Lane[] = ['real', 'mock', 'devicefarm'];

/** Bounded concurrency for copying first-failure evidence before a confirmation rerun. */
export const KEEP_FIRST_FAILURE_CONCURRENCY = 8;

const isDeviceFarmJob = (job: RunJob): boolean => job.farm === 'aws-device-farm';

/** The lanes a job's farm allows: a Device Farm job runs on lane devicefarm only, and any other job never does. */
const farmLanes = (job: RunJob): readonly Lane[] => (isDeviceFarmJob(job) ? ['devicefarm'] : ['real', 'mock']);

const FARM_UNAVAILABLE: RunError = {
  code: 'FARM_UNAVAILABLE',
  message: "this worker has no Device Farm farm (QA_ARMY_DEVICE_FARM_PROJECT_ARN unset), so a Device Farm run can't run here",
  stage: 'plan',
  retryable: false,
};

/**
 * sweepDevice from each farm's own sweep: a run's sweep goes to its own farm only, so a BrowserStack run
 * never pages through Device Farm's sessions; with no farm named, every farm's. No sweep at all: undefined.
 */
export function sweepByFarm(sweeps: Partial<Record<DeviceFarmName, (runId: string) => Promise<void>>>): ActivityDeps['sweepDevice'] {
  const every = Object.values(sweeps).filter((sweep) => sweep !== undefined);
  if (every.length === 0) return undefined;
  return async (runId, farm) => {
    const chosen = farm ? [sweeps[farm]].filter((sweep) => sweep !== undefined) : every;
    await Promise.all(chosen.map((sweep) => sweep(runId)));
  };
}

/** An engine error as an activity failure: its type says so, and its details carry the RunError for the workflow. */
function engineFailure(error: unknown): ApplicationFailure {
  const runErr: RunError = runError(error);
  return ApplicationFailure.create({ type: ENGINE_FAILURE, message: runErr.message, details: [runErr], nonRetryable: !runErr.retryable });
}

const ENDPOINT_REF_PATTERN = /^[a-z0-9][a-z0-9._-]{1,32}:[A-Za-z0-9._-]{1,128}$/;
const FORBIDDEN_ENDPOINT_SECRET_RE = /(?:wss?:\/\/|https?:\/\/|[?&](?:token|api[_-]?key|auth|secret|key)=|authorization|bearer\s+)/i;

function validateSessionHandle(handle: SessionHandle): SessionHandle {
  if (!ENDPOINT_REF_PATTERN.test(handle.endpointRef) || FORBIDDEN_ENDPOINT_SECRET_RE.test(handle.endpointRef)) {
    throw new EngineError(
      'UNSAFE_SESSION_HANDLE',
      'SessionHandle.endpointRef must be an opaque "<provider>:<leaseId>" reference without URLs or secrets',
      { stage: 'dispatch', retryable: false },
    );
  }
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(handle.targetOrigin);
  } catch {
    throw new EngineError(
      'UNSAFE_SESSION_HANDLE',
      'SessionHandle.targetOrigin must be a valid http(s) origin without credentials, paths, or query tokens',
      { stage: 'dispatch', retryable: false },
    );
  }
  if (
    (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') ||
    parsedOrigin.origin !== handle.targetOrigin ||
    parsedOrigin.username !== '' ||
    parsedOrigin.password !== ''
  ) {
    throw new EngineError(
      'UNSAFE_SESSION_HANDLE',
      'SessionHandle.targetOrigin must be a clean http(s) origin without credentials, paths, or query tokens',
      { stage: 'dispatch', retryable: false },
    );
  }
  const { targetOrigin: _targetOrigin, ...rest } = handle;
  if (FORBIDDEN_ENDPOINT_SECRET_RE.test(JSON.stringify(rest))) {
    throw new EngineError(
      'UNSAFE_SESSION_HANDLE',
      'SessionHandle payload must not contain raw CDP endpoints, tokens, or auth headers',
      { stage: 'dispatch', retryable: false },
    );
  }
  const serialized = JSON.stringify(handle);
  const byteLength = Buffer.byteLength(serialized, 'utf8');
  if (byteLength > MAX_SESSION_HANDLE_BYTES) {
    throw new EngineError(
      'UNSAFE_SESSION_HANDLE',
      `SessionHandle exceeds ${MAX_SESSION_HANDLE_BYTES} byte Temporal history budget (${byteLength} bytes)`,
      { stage: 'dispatch', retryable: false },
    );
  }
  return handle;
}

function resolveRawStepIndex(job: RunJob, stepOrdinal: number): number {
  const allSteps = [...(job.setup ?? []), ...(job.steps ?? [])];
  let enabledOrdinal = 0;
  for (let rawIndex = 0; rawIndex < allSteps.length; rawIndex++) {
    if (allSteps[rawIndex]?.disabled) continue;
    enabledOrdinal += 1;
    if (enabledOrdinal === stepOrdinal) return rawIndex;
  }
  return Math.max(0, stepOrdinal - 1);
}

function stepErrorCodeOf(code: StepAttemptFailureCode | undefined): StepResult['errorCode'] {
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
      return null;
  }
}

function summaryToStepResult(summary: StepAttemptSummary, job: RunJob, startedAt: Date, completedAt: Date): StepResult {
  return {
    stepIndex: resolveRawStepIndex(job, summary.stepOrdinal),
    status:
      summary.status === 'PASSED'
        ? 'passed'
        : summary.status === 'SKIPPED'
          ? 'skipped'
          : 'failed',
    startedAt: startedAt.toISOString(),
    completedAt: completedAt.toISOString(),
    error: summary.status === 'FAILED' || summary.status === 'BLOCKED' ? (summary.reason ?? summary.failureCode ?? 'Step did not pass') : null,
    errorCode: stepErrorCodeOf(summary.failureCode),
    summary: summary.reason ?? `${summary.runner} attempt ${summary.attempt}: ${summary.status.toLowerCase()}`,
    retried: summary.attempt > 1,
    startedAtMs: summary.replayStartOffsetMs,
    completedAtMs: summary.replayEndOffsetMs,
  };
}

function activityRuntime(): {
  signal: AbortSignal;
  heartbeat: (details?: unknown) => void;
  warn: (message: string, attrs?: Record<string, unknown>) => void;
} {
  try {
    const ctx = Context.current();
    return {
      signal: ctx.cancellationSignal,
      heartbeat: (details) => ctx.heartbeat(details),
      warn: (message, attrs) => ctx.log.warn(message, attrs),
    };
  } catch {
    const controller = new AbortController();
    return {
      signal: controller.signal,
      heartbeat: () => {},
      warn: (message) => console.warn(message),
    };
  }
}

type ExtendedStepHandoffResolution = StepHandoffWorkflowResolution & {
  webStepHandoff?: WebPlanStepHandoff;
  authContinuation?: WebPlanAuthContinuation;
  capturePolicy?: WebPlanCapturePolicy;
  skippedPrefixHash?: string;
  handoffMode?: WebPlanStepHandoff['handoffMode'];
};

const CAPTURE_POLICY_RANK: Readonly<Record<WebPlanCapturePolicy, number>> = {
  STANDARD: 0,
  SANITIZED_FULL_CHROME: 1,
  ENTIRE_ATTEMPT_NO_VIDEO: 2,
};

function strictestCapturePolicy(
  ...policies: readonly (WebPlanCapturePolicy | undefined)[]
): WebPlanCapturePolicy | undefined {
  let best: WebPlanCapturePolicy | undefined;
  for (const policy of policies) {
    if (!policy || !(policy in CAPTURE_POLICY_RANK)) continue;
    if (!best || CAPTURE_POLICY_RANK[policy] > CAPTURE_POLICY_RANK[best]) {
      best = policy;
    }
  }
  return best;
}

function mergeAttemptStepHandoff(input: AttemptInput): RunJob {
  const resolution = input.stepHandoff as ExtendedStepHandoffResolution | undefined;
  const existing = input.job.stepHandoff;
  const hasResolution = Boolean(resolution && resolution.mode !== 'NONE' && resolution.mode !== 'BLOCKED');
  if (!existing && !hasResolution) {
    return input.job;
  }
  const baseHandoff: WebPlanStepHandoff | undefined =
    existing && resolution?.webStepHandoff
      ? { ...resolution.webStepHandoff, ...existing }
      : existing ?? resolution?.webStepHandoff;

  const mergedAuthContinuation =
    existing?.authContinuation ?? resolution?.authContinuation ?? baseHandoff?.authContinuation;
  const mergedCapturePolicy = strictestCapturePolicy(
    resolution?.capturePolicy,
    existing?.capturePolicy,
    input.job.capturePolicy,
    mergedAuthContinuation?.capturePolicy,
    existing?.authContinuation?.capturePolicy,
    resolution?.authContinuation?.capturePolicy,
  );

  const resolvedMode: WebPlanStepHandoff['handoffMode'] | undefined =
    resolution?.handoffMode ??
    (resolution?.mode === 'REUSED_EXISTING_STATE' || resolution?.mode === 'EXECUTED_SOURCE_PREFIX'
      ? resolution.mode
      : undefined);

  const mergedHandoff: WebPlanStepHandoff | undefined = baseHandoff
    ? {
        ...baseHandoff,
        runId: input.runId,
        attemptNo: input.runAttempt ?? input.attempt,
        ...(resolution?.mappingId && !baseHandoff.mappingId ? { mappingId: resolution.mappingId } : {}),
        ...(resolution?.sourceTestId && !baseHandoff.sourceTestId ? { sourceTestId: resolution.sourceTestId } : {}),
        ...(resolution?.sourceTestVersion && !baseHandoff.sourceTestVersion ? { sourceTestVersion: resolution.sourceTestVersion } : {}),
        ...(resolvedMode ? { handoffMode: baseHandoff.handoffMode ?? resolvedMode } : {}),
        ...(resolution?.skippedPrefixHash && !baseHandoff.skippedPrefixHash ? { skippedPrefixHash: resolution.skippedPrefixHash } : {}),
        ...(mergedAuthContinuation ? { authContinuation: mergedAuthContinuation } : {}),
        ...(mergedCapturePolicy ? { capturePolicy: mergedCapturePolicy } : {}),
      }
    : mergedAuthContinuation
      ? {
          runId: input.runId,
          attemptNo: input.runAttempt ?? input.attempt,
          mappingId: resolution?.mappingId ?? `shm_auth_${input.runId}`,
          sourceTestId: resolution?.sourceTestId ?? (input.job.testId ?? 'unknown'),
          sourceTestName: input.job.testTitle,
          sourceTestVersion: resolution?.sourceTestVersion ?? 1,
          includedStepOrdinalEnd: mergedAuthContinuation.skipPrefixStepOrdinals.length || 1,
          omittedStepCount: 0,
          allowExistingStateReuse: mergedAuthContinuation.strategy === 'REUSE_SESSION_IF_SIGNED_IN',
          sourceSteps: [],
          handoffMode:
            resolution?.handoffMode ??
            (resolution?.mode === 'REUSED_EXISTING_STATE' || resolution?.mode === 'EXECUTED_SOURCE_PREFIX'
              ? resolution.mode
              : 'AUTH_CONTINUATION'),
          ...(resolution?.skippedPrefixHash ? { skippedPrefixHash: resolution.skippedPrefixHash } : {}),
          ...(mergedCapturePolicy ? { capturePolicy: mergedCapturePolicy } : {}),
          authContinuation: mergedAuthContinuation,
        }
      : undefined;

  return {
    ...input.job,
    ...(mergedCapturePolicy ? { capturePolicy: mergedCapturePolicy } : {}),
    ...(mergedHandoff ? { stepHandoff: mergedHandoff } : {}),
  };
}

export function createActivities(deps: ActivityDeps) {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const lanesFor = deps.lanesFor ?? ((job: RunJob) => LANES.filter((lane) => deps.engines[lane] && farmLanes(job).includes(lane)));
  const heartbeatMs = deps.heartbeatMs ?? 10_000;
  /** Keeps the run's account lease alive; an account another run now holds is one warning, and the run goes on. */
  const renewUser = (runId: string, ref?: string | null) => {
    if (!deps.users?.renew || deps.users.renew(runId, ref) !== false || !ref) return;
    const line = `run ${runId}: its test account (${deps.users.account?.(ref)?.label ?? 'unknown'}) is held by another run now; this run goes on with it`;
    try {
      Context.current().log.warn(line);
    } catch {
      console.warn(line);
    }
  };

  return {
    async planRun(input: TestRunInput): Promise<RunPlan> {
      // A run that asked for Device Farm runs there or nowhere: never on BrowserStack instead.
      if (isDeviceFarmJob(input.job) && !deps.engines.devicefarm) return { lanes: [], skip: FARM_UNAVAILABLE };
      const allowed = farmLanes(input.job);
      const lanes = lanesFor(input.job).filter((lane) => deps.engines[lane] && allowed.includes(lane));
      if (lanes.length === 0) {
        return { lanes, skip: { code: 'NO_LANE', message: 'No device lane can run this test here', stage: 'plan', retryable: false } };
      }
      return { lanes, skip: null };
    },

    async resolveStepHandoff(input: TestRunInput): Promise<StepHandoffWorkflowResolution> {
      if (!deps.stepHandoff) return { mode: 'NONE' };
      return deps.stepHandoff.resolve(input);
    },

    async reconcileHandoffCleanup(ref: RunRef): Promise<{ cleaned: number; failed: number }> {
      if (!deps.stepHandoff) return { cleaned: 0, failed: 0 };
      try {
        return await deps.stepHandoff.reconcileCleanup(ref);
      } catch (error) {
        const line = `run ${ref.runId}: handoff cleanup reconciliation failed (${String(error).slice(0, 200)})`;
        try {
          Context.current().log.warn(line);
        } catch {
          console.warn(line);
        }
        return { cleaned: 0, failed: 1 };
      }
    },

    async markRunning(ref: RunRef): Promise<boolean> {
      return markRunning(store, ref.teamId, ref.runId, now());
    },

    /**
     * Checks out the run's TEST account and records which one it is (input.testAccount: label and
     * number, never the email), so the run page names it. All busy: TEST_USER_BUSY, retried.
     * A Device Farm run takes none: its phone reaches no TEST, so an account would only sit idle.
     */
    async provisionUser(input: TestRunInput): Promise<string | null> {
      if (!deps.users || isDeviceFarmJob(input.job)) return null;
      let ref: string | null;
      try {
        ref = await deps.users.lease(input.runId, input.job);
      } catch (error) {
        throw error instanceof EngineError ? engineFailure(error) : error;
      }
      const account = ref ? deps.users.account?.(ref) : undefined;
      if (account) await recordPatch(store, input.teamId, input.runId, { input: { testAccount: account } });
      return ref;
    },

    /** Pre-flight only: it takes no device. Retryable failures (no slot yet) are retried by the activity's policy. */
    async acquireDevice(input: AttemptInput): Promise<void> {
      renewUser(input.runId, input.userRef);
      try {
        await deps.preflight?.[input.lane]?.(input);
      } catch (error) {
        throw engineFailure(error);
      }
    },

    /** Holds the device for one attempt. Returns the verdict; throws only for infrastructure errors. */
    async runFlow(input: AttemptInput): Promise<Verdict> {
      const engine = deps.engines[input.lane];
      if (!engine) throw engineFailure(new EngineError('NO_LANE', `No engine for the ${input.lane} lane on this worker`, { stage: 'dispatch' }));
      const context = Context.current();
      // Each heartbeat carries what the engine last said, so Temporal's UI shows what the run is doing.
      // (A stuck engine is caught by its own progress watchdog, which ends the attempt retryable.)
      let doing = '';
      renewUser(input.runId, input.userRef);
      const beat = setInterval(() => {
        context.heartbeat({ lane: input.lane, attempt: input.attempt, doing });
        renewUser(input.runId, input.userRef);
      }, heartbeatMs);
      try {
        const jobForAttempt = mergeAttemptStepHandoff(input);
        const result = await engine.execute(jobForAttempt, {
          signal: context.cancellationSignal,
          userRef: input.userRef,
          ...(input.runAttempt ? { attempt: input.runAttempt } : {}),
          onStepResult: async (step: StepResult) => {
            context.heartbeat({ lane: input.lane, attempt: input.attempt, step: step.stepIndex });
            await saveStepResult(store, input.teamId, input.runId, step).catch((error: unknown) => context.log.warn('step write failed', { error: String(error) }));
          },
          record: (patch) => recordPatch(store, input.teamId, input.runId, patch),
          onProgress: (line) => {
            doing = line.slice(0, 200);
          },
        });
        return { output: result.output, stepResults: result.stepResults };
      } catch (error) {
        if (context.cancellationSignal.aborted) throw context.cancellationSignal.reason;
        throw engineFailure(error);
      } finally {
        clearInterval(beat);
      }
    },

    /** Notes a failed infrastructure attempt on the run, so its page shows what was tried before the verdict. */
    async noteAttempt(input: { ref: RunRef; lane: Lane; attempt: number; error: RunError }): Promise<void> {
      const run = await store.getRun(input.ref.teamId, input.ref.runId);
      if (!run) return;
      const previous = Array.isArray(run.externalRef?.attempts) ? (run.externalRef.attempts as unknown[]) : [];
      const attempts = [...previous, { lane: input.lane, attempt: input.attempt, code: input.error.code, message: input.error.message, at: now().toISOString() }];
      await store.patchRun(input.ref.teamId, input.ref.runId, { externalRef: { ...run.externalRef, attempts } }, UNLESS_CANCELLED);
    },

    /**
     * The run's recording, made small enough to embed (runs/recording-preview.ts), once the run is
     * over and before its manifest, so the preview is listed and checked like every other item.
     * Best effort, all the way down: it never throws, so whatever happens to the preview (no ffmpeg,
     * too big, a damaged video) is one log line and the run ends exactly as it would have without
     * it. It heartbeats while ffmpeg works, so a cancel reaches it and a lost worker is noticed.
     */
    async previewRecording(ref: RunRef): Promise<string> {
      if (!deps.previewRecording) return 'off';
      const context = Context.current();
      const beat = setInterval(() => {
        context.heartbeat();
        renewUser(ref.runId);
      }, heartbeatMs);
      try {
        const outcome = await deps.previewRecording(ref, context.cancellationSignal);
        // A run with no video, or a preview already made, says nothing: neither is news.
        if (outcome.kept) context.log.info(previewWords(ref.runId, outcome));
        else if (outcome.reason !== 'no-recording' && outcome.reason !== 'current') context.log.warn(previewWords(ref.runId, outcome));
        return outcome.kept ? 'kept' : outcome.reason;
      } catch (error) {
        context.log.warn(previewWords(ref.runId, { kept: false, reason: 'failed', detail: String(error).slice(0, 200) }));
        return 'failed';
      } finally {
        clearInterval(beat);
      }
    },

    /**
     * The run's device log from BrowserStack, and the log checks its Verify steps asked for
     * (runs/device-logs.ts), once the run is over and before its manifest, so both are listed and
     * checked like every other item. Best effort, as the preview: it never throws, so a log that can't
     * be had is one log line and the run ends exactly as it would have without it.
     */
    async keepDeviceLogs(input: TestRunInput): Promise<string> {
      // The relay serves BrowserStack sessions only; a Device Farm run's log came with its collect.
      if (!deps.deviceLogs || isDeviceFarmJob(input.job)) return 'off';
      const context = Context.current();
      const beat = setInterval(() => {
        context.heartbeat();
        renewUser(input.runId);
      }, heartbeatMs);
      try {
        const outcome = await deps.deviceLogs(input.job, context.cancellationSignal);
        // A run with no BrowserStack session (an emulator's), or a log already kept, says nothing: neither is news.
        if (outcome.kept) context.log.info(deviceLogsWords(input.runId, outcome));
        else if (outcome.reason === 'failed') context.log.warn(deviceLogsWords(input.runId, outcome));
        return outcome.kept ? 'kept' : outcome.reason;
      } catch (error) {
        context.log.warn(deviceLogsWords(input.runId, { kept: false, reason: 'failed', detail: String(error).slice(0, 200) }));
        return 'failed';
      } finally {
        clearInterval(beat);
      }
    },

    /**
     * The run's screengraph (runs/screengraph.ts): its screens and the moves between them, once the run
     * is over and before its manifest, so it is listed and checked like every other item. Best effort,
     * as the device log: it never throws, so a graph that can't be built is one log line and the run
     * ends exactly as it would have without it.
     */
    async keepScreengraph(input: TestRunInput): Promise<string> {
      if (!deps.screengraph) return 'off';
      const context = Context.current();
      const beat = setInterval(() => {
        context.heartbeat();
        renewUser(input.runId);
      }, heartbeatMs);
      try {
        const outcome = await deps.screengraph(input.job, context.cancellationSignal);
        // A run with no screen reads (Kape, a coded journey, an old run), or a graph already built, says nothing: neither is news.
        if (outcome.kept) context.log.info(screengraphWords(input.runId, outcome));
        else if (outcome.reason === 'failed') context.log.warn(screengraphWords(input.runId, outcome));
        return outcome.kept ? 'kept' : outcome.reason;
      } catch (error) {
        context.log.warn(screengraphWords(input.runId, { kept: false, reason: 'failed', detail: String(error).slice(0, 200) }));
        return 'failed';
      } finally {
        clearInterval(beat);
      }
    },

    /**
     * The run on its team's app map (runs/app-map.ts): each of its screens placed on an app screen,
     * once the screengraph is built. Best effort, as the screengraph: it never throws, so a placement
     * that can't be made is one log line and the run ends exactly as it would have without it.
     */
    async placeOnAppMap(input: TestRunInput): Promise<string> {
      if (!deps.appMap) return 'off';
      const context = Context.current();
      const beat = setInterval(() => {
        context.heartbeat();
        renewUser(input.runId);
      }, heartbeatMs);
      try {
        const outcome = await deps.appMap(input.job, context.cancellationSignal);
        // A run with no graph or no app, or one already placed, says nothing: none is news. A lost race is.
        // A placement whose change could not be logged is placed, and a warning: it could be placed again.
        if (outcome.placed) context.log[outcome.detail ? 'warn' : 'info'](appMapWords(input.runId, outcome));
        else if (outcome.reason === 'failed' || outcome.reason === 'conflict') context.log.warn(appMapWords(input.runId, outcome));
        return outcome.placed ? 'placed' : outcome.reason;
      } catch (error) {
        context.log.warn(appMapWords(input.runId, { placed: false, reason: 'failed', detail: String(error).slice(0, 200) }));
        return 'failed';
      } finally {
        clearInterval(beat);
      }
    },

    /** Evidence is uploaded by the engine as it goes; this is the hook for anything that needs the run to be over. */
    /**
     * The run's evidence is final: write its manifest, read every item back against it, and record
     * the result on the run, so a run with missing or damaged evidence says so on its page.
     */
    async collectArtifacts(ref: RunRef): Promise<void> {
      if (!deps.evidence) return;
      const items = await deps.evidence.list(ref.teamId, ref.runId);
      if (items.length === 0) return; // nothing was kept: a run that never reached a device
      await writeManifest(deps.evidence, ref.teamId, ref.runId, now, items);
      const evidenceCheck = await checkEvidence(deps.evidence, ref.teamId, ref.runId, now);
      await store.patchRun(ref.teamId, ref.runId, { evidenceCheck });
    },

    /**
     * Before a failed test is rerun: keeps what the first execution left under FIRST_FAILURE_PREFIX,
     * since the rerun writes the same names, and clears the live step rows and steps.json so nothing
     * from the first execution can be read as the rerun's. A copy already made is left alone, so a
     * Temporal retry is safe. Throws when the evidence can't be kept; the workflow then doesn't rerun.
     */
    async keepFirstFailure(ref: RunRef): Promise<{ kept: number }> {
      let kept = 0;
      if (deps.evidence) {
        const evidence = deps.evidence;
        const items = await evidence.list(ref.teamId, ref.runId);
        const names = new Set(items.map((item) => item.name));
        const toCopy: Array<{ name: string; copy: string }> = [];
        for (const item of items) {
          if (item.name.startsWith(FIRST_FAILURE_PREFIX)) continue;
          const copy = firstFailureName(item.name, item.sha256);
          if (names.has(copy)) continue;
          toCopy.push({ name: item.name, copy });
        }
        if (toCopy.length > 0) {
          const limit = Math.min(KEEP_FIRST_FAILURE_CONCURRENCY, toCopy.length);
          let next = 0;
          let aborted = false;
          let firstError: { index: number; error: unknown } | undefined;

          const worker = async (): Promise<void> => {
            while (!aborted) {
              const index = next++;
              if (index >= toCopy.length) return;
              const entry = toCopy[index]!;
              try {
                const stored = await evidence.get(ref.teamId, ref.runId, entry.name);
                if (!stored) throw new Error(`Evidence ${entry.name} could not be read back before the rerun`);
                if (aborted) return;
                await evidence.put(ref.teamId, ref.runId, entry.copy, stored.bytes, {
                  mediaType: stored.mediaType,
                  capturedAt: stored.capturedAt,
                });
                kept += 1;
              } catch (error) {
                aborted = true;
                if (!firstError || index < firstError.index) {
                  firstError = { index, error };
                }
                return;
              }
            }
          };

          await Promise.all(Array.from({ length: limit }, () => worker()));
          if (firstError) throw firstError.error;
        }
        if (names.has(STEPS_FILE)) {
          const cleared: StoredSteps = { version: 1, flow: 'rerun', steps: [] };
          await evidence.put(ref.teamId, ref.runId, STEPS_FILE, new TextEncoder().encode(JSON.stringify(cleared)), { mediaType: 'application/json' });
        }
      }
      await store.patchRun(ref.teamId, ref.runId, { stepResults: [] }, UNLESS_CANCELLED);
      return { kept };
    },

    async finishRun(input: { ref: RunRef; outcome: RunOutcome }): Promise<boolean> {
      const { ref, outcome } = input;
      const rerun = outcome.confirmation?.rerun;
      if (outcome.kind === 'verdict' && (rerun === 'PASS' || rerun === 'FAILED') && deps.evidence) {
        // A rerun that recorded no video leaves the first execution's in place: that is not its evidence.
        const items = await deps.evidence.list(ref.teamId, ref.runId);
        const video = items.find((item) => item.name === VIDEO_FILE);
        const first = items.find((item) => item.name === firstFailureName(VIDEO_FILE, ''));
        if (video && first && video.sha256 === first.sha256) {
          const detail = 'The rerun left no recording of its own';
          return finishRun(
            store,
            ref.teamId,
            ref.runId,
            {
              kind: 'error',
              error: { code: 'RERUN_UNVERIFIED', message: `Failed once, and the rerun could not confirm it: ${detail}`, stage: 'execute', retryable: true },
              confirmation: { ...outcome.confirmation!, rerun: 'NO_VERDICT', detail },
            },
            now(),
          );
        }
      }
      return finishRun(store, ref.teamId, ref.runId, outcome, now());
    },

    /** A run cancelled outside the API (say, from Temporal's UI) is marked cancelled here. The API's cancel has already done it. */
    async markCancelled(ref: RunRef): Promise<void> {
      const run = await store.getRun(ref.teamId, ref.runId);
      if (!run || run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') return;
      const at = now();
      const statusStamp = stampRun({ status: 'cancelled', output: null }, run.evidenceFacts ?? null);
      await store.patchRun(ref.teamId, ref.runId, { status: 'cancelled', statusStamp, completedAt: at.toISOString() }, { unlessStatus: ['completed', 'failed', 'cancelled'] });
    },

    async releaseUser(ref: RunRef): Promise<void> {
      await deps.users?.release(ref.runId);
    },

    /** The run's own farm, from its record; a run that can't be read is swept on every farm, so nothing is left billing. */
    async sweepDevice(ref: RunRef): Promise<void> {
      if (!deps.sweepDevice) return;
      const run = await store.getRun(ref.teamId, ref.runId).catch(() => null);
      const farm: DeviceFarmName | undefined = run ? (run.input?.farm === 'aws-device-farm' ? 'aws-device-farm' : 'browserstack') : undefined;
      await deps.sweepDevice(ref.runId, farm);
    },

    /** Sweeps orphaned device/browser sessions across configured providers. */
    async sweepOrphanedSessions(): Promise<{ swept: number; unverified: number }> {
      if (!deps.sweepOrphanedSessions) return { swept: 0, unverified: 0 };
      return deps.sweepOrphanedSessions();
    },

    /**
     * Acquires a persistent live browser session (`SessionHandle`) for step-level web execution.
     * Returns only compact (<2 KB) opaque `endpointRef` metadata — never raw CDP URLs or tokens.
     */
    async acquireSessionActivity(input: AcquireSessionInput): Promise<SessionHandle> {
      renewUser(input.runId, input.userRef);
      if (!deps.stepSessions) {
        throw engineFailure(
          new EngineError('STEP_SESSION_UNAVAILABLE', 'Step-level session execution is not configured on this worker', {
            stage: 'dispatch',
            retryable: false,
          }),
        );
      }
      const rt = activityRuntime();
      const beat = setInterval(() => {
        rt.heartbeat({ stage: 'acquire-session', lane: input.lane, attempt: input.attempt });
        renewUser(input.runId, input.userRef);
      }, heartbeatMs);
      try {
        const jobForAttempt = mergeAttemptStepHandoff(input);
        const handle = await deps.stepSessions.acquire(
          { ...input, job: jobForAttempt },
          { signal: rt.signal, heartbeat: rt.heartbeat },
        );
        return validateSessionHandle(handle);
      } catch (error) {
        if (rt.signal.aborted) throw rt.signal.reason;
        throw engineFailure(error);
      } finally {
        clearInterval(beat);
      }
    },

    /**
     * Executes a single step attempt (`e2e` Attempt 1 or `midscene` Attempt 2) on an already-open
     * `SessionHandle`, streaming progress heartbeats and persisting incremental step results.
     */
    async runStepActivity(input: StepAttemptInput): Promise<StepAttemptSummary> {
      renewUser(input.session.runId, input.userRef);
      if (!deps.stepSessions) {
        throw engineFailure(
          new EngineError('STEP_SESSION_UNAVAILABLE', 'Step-level step runner is not configured on this worker', {
            stage: 'execute',
            retryable: false,
          }),
        );
      }
      const rt = activityRuntime();
      const startedAt = now();
      const beat = setInterval(() => {
        rt.heartbeat({
          sessionId: input.session.sessionId,
          stepId: input.stepId,
          stepOrdinal: input.stepOrdinal,
          attempt: input.attempt,
          runner: input.runner,
        });
        renewUser(input.session.runId, input.userRef);
      }, heartbeatMs);
      let stepSaved = false;
      try {
        const summary = await deps.stepSessions.runStep(input, {
          signal: rt.signal,
          heartbeat: rt.heartbeat,
          onStepResult: async (step: StepResult) => {
            stepSaved = true;
            rt.heartbeat({ sessionId: input.session.sessionId, step: step.stepIndex, attempt: input.attempt });
            await saveStepResult(store, input.session.teamId, input.session.runId, step).catch((error: unknown) =>
              rt.warn('step write failed', { error: String(error) }),
            );
          },
          record: (patch) => recordPatch(store, input.session.teamId, input.session.runId, patch),
        });
        if (!stepSaved) {
          await saveStepResult(
            store,
            input.session.teamId,
            input.session.runId,
            summaryToStepResult(summary, input.job, startedAt, now()),
          ).catch((error: unknown) => rt.warn('step summary write failed', { error: String(error) }));
        }
        return summary;
      } catch (error) {
        if (rt.signal.aborted) throw rt.signal.reason;
        throw engineFailure(error);
      } finally {
        clearInterval(beat);
      }
    },

    /**
     * Finalizes host-owned continuous recording, console/network logs, and browser closure once
     * for the session. Invoked inside `CancellationScope.nonCancellable` `finally`.
     */
    async finalizeSessionActivity(input: FinalizeSessionInput): Promise<FinalizedSessionArtifacts> {
      if (!deps.stepSessions) {
        return {
          sessionId: input.session.sessionId,
          leaseId: input.session.leaseId,
          recordingStartEpochMs: input.session.recordingStartEpochMs,
          durationMs: 0,
          closureVerified: false,
        };
      }
      const rt = activityRuntime();
      const beat = setInterval(() => {
        rt.heartbeat({ stage: 'finalize-session', sessionId: input.session.sessionId });
        renewUser(input.runId);
      }, heartbeatMs);
      try {
        const artifacts = await deps.stepSessions.finalize(input, { signal: rt.signal, heartbeat: rt.heartbeat });
        const summaries = input.stepSummaries ?? [];
        const attemptsByOrdinal = new Map<number, StepAttemptSummary[]>();
        let totalModelCalls = 0;
        for (const summary of summaries) {
          const list = attemptsByOrdinal.get(summary.stepOrdinal) ?? [];
          list.push(summary);
          attemptsByOrdinal.set(summary.stepOrdinal, list);
          if (typeof summary.modelCalls === 'number' && Number.isFinite(summary.modelCalls)) {
            totalModelCalls += summary.modelCalls;
          }
        }
        let retries = 0;
        for (const list of attemptsByOrdinal.values()) {
          list.sort((a, b) => a.attempt - b.attempt);
          if (list.length > 1) retries += 1;
        }
        const mockedBackend = input.session.lane === 'mock';
        const evidenceFacts: EvidenceFacts = {
          mocked: { backend: mockedBackend, device: false, data: false },
          mockedDetail: mockedBackend ? ['backend: mock'] : [],
          retries,
          modelCalls: totalModelCalls,
        };
        await store.patchRun(input.teamId, input.runId, { evidenceFacts });

        if (deps.evidence && ((input.plannedSteps?.length ?? 0) > 0 || summaries.length > 0)) {
          const plannedList =
            input.plannedSteps && input.plannedSteps.length > 0
              ? input.plannedSteps
              : Array.from(attemptsByOrdinal.keys())
                  .sort((a, b) => a - b)
                  .map((stepOrdinal) => ({
                    stepOrdinal,
                    type: 'act' as const,
                    title: `Step ${stepOrdinal}`,
                  }));
          const steps: StoredStep[] = [];
          const recStart = artifacts.recordingStartEpochMs > 0 ? artifacts.recordingStartEpochMs : 0;
          const epochAt = (offsetMs: number | undefined, fallback: number | null): number | null => {
            if (recStart <= 0) return null;
            if (typeof offsetMs === 'number' && Number.isFinite(offsetMs) && offsetMs >= 0) {
              return recStart + Math.round(offsetMs);
            }
            return fallback;
          };
          for (const planned of plannedList) {
            const attempts = attemptsByOrdinal.get(planned.stepOrdinal);
            if (!attempts || attempts.length === 0) continue;
            const first = attempts[0]!;
            const final = attempts.at(-1)!;
            const stepType: StepType =
              planned.type === 'assert' ? 'ASSERT' : planned.type === 'screenshot' ? 'SCREENSHOT' : 'ACT';
            const stepStatus: StepStatus =
              final.status === 'PASSED'
                ? 'PASSED'
                : final.status === 'FAILED'
                  ? 'FAILED'
                  : final.status === 'SKIPPED'
                    ? 'SKIPPED'
                    : 'ERROR';
            const summaryText = final.reason ?? `${final.runner} attempt ${final.attempt}: ${final.status.toLowerCase()}`;
            const startedAtMs = recStart > 0 ? recStart + Math.round(first.replayStartOffsetMs) : null;
            const offsetSpanMs = Math.round(final.replayEndOffsetMs - first.replayStartOffsetMs);
            const summedDurationMs = attempts.reduce((acc, a) => acc + (Number.isFinite(a.durationMs) ? a.durationMs : 0), 0);
            const durationMs = Math.max(0, offsetSpanMs > 0 ? offsetSpanMs : Math.round(summedDurationMs));

            const activities: StepActivity[] = [];
            for (let idx = 0; idx < attempts.length; idx += 1) {
              const attemptSummary = attempts[idx]!;
              const prevAttempt = idx > 0 ? attempts[idx - 1] : undefined;
              const attemptStartAtMs = epochAt(attemptSummary.replayStartOffsetMs, startedAtMs);
              const attemptDurationMs = Math.max(0, Math.round(attemptSummary.durationMs));
              const attemptStatus: StepStatus =
                attemptSummary.status === 'PASSED'
                  ? 'PASSED'
                  : attemptSummary.status === 'FAILED'
                    ? 'FAILED'
                    : attemptSummary.status === 'SKIPPED'
                      ? 'SKIPPED'
                      : 'ERROR';
              if (attemptSummary.attempt > 1) {
                const prevReason = prevAttempt?.reason ?? prevAttempt?.failureCode ?? prevAttempt?.status ?? 'BLOCKED';
                activities.push({
                  kind: 'action',
                  type: 'WAIT',
                  command: 'midscene.escalate',
                  source: 'attempt',
                  tag: 'attempt',
                  summary: `Attempt ${attemptSummary.attempt} (${attemptSummary.runner}): escalated after ${prevAttempt?.runner ?? 'e2e'} ${prevReason}`.slice(0, 240),
                  ...(prevAttempt?.reason ? { reasoning: prevAttempt.reason.slice(0, 240) } : {}),
                  status: 'PASSED',
                  startedAtMs: attemptStartAtMs,
                  durationMs: 0,
                });
              }

              if (attemptSummary.activities && attemptSummary.activities.length > 0) {
                for (const raw of attemptSummary.activities) {
                  const normalizedSource =
                    raw.source === 'midscene'
                      ? raw.kind === 'assertion'
                        ? 'check'
                        : raw.liveActivity === 'observe'
                          ? 'observation'
                          : raw.liveActivity === 'model'
                            ? 'model'
                            : 'engine'
                      : raw.source;
                  activities.push({
                    kind: raw.kind,
                    type: raw.type,
                    command: raw.command,
                    summary: raw.summary,
                    status: raw.status,
                    ...(normalizedSource ? { source: normalizedSource } : {}),
                    ...(raw.tag ? { tag: raw.tag } : {}),
                    ...(raw.code ? { code: raw.code } : {}),
                    ...(raw.tookMs !== undefined ? { tookMs: raw.tookMs } : {}),
                    ...(raw.tokens ? { tokens: raw.tokens } : {}),
                    ...(raw.cacheReadTokens !== undefined ? { cacheReadTokens: raw.cacheReadTokens } : {}),
                    ...(raw.cacheWriteTokens !== undefined ? { cacheWriteTokens: raw.cacheWriteTokens } : {}),
                    ...(raw.screenDiff ? { screenDiff: raw.screenDiff } : {}),
                    ...(raw.liveActivity ? { liveActivity: raw.liveActivity } : {}),
                    ...(raw.reasoning ? { reasoning: raw.reasoning } : {}),
                    ...(raw.reason ? { reason: raw.reason } : {}),
                    ...(raw.decision ? { decision: raw.decision } : {}),
                    ...(raw.expectation ? { expectation: raw.expectation } : {}),
                    ...(raw.actualSummary ? { actualSummary: raw.actualSummary } : {}),
                    ...(raw.judgedFrom ? { judgedFrom: raw.judgedFrom } : {}),
                    startedAtMs: epochAt(raw.replayOffsetMs, attemptStartAtMs),
                    durationMs: raw.tookMs !== undefined ? 0 : attemptDurationMs,
                  });
                }
              } else {
                const isAssertionActivity =
                  stepType === 'ASSERT' || attemptSummary.status === 'FAILED';
                const fallbackSummary =
                  attemptSummary.reason ?? `${attemptSummary.runner} attempt ${attemptSummary.attempt}: ${attemptSummary.status.toLowerCase()}`;
                activities.push(
                  isAssertionActivity
                    ? {
                        kind: 'assertion',
                        type: 'ASSERT',
                        command: attemptSummary.runner === 'midscene' ? 'midscene.assert' : 'agent.assert',
                        source: 'check',
                        tag: 'check',
                        summary: fallbackSummary,
                        expectation: planned.title,
                        ...(attemptSummary.reason ? { actualSummary: attemptSummary.reason, reason: attemptSummary.reason } : {}),
                        judgedFrom: {
                          screenshot: true,
                          dom: attemptSummary.runner !== 'midscene',
                          degraded: null,
                          logs: null,
                        },
                        tookMs: attemptDurationMs,
                        status: attemptStatus,
                        startedAtMs: attemptStartAtMs,
                        durationMs: attemptDurationMs,
                      }
                    : {
                        kind: 'action',
                        type: stepType === 'SCREENSHOT' ? 'CAPTURE_SCREENSHOT' : 'CLICK',
                        command: attemptSummary.runner === 'midscene' ? 'midscene.act' : 'agent.act',
                        source: 'engine',
                        tag: 'action',
                        summary: fallbackSummary,
                        tookMs: attemptDurationMs,
                        status: attemptStatus,
                        startedAtMs: attemptStartAtMs,
                        durationMs: attemptDurationMs,
                      },
                );
              }
            }

            if (
              (stepType === 'ASSERT' || final.status === 'FAILED') &&
              !activities.some((a) => a.kind === 'assertion')
            ) {
              activities.push({
                kind: 'assertion',
                type: 'ASSERT',
                command: final.runner === 'midscene' ? 'midscene.assert' : 'agent.assert',
                source: 'check',
                tag: 'check',
                summary: summaryText,
                expectation: planned.title,
                ...(final.reason ? { actualSummary: final.reason, reason: final.reason } : {}),
                judgedFrom: {
                  screenshot: true,
                  dom: final.runner !== 'midscene',
                  degraded: null,
                  logs: null,
                },
                status: stepStatus,
                startedAtMs: epochAt(final.replayEndOffsetMs, startedAtMs),
                durationMs: Math.max(0, Math.round(final.durationMs)),
              });
            }

            const screenshot = final.screenshotKey ?? null;
            const failureScreenshot =
              final.status === 'FAILED' || final.status === 'BLOCKED' ? (final.screenshotKey ?? null) : null;
            steps.push({
              position: planned.stepOrdinal,
              type: stepType,
              command: planned.type,
              title: planned.title,
              summary: summaryText,
              status: stepStatus,
              startedAtMs,
              durationMs,
              activities,
              screenshot,
              failureScreenshot,
              evidence: screenshot ? [screenshot] : [],
            });
          }
          const storedSteps: StoredSteps = {
            version: 1,
            flow: input.flowName || 'plain-language',
            steps,
            ...(recStart > 0 ? { recording: { startedAtMs: recStart, source: 'e2e-report' as const } } : {}),
            ...(input.runAttempt ? { attempt: input.runAttempt } : {}),
            ...(input.hasVerdict ? { verdict: true as const } : {}),
          };
          await deps.evidence.put(
            input.teamId,
            input.runId,
            STEPS_FILE,
            new TextEncoder().encode(JSON.stringify(storedSteps)),
            { mediaType: 'application/json' },
          );
        }
        return artifacts;
      } catch (error) {
        if (rt.signal.aborted) throw rt.signal.reason;
        throw engineFailure(error);
      } finally {
        clearInterval(beat);
      }
    },

    /** Sweeps a dead sticky-worker lease when a session's host stops responding. */
    async sweepSessionActivity(session: SessionHandle): Promise<void> {
      if (deps.stepSessions?.sweepSession) {
        await deps.stepSessions.sweepSession(session);
        return;
      }
      if (deps.sweepDevice) {
        await deps.sweepDevice(session.runId);
      }
    },
  };
}

/** The name a first execution's file is kept under. One too long for the prefix is named by its hash. */
function firstFailureName(name: string, sha256: string): string {
  const copy = `${FIRST_FAILURE_PREFIX}${name}`;
  if (isEvidenceName(copy)) return copy;
  const dot = name.lastIndexOf('.');
  return `${FIRST_FAILURE_PREFIX}${sha256.slice(0, 16)}${dot > 0 ? name.slice(dot) : ''}`;
}

export type RunActivities = ReturnType<typeof createActivities>;
