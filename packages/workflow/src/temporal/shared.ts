// Names and shapes shared by the run workflow, its activities, the dispatcher and the worker.
// The workflow bundle includes this file, so it has type imports only: nothing here may touch
// Node, the store or the network (Temporal's workflow sandbox forbids it).
import type { StepResult, TestOutput } from '@qa-army-platform/contracts';
import type { RunJob } from '../runs/engine.ts';
import type { RunError } from '../runs/lifecycle.ts';

/** Control work: planning, users, pre-flight, evidence, the status stamp. */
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

/**
 * The loops (ADR-010 §5's orchestration role): the workflows that hold a ticket or a thread for days, and the
 * activities they read and write the API's store with (temporal/loop-activities.ts). Never a device.
 */
export const ORCHESTRATION_QUEUE = 'qaarmy-orchestration';

export const WORKFLOW_TYPE = 'testRunWorkflow';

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
