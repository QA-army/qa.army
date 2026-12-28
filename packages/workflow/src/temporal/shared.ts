// Names and shapes shared by the run workflow, its activities, the dispatcher and the worker.
// The workflow bundle includes this file, so it has type imports only: nothing here may touch
// Node, the store or the network (Temporal's workflow sandbox forbids it).
import type { StepResult, TestOutput, TestStep } from '@qa-army-platform/contracts';
import type {
  RunJob,
  WebPlanAuthContinuation,
  WebPlanCapturePolicy,
  WebPlanStepHandoff,
} from '../runs/engine.ts';
import type { RunError } from '../runs/lifecycle.ts';
import type { ExploreFindingRecord, ObservedExploreStep } from './discovery-run.ts';
import type { ExploreProgressState } from './explore-progress.ts';

/** Canonical ADR-005 / ADR-007 two-queue topology (control vs elastic stateless soldier fleet). */
export const CONTROL_QUEUE = 'qa-army-control';
export const SOLDIER_QUEUE = 'qa-army-soldier';
export function dedicatedSoldierQueue(workspaceId: string): string {
  const cleaned = workspaceId.trim();
  if (!/^[A-Za-z0-9_-]{3,80}$/.test(cleaned)) {
    throw new Error(`Invalid workspaceId for dedicated soldier queue: "${workspaceId}"`);
  }
  return `qa-army-soldier-${cleaned}`;
}

/** Control work: planning, users, pre-flight, evidence, the status stamp (retained alias during cutover drain). */
export const RUNS_QUEUE = 'qaarmy-runs';
/**
 * The one activity that holds a device (runFlow). Its worker allows as many at once as there are
 * devices, so this queue is the device pool, and each run's priority orders the backlog (D19).
 */
export const DEVICE_QUEUE = 'qaarmy-device';
/**
 * runFlow for lane devicefarm: an AWS Device Farm phone. A queue of its own, so its worker's
 * concurrency (QA_ARMY_DEVICE_FARM_SLOTS) caps Device Farm's phones apart from BrowserStack's, and a
 * worker without that farm never polls it.
 */
export const DEVICE_FARM_QUEUE = 'qaarmy-device-farm';

/** Stateless specialist Midscene vision runner queue (no Bedrock AgentCore, no Nova Act). */
export const MIDSCENE_QUEUE = 'qaarmy-midscene';

/** Dedicated Apple Silicon macOS / custom desktop runner queue (Mac mini / launchd lane). */
export const MACOS_DESKTOP_QUEUE = 'qaarmy-macos-desktop';

/**
 * The loops (ADR-010 §5's orchestration role): the workflows that hold a ticket or a thread for days, and the
 * activities they read and write the API's store with (temporal/loop-activities.ts). Never a device.
 */
export const ORCHESTRATION_QUEUE = 'qaarmy-orchestration';

export const WORKFLOW_TYPE = 'testRunWorkflow';
export const PR_CHECK_SELECTION_WORKFLOW_TYPE = 'PrCheckSelectionWorkflow';
export const STEP_COMBINATION_WORKFLOW_TYPE = 'StepCombinationWorkflow';
export const INTENT_SCREENGRAPH_SYNTHESIS_WORKFLOW_TYPE = 'IntentScreengraphSynthesisWorkflow';
export const INTENT_SYNTHESIS_TRIGGER_PATCH = 'intent-synthesis-trigger-v1';
export const GROUP_BATCH_WORKFLOW_TYPE = 'ExecuteGroupBatchWorkflow';
export const DISCOVERY_RUN_WORKFLOW_TYPE = 'DiscoveryRunWorkflow';
export const TEST_GENERATION_WORKFLOW_TYPE = 'TestGenerationWorkflow';
export const ONBOARDING_PROJECT_WORKFLOW_TYPE = 'OnboardingProjectWorkflow';
export const FIRECRAWL_CONTEXT_CRAWL_WORKFLOW_TYPE = 'FirecrawlContextCrawlWorkflow';
export const BUG_HUNT_WORKFLOW_TYPE = 'BugHuntWorkflow';
export const SCOUT_COORDINATOR_WORKFLOW_TYPE = 'ScoutCoordinatorWorkflow';
export const RUN_SCOUT_WORKFLOW_TYPE = 'RunScoutWorkflow';
export const PRCHECK_HERMES_PLAN_PATCH = 'prcheck-hermes-plan';
export const PRCHECK_HERMES_CONTROL_QUEUE_PATCH = 'prcheck-hermes-control-queue';
export const PRCHECK_HERMES_PLAN_FALLBACK_PATCH = 'prcheck-hermes-plan-fallback';
export const PRCHECK_DYNAMIC_EXPLORE_PATCH = 'prcheck-dynamic-explore';
export const PRCHECK_SELECTION_WORKFLOW_PATCH = 'prcheck-selection-workflow-v1';

