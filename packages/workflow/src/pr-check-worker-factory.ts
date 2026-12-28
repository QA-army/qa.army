// The PR check worker as a factory: the reference's runs and device workers (backend/src/temporal/worker.ts
// createWorkers, the same queues and options) with the reference E2eDeviceEngine on the Web lane, plus the
// PR check's activities on the runs queue. Everything it reads or writes comes in as ports:
//
//   store            the reference Store (Runs, Tests, Projects): the hosted platform's adapter, or SQLite locally
//   evidence         the EvidenceStore the Runs write to and the check reads
//   admitPrCheckRun  the hosted admission (wallet, canonical Run) keyed pr:{verificationId}:{testId}:{attempt}
//   resolvePrTarget  the signed event's exact head and preview
//   publishPrCheck   the GitHub check on that head
//   users            the Test Account pool (lease, release, renew, account, credentials), or null for none
//
// hosted: true takes every port by injection and has no local default: a missing port is an error at
// start, never a silent SQLite file or a stub that publishes nothing. hosted: false (the OSS worker)
// fills what is not given with the local store, local evidence, the local admission, the port stubs
// and the env Test Account pool.
// Workers, queues, bundles: https://docs.temporal.io/develop/typescript/core-application#run-a-dev-worker ,
// https://docs.temporal.io/develop/typescript/core-application#workflow-bundle (prebuilt bundles for images).
import type { BugEvidencePacket } from '@qa-army-platform/contracts/posthog';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readlink, symlink, unlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEgressGuard, type EgressGuard } from '@qa-army/runner/egress-guard';
import { ApplicationFailure, Context } from '@temporalio/activity';
import { NativeConnection, Worker } from '@temporalio/worker';
import type { DeviceFarm } from './devices/farm.ts';
import {
  HybridBrowserFarm,
  resolveLocalBrowserSlots,
  resolveOdrPoolsFromEnv,
} from './devices/hybrid-browser/farm.ts';
import { pgidRecordingSpawn, previewBuild, type PreviewHeaderResolver } from './devices/local-chromium/farm.ts';
import { LocalChromiumSessionManager } from './devices/local-chromium/session-manager.ts';
import { compileExploreTests } from './runs/e2e/compile-explore-tests.ts';
import { createFileE2eCachePort, E2eDeviceEngine, type E2eCachePort, type TestUser } from './runs/e2e/device-engine.ts';
import { createExploreActivities, resolveExploreStartUrl } from './runs/e2e/explore-engine.ts';
import { E2eStepRunner } from './runs/e2e/step-runner.ts';
import { spawnRunner } from './runs/e2e/suite-engine.ts';
import { EngineError, type RunJob } from './runs/engine.ts';
import { type EvidenceStore, LocalEvidenceStore } from './runs/evidence.ts';
import { MidsceneDeviceEngine, MidsceneStepRunner } from './runs/midscene/engine.ts';
import {
  replayOffsetFrom,
  type StepAttemptInput,
  type StepAttemptSummary,
  type StepRunEventV2,
  type StepRunnerKind,
  type StepRunnerPort,
} from './runs/session-handle.ts';
import { sameSiteLanding } from './runs/target-origin.ts';
import { accountsFromEnv, TestUserPool } from './qa-army/users.ts';
import { SqliteStore } from './store/sqlite.ts';
import type { Store } from './store/store.ts';
import { createActivities, type ActivityDeps, type UserPool } from './temporal/activities.ts';
import type { BugHuntActivities } from './temporal/bug-hunt.ts';
import type {
  CompileDiscoveryArtifactsInput,
  DecideNextExploreStepInput,
  DiscoveryActivities,
  DiscoveryExecutionResult,
  DiscoveryRunInput,
  ExecuteExploreStepInput,
  ObserveScreenInput,
} from './temporal/discovery-run.ts';
import type { FirecrawlContextCrawlActivities } from './temporal/firecrawl-context-crawl.ts';
import type { IntentSynthesisActivities } from './temporal/intent-synthesis.ts';
import type { OnboardingProjectActivities } from './temporal/onboarding-project.ts';
import { createPrCheckActivities, createPrCheckSelectionActivities, type PrCheckPorts } from './temporal/pr-check-activities.ts';
import type { ScoutCoordinatorActivities } from './temporal/scout-coordinator.ts';
import {
  CONTROL_QUEUE,
  DEVICE_QUEUE,
  ENGINE_FAILURE,
  EXPLORE_TURN_TIMEOUT_MS,
  MIDSCENE_QUEUE,
  RUNS_QUEUE,
  SOLDIER_QUEUE,
  sessionStickyQueue,
  type ExploreObservationRef,
  type ExploreStepDecision,
  type ExploreTurnResult,
  type FinalizeSessionInput,
  type RunRef,
  type SessionHandle,
  type StepHandoffWorkflowResolution,
  type TestRunInput,
} from './temporal/shared.ts';
import { routeKinds } from './temporal/explore-progress.ts';
import { type FirstRunActivities, noFirstRun } from './temporal/first-run.ts';
import { noWorkLifecycle, type WorkLifecycleActivities } from './temporal/work-lifecycle.ts';
import {
  createLocalStepCombinationActivities,
  type StepCombinationActivities,
} from './temporal/step-combination.ts';
import type { TestGenerationActivities } from './temporal/test-generation.ts';

export const WORKFLOWS_PATH = fileURLToPath(new URL('./temporal/workflows.ts', import.meta.url));
export const WEB_PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), '../e2e/web');

/** A Test Account pool the engine can also ask for the leased account's credentials (in-process only). */
export type PrCheckUserPool = UserPool & { credentials(ref: string): TestUser | undefined | Promise<TestUser | undefined>; describe?(): string };

/** Configuration for Wave 1–3 step-level execution & turn-level discovery wiring. */
export interface StepLevelExecutionConfig {
  readonly enabled: boolean;
  readonly explorePlannerModel?: string;
  readonly workerId?: string;
  readonly stickyTaskQueue?: string;
}

