// The seam engines plug into: e2e (with Kape mocks or on BrowserStack), and later Appium and skills. The API doesn't care
// which engine drives the device; it hands over a job and records what comes back.
//
// Two ways a run can end, kept apart on purpose:
// - The engine returns: that is a verdict. `output.result` is PASS, FAILED or BLOCKED, and
//   the run's status is `completed`.
// - The engine throws: the test could not execute (engine error, device timeout, nothing
//   attached). The run's status is `failed`, with `error` set. Only these fall back.
import type { DeviceFarmName, DeviceProfile, E2eBinding, RunResponse, StepResult, TestOutput, TestStep, VerifyEvidence } from '@qa-army-platform/contracts';
import type { BuildPin } from '../qa-army/builds.ts';
import type { EvidenceFacts } from '../status/run-status.ts';

export type WebPlanCapturePolicy = 'STANDARD' | 'SANITIZED_FULL_CHROME' | 'ENTIRE_ATTEMPT_NO_VIDEO';

export interface WebPlanPlainStep {
  type: 'act' | 'assert' | 'login' | 'screenshot' | 'signup' | 'verify_otp' | 'verify_link' | 'files';
  title: string;
  setup?: boolean;
  evidence?: { dom: boolean; explore?: boolean };
  selector?: string;
}

export interface WebPlanAuthContinuation {
  strategy: 'REUSE_SESSION_IF_SIGNED_IN' | 'CONTINUE_IN_SAME_CONTEXT';
  requiredOrigin: string;
  requiredAccountId?: string | null;
  requiredAccountRole?: string | null;
  requiredUserHint?: string | null;
  skipPrefixStepOrdinals: readonly number[];
  authPrefixSteps?: readonly WebPlanPlainStep[];
  sessionVerifyUrl?: string;
  expectedAuthenticatedSelector?: string;
  capturePolicy?: WebPlanCapturePolicy;
}

export interface WebPlanStepHandoff {
  runId: string;
  attemptNo: number;
  mappingId: string;
  sourceTestId: string;
  sourceTestName: string;
  sourceTestVersion: number;
  includedStepOrdinalEnd: number;
  omittedStepCount: number;
  allowExistingStateReuse: boolean;
  sourceSteps: readonly WebPlanPlainStep[];
  expectedWorkspaceId?: string;
  existingStateProbe?: {
    url: string;
    headers?: Record<string, string>;
  };
  verifyReadback?: {
    urlTemplate: string;
    headers?: Record<string, string>;
  };
  cleanupDelete?: {
    urlTemplate: string;
    headers?: Record<string, string>;
  };
  ledgerFile?: string;
  handoffMode?: 'NONE' | 'REUSED_EXISTING_STATE' | 'EXECUTED_SOURCE_PREFIX' | 'AUTH_CONTINUATION';
  skippedPrefixHash?: string;
  capturePolicy?: WebPlanCapturePolicy;
  authContinuation?: WebPlanAuthContinuation;
}

/**
 * The build a run must be on (a hotfix run): exactly this FAD release, and, with mergeCommit, only
 * if it contains that commit. Without one a run takes the app's latest build.
 */
export interface RunBuildPin extends BuildPin {
  /** The fix's merge commit in aiqa-kmp-sdk (full or short SHA): a build without it is refused. */
  mergeCommit?: string;
}