export interface PrCheckSelectionConfig {
  readonly requestedRegressionCount?: number; // 0..50
  readonly dynamicEnabled?: boolean;
  readonly maxDynamicTests?: number; // 0..10
  readonly autoSelectFromDiff?: boolean;
}

/** Periodic ODR orphaned-session sweep workflow and schedule ID (ADR-003 / ADR-005). */
export const ODR_SWEEP_WORKFLOW_TYPE = 'odrSessionSweepWorkflow';
export const ODR_SWEEP_SCHEDULE_ID = 'odr-session-sweep';

/**
 * Real: the real backend on a real device. Mock: mocked backend (Kape). Which tools serve each is swappable (D16).
 * Devicefarm: a real phone on AWS Device Farm, which reaches no TEST; only a run that asked for that farm goes there.
 */
export type Lane = 'real' | 'mock' | 'devicefarm';

/** Temporal priority keys (lower runs first): PR gate, on-demand, nightly (D19). */
export const PRIORITY = { prGate: 1, onDemand: 2, nightly: 3 } as const;

/** Infrastructure attempts per lane before the run moves to the next lane. A verdict is never retried. */
export const INFRA_ATTEMPTS_PER_LANE = 2;

export interface RunRef {
  teamId: string;
  runId: string;
}

/** The workflow's only argument. The job carries test content (steps, platform), never credentials or personal data. */
export interface TestRunInput extends RunRef {
  job: RunJob;
}

export interface RunPlan {
  /** In order of preference: real first when it can run (D16). Empty when nothing can run. */
  lanes: Lane[];
  /** Set when the run can't run anywhere, with the reason; it then ends Grey before any device is touched. */
  skip: RunError | null;
}

export interface StepHandoffWorkflowResolution {
  mode: 'NONE' | 'REUSED_EXISTING_STATE' | 'EXECUTED_SOURCE_PREFIX' | 'BLOCKED';
  blockedCode?: string;
  statusMessage?: string;
  mappingId?: string;
  sourceTestId?: string;
  sourceTestVersion?: number;
  handoffMode?: WebPlanStepHandoff['handoffMode'];
  skippedPrefixHash?: string;
  capturePolicy?: WebPlanCapturePolicy;
  authContinuation?: WebPlanAuthContinuation;
  webStepHandoff?: WebPlanStepHandoff;
}

export interface AttemptInput extends TestRunInput {
  lane: Lane;
  /** 1-based, within the lane. */
  attempt: number;
  /**
   * 1-based over the run, every lane counted: the attempt's place among the run's attempts, as the
   * run page numbers them (each failed one is noted in externalRef.attempts, in order). Unset on an
   * attempt scheduled before it was sent.
   */
  runAttempt?: number;
  /** The leased user's reference, if the test needs one. Never a password. */
  userRef: string | null;
  /** Compact step-handoff resolution metadata (IDs/mode only; never secrets or DOM payloads). */
  stepHandoff?: StepHandoffWorkflowResolution;
}

/** runFlow's return: a verdict. Infrastructure errors are thrown instead, never returned. */
export interface Verdict {
  output: TestOutput;
  stepResults: StepResult[];
}

/** The failure type an activity throws for an engine error; its details carry the RunError. */
export const ENGINE_FAILURE = 'EngineError';

/**
 * The workflow's patch id for its recording-preview step (activities.ts previewRecording): a run
 * that started on a worker without the step replays without it, so a deploy mid-run is safe.
 */
export const RECORDING_PREVIEW_PATCH = 'recording-preview';

/**
 * The workflow's patch id for its device-log step (activities.ts keepDeviceLogs): a run that started
 * on a worker without the step replays without it, so a deploy mid-run is safe.
 */
export const DEVICE_LOGS_PATCH = 'device-logs';

/**
 * The workflow's patch id for its screengraph step (activities.ts keepScreengraph): a run that started
 * on a worker without the step replays without it, so a deploy mid-run is safe.
 */
export const SCREENGRAPH_PATCH = 'screengraph';

/**
 * The workflow's patch id for its app-map step (activities.ts placeOnAppMap): a run that started
 * on a worker without the step replays without it, so a deploy mid-run is safe.
 */
export const APP_MAP_PATCH = 'app-map';