export interface PrCheckWorkerPorts extends PrCheckPorts {
  store: Store;
  evidence: EvidenceStore;
  /** null: no pool, the Web lane runs signed out and a login step is refused. */
  users: PrCheckUserPool | null;
  /** Optional origin-scoped preview bypass header resolver for protected Vercel previews. */
  resolvePreviewHeaders?: PreviewHeaderResolver;
  /** Optional control-queue activities for StepCombinationWorkflow. */
  stepCombinationActivities?: Partial<StepCombinationActivities>;
  /** Optional control-queue activities for IntentScreengraphSynthesisWorkflow. */
  intentSynthesisActivities?: Partial<IntentSynthesisActivities>;
  /** Optional step-handoff resolution & ephemeral cleanup reconciliation for testRunWorkflow. */
  stepHandoff?: {
    resolve: (input: TestRunInput) => Promise<StepHandoffWorkflowResolution>;
    reconcileCleanup: (ref: RunRef) => Promise<{ cleaned: number; failed: number }>;
  };
  /** Optional control-queue activities for TestGenerationWorkflow and OnboardingProjectWorkflow. */
  generationActivities?: Partial<TestGenerationActivities & OnboardingProjectActivities & FirstRunActivities>;
  /** Optional control-queue activities for FirecrawlContextCrawlWorkflow. */
  siteContextActivities?: Partial<FirecrawlContextCrawlActivities>;
  /** Optional control-queue activities for ScoutCoordinatorWorkflow. */
  scoutActivities?: Partial<ScoutCoordinatorActivities>;
  /** Optional control-queue activities for BugHuntWorkflow. */
  bugHuntActivities?: Partial<BugHuntActivities>;
  /**
   * Rejects an address an exploration must not work on, with the checks the typed address went through.
   * Asked when a site redirects between its "www." and bare forms. A hosted worker without it stays on the typed address.
   */
  validateTargetUrl?: (url: string) => Promise<unknown>;
  /**
   * Whether an exploration's browser may connect to this IP address. When given, every connection the browser makes
   * is checked before it opens, redirects and page resources included. Without it the host's own network applies.
   */
  allowExploreAddress?: (address: string) => boolean;
  /** Records how explorations and hunts begin and end and what they find, and stops those of a stopped cycle. Without it nothing is recorded or refused. */
  workLifecycle?: WorkLifecycleActivities;
  /** Optional context enricher run on CONTROL_QUEUE before DiscoveryRunWorkflow executes. */
  enrichExploreContext?: (input: DiscoveryRunInput) => Promise<DiscoveryRunInput>;
  /** Optional Wave 3 turn-level discovery planner run on CONTROL_QUEUE (e.g. hosted Bedrock planner). */
  decideNextExploreStep?: (input: DecideNextExploreStepInput) => Promise<ExploreStepDecision>;
  /** Optional Wave 1–3 step-level execution & sticky-queue configuration (mirrors hosted `prcheck-ports.ts`). */
  stepLevelExecution?: StepLevelExecutionConfig;
  /** Optional callback invoked when DiscoveryRunWorkflow finishes persisting artifacts. */
  onDiscoveryComplete?: (input: {
    exploreRunId: string;
    workspaceId: string;
    projectId: string;
    startRoute?: string;
    goal?: string;
    personaId?: string;
    result: DiscoveryExecutionResult;
  }) => Promise<void>;
  /** Optional callback invoked when DiscoveryRunWorkflow or BugHuntWorkflow emits bug candidates. */
  onBugCandidates?: (input: {
    workspaceId: string;
    projectId: string;
    source: 'HUNT' | 'DISCOVERY';
    runId?: string;
    bugCandidates: readonly BugEvidencePacket[];
  }) => Promise<void>;
  /** Optional `.e2e/cache/` bundle store (S3-backed in Cloud, local file store in OSS). */
  e2eCache?: E2eCachePort;
  /** Optional best-effort callback receiving live `run-event.v2` events from step-level runners. */
  onStepEvent?: (
    event: StepRunEventV2,
    meta: {
      readonly teamId: string;
      readonly runId: string;
      readonly stepOrdinal: number;
      readonly stepId: string;
      readonly attempt: number;
      readonly runner: StepRunnerKind;
      readonly recordingStartEpochMs: number;
    },
  ) => Promise<void> | void;
}

export const PR_CHECK_WORKER_PORTS: readonly (keyof PrCheckWorkerPorts)[] = ['store', 'evidence', 'admitPrCheckRun', 'resolvePrTarget', 'publishPrCheck', 'users'];

export type PrCheckWorkerRole = 'all' | 'control' | 'runner';

export interface PrCheckWorkerOptions {
  /** true: every port injected, no local default. */
  hosted: boolean;
  ports: Partial<PrCheckWorkerPorts>;
  temporal: { address: string; namespace: string; tls?: boolean; apiKey?: string };
  /** Per-attempt runner output and the e2e root, on this host's disk. */
  workDir: string;
  /** Web attempts at once: the device and soldier queue concurrency (1 to 50; defaults to MAX_CONCURRENT_RUN_ACTIVITIES or QA_ARMY_DEVICE_SLOTS). */
  deviceSlots?: number;
  /** Per-host local Chromium semaphore capacity before ODR remote spillover (defaults to LOCAL_CHROMIUM_CONCURRENCY or QA_ARMY_LOCAL_BROWSER_SLOTS). */
  localSlots?: number;
  /** Remote ODR CDP spillover cap (0..50; defaults to ODR_REMOTE_CDP_CONCURRENCY when set). */
  odrRemoteSlots?: number;
  /** Optional custom DeviceFarm override (defaults to HybridBrowserFarm). */
  farm?: DeviceFarm;
  /** The environment the e2e child inherits (the farm scrubs the pool and provider keys). */
  env: NodeJS.ProcessEnv;
  /** A prebuilt workflow bundle (bundleWorkflowCode), for images that should not bundle at start. */
  workflowBundlePath?: string;
  /** ADR-007 2-queue split: control (Hermes), runner (workflows + Chromium/ODR), or all (OSS single-process). */
  workerRole?: PrCheckWorkerRole;
  log?: (line: string) => void;
  /** Optional session manager override for tests/custom hosts. */
  sessionManager?: LocalChromiumSessionManager;
  /** Optional per-step runner overrides for tests/custom hosts. */
  stepRunners?: { readonly e2e?: StepRunnerPort; readonly midscene?: StepRunnerPort };
  /** Optional Temporal connection factory override for tests. */
  connectTemporal?: (opts: { address: string; tls?: true; apiKey?: string }) => Promise<NativeConnection>;
  /** Optional Temporal Worker.create override for tests. */
  createWorker?: typeof Worker.create;
}

export interface PrCheckWorker {
  run(): Promise<void>;
  shutdown(): void;
  describe: string;
}

/** Resolves whether Wave 1–3 step-level execution & turn-level discovery are enabled for this worker. */
export function resolveStepLevelExecutionEnabled(
  env: NodeJS.ProcessEnv,
  portConfig?: StepLevelExecutionConfig,
): boolean {
  if (typeof portConfig?.enabled === 'boolean') return portConfig.enabled;
  const raw = (env.QA_ARMY_STEP_LEVEL_EXECUTION ?? 'on').trim().toLowerCase();
  return raw !== 'off' && raw !== 'false' && raw !== '0';
}

/** Resolves a valid `[a-z0-9_-]{1,48}` worker ID for `sessionStickyQueue(workerId)`. */
export function resolveStickyWorkerId(
  env: NodeJS.ProcessEnv,
  portConfig?: StepLevelExecutionConfig,
): string {
  const fromSticky =
    portConfig?.stickyTaskQueue?.startsWith('qaarmy-session-')
      ? portConfig.stickyTaskQueue.slice('qaarmy-session-'.length).trim()
      : undefined;
  const raw = portConfig?.workerId?.trim() || fromSticky || env.QA_ARMY_WORKER_ID?.trim() || `${hostname()}-${process.pid}`;
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'worker'
  );
}

/** The ports a hosted worker was not given. users counts as given when it is null (explicitly no pool). */
export function missingPorts(ports: Partial<PrCheckWorkerPorts>): string[] {
  return PR_CHECK_WORKER_PORTS.filter((name) => ports[name] === undefined);
}

/** <workDir>/e2e-root, whose e2e/mobile is the Web project: the reference engine runs <e2eRoot>/e2e/mobile unchanged. */
async function webE2eRoot(workDir: string): Promise<string> {
  const root = join(workDir, 'e2e-root');
  const link = join(root, 'e2e', 'mobile');
  await mkdir(dirname(link), { recursive: true });
  const existing = await lstat(link).catch(() => null);
  if (existing?.isSymbolicLink() && (await readlink(link)) === WEB_PROJECT) return root;
  if (existing) await unlink(link);
  await symlink(WEB_PROJECT, link, 'dir');
  return root;
}