export interface RunJob {
  runId: string;
  teamId: string;
  projectId: string;
  /** Null for a one-line command (a discovery run), which belongs to no test. */
  testId: string | null;
  testTitle: string;
  /** Every step of the test, in order. Engines report disabled steps as `skipped`. */
  steps: TestStep[];
  platform: NonNullable<RunResponse['platform']>;
  deviceModel: RunResponse['deviceModel'];
  executionMode: 'fast' | 'deep';
  /** The URL of the environment the run targets, when the project has one. */
  targetUrl: string | null;
  /**
   * Saved Web Test viewport in CSS pixels. The platform sets this on every web RunJob,
   * including the desktop default when the Test saved none. Farms and the web engine read it;
   * they do not substitute another size.
   */
  viewport?: { width: number; height: number };
  appId?: string;
  projectEnvironmentId?: string;
  /** Optional specialist runner selection ('e2e' default, 'midscene' vision runner, or 'hermes' macOS/desktop runner). */
  runner?: 'e2e' | 'midscene' | 'hermes';
  /** Optional desktop target metadata (`desktop-macos-arm64`, `desktop-linux-1440x900`, or custom desktop fields). */
  desktopTarget?: {
    profileId?: 'desktop-linux-1440x900' | 'desktop-macos-arm64';
    os?: 'macos' | 'linux';
    arch?: 'arm64' | 'x64';
    osVersion?: string;
    bundleId?: string;
    buildFilename?: string;
    buildFormat?: '.dmg' | '.app.zip' | '.pkg' | '.html' | '.zip';
    buildSource?: 'local_upload' | 'firebase_app_distribution' | 'apple_testflight';
    displayScale?: number;
    resolution?: { width: number; height: number };
  };
  /** The test's settings.e2e, shape-checked only. The e2e engine validates it; other engines ignore it. */
  e2e?: E2eBinding;
  /**
   * The app under test, as a FAD app key ("storefront-android-test"): the test's settings.app, else
   * its project's setup test's. Unset: the worker's default app.
   */
  app?: string;
  /** Plain-language runs: the project's agentInstructions, what this app calls things. */
  agentContext?: string;
  /** Plain-language runs: the project's setup steps, run before the test's own (runs/plain-language.ts). */
  setup?: TestStep[];
  /** Plain-language runs: what each Verify step is judged from, the test's settings.verify (runs/plain-language.ts). */
  verify?: VerifyEvidence[];
  /** The build the run is pinned to. Only the real lane installs FAD builds, so only it honours one; other engines refuse a pinned job. */
  build?: RunBuildPin;
  /** The phone the run asked for (runs/device-profile.ts). Unset: the farm's default. A farm that can't give it refuses the job. */
  deviceProfile?: DeviceProfile;
  /** The device farm the run asked for (runs/farm-choice.ts). Unset: BrowserStack. */
  farm?: DeviceFarmName;
  /**
   * The run asked for strict replay (e2e's --strict-cache): a recording that no longer replays fails the
   * run REPLAY_STALE, not retried, and the run never writes the cache. A step never recorded runs live.
   * Only the e2e device engine (the real lane) honours it; the run ends on REPLAY_STALE, never on another lane.
   */
  strictReplay?: boolean;
  /** Optional Test Account identifier for authenticated Web / combined handoff runs (never a secret). */
  testAccountId?: string;
  /** Optional non-secret attempt-bound @inbox.qa.army disposable onboarding metadata. */
  disposableInbox?: {
    address: string;
    accountId: string;
    domain: 'inbox.qa.army';
    attemptBound: true;
  };
  /** Verified step handoff and/or signed-in auth continuation metadata forwarded into QAARMY_PLAN_FILE. */
  stepHandoff?: WebPlanStepHandoff;
  /** Optional video/live-view privacy policy across combined segments (STANDARD, SANITIZED_FULL_CHROME, ENTIRE_ATTEMPT_NO_VIDEO). */
  capturePolicy?: WebPlanCapturePolicy;
  /** Routes soldier-scoped activities to the workspace's dedicated soldier queue when true. */
  dedicatedSoldier?: boolean;
  /** Control-plane resolved model tier ('internal' forces AWS Bedrock; 'customer' uses Anthropic + Gemini API keys). */
  modelTier?: 'internal' | 'customer';
  /** Optional per-Run direct Anthropic model override for customer Runs (e.g. 'claude-opus-5-6' for a user's first-ever Test). */
  agentModel?: string;
  /** Optional per-Run reasoning effort override ('low' | 'medium' | 'high' | 'xhigh' | 'max'). */
  agentEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

/** What an engine adds to its run before the run ends. */
export interface RunPatch {
  input?: RunResponse['input'];
  externalRef?: NonNullable<RunResponse['externalRef']>;
  /**
   * What the engine's evidence is: what was mocked, retries, model calls. The run's status is
   * stamped from these and the verdict when it ends; without them every mocked fact is unknown,
   * so a pass is MOCKED. Kept off the v1 wire.
   */
  facts?: EvidenceFacts;
}

export interface EngineContext {
  signal: AbortSignal;
  /** The test user provisionUser leased for this run, when the lane needs one. */
  userRef?: string | null;
  /** This attempt's number over the run, every lane counted (temporal/shared.ts runAttempt). Unset: not known. */
  attempt?: number;
  /** Report a step as it finishes, so pollers see progress before the run ends. */
  onStepResult(result: StepResult): Promise<void>;
  /** What the engine is doing right now, in its own words (e2e's latest line): the activity heartbeats with it. */
  onProgress?(line: string): void;
  /**
   * Save what the engine learned (the evidence it runs on, the external run it started). The
   * dispatcher shallow-merges each key of input and externalRef into the stored run, and replaces
   * its facts, unless the run is already cancelled. Optional: call it as `context.record?.(...)`.
   */
  record?(patch: RunPatch): Promise<void>;
}

export interface EngineResult {
  output: TestOutput;
  stepResults: StepResult[];
}

export interface Engine {
  readonly name: string;
  execute(job: RunJob, context: EngineContext): Promise<EngineResult>;
}

/** Thrown when a run could not execute. Never used for a product failure. */
export class EngineError extends Error {
  readonly code: string;
  readonly stage: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, options: { stage?: string; retryable?: boolean } = {}) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
    this.stage = options.stage ?? 'execute';
    this.retryable = options.retryable ?? false;
  }
}

/** The default until an engine is wired in: every run ends `failed`, never a fake pass. */
export class NoEngine implements Engine {
  readonly name = 'none';

  async execute(): Promise<EngineResult> {
    throw new EngineError('ENGINE_UNAVAILABLE', 'No engine is attached to this API instance, so the test could not run.', {
      stage: 'dispatch',
      retryable: true,
    });
  }
}