/**
 * The workflow's patch id for step-handoff resolution (activities.ts resolveStepHandoff) and
 * nonCancellable cleanup reconciliation (reconcileHandoffCleanup).
 */
export const STEP_HANDOFF_PATCH = 'step-handoff-v1';

/**
 * The workflow's patch id for routing specialist `job.runner === 'midscene'` Runs to `MIDSCENE_QUEUE`.
 */
export const MIDSCENE_RUNNER_PATCH = 'midscene-specialist-runner-v1';

/**
 * The workflow's patch id for escalating non-mutating `BLOCKED` web Runs from `e2e` to `MIDSCENE_QUEUE`.
 */
export const MIDSCENE_FALLBACK_PATCH = 'midscene-blocked-fallback-v1';

/**
 * The workflow's patch id for step-level web Run execution (`acquireSessionActivity` -> per-step
 * `runStepActivity` with Attempt 2 `midscene` escalation on blocked non-mutating steps ->
 * `finalizeSessionActivity`).
 */
export const STEP_LEVEL_EXECUTION_PATCH = 'step-level-execution-v1';

/**
 * The workflow's patch id for the one rerun of a FAILED test (`keepFirstFailure`, then the same lane
 * again): a run that started on a worker without it replays without it, so a deploy mid-run is safe.
 */
export const FLAKE_RERUN_PATCH = 'flake-rerun-v1';

/** The first execution's evidence is kept under this prefix, as the rerun writes the plain names. */
export const FIRST_FAILURE_PREFIX = 'first-failure-';

/**
 * The workflow's patch id for turn-level `DiscoveryRunWorkflow` decomposition (`observeScreenActivity`
 * -> deterministic same-origin guardrail -> `decideNextExploreStepActivity` ->
 * `executeExploreStepActivity` with `continueAsNew` every 25 turns).
 */
export const DISCOVERY_TURN_LOOP_PATCH = 'discovery-turn-loop-v1';

/** The workflow's patch id for refusing an exploration step that already changed nothing (explore-progress.ts). */
export const DISCOVERY_PROGRESS_PATCH = 'discovery-progress-v1';

/**
 * The workflows' patch id for explorations and hunts that ask before they start, save findings as they are seen, obey
 * a cancelled cycle and always record how they ended (work-lifecycle.ts).
 */
export const WORK_LIFECYCLE_PATCH = 'work-lifecycle-v1';

/** The workflows' patch id for telling a synthesis that is already running about a new trigger. */
export const INTENT_SYNTHESIS_SIGNAL_PATCH = 'intent-synthesis-signal-v1';

/** The onboarding workflow's patch id for running and judging the first Tests by itself (first-run.ts). */
export const FIRST_RUN_PATCH = 'first-run-v1';

/** What one exploration turn may take in the browser, once its runner is up. */
export const EXPLORE_TURN_TIMEOUT_MS = 18_000;

/** Worker-local sticky task queue for host-owned local Chromium sessions. */
export function sessionStickyQueue(workerId: string): string {
  const cleaned = workerId.trim();
  if (!/^[A-Za-z0-9._:-]{1,120}$/.test(cleaned)) {
    throw new Error(`Invalid workerId for session sticky queue: "${workerId}"`);
  }
  return `qaarmy-session-${cleaned}`;
}

/** Maximum serialized byte budget for a SessionHandle stored in Temporal workflow history. */
export const MAX_SESSION_HANDLE_BYTES = 2_048;

/** Maximum serialized byte budget for compact turn-level exploration observations/results. */
export const MAX_EXPLORE_PAYLOAD_BYTES = 16_384;

export type StepRunnerKind = 'e2e' | 'midscene';

export type StepAttemptStatus = 'PASSED' | 'FAILED' | 'BLOCKED' | 'SKIPPED';

export type StepAttemptFailureCode =
  | 'ASSERTION_FAILED'
  | 'ASSERTION_INCONCLUSIVE'
  | 'NOT_ACTIONABLE'
  | 'STEP_BUDGET_EXHAUSTED'
  | 'POLICY_DENIED'
  | 'STEP_TIMEOUT';

export type StepLiveActivity = 'observe' | 'model' | 'action' | 'replay';

export interface SessionDeviceInfo {
  readonly provider: string;
  readonly name: string;
  readonly os: string;
  readonly kind: 'real' | 'emulator' | 'simulator' | 'browser';
}

export interface SessionViewport {
  readonly width: number;
  readonly height: number;
}