/** The local defaults of the OSS worker, from its environment (never used when hosted). */
export function localPorts(env: NodeJS.ProcessEnv, log: (line: string) => void): Pick<PrCheckWorkerPorts, 'store' | 'evidence' | 'users'> {
  // Throws on a malformed pool, naming the entry and field, never a value (reference worker.ts).
  const accounts = accountsFromEnv(env);
  return {
    store: new SqliteStore(resolve(env.QA_ARMY_DB ?? '.qaarmy/runs.db')),
    evidence: new LocalEvidenceStore(resolve(env.QA_ARMY_EVIDENCE_DIR ?? '.qaarmy/evidence')),
    users: accounts.length > 0 ? new TestUserPool(accounts, { log: (line) => log(`qa-army worker: ${line}`) }) : null,
  };
}

export function resolveMaxConcurrentRunActivities(env: NodeJS.ProcessEnv, explicit?: number): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) {
    return Math.max(1, Math.min(50, Math.floor(explicit) || 1));
  }
  const rawMax = env.MAX_CONCURRENT_RUN_ACTIVITIES?.trim();
  if (rawMax !== undefined && rawMax !== '') {
    const parsed = Number(rawMax);
    if (!Number.isFinite(parsed)) {
      throw new Error(`Invalid MAX_CONCURRENT_RUN_ACTIVITIES: ${rawMax}`);
    }
    return Math.max(1, Math.min(50, Math.floor(parsed)));
  }
  const rawLegacy = env.QA_ARMY_DEVICE_SLOTS?.trim();
  if (rawLegacy !== undefined && rawLegacy !== '') {
    const parsed = Number(rawLegacy);
    if (!Number.isFinite(parsed)) {
      throw new Error(`Invalid QA_ARMY_DEVICE_SLOTS: ${rawLegacy}`);
    }
    return Math.max(1, Math.min(50, Math.floor(parsed)));
  }
  return 1;
}

export function buildPrCheckTemporalConnectOptions(temporal: PrCheckWorkerOptions['temporal']): { address: string; tls?: true; apiKey?: string } {
  const address = (temporal.address ?? '').trim();
  if (!address) {
    throw new Error('TEMPORAL_ADDRESS is required');
  }
  const apiKey = (temporal.apiKey ?? '').trim();
  const useTls = temporal.tls === true || apiKey.length > 0 || address.endsWith('.tmprl.cloud:7233');
  if (!useTls) {
    return { address };
  }
  return apiKey.length > 0 ? { address, tls: true, apiKey } : { address, tls: true };
}

function normalizeUrlOriginAndRoute(rawUrl: string, fallbackOrigin: string): {
  readonly observedUrl: string;
  readonly observedOrigin: string;
  readonly routePath: string;
  readonly sameOrigin: boolean;
} {
  let normalizedFallback = fallbackOrigin.trim().toLowerCase().replace(/\/+$/, '');
  try {
    normalizedFallback = new URL(fallbackOrigin).origin.toLowerCase();
  } catch {
    // keep normalizedFallback
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { observedUrl: rawUrl, observedOrigin: '', routePath: '/', sameOrigin: false };
    }
    const observedOrigin = parsed.origin.toLowerCase();
    const routePath = parsed.pathname && parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : '/';
    return {
      observedUrl: parsed.href,
      observedOrigin,
      routePath,
      sameOrigin: Boolean(normalizedFallback) && observedOrigin === normalizedFallback,
    };
  } catch {
    return { observedUrl: rawUrl, observedOrigin: '', routePath: '/', sameOrigin: false };
  }
}

function deterministicExploreStepDecision(input: DecideNextExploreStepInput): ExploreStepDecision {
  const maxSteps = Math.max(1, Math.floor(input.run.maxSteps || 20));
  if (input.turnsCompleted >= maxSteps) {
    return { action: 'stop', stopReason: 'step-limit', reason: `Reached maxSteps (${maxSteps}).` };
  }
  if (!input.observation.sameOrigin) {
    const startRoute = input.run.startRoute?.startsWith('/') ? input.run.startRoute : '/';
    return {
      action: 'step',
      runner: 'e2e',
      title: `Return to ${startRoute}`,
      instruction: `Open ${startRoute}`,
      targetRoute: startRoute,
      reason: 'Off-origin observation detected; returning to target origin.',
    };
  }
  const visited = new Set(input.visitedRoutes.map((r) => r.trim().toLowerCase()));
  const avoid = new Set((input.run.avoidRoutes ?? []).map((r) => r.trim().toLowerCase()));
  const candidates = [...(input.run.focusRoutes ?? []), ...(input.run.reconSeed?.routes ?? []), ...(input.unvisitedRoutes ?? [])];
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) continue;
    const norm = trimmed.length > 1 ? trimmed.replace(/\/+$/, '').toLowerCase() : '/';
    if (visited.has(norm) || avoid.has(norm)) continue;
    const runner =
      input.observation.hasCanvasOrWebGL ||
      input.lastFailureCode === 'NOT_ACTIONABLE' ||
      input.lastFailureCode === 'STEP_BUDGET_EXHAUSTED'
        ? 'midscene'
        : 'e2e';
    return {
      action: 'step',
      runner,
      title: `Explore ${trimmed}`,
      instruction: `Open ${trimmed}`,
      targetRoute: trimmed,
      reason: `Visiting uncovered route ${trimmed}.`,
    };
  }
  return { action: 'stop', stopReason: 'finished', reason: 'All prioritized routes covered.' };
}

function makeSyntheticExploreRunJob(run: DiscoveryRunInput, targetUrl: string, title: string, instruction: string): RunJob {
  return {
    runId: run.runId ?? run.exploreRunId,
    teamId: run.workspaceId,
    projectId: run.projectId,
    testId: null,
    testTitle: run.goal || title,
    steps: [{ type: 'act', title: instruction }],
    platform: 'web',
    deviceModel: null,
    executionMode: 'fast',
    targetUrl,
    viewport: { width: 1440, height: 900 },
  };
}

const DEFAULT_ACTIVITY_HEARTBEAT_MS = 5_000;
/** A worker learns of a cancellation from the answer to a heartbeat, and holds heartbeats back for up to this long. */
const STOPS_WITHIN = '5 seconds';

interface DiscoveryActivityRuntime {
  readonly signal: AbortSignal;
  readonly heartbeat: (details?: unknown) => void;
}

async function withActivityHeartbeat<T>(
  stage: string,
  fn: (rt: DiscoveryActivityRuntime) => Promise<T>,
  intervalMs: number = DEFAULT_ACTIVITY_HEARTBEAT_MS,
): Promise<T> {
  let signal: AbortSignal;
  let heartbeat: (details?: unknown) => void;
  try {
    const ctx = Context.current();
    signal = ctx.cancellationSignal;
    heartbeat = (details?: unknown) => ctx.heartbeat(details);
  } catch {
    signal = new AbortController().signal;
    heartbeat = () => {};
  }
  heartbeat({ stage });
  const beat = setInterval(() => heartbeat({ stage }), intervalMs);
  beat.unref?.();
  try {
    return await fn({ signal, heartbeat });
  } finally {
    clearInterval(beat);
  }
}

function isPassingFinalizedRun(input: FinalizeSessionInput): boolean {
  if (input.outcome !== 'ok' || input.hasVerdict === false) return false;
  const summaries = input.stepSummaries ?? [];
  if (summaries.length === 0) return false;
  const latestByOrdinal = new Map<number, StepAttemptSummary>();
  for (const s of summaries) {
    const prev = latestByOrdinal.get(s.stepOrdinal);
    if (!prev || s.attempt >= prev.attempt) {
      latestByOrdinal.set(s.stepOrdinal, s);
    }
  }
  const plannedCount = input.plannedSteps?.length ?? 0;
  if (plannedCount > 0 && latestByOrdinal.size < plannedCount) return false;
  for (const s of latestByOrdinal.values()) {
    if (s.status !== 'PASSED' && s.status !== 'SKIPPED') return false;
  }
  return true;
}

