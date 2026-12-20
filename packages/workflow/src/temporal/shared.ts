// Names and shapes shared by the run workflow, its activities, the dispatcher and the worker.
// The workflow bundle includes this file, so it has type imports only: nothing here may touch
// Node, the store or the network (Temporal's workflow sandbox forbids it).
import type { StepResult, TestOutput } from '@qa-army-platform/contracts';
import type {
  RunJob,
  WebPlanAuthContinuation,
  WebPlanCapturePolicy,
  WebPlanStepHandoff,
} from '../runs/engine.ts';
import type { RunError } from '../runs/lifecycle.ts';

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