/**
 * Compact (<2 KB) handle referencing a live browser/device session across per-step activities.
 * Structurally identical to `runs/session-handle.ts#SessionHandle`.
 *
 * Security hygiene: NEVER put raw CDP URLs with embedded tokens, auth headers, cookies, or secrets
 * in `SessionHandle`. `endpointRef` is an opaque `<provider>:<leaseId>` reference resolved inside
 * worker activities via a worker-local lease table or governed ODR session store.
 */
export interface SessionHandle {
  readonly sessionId: string;
  readonly leaseId: string;
  readonly runId: string;
  readonly teamId: string;
  readonly lane: 'real' | 'mock';
  /** Worker-local sticky queue (e.g. `qaarmy-session-<workerId>`) for local Chromium, or `null` for remote ODR sessions. */
  readonly stickyTaskQueue: string | null;
  /** Opaque endpoint reference resolved by worker activities — never a raw tokenized URL or header. */
  readonly endpointRef: string;
  readonly provider: string;
  readonly device: SessionDeviceInfo;
  readonly viewport: SessionViewport;
  /** Epoch milliseconds when host-owned continuous recording started (anchors unified `replayOffsetMs`). */
  readonly recordingStartEpochMs: number;
  /** Validated target origin (`scheme://host[:port]`) for deterministic same-origin guardrails. */
  readonly targetOrigin: string;
}

export interface StepAttemptInput {
  readonly session: SessionHandle;
  readonly job: RunJob;
  /** 1-based step ordinal across the run (project setup steps followed by test steps). */
  readonly stepOrdinal: number;
  readonly stepId: string;
  readonly step: TestStep;
  /** 1 = default `e2e` attempt, 2 = `midscene` specialist escalation on the same live page. */
  readonly attempt: number;
  readonly runner: StepRunnerKind;
  /** Leased Test Account reference, if any (never raw credentials). */
  readonly userRef: string | null;
  /** Optional concise reason for specialist escalation (no secrets). */
  readonly escalationReason?: string;
}

export interface StepJudgedFrom {
  readonly screenshot: boolean;
  readonly dom: boolean;
  readonly degraded: 'PIXEL_TAINTED' | 'MASKING_UNPROVEN' | 'UNSUPPORTED_CAPABILITY' | null;
  readonly logs: null;
}

export type StepActivityType =
  | 'CLICK'
  | 'TYPE'
  | 'WAIT'
  | 'SCROLL'
  | 'NAVIGATE'
  | 'CAPTURE_SCREENSHOT'
  | 'ASSERT';

export type StepSubstepSource =
  | 'midscene'
  | 'model'
  | 'engine'
  | 'observation'
  | 'poll'
  | 'policy'
  | 'schema'
  | 'navigation'
  | 'tool-proposal'
  | 'other'
  | 'cache'
  | 'report'
  | 'check'
  | 'attempt';

export interface StepAttemptActivity {
  readonly kind: 'action' | 'assertion';
  readonly type: StepActivityType;
  readonly command: string;
  readonly summary: string;
  readonly status: 'PASSED' | 'FAILED' | 'SKIPPED' | 'ERROR';
  readonly source?: StepSubstepSource;
  readonly tag?: string;
  readonly code?: string;
  readonly tookMs?: number;
  readonly tokens?: { readonly input: number; readonly output: number };
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly screenDiff?: string;
  readonly liveActivity?: StepLiveActivity;
  readonly reasoning?: string;
  readonly reason?: string;
  readonly decision?: 'allowed' | 'denied';
  readonly expectation?: string;
  readonly actualSummary?: string;
  readonly judgedFrom?: StepJudgedFrom;
  readonly replayOffsetMs?: number;
}

export interface StepAttemptSummary {
  readonly stepId: string;
  readonly stepOrdinal: number;
  readonly attempt: number;
  readonly runner: StepRunnerKind;
  readonly status: StepAttemptStatus;
  readonly failureCode?: StepAttemptFailureCode;
  readonly reason?: string;
  readonly observedUrl?: string;
  readonly durationMs: number;
  readonly modelCalls: number;
  readonly replayStartOffsetMs: number;
  readonly replayEndOffsetMs: number;
  readonly screenshotKey?: string;
  readonly activities?: readonly StepAttemptActivity[];
}

export interface FinalizedSessionArtifacts {
  readonly sessionId: string;
  readonly leaseId: string;
  readonly videoKey?: string;
  readonly webmKey?: string;
  readonly consoleKey?: string;
  readonly networkKey?: string;
  /** How many console and network records the session kept, and why saving them failed when it did. */
  readonly logs?: { readonly console: number; readonly network: number; readonly error?: string };
  readonly recordingStartEpochMs: number;
  readonly durationMs: number;
  readonly closureVerified: boolean;
  /** Optional engine-assembled final verdict if the session host computed StoredSteps directly. */
  readonly output?: TestOutput;
  readonly stepResults?: StepResult[];
}