type CloseableStepRunner = StepRunnerPort & {
  closeSession?: (sessionId: string, options?: { readonly saveCache?: boolean }) => Promise<void>;
};

function createTurnLoopDiscoveryActivities(deps: {
  readonly sessionManager: LocalChromiumSessionManager;
  readonly e2eStepRunner: CloseableStepRunner;
  readonly midsceneStepRunner: StepRunnerPort;
  readonly evidence: EvidenceStore;
  readonly legacyRelease: DiscoveryActivities['releaseExploreSession'];
  readonly tryReserveLocalSlot: () => (() => void) | null;
  readonly onStepEvent?: PrCheckWorkerPorts['onStepEvent'];
  /** Rejects when the exploration must not move to the address the site redirected to. */
  readonly validateTargetUrl: (url: string) => Promise<unknown>;
  readonly allowExploreAddress?: (address: string) => boolean;
}): Pick<
  DiscoveryActivities,
  'acquireExploreSessionHandle' | 'observeScreenActivity' | 'executeExploreStepActivity' | 'releaseExploreSession'
> {
  const { sessionManager, e2eStepRunner, midsceneStepRunner, evidence, legacyRelease, tryReserveLocalSlot, onStepEvent, validateTargetUrl, allowExploreAddress } = deps;
  // One proxy serves every exploration on this host.
  let guard: Promise<EgressGuard> | undefined;
  const proxyServer = async () => {
    if (!allowExploreAddress) return undefined;
    guard ??= startEgressGuard({
      allowAddress: allowExploreAddress,
      onRefused: (host) => console.log(JSON.stringify({ event: 'explore_address_refused', host })),
    });
    return (await guard).url;
  };

  return {
    async acquireExploreSessionHandle(input: DiscoveryRunInput): Promise<SessionHandle> {
      return withActivityHeartbeat('acquire-explore-session', async (rt) => {
        rt.signal.throwIfAborted();
        const releaseOpening = tryReserveLocalSlot();
        if (!releaseOpening) {
          const runErr = {
            code: 'DISCOVERY_TURN_LOOP_UNAVAILABLE',
            message: 'All local Chromium session slots are busy; spilling discovery run to fallback pool.',
            stage: 'dispatch',
            retryable: false,
          };
          throw ApplicationFailure.create({
            type: ENGINE_FAILURE,
            message: runErr.message,
            details: [runErr],
            nonRetryable: true,
          });
        }
        try {
          const startUrl = resolveExploreStartUrl(input.targetUrl, input.startRoute);
          const job = makeSyntheticExploreRunJob(input, startUrl, 'Open start route', `Open ${startUrl}`);
          const proxy = await proxyServer();
          const handle = await sessionManager.openSession({
            job,
            lane: 'real',
            attemptId: `explore-${input.exploreRunId}`,
            ...(proxy ? { proxyServer: proxy } : {}),
          });
          rt.heartbeat({ stage: 'acquire-explore-session', sessionId: handle.sessionId });
          const livePage = sessionManager.getLivePage(handle.sessionId);
          if (livePage && typeof livePage.goto === 'function') {
            await livePage.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
            const landed = sameSiteLanding(startUrl, livePage.url());
            if (landed && landed !== handle.targetOrigin) {
              const allowed = await validateTargetUrl(landed).then(() => true, () => false);
              console.log(JSON.stringify({ event: 'explore_target_redirected', from: handle.targetOrigin, to: landed, allowed }));
              if (allowed) return { ...handle, targetOrigin: landed };
            }
          }
          return handle;
        } finally {
          releaseOpening();
        }
      });
    },

    async observeScreenActivity(input: ObserveScreenInput): Promise<ExploreObservationRef> {
      return withActivityHeartbeat('observe-screen', async (rt) => {
        rt.signal.throwIfAborted();
        const livePage = sessionManager.getLivePage(input.session.sessionId);
        if (!livePage) {
          throw new EngineError(
            'SESSION_PAGE_UNAVAILABLE',
            `Live page unavailable for discovery session "${input.session.sessionId}"`,
            { stage: 'execute', retryable: true },
          );
        }
        const rawUrl = typeof livePage.url === 'function' ? livePage.url() : input.session.targetOrigin;
        const { observedUrl, observedOrigin, routePath, sameOrigin } = normalizeUrlOriginAndRoute(rawUrl, input.targetOrigin);

        const pageMeta = await livePage
          .evaluate(() => {
            const doc = (globalThis as unknown as {
              document?: {
                title?: string;
                querySelectorAll?: (selector: string) => Iterable<{
                  tagName?: string;
                  textContent?: string | null;
                  getAttribute?: (name: string) => string | null;
                  checkVisibility?: () => boolean;
                  href?: unknown;
                  type?: string;
                  value?: unknown;
                  checked?: boolean;
                  disabled?: boolean;
                  className?: unknown;
                  parentElement?: { tagName?: string; className?: unknown; parentElement?: { tagName?: string; className?: unknown } | null } | null;
                }>;
              };
            }).document;
            const title = typeof doc?.title === 'string' ? doc.title.trim().slice(0, 160) : '';
            let hasCanvasOrWebGL = false;
            const interactive: string[] = [];
            const links: string[] = [];
            const repeated: string[] = [];
            let asksForPassword = false;
            // What the page offers and says. Running text is left out: a clock or a ticker is not a change.
            const state: string[] = [title];
            try {
              if (doc?.querySelectorAll) {
                for (const _canvas of doc.querySelectorAll('canvas')) {
                  hasCanvasOrWebGL = true;
                  break;
                }
                for (const el of doc.querySelectorAll(
                  'a[href], button, input, select, textarea, h1, h2, h3, dialog, [role="button"], [role="dialog"], [role="alert"], [role="status"], [role="tab"], [aria-expanded]',
                )) {
                  if (state.length > 400) break;
                  if (el.checkVisibility?.() === false) continue;
                  const attrs = ['role', 'aria-label', 'aria-expanded', 'aria-selected', 'aria-pressed', 'aria-current'].map((name) => el.getAttribute?.(name) ?? '');
                  // Only how much was typed, never what.
                  const typed = typeof el.value === 'string' && el.tagName !== 'BUTTON' ? el.value.length : '';
                  state.push([el.tagName, (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120), ...attrs, typed, el.checked ?? '', el.disabled ?? ''].join('|'));
                }
                for (const el of doc.querySelectorAll('a[href]')) {
                  if (links.length >= 200) break;
                  if (typeof el.href === 'string') links.push(el.href);
                }
                for (const el of doc.querySelectorAll('input[type="password"]')) {
                  if (el.checkVisibility?.() !== false) asksForPassword = true;
                }
                // Controls of one make in one kind of place, such as the button on each of 50 product cards, are one
                // template: the first says what they do, and the rest would push everything else off the list.
                const makes = new Map<string, { count: number; first: string }>();
                let scanned = 0;
                for (const el of doc.querySelectorAll('a[href], button, [role="button"], input, select, textarea')) {
                  if (++scanned > 1_000) break;
                  if (el.checkVisibility?.() === false) continue;
                  const up = el.parentElement;
                  const isField = /^(?:INPUT|SELECT|TEXTAREA)$/.test(el.tagName ?? '');
                  const make = [el, up, up?.parentElement].map((e) => `${e?.tagName}.${typeof e?.className === 'string' ? e.className : ''}`).join('<');
                  const tag = (el.tagName ?? '').toLowerCase();
                  const label = (el.getAttribute?.('aria-label') || el.textContent || el.getAttribute?.('placeholder') || el.getAttribute?.('href') || '')
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 60);
                  if (!label) continue;
                  const seen = makes.get(make);
                  if (seen) seen.count += 1;
                  else makes.set(make, { count: 1, first: `${tag}:${label}` });
                  // A menu has its first few links of one make too, and each of those is a place of its own.
                  if ((isField || (seen?.count ?? 1) <= 8) && interactive.length < 40) interactive.push(`${tag}:${label}`);
                }
                for (const { count, first } of makes.values()) if (count > 8 && repeated.length < 5) repeated.push(`${count} like ${first}`);
              }
            } catch {
              // Best-effort DOM summary.
            }
            return {
              pageTitle: title || undefined,
              hasCanvasOrWebGL,
              interactiveSummary: interactive.join(' | ').slice(0, 1_500) || undefined,
              state: state.join('\n'),
              links,
              repeated,
              asksForPassword,
              httpStatus: ((globalThis as unknown as { performance: { getEntriesByType(type: string): unknown[] } }).performance.getEntriesByType('navigation')[0] as { responseStatus?: number } | undefined)?.responseStatus || undefined,
            };
          })
          .catch(() => ({ pageTitle: undefined, hasCanvasOrWebGL: false, interactiveSummary: undefined, state: undefined, links: [] as string[], repeated: [] as string[], asksForPassword: false, httpStatus: undefined }));
        const allRoutes = [
          ...new Set((pageMeta.links ?? []).map((href) => normalizeUrlOriginAndRoute(href, input.targetOrigin)).filter((l) => l.sameOrigin && l.routePath.length <= 200).map((l) => l.routePath)),
        ]
        // Of 50 product pages a few are enough to know the kind; the rest would leave no room for the other pages.
        const kindOf = routeKinds(allRoutes);
        const perKind = new Map<string, number>();
        const linkRoutes = allRoutes.filter((route) => {
          const n = (perKind.get(kindOf(route)) ?? 0) + 1;
          perKind.set(kindOf(route), n);
          return n <= 4;
        }).slice(0, 30);

        let screenshotKey: string | undefined;
        if (typeof livePage.screenshot === 'function') {
          const png = await livePage.screenshot({ type: 'png' }).catch(() => null);
          if (png && png.byteLength > 0) {
            const key = `explore-turn-${input.turn}.png`;
            const runId = input.runId ?? input.exploreRunId;
            await evidence
              .put(input.workspaceId, runId, key, png, { mediaType: 'image/png' })
              .then(() => {
                screenshotKey = key;
              })
              .catch(() => {});
            sessionManager.recordFallbackFrame(input.session.sessionId, png);
          }
        }

        const nowMs = Date.now();
        return {
          turn: input.turn,
          observedUrl,
          observedOrigin,
          routePath,
          sameOrigin,
          ...(pageMeta.pageTitle ? { pageTitle: pageMeta.pageTitle } : {}),
          ...(screenshotKey ? { screenshotKey } : {}),
          ...(pageMeta.interactiveSummary ? { interactiveSummary: pageMeta.interactiveSummary } : {}),
          ...(pageMeta.state !== undefined ? { pageFingerprint: createHash('sha256').update(pageMeta.state).digest('hex').slice(0, 16) } : {}),
          ...(linkRoutes.length > 0 ? { linkRoutes } : {}),
          ...(pageMeta.repeated?.length ? { repeated: pageMeta.repeated } : {}),
          ...(pageMeta.asksForPassword ? { asksForPassword: true } : {}),
          ...(pageMeta.httpStatus ? { httpStatus: pageMeta.httpStatus } : {}),
          hasCanvasOrWebGL: pageMeta.hasCanvasOrWebGL,
          replayOffsetMs: replayOffsetFrom(input.session.recordingStartEpochMs, nowMs),
          capturedAt: new Date(nowMs).toISOString(),
        };
      });
    },

    async executeExploreStepActivity(input: ExecuteExploreStepInput): Promise<ExploreTurnResult> {
      return withActivityHeartbeat('execute-explore-step', async (rt) => {
        rt.signal.throwIfAborted();
        const startedMs = Date.now();
        const replayStartOffsetMs = replayOffsetFrom(input.session.recordingStartEpochMs, startedMs);

        if (input.policyDenied) {
          const returnRoute = input.targetRoute?.startsWith('/') ? input.targetRoute : '/';
          const returnUrl = `${input.session.targetOrigin}${returnRoute}`;
          const livePage = sessionManager.getLivePage(input.session.sessionId);
          if (livePage && typeof livePage.goto === 'function') {
            await livePage.goto(returnUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
          }
          const endedMs = Date.now();
          return {
            turn: input.turn,
            stepId: input.stepId,
            runner: input.runner,
            title: input.title,
            instruction: input.instruction,
            status: 'BLOCKED',
            failureCode: 'POLICY_DENIED',
            observedUrl: returnUrl,
            routePath: returnRoute,
            sameOrigin: true,
            summary: input.policyReason ?? `Returned to ${returnUrl} after policy denial.`,
            durationMs: Math.max(0, endedMs - startedMs),
            modelCalls: 0,
            replayStartOffsetMs,
            replayEndOffsetMs: replayOffsetFrom(input.session.recordingStartEpochMs, endedMs),
            policyDenied: true,
          };
        }

        const job = makeSyntheticExploreRunJob(input.run, input.run.targetUrl, input.title, input.instruction);
        const attemptInput: StepAttemptInput = {
          session: input.session,
          job,
          stepOrdinal: input.turn,
          stepId: input.stepId,
          step: { type: 'act', title: input.instruction },
          attempt: 1,
          runner: input.runner,
          userRef: null,
        };
        const runnerPort = input.runner === 'midscene' ? midsceneStepRunner : e2eStepRunner;
        const summary = await runnerPort.runStep(attemptInput, {
          signal: rt.signal,
          timeoutMs: EXPLORE_TURN_TIMEOUT_MS,
          // Whether the step changed the page is read from the page itself on the next turn.
          checkGoal: false,
          onProgress: (line) => rt.heartbeat({ stage: 'execute-explore-step', turn: input.turn, progress: line }),
          ...(onStepEvent
            ? {
                onEvent: async (event: StepRunEventV2) => {
                  try {
                    await onStepEvent(event, {
                      teamId: input.session.teamId,
                      runId: input.run.runId ?? input.session.runId,
                      stepOrdinal: input.turn,
                      stepId: input.stepId,
                      attempt: 1,
                      runner: input.runner,
                      recordingStartEpochMs: input.session.recordingStartEpochMs,
                    });
                  } catch {
                    // Best-effort live streaming must never fail exploration execution.
                  }
                },
              }
            : {}),
        });

        const livePage = sessionManager.getLivePage(input.session.sessionId);
        const rawUrl = summary.observedUrl || (typeof livePage?.url === 'function' ? livePage.url() : input.session.targetOrigin);
        const { observedUrl, routePath, sameOrigin } = normalizeUrlOriginAndRoute(rawUrl, input.session.targetOrigin);

        return {
          turn: input.turn,
          stepId: input.stepId,
          runner: input.runner,
          title: input.title,
          instruction: input.instruction,
          status: summary.status,
          ...(summary.failureCode ? { failureCode: summary.failureCode } : {}),
          observedUrl,
          routePath,
          sameOrigin,
          ...(summary.reason ? { summary: summary.reason } : {}),
          durationMs: summary.durationMs,
          modelCalls: summary.modelCalls,
          replayStartOffsetMs: summary.replayStartOffsetMs,
          replayEndOffsetMs: summary.replayEndOffsetMs,
          ...(summary.screenshotKey ? { screenshotKey: summary.screenshotKey } : {}),
        };
      });
    },

    async releaseExploreSession(input): Promise<void> {
      return withActivityHeartbeat('release-explore-session', async (rt) => {
        if (input.session) {
          await e2eStepRunner.closeSession?.(input.session.sessionId, { saveCache: false }).catch(() => {});
          const status = input.outcome === 'cancelled' ? 'cancelled' : input.outcome === 'ok' ? 'ok' : 'error';
          try {
            // The browser and its slot go now; the recording is saved after, so nobody waits for a transcode.
            await sessionManager.finalizeSession(input.session, { status, recording: 'after' });
          } catch {
            await sessionManager.sweepSession(input.session.sessionId).catch(() => {});
          }
          return;
        }
        await legacyRelease(input);
      });
    },
  };
}