export interface AcquireSessionInput extends AttemptInput {
  /** Optional validated target origin (`scheme://host[:port]`). */
  readonly targetOrigin?: string;
}

export interface FinalizeSessionPlannedStep {
  readonly stepOrdinal: number;
  readonly type: 'act' | 'assert' | 'screenshot';
  readonly title: string;
}

export interface FinalizeSessionInput {
  readonly session: SessionHandle;
  readonly teamId: string;
  readonly runId: string;
  readonly outcome: 'ok' | 'failed' | 'cancelled';
  readonly stepSummaries?: readonly StepAttemptSummary[];
  readonly plannedSteps?: readonly FinalizeSessionPlannedStep[];
  readonly flowName?: string;
  readonly runAttempt?: number;
  readonly hasVerdict?: boolean;
}

/** Compact (<16 KB) observation artifact reference returned by `observeScreenActivity`. */
export interface ExploreObservationRef {
  readonly turn: number;
  readonly observedUrl: string;
  readonly observedOrigin: string;
  readonly routePath: string;
  readonly sameOrigin: boolean;
  readonly pageTitle?: string;
  readonly httpStatus?: number;
  readonly screenshotKey?: string;
  readonly domSummaryKey?: string;
  readonly interactiveSummary?: string;
  /** A hash of what the page offers and says (title, headings, notices, visible controls and their state). Equal before and after an action: it changed nothing. */
  readonly pageFingerprint?: string;
  /** Same-origin routes the page links to. */
  readonly linkRoutes?: readonly string[];
  /** Kinds of controls or links that repeat on the page, such as "48 links like /products/..". Only the first of each is listed. */
  readonly repeated?: readonly string[];
  /** The page asks for a password. */
  readonly asksForPassword?: boolean;
  readonly hasCanvasOrWebGL?: boolean;
  readonly consoleErrorCount?: number;
  readonly networkErrorCount?: number;
  readonly replayOffsetMs: number;
  readonly capturedAt: string;
}

/** Decision returned by `decideNextExploreStepActivity` on `CONTROL_QUEUE`. */
export interface ExploreStepDecision {
  readonly action: 'step' | 'stop';
  readonly runner?: StepRunnerKind;
  readonly title?: string;
  readonly instruction?: string;
  readonly targetRoute?: string;
  readonly reason?: string;
  readonly stopReason?: 'finished' | 'step-limit' | 'time' | 'stuck' | 'policy';
  /** Something on the page that looks wrong, seen while deciding. It is saved at once. */
  readonly finding?: { readonly title: string; readonly expected: string; readonly actual: string; readonly severity?: 1 | 2 | 3 };
}

/** Compact (<16 KB) result returned by `executeExploreStepActivity`. */
export interface ExploreTurnResult {
  readonly turn: number;
  readonly stepId: string;
  readonly runner: StepRunnerKind;
  readonly title: string;
  readonly instruction: string;
  readonly status: StepAttemptStatus;
  readonly failureCode?: StepAttemptFailureCode;
  readonly observedUrl?: string;
  readonly routePath?: string;
  readonly sameOrigin: boolean;
  readonly summary?: string;
  readonly durationMs: number;
  readonly modelCalls: number;
  readonly replayStartOffsetMs: number;
  readonly replayEndOffsetMs: number;
  readonly screenshotKey?: string;
  readonly findingsAdded?: number;
  readonly policyDenied?: boolean;
}

/** State carried across Temporal `continueAsNew` boundaries in `DiscoveryRunWorkflow`. */
export interface DiscoveryContinuationState {
  readonly session: SessionHandle;
  readonly visitedRoutes: readonly string[];
  readonly turnsCompleted: number;
  readonly findingsArtifactKey?: string;
  readonly blockedOriginCount?: number;
  readonly startedAtEpochMs: number;
  /** Absent in an exploration that rolled over before these were carried. */
  readonly lastFailureCode?: StepAttemptFailureCode;
  readonly progress?: ExploreProgressState;
  readonly observedSteps?: readonly ObservedExploreStep[];
  /** The address explored, when the site redirected the given one to its own other form. */
  readonly settledTargetUrl?: string;
  readonly findings?: readonly ExploreFindingRecord[];
  readonly signInRoute?: string;
  /** Routes that were handed in while the exploration ran. */
  readonly addedRoutes?: readonly string[];
}