export async function createPrCheckWorker(options: PrCheckWorkerOptions): Promise<PrCheckWorker> {
  const log = options.log ?? ((line: string) => console.warn(line));
  if (options.hosted) {
    const missing = missingPorts(options.ports);
    if (missing.length > 0) throw new Error(`hosted PR check worker: missing port(s) ${missing.join(', ')}; a hosted worker takes every port by injection and has no local default`);
  }
  const ports: Partial<PrCheckWorkerPorts> = options.hosted ? options.ports : { ...localPorts(options.env, log), ...options.ports };
  const store = ports.store!;
  const evidence = ports.evidence!;
  const users = ports.users ?? null;

  const role: PrCheckWorkerRole = options.workerRole ?? 'all';
  const workDir = resolve(options.workDir);
  const deviceSlots = resolveMaxConcurrentRunActivities(options.env, options.deviceSlots);
  const stepLevelEnabled = resolveStepLevelExecutionEnabled(options.env, ports.stepLevelExecution);
  const workerId = resolveStickyWorkerId(options.env, ports.stepLevelExecution);
  const stickyQueue = sessionStickyQueue(workerId);

  const prCheck = createPrCheckActivities({
    store,
    evidence,
    ports: {
      ...(ports.admitPrCheckRun ? { admitPrCheckRun: ports.admitPrCheckRun } : {}),
      ...(ports.resolvePrTarget ? { resolvePrTarget: ports.resolvePrTarget } : {}),
      ...(ports.publishPrCheck ? { publishPrCheck: ports.publishPrCheck } : {}),
      ...(ports.selectPrCheckTests ? { selectPrCheckTests: ports.selectPrCheckTests } : {}),
      ...(ports.confirmExploreFinding ? { confirmExploreFinding: ports.confirmExploreFinding } : {}),
      ...(ports.selectionActivities ? { selectionActivities: ports.selectionActivities } : {}),
    },
  });
  const prSelection = createPrCheckSelectionActivities({
    store,
    evidence,
    ports: {
      ...(ports.selectPrCheckTests ? { selectPrCheckTests: ports.selectPrCheckTests } : {}),
      ...(ports.selectionActivities ? { selectionActivities: ports.selectionActivities } : {}),
    },
  });

  const connectTemporal = options.connectTemporal ?? ((opts) => NativeConnection.connect(opts));
  const createWorker = options.createWorker ?? Worker.create.bind(Worker);
  const connection = await connectTemporal(buildPrCheckTemporalConnectOptions(options.temporal));
  const { namespace } = options.temporal;
  const workers: Worker[] = [];
  const queues: string[] = [];
  let sessionManager: LocalChromiumSessionManager | undefined;
  let engineName = 'none (control-only)';
  let midsceneEngineName = 'none (control-only)';
  const workflows = options.workflowBundlePath
    ? { workflowBundle: { code: await readFile(options.workflowBundlePath, 'utf8') } }
    : { workflowsPath: WORKFLOWS_PATH };

  if (role === 'control' || role === 'all') {
    const controlOnlyExplore = createExploreActivities({
      e2eRoot: workDir,
      workDir,
      evidence,
      env: options.env,
      ...(ports.enrichExploreContext ? { enrichExploreContext: ports.enrichExploreContext } : {}),
      ...(ports.onDiscoveryComplete ? { onDiscoveryComplete: ports.onDiscoveryComplete } : {}),
      ...(ports.onBugCandidates ? { onBugCandidates: ports.onBugCandidates } : {}),
    });

    const controlTurnLoopActivities = stepLevelEnabled
      ? {
          decideNextExploreStepActivity: async (input: DecideNextExploreStepInput): Promise<ExploreStepDecision> =>
            ports.decideNextExploreStep ? ports.decideNextExploreStep(input) : deterministicExploreStepDecision(input),
          compileAndPersistDiscoveryArtifacts: async (
            input: CompileDiscoveryArtifactsInput,
          ): Promise<DiscoveryExecutionResult> => {
            const baseResult: DiscoveryExecutionResult = {
              ended: input.ended,
              summary:
                input.summary ||
                `Turn-level discovery completed (${input.turnsCompleted} turn(s), ${input.visitedRoutes.length} route(s)).`,
              stepsCompleted: input.turnsCompleted,
              findings: input.findings ?? [],
              ...(input.blocked ? { blocked: input.blocked } : {}),
              ...(input.signInRoute ? { signInRoute: input.signInRoute } : {}),
              screensPlaced: input.visitedRoutes.length,
              newScreens: input.visitedRoutes.length,
              observedSteps: [...input.observedSteps],
              visitedRoutes: [...input.visitedRoutes],
            };
            const compiled = compileExploreTests({
              targetUrl: input.targetUrl,
              ...(input.goal ? { goal: input.goal } : {}),
              result: baseResult,
              ...(input.reconSeed ? { reconSeed: input.reconSeed } : {}),
            });
            const finalResult: DiscoveryExecutionResult = {
              ...baseResult,
              compiledTests: compiled.tests,
              appMap: compiled.appMap,
            };
            await controlOnlyExplore.persistDiscoveryArtifacts({
              exploreRunId: input.exploreRunId,
              workspaceId: input.workspaceId,
              projectId: input.projectId,
              ...(input.startRoute ? { startRoute: input.startRoute } : {}),
              ...(input.goal ? { goal: input.goal } : {}),
              ...(input.personaId ? { personaId: input.personaId } : {}),
              result: finalResult,
            });
            return finalResult;
          },
        }
      : {};

    workers.push(
      await createWorker({
        connection,
        namespace,
        taskQueue: CONTROL_QUEUE,
        ...workflows,
        activities: {
          ...noWorkLifecycle,
          ...(ports.workLifecycle ?? {}),
          ...prSelection,
          selectPrCheckTests: prCheck.selectPrCheckTests,
          enrichExploreContext: controlOnlyExplore.enrichExploreContext ?? (async (input: DiscoveryRunInput) => input),
          persistDiscoveryArtifacts: controlOnlyExplore.persistDiscoveryArtifacts,
          ...controlTurnLoopActivities,
          ...createLocalStepCombinationActivities(),
          ...(ports.stepCombinationActivities ?? {}),
          syncScreengraphNodesAndEdges: async () => ({ syncedScreens: 0, syncedMoves: 0, linkedMemoryEdges: 0 }),
          deriveIntentHierarchy: async () => ({ businessCount: 0, productCount: 0, userCount: 0, edgesWritten: 0, usedDecisionModel: false }),
          alignUserJourneysAndCoverage: async () => ({ journeysTotal: 0, coveredCount: 0, partialCount: 0, uncoveredCount: 0, driftingCount: 0, edgesWritten: 0 }),
          synthesizeInsightsRecommendationsAndBugs: async () => ({ insightsCount: 0, recommendationsCount: 0, bugsPromoted: 0, edgesWritten: 0, intentDocRefreshed: false, usedDecisionModel: false }),
          ...(ports.intentSynthesisActivities ?? {}),
          ...noFirstRun,
          ...(ports.generationActivities ?? {}),
          ...(ports.siteContextActivities ?? {}),
          ...(ports.scoutActivities ?? {}),
          ...(ports.bugHuntActivities ?? {}),
        },
      }),
    );
    queues.push(CONTROL_QUEUE);
  }

  if (role === 'runner' || role === 'all') {
    const e2eRoot = await webE2eRoot(workDir);
    const farm = options.farm ?? new HybridBrowserFarm({
      projectDir: join(e2eRoot, 'e2e', 'mobile'),
      evidence,
      workDir,
      env: options.env,
      deviceSlots,
      ...(options.localSlots !== undefined ? { localSlots: options.localSlots } : {}),
      ...(options.odrRemoteSlots !== undefined ? { odrRemoteSlots: options.odrRemoteSlots } : {}),
      ...(ports.resolvePreviewHeaders ? { resolvePreviewHeaders: ports.resolvePreviewHeaders } : {}),
      log,
    });
    const e2eCache = ports.e2eCache ?? (!options.hosted ? createFileE2eCachePort(join(workDir, 'e2e-cache-bundles')) : undefined);
    const resolveUser = users ? (ref: string) => users.credentials(ref) : undefined;
    const engine = new E2eDeviceEngine({
      e2eRoot,
      farm,
      build: async () => previewBuild({ targetUrl: null }),
      // The reference real lane's wiring when there is a pool; signed-out Web plain-language jobs skip user lease.
      ...(users
        ? {
            user: (ref: string) => users.credentials(ref),
            needsUser: (job) =>
              Boolean(job.e2e) ||
              [...(job.setup ?? []), ...(job.steps ?? [])].some((s) => !s.disabled && s.type === 'login') ||
              (job.stepHandoff?.authContinuation?.authPrefixSteps ?? []).some((s) => s.type === 'login'),
          }
        : { user: () => undefined, needsUser: false }),
      evidence,
      workDir,
      backend: 'PR preview',
      env: options.env,
      ...(e2eCache ? { e2eCache } : {}),
      // The reference runner, with its process group recorded so the farm can stop one a lost worker left running.
      spawn: pgidRecordingSpawn(spawnRunner),
    });
    const midsceneEngine = new MidsceneDeviceEngine({
      farm,
      evidence,
      workDir,
      backend: 'PR preview',
      env: options.env,
      ...(users
        ? {
            user: (ref: string) => users.credentials(ref),
            needsUser: (job) =>
              Boolean(job.e2e) ||
              [...(job.setup ?? []), ...(job.steps ?? [])].some((s) => !s.disabled && s.type === 'login') ||
              (job.stepHandoff?.authContinuation?.authPrefixSteps ?? []).some((s) => s.type === 'login'),
          }
        : { user: () => undefined, needsUser: false }),
    });
    engineName = engine.name;
    midsceneEngineName = midsceneEngine.name;

    let stepSessions: ActivityDeps['stepSessions'] | undefined;
    let e2eStepRunner: CloseableStepRunner | undefined;
    let midsceneStepRunner: StepRunnerPort | undefined;
    const localSlotCap =
      farm instanceof HybridBrowserFarm
        ? farm.localCapacity
        : resolveLocalBrowserSlots(
            { localSlots: options.localSlots, deviceSlots },
            options.env,
            resolveOdrPoolsFromEnv(options.env, log).length > 0,
          );
    let openingLocalSessions = 0;
    const tryReserveLocalSlot = (): (() => void) | null => {
      if (!sessionManager || localSlotCap <= 0) return null;
      if (sessionManager.activeSessionCount() + openingLocalSessions >= localSlotCap) return null;
      openingLocalSessions += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        openingLocalSessions = Math.max(0, openingLocalSessions - 1);
      };
    };

    if (stepLevelEnabled) {
      sessionManager =
        options.sessionManager ??
        new LocalChromiumSessionManager({
          workDir,
          evidence,
          workerId,
          ...(ports.resolvePreviewHeaders ? { resolvePreviewHeaders: ports.resolvePreviewHeaders } : {}),
        });
      const activeSessionManager = sessionManager;
      e2eStepRunner =
        options.stepRunners?.e2e ??
        new E2eStepRunner({
          e2eRoot,
          projectDir: join(e2eRoot, 'e2e', 'mobile'),
          workDir,
          endpointResolver: activeSessionManager,
          getLivePage: (id) => activeSessionManager.getLivePage(id),
          evidence,
          env: options.env,
          ...(resolveUser ? { user: resolveUser } : {}),
          ...(e2eCache ? { e2eCache } : {}),
          spawn: pgidRecordingSpawn(spawnRunner),
          persistentServer: true,
          recordFallbackFrame: (id, png) => activeSessionManager.recordFallbackFrame(id, png),
        });
      midsceneStepRunner =
        options.stepRunners?.midscene ??
        new MidsceneStepRunner({
          endpointResolver: activeSessionManager,
          evidence,
          env: options.env,
          ...(resolveUser ? { user: resolveUser } : {}),
          recordFallbackFrame: (id, png) => activeSessionManager.recordFallbackFrame(id, png),
        });
      const activeE2eRunner = e2eStepRunner;
      const activeMidsceneRunner = midsceneStepRunner;

      stepSessions = {
        async acquire(input, ctx) {
          const releaseOpening = tryReserveLocalSlot();
          if (!releaseOpening) {
            throw new EngineError(
              'STEP_SESSION_UNAVAILABLE',
              `All ${localSlotCap} local Chromium session slot(s) are busy; spilling run to HybridBrowserFarm spillover pool`,
              { stage: 'dispatch', retryable: false },
            );
          }
          try {
            ctx.heartbeat(`opening local Chromium session (${stickyQueue})`);
            return await activeSessionManager.openSession({
              job: input.job,
              lane: input.lane === 'mock' ? 'mock' : 'real',
              attemptId: `step-session-${input.attempt}`,
            });
          } finally {
            releaseOpening();
          }
        },
        async runStep(input, ctx) {
          const runnerPort = input.runner === 'midscene' ? activeMidsceneRunner : activeE2eRunner;
          const onStepEvent = ports.onStepEvent;
          return runnerPort.runStep(input, {
            signal: ctx.signal,
            onProgress: (line) => ctx.heartbeat(line),
            ...(onStepEvent
              ? {
                  onEvent: async (event: StepRunEventV2) => {
                    try {
                      await onStepEvent(event, {
                        teamId: input.session.teamId,
                        runId: input.session.runId,
                        stepOrdinal: input.stepOrdinal,
                        stepId: input.stepId,
                        attempt: input.attempt,
                        runner: input.runner,
                        recordingStartEpochMs: input.session.recordingStartEpochMs,
                      });
                    } catch {
                      // Best-effort live streaming must never fail step execution.
                    }
                  },
                }
              : {}),
          });
        },
        async finalize(input, ctx) {
          ctx.heartbeat(`finalizing local Chromium session ${input.session.sessionId}`);
          const saveCache = isPassingFinalizedRun(input);
          await activeE2eRunner.closeSession?.(input.session.sessionId, { saveCache }).catch(() => {});
          const status = input.outcome === 'cancelled' ? 'cancelled' : input.outcome === 'ok' ? 'ok' : 'error';
          return activeSessionManager.finalizeSession(input.session, { status, signal: ctx.signal });
        },
        async sweepSession(session) {
          await activeE2eRunner.closeSession?.(session.sessionId, { saveCache: false }).catch(() => {});
          await activeSessionManager.sweepSession(session.sessionId);
          await activeSessionManager.sweepSession(session.runId);
        },
      };
    }

    const {
      runFlow,
      acquireSessionActivity,
      runStepActivity,
      finalizeSessionActivity,
      sweepSessionActivity,
      ...control
    } = createActivities({
      store,
      engines: { real: engine },
      preflight: { real: () => engine.preflight() },
      sweepDevice: (runId) => engine.sweep(runId),
      evidence,
      ...(ports.stepHandoff ? { stepHandoff: ports.stepHandoff } : {}),
      ...(stepSessions ? { stepSessions } : {}),
      ...(users ? { users } : {}),
      // previewRecording, screengraph and appMap stay unset: the OSS package carries only their outcome types,
      // and each is best-effort evidence beside the verdict (activities.ts answers 'off').
    });
    const { runFlow: midsceneRunFlow } = createActivities({
      store,
      engines: { real: midsceneEngine },
      evidence,
      ...(ports.stepHandoff ? { stepHandoff: ports.stepHandoff } : {}),
      ...(users ? { users } : {}),
    });
    const explore = createExploreActivities({
      e2eRoot,
      workDir,
      evidence,
      farm,
      env: options.env,
      ...(ports.resolvePreviewHeaders ? { resolvePreviewHeaders: ports.resolvePreviewHeaders } : {}),
    });

    const turnLoopDiscovery =
      stepLevelEnabled && sessionManager && e2eStepRunner && midsceneStepRunner
        ? createTurnLoopDiscoveryActivities({
            sessionManager,
            e2eStepRunner,
            midsceneStepRunner,
            evidence,
            legacyRelease: explore.releaseExploreSession,
            tryReserveLocalSlot,
            ...(ports.onStepEvent ? { onStepEvent: ports.onStepEvent } : {}),
            ...(ports.allowExploreAddress ? { allowExploreAddress: ports.allowExploreAddress } : {}),
            validateTargetUrl:
              ports.validateTargetUrl ??
              (async () => {
                // A local worker takes any address it is given, its own machine's included.
                if (options.hosted) throw new Error('This worker has no check for the address a site redirects to');
              }),
          })
        : null;

    workers.push(
      await createWorker({
        connection,
        namespace,
        taskQueue: RUNS_QUEUE,
        ...workflows,
        activities: {
          ...control,
          ...prCheck,
          ...(stepLevelEnabled ? { sweepSessionActivity } : {}),
        },
      }),
      await createWorker({
        connection,
        namespace,
        taskQueue: DEVICE_QUEUE,
        activities: {
          runFlow,
          ...(stepLevelEnabled
            ? {
                acquireSessionActivity,
                runStepActivity,
                finalizeSessionActivity,
                sweepSessionActivity,
              }
            : {}),
        },
        maxConcurrentActivityTaskExecutions: deviceSlots,
      }),
      await createWorker({
        connection,
        namespace,
        taskQueue: MIDSCENE_QUEUE,
        maxHeartbeatThrottleInterval: STOPS_WITHIN,
        activities: {
          runFlow: midsceneRunFlow,
          ...(stepLevelEnabled && turnLoopDiscovery
            ? {
                runStepActivity,
                executeExploreStepActivity: turnLoopDiscovery.executeExploreStepActivity,
              }
            : {}),
        },
        maxConcurrentActivityTaskExecutions: deviceSlots,
      }),
      await createWorker({
        connection,
        namespace,
        taskQueue: SOLDIER_QUEUE,
        maxHeartbeatThrottleInterval: STOPS_WITHIN,
        activities: {
          acquireExploreSession: explore.acquireExploreSession,
          executeExploreOrScout: explore.executeExploreOrScout,
          releaseExploreSession: turnLoopDiscovery ? turnLoopDiscovery.releaseExploreSession : explore.releaseExploreSession,
          ...(turnLoopDiscovery
            ? {
                acquireExploreSessionHandle: turnLoopDiscovery.acquireExploreSessionHandle,
                observeScreenActivity: turnLoopDiscovery.observeScreenActivity,
                executeExploreStepActivity: turnLoopDiscovery.executeExploreStepActivity,
              }
            : {}),
        },
        maxConcurrentActivityTaskExecutions: deviceSlots,
      }),
    );
    queues.push(RUNS_QUEUE, DEVICE_QUEUE, MIDSCENE_QUEUE, SOLDIER_QUEUE);

    if (stepLevelEnabled && sessionManager && turnLoopDiscovery) {
      const activeStickyQueue = sessionManager.stickyTaskQueue;
      workers.push(
        await createWorker({
          connection,
          namespace,
          taskQueue: activeStickyQueue,
          maxHeartbeatThrottleInterval: STOPS_WITHIN,
          activities: {
            runStepActivity,
            finalizeSessionActivity,
            sweepSessionActivity,
            observeScreenActivity: turnLoopDiscovery.observeScreenActivity,
            executeExploreStepActivity: turnLoopDiscovery.executeExploreStepActivity,
            releaseExploreSession: turnLoopDiscovery.releaseExploreSession,
          },
          maxConcurrentActivityTaskExecutions: Math.max(1, localSlotCap),
        }),
      );
      queues.push(activeStickyQueue);
    }
  }

  const given = (name: keyof PrCheckPorts) => (options.ports[name] ? 'injected' : options.hosted ? 'missing' : name === 'admitPrCheckRun' ? 'local admission' : 'port stub');
  const describe = [
    `qa-army pr-check worker (${options.hosted ? 'hosted' : 'local'}, role ${role}): queues ${queues.join(', ')} on ${options.temporal.address}/${namespace}`,
    `lane real = ${engineName}; midscene (${MIDSCENE_QUEUE}) = ${midsceneEngineName}; step-level = ${stepLevelEnabled ? `enabled (${sessionManager?.stickyTaskQueue ?? stickyQueue})` : 'off'}; device slots ${deviceSlots}; e2e project ${WEB_PROJECT}; workflows ${options.workflowBundlePath ? 'prebuilt bundle' : 'bundled at start'}`,
    `ports: store ${options.ports.store ? 'injected' : 'local SQLite'}, evidence ${options.ports.evidence ? 'injected' : 'local dir'}, admitPrCheckRun ${given('admitPrCheckRun')}, resolvePrTarget ${given('resolvePrTarget')}, publishPrCheck ${given('publishPrCheck')}, users ${users ? (users.describe?.() ?? 'injected') : 'none'}`,
  ].join('; ');
  return {
    describe,
    shutdown: () => workers.forEach((w) => w.shutdown()),
    async run() {
      try {
        await Promise.all(workers.map((w) => w.run()));
      } finally {
        await sessionManager?.disposeAll().catch(() => {});
        await connection.close();
        await (store as { close?: () => Promise<void> | void }).close?.();
      }
    },
  };
}
